import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { maxConcurrency } from '@civkit/core/decorators';
import { Defer, Deferred } from '@civkit/core/defer';

class M {
    pending: Deferred<string>[] = [];
    calls = 0;

    @maxConcurrency(2)
    work() {
        this.calls++;
        const d = Defer<string>();
        this.pending.push(d);

        return d.promise;
    }

    @maxConcurrency(1)
    syncValue(x: number) {
        this.calls++;

        return x * 2;
    }

    @maxConcurrency(1)
    syncVoid() {
        this.calls++;
    }

    @maxConcurrency(1)
    syncThrow() {
        this.calls++;
        throw new Error('mc boom');
    }
}

describe('@maxConcurrency', () => {
    it('does not queue over-cap calls: they get the latest in-flight promise', async () => {
        const m = new M();
        const p1 = m.work();
        const p2 = m.work();
        const p3 = m.work();
        assert.equal(m.calls, 2);
        assert.notEqual(p1, p2);
        assert.equal(p3, p2);

        m.pending[0].resolve('one');
        m.pending[1].resolve('two');
        assert.equal(await p1, 'one');
        assert.equal(await p3, 'two');
    });

    it('frees slots after settlement, including rejection', async () => {
        const m = new M();
        const p1 = m.work();
        const p2 = m.work();
        m.pending[0].reject(new Error('r'));
        await assert.rejects(p1, /r/);
        await new Promise((r) => setImmediate(r));
        const p3 = m.work();
        assert.equal(m.calls, 3);
        assert.notEqual(p3, p2);
        m.pending[1].resolve('x');
        m.pending[2].resolve('y');
        assert.equal(await p3, 'y');
    });

    it('keeps state per instance', () => {
        const a = new M();
        const b = new M();
        a.work();
        a.work();
        b.work();
        assert.equal(a.calls, 2);
        assert.equal(b.calls, 1);
    });

    it('passes through synchronous non-promise results and releases the slot', () => {
        const m = new M();
        assert.equal(m.syncValue(2), 4);
        assert.equal(m.syncValue(3), 6);
        assert.equal(m.calls, 2);
    });

    it('rethrows synchronous errors and releases the slot', () => {
        const m = new M();
        assert.throws(() => m.syncThrow(), /mc boom/);
        assert.throws(() => m.syncThrow(), /mc boom/);
        assert.equal(m.calls, 2);
    });

    it('supports methods returning undefined, and does not leak a slot', () => {
        const m = new M();
        assert.equal(m.syncVoid(), undefined);
        assert.equal(m.syncVoid(), undefined);
        assert.equal(m.calls, 2);
    });

    it('renames the decorated method and rejects non-method targets', () => {
        assert.equal(M.prototype.work.name, 'maxConcurrencyDecoratedWork');
        assert.throws(() => maxConcurrency()({}, 'x', { value: 1 }), /Invalid use of maxConcurrency/);
    });
});
