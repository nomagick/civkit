import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { debounce } from '@civkit/core/decorators';

class D {
    calls: unknown[][] = [];

    @debounce(100)
    hit(...args: unknown[]) {
        this.calls.push(args);

        return `r${this.calls.length}`;
    }

    @debounce(100)
    boom() {
        throw new Error('debounced boom');
    }

    @debounce(100, 150)
    capped(x: number): Promise<number> {
        this.calls.push([x]);

        return x as any; // @debounce wraps the result in a promise
    }
}

function settledFlag(p: Promise<unknown>) {
    const state = { settled: false };
    p.then(() => (state.settled = true), () => (state.settled = true));

    return state;
}

describe('@debounce', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    });
    afterEach(() => {
        mock.timers.reset();
    });

    it('invokes once on the trailing edge with the last arguments; burst callers share the result', async () => {
        const d = new D();
        const p1 = d.hit(1);
        mock.timers.tick(50);
        const p2 = d.hit(2);
        mock.timers.tick(50);
        const p3 = d.hit(3);
        assert.equal(d.calls.length, 0);
        assert.equal(p1, p2);
        assert.equal(p2, p3);

        mock.timers.tick(99);
        assert.equal(d.calls.length, 0);
        mock.timers.tick(1);
        assert.deepEqual(d.calls, [[3]]);
        assert.equal(await p1, 'r1');
    });

    it('starts a fresh cycle after the previous one fired', async () => {
        const d = new D();
        const p1 = d.hit('a');
        mock.timers.tick(100);
        assert.equal(await p1, 'r1');
        const p2 = d.hit('b');
        assert.notEqual(p1, p2);
        mock.timers.tick(100);
        assert.equal(await p2, 'r2');
        assert.deepEqual(d.calls, [['a'], ['b']]);
    });

    it('keeps state per instance', async () => {
        const a = new D();
        const b = new D();
        const pa = a.hit(1);
        const pb = b.hit(2);
        assert.notEqual(pa, pb);
        mock.timers.tick(100);
        assert.equal(await pa, 'r1');
        assert.equal(await pb, 'r1');
        assert.deepEqual(a.calls, [[1]]);
        assert.deepEqual(b.calls, [[2]]);
    });

    it('rejects the shared promise when the method throws', async () => {
        const d = new D();
        const p = d.boom() as unknown as Promise<unknown>;
        mock.timers.tick(100);
        await assert.rejects(p, /debounced boom/);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(D.prototype.hit.name, 'debounceDecoratedHit');
        assert.throws(() => debounce()({}, 'x', { value: 1 }), /Invalid use of debounce/);
    });

    it('fires no later than maxWait after the first call; every caller shares that result', async () => {
        const d = new D();
        const p1 = d.capped(1);
        mock.timers.tick(90);
        const p2 = d.capped(2); // 60ms of maxWait left: timer shrinks from 100 to 60
        assert.equal(p1, p2);
        mock.timers.tick(59);
        assert.equal(d.calls.length, 0);
        mock.timers.tick(1); // t=150 = initAt + maxWait
        assert.deepEqual(d.calls, [[2]]);
        assert.equal(await p1, 2);
    });

    it('joins the pending batch even past maxWait, firing it on the next tick', async () => {
        const d = new D();
        const p1 = d.capped(1);
        const s1 = settledFlag(p1);
        mock.timers.tick(90);
        d.capped(2);
        // mock timers do not fire on their own: jump past maxWait without letting the batch run
        mock.timers.setTime(Date.now() + 90); // 180ms since the first call
        const p3 = d.capped(3);
        assert.equal(p3, p1);
        mock.timers.tick(0);
        assert.deepEqual(d.calls, [[3]]);
        assert.equal(await p3, 3);
        assert.ok(s1.settled, 'first caller promise should be settled');
    });

    it('starts a fresh batch after the previous one fired', async () => {
        const d = new D();
        const p1 = d.capped(1);
        mock.timers.tick(100);
        assert.equal(await p1, 1);
        const p2 = d.capped(2);
        assert.notEqual(p2, p1);
        mock.timers.tick(100);
        assert.equal(await p2, 2);
        assert.deepEqual(d.calls, [[1], [2]]);
    });
});
