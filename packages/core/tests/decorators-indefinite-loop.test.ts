import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { indefiniteLoop } from '@civkit/core/decorators';

const STOP = 'STOP';

class L {
    n = 0;
    seen: unknown[] = [];
    active = 0;
    maxActive = 0;

    @indefiniteLoop()
    async countTo(limit: number) {
        this.n++;
        this.seen.push(limit);
        await new Promise((r) => setImmediate(r));

        return this.n >= limit ? null : this.n;
    }

    @indefiniteLoop(1, STOP)
    async customTerminator() {
        this.n++;
        await new Promise((r) => setImmediate(r));

        return this.n >= 3 ? STOP : null;
    }

    @indefiniteLoop()
    async failAt3() {
        this.n++;
        await new Promise((r) => setImmediate(r));
        if (this.n === 3) {
            throw new Error('loop boom');
        }

        return this.n;
    }

    @indefiniteLoop(2)
    async parallel() {
        this.n++;
        this.active++;
        this.maxActive = Math.max(this.active, this.maxActive);
        await new Promise((r) => setTimeout(r, 5));
        this.active--;

        return this.n >= 6 ? null : this.n;
    }

    @indefiniteLoop(1, STOP)
    syncOnce() {
        this.n++;

        return STOP;
    }

    @indefiniteLoop(1, STOP)
    syncLoop() {
        this.n++;

        return this.n >= 3 ? STOP : this.n;
    }

    @indefiniteLoop(3)
    async triple() {
        this.n++;
        this.active++;
        this.maxActive = Math.max(this.active, this.maxActive);
        await new Promise((r) => setTimeout(r, 5));
        this.active--;

        return this.n >= 12 ? null : this.n;
    }

    @indefiniteLoop()
    syncThrow() {
        this.n++;
        throw new Error('sync boom');
    }

    @indefiniteLoop()
    async withArg(x: unknown) {
        this.seen.push(x);

        return null;
    }
}

describe('@indefiniteLoop', () => {
    it('re-runs an async method until it returns the terminator (null by default), then resolves', async () => {
        const l = new L();
        const r = await l.countTo(4);
        assert.equal(r, undefined);
        assert.equal(l.n, 4);
        assert.deepEqual(l.seen, [4, 4, 4, 4]);
    });

    it('honours a custom terminator', async () => {
        const l = new L();
        await l.customTerminator();
        assert.equal(l.n, 3);
    });

    it('dedupes concurrent calls with the same this+args into one running loop', async () => {
        const l = new L();
        const p1 = l.countTo(3);
        const p2 = l.countTo(3);
        assert.equal(p1, p2);
        await p1;
        assert.equal(l.n, 3);
    });

    it('runs separate loops for different instances', async () => {
        const a = new L();
        const b = new L();
        const pa = a.countTo(2);
        const pb = b.countTo(2);
        assert.notEqual(pa, pb);
        await Promise.all([pa, pb]);
        assert.equal(a.n, 2);
        assert.equal(b.n, 2);
    });

    it('can be restarted after the loop finished', async () => {
        const l = new L();
        await l.countTo(2);
        l.n = 0;
        await l.countTo(2);
        assert.equal(l.n, 2);
    });

    it('rejects the loop promise and stops when an iteration rejects', async () => {
        const l = new L();
        await assert.rejects(l.failAt3(), /loop boom/);
        await new Promise((r) => setTimeout(r, 5));
        assert.equal(l.n, 3);
    });

    it('never runs more than `concurrency` iterations at once, and stops right after the terminator', async () => {
        const l = new L();
        await l.triple();
        assert.equal(l.maxActive, 3);
        await new Promise((r) => setTimeout(r, 20));
        // in-flight iterations may finish, but no new ones start once the terminator was seen
        assert.ok(l.n >= 12 && l.n <= 14, `n=${l.n}`);
        assert.equal(l.active, 0);
    });

    it('rejects when a sync method throws on the first call', async () => {
        const l = new L();
        await assert.rejects(l.syncThrow() as unknown as Promise<void>, /sync boom/);
        assert.equal(l.n, 1);
    });

    it('accepts null and undefined arguments', async () => {
        const l = new L();
        await l.withArg(null);
        await l.withArg(undefined);
        assert.deepEqual(l.seen, [null, undefined]);
    });

    it('rejects non-method targets', () => {
        assert.throws(() => indefiniteLoop()({}, 'x', { value: 1 }), /Invalid use of indefiniteLoop/);
    });

    it('runs `concurrency` iterations in parallel', async () => {
        const l = new L();
        await l.parallel();
        assert.equal(l.maxActive, 2);
    });

    it('sync method returning the terminator yields a resolved promise', async () => {
        const l = new L();
        const r = l.syncOnce();
        assert.ok(r as unknown instanceof Promise);
        await r;
    });

    it('sync method loops until the terminator with concurrency=1', async () => {
        const l = new L();
        const r = l.syncLoop() as unknown as Promise<void>;
        await Promise.race([r, new Promise((r) => setTimeout(r, 20))]);
        assert.equal(l.n, 3);
    });
});
