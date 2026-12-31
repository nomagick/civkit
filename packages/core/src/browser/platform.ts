/**
 * Browser side of `#platform`: the few primitives that differ between Node.js and browsers.
 * `node/platform.ts` exports the same names; package.json `imports` picks one by the `browser` condition.
 */
export { EventEmitter } from '../lib/event-emitter';

/** The EventTarget-based EventEmitter never throws on an unheard 'error', so watching 'error' itself is enough. */
export const errorMonitor = 'error';

/**
 * Runs `callback` in the next macrotask. Calls before it runs share one MessageChannel message, run in order;
 * a call made by a callback of the batch joins the same batch.
 */
export const setImmediate = (function setImmediateFactory() {
    const channel = new MessageChannel();
    const callbacks: Array<(...args: any[]) => void> = [];

    channel.port2.onmessage = function processCallbacks() {
        for (const x of callbacks) {
            try {
                x.call(globalThis);
            } catch {
                // ignore errors in callbacks
            }
        }
        callbacks.length = 0;
    };

    return function setImmediate(callback: (...args: any[]) => void) {
        const wasEmpty = callbacks.length === 0;
        callbacks.push(callback);
        if (wasEmpty) {
            channel.port1.postMessage(null);
        }
    };
})();

/** No `process.nextTick` in a browser: the next macrotask, batched with `setImmediate`. */
export const nextTick = setImmediate;

/** Runs `callback` once the current synchronous run is over, for `@perTick`: a microtask. */
export const endOfTick: (callback: (...args: any[]) => void) => void = queueMicrotask;

export function inspect(input: unknown): string {
    try {
        return JSON.stringify(input, undefined, 2) ?? String(input);
    } catch {
        return String(input);
    }
}
