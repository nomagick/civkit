import { analyzeForExpression, collectScopeReferences, type ScopeReference } from '@civkit/fe-aot/expr';
import { kebabCaseToCamelCase, toKebabCase } from '@civkit/fe/casing';
import { stripTrailingSemicolon } from '@civkit/fe/jit';
import { attrToTrait, type Traits } from '@civkit/fe/protocol';
import { parseTemplateSpans } from '@civkit/fe/template-parser';
import { HOLE_MARKER } from './ets-source.ts';
import { MappedCodeBuilder, TEMPLATE_FEATURES } from './mapped-code.ts';
import { SpanMapFeature, type Diagnostic } from './protocol.ts';
import type { SourceRange, SourceText } from './source-text.ts';
import type { TemplateAttribute, TemplateElement, TemplateNode } from './template-document.ts';

/**
 * How generated code reaches the component's members:
 * - `property`: `__s.name`. Used inside the class body, where TypeScript allows private access.
 * - `element`: `__s["name"]`. Used outside it: element access with a literal key still type-checks
 *   the member, and reaches private and protected members as the runtime does.
 */
export type ScopeAccess = 'property' | 'element';

export const DIAGNOSTIC_INVALID_EXPRESSION = 9001;
export const DIAGNOSTIC_ATTRIBUTE_CASE = 9002;

/** Traits whose attribute name carries a name of its own: an attribute, a property or an event. */
const NAMED_TRAITS: ReadonlySet<string> = new Set(['attr', 'prop', 'event', 'documentEvent']);

/** A child component the host resolves by tag name, as `@ResolveComponents({ [key]: <class> })` declares it. */
export interface ComponentReference {
    /** Matched against tag names regardless of case, as the runtime matches it. */
    key: string;
    /** Code naming the component class (`TaskItem`, `rows.TaskRow`), in scope where the check is written. */
    classRef: string;
}

/**
 * Language features for a component's tag name: it navigates to, describes and is found as a
 * reference of the class. Renaming is left out: the tag is a key of the component map, not the
 * class's name.
 */
const COMPONENT_TAG_FEATURES = SpanMapFeature.Hover | SpanMapFeature.Definition | SpanMapFeature.TypeDefinition
    | SpanMapFeature.Implementation | SpanMapFeature.References | SpanMapFeature.DocumentHighlights;

export interface TemplateCodeGeneratorOptions {
    access: ScopeAccess;
    /** The child components the host resolves. */
    components?: readonly ComponentReference[];
    /**
     * The runtime parses the template as XML (`xhtml`, or `svg` starting with `<svg`), which keeps
     * the case of attribute names. Otherwise it parses it as HTML, which lower-cases them.
     */
    xml?: boolean;
}

/** Stands for the assigned value when a `*model` target is analyzed. */
const MODEL_VALUE = '$__civ_value';

/** Synthesized helper types, declared at the top of every generated template block. */
const PRELUDE = [
    'type __CivScope<T> = T & Omit<typeof globalThis, keyof T>;',
    'type __CivEvent<K extends string> = K extends keyof HTMLElementEventMap ? HTMLElementEventMap[K] : CustomEvent<any>;',
    'type __CivDocumentEvent<K extends string> = K extends keyof DocumentEventMap ? DocumentEventMap[K] : CustomEvent<any>;',
    'type __CivElement<K extends string> = K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K]'
    + ' : K extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[K] : HTMLElement;',
    'const __civAny: any = undefined;',
].join('\n');

interface ElementTrait {
    trait: Traits[number];
    /** The attribute value, trimmed as the runtime trims it. */
    expr: SourceText;
}

/**
 * Writes a template as a block of TypeScript: `*for` and `*if` become real loops and branches,
 * every expression becomes a statement, and the template's own names (loop variables, `$event`,
 * `$element`) become local constants. Anything else an expression names is reached through
 * `__s`, the component (then globals), the way the runtime resolves it.
 */
export class TemplateCodeGenerator {
    readonly diagnostics: Diagnostic[] = [];
    protected readonly access: ScopeAccess;
    protected readonly xml: boolean;
    /** Component classes by upper-cased key. */
    protected readonly components = new Map<string, string>();

    constructor(
        protected readonly out: MappedCodeBuilder,
        options: TemplateCodeGeneratorOptions,
    ) {
        this.access = options.access;
        this.xml = options.xml ?? false;
        for (const { key, classRef } of options.components ?? []) {
            this.components.set(key.toUpperCase(), classRef);
        }
    }

    /** Opens the block's scope: helper types, and `__s`, the component of type `hostType`. */
    writePrelude(hostType: string) {
        this.out.append(`${PRELUDE}\nconst __s = this as unknown as __CivScope<${hostType}>;\n`);
    }

    writeNodes(nodes: readonly TemplateNode[], scope: readonly string[]) {
        // Open `if` chain, so a following `*elif` / `*else` attaches to it.
        let chainOpen = false;
        for (const node of nodes) {
            if (node.kind === 'text') {
                if (this._writeText(node.text, scope)) {
                    chainOpen = false;
                }
                continue;
            }
            chainOpen = this._writeElement(node, scope, chainOpen);
        }
    }

    /** Writes a text node's `{{ }}` expressions. Returns whether anything was written. */
    protected _writeText(text: SourceText, scope: readonly string[]): boolean {
        let written = false;
        for (const chunk of parseTemplateSpans(text.text)) {
            if (chunk.type === 'expression' && chunk.value) {
                written = this._writeStatement(text.slice(chunk.start, chunk.end), scope) || written;
            }
        }

        return written;
    }

    /** Writes an element. Returns whether it leaves an `if` chain open. */
    protected _writeElement(elem: TemplateElement, scope: readonly string[], chainOpen: boolean): boolean {
        const traits = this._traitsOf(elem);
        const find = (name: string) => traits.find((t) => t.trait[0] === name);
        let closers = 0;
        // Before the element's own scopes: the class is named in the host's scope.
        const classRef = this.components.get(elem.tagName.toUpperCase());
        this._writeComponentTag(elem.startTagName, classRef);

        // The runtime clones the element per iteration, so everything else on it, its `*if` included, is inside the loop.
        const forTrait = find('for');
        if (forTrait) {
            const bound = this._writeForHead(forTrait.expr, scope);
            if (bound) {
                scope = [...scope, ...bound];
                closers++;
            }
        }

        const ifTrait = find('if');
        const elifTrait = find('elif');
        const elseTrait = find('else');
        let opensChain = false;
        if (ifTrait) {
            this._writeCondition('if', ifTrait.expr, scope);
            opensChain = true;
            closers++;
        } else if (elifTrait) {
            this._writeCondition(chainOpen && !forTrait ? 'else if' : 'if', elifTrait.expr, scope);
            opensChain = true;
            closers++;
        } else if (elseTrait && chainOpen && !forTrait) {
            this.out.append('else {\n');
            closers++;
        }

        for (const { trait, expr } of traits) {
            switch (trait[0]) {
                case 'attr':
                case 'prop':
                case 'bind':
                case 'html':
                    this._writeStatement(expr, scope);
                    break;
                case 'model':
                    this._writeModel(expr, scope);
                    break;
                case 'event':
                    this._writeHandler({ expr, scope, tagName: elem.tagName, eventType: `__CivEvent<${JSON.stringify(trait[1])}>` });
                    break;
                case 'documentEvent':
                    this._writeHandler({ expr, scope, tagName: elem.tagName, eventType: `__CivDocumentEvent<${JSON.stringify(trait[1])}>` });
                    break;
                case 'ref':
                    this._writeHandler({ expr, scope, tagName: elem.tagName });
                    break;
            }
        }

        if (find('plain')) {
            // The runtime leaves this element's own text unrendered; its child elements still render.
            this.writeNodes(elem.children.filter((child) => child.kind === 'element'), scope);
        } else {
            this.writeNodes(elem.children, scope);
        }

        for (let i = 0; i < closers; i++) {
            this.out.append('}\n');
        }
        this._writeComponentTag(elem.endTagName, classRef);
        // An element with `*for` closes its loop after its `if`, so nothing can chain onto it.
        return opensChain && !forTrait;
    }

    /**
     * A child component's tag name, written as the type of its class: `(null! as typeof TaskItem);`,
     * the class name mapped to the tag name. A type query, so a class declared further down the file
     * is not reported as used before its declaration.
     */
    protected _writeComponentTag(tagName: SourceText | undefined, classRef: string | undefined) {
        if (!tagName || !classRef) {
            return;
        }
        this.out.append('(null! as typeof ').appendSource(tagName.asAtom(classRef), { features: COMPONENT_TAG_FEATURES }).append(');\n');
    }

    protected _traitsOf(elem: TemplateElement): ElementTrait[] {
        const traits: ElementTrait[] = [];
        for (const attr of elem.attributes) {
            const value = attr.value;
            const leading = value.text.length - value.text.trimStart().length;
            const expr = value.slice(leading, leading + value.text.trim().length);
            const trait = attrToTrait(attr.name, expr.text);
            if (trait) {
                traits.push({ trait, expr });
                if (!this.xml && NAMED_TRAITS.has(trait[0]) && attr.writtenName.text !== attr.name) {
                    this._reportCase(attr);
                }
            }
        }

        return traits;
    }

    /** `for (const <pattern> of <iterable>) {`. Returns the names it binds, or nothing if it could not be written. */
    protected _writeForHead(expr: SourceText, scope: readonly string[]): string[] | undefined {
        if (!expr.text || expr.text.includes(HOLE_MARKER)) {
            return undefined;
        }
        let analysis;
        try {
            analysis = analyzeForExpression(expr.text, [...scope]);
        } catch (err) {
            this._reportInvalid(expr, err);

            return undefined;
        }
        this.out.append('for (const ');
        this._writeRewritten({ expr, refs: analysis.references, range: analysis.pattern });
        this.out.append(` ${analysis.operator} `);
        this._writeRewritten({ expr, refs: analysis.references, range: analysis.iterable });
        this.out.append(') {\n');

        return analysis.boundNames;
    }

    protected _writeCondition(keyword: 'if' | 'else if', expr: SourceText, scope: readonly string[]) {
        this.out.append(`${keyword} (`);
        if (!this._writeExpression(expr, scope)) {
            this.out.append('__civAny');
        }
        this.out.append(') {\n');
    }

    /** `(<expr>);` */
    protected _writeStatement(expr: SourceText, scope: readonly string[]): boolean {
        if (!this._checkableBody(expr)) {
            // Empty: the runtime skips it too.
            return false;
        }
        this.out.append('(');
        const written = this._writeExpression(expr, scope);
        this.out.append(written ? ');\n' : '__civAny);\n');

        return written;
    }

    /**
     * `*model`: the expression must be assignable. Written unparenthesized, as the runtime writes
     * it (`${target} = arguments[1]`), so precedence matches and errors start on template text.
     */
    protected _writeModel(expr: SourceText, scope: readonly string[]) {
        const body = this._checkableBody(expr);
        if (!body) {
            return;
        }
        let refs: ScopeReference[];
        try {
            // Analyzed as the assignment the runtime compiles, so a target that cannot be assigned is a syntax error here too.
            refs = collectScopeReferences(`${body.text} = ${MODEL_VALUE}`, [...scope, MODEL_VALUE]);
        } catch (err) {
            this._reportInvalid(body, err);

            return;
        }
        this._writeRewritten({ expr: body, refs, range: { start: 0, end: body.length } });
        this.out.append(' = __civAny;\n');
    }

    /** An event handler or element reference: the expression sees `$element`, and `$event` for events. */
    protected _writeHandler(handler: { expr: SourceText; scope: readonly string[]; tagName: string; eventType?: string; }) {
        const locals = ['$element'];
        this.out.append(`{\nconst $element = null! as __CivElement<${JSON.stringify(handler.tagName)}>;\n`);
        if (handler.eventType) {
            locals.push('$event');
            this.out.append(`const $event = null! as ${handler.eventType};\n`);
        }
        this._writeStatement(handler.expr, [...handler.scope, ...locals]);
        this.out.append('}\n');
    }

    /** Writes an expression with its free identifiers resolved through `__s`. Returns false when it cannot be checked. */
    protected _writeExpression(expr: SourceText, scope: readonly string[]): boolean {
        const body = this._checkableBody(expr);
        if (!body) {
            return false;
        }
        let refs: ScopeReference[];
        try {
            refs = collectScopeReferences(body.text, [...scope]);
        } catch (err) {
            this._reportInvalid(body, err);

            return false;
        }
        this._writeRewritten({ expr: body, refs, range: { start: 0, end: body.length } });

        return true;
    }

    /** The expression without a trailing `;` (the runtime strips it), unless it is empty or has a `${}` hole. */
    protected _checkableBody(expr: SourceText): SourceText | undefined {
        const text = stripTrailingSemicolon(expr.text);
        if (!text || text.includes(HOLE_MARKER)) {
            return undefined;
        }

        return expr.slice(0, text.length);
    }

    protected _writeRewritten(target: { expr: SourceText; refs: readonly ScopeReference[]; range: SourceRange; }) {
        const { expr, range } = target;
        let cursor = range.start;
        for (const ref of target.refs) {
            if (ref.start < range.start || ref.end > range.end) {
                continue;
            }
            this.out.appendSource(expr.slice(cursor, ref.start), { features: TEMPLATE_FEATURES });
            if (ref.shorthand) {
                this.out.append(`${ref.name}: `);
            }
            if (ref.parens) {
                this.out.append('(');
            }
            const name = expr.slice(ref.start, ref.end);
            if (this.access === 'property') {
                this.out.append('__s.').appendSource(name, { features: TEMPLATE_FEATURES });
            } else {
                this.out.appendAnchored('__s["', name).appendSource(name, { features: TEMPLATE_FEATURES }).append('"]');
            }
            if (ref.parens) {
                this.out.append(')');
            }
            cursor = ref.end;
        }
        this.out.appendSource(expr.slice(cursor, range.end), { features: TEMPLATE_FEATURES });
    }

    /**
     * A named binding written with capitals in an HTML template: the parser lower-cases it, so
     * `.fooBar` binds `foobar`. Kebab case is turned into camel case, where it can spell the name.
     */
    protected _reportCase(attr: TemplateAttribute) {
        const written = attr.writtenName.text;
        const kebab = toKebabCase(written);
        const fix = kebabCaseToCamelCase(kebab) === written ?
            `Write '${kebab}' instead, or use an xhtml template, which keeps their case.` :
            'Use an xhtml template, which keeps their case.';
        const at = attr.writtenName.originalRange(0, attr.writtenName.length);
        this.diagnostics.push({
            messageText: `'${written}' is read as '${attr.name}': HTML lower-cases attribute names. ${fix}`,
            start: at.start,
            length: at.end - at.start,
            code: DIAGNOSTIC_ATTRIBUTE_CASE,
        });
    }

    protected _reportInvalid(expr: SourceText, err: unknown) {
        const pos = typeof (err as { pos?: unknown; })?.pos === 'number' ? (err as { pos: number; }).pos : 0;
        const at = expr.originalRange(pos, Math.min(pos + 1, expr.length));
        let message = err instanceof Error ? err.message : String(err);
        // acorn appends "(line:column)" of its own wrapped input, which means nothing here.
        const loc = (err as { loc?: unknown; })?.loc;
        if (loc && message.endsWith(')') && message.lastIndexOf(' (') > 0) {
            message = message.slice(0, message.lastIndexOf(' ('));
        }
        this.diagnostics.push({
            messageText: `Invalid template expression: ${message}`,
            start: at.start,
            length: Math.max(0, at.end - at.start),
            code: DIAGNOSTIC_INVALID_EXPRESSION,
        });
    }
}
