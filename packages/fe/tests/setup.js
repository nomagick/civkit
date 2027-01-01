import { JSDOM } from 'jsdom';

// 1. Ensure MessageChannel ports do not keep the Node.js test worker alive after tests complete
//    (assigning `port.onmessage` in Node calls `port.ref()`, so re-unref on assignment).
const NativeMessageChannel = globalThis.MessageChannel;
if (NativeMessageChannel) {
    globalThis.MessageChannel = class UnrefMessageChannel extends NativeMessageChannel {
        constructor() {
            super();
            for (const port of [this.port1, this.port2]) {
                port.unref?.();
                const proto = Object.getPrototypeOf(port);
                const desc = Object.getOwnPropertyDescriptor(proto, 'onmessage');
                if (desc?.set && desc?.get) {
                    Object.defineProperty(port, 'onmessage', {
                        configurable: true,
                        enumerable: true,
                        get() {
                            return desc.get.call(this);
                        },
                        set(fn) {
                            desc.set.call(this, fn);
                            this.unref?.();
                        },
                    });
                }
            }
        }
    };
}

// 2. Install JSDOM browser globals dynamically onto globalThis
const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', {
    url: 'http://localhost/',
});
const { window } = dom;

const OVERRIDE_NODE_GLOBALS = new Set([
    'EventTarget',
    'Event',
    'CustomEvent',
    'AbortController',
    'AbortSignal',
]);

const seen = new Set();
let cur = window;
while (cur && cur !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(cur)) {
        if (seen.has(key) || key.startsWith('_') || key === 'constructor') {
            continue;
        }
        seen.add(key);
        if (!OVERRIDE_NODE_GLOBALS.has(key) && key in globalThis) {
            continue;
        }
        const desc = Object.getOwnPropertyDescriptor(cur, key);
        if (!desc) {
            continue;
        }
        if (desc.get) {
            Object.defineProperty(globalThis, key, {
                configurable: true,
                enumerable: desc.enumerable,
                get: () => desc.get.call(window),
                set: desc.set ? (v) => desc.set.call(window, v) : undefined,
            });
        } else {
            Object.defineProperty(globalThis, key, {
                configurable: true,
                writable: true,
                enumerable: desc.enumerable,
                value: typeof desc.value === 'function' && !/^[A-Z]/.test(key) ? desc.value.bind(window) : desc.value,
            });
        }
    }
    cur = Object.getPrototypeOf(cur);
}

// JSDOM 20 predates AbortSignal.any(), which the browsers civ-fe supports have.
if (typeof globalThis.AbortSignal.any !== 'function') {
    globalThis.AbortSignal.any = (signals) => {
        const ctl = new globalThis.AbortController();
        for (const signal of signals) {
            if (signal.aborted) {
                ctl.abort(signal.reason);
                break;
            }
            signal.addEventListener('abort', () => ctl.abort(signal.reason), { once: true, signal: ctl.signal });
        }

        return ctl.signal;
    };
}

if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
}
