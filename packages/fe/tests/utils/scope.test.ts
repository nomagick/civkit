import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveScope, SCOPE_PROBE, SCOPE_WRITE } from '@civkit/fe/scope';
import { CivComponent } from '@civkit/fe';
import { Reactive } from '@civkit/fe';
import { ReactiveKit } from '@civkit/fe';

describe('resolveScope', () => {
    describe('multi-level localNs inheritance', () => {
        it('resolves across multi-level null-proto chains and falls through to component', () => {
            const comp = { a: 'comp-a', b: 'comp-b', c: 'comp-c', d: 'comp-d' };
            const ns1 = Object.create(null);
            ns1.a = 'ns1-a';
            ns1.b = 'ns1-b';

            const ns2 = Object.create(ns1);
            ns2.b = 'ns2-b';
            ns2.c = 'ns2-c';

            const ns3 = Object.create(ns2);
            ns3.$event = { type: 'click' };

            assert.strictEqual(resolveScope(comp, ns3, 'a'), ns3);
            assert.strictEqual(resolveScope(comp, ns3, 'a').a, 'ns1-a');
            assert.strictEqual(resolveScope(comp, ns3, 'b').b, 'ns2-b');
            assert.strictEqual(resolveScope(comp, ns3, 'c').c, 'ns2-c');
            assert.deepStrictEqual(resolveScope(comp, ns3, '$event').$event, { type: 'click' });
            assert.strictEqual(resolveScope(comp, ns3, 'd'), comp);
            assert.strictEqual(resolveScope(comp, ns3, 'd').d, 'comp-d');

            resolveScope(comp, ns3, 'd').d = 'updated-d';
            assert.strictEqual(comp.d, 'updated-d');
        });

        it('does not let Object.prototype on a plain localNs shadow component properties', () => {
            class CustomComp {
                toString() {
                    return 'CustomComp#toString';
                }
                valueOf() {
                    return 42;
                }
            }
            const comp = new CustomComp();
            const plainNs = { item: 'hello' };
            const childNs = Object.create(plainNs);
            childNs.idx = 0;

            assert.strictEqual(resolveScope(comp, childNs, 'item').item, 'hello');
            assert.strictEqual(resolveScope(comp, childNs, 'idx').idx, 0);
            assert.strictEqual(resolveScope(comp, childNs, 'toString'), comp);
            assert.strictEqual(resolveScope(comp, childNs, 'toString').toString(), 'CustomComp#toString');
            assert.strictEqual(resolveScope(comp, childNs, 'valueOf').valueOf(), 42);
            assert.strictEqual(resolveScope(comp, childNs, 'constructor').constructor, CustomComp);
        });

        it('invokes getters and setters on ancestor localNs objects with localNs as receiver', () => {
            const comp = { x: 'comp' };
            let backed = 10;
            const ns1 = Object.create(null);
            Object.defineProperty(ns1, 'val', {
                enumerable: true,
                configurable: true,
                get() {
                    return backed + (this.offset || 0);
                },
                set(v: number) {
                    backed = v;
                },
            });
            const ns2 = Object.create(ns1);
            ns2.offset = 5;

            assert.strictEqual(resolveScope(comp, ns2, 'val').val, 15);
            resolveScope(comp, ns2, 'val').val = 20;
            assert.strictEqual(backed, 20);
            assert.strictEqual(resolveScope(comp, ns2, 'val').val, 25);
        });
    });

    describe('multi-level component inheritance, reactivity, private fields, and DOM receivers', () => {
        it('resolves inherited @Reactive fields, getters, methods, and #private fields across 3+ levels', () => {
            class BaseComp extends CivComponent {
                #secret = 'base-secret';

                @Reactive
                count = 1;

                get secret(): string {
                    return this.#secret;
                }

                bump(n: number) {
                    this.count += n;
                    return this.count;
                }
            }

            class MidComp extends BaseComp {
                @Reactive
                label = 'mid';

                get doubled() {
                    return this.count * 2;
                }
            }

            class LeafComp extends MidComp {
                describe() {
                    return `${this.label}:${this.count}:${this.secret}`;
                }
            }

            const leaf = new LeafComp();

            assert.strictEqual(resolveScope(leaf, null, 'count').count, 1);
            assert.strictEqual(resolveScope(leaf, null, 'doubled').doubled, 2);
            assert.strictEqual(resolveScope(leaf, null, 'secret').secret, 'base-secret');

            assert.strictEqual(resolveScope(leaf, null, 'bump').bump, leaf.bump);
            assert.strictEqual(resolveScope(leaf, null, 'describe').describe(), 'mid:1:base-secret');
            assert.strictEqual(resolveScope(leaf, null, 'bump').bump(4), 5);
            assert.strictEqual(leaf.count, 5);
            assert.strictEqual(resolveScope(leaf, null, 'doubled').doubled, 10);

            const changes: unknown[] = [];
            leaf.watch('count', (nv, ov) => changes.push([nv, ov]));
            resolveScope(leaf, null, 'count').count = 9;
            assert.strictEqual(leaf.count, 9);
            assert.deepStrictEqual(changes, [[9, 5]]);
        });

        it('preserves native DOM receiver on CivComponent.customElement() and handles per-level Symbol.unscopables', () => {
            const origGetName = (customElements as any).getName;
            const nameMap = new Map<CustomElementConstructor, string>();
            if (typeof origGetName !== 'function') {
                (customElements as any).getName = (ctor: CustomElementConstructor) => nameMap.get(ctor) ?? null;
            }
            try {
                class CustomBtn extends CivComponent.customElement(HTMLElement) {
                    static override mode = 'shadow';
                    removedItems: string[] = [];

                    override remove(item?: string) {
                        if (item) {
                            this.removedItems.push(item);
                        }
                    }
                }
                const tag = `civ-scope-btn-${Date.now()}`;
                customElements.define(tag, CustomBtn);
                nameMap.set(CustomBtn, tag);
                const el = document.createElement(tag) as CustomBtn;
                el.title = 'hello-title';
                el.id = 'btn-1';

                assert.strictEqual(resolveScope(el, null, 'title').title, 'hello-title');
                assert.strictEqual(resolveScope(el, null, 'id').id, 'btn-1');
                resolveScope(el, null, 'title').title = 'new-title';
                assert.strictEqual(el.title, 'new-title');

                assert.strictEqual(resolveScope(el, null, 'remove'), el);
                resolveScope(el, null, 'remove').remove('alpha');
                assert.deepStrictEqual(el.removedItems, ['alpha']);

                assert.throws(() => resolveScope(el, null, 'prepend'), ReferenceError);
                assert.strictEqual(resolveScope(el, null, 'prepend', SCOPE_PROBE).prepend, undefined);
            } finally {
                if (typeof origGetName !== 'function') {
                    delete (customElements as any).getName;
                }
            }
        });

        it('honors explicit Symbol.unscopables on a subclass hiding an inherited prototype property', () => {
            class Base {
                get hiddenProp() {
                    return 'from-base';
                }
            }
            class Sub extends Base {
                visibleProp = 'from-sub';
            }
            (Sub.prototype as any)[Symbol.unscopables] = { hiddenProp: true };

            const sub = new Sub();
            assert.strictEqual(resolveScope(sub, null, 'visibleProp').visibleProp, 'from-sub');
            assert.throws(() => resolveScope(sub, null, 'hiddenProp'), ReferenceError);
            assert.strictEqual(resolveScope(sub, null, 'hiddenProp', SCOPE_PROBE).hiddenProp, undefined);
        });
    });

    describe('proxies in ns chain, globals, and constructors', () => {
        it('supports ReactiveKit proxy and virtual-has proxy in ns chain', () => {
            const rk = new ReactiveKit({ title: 'reactive-title' });
            const childNs = Object.create(rk.proxy);
            childNs.local = 123;

            const comp = { fallback: 'ok' };
            assert.strictEqual(resolveScope(comp, childNs, 'title').title, 'reactive-title');
            assert.strictEqual(resolveScope(comp, childNs, 'local').local, 123);
            assert.strictEqual(resolveScope(comp, childNs, 'fallback').fallback, 'ok');

            const virtualNs = new Proxy(Object.create(null), {
                has(_t, p) {
                    return p === 'dynamicKey';
                },
                get(_t, p) {
                    return p === 'dynamicKey' ? 'virtual-val' : undefined;
                },
            });
            assert.strictEqual(resolveScope(comp, virtualNs, 'dynamicKey').dynamicKey, 'virtual-val');
            assert.strictEqual(resolveScope(comp, virtualNs, 'fallback').fallback, 'ok');
        });

        it('resolves globals to globalThis and preserves constructors & static methods', () => {
            class HelperClass {
                static tag = 'helper';
                value: number;
                constructor(v: number) {
                    this.value = v;
                }
            }
            const comp = { HelperClass };

            assert.strictEqual(resolveScope(comp, null, 'Object'), globalThis);
            assert.deepStrictEqual(resolveScope(comp, null, 'Object').Object.keys({ a: 1, b: 2 }), ['a', 'b']);
            assert.strictEqual(resolveScope(comp, null, 'Array').Array.isArray([1, 2]), true);
            assert.strictEqual(resolveScope(comp, null, 'JSON').JSON.stringify({ x: 1 }), '{"x":1}');
            assert.strictEqual(resolveScope(comp, null, 'Math').Math.max(3, 9), 9);
            assert.strictEqual(resolveScope(comp, null, 'setTimeout'), globalThis);
            assert.strictEqual(resolveScope(comp, null, 'undefined').undefined, undefined);
            assert.throws(() => resolveScope(comp, null, 'nonExistent'), /nonExistent is not defined/);
            assert.strictEqual(resolveScope(comp, null, 'nonExistent', SCOPE_PROBE).nonExistent, undefined);
            assert.strictEqual(resolveScope(comp, null, 'nonExistent', SCOPE_WRITE), globalThis);

            const H = resolveScope(comp, null, 'HelperClass').HelperClass as typeof HelperClass;
            assert.strictEqual(H, HelperClass);
            assert.strictEqual(H.tag, 'helper');
            assert.strictEqual(new H(5).value, 5);
        });
    });
});
