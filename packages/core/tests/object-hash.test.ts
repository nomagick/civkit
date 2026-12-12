// lib/object-hash.ts has no public export of its own; it is reachable only through
// objHashMd5B64Of in '@civkit/core/hash', so its behaviour is exercised via that entry.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { objHashMd5B64Of } from '@civkit/core/hash';

// 'passthrough' makes object-hash return the raw serialization instead of a digest.
const serialize = (x: any) => objHashMd5B64Of(x, { alg: 'passthrough', enc: 'hex' });
const h = (x: any) => objHashMd5B64Of(x, { enc: 'hex' });

describe('object-hash (via objHashMd5B64Of)', () => {
    it('digest is md5 of the canonical serialization', () => {
        for (const v of [{ a: 1 }, [1, 'x', null], 'str', 42, new Date(0)]) {
            assert.equal(h(v), createHash('md5').update(serialize(v), 'utf8').digest('hex'));
        }
    });

    it('serializes primitives with type tags', () => {
        assert.equal(serialize('ab'), 'string:2:ab');
        assert.equal(serialize(12.5), 'number:12.5');
        assert.equal(serialize(true), 'bool:true');
        assert.equal(serialize(null), 'Null');
        assert.equal(serialize(10n), 'bigint:10');
        assert.equal(serialize(Symbol('s')), 'symbol:Symbol(s)');
        assert.equal(serialize(new Date(0)), 'date:1970-01-01T00:00:00.000Z');
        assert.equal(serialize(/a+/gi), 'regex:/a+/gi');
        assert.equal(serialize(new Error('bad')), 'error:Error: bad');
        assert.equal(serialize(new URL('https://example.com/x')), 'url:https://example.com/x');
    });

    it('distinguishes values of different types that stringify alike', () => {
        assert.notEqual(h(1), h('1'));
        assert.notEqual(h({ a: 1 }), h({ a: '1' }));
        assert.notEqual(h(null), h('Null'));
        assert.notEqual(h([1, 2]), h(new Set([1, 2])));
        assert.notEqual(h(new Uint8Array([1])), h(new Int8Array([1])));
    });

    it('ignores object key order but respects array order', () => {
        assert.equal(h({ a: 1, b: { c: 2, d: 3 } }), h({ b: { d: 3, c: 2 }, a: 1 }));
        assert.notEqual(h([1, 2, 3]), h([3, 2, 1]));
    });

    it('treats Set and Map as unordered collections', () => {
        assert.equal(h(new Set([1, 2, 3])), h(new Set([3, 1, 2])));
        assert.equal(h(new Map([['a', 1], ['b', 2]])), h(new Map([['b', 2], ['a', 1]])));
        assert.notEqual(h(new Map([['a', 1]])), h(new Map([['a', 2]])));
    });

    it('respects types/prototypes: class instances differ from equal plain objects', () => {
        class Foo { x = 1; }
        class Bar { x = 1; }
        assert.notEqual(h(new Foo()), h({ x: 1 }));
        assert.notEqual(h(new Foo()), h(new Bar()));
        assert.equal(h(new Foo()), h(new Foo()));
    });

    it('hashes binary data by content', () => {
        assert.equal(h(Buffer.from('abc')), h(Buffer.from('abc')));
        assert.notEqual(h(Buffer.from('abc')), h(Buffer.from('abd')));
        assert.equal(serialize(new Uint8Array([1, 2])), 'uint8array:array:2:number:1number:2');
        assert.equal(h(new Uint8Array([1, 2]).buffer), h(new Uint8Array([1, 2]).buffer));
        assert.notEqual(h(new Uint8Array([1, 2]).buffer), h(new Uint8Array([2, 1]).buffer));
    });

    it('hashes functions by source and name', () => {
        function f(a: number) { return a + 1; }
        function g(a: number) { return a + 1; }
        assert.notEqual(h(f), h(g));
        assert.equal(h(f), h(f));
        assert.notEqual(h(String), h(Number));
    });

    it('handles circular references without recursing forever', () => {
        const a: any = { name: 'a' };
        a.self = a;
        const b: any = { name: 'a' };
        b.self = b;
        assert.equal(h(a), h(b));
        assert.match(serialize(a), /\[CIRCULAR:0\]/);

        const arr: any[] = [1];
        arr.push(arr);
        assert.doesNotThrow(() => h(arr));
    });

    it('throws for undefined input, unknown algorithms and unsupported object types', () => {
        assert.throws(() => objHashMd5B64Of(undefined), /Object argument required/);
        assert.throws(() => objHashMd5B64Of({}, { alg: 'not-an-alg' }), /not supported/);
        assert.throws(() => h(new WeakMap()), /Unknown object type "weakmap"/);
        assert.throws(() => h(new Blob(['x'])), /Blob objects is currently not supported/);
    });

    it('accepts case-insensitive algorithm names', () => {
        assert.equal(objHashMd5B64Of({ a: 1 }, { alg: 'SHA256', enc: 'hex' }), objHashMd5B64Of({ a: 1 }, { alg: 'sha256', enc: 'hex' }));
    });

    it('handles undefined values nested in objects', () => {
        assert.notEqual(h({ a: undefined }), h({}));
        assert.notEqual(h({ a: undefined }), h({ a: null }));
    });
});
