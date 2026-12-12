import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Defer, GCProofDefer, TimedDefer, TimeoutError } from '@civkit/core/defer';

describe('Defer', () => {
    it('resolves through the exposed resolver', async () => {
        const d = Defer<number>();
        d.resolve(42);
        assert.equal(await d.promise, 42);
    });

    it('rejects through the exposed rejecter', async () => {
        const d = Defer();
        const err = new Error('boom');
        d.reject(err);
        await assert.rejects(d.promise, err);
    });

    it('is frozen', () => {
        const d = Defer();
        assert.ok(Object.isFrozen(d));
        d.resolve();
    });
});

describe('TimedDefer', () => {
    it('rejects with TimeoutError after the timeout', async () => {
        const d = TimedDefer(10);
        await assert.rejects(d.promise, (err: any) => {
            assert.ok(err instanceof TimeoutError);
            assert.equal(err.code, 'ETIMEDOUT');

            return true;
        });
    });

    it('resolves before the timeout and does not reject later', async () => {
        const d = TimedDefer<string>(20);
        d.resolve('ok');
        assert.equal(await d.promise, 'ok');
        await new Promise((r) => setTimeout(r, 30));
    });

    it('rejects with the given reason before the timeout', async () => {
        const d = TimedDefer(1000);
        d.reject(new RangeError('nope'));
        await assert.rejects(d.promise, RangeError);
    });
});

describe('GCProofDefer', () => {
    it('is itself a promise with __resolve / __reject', async () => {
        const p = GCProofDefer<number>();
        assert.ok(p instanceof Promise);
        p.__resolve(7);
        assert.equal(await p, 7);

        const q = GCProofDefer();
        q.__reject(new Error('x'));
        await assert.rejects(q, /x/);
    });
});
