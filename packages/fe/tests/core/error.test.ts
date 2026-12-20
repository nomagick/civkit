import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivFeError } from '@civkit/fe/error';
import { DomMaintenanceTaskType, DomConstructionTaskType } from '@civkit/fe/dom';

describe('CivFeError', () => {
    describe('constructor', () => {
        it('should create error with message', () => {
            const error = new CivFeError('test error');

            assert.ok(error instanceof Error);
            assert.ok(error instanceof CivFeError);
            assert.strictEqual(error.message, 'test error');
        });

        it('should support cause option', () => {
            const cause = new Error('original error');
            const error = new CivFeError('wrapped error', { cause });

            assert.strictEqual(error.cause, cause);
        });
    });

    describe('from', () => {
        it('should return same instance if already CivFeError', () => {
            const original = new CivFeError('original');
            const result = CivFeError.from(original);

            assert.strictEqual(result, original);
        });

        it('should wrap Error instance', () => {
            const original = new Error('original error');
            const result = CivFeError.from(original);

            assert.ok(result instanceof CivFeError);
            assert.strictEqual(result.message, 'original error');
            assert.strictEqual(result.cause, original);
        });

        it('should wrap string error', () => {
            const result = CivFeError.from('string error');

            assert.ok(result instanceof CivFeError);
            assert.strictEqual(result.message, 'string error');
        });

        it('should wrap non-Error objects', () => {
            const result = CivFeError.from({ custom: 'error' });

            assert.ok(result instanceof CivFeError);
            assert.ok(result.message.includes('object'));
        });

        it('should include task type in message for maintenance task', () => {
            const task = {
                type: DomMaintenanceTaskType.ATTR_SYNC,
            } as any;
            const original = new Error('task failed');

            const result = CivFeError.from(original, task);

            assert.ok(result.message.includes('[DOM Maintenance:'));
            assert.ok(result.message.includes('attrSync'));
            assert.ok(result.message.includes('task failed'));
            assert.strictEqual(result.task, task);
        });

        it('should include task type in message for construction task', () => {
            const task = {
                type: DomConstructionTaskType.SET_ATTR,
            } as any;
            const original = new Error('construction failed');

            const result = CivFeError.from(original, task);

            assert.ok(result.message.includes('[DOM Construction:'));
            assert.ok(result.message.includes('setAttr'));
            assert.ok(result.message.includes('construction failed'));
            assert.strictEqual(result.task, task);
        });

        it('should handle string error with task', () => {
            const task = {
                type: DomMaintenanceTaskType.PROP_SYNC,
            } as any;

            const result = CivFeError.from('string error', task);

            assert.ok(result.message.includes('[DOM Maintenance:'));
            assert.ok(result.message.includes('string error'));
            assert.strictEqual(result.task, task);
        });

        it('should handle unknown task type', () => {
            const task = {
                type: 'UnknownType',
            } as any;
            const original = new Error('error');

            const result = CivFeError.from(original, task);

            assert.ok(result.message.includes('[DOM Unknown:'));
        });
    });

    describe('task property', () => {
        it('should store task reference', () => {
            const task = {
                type: DomMaintenanceTaskType.MODEL_SYNC,
                expr: 'test.value',
            } as any;

            const error = CivFeError.from(new Error('test'), task);

            assert.strictEqual(error.task, task);
            assert.strictEqual(error.task?.type, DomMaintenanceTaskType.MODEL_SYNC);
        });

        it('should be undefined when no task provided', () => {
            const error = CivFeError.from(new Error('test'));

            assert.strictEqual(error.task, undefined);
        });
    });

    describe('stack trace', () => {
        it('should have stack trace', () => {
            const error = new CivFeError('test');

            assert.notStrictEqual(error.stack, undefined);
            assert.strictEqual(typeof error.stack, 'string');
        });

        it('should capture stack trace when wrapping', () => {
            const original = new Error('original');
            const wrapped = CivFeError.from(original);

            assert.notStrictEqual(wrapped.stack, undefined);
        });
    });
});
