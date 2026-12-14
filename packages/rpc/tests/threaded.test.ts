import 'reflect-metadata';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import path from 'node:path';
import { isMainThread, threadId, Worker } from 'node:worker_threads';

import { RUN_IN_THREAD, AbstractThreadedServiceRegistry } from '@civkit/rpc/threaded';
import { ResourceNotFoundError, RPC_REFLECT } from '@civkit/rpc';

import { registry, host, FixtureHost } from './fixtures/threaded-service';

const fixtureFile = path.join(__dirname, 'fixtures', 'threaded-service.js');

async function terminateAll() {
    await Promise.all([...registry.workers.keys()].map((w) => w.terminate()));
}

describe('AbstractThreadedServiceRegistry (main thread side)', () => {
    before(async () => {
        await registry.serviceReady();
    });

    after(terminateAll);

    it('runs calls in child threads when on the main thread', () => {
        assert.ok(isMainThread);
        assert.equal(RUN_IN_THREAD.THIS_THREAD, 0);
        assert.equal(RUN_IN_THREAD.CHILD_THREAD, 1);
        assert.equal(registry.runInThread, RUN_IN_THREAD.CHILD_THREAD);
        assert.ok(registry instanceof AbstractThreadedServiceRegistry);
    });

    it('picks the file that subclassed init() as worker entrypoint', () => {
        assert.equal(registry.workerEntrypoint, fixtureFile);
    });

    it('collects files declaring @Threaded/@MainThread methods for workers to load', () => {
        assert.ok(registry.filesToLoad.has(fixtureFile));
        registry.loadInWorker('/nonexistent/but/recorded.js');
        assert.ok(registry.filesToLoad.has('/nonexistent/but/recorded.js'));
        registry.filesToLoad.delete('/nonexistent/but/recorded.js');

        assert.deepEqual(registry.workerOptions, {
            workerData: {
                type: 'FixtureThreadedRegistry',
                filesToLoad: [...registry.filesToLoad],
            },
        });
    });

    it('registers threaded methods as RPCs, honouring custom names', () => {
        for (const name of ['add', 'renamedEcho', 'notFound', 'whereAmI', 'callMainThread']) {
            assert.ok(registry.conf.get(name), name);
        }
        assert.equal(registry.conf.get('echo'), undefined);
        assert.equal(FixtureHost.prototype.add.name, 'threadedWrappedAdd');
        assert.equal(FixtureHost.prototype.echo.name, 'threadedWrappedRenamedEcho');
        assert.equal(FixtureHost.prototype.whereAmI.name, 'mainThreadWrappedWhereAmI');
    });

    it('decorators() adds Threaded', () => {
        const d = registry.decorators();
        for (const k of ['Method', 'RPCMethod', 'Param', 'Ctx', 'RPCReflect', 'Threaded']) {
            assert.equal(typeof (d as any)[k], 'function', k);
        }
    });

    it('Threaded/MainThread refuse non-method targets', () => {
        const desc = { get() { return 1; } } as PropertyDescriptor;
        const proto = Object.create(FixtureHost.prototype);
        assert.throws(() => registry.Threaded({ name: 'tGetter' })(proto, 'tGetter', desc), /simple method/);
        assert.throws(() => registry.MainThread({ name: 'mGetter' })(proto, 'mGetter', desc), /simple method/);
    });

    it('fitInputToArgs passes positional arrays straight through', () => {
        const args = [1, 2];
        assert.equal(registry.fitInputToArgs('add', { [RPC_REFLECT]: { input: args } }), args);
    });

    it('delegates transfer marks to pseudo-transfer', () => {
        const o = {};
        registry.markForTransfer(o);
        assert.ok((registry as any).pseudoTransfer.transferMark.has(o));
        registry.clearTransferMark(o);
        assert.ok(!(registry as any).pseudoTransfer.transferMark.has(o));
    });

    it('mangleAsyncContext is identity by default', () => {
        const ctx = { a: 1 };
        assert.equal(registry.mangleAsyncContext(ctx), ctx);
    });
});

describe('@Threaded round trips through worker_threads', () => {
    before(async () => {
        await registry.serviceReady();
    });

    after(terminateAll);

    it('runs the method in a worker and returns its result', async () => {
        const r = await host.add(1, 2);
        assert.equal(r.sum, 3);
        assert.equal(r.isMainThread, false);
        assert.notEqual(r.threadId, threadId);
        assert.ok(registry.workers.size >= 1);
    });

    it('calling through exec() with positional args works too', async () => {
        const r = await registry.exec('add', [5, 6]);
        assert.equal(r.sum, 11);
    });

    it('transfers structured data both ways', async () => {
        const input = { s: 'x', n: 1, d: new Date(0), nested: { arr: [1, 2, { m: new Map([['k', 'v']]) }] } };
        const r = await host.echo(input);
        assert.notEqual(r, input);
        assert.equal(r.s, 'x');
        assert.equal(r.n, 1);
        assert.ok(r.d instanceof Date);
        assert.equal(r.d.getTime(), 0);
        assert.deepEqual(r.nested.arr.slice(0, 2), [1, 2]);
        assert.ok(r.nested.arr[2].m instanceof Map);
        assert.equal(r.nested.arr[2].m.get('k'), 'v');
    });

    it('re-raises registered error classes as instances', async () => {
        await assert.rejects(host.notFound('missing thing'), (err: any) => {
            assert.ok(err instanceof ResourceNotFoundError);
            assert.equal(err.message, 'missing thing');
            assert.equal(err.status, 40401);
            return true;
        });
    });

    it('re-raises plain errors', async () => {
        await assert.rejects(host.plainFailure(), (err: any) => {
            assert.equal(err.message, 'plain failure');
            return true;
        });
    });

    it('proxies function arguments back to the caller thread', async () => {
        const seenThreads: number[] = [];
        const r = await host.callBack(async (x: number) => {
            seenThreads.push(threadId);
            return x * 2;
        });
        assert.equal(r, 43);
        assert.deepEqual(seenThreads, [threadId]);
    });

    it('ships the async context to the worker', async () => {
        const traceId = await registry.asyncContext.run(async () => {
            registry.asyncContext.set('traceId', 'trace-123');
            return host.readContext();
        });
        assert.equal(traceId, 'trace-123');
    });

    it('async generator results can be iterated from the main thread', async () => {
        const out: number[] = [];
        for await (const x of host.count(3) as any) {
            out.push(x);
        }
        assert.deepEqual(out, [0, 1, 2]);
    });

    it('@MainThread methods called on the main thread run locally', async () => {
        const r = await host.whereAmI();
        assert.deepEqual(r, { isMainThread: true, threadId });
    });

    it('spreads concurrent calls over more workers up to maxWorkers', async () => {
        await terminateAll();
        await new Promise((resolve) => setImmediate(resolve));
        const origMax = registry.maxWorkers;
        registry.maxWorkers = 2;
        try {
            const ids = await Promise.all([host.sleep(50), host.sleep(50), host.sleep(50)]);
            assert.ok(registry.workers.size <= 2, `workers: ${registry.workers.size}`);
            assert.equal(new Set(ids).size, 2, `thread ids: ${ids}`);
        } finally {
            registry.maxWorkers = origMax;
        }
    });

    it('reuses an idle worker instead of creating a new one', async () => {
        await host.add(0, 0);
        const before = registry.workers.size;
        await host.add(0, 0);
        assert.equal(registry.workers.size, before);
    });

    it('workers report their task counts back', async () => {
        await host.add(1, 1);
        // Reports are coalesced per tick and sent at least every second; wait for an idle report.
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            const stats = [...registry.workers.values()];
            if (stats.length && stats.every((x) => x.ongoingTasks === 0)) {
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        for (const stat of registry.workers.values()) {
            assert.equal(stat.ongoingTasks, 0);
            assert.equal(typeof stat.openPorts, 'number');
        }
    });

    it('clearIdleWorkers() terminates idle workers and forgets them on exit', async () => {
        await host.add(1, 1);
        const workers = [...registry.workers.keys()];
        for (const w of workers) {
            registry.workers.set(w, { ongoingTasks: 0, openPorts: 0 });
        }
        const exits = workers.map((w) => once(w, 'exit', { signal: AbortSignal.timeout(10_000) }));
        registry.clearIdleWorkers();
        await Promise.all(exits);
        assert.equal(registry.workers.size, 0);
    });

    it('createWorker() tracks a new worker', async () => {
        const w = registry.createWorker();
        assert.ok(w instanceof Worker);
        assert.deepEqual(registry.workers.get(w), { ongoingTasks: 0, openPorts: 0 });
        await w.terminate();
        await new Promise((resolve) => setImmediate(resolve));
        assert.ok(!registry.workers.has(w));
    });
});

describe('@MainThread called from a worker', () => {
    before(async () => {
        await registry.serviceReady();
    });

    after(terminateAll);

    it('runs on the main thread', {
        timeout: 2000,
    }, async () => {
        const r = await host.callMainThread();
        assert.equal(r.isMainThread, true);
        assert.equal(r.threadId, threadId);
    });
});
