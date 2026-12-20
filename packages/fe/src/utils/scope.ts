const EMPTY_SCOPE = Object.freeze(Object.create(null));

/**
 * Resolves the owning scope object (`ns`, `component`, or `globalThis`) for a dynamic
 * identifier lookup in strict-mode AOT-compiled expressions, with zero Proxy or object
 * allocations on the hot path:
 *
 *   1. `ns` (fast native `in` check; guards against `Object.prototype` leakage if a plain object is in `ns`'s chain)
 *   2. `component` (walks full prototype chain via native `in`; checks `Symbol.unscopables` per level only when present)
 *   3. `globalThis`
 *   4. Unresolved, matching sloppy-mode `with` in the JIT path: `SCOPE_READ` throws a ReferenceError,
 *      `SCOPE_WRITE` returns `globalThis` (assignment creates a global), `SCOPE_PROBE` (`typeof`, `delete`)
 *      returns an empty object.
 *
 * Because this returns the real owning object, native JS property access (`resolveScope(...).prop`)
 * handles reads, writes, method calls (`this` binding), globals (`setTimeout`/`alert`), and `delete` directly.
 */
export const SCOPE_READ = 0;
export const SCOPE_WRITE = 1;
export const SCOPE_PROBE = 2;

export function resolveScope(
    component: any,
    ns: Record<PropertyKey, unknown> | null | undefined,
    prop: PropertyKey,
    mode: number = SCOPE_READ,
): any {
    if (ns && (prop in ns)) {
        if (!(prop in Object.prototype) || !Object.prototype.isPrototypeOf(ns)) {
            return ns;
        }
        let cur: object | null = ns;
        while (cur && cur !== Object.prototype) {
            if (Object.prototype.hasOwnProperty.call(cur, prop)) {
                return ns;
            }
            cur = Object.getPrototypeOf(cur);
        }
    }

    if (prop in component) {
        if (!(Symbol.unscopables in component)) {
            return component;
        }
        let cur: object | null = component;
        while (cur) {
            const uDesc = Object.getOwnPropertyDescriptor(cur, Symbol.unscopables);
            if (uDesc) {
                const u = 'value' in uDesc
                    ? uDesc.value
                    : Reflect.get(cur, Symbol.unscopables, component);
                if (u && typeof u === 'object' && Reflect.get(u, prop)) {
                    break;
                }
            }
            if (Object.getOwnPropertyDescriptor(cur, prop) !== undefined) {
                return component;
            }
            cur = Object.getPrototypeOf(cur);
        }
        if (!cur) {
            return component;
        }
    }

    if (prop in globalThis || mode === SCOPE_WRITE) {
        return globalThis;
    }
    if (mode === SCOPE_PROBE) {
        return EMPTY_SCOPE;
    }

    throw new ReferenceError(`${String(prop)} is not defined`);
}
