export interface TemplateChunk {
    type: 'text' | 'expression';
    value: string;
}

export interface TemplateChunkSpan extends TemplateChunk {
    /** Offset of `value` in the template: the trimmed expression for expression chunks. */
    start: number;
    end: number;
}

/**
 * Splits a text template on `{{ … }}`, recording where each chunk sits in the template.
 * Tooling (the content mapper) needs the offsets; the runtime only reads `type` and `value`.
 */
export function parseTemplateSpans(template: string): TemplateChunkSpan[] {
    const regex = /{{(.*?)}}/g;
    const result: TemplateChunkSpan[] = [];
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(template)) !== null) {
        if (match.index > lastIndex) {
            result.push({
                type: 'text',
                value: template.slice(lastIndex, match.index),
                start: lastIndex,
                end: match.index,
            });
        }
        const raw = match[1];
        const start = match.index + 2 + (raw.length - raw.trimStart().length);
        const value = raw.trim();
        result.push({
            type: 'expression',
            value,
            start,
            end: start + value.length,
        });
        lastIndex = regex.lastIndex;
    }

    if (lastIndex < template.length) {
        result.push({
            type: 'text',
            value: template.slice(lastIndex),
            start: lastIndex,
            end: template.length,
        });
    }

    return result;
}

export function parseTemplate(template: string): TemplateChunk[] {
    return parseTemplateSpans(template);
}
