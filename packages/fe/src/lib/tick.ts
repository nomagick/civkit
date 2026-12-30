import { setImmediate } from "./lang.ts";

let j = 1;

const tickFunction = setImmediate || setTimeout;

const wm = new WeakMap<any, WeakMap<any, boolean>>();

export function perNextTick(_target: any, _propName: string | symbol, propDesc: PropertyDescriptor) {
    const perNextTickSymbol = Symbol(`PER_NEXT_TICK:${j++}`);
    const func: Function = propDesc.value;

    if (typeof func !== 'function') {
        throw new Error('Invalid use of perNextTick decorator');
    }

    function newFunc(this: any, ...argv: any[]) {
        let wm2 = wm.get(this);
        if (!wm2) {
            wm2 = new WeakMap<any, any>();
            wm.set(this, wm2);
        }
        const v = wm2.get(perNextTickSymbol);
        if (v) {
            return;
        }
        wm2.set(perNextTickSymbol, true);

        tickFunction(() => {
            wm2.set(perNextTickSymbol, false);
            func.apply(this, argv);
        });
    }

    propDesc.value = newFunc;

    Object.defineProperty(newFunc, 'name',
        { value: `perNextTickDecorated${(func.name[0] || '').toUpperCase()}${func.name.slice(1)}`, writable: false, enumerable: false, configurable: true }
    );

    return propDesc;
}

let k = 1;

interface PerTickConf {
    active: boolean;
    result?: unknown;
    thrown?: unknown;
    hasThrown: boolean;
}

const perTickWm = new WeakMap<any, WeakMap<any, PerTickConf>>();

/** Runs the first call of the tick at once; the calls after it, until a microtask, get its result or its error. */
export function perTick(_target: any, _propName: string | symbol, propDesc: PropertyDescriptor) {
    const perTickSymbol = Symbol(`PER_TICK:${k++}`);
    const func: Function = propDesc.value;

    if (typeof func !== 'function') {
        throw new Error('Invalid use of perTick decorator');
    }

    function newFunc(this: any, ...argv: any[]) {
        let wm2 = perTickWm.get(this);
        if (!wm2) {
            wm2 = new WeakMap<any, PerTickConf>();
            perTickWm.set(this, wm2);
        }
        const conf: PerTickConf = wm2.get(perTickSymbol) ?? { active: false, hasThrown: false };
        wm2.set(perTickSymbol, conf);
        if (conf.active) {
            if (conf.hasThrown) {
                throw conf.thrown;
            }

            return conf.result;
        }

        conf.active = true;
        conf.hasThrown = false;
        queueMicrotask(() => {
            conf.active = false;
            conf.result = undefined;
            conf.thrown = undefined;
        });
        try {
            conf.result = func.apply(this, argv);

            return conf.result;
        } catch (err) {
            conf.thrown = err;
            conf.hasThrown = true;
            throw err;
        }
    }

    propDesc.value = newFunc;

    Object.defineProperty(newFunc, 'name',
        { value: `perTickDecorated${(func.name[0] || '').toUpperCase()}${func.name.slice(1)}`, writable: false, enumerable: false, configurable: true }
    );

    return propDesc;
}

/** Coalesces the calls of the current tick into one run on a microtask, with the first call's arguments; returns `undefined`. */
export function deferred(_target: any, _propName: string | symbol, propDesc: PropertyDescriptor) {
    const deferredSymbol = Symbol(`DEFERRED:${k++}`);
    const func: Function = propDesc.value;

    if (typeof func !== 'function') {
        throw new Error('Invalid use of deferred decorator');
    }

    function newFunc(this: any, ...argv: any[]) {
        let wm2 = wm.get(this);
        if (!wm2) {
            wm2 = new WeakMap<any, any>();
            wm.set(this, wm2);
        }
        if (wm2.get(deferredSymbol)) {
            return;
        }
        wm2.set(deferredSymbol, true);

        queueMicrotask(() => {
            wm2.set(deferredSymbol, false);
            func.apply(this, argv);
        });
    }

    propDesc.value = newFunc;

    Object.defineProperty(newFunc, 'name',
        { value: `deferredDecorated${(func.name[0] || '').toUpperCase()}${func.name.slice(1)}`, writable: false, enumerable: false, configurable: true }
    );

    return propDesc;
}

export function wrapPerNextTick<T extends Function>(func: T): T {
    const perNextTickSymbol = Symbol(`PER_NEXT_TICK:${j++}`);

    function newFunc(this: unknown, ...argv: any[]) {
        let wm2 = wm.get(this);
        if (!wm2) {
            wm2 = new WeakMap<any, any>();
            wm.set(this, wm2);
        }
        const v = wm2.get(perNextTickSymbol);
        if (v) {
            return;
        }
        wm2.set(perNextTickSymbol, true);

        tickFunction(() => {
            wm2.set(perNextTickSymbol, false);
            func.apply(this, argv);
        });
    }

    Object.defineProperty(newFunc, 'name',
        { value: `perNextTickWrapped${(func.name[0] || '').toUpperCase()}${func.name.slice(1)}`, writable: false, enumerable: false, configurable: true }
    );

    return newFunc as any;
}
