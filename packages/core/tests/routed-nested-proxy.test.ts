import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isPositiveInt, routeJoin, routedNestedProxy } from '@civkit/core/routed-nested-proxy';

const tick = () => new Promise<void>((resolve) => process.nextTick(resolve));

function collect(emitter: any) {
    const events: Array<{ name: string; [k: string]: any; }> = [];
    for (const name of ['update', 'drop', 'attached', 'detached']) {
        emitter.on(name, (e: any) => events.push({ name, ...e }));
    }

    return events;
}

describe('routeJoin / isPositiveInt', () => {
    it('uses bracket notation for array indices and dot notation otherwise', () => {
        assert.equal(routeJoin([], 'list', '0'), 'list[0]');
        assert.equal(routeJoin({}, 'obj', '0'), 'obj.0');
        assert.equal(routeJoin({}, '', 'k'), 'k');
        assert.equal(routeJoin([], 'list', 'length'), 'list.length');
    });

    it('isPositiveInt accepts canonical non-negative integer strings only', () => {
        assert.equal(isPositiveInt('3'), true);
        assert.equal(isPositiveInt(0), true);
        assert.equal(isPositiveInt('3a'), false);
        assert.equal(isPositiveInt('-1'), false);
        assert.equal(isPositiveInt('01'), false);
    });
});

describe('routedNestedProxy', () => {
    it('rejects non-object roots', () => {
        assert.throws(() => routedNestedProxy(1 as any, {}), /Only object could be proxied/);
    });

    it('tracks routes of nested plain objects and arrays', () => {
        const target = { a: { b: { c: 1 } }, arr: [{ x: 1 }, { x: 2 }] };
        const { proxy, getRoutes, deproxy } = routedNestedProxy(target, {});
        assert.deepEqual(getRoutes(proxy), ['']);
        assert.deepEqual(getRoutes(proxy.a.b), ['a.b']);
        assert.deepEqual(getRoutes(proxy.arr), ['arr']);
        assert.deepEqual(getRoutes(proxy.arr[1]), ['arr[1]']);
        assert.equal(proxy.a.b.c, 1);
        assert.equal(proxy.a, proxy.a);
        assert.equal(deproxy(proxy.a.b), target.a.b);
        assert.equal(deproxy(5), 5);
    });

    it('does not wrap non-plain objects', () => {
        const date = new Date(0);
        class Box { v = 1; }
        const box = new Box();
        const { proxy } = routedNestedProxy({ date, box }, {});
        assert.equal(proxy.date, date);
        assert.equal(proxy.box, box);
    });

    it('getRoutes throws for objects it never tracked', () => {
        const { getRoutes } = routedNestedProxy({ a: {} }, {});
        assert.throws(() => getRoutes({}), TypeError);
    });

    it('records every route of an object shared at multiple paths', () => {
        const shared = { v: 1 };
        const { proxy, getRoutes } = routedNestedProxy({ x: shared, y: { z: shared } }, {});
        assert.deepEqual(getRoutes(proxy.x).sort(), ['x', 'y.z']);
        assert.equal(proxy.x, proxy.y.z);
    });

    it('passes routes to the get handler; non-null results override', () => {
        const calls: Array<[string, string[]]> = [];
        const { proxy } = routedNestedProxy<any>({ a: { b: 1 } }, {
            get(_tgt, key, _recv, routes) {
                if (typeof key === 'string') {
                    calls.push([key, routes]);
                }

                return key === 'magic' ? 42 : undefined;
            },
        });
        assert.equal(proxy.a.b, 1);
        assert.equal(proxy.a.magic, 42);
        assert.deepEqual(calls, [['a', ['']], ['b', ['a']], ['a', ['']], ['magic', ['a']]]);
    });

    it('emits update events with routes, key, new and old values', () => {
        const target: any = { a: { b: { c: 1 } } };
        const { proxy, emitter, getRoutes } = routedNestedProxy(target, {});
        const events = collect(emitter);

        proxy.a.b.c = 2;
        proxy.a.e = { f: 1 };

        assert.equal(target.a.b.c, 2);
        assert.deepEqual(events.map(({ name, routes, key, newVal, oldVal }) => ({ name, routes, key, newVal, oldVal })), [
            { name: 'update', routes: ['a.b'], key: 'c', newVal: 2, oldVal: 1 },
            { name: 'update', routes: ['a'], key: 'e', newVal: { f: 1 }, oldVal: undefined },
        ]);
        assert.equal(events[1].target, target.a);
        assert.deepEqual(getRoutes(proxy.a.e), ['a.e']);
    });

    it('array mutation via the proxy emits per-index and length updates', () => {
        const target: any = { list: [] };
        const { proxy, emitter, getRoutes } = routedNestedProxy(target, {});
        const events = collect(emitter);
        proxy.list.push({ n: 1 });
        assert.equal(target.list.length, 1);
        assert.deepEqual(events.map((e) => [e.name, e.routes, e.key]), [
            ['update', ['list'], '0'],
            ['update', ['list'], 'length'],
        ]);
        assert.deepEqual(getRoutes(proxy.list[0]), ['list[0]']);
    });

    it('assigning a bare already-tracked object adds a route', () => {
        const target: any = { a: { e: { f: 1 } } };
        const { proxy, getRoutes } = routedNestedProxy(target, {});
        void proxy.a.e;
        proxy.y = target.a.e;
        assert.deepEqual(getRoutes(proxy.y).sort(), ['a.e', 'y']);
    });

    it('assigning a proxied object keeps both routes', () => {
        const target: any = { a: { b: { c: 1 } } };
        const { proxy, getRoutes } = routedNestedProxy(target, {});
        proxy.x = proxy.a.b;
        assert.equal(target.x, target.a.b);
        assert.deepEqual(getRoutes(proxy.x).sort(), ['a.b', 'x']);
    });

    it('delete emits drop, clears routes and fires detached on the next tick', async () => {
        const target: any = { a: { b: { c: 1 } } };
        const { proxy, emitter, getRoutes } = routedNestedProxy(target, {});
        const events = collect(emitter);
        const bareB = target.a.b;
        const b = proxy.a.b;
        delete proxy.a.b;
        delete proxy.a.notThere;
        assert.equal('b' in target.a, false);
        assert.deepEqual(events.map((e) => [e.name, e.routes, e.key]), [['drop', ['a'], 'b']]);
        assert.deepEqual(events[0].oldVal, { c: 1 });
        assert.deepEqual(getRoutes(b), []);

        await tick();
        const detached = events.filter((e) => e.name === 'detached');
        assert.equal(detached.length, 1);
        assert.equal(detached[0].target, bareB);
        assert.equal(detached[0].targetProxy, b);
    });

    it('re-attaching a detached object fires attached with its new route', async () => {
        const target: any = { a: { e: { f: 1 } } };
        const { proxy, emitter, getRoutes } = routedNestedProxy(target, {});
        const events = collect(emitter);
        const bare = target.a.e;
        void proxy.a.e;
        delete proxy.a.e;
        await tick();
        proxy.z = bare;
        await tick();
        assert.deepEqual(events.filter((e) => e.name === 'attached').map((e) => [e.routes, e.target]), [[['z'], bare]]);
        assert.deepEqual(getRoutes(proxy.z), ['z']);
    });

    it('detach + re-attach within the same tick emits neither event', async () => {
        const target: any = { a: { e: { f: 1 } } };
        const { proxy, emitter } = routedNestedProxy(target, {});
        const events = collect(emitter);
        const bare = target.a.e;
        void proxy.a.e;
        delete proxy.a.e;
        proxy.z = bare;
        await tick();
        assert.deepEqual(events.filter((e) => e.name === 'attached' || e.name === 'detached'), []);
    });

    it('replacing a subtree detaches its nested descendants as well', async () => {
        const target: any = { n: { k: { z: 1 } } };
        const { proxy, emitter } = routedNestedProxy(target, {});
        const events = collect(emitter);
        const oldK = target.n.k;
        void proxy.n.k;
        proxy.n = { other: 1 };
        await tick();
        assert.ok(events.some((e) => e.name === 'detached' && e.target === oldK));
    });

    it('deleting a subtree detaches its nested descendants as well', async () => {
        const target: any = { n: { k: { z: 1 } } };
        const { proxy, emitter, routeTrack } = routedNestedProxy(target, {});
        const events = collect(emitter);
        const oldK = target.n.k;
        void proxy.n.k;
        delete proxy.n;
        // Checked without getRoutes(), whose lazy cleanup would hide stale routes.
        assert.equal(routeTrack.get(oldK)!.size, 0);
        await tick();
        assert.ok(events.some((e) => e.name === 'detached' && e.target === oldK));
    });

    it('clearing a route leaves sibling routes that merely share a prefix', () => {
        const target: any = { a: { v: 1 } };
        target.ab = target.a;
        const { proxy, getRoutes } = routedNestedProxy(target, {});
        const a = proxy.a;
        assert.deepEqual(getRoutes(a).sort(), ['a', 'ab']);
        delete proxy.a;
        assert.deepEqual(getRoutes(a), ['ab']);
    });

    it('getRoutes() forgets routes made dead by changes outside the proxy', () => {
        const target: any = { a: { v: 1 } };
        const { proxy, getRoutes, routeTrack } = routedNestedProxy(target, {});
        const a = proxy.a;
        const bareA = target.a;
        target.a = { v: 2 };
        assert.deepEqual(getRoutes(a), []);
        assert.equal(routeTrack.get(bareA)!.size, 0);
    });

    it('set handler: false rejects, true means handled, undefined writes through', () => {
        const target: any = { a: 1, b: 1, c: 1 };
        const { proxy, emitter } = routedNestedProxy(target, {
            set(tgt: any, key, val, _recv, routes) {
                assert.deepEqual(routes, ['']);
                if (key === 'a') {
                    return false;
                }
                if (key === 'b') {
                    tgt.b = val * 10;

                    return true;
                }

                return undefined;
            },
        });
        const events = collect(emitter);
        assert.throws(() => { proxy.a = 2; }, TypeError);
        proxy.b = 2;
        proxy.c = 3;
        assert.deepEqual(target, { a: 1, b: 20, c: 3 });
        assert.deepEqual(events.map((e) => e.key), ['b', 'c']);
    });

    it('set handler returning true without changing the value suppresses the update event', () => {
        const target: any = { a: 1 };
        const { proxy, emitter } = routedNestedProxy(target, { set: () => true });
        const events = collect(emitter);
        proxy.a = 5;
        assert.equal(target.a, 1);
        assert.deepEqual(events, []);
    });

    it('deleteProperty handler returning false rejects the delete', () => {
        const target: any = { a: 1 };
        const { proxy, emitter } = routedNestedProxy(target, { deleteProperty: () => false });
        const events = collect(emitter);
        assert.throws(() => { delete proxy.a; }, TypeError);
        assert.equal(target.a, 1);
        assert.deepEqual(events, []);
    });

    it('other traps receive the active routes as the last argument', () => {
        const seen: any[] = [];
        const { proxy } = routedNestedProxy<any>({ a: { b: 1 } }, {
            has(tgt, key, routes) {
                seen.push([key, routes]);

                return Reflect.has(tgt, key);
            },
        });
        assert.equal('b' in proxy.a, true);
        assert.equal('x' in proxy, false);
        assert.deepEqual(seen, [['b', ['a']], ['x', ['']]]);
    });
});
