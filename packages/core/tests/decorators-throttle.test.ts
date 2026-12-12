import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { throttle } from '@civkit/core/decorators';

class T {
    calls: unknown[] = [];

    @throttle(100)
    hit(x: unknown) {
        this.calls.push(x);

        return `r${this.calls.length}`;
    }

    @throttle(100)
    async asyncHit(x: number) {
        this.calls.push(x);

        return x + 1;
    }

    @throttle(100)
    boom() {
        this.calls.push('boom');
        throw new Error('throttled boom');
    }
}

describe('@throttle', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    });
    afterEach(() => {
        mock.timers.reset();
    });

    it('runs immediately (leading edge) and returns the same promise within the window', async () => {
        const t = new T();
        const p1 = t.hit(1);
        assert.deepEqual(t.calls, [1]);
        mock.timers.tick(100);
        const p2 = t.hit(2);
        assert.equal(p1, p2);
        assert.deepEqual(t.calls, [1]);
        assert.equal(await p2, 'r1');
    });

    it('runs again once the window has passed', async () => {
        const t = new T();
        const p1 = t.hit(1);
        mock.timers.tick(101);
        const p2 = t.hit(2);
        assert.notEqual(p1, p2);
        assert.deepEqual(t.calls, [1, 2]);
        assert.equal(await p2, 'r2');
    });

    it('adopts async results', async () => {
        const t = new T();
        assert.equal(await t.asyncHit(41), 42);
    });

    it('turns throws into a rejected promise shared within the window', async () => {
        const t = new T();
        const p1 = t.boom() as unknown as Promise<never>;
        const p2 = t.boom();
        assert.equal(p1, p2);
        await assert.rejects(p1, /throttled boom/);
        assert.deepEqual(t.calls, ['boom']);
    });

    it('keeps state per instance', () => {
        const a = new T();
        const b = new T();
        a.hit('a');
        b.hit('b');
        assert.deepEqual(a.calls, ['a']);
        assert.deepEqual(b.calls, ['b']);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(T.prototype.hit.name, 'throttleDecoratedHit');
        assert.throws(() => throttle()({}, 'x', { value: 1 }), /Invalid use of throttle/);
    });
});
