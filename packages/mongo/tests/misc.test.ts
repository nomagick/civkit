import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BSON, ObjectId, Decimal128, Long, Binary, Timestamp, UUID } from 'mongodb';
import { BSON_PROTOTYPES, vectorize2, deepCreate, deepSurface } from '@civkit/mongo';

describe('BSON_PROTOTYPES', () => {
    it('contains the prototypes of the BSON value classes', () => {
        for (const cls of [ObjectId, Decimal128, Long, Binary, Timestamp, UUID, BSON.Int32, BSON.Double, BSON.MinKey, BSON.MaxKey, BSON.BSONRegExp, BSON.Code]) {
            assert.ok(BSON_PROTOTYPES.has(cls.prototype), `${cls.name} should be registered`);
        }
    });

    it('only contains BSONValue subclasses (not plain/native prototypes)', () => {
        assert.ok(!BSON_PROTOTYPES.has(Object.prototype));
        assert.ok(!BSON_PROTOTYPES.has(Date.prototype));
        for (const proto of BSON_PROTOTYPES) {
            assert.ok(proto instanceof BSON.BSONValue);
        }
    });
});

describe('vectorize2 (mongo flavour)', () => {
    it('flattens nested plain objects into dotted paths', () => {
        assert.deepEqual(vectorize2({ a: 1, b: { c: 2, d: { e: 'x' } } }), { a: 1, 'b.c': 2, 'b.d.e': 'x' });
    });

    it('keeps top level BSON values intact', () => {
        const id = new ObjectId();
        const r = vectorize2({ id, n: 1 });
        assert.equal(r.id, id);
        assert.ok(r.id instanceof ObjectId);
    });

    it('keeps BSON values nested two or more levels deep intact', () => {
        const id = new ObjectId();
        const dec = Decimal128.fromString('1.5');
        const long = Long.fromNumber(42);
        const r = vectorize2({ a: { b: { id } }, x: { y: { z: { dec, long } } } });

        assert.deepEqual(Object.keys(r).sort(), ['a.b.id', 'x.y.z.dec', 'x.y.z.long']);
        assert.equal(r['a.b.id'], id);
        assert.equal(r['x.y.z.dec'], dec);
        assert.equal(r['x.y.z.long'], long);
    });

    it('keeps native values (Date, Buffer) as leaves', () => {
        const d = new Date(0);
        const buf = Buffer.from('abc');
        const r = vectorize2({ meta: { at: d, raw: buf } });
        assert.equal(r['meta.at'], d);
        assert.equal(r['meta.raw'], buf);
    });

    it('stores arrays as whole values', () => {
        const r = vectorize2({ a: { list: [1, 2, { x: 3 }] } });
        assert.deepEqual(r, { 'a.list': [1, 2, { x: 3 }] });
    });

    it('falls back to the whole sub-object when a key contains "." or "$"', () => {
        assert.deepEqual(vectorize2({ x: { 'a.b': 1, y: 2 }, z: 3 }), { x: { 'a.b': 1, y: 2 }, z: 3 });
        assert.deepEqual(vectorize2({ x: { $inc: 1 } }), { x: { $inc: 1 } });
    });

    it('returns {} for an empty object and a single pair for a single leaf', () => {
        assert.deepEqual(vectorize2({}), {});
        assert.deepEqual(vectorize2({ a: { b: 1 } }), { 'a.b': 1 });
    });

    it('on a deepCreate() copy, emits modified fields and inherited objects but not untouched inherited primitives', () => {
        const id = new ObjectId();
        const derived = deepCreate({ top: 0, a: { b: 1, id } });
        derived.a.c = 2;
        const r = vectorize2(derived);
        assert.deepEqual(Object.keys(r).sort(), ['a.c', 'a.id']);
        assert.equal(r['a.c'], 2);
        assert.equal(r['a.id'], id);
    });

    it('keeps BSON values inside arrays intact', () => {
            const id = new ObjectId();
            const r = vectorize2({ tags: [id] });
            assert.ok(r.tags[0] instanceof ObjectId);
        });

    it('keeps BSON values intact in the "."/"$" key fallback', () => {
            const id = new ObjectId();
            const r = vectorize2({ x: { 'a.b': id } });
            assert.ok(r.x['a.b'] instanceof ObjectId);
        });
});

describe('deepCreate (mongo flavour)', () => {
    it('creates a prototype-chained copy that reads through to the source', () => {
        const src = { a: 1, nested: { b: 2 } };
        const r = deepCreate(src);
        assert.equal(r.a, 1);
        assert.equal(r.nested.b, 2);
        assert.deepEqual(Object.keys(r), [], 'values live on the prototype');
    });

    it('writes on the copy do not touch the source', () => {
        const src = { a: 1, nested: { b: 2 } };
        const r = deepCreate(src);
        r.a = 10;
        r.nested.b = 20;
        assert.equal(src.a, 1);
        assert.equal(src.nested.b, 2);
        assert.deepEqual(Object.keys(r), ['a']);
        assert.deepEqual(Object.keys(r.nested), ['b']);
    });

    it('keeps BSON values as-is (same instances), also inside arrays and deep objects', () => {
        const id = new ObjectId();
        const dec = Decimal128.fromString('3.14');
        const r = deepCreate({ id, deep: { deeper: { dec } }, arr: [id] });
        assert.equal(r.id, id);
        assert.equal(r.deep.deeper.dec, dec);
        assert.equal(r.arr[0], id);
    });

    it('turns arrays into array-backed objects that preserve elements', () => {
        const r = deepCreate({ list: [1, { x: 2 }] });
        assert.equal(r.list[0], 1);
        assert.equal(r.list[1].x, 2);
        assert.ok(Array.isArray(Object.getPrototypeOf(r.list)));
    });
});

describe('deepSurface (mongo flavour)', () => {
    it('surfaces inherited properties into own properties', () => {
        const proto = { a: 1, n: { b: 2 } };
        const obj = Object.create(proto);
        obj.c = 3;
        const r = deepSurface(obj);
        assert.deepEqual(r, { c: 3, a: 1, n: { b: 2 } });
        assert.equal(Object.getPrototypeOf(r), Object.prototype);
    });

    it('round-trips a modified deepCreate copy', () => {
        const id = new ObjectId();
        const copy = deepCreate({ a: 1, nested: { id, x: 'y' } });
        copy.nested.x = 'z';
        const r = deepSurface(copy);
        assert.deepEqual(Object.keys(r).sort(), ['a', 'nested']);
        assert.equal(r.nested.x, 'z');
        assert.equal(r.nested.id, id);
        assert.ok(r.nested.id instanceof ObjectId);
    });

    it('returns primitives and BSON values unchanged', () => {
        const id = new ObjectId();
        assert.equal(deepSurface(id as any), id);
        assert.equal(deepSurface(5 as any), 5);
        assert.equal(deepSurface(null as any), null);
    });

    it('keeps BSON values inside arrays intact', () => {
            const id = new ObjectId();
            const r = deepSurface({ ids: [id] });
            assert.ok(r.ids[0] instanceof ObjectId);
        });
});
