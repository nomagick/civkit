import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { patchRetry } from '@civkit/fe';

async function runAllTimersAsync(steps: number = 10): Promise<void> {
    for (let i = 0; i < steps; i++) {
        await Promise.resolve();
        mock.timers.runAll();
        await Promise.resolve();
    }
}

describe('patchRetry', () => {
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    });

    afterEach(() => {
        mock.timers.reset();
    });

    it('should succeed on first try if function succeeds', async () => {
        const fn = mock.fn(async () => 'success');
        const wrappedFn = patchRetry(fn, 3, 100);

        const promise = wrappedFn();
        mock.timers.runAll();
        const result = await promise;

        assert.strictEqual(result, 'success');
        assert.strictEqual(fn.mock.callCount(), 1);
    });

    it('should retry on failure', async () => {
        let attempt = 0;
        const fn = mock.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('fail 1');
            if (attempt === 2) throw new Error('fail 2');
            return 'success';
        });
        const wrappedFn = patchRetry(fn, 3, 100);

        const promise = wrappedFn();
        await runAllTimersAsync();
        const result = await promise;

        assert.strictEqual(result, 'success');
        assert.strictEqual(fn.mock.callCount(), 3);
    });

    it('should reject after max attempts', async () => {
        const fn = mock.fn(async () => {
            throw new Error('persistent failure');
        });
        const wrappedFn = patchRetry(fn, 3, 100);

        const promise = wrappedFn();
        const check = assert.rejects(promise, /persistent failure/);
        await runAllTimersAsync();
        await check;

        assert.strictEqual(fn.mock.callCount(), 3);
    });

    it('should respect delay between retries', async () => {
        let attempt = 0;
        const fn = mock.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('fail');
            return 'success';
        });
        const wrappedFn = patchRetry(fn, 3, 500);

        const promise = wrappedFn();
        await Promise.resolve();

        assert.strictEqual(fn.mock.callCount(), 1);

        mock.timers.tick(500);
        await Promise.resolve();

        assert.strictEqual(fn.mock.callCount(), 2);

        const result = await promise;
        assert.strictEqual(result, 'success');
    });

    it('should pass arguments to function', async () => {
        const fn = mock.fn(async (..._args: any[]) => 'success');
        const wrappedFn = patchRetry(fn, 3, 0);

        const promise = wrappedFn('arg1', 42, { key: 'value' });
        mock.timers.runAll();
        await promise;

        assert.deepStrictEqual(fn.mock.calls[0].arguments, ['arg1', 42, { key: 'value' }]);
    });

    it('should use specified maxAttempts', async () => {
        const fn = mock.fn(async () => {
            throw new Error('fail');
        });
        const wrappedFn = patchRetry(fn, 3, 100);

        const promise = wrappedFn();
        const check = assert.rejects(promise, /fail/);
        await runAllTimersAsync();
        await check;

        assert.strictEqual(fn.mock.callCount(), 3);
    });

    it('should use specified delay', async () => {
        let attempt = 0;
        const fn = mock.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('fail');
            return 'success';
        });
        const wrappedFn = patchRetry(fn, 2, 1000);

        const promise = wrappedFn();
        await Promise.resolve();

        assert.strictEqual(fn.mock.callCount(), 1);

        mock.timers.tick(999);
        await Promise.resolve();
        assert.strictEqual(fn.mock.callCount(), 1);

        mock.timers.tick(1);
        await Promise.resolve();
        assert.strictEqual(fn.mock.callCount(), 2);

        await promise;
    });

    it('should handle synchronous functions', async () => {
        let attempt = 0;
        const fn = mock.fn(() => {
            attempt++;
            if (attempt === 1) throw new Error('fail');
            return 'success';
        });
        const wrappedFn = patchRetry(fn, 3, 100);

        const promise = wrappedFn();
        await runAllTimersAsync();
        const result = await promise;

        assert.strictEqual(result, 'success');
        assert.strictEqual(fn.mock.callCount(), 2);
    });
});
