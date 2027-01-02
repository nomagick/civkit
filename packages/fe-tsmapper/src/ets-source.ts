import { API, ScriptKind } from 'typescript/sync';
import {
    isCallExpression,
    isClassDeclaration,
    isClassExpression,
    isDecorator,
    isIdentifier,
    isNoSubstitutionTemplateLiteral,
    isObjectLiteralExpression,
    isPropertyAccessExpression,
    isPropertyAssignment,
    isPropertyDeclaration,
    isPropertySignatureDeclaration,
    isShorthandPropertyAssignment,
    isSourceFile,
    isStringLiteral,
    isTaggedTemplateExpression,
    isTypeLiteralNode,
    isTypeQueryNode,
    isVariableDeclaration,
    NodeFlags,
    SyntaxKind,
    type ClassLikeDeclaration,
    type Expression,
    type NoSubstitutionTemplateLiteral,
    type Node,
    type SourceFile,
    type TaggedTemplateExpression,
    type TemplateLiteralLikeNode,
    type TypeNode,
} from 'typescript/ast';
import { SourceText, type DerivedPart, type SourceRange } from './source-text.ts';

/** Stands in for a `${…}` hole in template text; expressions containing it are not checked. */
export const HOLE_MARKER = '\ue000';

/**
 * A child component resolved by tag name: from a class's `@ResolveComponents({ key: value })` or
 * `static components = { … }`, or from a template's `html<Host, { key: typeof value }>`.
 */
export interface EtsComponentEntry {
    /** The key, which the runtime matches against tag names regardless of case. */
    key: string;
    /** The name of the component class (`TaskItem`, `rows.TaskRow`). */
    value: SourceRange;
}

export interface EtsClass {
    /** Absent for anonymous class expressions. */
    name?: string;
    /** The child components it declares itself; inherited ones are not followed. */
    components: EtsComponentEntry[];
    /** The argument of each of its `@Emits({ … })` decorators: the events it declares. */
    emits: SourceRange[];
    /** Declared with `declare`, or inside an ambient context: nothing there runs. */
    ambient: boolean;
    /** Declared at the top level of the file, where the whole file can name it. */
    topLevel: boolean;
    /** Offset of the `}` closing the class body; absent while it is missing, as during an edit. */
    bodyEnd?: number;
    /** Names its decorators and property initializers refer to: the templates set on it, among others. */
    references: Set<string>;
}

export interface EtsTemplate {
    /** The tag function's name, as in `xhtml` for xhtml`...`. */
    tag: string;
    /** The first type argument, the host, as in html<TaskItem>`...`. */
    typeArgument?: SourceRange;
    /** Child components from the second type argument, as in html<TaskList, { TaskItem: typeof TaskItem }>`...`. */
    components: EtsComponentEntry[];
    /** The template literal, backticks included. */
    literal: SourceRange;
    /** The expressions in its `${…}` holes. */
    holes: SourceRange[];
    /** The innermost class whose declaration (decorators included) contains the template. */
    container?: EtsClass;
    /**
     * The class the template is decorated on or set to: for a template held by a variable
     * (`const tpl = html\`…\``), the first class whose decorators or property initializers name
     * that variable; otherwise its container.
     */
    host?: EtsClass;
    /** The template's value as the tag function receives it, holes replaced by {@link HOLE_MARKER}. */
    text: SourceText;
}

/** Parses TypeScript through the project's own TypeScript (7.1+) API, started on first use. */
export class TypeScriptParser {
    protected _api?: API;

    get api(): API {
        this._api ??= new API({});

        return this._api;
    }

    parse<T>(file: { fileName: string; text: string; scriptKind?: ScriptKind; }, read: (sourceFile: SourceFile) => T): T {
        const retained = this.api.createSourceFile(file.fileName, file.text, { scriptKind: file.scriptKind ?? ScriptKind.TS });
        try {
            return read(retained.sourceFile);
        } finally {
            retained.dispose();
        }
    }

    close() {
        this._api?.close();
        this._api = undefined;
    }
}

/** Template value parts: the raw content of each literal part, in file offsets, with its cooked text. */
interface LiteralPart {
    range: SourceRange;
    cooked: string | undefined;
}

/**
 * The tagged templates of an `.ets` file (TypeScript whose `html` templates are type-checked),
 * read from its syntax tree.
 */
export class EtsSourceFile {
    readonly templates: EtsTemplate[] = [];
    /** Every class of the file, in order. */
    readonly classes: EtsClass[] = [];

    constructor(
        readonly fileName: string,
        readonly text: string,
        readonly tags: ReadonlySet<string>,
    ) { }

    /** Templates held by a variable, by the variable's name. Names are not scoped: the first one declared wins. */
    protected readonly _bound = new Map<string, EtsTemplate>();

    read(parser: TypeScriptParser): this {
        parser.parse({ fileName: this.fileName, text: this.text }, (sourceFile) => this._visit(sourceFile, undefined));
        for (const [name, template] of this._bound) {
            template.host = this.classes.find((cls) => cls.references.has(name)) ?? template.host;
        }

        return this;
    }

    protected _visit(node: Node, container: EtsClass | undefined): void {
        let template: EtsTemplate | undefined;
        if (isClassDeclaration(node) || isClassExpression(node)) {
            container = this._readClass(node);
            this.classes.push(container);
        } else if (isTaggedTemplateExpression(node)) {
            template = this._readTemplate(node, container);
        }
        node.forEachChild((child) => {
            this._visit(child, container);
        });
        const parent = node.parent;
        if (template && isVariableDeclaration(parent) && parent.initializer?.pos === node.pos && isIdentifier(parent.name)) {
            if (!this._bound.has(parent.name.text)) {
                this._bound.set(parent.name.text, template);
            }
        }
    }

    protected _readClass(node: ClassLikeDeclaration): EtsClass {
        const declared = node.getModifiers()?.some((m) => m.kind === SyntaxKind.DeclareKeyword) ?? false;
        const closingBrace = node.end - 1;

        return {
            name: node.name?.text,
            components: this._readComponents(node),
            emits: this._readEmits(node),
            ambient: declared || (node.flags & NodeFlags.Ambient) !== 0,
            topLevel: isSourceFile(node.parent),
            bodyEnd: this.text[closingBrace] === '}' ? closingBrace : undefined,
            references: this._readReferences(node),
        };
    }

    /** The names a class's decorators and property initializers refer to. */
    protected _readReferences(node: ClassLikeDeclaration): Set<string> {
        const names = new Set<string>();
        const collect = (expr: Node) => {
            if (isIdentifier(expr)) {
                names.add(expr.text);
            } else if (isPropertyAccessExpression(expr)) {
                collect(expr.expression);
            } else if (isPropertyAssignment(expr)) {
                collect(expr.initializer);
            } else if (!isClassExpression(expr)) {
                expr.forEachChild(collect);
            }
        };
        for (const modifier of node.modifiers ?? []) {
            if (isDecorator(modifier)) {
                collect(modifier.expression);
            }
        }
        for (const member of node.members) {
            if (isPropertyDeclaration(member) && member.initializer) {
                collect(member.initializer);
            }
        }

        return names;
    }

    /** The arguments of `@Emits(…)` decorators. */
    protected _readEmits(node: ClassLikeDeclaration): SourceRange[] {
        const ranges: SourceRange[] = [];
        for (const modifier of node.modifiers ?? []) {
            if (!isDecorator(modifier) || !isCallExpression(modifier.expression)) {
                continue;
            }
            const call = modifier.expression;
            const callee = isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
            const arg = call.arguments[0];
            if (isIdentifier(callee) && callee.text === 'Emits' && arg) {
                ranges.push({ start: arg.getStart(), end: arg.end });
            }
        }

        return ranges;
    }

    /** Entries of `@ResolveComponents({ … })` decorators and of a `static components = { … }` initializer. */
    protected _readComponents(node: ClassLikeDeclaration): EtsComponentEntry[] {
        const entries: EtsComponentEntry[] = [];
        for (const modifier of node.modifiers ?? []) {
            if (!isDecorator(modifier) || !isCallExpression(modifier.expression)) {
                continue;
            }
            const call = modifier.expression;
            const callee = isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
            if (isIdentifier(callee) && callee.text === 'ResolveComponents' && call.arguments[0]) {
                entries.push(...this._readComponentMap(call.arguments[0]));
            }
        }
        for (const member of node.members) {
            if (!isPropertyDeclaration(member) || !member.initializer || !isIdentifier(member.name) || member.name.text !== 'components') {
                continue;
            }
            if (member.getModifiers()?.some((m) => m.kind === SyntaxKind.StaticKeyword)) {
                entries.push(...this._readComponentMap(member.initializer));
            }
        }

        return entries;
    }

    /**
     * `{ TaskItem, 'task-row': rows.TaskRow }`. Only values that name a class (`A`, `a.B`) are
     * kept: spread, computed keys and other expressions are skipped.
     */
    protected _readComponentMap(expr: Expression): EtsComponentEntry[] {
        if (!isObjectLiteralExpression(expr)) {
            return [];
        }
        const entries: EtsComponentEntry[] = [];
        for (const prop of expr.properties) {
            if (isShorthandPropertyAssignment(prop) && isIdentifier(prop.name)) {
                entries.push({ key: prop.name.text, value: { start: prop.name.getStart(), end: prop.name.end } });
            } else if (isPropertyAssignment(prop) && isEntityName(prop.initializer)) {
                const name = prop.name;
                if (isIdentifier(name) || isStringLiteral(name) || isNoSubstitutionTemplateLiteral(name)) {
                    entries.push({ key: name.text, value: { start: prop.initializer.getStart(), end: prop.initializer.end } });
                }
            }
        }

        return entries;
    }

    /** `{ TaskItem: typeof TaskItem; 'task-row': typeof rows.TaskRow }`; other members are skipped. */
    protected _readComponentType(type: TypeNode | undefined): EtsComponentEntry[] {
        if (!type || !isTypeLiteralNode(type)) {
            return [];
        }
        const entries: EtsComponentEntry[] = [];
        for (const member of type.members) {
            if (!isPropertySignatureDeclaration(member) || !member.type || !isTypeQueryNode(member.type)) {
                continue;
            }
            const name = member.name;
            if (isIdentifier(name) || isStringLiteral(name) || isNoSubstitutionTemplateLiteral(name)) {
                const exprName = member.type.exprName;
                entries.push({ key: name.text, value: { start: exprName.getStart(), end: exprName.end } });
            }
        }

        return entries;
    }

    protected _readTemplate(node: TaggedTemplateExpression, container: EtsClass | undefined): EtsTemplate | undefined {
        if (!isIdentifier(node.tag) || !this.tags.has(node.tag.text)) {
            return undefined;
        }
        const typeArg = node.typeArguments?.[0];
        const parts: LiteralPart[] = [];
        const holes: SourceRange[] = [];
        const template = node.template;
        if (isNoSubstitutionTemplateLiteral(template)) {
            parts.push(this._literalPart(template, 1));
        } else {
            parts.push(this._literalPart(template.head, 2));
            for (const span of template.templateSpans) {
                holes.push({ start: span.expression.getStart(), end: span.expression.end });
                parts.push(this._literalPart(span.literal, span.literal.kind === SyntaxKind.TemplateTail ? 1 : 2));
            }
        }

        const read: EtsTemplate = {
            tag: node.tag.text,
            typeArgument: typeArg ? { start: typeArg.getStart(), end: typeArg.end } : undefined,
            components: this._readComponentType(node.typeArguments?.[1]),
            literal: { start: template.getStart(), end: template.end },
            holes,
            container,
            host: container,
            text: this._cook(parts),
        };
        this.templates.push(read);

        return read;
    }

    /** A literal part's content: after its opening `` ` `` or `}`, before its closing `` ` `` or `${`. */
    protected _literalPart(node: TemplateLiteralLikeNode | NoSubstitutionTemplateLiteral, closerLength: number): LiteralPart {
        return {
            range: { start: node.getStart() + 1, end: node.end - closerLength },
            cooked: node.text,
        };
    }

    /**
     * The template's cooked value mapped to the file: escape sequences map to themselves as a
     * whole, holes become {@link HOLE_MARKER}. TypeScript's own cooked text is the reference;
     * where ours differs, the part maps as one unit.
     */
    protected _cook(parts: LiteralPart[]): SourceText {
        const file = SourceText.verbatim(this.text);
        const derived: DerivedPart[] = [];
        parts.forEach((part, idx) => {
            if (idx > 0) {
                derived.push({ start: parts[idx - 1].range.end, end: part.range.start, text: HOLE_MARKER });
            }
            const escapes = cookEscapes(this.text, part.range);
            const ours = escapes.map((p) => p.text ?? this.text.slice(p.start, p.end)).join('');
            if (part.cooked === undefined || ours === part.cooked) {
                derived.push(...escapes);
            } else {
                derived.push({ start: part.range.start, end: part.range.end, text: part.cooked });
            }
        });

        return file.derive(derived);
    }
}

/** `A`, or `a.b.C`: a name usable in a type query. */
function isEntityName(node: Node): boolean {
    while (isPropertyAccessExpression(node)) {
        if (!isIdentifier(node.name)) {
            return false;
        }
        node = node.expression;
    }

    return isIdentifier(node);
}

const SINGLE_CHARACTER_ESCAPES: Record<string, string> = {
    'n': '\n', 't': '\t', 'r': '\r', 'b': '\b', 'f': '\f', 'v': '\v', '0': '\0',
};

function isHexDigit(ch: string | undefined): boolean {
    return ch !== undefined && ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'));
}

/**
 * Splits raw template literal text into kept runs and decoded escape sequences (and line
 * terminators, which template literals normalize to `\n`).
 */
function cookEscapes(text: string, range: SourceRange): DerivedPart[] {
    const parts: DerivedPart[] = [];
    let runStart = range.start;
    const decode = (start: number, end: number, cooked: string) => {
        if (start > runStart) {
            parts.push({ start: runStart, end: start });
        }
        parts.push({ start, end, text: cooked });
        runStart = end;
    };

    let i = range.start;
    while (i < range.end) {
        const ch = text[i];
        if (ch === '\r') {
            const end = text[i + 1] === '\n' ? i + 2 : i + 1;
            decode(i, end, '\n');
            i = end;
            continue;
        }
        if (ch !== '\\') {
            i++;
            continue;
        }
        const next = text[i + 1];
        if (next === 'u' && text[i + 2] === '{') {
            const close = text.indexOf('}', i + 3);
            const end = close < 0 || close >= range.end ? range.end : close + 1;
            decode(i, end, String.fromCodePoint(parseInt(text.slice(i + 3, end - 1), 16) || 0));
            i = end;
        } else if (next === 'u' || next === 'x') {
            const digits = next === 'u' ? 4 : 2;
            let end = i + 2;
            while (end < i + 2 + digits && isHexDigit(text[end])) {
                end++;
            }
            decode(i, end, String.fromCharCode(parseInt(text.slice(i + 2, end), 16) || 0));
            i = end;
        } else if (next === '\r') {
            const end = text[i + 2] === '\n' ? i + 3 : i + 2;
            decode(i, end, '');
            i = end;
        } else if (next === '\n' || next === '\u2028' || next === '\u2029') {
            decode(i, i + 2, '');
            i += 2;
        } else {
            decode(i, i + 2, SINGLE_CHARACTER_ESCAPES[next] ?? next ?? '');
            i += 2;
        }
    }
    if (range.end > runStart) {
        parts.push({ start: runStart, end: range.end });
    }

    return parts;
}
