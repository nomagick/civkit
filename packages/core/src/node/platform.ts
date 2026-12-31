/**
 * Node.js side of `#platform`: the few primitives that differ between Node.js and browsers.
 * `browser/platform.ts` exports the same names; package.json `imports` picks one by the `browser` condition.
 */
import { inspect as utilInspect } from 'util';

export { EventEmitter, errorMonitor } from 'events';

export const setImmediate: (callback: (...args: any[]) => void) => void = globalThis.setImmediate;

/** Runs `callback` before anything else queued: `process.nextTick`. */
export const nextTick: (callback: (...args: any[]) => void) => void = process.nextTick;

/** Runs `callback` once the current synchronous run is over, for `@perTick`: `process.nextTick`. */
export const endOfTick: (callback: (...args: any[]) => void) => void = process.nextTick;

export function inspect(input: unknown): string {
    return utilInspect(input, { depth: 6 });
}
