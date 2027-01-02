import { analyzeForExpression, collectScopeReferences, type ScopeReference } from '@civkit/fe-aot/expr';
import { kebabCaseToCamelCase, toKebabCase } from '@civkit/fe/casing';
import { stripTrailingSemicolon } from '@civkit/fe/jit';
import { attrToTrait, parseEventHandler, parseMagicAttr, parseMagicDocumentEventHandler, parseMagicEventHandler, parseMagicProp, stringProps, type Traits } from '@civkit/fe/protocol';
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

/**
 * Language features for an `:attr` or `@event` name, which leads to the element's property or the
 * event map's entry of that name. Renaming is left out: the attribute keeps its own spelling, in kebab case.
 */
const BINDING_NAME_FEATURES = SpanMapFeature.Hover | SpanMapFeature.Definition | SpanMapFeature.TypeDefinition
    | SpanMapFeature.References | SpanMapFeature.DocumentHighlights;
/**
 * An `@event` name navigates and describes only: a custom event, which no event map declares, gets
 * nothing, where references and highlights would still find the name as a string.
 */
const EVENT_NAME_FEATURES = SpanMapFeature.Hover | SpanMapFeature.Definition | SpanMapFeature.TypeDefinition;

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
    // The events a child component declares: its `static events`, unless that is only the base's, and each `@Emits`
    // argument, which the mapper keeps as `__civEmits0`, …. Each is a map of event names to event classes.
    'type __CivOwnEvents<M> = string extends keyof M ? never : M;',
    'type __CivEventMaps<C> = __CivOwnEvents<C extends { events: infer M } ? M : never> | C[keyof C & `__civEmits${number}`];',
    'type __CivEventOf<T> = T extends readonly (infer E)[] ? __CivEventOf<E> : T extends abstract new (...args: any) => infer I ? I : never;',
    'type __CivDeclaredEvent<M, K> = M extends unknown ? K extends keyof M ? __CivEventOf<M[K]> : never : never;',
    // Any of the classes declared for the name, or the standard event of that name; neither, then `__CivEvent`.
    'type __CivComponentEvent<C, K extends string> = [__CivDeclaredEvent<__CivEventMaps<C>, K>] extends [never] ? __CivEvent<K>'
    + ' : __CivDeclaredEvent<__CivEventMaps<C>, K> | (K extends keyof HTMLElementEventMap ? HTMLElementEventMap[K] : never);',
    // Where an event name on a child component is declared: the standard map, and each of the component's.
    'type __CivAllOf<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;',
    'type __CivComponentEventMap<C> = HTMLElementEventMap & __CivAllOf<__CivEventMaps<C>>;',
    'type __CivDocumentEvent<K extends string> = K extends keyof DocumentEventMap ? DocumentEventMap[K] : CustomEvent<any>;',
    'type __CivElement<K extends string> = K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K]'
    + ' : K extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[K] : HTMLElement;',
    // What a `.prop` binding is checked against: the element the tag names; any other tag is not checked.
    'type __CivTarget<K extends string> = K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K]'
    + ' : K extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[K] : any;',
    // `:attr`: set as the attribute's text, `null` and `undefined` as `''`.
    'type __CivAttr = string | number | bigint | boolean | null | undefined;',
    // What an `:attr` or `@event` name is looked up in, any name allowed: it leads to the declaration, if there is one.
    'type __CivNamed<T> = T & { [name: string]: unknown };',
    // `:class`, and DOMTokenList properties: a class string, an array of class names, or an object of class names to toggle.
    'type __CivClass = string | object | boolean | null | undefined;',
    // `:style`, and `.style`: css text, an array of declarations, or an object of them. Only names the declaration has are set.
    'type __CivStyleValue = string | number | null | undefined;',
    'type __CivStyleProps = { [K in keyof CSSStyleDeclaration]?: __CivStyleValue };',
    'interface __CivStyleObject extends __CivStyleProps { [K: `${string}-${string}`]: __CivStyleValue; }',
    'type __CivStyle = string | readonly string[] | false | null | undefined | __CivStyleObject;',
    // `.prop` on an element, by the type it reads as. A boolean property takes a nullable value as false.
    'type __CivProp<T> = T extends DOMTokenList ? __CivClass : T extends CSSStyleDeclaration ? __CivStyle'
    + ' : T extends boolean ? T | null | undefined : T;',
    'const __civSet: <T>(value: T) => void = null!;',
    // An event handler or element reference: any value, but a function must take what the runtime calls it with,
    // and the component as `this` where it declares a `this`. `@click="store.save"` with `save(this: Store)` is wrong.
    'type __CivHandler<V, A> = [Extract<V, (...args: never) => unknown>] extends [(this: __CivHost, arg: A) => unknown]'
    + ' ? unknown : Exclude<V, (...args: never) => unknown> | ((this: __CivHost, arg: A) => unknown);',
    // The first signature types the parameter of an arrow function written in place, as in `($ev) => save($ev)`.
    // In the second, `A` is taken from `arg` alone: a handler's parameter does not widen it.
    'const __civHandler: { <A>(arg: A, value: (this: __CivHost, arg: A) => unknown): void;'
    + ' <A, V>(arg: A, value: V & __CivHandler<V, NoInfer<A>>): void; } = null!;',
    'const __civAny: any = undefined;',
].join('\n');

interface ElementTrait {
    attr: TemplateAttribute;
    trait: Traits[number];
    /** The attribute value, trimmed as the runtime trims it. */
    expr: SourceText;
}

/** The type of an element, by its tag name. */
function elementType(elem: TemplateElement) {
    return `__CivElement<${JSON.stringify(elem.tagName)}>`;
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
        this.out.append(`${PRELUDE}\ntype __CivHost = ${hostType};\nconst __s = this as unknown as __CivScope<__CivHost>;\n`);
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

        for (const { attr, trait, expr } of traits) {
            switch (trait[0]) {
                case 'attr':
                    this._writeAttr({ elem, classRef, attr, name: trait[1], expr, scope });
                    break;
                case 'prop':
                    this._writeProp({ elem, classRef, attr, name: trait[1], expr, scope });
                    break;
                case 'bind':
                case 'html':
                    this._writeStatement(expr, scope);
                    break;
                case 'model':
                    this._writeModel(expr, scope);
                    break;
                case 'event':
                    // On a child component, the events it declares too.
                    this._writeBindingName({
                        type: classRef ? `__CivComponentEventMap<typeof ${classRef}>` : 'HTMLElementEventMap',
                        attr, name: trait[1], rest: parseMagicEventHandler(attr.name), event: true,
                    });
                    this._writeHandler({
                        expr, scope, elementType: elementType(elem),
                        eventType: classRef ? `__CivComponentEvent<typeof ${classRef}, ${JSON.stringify(trait[1])}>` : `__CivEvent<${JSON.stringify(trait[1])}>`,
                    });
                    break;
                case 'documentEvent':
                    // The runtime listens on the document, and gives it as `$element`.
                    this._writeBindingName({ type: 'DocumentEventMap', attr, name: trait[1], rest: parseMagicDocumentEventHandler(attr.name), event: true });
                    this._writeHandler({ expr, scope, elementType: 'Document', eventType: `__CivDocumentEvent<${JSON.stringify(trait[1])}>` });
                    break;
                case 'ref':
                    this._writeHandler({ expr, scope, elementType: elementType(elem) });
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
                traits.push({ attr, trait, expr });
                if (!this.xml && NAMED_TRAITS.has(trait[0]) && attr.writtenName.text !== attr.name) {
                    this._reportCase(attr);
                }
            }
        }

        return traits;
    }

    /**
     * `:attr`: the runtime sets the value as the attribute's text, and `:class` / `:style` through
     * the element's `classList` / `style`. Written as `__civSet<Type>(<expr>);`.
     * Its name leads to the element's property of that name, and on a child component to the
     * component's own, as an `@Attr` property declares it.
     */
    protected _writeAttr(attr: {
        elem: TemplateElement; classRef: string | undefined; attr: TemplateAttribute; name: string;
        expr: SourceText; scope: readonly string[];
    }) {
        const elemType = `__CivElement<${JSON.stringify(attr.elem.tagName)}>`;
        this._writeBindingName({
            type: attr.classRef ? `(typeof ${attr.classRef}.prototype) & ${elemType}` : elemType,
            attr: attr.attr, name: attr.name, rest: parseMagicAttr(attr.attr.name),
        });
        if (!this._checkableBody(attr.expr)) {
            return;
        }
        const type = attr.name === 'class' ? '__CivClass' : attr.name === 'style' ? '__CivStyle' : '__CivAttr';
        this.out.append(`__civSet<${type}>(`);
        this._writeValue(attr.expr, attr.scope);
    }

    /**
     * The name of an `:attr` or `@event` binding, as `__civSet<__CivNamed<HTMLElementEventMap>["click"]>(null!);`:
     * it leads to the declaration of that name in `type` where there is one, and is not reported where there is none.
     * `rest` is the attribute name after its prefix: the name, then, for an event, any modifiers (`keydown.prevent`).
     */
    protected _writeBindingName(binding: { type: string; attr: TemplateAttribute; name: string; rest: string | undefined; event?: boolean; }) {
        const rest = binding.rest;
        if (rest === undefined) {
            return;
        }
        const written = binding.attr.writtenName;
        const start = written.length - rest.length;
        let source = written.slice(start, start + (binding.event ? parseEventHandler(rest)[0] : rest).length);
        if (source.text !== binding.name) {
            // `:aria-label` is named `ariaLabel`.
            source = source.asAtom(binding.name);
        }
        // TypeScript's range for the name includes its quote: anchored, it starts at the name.
        this.out.append(`__civSet<__CivNamed<${binding.type}>`).appendAnchored('["', source)
            .appendSource(source, { features: binding.event ? EVENT_NAME_FEATURES : BINDING_NAME_FEATURES }).append('"]>(null!);\n');
    }

    /**
     * `.prop`: the runtime sets the property on the element, or on the instance of a child component.
     * Written as `__civSet<Type>(<expr>);`, the type naming the property, which maps to its name in
     * the attribute: `typeof __e.value` on an element, `(typeof TaskItem.prototype)["task"]` on a
     * component, by element access so that its private members are reached as the runtime does.
     */
    protected _writeProp(prop: {
        elem: TemplateElement; classRef: string | undefined; attr: TemplateAttribute; name: string;
        expr: SourceText; scope: readonly string[];
    }) {
        if (!this._checkableBody(prop.expr)) {
            return;
        }
        const written = prop.attr.writtenName;
        let name = written.slice(written.length - (parseMagicProp(prop.attr.name) ?? '').length);
        if (name.text !== prop.name) {
            // `.filter-key` sets `filterKey`.
            name = name.asAtom(prop.name);
        }
        if (prop.classRef) {
            this.out.append(`__civSet<(typeof ${prop.classRef}.prototype)`)
                .appendAnchored('["', name).appendSource(name, { features: TEMPLATE_FEATURES }).append('"]>(');
            this._writeValue(prop.expr, prop.scope);

            return;
        }
        this.out.append(`{\nconst __e = null! as __CivTarget<${JSON.stringify(prop.elem.tagName)}>;\n`)
            .append('__civSet<__CivProp<typeof __e.').appendSource(name, { features: TEMPLATE_FEATURES })
            // The runtime sets these to `''` for `null` and `undefined`.
            .append(stringProps.has(prop.name) ? '> | null | undefined>(' : '>>(');
        this._writeValue(prop.expr, prop.scope);
        this.out.append('}\n');
    }

    /**
     * `(<expr>));`, closing a call. TypeScript reports a wrong argument from its start, which would be
     * the synthesized `__s.` of `__s.count`: the `(` before it reports from the template text instead.
     */
    protected _writeValue(expr: SourceText, scope: readonly string[]) {
        this.out.appendAnchored('(', expr);
        if (!this._writeExpression(expr, scope)) {
            this.out.append('__civAny');
        }
        this.out.append('));\n');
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

    /**
     * An event handler or element reference: the expression sees `$element`, and `$event` for events.
     * When its value is a function, the runtime calls it with the event, or for a reference with the
     * element: `__civHandler($event, (<expr>));` checks that the function takes it.
     */
    protected _writeHandler(handler: { expr: SourceText; scope: readonly string[]; elementType: string; eventType?: string; }) {
        if (!this._checkableBody(handler.expr)) {
            return;
        }
        const locals = ['$element'];
        this.out.append(`{\nconst $element = null! as ${handler.elementType};\n`);
        if (handler.eventType) {
            locals.push('$event');
            this.out.append(`const $event = null! as ${handler.eventType};\n`);
        }
        this.out.append(`__civHandler(${handler.eventType ? '$event' : '$element'}, `);
        this._writeValue(handler.expr, [...handler.scope, ...locals]);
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
