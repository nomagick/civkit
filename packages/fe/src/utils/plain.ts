/**
 * Small lodash-free helpers for plain data, internal to the Coercible implementation.
 */

export function isObjectLike(x: unknown): x is object {
    return typeof x === 'object' && x !== null;
}

export function isPlainObject(x: unknown): x is Record<string, unknown> {
    if (!isObjectLike(x)) {
        return false;
    }
    const proto = Object.getPrototypeOf(x);

    return proto === null || proto === Object.prototype;
}

/**
 * Deep-clones plain objects and arrays. Everything else (functions, Sets, class instances) is kept by reference.
 */
export function cloneDeep<T>(x: T): T {
    if (Array.isArray(x)) {
        return x.map(cloneDeep) as T;
    }
    if (isPlainObject(x)) {
        const r: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(x)) {
            r[k] = cloneDeep(v);
        }

        return r as T;
    }

    return x;
}

/**
 * Recursively merges `source` into `target`: plain objects and arrays (index-wise) merge, anything else overwrites;
 * `undefined` in source never overwrites. A `customizer` returning non-undefined decides the merged value itself.
 */
export function merge<T extends object>(
    target: T, source: object, customizer?: (targetVal: any, sourceVal: any, key: string) => unknown
): T {
    for (const [k, sv] of Object.entries(source)) {
        const tv = (target as any)[k];
        const custom = customizer?.(tv, sv, k);
        if (custom !== undefined) {
            (target as any)[k] = custom;
        } else if (Array.isArray(sv) && (Array.isArray(tv) || tv === undefined)) {
            (target as any)[k] = merge(tv ?? [], sv, customizer);
        } else if (isPlainObject(sv) && (isPlainObject(tv) || tv === undefined)) {
            (target as any)[k] = merge(tv ?? {}, sv, customizer);
        } else if (sv !== undefined) {
            (target as any)[k] = sv;
        }
    }

    return target;
}
