/**
 * Basic integration tests for CivComponent
 * These tests verify that the core framework pieces work together
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, elementToComponentMap, html, identify, Reactive, ResolveComponents, Template } from '@civkit/fe';
import { componentFlagClass, detachEventName } from '@civkit/fe/protocol';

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
    describe('class and style bindings', () => {
        async function render(tpl: string, components: Record<string, typeof CivComponent> = {}) {
            class Host extends CivComponent { }
            Template(html([tpl] as unknown as TemplateStringsArray))(Host);
            ResolveComponents(components)(Host);
            const instance = new Host();
            document.body.append(instance.element);
            await settle(instance);

            return instance.element.shadowRoot ?? instance.element;
        }

        it('sets the class names of an array, not its indices', async () => {
            const p = (await render(`<div><p :class="['a', 'b']"></p></div>`)).querySelector('p')!;
            assert.deepStrictEqual([...p.classList], ['a', 'b']);
        });

        it('sets the declarations of an array as css text', async () => {
            const p = (await render(`<div><p :style="['color: red', 'display: none;']"></p></div>`)).querySelector('p')!;
            assert.strictEqual(p.style.color, 'red');
            assert.strictEqual(p.style.display, 'none');
        });

        it('sets :class and :style on the element of a child component, .prop on its instance', async () => {
            class Child extends CivComponent {
                label = '';
            }
            Template(html`<span>{{ label }}</span>`)(Child);
            const root = await render(`<div><Child :class="{ on: true }" :style="{ color: 'red' }" .label="'x'"></Child></div>`, { Child });
            const el = root.querySelector<HTMLElement>(`.${identify(Child)}`)!;
            assert.ok(el.classList.contains('on'), el.className);
            assert.strictEqual(el.style.color, 'red');
            assert.strictEqual((elementToComponentMap.get(el) as Child).label, 'x');
        });

        it('keeps the runtime\'s own classes when a string or an array replaces the class list', async () => {
            class Child extends CivComponent { }
            Template(html`<span>child</span>`)(Child);
            class Host extends CivComponent {
                cls: string | string[] = 'x';
            }
            Reactive(Host.prototype, 'cls');
            Template(html`<div><Child :class="cls"></Child></div>`)(Host);
            ResolveComponents({ Child })(Host);
            const host = new Host();
            document.body.append(host.element);
            await settle(host);
            const root = host.element.shadowRoot ?? host.element;
            const el = root.querySelector<HTMLElement>(`.${identify(Child)}`)!;
            assert.ok(el, 'the child keeps its class');
            assert.ok(el.classList.contains('x'), el.className);

            host.cls = ['y', 'z'];
            await settle(host);
            assert.deepStrictEqual([...el.classList].filter((cls) => !cls.startsWith('__civ_')).sort(), [identify(Child), 'y', 'z'].sort());
            assert.ok(el.classList.contains(componentFlagClass), el.className);
        });
    });
});
