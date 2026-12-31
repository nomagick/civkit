/**
 * Browser side of `#logger-env`, for `AbstractLogger`: no pid or host, no async trace context.
 * `node/logger-env.ts` exports the same names.
 */
import { ConsoleLogSink, type LogSink } from '../lib/logger';

export function loggerDefaults(): { bindings: Record<string, any>; sink: LogSink; } {
    return {
        bindings: {},
        sink: new ConsoleLogSink(),
    };
}

export function traceBindings(): Record<string, any> | undefined {
    return undefined;
}
