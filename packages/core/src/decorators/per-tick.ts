import { endOfTick, nextTick } from '#platform';

let j = 1;

const wm = new WeakMap<any, Map<symbol, boolean>>();

function stateOf(map: WeakMap<any, Map<symbol, any>>, host: unknown) {
    let r = map.get(host);
    if (!r) {
        r = new Map();
        map.set(host, r);
    }

    return r;
}

/**
 * Coalesces the calls until the next tick (`process.nextTick` in Node.js, the next macrotask in browsers) into one run
 * then, with the first call's arguments; returns `undefined`. Use as `@perNextTick` or `@perNextTick()`.
 */
export function perNextTick(): (target: any, propName: string | symbol, propDesc: PropertyDescriptor) => PropertyDescriptor;
export function perNextTick(target: any, propName: string | symbol, propDesc: PropertyDescriptor): PropertyDescriptor;
export function perNextTick(_target?: any, _propName?: string | symbol, propDesc?: PropertyDescriptor): any {
    if (!propDesc) {
        return perNextTick;
    }
    const perNextTickSymbol = Symbol(`PER_NEXT_TICK:${j++}`);
    const func: Function = propDesc.value;

    if (typeof func !== 'function') {
        throw new Error('Invalid use of perNextTick decorator');
    }

    function newFunc(this: any, ...argv: any[]) {
        const state = stateOf(wm, this);
        if (state.get(perNextTickSymbol)) {
            return;
        }
        state.set(perNextTickSymbol, true);

        nextTick(() => {
            state.set(perNextTickSymbol, false);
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

const perTickWm = new WeakMap<any, Map<symbol, PerTickConf>>();

/**
 * Runs the first call of the tick at once; the calls after it in the same tick get its result or its error.
 * The tick ends at `process.nextTick` in Node.js, at a microtask in browsers. Use as `@perTick` or `@perTick()`.
 */
export function perTick(): (target: any, propName: string | symbol, propDesc: PropertyDescriptor) => PropertyDescriptor;
export function perTick(target: any, propName: string | symbol, propDesc: PropertyDescriptor): PropertyDescriptor;
export function perTick(_target?: any, _propName?: string | symbol, propDesc?: PropertyDescriptor): any {
    if (!propDesc) {
        return perTick;
    }
    const perTickSymbol = Symbol(`PER_TICK:${k++}`);
    const func: Function = propDesc.value;

    if (typeof func !== 'function') {
        throw new Error('Invalid use of perTick decorator');
    }

    function newFunc(this: any, ...argv: any[]) {
        const state = stateOf(perTickWm, this);
        const conf: PerTickConf = state.get(perTickSymbol) ?? { active: false, hasThrown: false };
        state.set(perTickSymbol, conf);
        if (conf.active) {
            if (conf.hasThrown) {
                throw conf.thrown;
            }

            return conf.result;
        }

        conf.active = true;
        conf.hasThrown = false;
        endOfTick(() => {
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
        const state = stateOf(wm, this);
        if (state.get(deferredSymbol)) {
            return;
        }
        state.set(deferredSymbol, true);

        queueMicrotask(() => {
            state.set(deferredSymbol, false);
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
        const state = stateOf(wm, this);
        if (state.get(perNextTickSymbol)) {
            return;
        }
        state.set(perNextTickSymbol, true);

        nextTick(() => {
            state.set(perNextTickSymbol, false);
            func.apply(this, argv);
        });
    }

    Object.defineProperty(newFunc, 'name',
        { value: `perNextTickWrapped${(func.name[0] || '').toUpperCase()}${func.name.slice(1)}`, writable: false, enumerable: false, configurable: true }
    );

    return newFunc as any;
}
