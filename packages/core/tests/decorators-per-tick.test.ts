import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { perTick, perNextTick } from '@civkit/core/decorators';

const nextTick = () => new Promise<void>((r) => process.nextTick(r));

class P {
    calls: unknown[] = [];

    @perTick()
    get(x: number) {
        this.calls.push(x);

        return { x };
    }

    @perTick()
    fail() {
        this.calls.push('fail');
        throw new Error(`fail ${this.calls.length}`);
    }

    @perNextTick()
    flush(x: number) {
        this.calls.push(x);
    }
}

describe('@perTick', () => {
    it('runs at most once per tick, returning the cached result to later callers', async () => {
        const p = new P();
        const a = p.get(1);
        const b = p.get(2);
        assert.equal(a, b);
        assert.deepEqual(p.calls, [1]);

        await nextTick();
        const c = p.get(3);
        assert.notEqual(c, a);
        assert.deepEqual(c, { x: 3 });
        assert.deepEqual(p.calls, [1, 3]);
    });

    it('rethrows the cached error within the same tick', async () => {
        const p = new P();
        let first: unknown;
        assert.throws(() => p.fail(), (e) => (first = e, true));
        assert.throws(() => p.fail(), (e) => e === first);
        assert.equal(p.calls.length, 1);
        await nextTick();
        assert.throws(() => p.fail(), /fail 2/);
    });

    it('keeps state per instance', () => {
        const a = new P();
        const b = new P();
        a.get(1);
        b.get(2);
        assert.deepEqual(a.calls, [1]);
        assert.deepEqual(b.calls, [2]);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(P.prototype.get.name, 'perTickDecoratedGet');
        assert.throws(() => perTick()({}, 'x', { value: 1 }), /Invalid use of perTick/);
    });
});

describe('@perNextTick', () => {
    it('coalesces calls into one deferred run with the first call\'s arguments', async () => {
        const p = new P();
        assert.equal(p.flush(1), undefined);
        p.flush(2);
        assert.deepEqual(p.calls, []);
        await nextTick();
        assert.deepEqual(p.calls, [1]);

        p.flush(3);
        await nextTick();
        assert.deepEqual(p.calls, [1, 3]);
    });

    it('keeps state per instance', async () => {
        const a = new P();
        const b = new P();
        a.flush(1);
        b.flush(2);
        await nextTick();
        assert.deepEqual(a.calls, [1]);
        assert.deepEqual(b.calls, [2]);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(P.prototype.flush.name, 'perNextTickDecoratedFlush');
        assert.throws(() => perNextTick()({}, 'x', { value: 1 }), /Invalid use of perNextTick/);
    });
});
