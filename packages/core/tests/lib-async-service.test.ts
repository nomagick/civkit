import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { AsyncService } from '@civkit/core/async-service';
import { TimeoutError } from '@civkit/core/defer';

class Simple extends AsyncService {
    initCalls = 0;
    initArgs: unknown[][] = [];
    statusDuringInit?: string;

    override init(...args: unknown[]) {
        this.initCalls++;
        this.initArgs.push(args);
        this.statusDuringInit = this.serviceStatus;
        this.emit('ready');
    }
}

class AsyncInit extends AsyncService {
    constructor(...deps: AsyncService[]) {
        super(...deps);
    }

    override async init() {
        await this.dependencyReady();
        this.emit('ready');
    }
}

class ThrowsInit extends AsyncService {
    override init() {
        throw new Error('sync init failure');
    }
}

class RejectsInit extends AsyncService {
    initCalls = 0;
    override async init() {
        this.initCalls++;
        throw new Error('async init failure');
    }
}

class NeverReady extends AsyncService {
    override init() {
        // never emits ready
    }
}

class NoInit extends AsyncService { }

describe('AsyncService', () => {
    it('starts in status init', () => {
        assert.equal(new Simple().serviceStatus, 'init');
    });

    it('serviceReady() kicks init() on the next tick, goes pending, then resolves with the instance when ready', async () => {
        const s = new Simple();
        const events: string[] = [];
        s.on('pending', () => events.push('pending'));
        s.on('ready', () => events.push('ready'));

        const p = s.serviceReady();
        assert.equal(s.serviceStatus, 'pending');
        assert.equal(s.initCalls, 0, 'init must not run synchronously');

        assert.equal(await p, s);
        assert.equal(s.initCalls, 1);
        assert.equal(s.statusDuringInit, 'pending');
        assert.equal(s.serviceStatus, 'ready');
        assert.deepEqual(events, ['pending', 'ready']);
    });

    it('serviceReady() is idempotent while pending and once ready', async () => {
        const s = new Simple();
        const p1 = s.serviceReady();
        const p2 = s.serviceReady();
        assert.equal(p1, p2);
        await p1;
        assert.equal(s.serviceReady(), p1);
        await s.serviceReady();
        assert.equal(s.initCalls, 1);
    });

    it('calling init() directly marks pending and emits pending', () => {
        const s = new Simple();
        const statuses: string[] = [];
        s.on('pending', () => statuses.push(s.serviceStatus));
        s.init('a', 1);
        assert.deepEqual(statuses, ['pending']);
        assert.deepEqual(s.initArgs, [['a', 1]]);
        assert.equal(s.serviceStatus, 'ready');
    });

    it('does not re-emit pending when init() is called while ready', () => {
        const s = new Simple();
        s.init();
        let pendings = 0;
        s.on('pending', () => pendings++);
        s.init();
        assert.equal(pendings, 0);
        assert.equal(s.serviceStatus, 'ready');
    });

    it('the base init() throws Not implemented, surfaced through serviceReady()', async () => {
        const s = new NoInit();
        await assert.rejects(s.serviceReady(), /Not implemented/);
        assert.equal(s.serviceStatus, 'error');
    });

    it('rejects serviceReady() and goes to error when init() throws synchronously', async () => {
        const s = new ThrowsInit();
        await assert.rejects(s.serviceReady(), /sync init failure/);
        assert.equal(s.serviceStatus, 'error');
    });

    it('rejects serviceReady() when init() rejects; error is not auto-revived', async () => {
        const s = new RejectsInit();
        const p = s.serviceReady();
        await assert.rejects(p, /async init failure/);
        assert.equal(s.serviceStatus, 'error');
        assert.equal(s.serviceReady(), p);
        await assert.rejects(s.serviceReady());
        assert.equal(s.initCalls, 1);
    });

    it('crippled services are revived by the next serviceReady()', async () => {
        const s = new Simple();
        await s.serviceReady();
        s.emit('crippled');
        assert.equal(s.serviceStatus, 'crippled');
        const p = s.serviceReady();
        assert.equal(s.serviceStatus, 'pending');
        assert.equal(await p, s);
        assert.equal(s.initCalls, 2);
        assert.equal(s.serviceStatus, 'ready');
    });

    it('standDown() returns to init and emits stand-down; serviceReady() re-inits', async () => {
        const s = new Simple();
        await s.serviceReady();
        let stoodDown = 0;
        s.on('stand-down', () => stoodDown++);
        s.standDown();
        assert.equal(stoodDown, 1);
        assert.equal(s.serviceStatus, 'init');
        await s.serviceReady();
        assert.equal(s.initCalls, 2);
        assert.equal(s.serviceStatus, 'ready');
    });

    it('registers AsyncService constructor args as dependencies, ignoring other values', async () => {
        const dep1 = new Simple();
        const dep2 = new Simple();
        const svc = new AsyncInit(dep1, 'not a service' as any, dep2, {} as any);
        const deps = await svc.dependencyReady();
        assert.deepEqual(deps, [dep1, dep2]);
        assert.equal(dep1.serviceStatus, 'ready');
        assert.equal(dep2.serviceStatus, 'ready');
    });

    it('serviceReady() waits for dependencies to become ready first', async () => {
        const dep = new Simple();
        const svc = new AsyncInit(dep);
        const order: string[] = [];
        dep.on('ready', () => order.push('dep'));
        svc.on('ready', () => order.push('svc'));
        await svc.serviceReady();
        assert.deepEqual(order, ['dep', 'svc']);
    });

    it('dependsOn() adds dependencies after construction', async () => {
        const svc = new AsyncInit();
        const dep = new Simple();
        svc.dependsOn(dep, 42);
        assert.deepEqual(await svc.dependencyReady(), [dep]);
        assert.equal(dep.initCalls, 1);
    });

    it('dependencyReady() resolves with [] when there are no dependencies', async () => {
        assert.deepEqual(await new AsyncInit().dependencyReady(), []);
    });

    it('dependencyReady() rejects with a TimeoutError naming unready dependencies', async () => {
        const svc = new AsyncInit(new NeverReady(), new Simple());
        await assert.rejects(svc.dependencyReady(20), (err: any) => {
            assert.ok(err instanceof TimeoutError);
            assert.match(err.message, /NeverReady/);
            assert.doesNotMatch(err.message, /Simple/);
            assert.match(err.message, /AsyncInit/);

            return true;
        });
    });

    it('serviceReady() rejects when a dependency fails and init() awaits dependencyReady(), emitting \'error\' exactly once', async () => {
        const svc = new AsyncInit(new RejectsInit());
        const errors: unknown[] = [];
        svc.on('error', (err) => errors.push(err));
        await assert.rejects(svc.serviceReady(), /async init failure/);
        assert.equal(svc.serviceStatus, 'error');
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setImmediate(r));
        }
        assert.equal(errors.length, 1);
    });

    it('serviceReady() activates dependencies even when init() does not wait for them, and their failure is left to init()', async () => {
        const dep = new RejectsInit();
        const svc = new Simple(dep);
        assert.equal(await svc.serviceReady(), svc);
        await new Promise((r) => setImmediate(r));
        assert.equal(dep.initCalls, 1);
        assert.equal(dep.serviceStatus, 'error');
        assert.equal(svc.serviceStatus, 'ready');
    });

    it('a failed dependency does not throw an unhandled \'error\' event when init() awaits dependencyReady()', async (t) => {
        const svc = new AsyncInit(new RejectsInit());
        const thrownByEmit: unknown[] = [];
        const origEmit = svc.emit.bind(svc);
        t.mock.method(svc, 'emit', (ev: string | symbol, ...args: any[]) => {
            try {
                return origEmit(ev, ...args);
            } catch (err) {
                thrownByEmit.push(err);

                return false;
            }
        });
        await assert.rejects(svc.serviceReady(), /async init failure/);
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setImmediate(r));
        }
        assert.deepEqual(thrownByEmit, []);
    });

    it('dependencyReady() clears its timeout timer when a dependency fails', async () => {
        const created: unknown[] = [];
        const cleared: unknown[] = [];
        const origSet = globalThis.setTimeout;
        const origClear = globalThis.clearTimeout;
        mock.method(globalThis, 'setTimeout', (fn: any, ms?: number, ...a: any[]) => {
            const h = origSet(fn, ms, ...a);
            h.unref();
            created.push(h);

            return h;
        });
        mock.method(globalThis, 'clearTimeout', (h: any) => {
            cleared.push(h);

            return origClear(h);
        });
        try {
            const svc = new AsyncInit(new RejectsInit());
            await assert.rejects(svc.dependencyReady(10_000), /async init failure/);
        } finally {
            mock.restoreAll();
            for (const h of created) {
                origClear(h as any);
            }
        }
        assert.ok(created.length >= 1);
        assert.ok(created.every((h) => cleared.includes(h)), 'every armed timeout should be cleared');
    });

    it('patches init() on the prototype only once per class', () => {
        const a = new Simple();
        const patched = Simple.prototype.init;
        const b = new Simple();
        assert.equal(Simple.prototype.init, patched);
        let pendings = 0;
        b.on('pending', () => pendings++);
        b.init();
        assert.equal(pendings, 1);
        assert.equal(a.serviceStatus, 'init');
    });
});
