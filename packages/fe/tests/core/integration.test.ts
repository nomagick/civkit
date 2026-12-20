/**
 * Basic integration tests for CivComponent
 * These tests verify that the core framework pieces work together
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent } from '@civkit/fe';

describe('CivComponent Integration', () => {
    describe('basic instantiation', () => {
        it('should create component instance', () => {
            class TestComponent extends CivComponent {}

            const instance = new TestComponent();

            assert.ok(instance instanceof CivComponent);
            assert.ok(instance instanceof EventTarget);
        });

        it('should have unique serial numbers', () => {
            class TestComponent extends CivComponent {}

            const instance1 = new TestComponent();
            const instance2 = new TestComponent();

            assert.notStrictEqual(instance1.serial, instance2.serial);
            assert.strictEqual(typeof instance1.serial, 'number');
        });

        it('should have element property', () => {
            class TestComponent extends CivComponent {}

            const instance = new TestComponent();

            assert.ok('element' in instance);
        });
    });

    describe('static properties', () => {
        it('should have default mode', () => {
            assert.strictEqual(CivComponent.mode, 'auto');
        });

        it('should have components registry', () => {
            assert.notStrictEqual(CivComponent.components, undefined);
            assert.strictEqual(typeof CivComponent.components, 'object');
        });

        it('should have customElementRegistry', () => {
            assert.notStrictEqual(CivComponent.customElementRegistry, undefined);
        });

        it('should have expressionMap', () => {
            assert.ok(CivComponent.expressionMap instanceof Map);
        });

        it('should have elemTraitsLookup', () => {
            assert.ok(CivComponent.elemTraitsLookup instanceof Map);
        });
    });

    describe('inheritance', () => {
        it('should support class inheritance', () => {
            class BaseComponent extends CivComponent {
                baseMethod() {
                    return 'base';
                }
            }

            class DerivedComponent extends BaseComponent {
                derivedMethod() {
                    return 'derived';
                }
            }

            const instance = new DerivedComponent();

            assert.ok(instance instanceof DerivedComponent);
            assert.ok(instance instanceof BaseComponent);
            assert.ok(instance instanceof CivComponent);
            assert.strictEqual(instance.baseMethod(), 'base');
            assert.strictEqual(instance.derivedMethod(), 'derived');
        });
    });

    describe('EventTarget functionality', () => {
        it('should support event dispatching', () => {
            class TestComponent extends CivComponent {}

            const instance = new TestComponent();
            const listener = mock.fn();

            instance.addEventListener('test', listener);
            instance.dispatchEvent(new CustomEvent('test', { detail: ['data'] }));

            assert.strictEqual(listener.mock.callCount(), 1);
        });
    });
});
