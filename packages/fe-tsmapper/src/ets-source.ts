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
    isShorthandPropertyAssignment,
    isStringLiteral,
    isTaggedTemplateExpression,
    NodeFlags,
    SyntaxKind,
    type ClassLikeDeclaration,
    type Expression,
    type NoSubstitutionTemplateLiteral,
    type Node,
    type SourceFile,
    type TaggedTemplateExpression,
    type TemplateLiteralLikeNode,
} from 'typescript/ast';
import { SourceText, type DerivedPart, type SourceRange } from './source-text.ts';

/** Stands in for a `${…}` hole in template text; expressions containing it are not checked. */
export const HOLE_MARKER = '\ue000';

/** A child component a class resolves by tag name: `@ResolveComponents({ key: value })`, or `static components = { … }`. */
export interface EtsComponentEntry {
    /** The key, which the runtime matches against tag names regardless of case. */
    key: string;
    /** The value expression, the component class. */
    value: SourceRange;
}

export interface EtsClass {
    /** Absent for anonymous class expressions. */
    name?: string;
    /** The child components it declares itself; inherited ones are not followed. */
    components: EtsComponentEntry[];
    /** Declared with `declare`, or inside an ambient context: nothing there runs. */
    ambient: boolean;
    /** Offset of the `}` closing the class body; absent while it is missing, as during an edit. */
    bodyEnd?: number;
}

export interface EtsTemplate {
    /** The type argument, as in html<TaskItem>`...`. */
    typeArgument?: SourceRange;
    /** The template literal, backticks included. */
    literal: SourceRange;
    /** The expressions in its `${…}` holes. */
    holes: SourceRange[];
    /** The innermost class whose declaration (decorators included) contains the template. */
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

    read(parser: TypeScriptParser): this {
        parser.parse({ fileName: this.fileName, text: this.text }, (sourceFile) => this._visit(sourceFile, undefined));

        return this;
    }

    protected _visit(node: Node, host: EtsClass | undefined): void {
        if (isClassDeclaration(node) || isClassExpression(node)) {
            host = this._readClass(node);
            this.classes.push(host);
        } else if (isTaggedTemplateExpression(node)) {
            this._readTemplate(node, host);
        }
        node.forEachChild((child) => {
            this._visit(child, host);
        });
    }

    protected _readClass(node: ClassLikeDeclaration): EtsClass {
        const declared = node.getModifiers()?.some((m) => m.kind === SyntaxKind.DeclareKeyword) ?? false;
        const closingBrace = node.end - 1;

        return {
            name: node.name?.text,
            components: this._readComponents(node),
            ambient: declared || (node.flags & NodeFlags.Ambient) !== 0,
            bodyEnd: this.text[closingBrace] === '}' ? closingBrace : undefined,
        };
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

    protected _readTemplate(node: TaggedTemplateExpression, host: EtsClass | undefined) {
        if (!isIdentifier(node.tag) || !this.tags.has(node.tag.text)) {
            return;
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

        this.templates.push({
            typeArgument: typeArg ? { start: typeArg.getStart(), end: typeArg.end } : undefined,
            literal: { start: template.getStart(), end: template.end },
            holes,
            host,
            text: this._cook(parts),
        });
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
