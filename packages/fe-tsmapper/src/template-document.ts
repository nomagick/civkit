import { DecodingMode, HtmlEntityDecoder } from 'entities/decode';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { SourceText, type DerivedPart, type SourceRange } from './source-text.ts';

export interface TemplateAttribute {
    /** The attribute name as the DOM reports it (lower-cased by the HTML parser). */
    name: string;
    /** The name as written in the source, in its original case. */
    writtenName: SourceText;
    /** The decoded value. */
    value: SourceText;
}

export interface TemplateElement {
    kind: 'element';
    /** Lower-cased tag name. */
    tagName: string;
    /** The tag name as written in the start tag; absent where the parser inserted the element. */
    startTagName?: SourceText;
    /** The tag name as written in the end tag, if there is one. */
    endTagName?: SourceText;
    attributes: TemplateAttribute[];
    children: TemplateNode[];
}

export interface TemplateTextNode {
    kind: 'text';
    /** The decoded text content. */
    text: SourceText;
}

export type TemplateNode = TemplateElement | TemplateTextNode;

/**
 * Decodes the character references in raw HTML text with the decoder parse5 itself uses, so
 * each decoded reference maps back to exactly the characters it consumed.
 */
export function decodeCharacterReferences(raw: SourceText, mode: DecodingMode): SourceText {
    const text = raw.text;
    const parts: DerivedPart[] = [];
    let decoded = '';
    const decoder = new HtmlEntityDecoder((codeUnit) => {
        decoded += String.fromCharCode(codeUnit);
    });

    let runStart = 0;
    let amp = text.indexOf('&');
    while (amp >= 0) {
        decoded = '';
        decoder.startEntity(mode);
        let consumed = decoder.write(text, amp + 1);
        if (consumed < 0) {
            consumed = decoder.end();
        }
        if (consumed > 0 && decoded) {
            if (amp > runStart) {
                parts.push({ start: runStart, end: amp });
            }
            parts.push({ start: amp, end: amp + consumed, text: decoded });
            runStart = amp + consumed;
        }
        amp = text.indexOf('&', Math.max(amp + 1, runStart));
    }
    if (runStart < text.length) {
        parts.push({ start: runStart, end: text.length });
    }

    return raw.derive(parts);
}

/** CR and CRLF become LF in the HTML input stream. */
function normalizeNewlines(raw: SourceText): SourceText {
    const text = raw.text;
    const parts: DerivedPart[] = [];
    let runStart = 0;
    let cr = text.indexOf('\r');
    while (cr >= 0) {
        if (cr > runStart) {
            parts.push({ start: runStart, end: cr });
        }
        const end = text[cr + 1] === '\n' ? cr + 2 : cr + 1;
        parts.push({ start: cr, end, text: '\n' });
        runStart = end;
        cr = text.indexOf('\r', end);
    }
    if (runStart < text.length) {
        parts.push({ start: runStart, end: text.length });
    }

    return raw.derive(parts);
}

/**
 * The decoded value of a raw range, matched to what the parser produced: unchanged text maps
 * one-to-one, decoded references map to themselves, and anything else maps as a whole.
 */
function reconcile(raw: SourceText, parsed: string, mode: DecodingMode): SourceText {
    if (raw.text === parsed) {
        return raw;
    }
    const decoded = decodeCharacterReferences(normalizeNewlines(raw), mode);
    if (decoded.text === parsed) {
        return decoded;
    }

    return raw.asAtom(parsed);
}

function isHtmlWhitespace(ch: string | undefined): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r';
}

/**
 * Where the value sits in a raw attribute (`name`, `name=value`, `name="value"`), given the
 * attribute's name length. Attribute names never contain `=` past their first character.
 */
function attributeValueRange(rawAttr: string, nameLength: number): SourceRange | undefined {
    let i = nameLength;
    while (isHtmlWhitespace(rawAttr[i])) {
        i++;
    }
    if (rawAttr[i] !== '=') {
        return undefined;
    }
    i++;
    while (isHtmlWhitespace(rawAttr[i])) {
        i++;
    }
    const quote = rawAttr[i];
    if (quote === '"' || quote === '\'') {
        const end = rawAttr.endsWith(quote) && rawAttr.length > i + 1 ? rawAttr.length - 1 : rawAttr.length;

        return { start: i + 1, end };
    }

    return { start: i, end: rawAttr.length };
}

/**
 * A template parsed as the runtime parses it (`DOMParser`, `text/html`), keeping where every
 * attribute value and text node came from. Comments and `<template>` contents are left out of
 * `nodes`, as the runtime's template walker does not visit them; comment text is kept in
 * `comments` for directives.
 */
export class TemplateDocument {
    readonly nodes: TemplateNode[];
    /** The text between `<!--` and `-->` of each comment, in document order. */
    readonly comments: SourceText[] = [];

    constructor(protected readonly source: SourceText) {
        const doc = parse(source.text, { sourceCodeLocationInfo: true });
        this.nodes = this._convertChildren(doc.childNodes);
    }

    protected _convertChildren(nodes: Tree.ChildNode[]): TemplateNode[] {
        const out: TemplateNode[] = [];
        for (const node of nodes) {
            if (node.nodeName === '#text') {
                const text = node as Tree.TextNode;
                const loc = text.sourceCodeLocation;
                if (loc) {
                    out.push({ kind: 'text', text: reconcile(this.source.slice(loc.startOffset, loc.endOffset), text.value, DecodingMode.Legacy) });
                }
                // Without a location the parser inserted the node: nothing in the source to check.
                continue;
            }
            if (node.nodeName === '#comment') {
                this._readComment(node as Tree.CommentNode);
                continue;
            }
            if ('tagName' in node) {
                out.push(this._convertElement(node as Tree.Element));
            }
        }

        return out;
    }

    protected _readComment(comment: Tree.CommentNode) {
        const loc = comment.sourceCodeLocation;
        if (!loc) {
            return;
        }
        const raw = this.source.slice(loc.startOffset, loc.endOffset);
        const opener = '<!--';
        const closer = '-->';
        if (!raw.text.startsWith(opener)) {
            return;
        }
        const end = raw.text.endsWith(closer) ? raw.length - closer.length : raw.length;
        this.comments.push(raw.slice(opener.length, end));
    }

    protected _convertElement(elem: Tree.Element): TemplateElement {
        const attributes: TemplateAttribute[] = [];
        const attrLocs = elem.sourceCodeLocation?.attrs;
        for (const attr of elem.attrs) {
            const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
            const loc = attrLocs?.[name] ?? attrLocs?.[attr.name];
            if (!loc) {
                continue;
            }
            const rawAttr = this.source.slice(loc.startOffset, loc.endOffset);
            const valueRange = attributeValueRange(rawAttr.text, name.length);
            const rawValue = valueRange ? rawAttr.slice(valueRange.start, valueRange.end) : rawAttr.slice(rawAttr.length);
            attributes.push({
                name,
                writtenName: rawAttr.slice(0, name.length),
                value: reconcile(rawValue, attr.value, DecodingMode.Attribute),
            });
        }
        const children = elem.nodeName === 'template' ? [] : this._convertChildren(elem.childNodes);
        const loc = elem.sourceCodeLocation;

        return {
            kind: 'element',
            tagName: elem.tagName.toLowerCase(),
            startTagName: loc?.startTag && this._tagName(loc.startTag.startOffset + '<'.length, elem.tagName),
            endTagName: loc?.endTag && this._tagName(loc.endTag.startOffset + '</'.length, elem.tagName),
            attributes,
            children,
        };
    }

    /** The tag name written at `start`, if the source there spells it (in any case). */
    protected _tagName(start: number, tagName: string): SourceText | undefined {
        const name = this.source.slice(start, start + tagName.length);

        return name.text.toLowerCase() === tagName.toLowerCase() ? name : undefined;
    }
}
