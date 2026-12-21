import { SpanMapFeature, SpanMapKind, type SpanMapSegment, type TransformResult, type VirtualExtension } from './protocol.ts';
import { SourceText } from './source-text.ts';

/**
 * Language features for code copied from a template. Left out:
 * - the features that edit text (formatting, linked editing, auto-insert): they would compute
 *   their edits on the generated TypeScript, such as `__s.count` for `count`, and map them back
 *   into the template wrongly;
 * - inlay hints: TypeScript asks for them segment by segment, so a call that spans many template
 *   segments (the `@Template(...)` around a template) gets its hints repeated once per segment.
 */
export const TEMPLATE_FEATURES = SpanMapFeature.All &
    ~(SpanMapFeature.Formatting | SpanMapFeature.LinkedEditing | SpanMapFeature.AutoInsert | SpanMapFeature.InlayHints);

/**
 * Builds virtual TypeScript text together with its span map. Text appended with `append()`
 * is synthesized and maps nowhere; text appended from a {@link SourceText} maps back to the
 * original file, one-to-one where it is unchanged and as a whole where it was decoded.
 */
export class MappedCodeBuilder {
    protected _text: string = '';
    protected _mappings: SpanMapSegment[] = [];

    append(text: string): this {
        this._text += text;

        return this;
    }

    /**
     * Appends text from the original file. `features` limits the language features that apply
     * to it, such as {@link TEMPLATE_FEATURES} for template text; all apply by default.
     */
    appendSource(source: SourceText, options: { features?: number; } = {}): this {
        const features = options.features ?? SpanMapFeature.All;
        for (const piece of source.pieces) {
            const length = piece.end - piece.start;
            if (length <= 0) {
                continue;
            }
            const virtualStart = this._text.length + piece.start;
            const segment: SpanMapSegment = piece.exact ?
                [virtualStart, length, piece.originalStart, length, SpanMapKind.Verbatim] :
                [virtualStart, length, piece.originalStart, piece.originalEnd - piece.originalStart, SpanMapKind.Atom];
            if (features !== SpanMapFeature.All) {
                segment.push(features);
            }
            this._map(segment);
        }
        this._text += source.text;

        return this;
    }

    /**
     * Appends synthesized text that diagnostics should report from the start of `anchor` (a range
     * of the original), while language features ignore it. For code that wraps template text, such
     * as the `__s["` of `__s["name"]`, where TypeScript reports on the whole wrapping expression.
     * It maps to the empty range where `anchor` starts, so it overlaps nothing else.
     */
    appendAnchored(text: string, anchor: SourceText): this {
        if (text) {
            const original = anchor.originalRange(0, anchor.length);
            this._map([this._text.length, text.length, original.start, 0, SpanMapKind.Atom, SpanMapFeature.None]);
            this._text += text;
        }

        return this;
    }

    /** Appends a range of the original file, unchanged. */
    appendOriginal(file: string, start: number, end: number): this {
        return this.appendSource(SourceText.verbatim(file, start, end));
    }

    /**
     * Records a segment, unless its original range overlaps one already mapped: segments must be
     * disjoint in the original too. That happens when text that could not be mapped exactly (an
     * atom, such as template text with a stray end tag) is sliced: each slice maps to the whole
     * atom. The first slice keeps the mapping; the others stay unmapped.
     */
    protected _map(segment: SpanMapSegment) {
        const [, , start, length] = segment;
        if (!this._mappings.some(([, , s, l]) => overlap({ start, length }, { start: s, length: l }))) {
            this._mappings.push(segment);
        }
    }

    build(extension: VirtualExtension = '.ts'): TransformResult {
        return {
            text: this._text,
            extension,
            mappings: [...this._mappings],
        };
    }
}

/**
 * Whether two original ranges overlap. An empty range overlaps a range it lies strictly inside;
 * at either end, it only touches.
 */
function overlap(a: { start: number; length: number; }, b: { start: number; length: number; }): boolean {
    if (!a.length && !b.length) {
        return false;
    }
    if (!a.length) {
        return b.start < a.start && a.start < b.start + b.length;
    }
    if (!b.length) {
        return a.start < b.start && b.start < a.start + a.length;
    }

    return a.start < b.start + b.length && b.start < a.start + a.length;
}
