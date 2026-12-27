import {
    AdditionalPropOptions, Also, Coercible, CoercibleMetaClass,
    COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL, COERCIBLE_OPTIONS_SYMBOL,
    AutoConstructor, castToType, Constructor, Prop, PropOptions, __patchTypesEnumToSet, InternalAdditionalPropOptions,
    CoercionError, NOT_RESOLVED,
} from './coercible.ts';
import { chainEntriesDesc, chainEntriesSimple, isPrimitiveType } from './lang.ts';
import { cloneDeep, merge } from '../utils/plain.ts';

function reverseObjectKeys(input: object) {
    return Object.fromEntries(Object.entries(input).reverse());
}

function omitKeys<T extends object>(input: T, ...keys: string[]) {
    const r: Record<string, unknown> = { ...input } as Record<string, unknown>;
    for (const k of keys) {
        delete r[k];
    }

    return r;
}

function uniq<T>(input: T[]) {
    return [...new Set(input)];
}

export type MangledConstructor<T extends Constructor<any>, F> = {
    [k in keyof T]: T[k];
} & Constructor<F>;

export type Combine<T extends Function[]> =
    T extends [infer A, ...infer B] ?
    ((A extends Constructor<any> ? A : never) &
        (B extends Constructor<any>[] ? Combine<B> : never)) :
    (T extends readonly [infer D] ? (D extends Constructor<any> ? D : never) : unknown);

export function Combine<T extends typeof CoercibleMetaClass[]>(
    ...autoCastableClasses: T
): Combine<T> {
    const argArr = autoCastableClasses;
    if (argArr.length === 0) {
        throw new Error('At least one argument is required');
    }
    if (argArr.length === 1) {
        return argArr[0] as any;
    }

    const arr = argArr.reverse();

    const opts: { [k: string | symbol]: PropOptions<unknown>; } = {};
    const extOpts: InternalAdditionalPropOptions<unknown> & { type?: any; arrayOf?: any; } = {};
    class NaivelyMergedClass extends Coercible {
        constructor(...args: any[]) {
            super();
            for (const cls of arr) {
                cls.constructor.call(this, ...args);
            }

            return this as any;
        }
    }

    for (const cls of arr) {
        const partialOpts: any = {};
        for (const [k, v] of chainEntriesSimple((cls as any)?.[COERCIBLE_OPTIONS_SYMBOL] || {})) {
            partialOpts[k] = { ...v, partOf: cls.name };
        }
        Object.assign(opts, reverseObjectKeys(partialOpts));

        const sourceOpts: InternalAdditionalPropOptions<unknown> = (cls as any)?.[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL] || {};
        merge(extOpts, cloneDeep(omitKeys(sourceOpts, 'type', 'arrayOf', 'dictOf', 'openapi', 'desc')));
        if (sourceOpts.desc) {
            extOpts.desc = extOpts.desc ? `${extOpts.desc}\n\n${sourceOpts.desc}` : sourceOpts.desc;
        }
        const openapiConf = sourceOpts.openapi || sourceOpts.ext?.openapi;
        if (openapiConf) {
            extOpts.openapi = merge(extOpts.openapi || {}, cloneDeep(openapiConf), (v1, v2, key) => {
                if (key === 'desc' || key === 'description') {
                    if (v1 && v2) {
                        return `${v1}\n\n${v2}`;
                    }

                    return v1 || v2;
                }
            });
        }
        for (const prop of ['type', 'arrayOf', 'dictOf'] as const) {
            if (!sourceOpts[prop]) {
                continue;
            }
            const arrOpts = Array.isArray(sourceOpts[prop]) ? [...sourceOpts[prop]] : [sourceOpts[prop]];
            if (!extOpts[prop]) {
                extOpts[prop] = arrOpts;
            } else if (Array.isArray(extOpts[prop])) {
                extOpts[prop].push(...arrOpts);
                extOpts[prop] = uniq([...extOpts[prop], ...arrOpts]);
            } else {
                extOpts[prop] = uniq([extOpts[prop], ...arrOpts]);
            }
        }

        for (const [k, desc] of chainEntriesDesc(cls.prototype, 'With Symbol')) {
            Object.defineProperty(NaivelyMergedClass.prototype, k, desc);
        }

        for (const [k, desc] of chainEntriesDesc(cls, 'With Symbol')) {
            if ((k === COERCIBLE_OPTIONS_SYMBOL) || (k === COERCIBLE_OPTIONS_SYMBOL)) {
                continue;
            }
            Object.defineProperty(NaivelyMergedClass, k, desc);
        }
    }

    if (argArr.includes(Object as any)) {
        if (!extOpts.dictOf) {
            extOpts.dictOf = Object;
        } else if (Array.isArray(extOpts.dictOf) && !extOpts.dictOf.includes(Object)) {
            extOpts.dictOf.push(Object);
        }
    }

    Object.defineProperties(NaivelyMergedClass, {
        [COERCIBLE_OPTIONS_SYMBOL]: {
            value: reverseObjectKeys(opts),
            configurable: true,
            enumerable: false,
            writable: false,
        },
        [COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]: {
            value: extOpts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
    });

    Object.defineProperty(NaivelyMergedClass, 'name', {
        value: `${argArr.map((x) => x.name).reverse().join('&')}`,
        writable: false,
    });

    return NaivelyMergedClass as any;
}

export type CombineEnum<T extends Record<string, string>[]> =
    T extends [infer A, ...infer B] ?
    (A |
        (B extends Record<string, string>[] ? CombineEnum<B> : never)) :
    (T extends readonly [infer D] ? D : never);

export function CombineEnum<T extends Record<string, string>[]>(...enums: T): CombineEnum<T> {
    const ret: Record<string, string> = {};
    for (const e of enums) {
        Object.assign(ret, e);
    }

    return ret as CombineEnum<T>;
}

const partialTrackMap = new WeakMap<CoercibleMetaClass, CoercibleMetaClass>();
export function Partial<T extends typeof CoercibleMetaClass>(
    cls: T
): MangledConstructor<T, Partial<InstanceType<T>>> {
    if (partialTrackMap.has(cls)) {
        return partialTrackMap.get(cls) as any;
    }
    const opts: { [k: string | symbol]: PropOptions<unknown>; } = {};
    const extOpts: InternalAdditionalPropOptions<unknown> = {};
    abstract class PartialClass extends cls { }

    for (const [k, v] of chainEntriesSimple(cls?.[COERCIBLE_OPTIONS_SYMBOL] || {})) {
        opts[k] = { ...v, partOf: cls.name, required: false };
    }
    Object.assign(extOpts, cls?.[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL] || {});

    Object.defineProperties(PartialClass, {
        [COERCIBLE_OPTIONS_SYMBOL]: {
            value: opts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
        [COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]: {
            value: extOpts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
    });

    Object.defineProperty(PartialClass, 'name', {
        value: `Partial<${cls.name}>`,
        writable: false,
    });

    partialTrackMap.set(cls, PartialClass);

    return PartialClass as any;
}

const requiredTrackMap = new WeakMap<CoercibleMetaClass, CoercibleMetaClass>();
export function Required<T extends typeof CoercibleMetaClass>(
    cls: T
): MangledConstructor<T, Required<InstanceType<T>>> {
    if (requiredTrackMap.has(cls)) {
        return requiredTrackMap.get(cls) as any;
    }
    const opts: { [k: string | symbol]: PropOptions<unknown>; } = {};
    const extOpts: InternalAdditionalPropOptions<unknown> = {};
    abstract class RequiredClass extends cls { }

    for (const [k, v] of chainEntriesSimple(cls?.[COERCIBLE_OPTIONS_SYMBOL] || {})) {
        opts[k] = { ...v, partOf: cls.name, required: true };
    }
    Object.assign(extOpts, cls?.[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL] || {});

    Object.defineProperties(RequiredClass, {
        [COERCIBLE_OPTIONS_SYMBOL]: {
            value: opts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
        [COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]: {
            value: extOpts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
    });

    Object.defineProperty(RequiredClass, 'name', {
        value: `Required<${cls.name}>`,
        writable: false,
    });

    requiredTrackMap.set(cls, RequiredClass);

    return RequiredClass as any;
}

export function Omit<T extends typeof CoercibleMetaClass, P extends (keyof InstanceType<T>)[]>(
    cls: T, ...props: P
): MangledConstructor<T, Omit<InstanceType<T>, typeof props[number]>> {
    if (!props.length) {
        return cls as any;
    }
    const opts: { [k: string | symbol]: PropOptions<unknown>; } = {};
    const extOpts: InternalAdditionalPropOptions<unknown> = {};
    abstract class PartialClass extends cls { }

    for (const [k, v] of chainEntriesSimple(cls?.[COERCIBLE_OPTIONS_SYMBOL] || {})) {
        if (props.includes(k as any)) {
            continue;
        }
        opts[k] = { ...v, partOf: cls.name };
    }
    Object.assign(extOpts, cls?.[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL] || {});

    Object.defineProperties(PartialClass, {
        [COERCIBLE_OPTIONS_SYMBOL]: {
            value: opts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
        [COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]: {
            value: extOpts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
    });

    Object.defineProperty(PartialClass, 'name', {
        value: `Omit<${cls.name}, ${props.join('|')}>`,
        writable: false,
    });

    return PartialClass as any;
}

export function Pick<T extends typeof CoercibleMetaClass, P extends (keyof InstanceType<T>)[]>(
    cls: T, ...props: P
): MangledConstructor<T, Pick<InstanceType<T>, typeof props[number]>> {
    if (!props.length) {
        return cls as any;
    }
    const opts: { [k: string | symbol]: PropOptions<unknown>; } = {};
    const extOpts: InternalAdditionalPropOptions<unknown> = {};
    abstract class PartialClass extends cls { }

    const sourceOpts = cls?.[COERCIBLE_OPTIONS_SYMBOL] || {};
    for (const k of props) {
        const sourceOpt = sourceOpts[k];
        if (!sourceOpt) {
            continue;
        }
        opts[k] = { ...sourceOpt, partOf: cls.name };
    }
    Object.assign(extOpts, cls?.[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL] || {});

    Object.defineProperties(PartialClass, {
        [COERCIBLE_OPTIONS_SYMBOL]: {
            value: opts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
        [COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]: {
            value: extOpts,
            configurable: true,
            enumerable: false,
            writable: false,
        },
    });

    Object.defineProperty(PartialClass, 'name', {
        value: `Pick<${cls.name}, ${props.join('|')}>`,
        writable: false,
    });

    return PartialClass as any;
}

export function Literal<T extends Record<string | symbol, Constructor<any> | object>, P = unknown>(
    literal: T, additionalOpts?: AdditionalPropOptions<P>
): Constructor<
    {
        [k in keyof T]?: T[k] extends Constructor<infer U> ? U : T[k];
    }
> & (typeof Coercible) {
    class AnonCls extends Coercible {
    }

    for (const [k, v] of chainEntriesSimple(literal)) {
        Prop({ type: v })(AnonCls.prototype, k);
    }
    if (additionalOpts) {
        Also(additionalOpts)(AnonCls);
    }

    Object.defineProperty(AnonCls, 'name', {
        value: describeType(AnonCls),
        writable: false,
    });

    return AnonCls as any;
}

// castToType() returns NOT_RESOLVED (instead of throwing) when no type matches and none threw.
function throwUnresolved(types: any[], value: any, path?: string): never {
    const typeNames = types.map((t: any) => (t?.name ? t.name : t).toString());
    throw new CoercionError({
        reason: `Type coercion failed [${typeNames.join('|')}].`,
        path,
        propName: path,
        value,
        types: typeNames,
    });
}

export function ArrayOf<P extends (Constructor<any> | object)[]>(...classes: P): Constructor<
    Array<typeof classes[number] extends Constructor<infer P> ? P : typeof classes[number]>>
    & (typeof CoercibleMetaClass) & {
        from(input: any): Array<typeof classes[number] extends Constructor<infer P> ? P : typeof classes[number]>;
    } {
    if (!classes.length) {
        throw new Error('At least one argument is required');
    }

    const patchedClasses = __patchTypesEnumToSet(classes);
    const castMember = (x: any, i: number) => {
        const r = castToType(patchedClasses, x);
        if (r === NOT_RESOLVED) {
            throwUnresolved(patchedClasses, x, `[${i}]`);
        }

        return r;
    };

    @Also({ arrayOf: classes })
    class ArrayClass extends Coercible {
        constructor() {
            super();

            return new Array(...arguments);
        }

        @AutoConstructor
        static override from(input: any) {
            if (input?.[Symbol.iterator]) {
                if (typeof input === 'string') {
                    return [castMember(input, 0)];
                }
                return Array.from(input).map(castMember);
            }

            return [castMember(input, 0)];
        }
    }

    Object.defineProperty(ArrayClass, 'name', {
        value: `Array<${patchedClasses.map(describeType).join('|')}>`,
        writable: false,
    });

    return ArrayClass as any;
}

export function DictOf<T extends (Constructor<any> | object)[]>(...classes: T): Constructor<
    Record<string | symbol, typeof classes[number] extends Constructor<infer P> ? P : typeof classes[number]>
> & (typeof Coercible) {
    if (!classes.length) {
        throw new Error('At least one argument is required');
    }

    const patchedClasses = __patchTypesEnumToSet(classes);

    @Also({ dictOf: classes })
    class DictClass extends Coercible { }

    Object.defineProperty(DictClass, 'name', {
        value: `Record<string|symbol, ${patchedClasses.map(describeType).join('|')}>`,
        writable: false,
    });

    return DictClass as any;
}

export function AnyOf<T extends Constructor<any>[]>(...classes: T): Constructor<
    typeof classes[number] extends Constructor<infer P> ? P : typeof classes[number]
> & (typeof Coercible) {
    if (!classes.length) {
        throw new Error('At least one argument is required');
    }
    if (classes.length === 1) {
        return classes[0] as any;
    }

    const patchedClasses = __patchTypesEnumToSet(classes);

    @Also({ type: classes })
    class AnyOfClass extends Coercible {
        @AutoConstructor
        static override from(input: any) {
            const r = castToType(patchedClasses, input);
            if (r === NOT_RESOLVED) {
                throwUnresolved(patchedClasses, input);
            }

            return r;
        }
    }

    Object.defineProperty(AnyOfClass, 'name', {
        value: `${patchedClasses.map(describeType).join('|')}`,
        writable: false,
    });

    return AnyOfClass as any;
}

export const OneOf = AnyOf;

const TYPE_NAME_MAP = new WeakMap<any, string>();
const TYPE_NAME_SET = new Set<string>();
const NAME_FINALIZATION_REGISTRY = new FinalizationRegistry((x: string) => {
    TYPE_NAME_SET.delete(x);
});
let trackCounter = 1n;

function hexRepresent(n: bigint) {
    // 8 bytes little-endian, trailing zero bytes trimmed.
    const bytes: number[] = [];
    for (let i = 0n; i < 8n; i++) {
        bytes.push(Number((n >> (8n * i)) & 0xffn));
    }
    while (bytes.length && bytes[bytes.length - 1] === 0) {
        bytes.pop();
    }

    return `0x${bytes.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
export function describeType(x: any) {
    if (!x) {
        return `${x}`;
    }

    if (TYPE_NAME_MAP.has(x)) {
        return TYPE_NAME_MAP.get(x)!;
    }

    trackCounter += 1n;
    let name = `${x}`;

    if (typeof x === 'function' && x.name) {
        name = `${x.name}@${hexRepresent(trackCounter)}`;

        if (isPrimitiveType(x)) {
            name = `${x.name}`.toLowerCase();
        }
    } else if (x instanceof Set) {
        name = `enum@${hexRepresent(trackCounter)}`;
    }

    if (TYPE_NAME_MAP.has(x)) {
        // Conflict
        if (typeof x === 'function') {
            name = `${name}@${hexRepresent(trackCounter)}`;
        } else if (x instanceof Set) {
            name = `enum@${hexRepresent(trackCounter)}`;
        } else {
            name = `object@${hexRepresent(trackCounter)}`;
        }
    }

    TYPE_NAME_MAP.set(x, name);
    TYPE_NAME_SET.add(name);
    NAME_FINALIZATION_REGISTRY.register(x, name);

    return name;
}



export type JSONPrimitive = string | number | boolean | undefined | null;
export const JSONPrimitive = function () {
    @Also({ type: [String, Number, Boolean, undefined, null] })
    class _JSONPrimitive extends Coercible {
        @AutoConstructor
        static override from(input: any) {
            if (typeof input === 'object') {
                if (input !== null) {
                    return `${input}`;
                }
            }

            return input;
        }
    }
    Object.defineProperty(_JSONPrimitive, 'name', {
        value: `JSONPrimitive`,
        writable: false,
    });

    return _JSONPrimitive as any as JSONPrimitive;
}();

