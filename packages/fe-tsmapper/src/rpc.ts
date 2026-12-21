import type { Readable, Writable } from 'node:stream';

type RequestHandler = (params: any) => unknown;

interface JsonRpcMessage {
    jsonrpc: '2.0';
    id?: string | number | null;
    method?: string;
    params?: unknown;
}

const HEADER_END = '\r\n\r\n';
const CONTENT_LENGTH = 'content-length:';

/**
 * JSON-RPC 2.0 over a byte stream with `Content-Length` framing, as TypeScript talks to content
 * mappers over stdio. Only answers requests: a content mapper never sends any.
 */
export class JsonRpcConnection {
    protected _handlers = new Map<string, RequestHandler>();
    protected _buffer = Buffer.alloc(0);

    constructor(
        protected readonly input: Readable,
        protected readonly output: Writable,
    ) { }

    onRequest(method: string, handler: RequestHandler): this {
        this._handlers.set(method, handler);

        return this;
    }

    listen(): this {
        this.input.on('data', (chunk: Buffer) => {
            this._buffer = Buffer.concat([this._buffer, chunk]);
            this._drain();
        });

        return this;
    }

    protected _drain() {
        for (; ;) {
            const headerEnd = this._buffer.indexOf(HEADER_END);
            if (headerEnd < 0) {
                return;
            }
            const length = this._contentLength(this._buffer.subarray(0, headerEnd).toString('ascii'));
            const bodyStart = headerEnd + HEADER_END.length;
            if (length === undefined) {
                // Unframed garbage: drop the header block and carry on.
                this._buffer = this._buffer.subarray(bodyStart);
                continue;
            }
            if (this._buffer.length < bodyStart + length) {
                return;
            }
            const body = this._buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
            this._buffer = this._buffer.subarray(bodyStart + length);
            this._handle(body);
        }
    }

    protected _contentLength(header: string): number | undefined {
        for (const line of header.split('\r\n')) {
            if (line.toLowerCase().startsWith(CONTENT_LENGTH)) {
                const value = Number(line.slice(CONTENT_LENGTH.length).trim());

                return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
            }
        }

        return undefined;
    }

    protected _handle(body: string) {
        let message: JsonRpcMessage;
        try {
            message = JSON.parse(body);
        } catch {
            this._send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });

            return;
        }
        if (message.id === undefined || !message.method) {
            // A notification (or a stray response): nothing to answer.
            return;
        }
        const handler = this._handlers.get(message.method);
        if (!handler) {
            this._send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });

            return;
        }
        try {
            const result = handler(message.params);
            this._send({ jsonrpc: '2.0', id: message.id, result: result ?? null });
        } catch (err) {
            process.stderr.write(`[civ-fe-tsmapper] ${message.method} failed: ${err instanceof Error ? err.stack : String(err)}\n`);
            this._send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
        }
    }

    protected _send(message: object) {
        const body = Buffer.from(JSON.stringify(message), 'utf8');
        this.output.write(`Content-Length: ${body.length}${HEADER_END}`);
        this.output.write(body);
    }
}
