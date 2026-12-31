/**
 * Node.js side of `#lang`. `browser/lang.ts` exports the same names.
 */
import { digConstructablePrototype, NATIVE_CLASS_PROTOTYPES } from '../utils/lang';

/**
 * Whether `o` is to be taken as a whole value rather than walked into: primitives, native class instances, and objects
 * without a constructor along their prototype chain (`Object.create(null)`).
 */
export function isPrimitiveLike(o: any, ...primitivePrototypeSets: Array<Set<object>>) {
    const constructablePrototype = digConstructablePrototype(o);

    if (!constructablePrototype) {
        return true;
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
