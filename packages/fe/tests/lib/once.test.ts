import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runOncePerInstance, runOncePerClass } from '@civkit/fe';

describe('runOncePerInstance decorator', () => {
    it('should execute method only once per instance', () => {
        class TestClass {
            callCount = 0;

            @runOncePerInstance
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance = new TestClass();

        const result1 = instance.method();
        const result2 = instance.method();
        const result3 = instance.method();

        assert.strictEqual(result1, 1);
        assert.strictEqual(result2, 1);
        assert.strictEqual(result3, 1);
        assert.strictEqual(instance.callCount, 1);
    });

    it('should execute independently for different instances', () => {
        class TestClass {
            callCount = 0;

            @runOncePerInstance
            method() {
                this.callCount++;
                return this.callCount;
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();

        const result1 = instance1.method();
        const result2 = instance2.method();

        assert.strictEqual(result1, 1);
        assert.strictEqual(result2, 1);
        assert.strictEqual(instance1.callCount, 1);
        assert.strictEqual(instance2.callCount, 1);
    });

    it('should cache and return the same result', () => {
        class TestClass {
            @runOncePerInstance
            getRandomNumber() {
                return Math.random();
            }
        }

        const instance = new TestClass();

        const result1 = instance.getRandomNumber();
        const result2 = instance.getRandomNumber();
        const result3 = instance.getRandomNumber();

        assert.strictEqual(result1, result2);
        assert.strictEqual(result2, result3);
    });

    it('should preserve this context', () => {
        class TestClass {
            value = 42;

            @runOncePerInstance
            getValue() {
                return this.value;
            }
        }

        const instance = new TestClass();

        const result = instance.getValue();
        assert.strictEqual(result, 42);
    });

    it('should pass arguments on first call', () => {
        class TestClass {
            @runOncePerInstance
            sum(a: number, b: number) {
                return a + b;
            }
        }

        const instance = new TestClass();

        const result1 = instance.sum(5, 3);
        const result2 = instance.sum(10, 20);

        assert.strictEqual(result1, 8);
        assert.strictEqual(result2, 8);
    });

    it('should cache thrown errors', () => {
        class TestClass {
            callCount = 0;

            @runOncePerInstance
            throwError() {
                this.callCount++;
                throw new Error('test error');
            }
        }

        const instance = new TestClass();

        assert.throws(() => instance.throwError(), /test error/);
        assert.throws(() => instance.throwError(), /test error/);
        assert.throws(() => instance.throwError(), /test error/);

        assert.strictEqual(instance.callCount, 1);
    });
});

describe('runOncePerClass decorator', () => {
    it('should execute method only once per class', () => {
        class TestClass {
            callCount = 0;

            @runOncePerClass
            method() {
                this.callCount++;
                return 'result';
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();

        const result1 = instance1.method();
        const result2 = instance1.method();
        const result3 = instance2.method();

        assert.strictEqual(result1, 'result');
        assert.strictEqual(result2, 'result');
        assert.strictEqual(result3, 'result');

        assert.strictEqual(instance1.callCount, 1);
        assert.strictEqual(instance2.callCount, 0);
    });

    it('should share result across all instances', () => {
        class TestClass {
            @runOncePerClass
            getRandomNumber() {
                return Math.random();
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();
        const instance3 = new TestClass();

        const result1 = instance1.getRandomNumber();
        const result2 = instance2.getRandomNumber();
        const result3 = instance3.getRandomNumber();

        assert.strictEqual(result1, result2);
        assert.strictEqual(result2, result3);
    });

    it('should execute independently for different classes', () => {
        class TestClass1 {
            static counter = 0;

            @runOncePerClass
            method() {
                return ++TestClass1.counter;
            }
        }

        class TestClass2 {
            static counter = 0;

            @runOncePerClass
            method() {
                return ++TestClass2.counter;
            }
        }

        const instance1 = new TestClass1();
        const instance2 = new TestClass2();

        const result1 = instance1.method();
        const result2 = instance2.method();

        assert.strictEqual(result1, 1);
        assert.strictEqual(result2, 1);
        assert.strictEqual(TestClass1.counter, 1);
        assert.strictEqual(TestClass2.counter, 1);
    });

    it('should preserve this context', () => {
        class TestClass {
            value = 42;

            @runOncePerClass
            getValue() {
                return this.value;
            }
        }

        const instance = new TestClass();

        const result = instance.getValue();
        assert.strictEqual(result, 42);
    });

    it('should cache thrown errors', () => {
        class TestClass {
            callCount = 0;

            @runOncePerClass
            throwError() {
                this.callCount++;
                throw new Error('test error');
            }
        }

        const instance1 = new TestClass();
        const instance2 = new TestClass();

        assert.throws(() => instance1.throwError(), /test error/);
        assert.throws(() => instance1.throwError(), /test error/);
        assert.throws(() => instance2.throwError(), /test error/);

        assert.strictEqual(instance1.callCount, 1);
        assert.strictEqual(instance2.callCount, 0);
    });
});
