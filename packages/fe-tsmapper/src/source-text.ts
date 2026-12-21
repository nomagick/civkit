/**
 * A piece of a {@link SourceText}: a range of its text and the range of the original file it came from.
 */
export interface SourcePiece {
    start: number;
    end: number;
    originalStart: number;
    originalEnd: number;
    /** The text is identical to the original range, character for character. */
    exact: boolean;
}

export interface SourceRange {
    start: number;
    end: number;
}

/** A part of a derived text: a range of the base text, kept as is or replaced with `text`. */
export interface DerivedPart {
    start: number;
    end: number;
    text?: string;
}

/**
 * Text read out of a file, possibly decoded (template literal escapes, HTML character
 * references), that still knows where each of its characters came from.
 *
 * Template source passes through several decodings before an expression is found in it:
 * file -> template literal value -> attribute value -> expression. Each step derives a new
 * `SourceText`, so an expression's characters map straight back to the file.
 */
export class SourceText {
    constructor(
        readonly text: string,
        readonly pieces: readonly SourcePiece[],
    ) { }

    /** A range of a file, taken as is. */
    static verbatim(file: string, start: number = 0, end: number = file.length): SourceText {
        return new SourceText(file.slice(start, end), end > start ? [{
            start: 0,
            end: end - start,
            originalStart: start,
            originalEnd: end,
            exact: true,
        }] : []);
    }

    get length() {
        return this.text.length;
    }

    slice(start: number, end: number = this.text.length): SourceText {
        start = Math.max(0, Math.min(start, this.text.length));
        end = Math.max(start, Math.min(end, this.text.length));
        const pieces: SourcePiece[] = [];
        for (const piece of this.pieces) {
            if (piece.end <= start || piece.start >= end) {
                continue;
            }
            const s = Math.max(piece.start, start);
            const e = Math.min(piece.end, end);
            pieces.push(piece.exact ? {
                start: s - start,
                end: e - start,
                originalStart: piece.originalStart + (s - piece.start),
                originalEnd: piece.originalStart + (e - piece.start),
                exact: true,
            } : {
                start: s - start,
                end: e - start,
                originalStart: piece.originalStart,
                originalEnd: piece.originalEnd,
                exact: false,
            });
        }

        return new SourceText(this.text.slice(start, end), pieces);
    }

    /**
     * Derives a decoded text. `parts` cover this text in order; each keeps its range or
     * replaces it, and a replaced part maps, as a whole, to the original range of what it replaced.
     */
    derive(parts: readonly DerivedPart[]): SourceText {
        let text = '';
        const pieces: SourcePiece[] = [];
        for (const part of parts) {
            if (part.text === undefined) {
                const kept = this.slice(part.start, part.end);
                for (const piece of kept.pieces) {
                    pieces.push({ ...piece, start: piece.start + text.length, end: piece.end + text.length });
                }
                text += kept.text;
                continue;
            }
            if (!part.text) {
                continue;
            }
            const original = this.originalRange(part.start, part.end);
            pieces.push({
                start: text.length,
                end: text.length + part.text.length,
                originalStart: original.start,
                originalEnd: original.end,
                exact: false,
            });
            text += part.text;
        }

        return new SourceText(text, pieces);
    }

    /** This text with every character standing, as one unit, for the whole original range. */
    asAtom(text: string = this.text): SourceText {
        if (!text) {
            return new SourceText('', []);
        }
        const original = this.originalRange(0, this.text.length);

        return new SourceText(text, [{
            start: 0,
            end: text.length,
            originalStart: original.start,
            originalEnd: original.end,
            exact: false,
        }]);
    }

    /** The original file range a range of this text came from. */
    originalRange(start: number, end: number): SourceRange {
        let originalStart = Infinity;
        let originalEnd = -Infinity;
        for (const piece of this.pieces) {
            if (piece.end < start || piece.start > end) {
                continue;
            }
            if (piece.end === start && end > start) {
                continue;
            }
            if (piece.start === end && end > start) {
                continue;
            }
            const s = Math.max(piece.start, start);
            const e = Math.min(piece.end, end);
            if (piece.exact) {
                originalStart = Math.min(originalStart, piece.originalStart + (s - piece.start));
                originalEnd = Math.max(originalEnd, piece.originalStart + (e - piece.start));
            } else {
                originalStart = Math.min(originalStart, piece.originalStart);
                originalEnd = Math.max(originalEnd, piece.originalEnd);
            }
        }
        if (originalStart === Infinity) {
            const first = this.pieces[0];

            return first ? { start: first.originalStart, end: first.originalStart } : { start: 0, end: 0 };
        }

        return { start: originalStart, end: originalEnd };
    }
}
