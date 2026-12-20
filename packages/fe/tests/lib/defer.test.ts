import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Defer, TimedDefer, TimeoutError } from '@civkit/fe';

describe('Defer', () => {
    it('should create a deferred promise', () => {
        const deferred = Defer<string>();

        assert.ok('promise' in deferred);
        assert.ok('resolve' in deferred);
        assert.ok('reject' in deferred);
        assert.ok(deferred.promise instanceof Promise);
    });

    it('should resolve with provided value', async () => {
        const deferred = Defer<string>();
        const testValue = 'test value';

        deferred.resolve(testValue);

        const result = await deferred.promise;
        assert.strictEqual(result, testValue);
    });

    it('should resolve with promise', async () => {
        const deferred = Defer<number>();
        const innerPromise = Promise.resolve(42);

        deferred.resolve(innerPromise);

        const result = await deferred.promise;
        assert.strictEqual(result, 42);
    });

    it('should reject with error', async () => {
        const deferred = Defer<string>();
        const testError = new Error('test error');

        deferred.reject(testError);

        await assert.rejects(deferred.promise, /test error/);
    });

    it('should be frozen and immutable', () => {
        const deferred = Defer();

        assert.strictEqual(Object.isFrozen(deferred), true);
        assert.throws(() => {
            (deferred as any).newProperty = 'value';
        });
    });
});

describe('TimedDefer', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    });

    afterEach(() => {
        mock.timers.reset();
    });

    it('should create a timed deferred promise with default timeout', () => {
        const deferred = TimedDefer<string>();

        assert.ok('promise' in deferred);
        assert.ok('resolve' in deferred);
        assert.ok('reject' in deferred);
        deferred.resolve('cleanup');
    });

    it('should resolve before timeout', async () => {
        const deferred = TimedDefer<string>(1000);
        const testValue = 'success';

        deferred.resolve(testValue);

        const result = await deferred.promise;
        assert.strictEqual(result, testValue);
    });

    it('should timeout after specified duration', async () => {
        const deferred = TimedDefer<string>(1000);

        mock.timers.tick(1001);

        await assert.rejects(deferred.promise, (err: any) => {
            assert.ok(err instanceof TimeoutError);
            assert.strictEqual(err.message, 'Timed out after 1000ms.');
            return true;
        });
    });

    it('should have ETIMEDOUT code on timeout error', async () => {
        const deferred = TimedDefer<string>(500);

        mock.timers.tick(501);

        await assert.rejects(deferred.promise, (err: any) => {
            assert.ok(err instanceof TimeoutError);
            assert.strictEqual(err.code, 'ETIMEDOUT');
            return true;
        });
    });

    it('should clear timeout when resolved', async () => {
        const deferred = TimedDefer<number>(1000);

        mock.timers.tick(500);
        deferred.resolve(42);

        const result = await deferred.promise;
        assert.strictEqual(result, 42);

        mock.timers.tick(600);
    });

    it('should clear timeout when rejected', async () => {
        const deferred = TimedDefer<number>(1000);
        const customError = new Error('custom error');

        mock.timers.tick(500);
        deferred.reject(customError);

        await assert.rejects(deferred.promise, /custom error/);

        mock.timers.tick(600);
    });

    it('should use default timeout of 5000ms', async () => {
        const deferred = TimedDefer<string>();

        mock.timers.tick(4999);
        mock.timers.tick(2);

        await assert.rejects(deferred.promise, /Timed out after 5000ms\./);
    });

    it('should be frozen and immutable', () => {
        const deferred = TimedDefer();

        assert.strictEqual(Object.isFrozen(deferred), true);
        deferred.resolve('cleanup');
    });
});

describe('TimeoutError', () => {
    it('should be an instance of Error', () => {
        const error = new TimeoutError('timeout');

        assert.ok(error instanceof Error);
        assert.ok(error instanceof TimeoutError);
    });

    it('should have ETIMEDOUT code', () => {
        const error = new TimeoutError('timeout');

        assert.strictEqual(error.code, 'ETIMEDOUT');
    });

    it('should have correct message', () => {
        const message = 'Custom timeout message';
        const error = new TimeoutError(message);

        assert.strictEqual(error.message, message);
    });
});
