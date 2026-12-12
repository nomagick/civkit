import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { PromiseThrottle } from '@civkit/core/throttle';

const flush = () => new Promise((r) => setImmediate(r));

function track(p: Promise<unknown>) {
    const s = { done: false };
    p.then(() => (s.done = true));

    return s;
}

describe('PromiseThrottle', () => {
    it('defaults to 3 and floors fractional throttles', () => {
        assert.equal(new PromiseThrottle().throttle, 3);
        assert.equal(new PromiseThrottle(2.9).throttle, 2);
    });

    it('grants up to `throttle` slots at once and queues the rest FIFO', async () => {
        const t = new PromiseThrottle(2);
        const a = track(t.acquire());
        const b = track(t.acquire());
        const c = track(t.acquire());
        const d = track(t.acquire());
        assert.equal(a.done, false, 'grants are deferred to the next tick');
        await flush();
        assert.deepEqual([a.done, b.done, c.done, d.done], [true, true, false, false]);
        assert.equal(t.occupancy, 2);

        t.release();
        await flush();
        assert.deepEqual([c.done, d.done], [true, false]);
        assert.equal(t.occupancy, 2);

        t.release();
        await flush();
        assert.equal(d.done, true);
        t.release();
        t.release();
        assert.equal(t.occupancy, 0);
        assert.equal(t.finished, 4);
        assert.equal(t.serial, 4);
    });

    it('acquire() resolves to the throttle itself', async () => {
        const t = new PromiseThrottle(1);
        assert.equal(await t.acquire(), t);
        t.release();
    });

    it('limits real concurrency of guarded work', async () => {
        const t = new PromiseThrottle(2);
        let active = 0;
        let maxActive = 0;
        await Promise.all(Array.from({ length: 6 }, async () => {
            await t.acquire();
            active++;
            maxActive = Math.max(active, maxActive);
            await new Promise((r) => setTimeout(r, 2));
            active--;
            t.release();
        }));
        assert.equal(maxActive, 2);
        assert.equal(t.occupancy, 0);
    });

    it('emits drain once when it becomes idle after activity', async () => {
        const t = new PromiseThrottle(2);
        let drains = 0;
        t.on('drain', () => drains++);
        await Promise.all([t.acquire(), t.acquire()]);
        t.release();
        assert.equal(drains, 0);
        t.release();
        assert.equal(drains, 1);
    });

    it('nextDrain() resolves immediately when idle and waits for drain when busy', async () => {
        const t = new PromiseThrottle(1);
        await t.nextDrain();

        const acquired = t.acquire();
        const drained = track(t.nextDrain());
        await acquired;
        await flush();
        assert.equal(drained.done, false);
        t.release();
        await flush();
        assert.equal(drained.done, true);
    });
});
