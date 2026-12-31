/**
 * Node.js side of `#logger-env`, for `AbstractLogger`. `browser/logger-env.ts` exports the same names.
 */
import { hostname } from 'os';
import { getTraceCtx } from '../lib/async-context';

export function loggerDefaults() {
    return {
        bindings: { pid: process.pid, host: hostname() || 'unknown' } as Record<string, any>,
        sink: process.stderr,
    };
}

export function traceBindings() {
    const traceCtx = getTraceCtx();
    if (!traceCtx) {
        return undefined;
    }

    return {
        traceId: traceCtx.traceId,
        traceDt: traceCtx.traceT0 ? Date.now() - traceCtx.traceT0?.getTime() : undefined
    };
}
