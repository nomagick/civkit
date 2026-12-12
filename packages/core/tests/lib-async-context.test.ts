import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    AbstractAsyncContext, GlobalAsyncContext, defaultAsyncContext, defaultAsyncLocalStorage,
    setupTraceCtx, setupTraceId, getTraceCtx, getTraceId, parseTraceparent00,
} from '@civkit/core/async-context';

class Ctx extends AbstractAsyncContext { }

/** Run fn in a fresh async scope so enterWith() does not leak into the test body. */
function isolated<R>(fn: () => R): Promise<R> {
    return new Promise((resolve, reject) => setImmediate(() => {
        try {
            resolve(fn());
        } catch (err) {
            reject(err);
        }
    }));
}

describe('AbstractAsyncContext', () => {
    it('init() emits ready', async () => {
        const c = new Ctx();
        assert.equal(await c.serviceReady(), c);
        assert.equal(c.serviceStatus, 'ready');
    });

    it('has no context outside run(): ctx throws, available() false, get/set return undefined', () => {
        const c = new Ctx();
        assert.throws(() => c.ctx, /No context available/);
        assert.equal(c.available(), false);
        assert.equal(c.get('k'), undefined);
        assert.equal(c.set('k', 1), undefined);
    });

    it('run() uses base as the store and propagates it across async boundaries', async () => {
        const c = new Ctx();
        const base = { a: 1 };
        const r = await c.run(async () => {
            assert.equal(c.ctx, base);
            assert.equal(c.available(), true);
            await new Promise((r) => setTimeout(r, 1));
            assert.equal(c.get('a'), 1);
            assert.equal(c.set('b', 2), 2);

            return c.ctx;
        }, base);
        assert.equal(r, base);
        assert.deepEqual(base, { a: 1, b: 2 });
        assert.equal(c.available(), false);
    });

    it('nested run() merges into the existing store instead of replacing it', () => {
        const c = new Ctx();
        const outer = { a: 1 };
        c.run(() => {
            c.run(() => {
                assert.equal(c.ctx, outer);
            }, { b: 2 });
        }, outer);
        assert.deepEqual(outer, { a: 1, b: 2 });
    });

    it('setup() enters a store for the current execution, merging into an existing one', async () => {
        const c = new Ctx();
        const base = { x: 1 };
        await isolated(() => {
            assert.equal(c.setup(base), base);
            assert.equal(c.ctx, base);
            assert.equal(c.setup({ y: 2 } as any), base);
            assert.deepEqual(base, { x: 1, y: 2 });
        });
        assert.equal(c.available(), false);
    });

    it('bridge() runs with exactly the given store, passing args', () => {
        const c = new Ctx();
        const other = { o: true };
        c.run(() => {
            const r = c.bridge(other, (a: number, b: number) => {
                assert.equal(c.ctx, other);

                return a + b;
            }, 2, 3);
            assert.equal(r, 5);
            assert.notEqual(c.ctx, other);
        }, { outer: true });
    });

    it('bridged() captures the current store for later calls', async () => {
        const c = new Ctx();
        const store = { id: 'captured' };
        const fn = c.run(() => c.bridged((suffix: string) => c.get('id') + suffix), store);
        assert.equal(c.available(), false);
        assert.equal(fn('!'), 'captured!');
    });

    it('implicitBridge() enters the given store', async () => {
        const c = new Ctx();
        const store = { z: 1 };
        await isolated(() => {
            c.implicitBridge(store);
            assert.equal(c.ctx, store);
        });
    });

    it('merge() assigns into the current store', () => {
        const c = new Ctx();
        const store: Record<string, number> = { a: 1 };
        c.run(() => {
            assert.equal(c.merge({ b: 2 }), store);
        }, store);
        assert.deepEqual(store, { a: 1, b: 2 });
    });

    it('fork()/forked() inherit from the parent store without writing back to it', () => {
        const c = new Ctx();
        const parent: Record<string, any> = { inherited: 'yes' };
        c.fork(parent, () => {
            assert.equal(c.get('inherited'), 'yes');
            c.set('local', 1);
            assert.equal(Object.getPrototypeOf(c.ctx), parent);
        });
        assert.equal(parent.local, undefined);

        const fn = c.run(() => c.forked(() => {
            c.set('local2', 2);

            return c.get('inherited');
        }), parent);
        assert.equal(fn(), 'yes');
        assert.equal(fn(), 'yes');
        assert.equal(parent.local2, undefined);
    });

    it('separate instances have separate storages', () => {
        const a = new Ctx();
        const b = new Ctx();
        a.run(() => {
            assert.equal(b.available(), false);
        }, {});
    });
});

describe('GlobalAsyncContext / trace helpers', () => {
    it('is ready on construction and uses the default storage', () => {
        const g = new GlobalAsyncContext();
        assert.equal(g.serviceStatus, 'ready');
        assert.equal(g.asyncLocalStorage, defaultAsyncLocalStorage);
        assert.equal(defaultAsyncContext.asyncLocalStorage, defaultAsyncLocalStorage);
    });

    it('getTraceCtx()/getTraceId() return undefined without a context', () => {
        assert.equal(getTraceCtx(), undefined);
        assert.equal(getTraceId(), undefined);
    });

    it('setupTraceId() creates trace/span ids and traceT0 in the default context', async () => {
        await isolated(() => {
            const before = Date.now();
            const ctx = setupTraceId();
            assert.match(ctx.traceId!, /^[0-9a-f]{32}$/);
            assert.match(ctx.spanId!, /^[0-9a-f]{16}$/);
            assert.ok(ctx.traceT0 instanceof Date);
            assert.ok(ctx.traceT0.getTime() >= before);
            assert.equal(getTraceCtx(), ctx);
            assert.equal(getTraceId(), ctx.traceId);
        });
        assert.equal(getTraceCtx(), undefined);
    });

    it('setupTraceId() accepts explicit values; setupTraceCtx() merges', async () => {
        await isolated(() => {
            const t0 = new Date(0);
            setupTraceId('abc', t0);
            setupTraceCtx({ parentSpanId: 'p' });
            const ctx = getTraceCtx()!;
            assert.equal(ctx.traceId, 'abc');
            assert.equal(ctx.traceT0, t0);
            assert.equal(ctx.parentSpanId, 'p');
        });
    });

    it('parseTraceparent00() parses version 00 headers and ignores others', () => {
        const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
        assert.deepEqual(parseTraceparent00(tp), {
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            spanId: '00f067aa0ba902b7',
            traceFlags: '01',
        });
        assert.equal(parseTraceparent00('01-a-b-c'), undefined);
        assert.equal(parseTraceparent00(''), undefined);
    });
});
