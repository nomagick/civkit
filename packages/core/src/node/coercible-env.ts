/**
 * Node.js side of `#coercible-env`: lodash, as the Coercible implementation always used on servers.
 * `browser/coercible-env.ts` exports the same names without lodash.
 */
import _ from 'lodash';

export function isObjectLike(x: unknown): x is object {
    return _.isObjectLike(x);
}

export function isPlainObject(x: unknown): x is Record<string, unknown> {
    return _.isPlainObject(x);
}

export function cloneDeep<T>(x: T): T {
    return _.cloneDeep(x);
}

export function merge<T extends object>(
    target: T, source: object, customizer?: (targetVal: any, sourceVal: any, key: string) => unknown
): T {
    return customizer ? _.mergeWith(target, source, customizer) : _.merge(target, source);
}

export function get(input: any, path: string | symbol) {
    return _.get(input, path);
}

export function omit(input: object, ...keys: string[]) {
    return _.omit(input, ...keys) as Record<string, unknown>;
}

export function uniq<T>(input: T[]) {
    return _.uniq(input);
}
