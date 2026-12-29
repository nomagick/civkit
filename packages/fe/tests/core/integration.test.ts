/**
 * Basic integration tests for CivComponent
 * These tests verify that the core framework pieces work together
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, html, Reactive, Template } from '@civkit/fe';
import { detachEventName } from '@civkit/fe/protocol';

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

    describe('conditional groups', () => {
        /**
         * Waits until `instance` has rendered: its tasks are digested on the next tick, and built on the frame after.
         * Each round waits the same way, queued behind the component's own tick and frame, and rounds go on while a
         * construction left more work queued. A fixed timeout could run out before a busy event loop got through it.
         */
        async function settle(instance: CivComponent) {
            const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
            do {
                await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
            } while (internals._pendingConstructions.size || internals._nextFrameRecept);
        }
        /** Renders a component whose template is `tpl`, with a reactive `count`. */
        async function render(tpl: string, count: number) {
            class Conditional extends CivComponent {
                count = count;
            }
            Reactive(Conditional.prototype, 'count');
            Template(html([tpl] as unknown as TemplateStringsArray))(Conditional);
            const host = document.createElement('div');
            document.body.append(host);
            const instance = new Conditional();
            instance.replaceElement(host);
            await settle(instance);

            return {
                instance,
                text: () => (instance.element.shadowRoot ?? instance.element).textContent?.trim(),
            };
        }
        const IF_ELIF_ELSE = '<div><p *if="count > 1">many</p><p *elif="count === 1">one</p><p *else>none</p></div>';

        it('shows the first branch whose expression holds', async () => {
            assert.strictEqual((await render(IF_ELIF_ELSE, 2)).text(), 'many');
            assert.strictEqual((await render(IF_ELIF_ELSE, 1)).text(), 'one');
        });

        it('shows the *else branch when nothing before it holds', async () => {
            assert.strictEqual((await render(IF_ELIF_ELSE, 0)).text(), 'none');
            assert.strictEqual((await render('<div><p *if="false">a</p><p *else>b</p></div>', 0)).text(), 'b');
        });

        it('treats an empty expression as false, not as *else', async () => {
            assert.strictEqual((await render('<div><p *if="">a</p><p *else>b</p></div>', 0)).text(), 'b');
            assert.strictEqual((await render('<div><p *if="false">a</p><p *elif="">b</p></div>', 0)).text(), '');
        });

        it('switches branches while the component is not in the document yet', async () => {
            class Detached extends CivComponent {
                count = 2;
            }
            Reactive(Detached.prototype, 'count');
            Template(html([IF_ELIF_ELSE] as unknown as TemplateStringsArray))(Detached);
            const instance = new Detached();
            const text = () => (instance.element.shadowRoot ?? instance.element).textContent?.trim();
            await settle(instance);
            assert.strictEqual(instance.element.isConnected, false);
            assert.strictEqual(text(), 'many');

            const detached: EventTarget[] = [];
            instance.element.shadowRoot?.addEventListener(detachEventName, (e) => detached.push(e.target!));
            instance.element.addEventListener(detachEventName, (e) => detached.push(e.target!));

            instance.count = 0;
            await settle(instance);
            assert.strictEqual(text(), 'none');
            // Never attached, so not notified of leaving either.
            assert.deepStrictEqual(detached, []);
        });

        it('notifies a branch of its leaving once the component is in the document', async () => {
            const { instance, text } = await render(IF_ELIF_ELSE, 2);
            const root = instance.element.shadowRoot ?? instance.element;
            const detached: string[] = [];
            root.addEventListener(detachEventName, (e) => detached.push((e.target as Element).textContent!));

            (instance as unknown as { count: number; }).count = 0;
            await settle(instance);
            assert.strictEqual(text(), 'none');
            assert.deepStrictEqual(detached, ['many']);
        });

        it('switches branches when the state changes', async () => {
            const { instance, text } = await render(IF_ELIF_ELSE, 2);
            (instance as unknown as { count: number; }).count = 0;
            await settle(instance);
            assert.strictEqual(text(), 'none');
        });
    });
});
