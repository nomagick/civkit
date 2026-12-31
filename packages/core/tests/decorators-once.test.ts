import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { runOnce } from '@civkit/core/decorators';

class O {
    calls = 0;

    @runOnce()
    compute(x: number) {
        this.calls++;

        return { x };
    }

    @runOnce()
    fail() {
        this.calls++;
        throw new Error(`fail ${this.calls}`);
    }

    @runOnce()
    async asyncWork() {
        this.calls++;

        return 'async';
    }
}

describe('@runOnce', () => {
    it('memoizes the first result forever, ignoring later arguments', () => {
        const o = new O();
        const r1 = o.compute(1);
        const r2 = o.compute(2);
        assert.equal(r1, r2);
        assert.deepEqual(r2, { x: 1 });
        assert.equal(o.calls, 1);
    });

    it('memoizes per instance', () => {
        const a = new O();
        const b = new O();
        assert.deepEqual(a.compute(1), { x: 1 });
        assert.deepEqual(b.compute(2), { x: 2 });
    });

    it('memoizes thrown errors and rethrows the same error', () => {
        const o = new O();
        let first: unknown;
        assert.throws(() => o.fail(), (e) => (first = e, true));
        assert.throws(() => o.fail(), (e) => e === first);
        assert.equal(o.calls, 1);
    });

    it('returns the same promise for async methods', async () => {
        const o = new O();
        const p1 = o.asyncWork();
        const p2 = o.asyncWork();
        assert.equal(p1, p2);
        assert.equal(await p1, 'async');
        assert.equal(o.calls, 1);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(O.prototype.compute.name, 'runOncePerInstanceDecoratedCompute');
        assert.throws(() => runOnce()({}, 'x', { value: 1 }), /Invalid use of runOnce/);
    });
});
