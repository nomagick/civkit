import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { debounce } from '@civkit/fe';

describe('debounce decorator', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
    });

    afterEach(() => {
        mock.timers.reset();
    });

    it('should debounce method calls', async () => {
        class TestClass {
            callCount = 0;

            @debounce(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        const promise1 = instance.method();
        const promise2 = instance.method();
        const promise3 = instance.method();

        mock.timers.tick(100);

        const results = await Promise.all([promise1, promise2, promise3]);

        assert.strictEqual(instance.callCount, 1);
        assert.deepStrictEqual(results, [1, 1, 1]);
    });

    it('should execute function after wait period', async () => {
        class TestClass {
            value = 0;

            @debounce(200)
            increment() {
                this.value++;
                return this.value;
            }
        }

        const instance = new TestClass();

        const promise = instance.increment();

        assert.strictEqual(instance.value, 0);

        mock.timers.tick(200);

        const result = await promise;
        assert.strictEqual(result, 1);
        assert.strictEqual(instance.value, 1);
    });

    it('should reset timer on subsequent calls', async () => {
        class TestClass {
            callCount = 0;

            @debounce(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        instance.method();
        mock.timers.tick(50);

        instance.method();
        mock.timers.tick(50);

        const promise = instance.method();
        mock.timers.tick(100);

        await promise;

        assert.strictEqual(instance.callCount, 1);
    });

    it('should respect maxWait parameter', async () => {
        class TestClass {
            callCount = 0;

            @debounce(100, 250)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        instance.method();
        mock.timers.tick(80);

        instance.method();
        mock.timers.tick(80);

        instance.method();
        mock.timers.tick(80);

        instance.method();
        mock.timers.tick(120);

        await Promise.resolve();

        assert.strictEqual(instance.callCount, 1);
    });

    it('should handle multiple instances independently', async () => {
        class TestClass {
            callCount = 0;

            @debounce(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();

        const promise1 = instance1.method();
        const promise2 = instance2.method();

        mock.timers.tick(100);

        await Promise.all([promise1, promise2]);

        assert.strictEqual(instance1.callCount, 1);
        assert.strictEqual(instance2.callCount, 1);
    });

    it('should pass arguments correctly', async () => {
        class TestClass {
            @debounce(100)
            sum(a: number, b: number) {
                return a + b;
            }
        }

        const instance = new TestClass();

        const promise = instance.sum(5, 3);

        mock.timers.tick(100);

        const result = await promise;
        assert.strictEqual(result, 8);
    });

    it('should preserve this context', async () => {
        class TestClass {
            value = 42;

            @debounce(100)
            getValue() {
                return this.value;
            }
        }

        const instance = new TestClass();

        const promise = instance.getValue();

        mock.timers.tick(100);

        const result = await promise;
        assert.strictEqual(result, 42);
    });

    it('should handle errors and reject promise', async () => {
        class TestClass {
            @debounce(100)
            throwError() {
                throw new Error('test error');
            }
        }

        const instance = new TestClass();

        const promise = instance.throwError();

        mock.timers.tick(100);

        await assert.rejects(promise as unknown as Promise<unknown>, /test error/);
    });

    it('should use default wait time of 1000ms', async () => {
        class TestClass {
            called = false;

            @debounce()
            method() {
                this.called = true;
            }
        }

        const instance = new TestClass();

        instance.method();

        mock.timers.tick(999);
        assert.strictEqual(instance.called, false);

        mock.timers.tick(1);
        await Promise.resolve();
        assert.strictEqual(instance.called, true);
    });
});
