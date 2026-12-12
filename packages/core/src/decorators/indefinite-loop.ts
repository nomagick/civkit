import { objHashMd5B64Of } from '../lib/hash';
import { Deferred, Defer } from '../lib/defer';

const weakRef = new WeakMap<object, number>();

let counter = 1;
function _idOf(obj: object | Function) {
    let id = weakRef.get(obj);

    if (id) {
        return id;
    }

    id = counter++;
    weakRef.set(obj, id);

    return id;
}

/**
 * Kept for compatibility. Loop iterations are no longer re-entered through the decorated method,
 * but a trailing INNER_CALL_SYMBOL argument is still stripped.
 */
export const INNER_CALL_SYMBOL = Symbol('IndefiniteLoop Inner Call');

interface LoopState {
    deferred: Deferred<void>;
    stopped: boolean;
}

/**
 * Calling the decorated method starts `concurrency` loops, each calling the method again with the same
 * arguments as soon as its previous call settles, until any call returns `terminator` (or throws / rejects).
 *
 * Returns a promise that resolves once the loop terminated, or rejects with the first error.
 * Calls with the same `this` and arguments while a loop is running share that loop's promise.
 * Synchronous methods yield to the event loop (setImmediate) between iterations.
 */
export function indefiniteLoop(concurrency: number = 1, terminator: any = null) {
    const loops = new Map<string, LoopState>();
    const workers = Math.max(1, Math.floor(concurrency));

    return function indefiniteLoopDecorator(_target: any, _propName: string | symbol, propDesc: PropertyDescriptor) {

        const func: Function = propDesc.value;
        const refObj = {};

        if (typeof func !== 'function') {
            throw new Error('Invalid use of indefiniteLoop decorator');
        }

        function stop(hash: string, state: LoopState) {
            state.stopped = true;
            if (loops.get(hash) === state) {
                loops.delete(hash);
            }
        }

        async function runWorker(this: any, hash: string, state: LoopState, argv: any[]) {
            try {
                while (!state.stopped) {
                    const r = func.apply(this, argv);
                    const isThenable = typeof r?.then === 'function';
                    const v = isThenable ? await r : r;
                    if (state.stopped) {
                        return;
                    }
                    if (v === terminator) {
                        stop(hash, state);
                        state.deferred.resolve();

                        return;
                    }
                    if (!isThenable) {
                        await new Promise((resolve) => setImmediate(resolve));
                    }
                }
            } catch (err) {
                if (state.stopped) {
                    return;
                }
                stop(hash, state);
                state.deferred.reject(err);
            }
        }

        function loopFunc(this: any, ...argv: any[]) {
            if (argv[argv.length - 1] === INNER_CALL_SYMBOL) {
                argv.pop();
            }

            const hash = objHashMd5B64Of(
                [this, refObj, ...argv].map((x) => {
                    if ((typeof x === 'object' && x !== null) || typeof x === 'function') {
                        return _idOf(x);
                    }

                    return x;
                })
            );

            const running = loops.get(hash);
            if (running) {
                return running.deferred.promise;
            }

            const state: LoopState = { deferred: Defer<void>(), stopped: false };
            loops.set(hash, state);

            // Each worker runs its first iteration synchronously, within this call.
            for (let i = 0; i < workers && !state.stopped; i++) {
                runWorker.call(this, hash, state, argv);
            }

            return state.deferred.promise;
        }

        propDesc.value = loopFunc;

        return propDesc;
    };
}
