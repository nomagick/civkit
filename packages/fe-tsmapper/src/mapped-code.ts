import { SpanMapFeature, SpanMapKind, type SpanMapSegment, type TransformResult, type VirtualExtension } from './protocol.ts';
import { SourceText } from './source-text.ts';

/**
 * Builds virtual TypeScript text together with its span map. Text appended with `append()`
 * is synthesized and maps nowhere; text appended from a {@link SourceText} maps back to the
 * original file, one-to-one where it is unchanged and as a whole where it was decoded.
 */
export class MappedCodeBuilder {
    protected _text: string = '';
    protected _mappings: SpanMapSegment[] = [];

    get text() {
        return this._text;
    }

    get length() {
        return this._text.length;
    }

    append(text: string): this {
        this._text += text;

        return this;
    }

    appendSource(source: SourceText): this {
        for (const piece of source.pieces) {
            const length = piece.end - piece.start;
            if (length <= 0) {
                continue;
            }
            const virtualStart = this._text.length + piece.start;
            if (piece.exact) {
                this._mappings.push([virtualStart, length, piece.originalStart, length, SpanMapKind.Verbatim]);
            } else {
                this._mappings.push([virtualStart, length, piece.originalStart, piece.originalEnd - piece.originalStart, SpanMapKind.Atom]);
            }
        }
        this._text += source.text;

        return this;
    }

    /**
     * Appends synthesized text that diagnostics should report on `anchor` (a range of the
     * original), while language features ignore it. For code that wraps template text, such as
     * the `__s["` of `__s["name"]`, where TypeScript reports on the whole wrapping expression.
     */
    appendAnchored(text: string, anchor: SourceText): this {
        if (text) {
            const original = anchor.originalRange(0, anchor.length);
            this._mappings.push([this._text.length, text.length, original.start, original.end - original.start, SpanMapKind.Atom, SpanMapFeature.None]);
            this._text += text;
        }

        return this;
    }

    /** Appends a range of the original file, unchanged. */
    appendOriginal(file: string, start: number, end: number): this {
        return this.appendSource(SourceText.verbatim(file, start, end));
    }

    build(extension: VirtualExtension = '.ts'): TransformResult {
        return {
            text: this._text,
            extension,
            mappings: [...this._mappings],
        };
    }
}
