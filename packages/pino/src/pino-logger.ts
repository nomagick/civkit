import pino from 'pino';
import type { PrettyOptions } from 'pino-pretty';
import { Writable } from 'stream';
import { threadId } from 'worker_threads';
import { AbstractLogger } from '@civkit/core/logger';

class PinoTargetStream extends Writable {
    constructor(protected pino: pino.Logger) {
        super({ objectMode: true });
    }

    override _write(chunk: Record<string, any>, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        // pino writes its own numeric level; passing ours too would duplicate the key.
        const { level, ...rest } = chunk;
        const func = Reflect.get(this.pino, level || 'debug') || this.pino.debug;
        func.call(this.pino, rest, chunk.message);
        callback();
    }
}

export function isDevelopmentEnv(env: string | undefined = process.env['NODE_ENV']) {
    return !env || env.startsWith('dev') || env.startsWith('test');
}

export abstract class AbstractPinoLogger extends AbstractLogger {
    abstract loggerOptions: pino.LoggerOptions;
    logger!: pino.Logger;
    override _targetStream!: PinoTargetStream;

    prettyOptions: PrettyOptions = {
        singleLine: true,
        colorize: true,
        messageFormat(log: Record<string, unknown>, messageKey: string) {
            return `${threadId ? `[${threadId}]` : ''}[${log['service'] || 'ROOT'}] ${log[messageKey]}`;
        },
    };

    protected defaultStream(): pino.DestinationStream {
        if (!isDevelopmentEnv()) {
            return process.stdout;
        }
        // A synchronous load on first use, so production never loads pino-pretty; import() would make init() async.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { PinoPretty } = require('pino-pretty') as typeof import('pino-pretty');

        return PinoPretty(this.prettyOptions);
    }

    override init(stream?: pino.DestinationStream) {
        // pino refuses a stream together with a transport, so a configured transport wins over the default.
        const destination = stream ?? (this.loggerOptions.transport ? undefined : this.defaultStream());
        this.logger = pino(this.loggerOptions, destination as any);

        return super.init(new PinoTargetStream(this.logger));
    }

}
