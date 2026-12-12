import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { retry, retryWith, TRIES_SYMBOL } from '@civkit/core/decorators';

class Flaky {
    calls = 0;
    seenThis: unknown[] = [];

    constructor(public failTimes: number) { }

    @retry(3)
    async work(x: number) {
        this.calls++;
        this.seenThis.push(this);
        if (this.calls <= this.failTimes) {
            throw new Error(`fail ${this.calls}`);
        }

        return x * 2;
    }

    @retry(1)
    async noRetry() {
        this.calls++;
        throw new Error('once');
    }

    @retry(2)
    syncThrower() {
        this.calls++;
        throw new Error(`sync ${this.calls}`);
    }
}

describe('@retry', () => {
    it('resolves without retrying when the first call succeeds', async () => {
        const f = new Flaky(0);
        assert.equal(await f.work(21), 42);
        assert.equal(f.calls, 1);
    });

    it('retries until success within maxTries, preserving this and args', async () => {
        const f = new Flaky(2);
        assert.equal(await f.work(5), 10);
        assert.equal(f.calls, 3);
        assert.ok(f.seenThis.every((x) => x === f));
    });

    it('rejects with the last error after exhausting tries, attaching earlier errors under TRIES_SYMBOL', async () => {
        const f = new Flaky(10);
        await assert.rejects(f.work(1), (err: any) => {
            assert.equal(err.message, 'fail 3');
            const prior = err[TRIES_SYMBOL];
            assert.ok(Array.isArray(prior));
            assert.deepEqual(prior.map((e: Error) => e.message), ['fail 1', 'fail 2']);

            return true;
        });
        assert.equal(f.calls, 3);
    });

    it('with maxTries=1 does not retry and attaches no TRIES_SYMBOL', async () => {
        const f = new Flaky(0);
        await assert.rejects(f.noRetry(), (err: any) => {
            assert.equal(err.message, 'once');
            assert.equal(err[TRIES_SYMBOL], undefined);

            return true;
        });
        assert.equal(f.calls, 1);
    });

    it('turns synchronous throws into a rejected promise and retries them', async () => {
        const f = new Flaky(0);
        const p = f.syncThrower() as unknown as Promise<never>;
        assert.ok(p instanceof Promise);
        await assert.rejects(p, /sync 2/);
        assert.equal(f.calls, 2);
    });

    it('renames the decorated method', () => {
        assert.equal(Flaky.prototype.work.name, 'retryDecoratedWork');
    });

    it('waits delayInMs between tries', async () => {
        const stamps: number[] = [];
        class D {
            @retry(2, 30)
            async go() {
                stamps.push(Date.now());
                if (stamps.length < 2) {
                    throw new Error('x');
                }

                return 'ok';
            }
        }
        assert.equal(await new D().go(), 'ok');
        assert.ok(stamps[1] - stamps[0] >= 25, `gap was ${stamps[1] - stamps[0]}ms`);
    });

    it('treats negative maxTries as its absolute value', async () => {
        class N {
            calls = 0;
            @retry(-2)
            async go() {
                this.calls++;
                throw new Error('neg');
            }
        }
        const n = new N();
        await assert.rejects(n.go(), /neg/);
        assert.equal(n.calls, 2);
    });
});

describe('@retryWith', () => {
    it('stops retrying when the customizer returns false', async () => {
        const seen: unknown[] = [];
        class S {
            calls = 0;
            @retryWith(function (this: S, err) {
                seen.push([this, (err as Error).message]);

                return false;
            }, 5)
            async go() {
                this.calls++;
                throw new Error('fatal');
            }
        }
        const s = new S();
        await assert.rejects(s.go(), /fatal/);
        assert.equal(s.calls, 1);
        assert.deepEqual(seen, [[s, 'fatal']]);
    });

    it('keeps retrying when the customizer returns true or undefined', async () => {
        let n = 0;
        class S {
            calls = 0;
            @retryWith(() => (n++ % 2 === 0 ? true : undefined), 3)
            async go() {
                this.calls++;
                if (this.calls < 3) {
                    throw new Error('again');
                }

                return 'done';
            }
        }
        const s = new S();
        assert.equal(await s.go(), 'done');
        assert.equal(s.calls, 3);
    });

    it('cannot extend tries beyond maxTries by returning true', async () => {
        class S {
            calls = 0;
            @retryWith(() => true, 2)
            async go() {
                this.calls++;
                throw new Error('nope');
            }
        }
        const s = new S();
        await assert.rejects(s.go(), /nope/);
        assert.equal(s.calls, 2);
    });

    it('rejects with the customizer error if the customizer throws', async () => {
        class S {
            calls = 0;
            @retryWith(() => {
                throw new Error('customizer broke');
            }, 5)
            async go() {
                this.calls++;
                throw new Error('orig');
            }
        }
        const s = new S();
        await assert.rejects(s.go(), (err: any) => {
            assert.equal(err.message, 'customizer broke');
            assert.ok(Array.isArray(err[TRIES_SYMBOL]));

            return true;
        });
        assert.equal(s.calls, 1);
    });
});
