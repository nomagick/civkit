import { chardetng } from './chardetng';

export function detectEncoding(buf: Buffer) {
    if (!buf.length) {
        return undefined;
    }
    const result = chardetng(buf);
    if (!result.nonASCII) {
        return 'ascii';
    }

    return result.likelyCorrect ? result.encoding : undefined;
}


export function decode(buf: Buffer, encoding?: string): string {
    if (encoding && (typeof encoding === 'string')) {
        let decoder: TextDecoder;
        try {
            decoder = new TextDecoder(encoding);
        } catch (err) {
            throw new Error(`Unsupported encoding: ${encoding}`, { cause: err });
        }

        return decoder.decode(buf);
    }

    return decode(buf, detectEncoding(buf) || 'utf-8');
}

export function decodeWithHintEncoding(buf: Buffer, hintEncoding: string) {
    return decode(buf, detectEncoding(buf) || hintEncoding);
}
