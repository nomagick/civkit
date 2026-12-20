import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { throttle } from '@civkit/fe';

describe('throttle decorator', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
    });

    afterEach(() => {
        mock.timers.reset();
    });

    it('should throttle method calls', async () => {
        class TestClass {
            callCount = 0;

            @throttle(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        const result1 = await instance.method();
        assert.strictEqual(result1, 1);

        const result2 = await instance.method();
        assert.strictEqual(result2, 1);

        assert.strictEqual(instance.callCount, 1);
    });

    it('should execute function immediately on first call', async () => {
        class TestClass {
            value = 0;

            @throttle(200)
            increment() {
                this.value++;
                return this.value;
            }
        }

        const instance = new TestClass();

        const result = await instance.increment();

        assert.strictEqual(result, 1);
        assert.strictEqual(instance.value, 1);
    });

    it('should allow execution after wait period', async () => {
        class TestClass {
            callCount = 0;

            @throttle(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        const result1 = await instance.method();
        assert.strictEqual(result1, 1);

        mock.timers.tick(110);

        const result2 = await instance.method();
        assert.strictEqual(result2, 2);

        assert.strictEqual(instance.callCount, 2);
    });

    it('should return same promise for throttled calls', async () => {
        class TestClass {
            callCount = 0;

            @throttle(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        const promise1 = instance.method();
        const promise2 = instance.method();

        assert.strictEqual(promise1, promise2);

        const result = await promise1;
        assert.strictEqual(result, 1);
        assert.strictEqual(instance.callCount, 1);
    });

    it('should handle multiple instances independently', async () => {
        class TestClass {
            callCount = 0;

            @throttle(100)
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();

        await instance1.method();
        await instance2.method();

        assert.strictEqual(instance1.callCount, 1);
        assert.strictEqual(instance2.callCount, 1);
    });

    it('should pass arguments correctly', async () => {
        class TestClass {
            @throttle(100)
            sum(a: number, b: number) {
                return a + b;
            }
        }

        const instance = new TestClass();

        const result = await instance.sum(5, 3);
        assert.strictEqual(result, 8);
    });

    it('should preserve this context', async () => {
        class TestClass {
            value = 42;

            @throttle(100)
            getValue() {
                return this.value;
            }
        }

        const instance = new TestClass();

        const result = await instance.getValue();
        assert.strictEqual(result, 42);
    });

    it('should handle errors and reject promise', async () => {
        class TestClass {
            @throttle(100)
            throwError() {
                throw new Error('test error');
            }
        }

        const instance = new TestClass();

        await assert.rejects(instance.throwError() as unknown as Promise<unknown>, /test error/);
    });

    it('should use default wait time of 1000ms', async () => {
        class TestClass {
            callCount = 0;

            @throttle()
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        await instance.method();
        await instance.method();

        assert.strictEqual(instance.callCount, 1);

        mock.timers.tick(1010);

        await instance.method();
        assert.strictEqual(instance.callCount, 2);
    });

    it('should update lastRunAt timestamp', async () => {
        class TestClass {
            @throttle(100)
            method() {
                return Date.now();
            }
        }

        const instance = new TestClass();

        const time1 = await instance.method();

        mock.timers.tick(150);

        const time2 = await instance.method();

        assert.ok(time2 > time1);
    });
});
