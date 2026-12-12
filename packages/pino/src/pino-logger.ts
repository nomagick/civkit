import pino from 'pino';
import { Writable } from 'stream';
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

export abstract class AbstractPinoLogger extends AbstractLogger {
    abstract loggerOptions: pino.LoggerOptions;
    logger!: pino.Logger;
    _targetStream!: PinoTargetStream;

    override init(stream?: pino.DestinationStream) {
        this.logger = pino(this.loggerOptions, stream as any);

        return super.init(new PinoTargetStream(this.logger));
    }

}
