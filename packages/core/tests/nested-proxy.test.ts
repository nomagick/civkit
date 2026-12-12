import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { nestedProxy } from '@civkit/core/nested-proxy';

describe('nestedProxy', () => {
    it('reads through to the target and wraps nested objects lazily and stably', () => {
        const target = { a: { b: { c: 1 } }, list: [{ x: 1 }], n: 5, s: 'str' };
        const { proxy, proxyMap } = nestedProxy(target, {});
        assert.equal(proxy.n, 5);
        assert.equal(proxy.s, 'str');
        assert.equal(proxy.a.b.c, 1);
        assert.equal(proxy.a, proxy.a);
        assert.notEqual(proxy.a, target.a);
        assert.equal(proxyMap.get(target.a), proxy.a);
        assert.equal(proxy.list[0].x, 1);
        assert.ok(Array.isArray(proxy.list));
        assert.deepEqual(proxy, target);
    });

    it('does not wrap primitive-like natives, functions or symbol-keyed values', () => {
        const sym = Symbol('k');
        const fn = () => 1;
        const date = new Date(0);
        const inner = { v: 1 };
        const target: any = { date, fn, [sym]: inner, re: /x/ };
        const { proxy } = nestedProxy(target, {});
        assert.equal(proxy.date, date);
        assert.equal(proxy.fn, fn);
        assert.equal(proxy.re, target.re);
        assert.equal(proxy[sym], inner);
    });

    it('deproxy symbol yields the bare object at any depth', () => {
        const sym = Symbol('deproxy');
        const target = { a: { b: {} } };
        const { proxy } = nestedProxy(target, {}, sym);
        assert.equal((proxy as any)[sym], target);
        assert.equal((proxy.a.b as any)[sym], target.a.b);
    });

    it('re-wrapping a proxy with the same deproxy symbol targets the bare object', () => {
        const sym = Symbol('deproxy');
        const target = { a: { v: 1 } };
        const first = nestedProxy(target, {}, sym);
        const second = nestedProxy(first.proxy, {}, sym);
        assert.equal((second.proxy as any)[sym], target);
        assert.equal((second.proxy.a as any)[sym], target.a);
    });

    it('custom get handler receives the bare target and may override results', () => {
        const seen: Array<[object, PropertyKey]> = [];
        const target = { a: { b: 1 }, c: 2 };
        const { proxy } = nestedProxy<any>(target, {
            get(tgt, key) {
                seen.push([tgt, key]);
                if (key === 'virtual') {
                    return 'v';
                }

                return undefined;
            },
        });
        assert.equal(proxy.virtual, 'v');
        assert.equal(proxy.c, 2);
        assert.equal(proxy.a.b, 1);
        assert.ok(seen.some(([t, k]) => t === target.a && k === 'b'));
        assert.ok(seen.every(([t]) => t === target || t === target.a));
    });

    it('writes through to the bare target by default, also at nested levels', () => {
        const target: any = { a: { b: 1 } };
        const { proxy } = nestedProxy(target, {});
        proxy.a.b = 2;
        proxy.z = { y: 1 };
        assert.equal(target.a.b, 2);
        assert.deepEqual(target.z, { y: 1 });
        assert.equal(proxy.z.y, 1);
    });

    it('set handler: undefined => default write, true => handled, false => rejected', () => {
        const target: any = { a: 1, b: 1, c: 1 };
        const seenVals: any[] = [];
        const { proxy } = nestedProxy(target, {
            set(tgt: any, key, val) {
                seenVals.push(val);
                if (key === 'b') {
                    tgt.b = val * 100;

                    return true;
                }
                if (key === 'c') {
                    return false;
                }

                return undefined;
            },
        });
        proxy.a = 2;
        proxy.b = 3;
        assert.throws(() => { proxy.c = 4; }, TypeError);
        assert.deepEqual(target, { a: 2, b: 300, c: 1 });

        // The handler sees the de-proxied value when a proxy (sharing the deproxy symbol) is assigned.
        const otherTarget = { q: { r: 1 } };
        const sym = Symbol('shared');
        const seen2: any[] = [];
        const host = nestedProxy<any>({ slot: null }, { set(_t, _k, v) { seen2.push(v); } }, sym);
        const other = nestedProxy(otherTarget, {}, sym);
        host.proxy.slot = other.proxy.q;
        assert.equal(seen2[0], otherTarget.q);
        assert.deepEqual(seenVals, [2, 3, 4]);
    });

    it('forwards other trap handlers untouched', () => {
        const target: any = { a: { b: 1 }, hidden: 1 };
        const { proxy } = nestedProxy(target, {
            has: (_tgt, key) => key !== 'hidden',
            ownKeys: (tgt: any) => Reflect.ownKeys(tgt).filter((k) => k !== 'hidden'),
            deleteProperty: (tgt: any, key) => {
                if (key === 'hidden') {
                    return false;
                }

                return Reflect.deleteProperty(tgt, key);
            },
        });
        assert.equal('hidden' in proxy, false);
        assert.equal('a' in proxy, true);
        assert.deepEqual(Object.keys(proxy), ['a']);
        assert.throws(() => { delete proxy.hidden; }, TypeError);
        delete proxy.a;
        assert.equal('a' in target, false);
    });

    it('revoke() disables every proxy handed out', () => {
        const target = { a: { b: 1 } };
        const { proxy, revoke } = nestedProxy(target, {});
        const nested = proxy.a;
        revoke();
        assert.throws(() => proxy.a, TypeError);
        assert.throws(() => nested.b, TypeError);
        assert.deepEqual(target, { a: { b: 1 } });
    });
});
