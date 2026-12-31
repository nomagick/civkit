import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    Coercible, AutoCastable, CoercibleMetaClass, AutoCastableMetaClass,
    Prop, Also, AutoConstructor,
    CoercionError, AutoCastingError,
    castToType, inputSingle, autoConstruct, isAutoConstructable,
    isCoercibleClass, isAutoCastableClass, isZodType,
    enumToSet, describeAnonymousValidateFunction,
    NOT_RESOLVED,
    COERCIBLE_OPTIONS_SYMBOL, COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL,
    AUTOCASTABLE_OPTIONS_SYMBOL, AUTOCASTABLE_ADDITIONAL_OPTIONS_SYMBOL,
} from '@civkit/core/coercible';

function coercionError(check?: (err: CoercionError) => void) {
    return (err: unknown) => {
        assert.ok(err instanceof CoercionError, `expected CoercionError, got ${err}`);
        check?.(err);

        return true;
    };
}

describe('legacy aliases', () => {
    it('AutoCastable* names point at the Coercible implementations', () => {
        assert.equal(AutoCastable, Coercible);
        assert.equal(AutoCastableMetaClass, CoercibleMetaClass);
        assert.equal(AutoCastingError, CoercionError);
        assert.equal(isAutoCastableClass, isCoercibleClass);
        assert.equal(AUTOCASTABLE_OPTIONS_SYMBOL, COERCIBLE_OPTIONS_SYMBOL);
        assert.equal(AUTOCASTABLE_ADDITIONAL_OPTIONS_SYMBOL, COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL);
    });
});

describe('castToType', () => {
    it('String stringifies anything', () => {
        assert.equal(castToType([String], 42), '42');
        assert.equal(castToType([String], true), 'true');
        assert.equal(castToType([String], null), 'null');
    });

    it('Number coerces numeric input', () => {
        assert.equal(castToType([Number], '42'), 42);
        assert.equal(castToType([Number], '3.5'), 3.5);
        assert.equal(castToType([Number], true), 1);
    });

    it('Number follows Number() semantics: non-numeric input yields NaN', () => {
        assert.ok(Number.isNaN(castToType([Number], 'abc')));
    });

    it('Number falls through to the next union member for non-numeric input', () => {
        assert.equal(castToType([Number, String], 'abc'), 'abc');
    });

    it('Boolean accepts boolean-ish values only', () => {
        for (const x of [true, 'true', 'TRUE', 'True', 1, '1']) {
            assert.equal(castToType([Boolean], x), true, `${x}`);
        }
        for (const x of [false, 'false', 'FALSE', 'False', 0, '0']) {
            assert.equal(castToType([Boolean], x), false, `${x}`);
        }
        assert.equal(castToType([Boolean], 'yes'), NOT_RESOLVED);
        assert.equal(castToType([Boolean], 2), NOT_RESOLVED);
    });

    it('Boolean treats empty string as false unless String is also allowed', () => {
        assert.equal(castToType([Boolean], ''), false);
        assert.equal(castToType([Boolean, String], ''), '');
    });

    it('Date parses strings, ms and epoch-second strings', () => {
        const iso = '2023-11-14T22:13:20.000Z';
        const ms = Date.parse(iso);

        const fromIso = castToType([Date], iso);
        assert.ok(fromIso instanceof Date);
        assert.equal(fromIso.valueOf(), ms);

        assert.equal(castToType([Date], ms).valueOf(), ms);
        // Unparseable numeric strings: >= 1e10 treated as ms, otherwise seconds.
        assert.equal(castToType([Date], String(ms)).valueOf(), ms);
        assert.equal(castToType([Date], String(ms / 1000)).valueOf(), ms);

        const d = new Date(ms);
        assert.equal(castToType([Date], d).valueOf(), ms);
    });

    it('Date rejects garbage', () => {
        assert.equal(castToType([Date], 'not a date'), NOT_RESOLVED);
    });

    it('Buffer uses Buffer.from', () => {
        const buf = castToType([Buffer], 'hello');
        assert.ok(Buffer.isBuffer(buf));
        assert.equal(buf.toString(), 'hello');
        assert.deepEqual([...castToType([Buffer], [1, 2, 3])], [1, 2, 3]);
    });

    it('Array wraps scalars, Object/Function pass through', () => {
        assert.deepEqual(castToType([Array], 'x'), ['x']);
        const arr = [1];
        assert.equal(castToType([Array], arr), arr);
        const obj = { a: 1 };
        assert.equal(castToType([Object], obj), obj);
        const fn = () => 1;
        assert.equal(castToType([Function], fn), fn);
    });

    it('null / undefined type members', () => {
        assert.equal(castToType([null], 'whatever'), null);
        assert.equal(castToType([undefined], 'whatever'), undefined);
    });

    it('undefined input resolves only if Object or undefined is allowed', () => {
        assert.equal(castToType([Object], undefined), undefined);
        assert.equal(castToType([undefined, String], undefined), undefined);
        assert.equal(castToType([String], undefined), NOT_RESOLVED);
    });

    it('Set members act as enums', () => {
        const s = new Set(['a', 'b']);
        assert.equal(castToType([s], 'a'), 'a');
        assert.equal(castToType([s], 'c'), NOT_RESOLVED);
        assert.equal(castToType([s, Number], '7'), 7);
    });

    it('arbitrary constructors: passes instances through, else constructs', () => {
        class Point {
            constructor(public raw: any) { }
        }
        const p = new Point(1);
        assert.equal(castToType([Point], p), p);
        const constructed = castToType([Point], 'x');
        assert.ok(constructed instanceof Point);
        assert.equal(constructed.raw, 'x');
    });

    it('rethrows the last error when nothing resolved', () => {
        class Strict {
            constructor(input: any) {
                if (input !== 'ok') {
                    throw new RangeError('not ok');
                }
            }
        }
        assert.throws(() => castToType([Strict], 'bad'), RangeError);
        assert.ok(castToType([Strict], 'ok') instanceof Strict);
    });

    it('plain (non-constructor) functions are called with primitive input', () => {
        const upper = (x: any) => String(x).toUpperCase();
        assert.equal(castToType([upper], 'abc'), 'ABC');
    });

    it('types that cannot be the right-hand side of instanceof throw a descriptive TypeError for object input', () => {
        const upper = (x: any) => String(x).toUpperCase();
        assert.throws(() => castToType([upper], { a: 1 }), (err: any) => {
            assert.ok(err instanceof TypeError);
            assert.match(err.message, /^Invalid type function upper: it is expected to be usable as the right-hand side of instanceof, but it is not\./);
            assert.ok(err.cause instanceof TypeError);

            return true;
        });
    });

    it('duck-typed zod schemas use safeParse', () => {
        const fakeZod = {
            _def: {},
            parse(x: any) { return x; },
            safeParse(x: any) {
                return typeof x === 'string' ?
                    { success: true, data: x.toUpperCase() } :
                    { success: false, error: new TypeError('zod: expected string') };
            },
        };
        assert.equal(castToType([fakeZod], 'abc'), 'ABC');
        assert.throws(() => castToType([fakeZod], 1), /zod: expected string/);
        assert.equal(castToType([fakeZod, Number], 1), 1);
    });

    it('first matching union member wins', () => {
        assert.equal(castToType([String, Number], '1'), '1');
        assert.equal(castToType([Boolean, Number], '1'), true);
        assert.equal(castToType([Boolean, Number], '2'), 2);
    });
});

describe('isZodType / isCoercibleClass / isAutoConstructable', () => {
    it('isZodType requires own _def (zod 3) or _zod (zod 4) and a parse function', () => {
        assert.equal(isZodType({ _def: {}, parse() { } }), true);
        assert.equal(isZodType({ _zod: {}, parse() { } }), true);
        assert.equal(isZodType(Object.create({ _zod: {}, parse() { } })), false);
        assert.equal(isZodType({ parse() { } }), false);
        assert.equal(isZodType(Object.create({ _def: {}, parse() { } })), false);
        assert.equal(isZodType({ _def: {}, parse: 1 }), false);
        assert.equal(isZodType(null), false);
        assert.equal(isZodType(String), false);
    });

    it('isCoercibleClass recognises subclasses, metaclass subclasses and decorated plain classes', () => {
        class A extends Coercible { }
        class B extends CoercibleMetaClass { }
        class C {
            @Prop()
            a?: string;
        }
        class D { }
        assert.equal(isCoercibleClass(A), true);
        assert.equal(isCoercibleClass(B), true);
        assert.equal(isCoercibleClass(C), true);
        assert.equal(isCoercibleClass(D), false);
        assert.equal(isCoercibleClass(undefined), false);
        assert.equal(isCoercibleClass(String), false);
    });

    it('isAutoConstructable tracks the @AutoConstructor marker', () => {
        class Custom {
            @AutoConstructor
            static make(input: any) {
                return { made: input };
            }
        }
        assert.equal(isAutoConstructable(Coercible), true);
        assert.equal(isAutoConstructable(Custom), true);
        assert.equal(isAutoConstructable(class { }), false);
        assert.equal(isAutoConstructable(null), false);
        assert.deepEqual(autoConstruct(Custom as any, 5), { made: 5 });
    });

    it('autoConstruct falls back to the generic constructor for undecorated-static classes', () => {
        class Plain {
            @Prop()
            a?: string;
        }
        const r = autoConstruct(Plain, { a: 1 });
        assert.ok(r instanceof Plain);
        assert.equal(r.a, '1');
    });
});

describe('Coercible.from with @Prop', () => {
    it('infers types from design:type metadata', () => {
        class Dto extends Coercible {
            @Prop()
            s?: string;

            @Prop()
            n?: number;

            @Prop()
            b?: boolean;

            @Prop()
            d?: Date;

            @Prop()
            arr?: string[];
        }
        const r = Dto.from({ s: 1, n: '2', b: 'true', d: '2020-01-01T00:00:00Z', arr: 'single' });
        assert.ok(r instanceof Dto);
        assert.equal(r.s, '1');
        assert.equal(r.n, 2);
        assert.equal(r.b, true);
        assert.ok(r.d instanceof Date);
        assert.equal(r.d.toISOString(), '2020-01-01T00:00:00.000Z');
        assert.deepEqual(r.arr, ['single']);
    });

    it('leaves absent optional props unset', () => {
        class Dto extends Coercible {
            @Prop()
            a?: string;
        }
        const r = Dto.from({});
        assert.equal(Object.hasOwn(r, 'a'), false);
    });

    it('throws CoercionError with path info on bad input', () => {
        class Dto extends Coercible {
            @Prop()
            b?: boolean;
        }
        assert.throws(() => Dto.from({ b: 'maybe' }), coercionError((err) => {
            assert.equal(err.path, 'b');
            assert.equal(err.propName, 'b');
            assert.equal(err.value, 'maybe');
            assert.deepEqual(err.types, ['Boolean']);
            assert.equal(err.message, 'At #input(b): Type coercion failed [Boolean].');
        }));
    });

    it('non-numeric input to a Number prop yields NaN', () => {
        class Dto extends Coercible {
            @Prop()
            n?: number;
        }
        assert.ok(Number.isNaN(Dto.from({ n: 'abc' }).n));
    });

    it('required props', () => {
        class Dto extends Coercible {
            @Prop({ required: true, desc: 'the id' })
            id!: string;
        }
        assert.equal(Dto.from({ id: 'x' }).id, 'x');
        assert.throws(() => Dto.from({}), coercionError((err) => {
            assert.equal(err.reason, 'Required but not provided.');
            assert.equal(err.path, 'id');
            assert.equal(err.desc, 'the id');
            assert.match(err.message, /^At #input\(id\): Required but not provided\.$/);
        }));
        assert.throws(() => Dto.from({ id: null }), coercionError((err) => {
            assert.equal(err.reason, 'Required, non-nullable, but received null.');
        }));
    });

    it('nullable props keep null; non-nullable optional props drop it', () => {
        class Dto extends Coercible {
            @Prop({ nullable: true })
            a?: string | null;

            @Prop()
            b?: string;
        }
        const r = Dto.from({ a: null, b: null });
        assert.equal(r.a, null);
        assert.equal(Object.hasOwn(r, 'b'), false);
    });

    it('default applies on undefined and null, and arrays/objects are copied', () => {
        const defArr = ['x'];
        const defObj = { k: 1 };
        class Dto extends Coercible {
            @Prop({ default: 5 })
            n!: number;

            @Prop({ arrayOf: String, default: defArr })
            tags!: string[];

            @Prop({ type: Object, default: defObj })
            meta!: object;

            @Prop({ default: 'dflt', required: true })
            req!: string;
        }
        const r = Dto.from({ n: null });
        assert.equal(r.n, 5);
        assert.equal(r.req, 'dflt');
        assert.deepEqual(r.tags, ['x']);
        assert.notEqual(r.tags, defArr);
        assert.deepEqual(r.meta, { k: 1 });
        assert.notEqual(r.meta, defObj);

        assert.equal(Dto.from({ n: '9' }).n, 9);
    });

    it('defaultFactory receives the input and access path', () => {
        const calls: any[] = [];
        class Dto extends Coercible {
            @Prop({
                defaultFactory(obj, access) {
                    calls.push([obj, access]);

                    return new Date(0);
                }
            })
            at!: Date;
        }
        const input = {};
        const r = Dto.from(input);
        assert.equal(r.at.valueOf(), 0);
        assert.deepEqual(calls, [[input, 'at']]);
        assert.notEqual(Dto.from({}).at, r.at);
    });

    it('path reads from a different (deep) key; string shorthand sets path', () => {
        class Dto extends Coercible {
            @Prop({ path: 'x-timeout', type: Number })
            timeout?: number;

            @Prop('nested.deep.value')
            v?: string;

            @Prop({ path: 'x-flag', type: Boolean })
            flag?: boolean;
        }
        const r = Dto.from({ 'x-timeout': '30', nested: { deep: { value: 7 } } });
        assert.equal(r.timeout, 30);
        assert.equal(r.v, '7');

        assert.equal(Dto.from({ 'x-flag': '0' }).flag, false);
        assert.throws(() => Dto.from({ 'x-flag': 'nah' }), coercionError((err) => {
            assert.equal(err.path, 'x-flag');
            assert.equal(err.propName, 'flag');
            assert.match(err.message, /\(x-flag => flag\)/);
        }));
    });

    it('path takes lodash-style brackets and quoted keys, an exact key first', () => {
        class Dto extends Coercible {
            @Prop('items[1].name')
            second?: string;

            @Prop('meta["a.b"].c')
            quoted?: number;

            @Prop("list[0]['x']")
            single?: string;

            @Prop('a.b')
            exact?: string;
        }
        const r = Dto.from({
            items: [{ name: 'first' }, { name: 'second' }],
            meta: { 'a.b': { c: '3' } },
            list: [{ x: 'y' }],
            'a.b': 'exact key',
            a: { b: 'deep' },
        });
        assert.equal(r.second, 'second');
        assert.equal(r.quoted, 3);
        assert.equal(r.single, 'y');
        assert.equal(r.exact, 'exact key');
        assert.equal(Dto.from({ items: [] }).second, undefined);
    });

    it('union types via type array', () => {
        class Dto extends Coercible {
            @Prop({ type: [Number, Boolean] })
            v?: number | boolean;
        }
        assert.equal(Dto.from({ v: 'true' }).v, true);
        assert.equal(Dto.from({ v: '12' }).v, 12);
    });

    it('enums: plain TS enums and Sets', () => {
        enum Engine { Browser = 'browser', Http = 'http' }
        class Dto extends Coercible {
            @Prop({ type: Engine, default: Engine.Http })
            engine!: Engine;

            @Prop({ type: new Set([1, 2, 3]) })
            level?: number;

            @Prop({ arrayOf: Engine })
            engines?: Engine[];
        }
        assert.equal(Dto.from({}).engine, 'http');
        assert.equal(Dto.from({ engine: 'browser' }).engine, Engine.Browser);
        assert.equal(Dto.from({ level: 2 }).level, 2);
        assert.deepEqual(Dto.from({ engines: ['http', 'browser'] }).engines, ['http', 'browser']);

        assert.throws(() => Dto.from({ engine: 'ftp' }), coercionError((err) => {
            assert.deepEqual(err.types, ['"browser" | "http"']);
            assert.match(err.message, /Type coercion failed \["browser" \| "http"\]/);
        }));
        assert.throws(() => Dto.from({ level: '2' }), CoercionError);
        assert.throws(() => Dto.from({ engines: ['http', 'ftp'] }), coercionError((err) => {
            assert.equal(err.path, 'engines[1]');
            assert.equal(err.propName, 'engines[1]');
        }));
    });

    it('arrayOf casts each member, wraps scalars, memberNullable', () => {
        class Dto extends Coercible {
            @Prop({ arrayOf: Number })
            nums?: number[];

            @Prop({ arrayOf: String, memberNullable: true })
            maybe?: (string | null)[];

            @Prop({ arrayOf: String })
            strict?: string[];

            @Prop({ type: Array })
            anything?: any[];

            @Prop({ arrayOf: Boolean })
            flags?: boolean[];
        }
        const r = Dto.from({ nums: ['1', 2], maybe: ['a', null], anything: 5 });
        assert.deepEqual(r.nums, [1, 2]);
        assert.deepEqual(r.maybe, ['a', null]);
        assert.deepEqual(r.anything, [5]);
        assert.deepEqual(Dto.from({ nums: '3' }).nums, [3]);

        assert.throws(() => Dto.from({ flags: [true, 'nah'] }), coercionError((err) => {
            assert.equal(err.path, 'flags[1]');
            assert.equal(err.propName, 'flags[1]');
            assert.equal(err.value, 'nah');
        }));
        assert.throws(() => Dto.from({ strict: ['a', undefined] }), coercionError((err) => {
            assert.equal(err.path, 'strict[1]');
        }));
    });

    it('validate: boolean results', () => {
        function positive(v: number) {
            return v > 0;
        }
        class Dto extends Coercible {
            @Prop({ type: Number, validate: positive })
            n?: number;

            @Prop({ arrayOf: Number, validate: [(v: number) => v < 10] as any })
            list?: number[];
        }
        assert.equal(Dto.from({ n: '5' }).n, 5);
        assert.throws(() => Dto.from({ n: -1 }), coercionError((err) => {
            assert.equal(err.reason, 'Rejected by validator positive.');
            assert.equal(err.path, 'n');
            assert.equal(err.value, -1);
        }));
        assert.throws(() => Dto.from({ list: [1, 20] }), coercionError((err) => {
            assert.equal(err.path, 'list[1]');
            assert.match(err.reason, /^Rejected by validator \(v\) => v < 10\.$/);
        }));
    });

    it('validate: receives the raw input object as 2nd arg and host as this', () => {
        let seen: any;
        let self: any;
        class Dto extends Coercible {
            @Prop({
                type: Number,
                validate: function (this: any, v: number, obj: any) {
                    seen = [v, obj];
                    self = this;

                    return true;
                },
            })
            n?: number;
        }
        const input = { n: '1' };
        Dto.from(input);
        assert.deepEqual(seen, [1, input]);
        assert.equal(self, Dto);
    });

    it('validate: thrown errors are wrapped', () => {
        class Dto extends Coercible {
            @Prop({
                type: Number, validate: function noOdd(v: number) {
                    if (v % 2) {
                        throw new Error('odd');
                    }

                    return true;
                }
            })
            n?: number;
        }
        assert.throws(() => Dto.from({ n: 3 }), coercionError((err) => {
            assert.equal(err.reason, `Validator 'noOdd' has thrown an error: odd.`);
            assert.equal(err.path, 'n');
        }));
    });

    it('validate: thrown error is exposed as cause', () => {
        const inner = new Error('odd');
        class Dto extends Coercible {
            @Prop({ type: Number, validate: () => { throw inner; } })
            n?: number;
        }
        assert.throws(() => Dto.from({ n: 3 }), coercionError((err) => {
            assert.equal(err.cause, inner);
            assert.equal(err.error, inner);
        }));
    });

    it('validate: Error result rejects for array members', () => {
        class Dto extends Coercible {
            @Prop({ arrayOf: Number, validate: (v: number) => v > 0 ? true : new Error('must be positive') })
            list?: number[];
        }
        assert.throws(() => Dto.from({ list: [1, -1] }), coercionError((err) => {
            assert.match(err.reason, /: must be positive\.$/);
            assert.equal(err.path, 'list[1]');
        }));
    });

    it('validate: Error result rejects for scalar props, like for arrays and dicts', () => {
        class Dto extends Coercible {
            @Prop({ type: Number, validate: (v: number) => v > 0 ? true : new Error('must be positive') })
            n?: number;
        }
        assert.equal(Dto.from({ n: 1 }).n, 1);
        assert.throws(() => Dto.from({ n: -1 }), (err: any) => {
            assert.ok(err instanceof CoercionError);
            assert.match(err.message, /^At #input\(n\): Rejected by validator '.*': must be positive\.$/);

            return true;
        });
    });

    it('validateCollection runs on the whole cast array', () => {
        class Dto extends Coercible {
            @Prop({ arrayOf: String, validateCollection: (v: string[]) => v.length <= 2 })
            tags?: string[];

            @Prop({ arrayOf: String, validateCollection: (v: string[]) => new Set(v).size === v.length ? true : new Error('dup') })
            uniq?: string[];
        }
        assert.deepEqual(Dto.from({ tags: ['a', 'b'] }).tags, ['a', 'b']);
        assert.throws(() => Dto.from({ tags: ['a', 'b', 'c'] }), coercionError((err) => {
            assert.match(err.reason, /^Rejected by collection validator/);
            assert.equal(err.path, 'tags');
            assert.deepEqual(err.value, ['a', 'b', 'c']);
        }));
        assert.throws(() => Dto.from({ uniq: ['a', 'a'] }), coercionError((err) => {
            assert.match(err.reason, /: dup\.$/);
        }));
    });

    it('dictOf casts values, validates members and collection', () => {
        class Dto extends Coercible {
            @Prop({ dictOf: Number, validate: (v: number) => v >= 0 })
            counts?: Record<string, number>;

            @Prop({ dictOf: String, memberNullable: true, validateCollection: (v: object) => Object.keys(v).length < 3 })
            labels?: Record<string, string | null>;

            @Prop({ dictOf: Boolean })
            flags?: Record<string, boolean>;
        }
        assert.deepEqual(Dto.from({ counts: { a: '1', b: 2 } }).counts, { a: 1, b: 2 });
        assert.deepEqual(Dto.from({ counts: 'scalar' }).counts, {});
        assert.deepEqual(Dto.from({ labels: { a: 1, b: null } }).labels, { a: '1', b: null });

        assert.throws(() => Dto.from({ counts: { a: -1 } }), coercionError((err) => {
            assert.equal(err.path, 'counts.a');
            assert.equal(err.propName, 'counts.a');
        }));
        assert.throws(() => Dto.from({ flags: { a: 'nah' } }), coercionError((err) => {
            assert.equal(err.path, 'flags.a');
        }));
        assert.throws(() => Dto.from({ labels: { a: 1, b: 2, c: 3 } }), coercionError((err) => {
            assert.equal(err.path, 'labels');
        }));
    });

    it('dictOf failure reports propName (not access path)', () => {
        class Dto extends Coercible {
            @Prop({ path: 'raw', dictOf: Boolean })
            flags?: Record<string, boolean>;
        }
        assert.throws(() => Dto.from({ raw: { a: 'nah' } }), coercionError((err) => {
            assert.equal(err.path, 'raw.a');
            assert.equal(err.propName, 'flags.a');
        }));
    });

    it('nested Coercible classes, with path propagation for errors', () => {
        class Inner extends Coercible {
            @Prop({ required: true })
            x!: number;
        }
        class Outer extends Coercible {
            @Prop()
            inner?: Inner;

            @Prop({ arrayOf: Inner })
            items?: Inner[];

            @Prop({ dictOf: Inner })
            byKey?: Record<string, Inner>;
        }
        const r = Outer.from({ inner: { x: '1' }, items: [{ x: 2 }], byKey: { k: { x: 3 } } });
        assert.ok(r.inner instanceof Inner);
        assert.equal(r.inner.x, 1);
        assert.ok(r.items![0] instanceof Inner);
        assert.equal(r.items![0].x, 2);
        assert.equal(r.byKey!.k.x, 3);

        const existing = Inner.from({ x: 9 });
        assert.equal(Outer.from({ inner: existing }).inner, existing);

        assert.throws(() => Outer.from({ inner: {} }), coercionError((err) => {
            assert.equal(err.path, 'inner.x');
            assert.equal(err.propName, 'inner.x');
            assert.equal(err.message, 'At #input(inner.x): Required but not provided.');
        }));
        assert.throws(() => Outer.from({ items: [{ x: 1 }, {}] }), coercionError((err) => {
            assert.equal(err.path, 'items[1].x');
            assert.equal(err.propName, 'items[1].x');
        }));
        assert.throws(() => Outer.from({ byKey: { k: {} } }), coercionError((err) => {
            assert.equal(err.path, 'byKey.k.x');
        }));
    });

    it('missing type info throws a plain Error', () => {
        class Dto extends Coercible {
            @Prop({ type: undefined })
            v?: any;
        }
        // design:type for `any` is Object, so the decorator fills it in.
        assert.deepEqual(Dto.from({ v: { a: 1 } }).v, { a: 1 });

        assert.throws(() => inputSingle('Host', { a: 1 }, 'a', {}), /Type info not provided: a/);
    });

    it('subclasses inherit parent props without leaking back', () => {
        class Base extends Coercible {
            @Prop({ required: true })
            id!: string;
        }
        class Child extends Base {
            @Prop()
            extra?: number;
        }
        const c = Child.from({ id: 1, extra: '2' });
        assert.ok(c instanceof Child);
        assert.equal(c.id, '1');
        assert.equal(c.extra, 2);
        assert.throws(() => Child.from({ extra: 1 }), CoercionError);

        const b = Base.from({ id: 'a', extra: 3 });
        assert.equal(Object.hasOwn(b, 'extra'), false);
    });

    it('constructor args after input are forwarded to the class constructor', () => {
        class Dto extends Coercible {
            tag: string;

            @Prop()
            a?: string;

            constructor(tag?: string) {
                super();
                this.tag = tag || 'none';
            }
        }
        const r: Dto = Dto.from({ a: 'x' }, 'hello') as any;
        assert.equal(r.tag, 'hello');
        assert.equal(r.a, 'x');
    });

    it('a custom @AutoConstructor static is used when nested', () => {
        class Money extends Coercible {
            cents = 0;

            @AutoConstructor
            static override from(input: any) {
                const m = new Money();
                m.cents = Math.round(Number(input) * 100);

                return m;
            }
        }
        class Order extends Coercible {
            @Prop()
            price?: Money;
        }
        const o = Order.from({ price: '1.5' });
        assert.ok(o.price instanceof Money);
        assert.equal(o.price.cents, 150);
    });
});

describe('@Also (class-level options)', () => {
    it('dictOf keeps and casts unknown extra keys', () => {
        @Also({ dictOf: Boolean })
        class Dto extends Coercible {
            @Prop()
            name?: string;
        }
        const r: any = Dto.from({ name: 1, a: 'true', b: 0 });
        assert.equal(r.name, '1');
        assert.equal(r.a, true);
        assert.equal(r.b, false);
        assert.throws(() => Dto.from({ name: 'n', a: 'xx' }), coercionError((err) => {
            assert.equal(err.path, 'a');
        }));
    });

    it('dictOf: Object keeps extra keys verbatim; without it extras are dropped', () => {
        @Also({ dictOf: Object })
        class Loose extends Coercible {
            @Prop()
            a?: string;
        }
        class Tight extends Coercible {
            @Prop()
            a?: string;
        }
        const obj = { deep: true };
        const l: any = Loose.from({ a: 1, extra: obj });
        assert.equal(l.extra, obj);
        const t: any = Tight.from({ a: 1, extra: obj });
        assert.equal(Object.hasOwn(t, 'extra'), false);
    });

    it('class-level validate sees the constructed instance and input', () => {
        let seen: any[] = [];
        @Also({
            desc: 'range',
            validate: function rangeOk(this: any, inst: any, input: any) {
                seen = [this, inst, input];

                return inst.min <= inst.max;
            }
        })
        class Range extends Coercible {
            @Prop({ required: true })
            min!: number;

            @Prop({ required: true })
            max!: number;
        }
        const input = { min: 1, max: 2 };
        const r = Range.from(input);
        assert.deepEqual(seen, [Range, r, input]);

        assert.throws(() => Range.from({ min: 3, max: 2 }), coercionError((err) => {
            assert.equal(err.reason, 'Rejected by validator rangeOk.');
            assert.equal(err.hostName, 'Range');
            assert.equal(err.desc, 'range');
            assert.equal(err.message, 'At #Range: Rejected by validator rangeOk.');
        }));
    });

    it('class-level validate: thrown and returned Errors are both rejections', () => {
        @Also({ validate: [() => true, (inst: any) => inst.a === 'x' ? true : new Error('need x')] as any })
        class A extends Coercible {
            @Prop()
            a?: string;
        }
        @Also({ validate: () => { throw new Error('kaboom'); } })
        class B extends Coercible {
            @Prop()
            a?: string;
        }
        assert.equal(A.from({ a: 'x' }).a, 'x');
        assert.throws(() => A.from({ a: 'y' }), coercionError((err) => {
            assert.match(err.reason, /: need x\.$/);
        }));
        assert.throws(() => B.from({}), coercionError((err) => {
            assert.match(err.reason, /has thrown an error: kaboom\.$/);
        }));
    });

    it('@Also on a subclass does not mutate the parent options', () => {
        @Also({ desc: 'parent' })
        class Parent extends Coercible {
            @Prop()
            a?: string;
        }
        @Also({ desc: 'child' })
        class Kid extends Parent { }

        assert.equal(Kid[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]?.desc, 'child');
        assert.equal(Parent[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]?.desc, 'parent');
    });

    it('@Also on a subclass inherits the parent options it does not override', () => {
        @Also({ dictOf: Number, desc: 'parent' })
        class Parent extends Coercible {
            @Prop()
            a?: string;
        }
        @Also({ desc: 'child' })
        class Kid extends Parent { }

        assert.deepEqual({ ...Kid.from({ a: 'x', z: '5' }) }, { a: 'x', z: 5 });
        assert.deepEqual({ ...Parent.from({ a: 'x', z: '5' }) }, { a: 'x', z: 5 });
    });

    it('@Also on a subclass works when the parent has @Also but no @Prop', () => {
        @Also({ desc: 'parent' })
        class Parent extends Coercible { }

        assert.doesNotThrow(() => {
            @Also({ desc: 'child' })
            class Kid extends Parent { }

            return Kid;
        });
    });
});

describe('inputSingle', () => {
    it('casts the whole input when prop is undefined', () => {
        assert.equal(inputSingle(undefined, '5', undefined, { type: Number }), 5);
        assert.deepEqual(inputSingle(undefined, ['1'], undefined, { arrayOf: Number }), [1]);
    });

    it('carries hostName into errors', () => {
        assert.throws(() => inputSingle('MyHost', { a: 'x' }, 'a', { type: Boolean }), coercionError((err) => {
            assert.equal(err.hostName, 'MyHost');
            assert.equal(err.message, 'At #MyHost(a): Type coercion failed [Boolean].');
        }));
    });
});

describe('CoercionError', () => {
    it('builds a message from host, path and reason', () => {
        const e1 = new CoercionError({ reason: 'bad thing', path: 'a.b', propName: 'a.b', hostName: 'H' });
        assert.equal(e1.message, 'At #H(a.b): Bad thing');
        assert.ok(e1 instanceof Error);

        const e2 = new CoercionError({ reason: 'x', path: 'raw', propName: 'nice' });
        assert.equal(e2.message, 'At #input(raw => nice): X');

        const e3 = new CoercionError({ reason: 'x' });
        assert.equal(e3.message, 'At #input: X');
    });

    it('error accessor aliases cause', () => {
        const e = new CoercionError({ reason: 'x', error: 'inner' });
        assert.equal(e.error, 'inner');
        assert.equal(e.cause, 'inner');
        e.error = 'other';
        assert.equal(e.cause, 'other');
    });
});

describe('enumToSet / describeAnonymousValidateFunction', () => {
    it('enumToSet collects values, is cached per enum object, and has readable toString', () => {
        enum Color { Red = 'red', Blue = 'blue' }
        const s = enumToSet(Color);
        assert.deepEqual([...s], ['red', 'blue']);
        assert.equal(enumToSet(Color), s);
        assert.equal(`${s}`, '"red" | "blue"');

        assert.equal(`${enumToSet({})}`, 'Ø');

        const big: Record<string, string> = {};
        for (let i = 0; i < 50; i++) {
            big[`k${i}`] = `value${i}`;
        }
        const str = `${enumToSet(big)}`;
        assert.equal(str.length, 131);
        assert.ok(str.endsWith('...'));
    });

    it('numeric enums include both names and values', () => {
        enum Num { A, B }
        assert.deepEqual([...enumToSet(Num)], ['A', 'B', 0, 1]);
        assert.equal(`${enumToSet(Num)}`, '"A" | "B" | 0 | 1');
    });

    it('describeAnonymousValidateFunction prefers names, falls back to source', () => {
        function namedCheck() { return true; }
        assert.equal(describeAnonymousValidateFunction(namedCheck), 'namedCheck');
        const opts = { validate() { return true; } };
        assert.match(describeAnonymousValidateFunction(opts.validate), /^validate\(\) \{/);
        assert.equal(describeAnonymousValidateFunction('nope' as any), '');
        const long = eval(`(() =>\n${'1 + '.repeat(100)}1)`);
        const longDesc = describeAnonymousValidateFunction(long);
        assert.equal(longDesc.length, 128);
        assert.ok(!longDesc.includes('\n'));
    });
});
