import { Transform, TransformCallback, TransformOptions } from 'stream';
import { TPM } from './meta';


@TPM({
    contentType: 'application/x-ndjson; charset=UTF-8'
})
export class NDJsonStream extends Transform {
    constructor(options?: TransformOptions) {
        super({ ...options, writableObjectMode: true, decodeStrings: false });
    }

    override _transform(data: any, _encoding: string, callback: TransformCallback) {
        this.push(Buffer.from(JSON.stringify(data), 'utf-8'));

        this.push(Buffer.from('\n', 'utf-8'));

        return callback();
    }
}

export class NDJsonDecodeStream extends Transform {

    textChunks: string[] = [];

    constructor(options?: TransformOptions) {
        super({ ...options, readableObjectMode: true, decodeStrings: true });
    }

    override _transform(binaryData: string, _encoding: string, callback: TransformCallback) {
        const data = Buffer.isBuffer(binaryData) ? binaryData.toString('utf-8') : binaryData;
        const chunks = data.split('\n');
        if (chunks.length >= 2) {
            const last = chunks.pop()!;
            const first = chunks.shift();
            const lines = [[...this.textChunks, first].join(''), ...chunks];
            this.textChunks.length = 0;
            this.textChunks.push(last);
            try {
                for (const line of lines) {
                    this.pushLine(line);
                }
            } catch (err: any) {
                return callback(err);
            }
        } else {
            this.textChunks.push(data);
        }

        return callback();
    }

    override _flush(callback: TransformCallback) {
        const line = this.textChunks.join('');
        this.textChunks.length = 0;
        try {
            this.pushLine(line);
        } catch (err: any) {
            return callback(err);
        }

        return callback();
    }

    protected pushLine(line: string) {
        if (!line.trim()) {
            return;
        }
        this.push(JSON.parse(line));
    }
}
