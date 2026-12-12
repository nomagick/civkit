import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    Coercible, Prop, Also, CoercionError,
    COERCIBLE_OPTIONS_SYMBOL, COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL,
    Combine, CombineEnum,
    Partial as PartialOf, Required as RequiredOf, Omit as OmitOf, Pick as PickOf,
    Literal, ArrayOf, DictOf, AnyOf, OneOf, JSONPrimitive, describeType,
} from '@civkit/core/coercible';

class User extends Coercible {
    @Prop({ required: true })
    id!: string;

    @Prop()
    name?: string;

    @Prop({ type: Number })
    age?: number;
}

class Stamp extends Coercible {
    @Prop({ required: true })
    at!: Date;

    stampMethod() {
        return 'stamped';
    }

    static stampStatic() {
        return 'static';
    }
}

describe('Combine', () => {
    it('requires at least one class and returns a single one unchanged', () => {
        assert.throws(() => (Combine as any)(), /At least one argument/);
        assert.equal(Combine(User), User);
    });

    it('merges props, prototype methods and statics of all classes', () => {
        const UserStamp = Combine(User, Stamp);
        assert.equal(UserStamp.name, 'User&Stamp');

        const r: any = (UserStamp as any).from({ id: 1, at: 0, age: '3' });
        assert.equal(r.id, '1');
        assert.equal(r.age, 3);
        assert.ok(r.at instanceof Date);
        assert.equal(r.stampMethod(), 'stamped');
        assert.equal((UserStamp as any).stampStatic(), 'static');

        const opts = (UserStamp as any)[COERCIBLE_OPTIONS_SYMBOL];
        assert.equal(opts.id.partOf, 'User');
        assert.equal(opts.at.partOf, 'Stamp');

        assert.throws(() => (UserStamp as any).from({ id: 1 }), (err: any) => err instanceof CoercionError && err.path === 'at');
        assert.throws(() => (UserStamp as any).from({ at: 0 }), (err: any) => err instanceof CoercionError && err.path === 'id');
    });

    it('earlier classes take precedence for same-named props', () => {
        class A extends Coercible {
            @Prop({ type: String })
            v?: any;
        }
        class B extends Coercible {
            @Prop({ type: Number })
            v?: any;
        }
        assert.equal((Combine(A, B) as any).from({ v: 1 }).v, '1');
        assert.equal((Combine(B, A) as any).from({ v: '1' }).v, 1);
    });

    it('merges class-level options: desc concatenated, dictOf unioned', () => {
        @Also({ desc: 'first', dictOf: Number })
        class A extends Coercible {
            @Prop()
            a?: string;
        }
        @Also({ desc: 'second', dictOf: Boolean })
        class B extends Coercible {
            @Prop()
            b?: string;
        }
        const AB = Combine(A, B) as any;
        const ext = AB[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL];
        // Classes are folded in reverse order, so descs come out last-first.
        assert.equal(ext.desc, 'second\n\nfirst');
        assert.equal(ext.dictOf.length, 2);
        assert.ok(ext.dictOf.includes(Number));
        assert.ok(ext.dictOf.includes(Boolean));

        const r = AB.from({ a: 1, b: 2, extra: 'true' });
        assert.equal(r.a, '1');
        assert.equal(r.b, '2');
        assert.equal(r.extra, true);

        // Source classes untouched
        assert.equal(A[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]?.desc, 'first');
        assert.equal(A[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL]?.dictOf, Number);
    });
});

describe('CombineEnum', () => {
    it('merges enum objects, later winning on key conflicts', () => {
        enum A { X = 'x', Y = 'y' }
        enum B { Y = 'yy', Z = 'z' }
        assert.deepEqual(CombineEnum(A, B), { X: 'x', Y: 'yy', Z: 'z' });
    });
});

describe('Partial / Required / Omit / Pick', () => {
    it('Partial drops required-ness and is cached', () => {
        const P = PartialOf(User);
        assert.equal(P.name, 'Partial<User>');
        assert.equal(PartialOf(User), P);
        const r = P.from({ name: 'n' });
        assert.ok(r instanceof User);
        assert.equal(r.name, 'n');
        assert.equal(r.id, undefined);
        assert.equal((P as any)[COERCIBLE_OPTIONS_SYMBOL].id.partOf, 'User');
        // source untouched
        assert.throws(() => User.from({}), CoercionError);
    });

    it('Required makes everything required and is cached', () => {
        const R = RequiredOf(User);
        assert.equal(R.name, 'Required<User>');
        assert.equal(RequiredOf(User), R);
        assert.throws(() => R.from({ id: 'a', name: 'b' }), (err: any) => err instanceof CoercionError && err.path === 'age');
        assert.equal(R.from({ id: 'a', name: 'b', age: 1 }).age, 1);
    });

    it('Omit removes props; no props returns the class itself', () => {
        assert.equal(OmitOf(User), User);
        const O = OmitOf(User, 'id');
        assert.equal(O.name, 'Omit<User, id>');
        const r: any = O.from({ id: 'x', name: 'n' });
        assert.equal(r.id, undefined);
        assert.equal(r.name, 'n');
    });

    it('Pick keeps only listed props; unknown names are ignored', () => {
        assert.equal(PickOf(User), User);
        const P = PickOf(User, 'age', 'nope' as any);
        assert.equal(P.name, 'Pick<User, age|nope>');
        const r: any = P.from({ id: 'x', name: 'n', age: '4' });
        assert.deepEqual({ ...r }, { age: 4 });
    });

    it('carry class-level options through', () => {
        @Also({ validate: (x: any) => x.v !== 'bad' })
        class V extends Coercible {
            @Prop({ required: true })
            v!: string;

            @Prop()
            w?: string;
        }
        assert.throws(() => PartialOf(V).from({ v: 'bad' }), CoercionError);
        assert.throws(() => OmitOf(V, 'w').from({ v: 'bad' }), CoercionError);
        assert.equal(PartialOf(V).from({}).v, undefined);
    });
});

describe('Literal', () => {
    it('builds an anonymous Coercible from a shape', () => {
        const Q = Literal({ q: String, n: Number });
        assert.ok(Q.prototype instanceof Coercible);
        assert.match(Q.name, /^AnonCls@0x[0-9a-f]+$/);
        const r = Q.from({ q: 1, n: '2', other: 3 });
        assert.deepEqual({ ...r }, { q: '1', n: 2 });
    });

    it('applies additional options', () => {
        const Q = Literal({ a: Number }, { validate: (x: any) => x.a > 0 });
        assert.equal(Q.from({ a: 1 }).a, 1);
        assert.throws(() => Q.from({ a: 0 }), CoercionError);
    });
});

describe('ArrayOf', () => {
    it('requires at least one type', () => {
        assert.throws(() => ArrayOf(), /At least one argument/);
    });

    it('casts iterables and wraps scalars / strings', () => {
        const Nums = ArrayOf(Number);
        assert.equal(Nums.name, 'Array<number>');
        assert.deepEqual(Nums.from(['1', 2]), [1, 2]);
        assert.deepEqual(Nums.from(new Set(['3'])), [3]);
        assert.deepEqual(Nums.from('4'), [4]);
        assert.deepEqual(Nums.from(5), [5]);
        assert.deepEqual(ArrayOf(String).from('abc'), ['abc']);
    });

    it('supports enums and nested Coercibles', () => {
        enum E { A = 'a' }
        const Arr = ArrayOf(E, User);
        assert.deepEqual(Arr.from(['a']), ['a']);
        const [u] = Arr.from([{ id: 1 }]);
        assert.ok(u instanceof User);
    });

    it('works as a @Prop type', () => {
        class Dto extends Coercible {
            @Prop({ type: ArrayOf(Number) })
            list?: number[];
        }
        assert.deepEqual(Dto.from({ list: ['1', '2'] }).list, [1, 2]);
    });

    it('rejects members that cannot be cast, naming the index', () => {
        assert.throws(() => ArrayOf(Boolean).from([true, 'nah']), (err: any) => {
            assert.ok(err instanceof CoercionError);
            assert.equal(err.path, '[1]');
            assert.equal(err.value, 'nah');
            assert.equal(err.message, 'At #input([1]): Type coercion failed [Boolean].');

            return true;
        });
    });
});

describe('DictOf', () => {
    it('requires at least one type', () => {
        assert.throws(() => DictOf(), /At least one argument/);
    });

    it('casts every value', () => {
        const D = DictOf(Number);
        assert.equal(D.name, 'Record<string|symbol, number>');
        const r = D.from({ a: '1', b: 2 });
        assert.ok(r instanceof D);
        assert.deepEqual({ ...r }, { a: 1, b: 2 });
        assert.throws(() => DictOf(Boolean).from({ a: 'nah' }), (err: any) => err instanceof CoercionError && err.path === 'a');
    });

    it('works as a @Prop type with nested Coercibles', () => {
        class Dto extends Coercible {
            @Prop({ type: DictOf(User) })
            users?: Record<string, User>;
        }
        const r = Dto.from({ users: { x: { id: 1 } } });
        assert.ok(r.users!.x instanceof User);
        assert.equal(r.users!.x.id, '1');
    });
});

describe('AnyOf / OneOf', () => {
    it('requires at least one type; single returns it', () => {
        assert.throws(() => AnyOf(), /At least one argument/);
        assert.equal(AnyOf(User), User);
        assert.equal(OneOf, AnyOf);
    });

    it('casts to the first matching type', () => {
        const NB = AnyOf(Boolean, Number);
        assert.equal(NB.name, 'boolean|number');
        assert.equal(NB.from('true'), true);
        assert.equal(NB.from('7'), 7);
    });

    it('from() throws a CoercionError when no type matches', () => {
        assert.throws(() => AnyOf(Boolean, Date).from('nah'), (err: any) => {
            assert.ok(err instanceof CoercionError);
            assert.equal(err.message, 'At #input: Type coercion failed [Boolean|Date].');

            return true;
        });
    });

    it('as a @Prop type, unresolved input becomes a CoercionError', () => {
        class Dto extends Coercible {
            @Prop({ type: AnyOf(Boolean, Date) })
            v?: any;
        }
        assert.equal(Dto.from({ v: '1' }).v, true);
        assert.ok(Dto.from({ v: '2020-01-01' }).v instanceof Date);
        assert.throws(() => Dto.from({ v: 'nah' }), CoercionError);
    });
});

describe('JSONPrimitive', () => {
    it('passes primitives and null through, stringifies objects', () => {
        const J = JSONPrimitive as any;
        assert.equal(J.name, 'JSONPrimitive');
        assert.equal(J.from(1), 1);
        assert.equal(J.from('s'), 's');
        assert.equal(J.from(false), false);
        assert.equal(J.from(null), null);
        assert.equal(J.from({}), '[object Object]');
        assert.equal(J.from([1, 2]), '1,2');
    });

    it('works as a @Prop type', () => {
        class Dto extends Coercible {
            @Prop({ type: JSONPrimitive, nullable: true })
            v?: any;
        }
        assert.equal(Dto.from({ v: 3 }).v, 3);
        assert.equal(Dto.from({ v: null }).v, null);
        assert.equal(Dto.from({ v: { a: 1 } }).v, '[object Object]');
    });
});

describe('describeType', () => {
    it('names primitives in lowercase', () => {
        assert.equal(describeType(String), 'string');
        assert.equal(describeType(Number), 'number');
        assert.equal(describeType(Object), 'object');
    });

    it('names falsy values literally', () => {
        assert.equal(describeType(null), 'null');
        assert.equal(describeType(undefined), 'undefined');
    });

    it('gives classes and enums unique, stable tracked names', () => {
        class Foo { }
        class Foo2 { }
        Object.defineProperty(Foo2, 'name', { value: 'Foo' });
        const n1 = describeType(Foo);
        const n2 = describeType(Foo2);
        assert.match(n1, /^Foo@0x[0-9a-f]+$/);
        assert.match(n2, /^Foo@0x[0-9a-f]+$/);
        assert.notEqual(n1, n2);
        assert.equal(describeType(Foo), n1);

        const s = new Set([1]);
        assert.match(describeType(s), /^enum@0x[0-9a-f]+$/);
        assert.equal(describeType(s), describeType(s));
    });
});
