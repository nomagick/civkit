import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z, ZodError, ZodObject } from 'zod';

import * as core from '@civkit/core/coercible';
import { Coercible, Prop, Also, COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL, COERCIBLE_OPTIONS_SYMBOL } from '@civkit/core/coercible';
import {
    CastZod, toZod, Combine, Omit as OmitOf, Pick as PickOf,
    CombineEnum, Required, Literal, ArrayOf, DictOf, AnyOf, OneOf, describeType, JSONPrimitive,
} from '@civkit/zod';

enum Color {
    Red = 'red',
    Blue = 'blue',
}

class Inner extends Coercible {
    @Prop({ required: true })
    v!: number;
}

class Everything extends Coercible {
    @Prop({ required: true })
    str!: string;

    @Prop()
    num?: number;

    @Prop()
    bool?: boolean;

    @Prop()
    when?: Date;

    @Prop({ type: Object })
    anything?: any;

    @Prop({ type: Function })
    fn?: any;

    @Prop({ type: BigInt })
    big?: bigint;

    @Prop({ type: Symbol })
    sym?: symbol;

    @Prop({ type: Array })
    arr?: unknown[];

    @Prop({ type: Buffer })
    buf?: Buffer;

    @Prop({ type: Color })
    color?: Color;

    @Prop({ type: Inner })
    inner?: Inner;

    @Prop({ type: z.string().email() })
    email?: string;

    @Prop({ type: [String, Number] })
    strOrNum?: string | number;

    @Prop({ type: [String, null] })
    strOrNull?: string | null;
}

describe('re-exports', () => {
    it('passes through helpers from @civkit/core/coercible', () => {
        assert.equal(CombineEnum, core.CombineEnum);
        assert.equal(Required, core.Required);
        assert.equal(Literal, core.Literal);
        assert.equal(ArrayOf, core.ArrayOf);
        assert.equal(DictOf, core.DictOf);
        assert.equal(AnyOf, core.AnyOf);
        assert.equal(OneOf, core.OneOf);
        assert.equal(describeType, core.describeType);
        assert.equal(JSONPrimitive, core.JSONPrimitive);
    });
});

describe('CastZod', () => {
    const Point = CastZod(z.object({ x: z.number(), y: z.number().default(0) }));

    it('produces a Coercible class carrying the schema in additional options', () => {
        assert.ok(Point.prototype instanceof Coercible);
        assert.ok(core.isCoercibleClass(Point));
        const extra = (Point as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL];
        assert.ok(core.isZodType(extra.zod));
        assert.ok(extra.zod instanceof ZodObject);
        assert.equal(describeType(Point), Point.name);
    });

    it('from() parses with zod, applies defaults and strips unknown keys', () => {
        const p = Point.from({ x: 1, extra: true });
        assert.ok(p instanceof Point);
        assert.deepEqual({ ...p }, { x: 1, y: 0 });
    });

    it('from() throws the ZodError on invalid input', () => {
        assert.throws(() => Point.from({ x: 'nope' }), ZodError);
        assert.throws(() => Point.from(null), ZodError);
    });

    it('validates non-object schemas but returns an instance', () => {
        const Str = CastZod(z.string().min(2));
        assert.ok((Str.from('ok') as any) instanceof Str);
        assert.throws(() => Str.from('x'), ZodError);
    });

    it('works as a @Prop type of another Coercible', () => {
        class Holder extends Coercible {
            @Prop({ type: Point, required: true })
            point!: InstanceType<typeof Point>;
        }
        const h = Holder.from({ point: { x: 3 } });
        assert.ok(h.point instanceof Point);
        assert.equal((h.point as any).y, 0);
        assert.throws(() => Holder.from({ point: { x: 'bad' } }));
    });

    it('subclasses with extra @Prop fields keep both zod and Prop data', () => {
        class Labeled extends Point {
            @Prop({ required: true })
            label!: string;
        }
        const l = Labeled.from({ x: 1, label: 'here' });
        assert.equal((l as any).label, 'here');
        assert.equal((l as any).x, 1);
    });
});

describe('toZod', () => {
    const schema = toZod(Everything, z) as ZodObject<any>;

    it('maps primitive design types and explicit types', () => {
        const ok = schema.parse({
            str: 's', num: 1, bool: true, when: new Date(0), anything: { a: 1 }, fn: () => 0,
            big: 1n, sym: Symbol('x'), arr: [1, 'a'], buf: Buffer.from('x'), color: 'red',
            inner: { v: 1 }, email: 'a@b.co', strOrNum: 3, strOrNull: null,
        });
        assert.equal(ok.str, 's');
        assert.equal(ok.color, 'red');
        assert.deepEqual(ok.inner, { v: 1 });
    });

    it('treats non-required props as optional and required ones as mandatory', () => {
        assert.deepEqual(schema.parse({ str: 's' }), { str: 's' });
        assert.throws(() => schema.parse({}), ZodError);
    });

    for (const [key, bad] of Object.entries({
        str: 1, num: 'x', bool: 'true', when: '2020-01-01', big: 1, sym: 's', arr: 'x',
        color: 'green', inner: { v: 'x' }, email: 'not-an-email', strOrNum: true, strOrNull: 0,
    })) {
        it(`rejects a wrong type for ${key}`, () => {
            assert.equal(schema.safeParse({ str: 's', [key]: bad }).success, false);
        });
    }

    it('maps unknown classes to z.unknown()', () => {
        assert.equal(schema.safeParse({ str: 's', buf: 'anything goes' }).success, true);
    });

    it('handles arrayOf with member validation, nullability and collection validation', () => {
        class Arr extends Coercible {
            @Prop({
                arrayOf: Number, required: true, memberNullable: true,
                validate: (x: number) => x > 0,
                validateCollection: (x: unknown[]) => x.length < 3,
            })
            nums!: (number | null)[];

            @Prop({ arrayOf: [String, Boolean] })
            mixed?: (string | boolean)[];
        }
        const s = toZod(Arr, z);
        assert.deepEqual(s.parse({ nums: [1, null], mixed: ['a', true] }), { nums: [1, null], mixed: ['a', true] });
        assert.equal(s.safeParse({ nums: [0] }).success, false);
        assert.equal(s.safeParse({ nums: [1, 2, 3] }).success, false);
        assert.equal(s.safeParse({ nums: 1 }).success, false);
        assert.equal(s.safeParse({ nums: [], mixed: [1] }).success, false);
    });

    it('handles dictOf with member validation, nullability and collection validation', () => {
        class Dict extends Coercible {
            @Prop({
                dictOf: Number, required: true, memberNullable: true,
                validate: (x: number) => x >= 0,
                validateCollection: (x: object) => Object.keys(x).length > 0,
            })
            d!: Record<string, number | null>;

            @Prop({ dictOf: [String, Number] })
            u?: Record<string, string | number>;
        }
        const s = toZod(Dict, z);
        assert.deepEqual(s.parse({ d: { a: 1, b: null }, u: { a: 'x', b: 2 } }), { d: { a: 1, b: null }, u: { a: 'x', b: 2 } });
        assert.equal(s.safeParse({ d: { a: -1 } }).success, false);
        assert.equal(s.safeParse({ d: {} }).success, false);
        assert.equal(s.safeParse({ d: { a: 1 }, u: { a: true } }).success, false);
    });

    it('applies validate, nullable, default, defaultFactory, desc and path', () => {
        let n = 0;
        class Misc extends Coercible {
            @Prop({ validate: (x: string) => x.startsWith('a') })
            a?: string;

            @Prop({ type: String, nullable: true, required: true })
            n!: string | null;

            @Prop({ default: 'dflt' })
            withDefault?: string;

            @Prop({ type: Number, defaultFactory: () => ++n })
            factory?: number;

            @Prop({ desc: 'described' })
            described?: string;

            @Prop({ path: 'real-name' })
            aliased?: string;
        }
        const s = toZod(Misc, z) as ZodObject<any>;
        assert.deepEqual(s.parse({ n: null, 'real-name': 'r' }), {
            n: null, withDefault: 'dflt', factory: 1, 'real-name': 'r',
        });
        assert.equal(s.parse({ n: 'x' }).factory, 2);
        assert.equal(s.safeParse({ n: 'x', a: 'bad' }).success, false);
        assert.equal(s.safeParse({ a: 'abc' }).success, false);
        assert.equal(s.shape.described.description, 'described');
        assert.ok('real-name' in s.shape);
        assert.ok(!('aliased' in s.shape));
    });

    it('includes inherited props', () => {
        class Child extends Inner {
            @Prop()
            w?: string;
        }
        const s = toZod(Child, z) as ZodObject<any>;
        assert.deepEqual(Object.keys(s.shape).sort(), ['v', 'w']);
        assert.equal(s.safeParse({ w: 'x' }).success, false);
    });

    it('returns an empty object schema for classes without props', () => {
        class Empty extends Coercible { }
        assert.deepEqual(toZod(Empty, z).parse({ a: 1 }), {});
        assert.deepEqual(toZod(undefined as any, z).parse({}), {});
    });

    it('intersects with additional dictOf', () => {
        @Also({ dictOf: [String, Number], memberNullable: true, validate: (x: unknown) => x !== 'bad', validateCollection: (x: object) => Object.keys(x).length < 4 })
        class Bag extends Coercible {
            @Prop({ required: true })
            id!: string;
        }
        const s = toZod(Bag, z);
        assert.deepEqual(s.parse({ id: 'i', a: 1, b: null }), { id: 'i', a: 1, b: null });
        assert.equal(s.safeParse({ id: 'i', a: true }).success, false);
        assert.equal(s.safeParse({ id: 'i', a: 'bad' }).success, false);
        assert.equal(s.safeParse({ id: 'i', a: 1, b: 2, c: 3 }).success, false);
        assert.equal(s.safeParse({ a: 1 }).success, false);
    });

    it('handles a single additional dictOf type', () => {
        @Also({ dictOf: Number })
        class Nums extends Coercible { }
        const s = toZod(Nums, z);
        assert.deepEqual(s.parse({ a: 1 }), { a: 1 });
        assert.equal(s.safeParse({ a: 'x' }).success, false);
    });

    it('rejects non-arrays for additional arrayOf', () => {
        @Also({ arrayOf: Number })
        class List extends Coercible { }
        assert.equal(toZod(List, z).safeParse({}).success, false);
        assert.equal(toZod(List, z).safeParse('x').success, false);
    });

    it('accepts arrays for additional arrayOf', () => {
        @Also({ arrayOf: Number, memberNullable: true, validate: (x: unknown) => x !== 0, validateCollection: (x: unknown[]) => x.length > 0 })
        class List extends Coercible { }
        const s = toZod(List, z);
        assert.deepEqual(s.parse([1, null]), [1, null]);
        assert.equal(s.safeParse([0]).success, false);
        assert.equal(s.safeParse([]).success, false);

        @Also({ arrayOf: [String, Number] })
        class List2 extends Coercible { }
        assert.deepEqual(toZod(List2, z).parse(['a', 1]), ['a', 1]);
    });

    it('intersects with additional type', () => {
        @Also({ type: [Object], validate: (x: any) => !x.forbidden })
        class Typed extends Coercible {
            @Prop()
            a?: string;
        }
        const s = toZod(Typed, z);
        assert.equal(s.safeParse({ a: 'x' }).success, true);
        assert.equal(s.safeParse({ a: 'x', forbidden: true }).success, false);

        @Also({ type: Object })
        class Typed2 extends Coercible { }
        assert.equal(toZod(Typed2, z).safeParse({}).success, true);
    });

    it('intersects with an additional zod schema', () => {
        @Also({ zod: z.object({ extra: z.literal(1) }) })
        class WithZod extends Coercible {
            @Prop()
            a?: string;
        }
        const s = toZod(WithZod, z);
        assert.deepEqual(s.parse({ a: 'x', extra: 1 }), { a: 'x', extra: 1 });
        assert.equal(s.safeParse({ a: 'x' }).success, false);
    });

    it('carries the additional desc onto the schema', () => {
        @Also({ desc: 'A described class' })
        class Described extends Coercible { }
        assert.equal(toZod(Described, z).description, 'A described class');
    });

    it('maps CastZod classes through their own schema when nested', () => {
        const Pt = CastZod(z.object({ x: z.number() }));
        class Holder extends Coercible {
            @Prop({ type: Pt, required: true })
            p!: any;
        }
        const s = toZod(Holder, z);
        assert.deepEqual(s.parse({ p: { x: 1 } }), { p: { x: 1 } });
        assert.equal(s.safeParse({ p: { x: 'no' } }).success, false);
    });
});

describe('Combine', () => {
    class A extends Coercible {
        @Prop({ required: true })
        a!: string;

        aMethod() {
            return 'a';
        }

        static aStatic() {
            return 'A';
        }
    }

    @Also({ desc: 'B desc', openapi: { desc: 'B api' } })
    class B extends Coercible {
        @Prop()
        b?: number;

        bMethod() {
            return 'b';
        }
    }

    it('requires at least one class and returns a single one unchanged', () => {
        assert.throws(() => (Combine as any)(), /At least one argument/);
        assert.equal(Combine(A), A);
    });

    it('merges props, prototype and static members and names the class', () => {
        const AB = Combine(A, B);
        assert.equal(AB.name, 'A&B');
        const opts = (AB as any)[COERCIBLE_OPTIONS_SYMBOL];
        assert.deepEqual(Object.keys(opts).sort(), ['a', 'b']);
        assert.equal(opts.a.partOf, 'A');
        assert.equal(opts.b.partOf, 'B');
        const ab = AB.from({ a: 'x', b: '2' }) as any;
        assert.equal(ab.a, 'x');
        assert.equal(ab.b, 2);
        assert.equal(ab.aMethod(), 'a');
        assert.equal(ab.bMethod(), 'b');
        assert.equal((AB as any).aStatic(), 'A');
        assert.deepEqual(toZod(AB, z).parse({ a: 'x', b: 2 }), { a: 'x', b: 2 });
    });

    it('concatenates descriptions and openapi descriptions', () => {
        @Also({ desc: 'C desc', openapi: { desc: 'C api' } })
        class C extends Coercible { }
        const ext = (Combine(B, C) as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL];
        assert.match(ext.desc, /B desc/);
        assert.match(ext.desc, /C desc/);
        assert.match(ext.desc, /\n\n/);
        assert.match(ext.openapi.desc, /B api\n\nC api|C api\n\nB api/);
    });

    it('unions additional type / arrayOf / dictOf', () => {
        @Also({ dictOf: String })
        class D1 extends Coercible { }
        @Also({ dictOf: Number })
        class D2 extends Coercible { }
        @Also({ dictOf: [Number, Boolean] })
        class D3 extends Coercible { }
        const D = Combine(D1, D2, D3);
        const ext = (D as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL];
        assert.deepEqual(new Set(ext.dictOf), new Set([String, Number, Boolean]));
        const s = toZod(D, z);
        assert.equal(s.safeParse({ a: 'x', b: 1, c: true }).success, true);
        assert.equal(s.safeParse({ a: null }).success, false);
    });

    it('adds dictOf Object when Object is one of the parts', () => {
        const AO = Combine(A, Object as any);
        assert.equal((AO as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].dictOf, Object);

        @Also({ dictOf: [String] })
        class DS extends Coercible { }
        const DO = Combine(DS, Object as any);
        assert.ok((DO as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].dictOf.includes(Object));
    });

    it('merges zod object schemas from CastZod parts', () => {
        const X = CastZod(z.object({ x: z.number() }));
        const Y = CastZod(z.object({ y: z.string() }));
        const XY = Combine(X, Y);
        const zs = (XY as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].zod;
        assert.deepEqual(Object.keys(zs.shape).sort(), ['x', 'y']);
        const s = toZod(XY, z);
        assert.deepEqual(s.parse({ x: 1, y: 'a' }), { x: 1, y: 'a' });
        assert.equal(s.safeParse({ x: 1 }).success, false);
    });

    it('intersects non-object zod schemas', () => {
        const X = CastZod(z.object({ x: z.number() }));
        const S = CastZod(z.record(z.string(), z.any()));
        const zs = (Combine(X, S) as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].zod;
        assert.ok(core.isZodType(zs));
        assert.deepEqual(zs.parse({ x: 1, other: 'kept' }), { x: 1, other: 'kept' });
        assert.equal(zs.safeParse({ x: 'n' }).success, false);
    });
});

describe('Omit / Pick', () => {
    class User extends Coercible {
        @Prop({ required: true })
        id!: string;

        @Prop({ required: true })
        name!: string;

        @Prop()
        age?: number;
    }

    const ZUser = CastZod(z.object({ id: z.string(), name: z.string() }));

    it('return the class unchanged without props', () => {
        assert.equal(OmitOf(User), User);
        assert.equal(PickOf(User), User);
    });

    it('Omit drops the named props and names the class', () => {
        const O = OmitOf(User, 'name', 'age');
        assert.equal(O.name, 'Omit<User, name|age>');
        assert.deepEqual(Object.keys((O as any)[COERCIBLE_OPTIONS_SYMBOL]), ['id']);
        assert.equal((O as any)[COERCIBLE_OPTIONS_SYMBOL].id.partOf, 'User');
        assert.deepEqual(toZod(O, z).parse({ id: 'x' }), { id: 'x' });
        assert.ok(O.prototype instanceof User);
    });

    it('Pick keeps only the named props and names the class', () => {
        const P = PickOf(User, 'name', 'nope' as any);
        assert.equal(P.name, 'Pick<User, name|nope>');
        assert.deepEqual(Object.keys((P as any)[COERCIBLE_OPTIONS_SYMBOL]), ['name']);
        assert.deepEqual(toZod(P, z).parse({ name: 'n' }), { name: 'n' });
    });

    it('copy additional options without touching the source', () => {
        @Also({ dictOf: String })
        class Bag extends Coercible {
            @Prop()
            a?: string;
        }
        const O = OmitOf(Bag, 'a');
        assert.equal((O as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].dictOf, String);
        assert.notEqual((O as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL], (Bag as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]);
    });

    it('Omit drops the named keys from an attached zod object schema', () => {
        const O = OmitOf(ZUser as any, 'name');
        const zs = (O as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].zod;
        assert.deepEqual(Object.keys(zs.shape), ['id']);
        assert.equal(toZod(O as any, z).safeParse({ id: 'x' }).success, true);
    });

    it('Pick keeps the named keys of an attached zod object schema', () => {
        const P = PickOf(ZUser as any, 'name');
        const zs = (P as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].zod;
        assert.deepEqual(Object.keys(zs.shape), ['name']);
        assert.equal(toZod(P as any, z).safeParse({ id: 'x' }).success, false);
    });

    it('leave the source class zod schema untouched', () => {
        OmitOf(ZUser as any, 'name');
        PickOf(ZUser as any, 'name');
        assert.deepEqual(Object.keys((ZUser as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL].zod.shape), ['id', 'name']);
    });
});
