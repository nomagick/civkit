/**
 * Browser side of `#coercible-env`: small lodash-free helpers for plain data, internal to the Coercible implementation.
 * `node/coercible-env.ts` exports the same names, from lodash.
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

/**
 * Splits a property path like lodash does: `a.b`, `a[0].b`, `a["b.c"]`, `a['b']` (a backslash escapes in quotes).
 */
function toPath(path: string) {
    const segments: string[] = [];
    let seg = '';
    let afterBracket = false;
    for (let i = 0; i < path.length; i++) {
        const c = path[i];
        if (c === '.') {
            if (seg || !afterBracket) {
                segments.push(seg);
            }
            seg = '';
            afterBracket = false;
            continue;
        }
        if (c !== '[') {
            seg += c;
            afterBracket = false;
            continue;
        }
        if (seg) {
            segments.push(seg);
            seg = '';
        }
        const quote = path[i + 1] === '"' || path[i + 1] === "'" ? path[i + 1] : '';
        let j = quote ? i + 2 : i + 1;
        let key = '';
        while (j < path.length && path[j] !== (quote || ']')) {
            if (quote && path[j] === '\\' && j + 1 < path.length) {
                j++;
            }
            key += path[j];
            j++;
        }
        if (quote) {
            // Past the closing quote, onto the ']'.
            j++;
        }
        segments.push(key);
        i = j;
        afterBracket = true;
    }
    if (seg || !afterBracket) {
        segments.push(seg);
    }

    return segments;
}

/** Reads `path` of `input` like lodash `get`: an exact key first, then a dot / bracket path. */
export function get(input: any, path: string | symbol) {
    if (input === null || input === undefined) {
        return undefined;
    }
    if (typeof path === 'symbol' || (!path.includes('.') && !path.includes('[')) || path in Object(input)) {
        return input[path];
    }
    let ptr = input;
    for (const seg of toPath(path)) {
        if (ptr === null || ptr === undefined) {
            return undefined;
        }
        ptr = ptr[seg];
    }

    return ptr;
}

/** A shallow copy of `input` without `keys`. */
export function omit(input: object, ...keys: string[]) {
    const omitted = new Set(keys);
    const result: Record<string, unknown> = {};
    for (const k in input) {
        if (!omitted.has(k)) {
            result[k] = (input as any)[k];
        }
    }

    return result;
}

export function uniq<T>(input: T[]) {
    return [...new Set(input)];
}
