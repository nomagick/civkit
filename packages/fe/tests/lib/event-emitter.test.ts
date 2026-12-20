import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, mixinEventEmitter } from '@civkit/fe';

describe('EventEmitter', () => {
    let emitter: EventEmitter;

    beforeEach(() => {
        emitter = new EventEmitter();
    });

    describe('on/addListener', () => {
        it('should add event listener', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.emit('test', 'arg1', 'arg2');

            assert.strictEqual(listener.mock.callCount(), 1);
            assert.deepStrictEqual(listener.mock.calls[0].arguments, ['arg1', 'arg2']);
        });

        it('should support addListener alias', () => {
            const listener = mock.fn();

            emitter.addListener('test', listener);
            emitter.emit('test', 'data');

            assert.deepStrictEqual(listener.mock.calls[0].arguments, ['data']);
        });

        it('should add multiple listeners for same event', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();

            emitter.on('test', listener1);
            emitter.on('test', listener2);
            emitter.emit('test', 'value');

            assert.deepStrictEqual(listener1.mock.calls[0].arguments, ['value']);
            assert.deepStrictEqual(listener2.mock.calls[0].arguments, ['value']);
        });

        it('should allow same listener to be added multiple times', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.on('test', listener);
            emitter.emit('test');

            assert.strictEqual(listener.mock.callCount(), 2);
        });

        it('should return this for chaining', () => {
            const listener = mock.fn();

            const result = emitter.on('test', listener);

            assert.strictEqual(result, emitter);
        });

        it('should only trigger on correct target', () => {
            const emitter2 = new EventEmitter();
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter2.emit('test', 'data');

            assert.strictEqual(listener.mock.callCount(), 0);

            emitter.emit('test', 'data');
            assert.strictEqual(listener.mock.callCount(), 1);
        });
    });

    describe('off/removeListener', () => {
        it('should remove event listener', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.off('test', listener);
            emitter.emit('test');

            assert.strictEqual(listener.mock.callCount(), 0);
        });

        it('should support removeListener alias', () => {
            const listener = mock.fn();

            emitter.addListener('test', listener);
            emitter.removeListener('test', listener);
            emitter.emit('test');

            assert.strictEqual(listener.mock.callCount(), 0);
        });

        it('should remove only one listener when added multiple times', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.on('test', listener);
            emitter.off('test', listener);
            emitter.emit('test');

            assert.strictEqual(listener.mock.callCount(), 1);
        });

        it('should not affect other listeners', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();

            emitter.on('test', listener1);
            emitter.on('test', listener2);
            emitter.off('test', listener1);
            emitter.emit('test');

            assert.strictEqual(listener1.mock.callCount(), 0);
            assert.strictEqual(listener2.mock.callCount(), 1);
        });

        it('should handle removing non-existent listener gracefully', () => {
            const listener = mock.fn();

            assert.doesNotThrow(() => {
                emitter.off('test', listener);
            });
        });

        it('should return this for chaining', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            const result = emitter.off('test', listener);

            assert.strictEqual(result, emitter);
        });
    });

    describe('emit', () => {
        it('should emit event with no arguments', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            const result = emitter.emit('test');

            assert.deepStrictEqual(listener.mock.calls[0].arguments, []);
            assert.strictEqual(result, true);
        });

        it('should emit event with single argument', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.emit('test', 'arg');

            assert.deepStrictEqual(listener.mock.calls[0].arguments, ['arg']);
        });

        it('should emit event with multiple arguments', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.emit('test', 1, 'two', { three: 3 });

            assert.deepStrictEqual(listener.mock.calls[0].arguments, [1, 'two', { three: 3 }]);
        });

        it('should emit to all registered listeners', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();
            const listener3 = mock.fn();

            emitter.on('test', listener1);
            emitter.on('test', listener2);
            emitter.on('test', listener3);
            emitter.emit('test', 'data');

            assert.deepStrictEqual(listener1.mock.calls[0].arguments, ['data']);
            assert.deepStrictEqual(listener2.mock.calls[0].arguments, ['data']);
            assert.deepStrictEqual(listener3.mock.calls[0].arguments, ['data']);
        });
    });

    describe('once', () => {
        it('should execute listener only once', () => {
            const listener = mock.fn();

            emitter.once('test', listener);
            emitter.emit('test');
            emitter.emit('test');
            emitter.emit('test');

            assert.strictEqual(listener.mock.callCount(), 1);
        });

        it('should pass arguments to listener', () => {
            const listener = mock.fn();

            emitter.once('test', listener);
            emitter.emit('test', 'arg1', 'arg2');

            assert.deepStrictEqual(listener.mock.calls[0].arguments, ['arg1', 'arg2']);
        });

        it('should preserve this context', () => {
            let capturedThis: unknown;
            const listener = mock.fn(function (this: EventEmitter) {
                capturedThis = this;
            });

            emitter.once('test', listener);
            emitter.emit('test');
            assert.strictEqual(capturedThis, emitter);
        });

        it('should return this for chaining', () => {
            const listener = mock.fn();

            const result = emitter.once('test', listener);

            assert.strictEqual(result, emitter);
        });

        it('should automatically remove itself after execution', () => {
            const listener = mock.fn();

            emitter.once('test', listener);
            assert.strictEqual(emitter.listenerCount('test'), 1);

            emitter.emit('test');
            assert.strictEqual(emitter.listenerCount('test'), 0);
        });
    });

    describe('removeAllListeners', () => {
        it('should remove all listeners for specific event', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();

            emitter.on('test', listener1);
            emitter.on('test', listener2);
            emitter.removeAllListeners('test');
            emitter.emit('test');

            assert.strictEqual(listener1.mock.callCount(), 0);
            assert.strictEqual(listener2.mock.callCount(), 0);
        });

        it('should remove all listeners for all events when no event specified', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();

            emitter.on('event1', listener1);
            emitter.on('event2', listener2);
            emitter.removeAllListeners();

            emitter.emit('event1');
            emitter.emit('event2');

            assert.strictEqual(listener1.mock.callCount(), 0);
            assert.strictEqual(listener2.mock.callCount(), 0);
        });

        it('should not affect other events when removing specific event', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();

            emitter.on('event1', listener1);
            emitter.on('event2', listener2);
            emitter.removeAllListeners('event1');

            emitter.emit('event1');
            emitter.emit('event2');

            assert.strictEqual(listener1.mock.callCount(), 0);
            assert.strictEqual(listener2.mock.callCount(), 1);
        });

        it('should handle removing non-existent event gracefully', () => {
            assert.doesNotThrow(() => {
                emitter.removeAllListeners('nonexistent');
            });
        });

        it('should return this for chaining', () => {
            const result = emitter.removeAllListeners();

            assert.strictEqual(result, emitter);
        });
    });

    describe('listenerCount', () => {
        it('should return 0 for event with no listeners', () => {
            assert.strictEqual(emitter.listenerCount('test'), 0);
        });

        it('should return correct count for single listener', () => {
            const listener = mock.fn();

            emitter.on('test', listener);

            assert.strictEqual(emitter.listenerCount('test'), 1);
        });

        it('should return correct count for multiple listeners', () => {
            const listener1 = mock.fn();
            const listener2 = mock.fn();
            const listener3 = mock.fn();

            emitter.on('test', listener1);
            emitter.on('test', listener2);
            emitter.on('test', listener3);

            assert.strictEqual(emitter.listenerCount('test'), 3);
        });

        it('should count same listener added multiple times', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.on('test', listener);

            assert.strictEqual(emitter.listenerCount('test'), 2);
        });

        it('should update count after removing listener', () => {
            const listener = mock.fn();

            emitter.on('test', listener);
            emitter.on('test', listener);
            assert.strictEqual(emitter.listenerCount('test'), 2);

            emitter.off('test', listener);
            assert.strictEqual(emitter.listenerCount('test'), 1);
        });
    });
});

describe('mixinEventEmitter', () => {
    it('should mixin EventEmitter functionality into base class', () => {
        class Base extends EventTarget {
            value = 42;
        }

        const Mixed = mixinEventEmitter(Base);
        const instance = new Mixed();

        assert.ok('on' in instance);
        assert.ok('off' in instance);
        assert.ok('emit' in instance);
        assert.ok('once' in instance);
        assert.strictEqual(instance.value, 42);
    });

    it('should work with custom base class', () => {
        class CustomTarget extends EventTarget {
            customMethod() {
                return 'custom';
            }
        }

        const Mixed = mixinEventEmitter(CustomTarget);
        const instance = new Mixed() as CustomTarget & EventEmitter;

        const listener = mock.fn();
        instance.on('test', listener);
        instance.emit('test', 'data');

        assert.deepStrictEqual(listener.mock.calls[0].arguments, ['data']);
        assert.strictEqual(instance.customMethod(), 'custom');
    });

    it('should set descriptive class name', () => {
        class MyTarget extends EventTarget {}

        const Mixed = mixinEventEmitter(MyTarget);

        assert.strictEqual(Mixed.name, 'EventEmittingMyTarget');
    });
});
