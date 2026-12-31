/**
 * Browser side of `#lang`. `node/lang.ts` exports the same names.
 */
import { digConstructablePrototype, NATIVE_CLASS_PROTOTYPES } from '../utils/lang';

/**
 * Whether `o` is to be taken as a whole value rather than walked into: primitives and native class instances.
 * Unlike on Node.js, an object without a constructor along its prototype chain (`Object.create(null)`) is a
 * dictionary, walked into like a plain object: reactive state keeps such dictionaries.
 */
export function isPrimitiveLike(o: any, ...primitivePrototypeSets: Array<Set<object>>) {
    const constructablePrototype = digConstructablePrototype(o);

    if (!constructablePrototype) {
        return typeof o !== 'object' || o === null;
    }

    if (constructablePrototype === Object.prototype || constructablePrototype === Array.prototype) {
        return false;
    }

    if (NATIVE_CLASS_PROTOTYPES.has(constructablePrototype)) {
        return true;
    }

    for (const set of primitivePrototypeSets) {
        if (set.has(constructablePrototype)) {
            return true;
        }
    }

    return false;
}
