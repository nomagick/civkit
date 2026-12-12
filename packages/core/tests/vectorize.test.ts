import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    vectorize, vectorize2, specialDeepVectorize, parseJSONText, deepCreate, deepSurface,
    deepClean, deepClone, deepCloneAndExpose,
} from '@civkit/core/vectorize';

class Point {
    x: number;
    y: number;
    constructor(x: number, y: number) {
        this.x = x;
        this.y = y;
    }
}

describe('vectorize', () => {
    it('flattens nested plain objects into dot paths, leaving arrays and class instances intact', () => {
        const date = new Date(0);
        const arr = [1, { a: 1 }];
        const r = vectorize({ a: { b: 1, c: { d: 2 } }, e: arr, f: date, g: null });
        assert.deepEqual(Object.keys(r).sort(), ['a.b', 'a.c.d', 'e', 'f', 'g']);
        assert.equal(r['a.c.d'], 2);
        assert.equal(r.e, arr);
        assert.equal(r.f, date);
        assert.equal(r.g, null);
    });

    it('treats null-prototype objects as plain', () => {
        const inner = Object.create(null);
        inner.z = 1;
        assert.deepEqual(vectorize({ inner }), { 'inner.z': 1 });
        assert.doesNotThrow(() => vectorize2({ inner }));
    });
});

describe('vectorize2', () => {
    it('flattens objects and class instances, keeps arrays and native objects as leaves', () => {
        const date = new Date(0);
        const r = vectorize2({ a: { b: 1, c: { d: 2 } }, p: new Point(1, 2), list: [1, { x: 1 }], date });
        assert.deepEqual(r, {
            'a.b': 1,
            'a.c.d': 2,
            'p.x': 1,
            'p.y': 2,
            list: [1, { x: 1 }],
            date,
        });
    });

    it('returns {} for an empty object and a single pair as an object', () => {
        assert.deepEqual(vectorize2({}), {});
        assert.deepEqual(vectorize2({ a: 1 }), { a: 1 });
    });

    it('falls back to the containing object when keys contain dots or dollar signs', () => {
        assert.deepEqual(vectorize2({ a: { 'x.y': 1, z: 2 } }), { a: { 'x.y': 1, z: 2 } });
        assert.deepEqual(vectorize2({ q: { $gt: 3 } }), { q: { $gt: 3 } });
        // At top level the whole object is returned as-is (surfaced)
        assert.deepEqual(vectorize2({ 'x.y': 1 }), { 'x.y': 1 });
    });

    it('includes inherited enumerable props', () => {
        const o = Object.create({ inherited: { deep: 1 } });
        o.own = 2;
        assert.deepEqual(vectorize2(o), { own: 2, 'inherited.deep': 1 });
    });

    it('honours additional primitive prototype sets at the top level', () => {
        const p = new Point(1, 2);
        const r = vectorize2({ p }, new Set([Point.prototype]));
        assert.equal(r.p, p);
    });

    it('honours additional primitive prototype sets in nested own objects', () => {
        const p = new Point(1, 2);
        const r = vectorize2({ a: { p } }, new Set([Point.prototype]));
        assert.equal(r['a.p'], p);
    });
});

describe('specialDeepVectorize', () => {
    it('emits leaves for primitives and both node + leaves for non-plain objects', () => {
        const date = new Date(0);
        const r = specialDeepVectorize({ a: { b: 1 }, list: [1, 2], date });
        const m = new Map(r);
        assert.equal(m.get('a.b'), 1);
        assert.equal(m.has('a'), false);
        assert.equal(m.get('list.0'), 1);
        assert.equal(m.get('list.1'), 2);
        assert.equal(m.get('date'), date);
    });

    it('returns [] for things without hasOwnProperty', () => {
        assert.deepEqual(specialDeepVectorize(Object.create(null)), []);
        assert.deepEqual(specialDeepVectorize(null as any), []);
    });

    it('survives circular references and throwing getters', () => {
        const o: any = { a: 1 };
        o.self = o;
        Object.defineProperty(o, 'bad', {
            enumerable: true,
            get() {
                throw new Error('nope');
            },
        });
        const m = new Map(specialDeepVectorize(o));
        assert.equal(m.get('a'), 1);
        assert.equal(m.get('bad'), null);
        assert.equal(m.get('self.self'), o);
    });

    it('exposes error name and message without corrupting the error', () => {
        const err = new TypeError('bad');
        const m = new Map(specialDeepVectorize({ err }));
        assert.equal(m.get('err.message'), 'bad');
        assert.equal(m.get('err.name'), 'TypeError');
        assert.equal(err.name, 'TypeError');
    });
});

describe('parseJSONText', () => {
    it('parses JSON, returns raw text on failure, passes falsy through', () => {
        assert.deepEqual(parseJSONText('{"a":1}'), { a: 1 });
        assert.equal(parseJSONText('not json'), 'not json');
        assert.equal(parseJSONText(''), '');
        assert.equal(parseJSONText(undefined), undefined);
    });
});

describe('deepCreate', () => {
    it('creates prototype-chained copies so reads fall through and writes do not leak', () => {
        const src = { a: { b: 1 }, c: 2, d: new Date(0) };
        const created = deepCreate(src);
        assert.deepEqual(Object.keys(created), []);
        assert.equal(created.a.b, 1);
        assert.equal(created.c, 2);
        assert.equal(created.d, src.d);
        created.a.b = 99;
        created.c = 3;
        assert.equal(src.a.b, 1);
        assert.equal(src.c, 2);
    });
});

describe('deepSurface', () => {
    it('returns primitives and native objects as-is', () => {
        const d = new Date(0);
        assert.equal(deepSurface(1), 1);
        assert.equal(deepSurface(null), null);
        assert.equal(deepSurface(d), d);
    });

    it('surfaces inherited enumerable props into own props, recursively', () => {
        const o = Object.create({ a: 1, nested: Object.create({ b: 2 }) });
        const r = deepSurface(o);
        assert.deepEqual(r, { a: 1, nested: { b: 2 } });
        assert.equal(Object.getPrototypeOf(r), Object.prototype);
    });

    it('converts class instances to plain objects, maps arrays', () => {
        const r = deepSurface({ p: new Point(1, 2), arr: [new Point(3, 4), { x: 5 }] });
        assert.deepEqual(r, { p: { x: 1, y: 2 }, arr: [{ x: 3, y: 4 }, { x: 5 }] });
        assert.equal(Object.getPrototypeOf(r.p), Object.prototype);
    });

    it('respects additional primitive prototype sets', () => {
        const p = new Point(1, 2);
        assert.equal(deepSurface(p, new Set([Point.prototype])), p);
    });
});

describe('deepClean', () => {
    it('removes null/undefined recursively in plain objects and arrays, in place', () => {
        const input: any = { a: null, b: undefined, c: 0, d: { e: null, f: 'x' }, g: [{ h: null, i: 1 }, null] };
        const out = deepClean(input);
        assert.equal(out, input);
        assert.deepEqual(input, { c: 0, d: { f: 'x' }, g: [{ i: 1 }, null] });
    });
});

describe('deepClone', () => {
    it('clones nested objects, arrays, Maps, Sets, Buffers and keeps prototypes', () => {
        const buf = Buffer.from('abc');
        const p = new Point(1, 2);
        const src = { p, arr: [1, { x: 1 }], map: new Map([[{ k: 1 }, { v: 1 }]]), set: new Set([{ s: 1 }]), buf };
        const c = deepClone(src);
        assert.deepEqual(c, src);
        assert.notEqual(c.p, p);
        assert.ok(c.p instanceof Point);
        assert.notEqual(c.arr, src.arr);
        assert.notEqual(c.arr[1], src.arr[1]);
        assert.notEqual(c.buf, buf);
        assert.ok(c.buf.equals(buf));
        const [[mk, mv]] = [...c.map.entries()];
        assert.deepEqual(mk, { k: 1 });
        assert.notEqual(mv, [...src.map.values()][0]);
        assert.notEqual([...c.set][0], [...src.set][0]);
    });

    it('preserves descriptors and object circular references', () => {
        const o: any = {};
        Object.defineProperty(o, 'hidden', { value: { deep: 1 }, enumerable: false, writable: false });
        o.self = o;
        const c = deepClone(o);
        assert.equal(c.self, c);
        assert.deepEqual(c.hidden, { deep: 1 });
        assert.notEqual(c.hidden, o.hidden);
        assert.equal(Object.getOwnPropertyDescriptor(c, 'hidden')!.enumerable, false);
    });

    it('uses the customizer when it returns a value', () => {
        const d = new Date(0);
        const c = deepClone({ d, n: { x: 1 } }, (v) => (v instanceof Date ? 'DATE' : undefined));
        assert.equal(c.d, 'DATE');
        assert.deepEqual(c.n, { x: 1 });
    });

    it('handles circular arrays', () => {
        const a: any[] = [];
        a.push(a);
        const c = deepClone(a);
        assert.equal(c[0], c);
    });

    it('deepCloneAndExpose handles self-referencing arrays too', () => {
        const a: any[] = [];
        a.push(a);
        const c = deepCloneAndExpose(a);
        assert.equal(c[0], c);
        assert.notEqual(c, a);
    });
});

describe('deepCloneAndExpose', () => {
    it('makes every cloned property enumerable, writable and configurable', () => {
        const o: any = {};
        Object.defineProperty(o, 'hidden', { value: { deep: 1 }, enumerable: false, writable: false, configurable: false });
        const c = deepCloneAndExpose(o);
        const desc = Object.getOwnPropertyDescriptor(c, 'hidden')!;
        assert.equal(desc.enumerable, true);
        assert.equal(desc.writable, true);
        assert.equal(desc.configurable, true);
        assert.deepEqual(c.hidden, { deep: 1 });
        assert.notEqual(c.hidden, o.hidden);
        // source untouched
        assert.equal(Object.getOwnPropertyDescriptor(o, 'hidden')!.enumerable, false);
    });
});
