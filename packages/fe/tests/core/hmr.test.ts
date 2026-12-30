import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, elementToComponentMap, html, identify, Reactive, ResolveComponents, Template } from '@civkit/fe';
import { acceptHotModule, type HotModule } from '@civkit/fe/hmr';
import { RouteRegistry } from '@civkit/fe/route-registry';

/** A module's hot API, as the bundler gives it to one run of the module. */
class FakeHot implements HotModule {
    data?: Record<string, unknown>;
    accepted = false;
    invalidated = false;
    protected _disposers: ((data: Record<string, unknown>) => void)[] = [];

    accept() {
        this.accepted = true;
    }
    dispose(callback: (data: Record<string, unknown>) => void) {
        this._disposers.push(callback);
    }
    invalidate() {
        this.invalidated = true;
    }

    /** The hot API of the module's next run. */
    next() {
        const data: Record<string, unknown> = {};
        for (const dispose of this._disposers) {
            dispose(data);
        }
        const hot = new FakeHot();
        hot.data = data;

        return hot;
    }
}

/** Waits until `instance` has rendered: tasks are digested on the next tick, and built on the frame after. */
async function settle(instance: CivComponent) {
    const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
    do {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    } while (internals._pendingConstructions.size || internals._nextFrameRecept);
}

/** Mounts a component in a wrapper of its own, which keeps the component's root as its child. */
async function mount<T extends CivComponent>(cls: new () => T) {
    const wrapper = document.createElement('div');
    const host = document.createElement('div');
    wrapper.append(host);
    document.body.append(wrapper);
    const instance = new cls();
    instance.replaceElement(host);
    await settle(instance);

    return { instance, wrapper };
}

function componentOf<T extends CivComponent>(el: Element | null | undefined): T {
    return elementToComponentMap.get(el!) as T;
}

function isDisposed(instance: CivComponent) {
    return (instance as unknown as { _signal: AbortSignal; })._signal.aborted;
}

describe('hot module replacement', () => {
    it('remounts live instances: the constructor runs again and reactive state carries over', async () => {
        const calls: string[] = [];
        class Counter extends CivComponent {
            count = 0;
            inc() {
                this.count++;
            }
            connectedCallback() {
                calls.push('connected v1');
            }
            disconnectedCallback() {
                calls.push('disconnected v1');
            }
        }
        Reactive(Counter.prototype, 'count');
        Template(html`<p @click="inc">count: {{ count }}</p>`)(Counter);
        const hot = new FakeHot();
        acceptHotModule(hot, { Counter });
        assert.ok(hot.accepted);

        const { instance, wrapper } = await mount(Counter);
        instance.count = 5;
        await settle(instance);
        assert.strictEqual(wrapper.textContent, 'count: 5');
        calls.length = 0;

        const CounterV1 = Counter;
        {
            class Counter extends CivComponent {
                count = 0;
                step = 10;
                inc() {
                    this.count += this.step;
                }
                connectedCallback() {
                    calls.push('connected v2');
                }
            }
            Reactive(Counter.prototype, 'count');
            Template(html`<p @click="inc">clicks: {{ count }}</p>`)(Counter);
            const nextHot = hot.next();
            acceptHotModule(nextHot, { Counter });
            assert.ok(!nextHot.invalidated);
        }

        const fresh = componentOf<Counter & { step: number; }>(wrapper.firstElementChild);
        assert.notStrictEqual(fresh, instance);
        assert.ok(fresh instanceof CounterV1);
        assert.ok(isDisposed(instance));
        assert.strictEqual(fresh.step, 10, 'the new field initializer ran');
        assert.strictEqual(wrapper.textContent, 'clicks: 5');
        assert.deepStrictEqual(calls, ['disconnected v1', 'connected v2']);

        wrapper.firstElementChild!.dispatchEvent(new Event('click'));
        await settle(fresh);
        assert.strictEqual(wrapper.textContent, 'clicks: 15');
    });

    it('keeps the child components of a parent remounted, with their state', async () => {
        class Leaf extends CivComponent {
            n = 0;
        }
        Reactive(Leaf.prototype, 'n');
        Template(html`<i>leaf {{ n }}</i>`)(Leaf);

        class Page extends CivComponent { }
        ResolveComponents({ Leaf })(Page);
        Template(html`<div><Leaf></Leaf></div>`)(Page);
        const hot = new FakeHot();
        acceptHotModule(hot, { Page });
        const { wrapper } = await mount(Page);
        const leaf = componentOf<Leaf>(wrapper.querySelector('i'));
        leaf.n = 7;
        await settle(leaf);

        {
            class Page extends CivComponent { }
            ResolveComponents({ Leaf })(Page);
            Template(html`<div><b>page v2</b><Leaf></Leaf></div>`)(Page);
            acceptHotModule(hot.next(), { Page });
        }
        assert.strictEqual(wrapper.textContent, 'page v2leaf 7');
        assert.strictEqual(componentOf(wrapper.querySelector('i')), leaf);
        assert.ok(!isDisposed(leaf));
    });

    it('matches the children of a *for by their items', async () => {
        class Item extends CivComponent {
            item?: { name: string; };
            clicks = 0;
        }
        Reactive(Item.prototype, 'item');
        Reactive(Item.prototype, 'clicks');
        Template(html`<li>{{ item?.name }}:{{ clicks }}</li>`)(Item);

        class List extends CivComponent {
            items = [{ name: 'a' }, { name: 'b' }];
        }
        Reactive(List.prototype, 'items');
        ResolveComponents({ Item })(List);
        Template(html`<ul><Item *for="item of items" .item="item"></Item></ul>`)(List);
        const hot = new FakeHot();
        acceptHotModule(hot, { List });
        const { instance, wrapper } = await mount(List);
        await settle(instance);
        const b = componentOf<Item>(wrapper.querySelectorAll('li')[1]);
        b.clicks = 3;
        await settle(b);
        assert.strictEqual(wrapper.textContent, 'a:0b:3');

        {
            class List extends CivComponent {
                items = [{ name: 'x' }];
            }
            Reactive(List.prototype, 'items');
            ResolveComponents({ Item })(List);
            Template(html`<ul><Item *for="item of items" .item="item"></Item><li>end</li></ul>`)(List);
            acceptHotModule(hot.next(), { List });
        }
        const fresh = componentOf<List>(wrapper.firstElementChild);
        await settle(fresh);
        assert.strictEqual(wrapper.textContent, 'a:0b:3end', 'the items carry over, not the new initializer');
        assert.strictEqual(componentOf(wrapper.querySelectorAll('li')[1]), b);
    });

    it('remounts a recursive component, keeping the state of each level', async () => {
        type Model = { name: string; children?: Model[]; };
        function defineTreeItem(version: string) {
            class TreeItem extends CivComponent {
                model?: Model;
                isOpen = false;
                get isFolder() {
                    return Array.isArray(this.model?.children);
                }
            }
            Reactive(TreeItem.prototype, 'model');
            Reactive(TreeItem.prototype, 'isOpen');
            ResolveComponents({ TreeItem })(TreeItem);
            Template(html([
                `<li><div>{{ model.name }}${version}{{ isOpen ? '-' : '+' }}</div>` +
                `<ul *if="isFolder"><TreeItem *for="model of model.children" .model="model"></TreeItem></ul></li>`,
            ] as unknown as TemplateStringsArray))(TreeItem);

            return TreeItem;
        }
        const TreeItem = defineTreeItem('@1');
        const hot = new FakeHot();
        acceptHotModule(hot, { TreeItem });

        const wrapper = document.createElement('div');
        const host = document.createElement('div');
        wrapper.append(host);
        document.body.append(wrapper);
        const root = new TreeItem();
        root.model = { name: 'root', children: [{ name: 'a' }, { name: 'f', children: [{ name: 'b' }] }] };
        root.isOpen = true;
        root.replaceElement(host);
        await settle(root);
        const folder = componentOf<InstanceType<typeof TreeItem>>(wrapper.querySelectorAll('li')[2]);
        await settle(folder);
        folder.isOpen = true;
        await settle(folder);
        assert.strictEqual(wrapper.textContent, 'root@1-a@1+f@1-b@1+');

        acceptHotModule(hot.next(), { TreeItem: defineTreeItem('@2') });
        assert.strictEqual(wrapper.textContent, 'root@2-a@2+f@2-b@2+');
    });

    it('makes components after an update with the latest constructor, from templates and routes', async () => {
        class Item extends CivComponent {
            version = 1;
        }
        Template(html`<li>item</li>`)(Item);
        const hot = new FakeHot();
        acceptHotModule(hot, { Item });

        class List extends CivComponent {
            items = [1];
        }
        Reactive(List.prototype, 'items');
        ResolveComponents({ Item })(List);
        Template(html`<ul><Item *for="n of items"></Item></ul>`)(List);
        const { instance: list, wrapper } = await mount(List);

        {
            class Item extends CivComponent {
                version = 2;
            }
            Template(html`<li>item</li>`)(Item);
            acceptHotModule(hot.next(), { Item });
        }
        list.items.push(2);
        await settle(list);
        const versions = Array.from(wrapper.querySelectorAll('li'), (el) => componentOf<Item>(el).version);
        assert.deepStrictEqual(versions, [2, 2], 'the live one remounted, the new one made with the latest constructor');

        const registry = new RouteRegistry();
        registry.register({ path: '/item', component: Item });
        const routed = registry.construct(registry.match('/item')!) as Item;
        assert.ok(routed instanceof Item);
        assert.strictEqual(routed.version, 2);
    });

    it('keeps the content the parent put in slots, still bound to the parent', async () => {
        class Box extends CivComponent { }
        Template(html`<section><h1>v1</h1><slot></slot></section>`)(Box);
        const hot = new FakeHot();
        acceptHotModule(hot, { Box });

        class Page extends CivComponent {
            label = 'a';
        }
        Reactive(Page.prototype, 'label');
        ResolveComponents({ Box })(Page);
        Template(html`<div><Box><span>{{ label }}</span></Box></div>`)(Page);
        const { instance: page, wrapper } = await mount(Page);
        await settle(page);
        assert.strictEqual(wrapper.querySelector('section')?.textContent, 'v1a');

        {
            class Box extends CivComponent { }
            Template(html`<section><h2>v2</h2><slot></slot></section>`)(Box);
            acceptHotModule(hot.next(), { Box });
        }
        const section = wrapper.querySelector('section')!;
        assert.strictEqual(section.querySelector('h1'), null);
        assert.strictEqual(section.textContent, 'v2a');

        page.label = 'b';
        await settle(page);
        assert.strictEqual(section.textContent, 'v2b');
    });

    it('gives the parent\'s properties to the remounted child', async () => {
        class Title extends CivComponent {
            text = '';
        }
        Reactive(Title.prototype, 'text');
        Template(html`<h1>{{ text }}</h1>`)(Title);
        const hot = new FakeHot();
        acceptHotModule(hot, { Title });

        class Page extends CivComponent {
            label = 'a';
        }
        Reactive(Page.prototype, 'label');
        ResolveComponents({ Title })(Page);
        Template(html`<div><Title .text="label"></Title></div>`)(Page);
        const { instance: page, wrapper } = await mount(Page);
        await settle(componentOf(wrapper.querySelector('h1')));

        {
            class Title extends CivComponent {
                text = '';
            }
            Reactive(Title.prototype, 'text');
            Template(html`<h1>title {{ text }}</h1>`)(Title);
            acceptHotModule(hot.next(), { Title });
        }
        assert.strictEqual(wrapper.querySelector('h1')?.textContent, 'title a');

        page.label = 'b';
        await settle(page);
        const title = componentOf(wrapper.querySelector('h1'));
        await settle(title);
        assert.strictEqual(wrapper.querySelector('h1')?.textContent, 'title b');
    });

    it('takes the components of a parent run again as the classes loaded first', async () => {
        class Leaf extends CivComponent { }
        Template(html`<i>leaf v1</i>`)(Leaf);
        const leafHot = new FakeHot();
        acceptHotModule(leafHot, { Leaf });
        const LeafV1 = Leaf;

        class Tree extends CivComponent { }
        ResolveComponents({ Leaf })(Tree);
        Template(html`<div><Leaf></Leaf></div>`)(Tree);
        const treeHot = new FakeHot();
        acceptHotModule(treeHot, { Tree });
        const { wrapper } = await mount(Tree);

        // Both modules run again in one update: the parent imports the new run's class.
        let LeafV2: typeof CivComponent;
        {
            class Leaf extends CivComponent { }
            Template(html`<i>leaf v2</i>`)(Leaf);
            acceptHotModule(leafHot.next(), { Leaf });
            LeafV2 = Leaf;
        }
        {
            class Tree extends CivComponent { }
            ResolveComponents({ Leaf: LeafV2 })(Tree);
            Template(html`<div><b>tree v2</b><Leaf></Leaf></div>`)(Tree);
            acceptHotModule(treeHot.next(), { Tree });
        }
        assert.strictEqual(wrapper.textContent, 'tree v2leaf v2');
        assert.ok(componentOf(wrapper.querySelector('i')) instanceof LeafV1);
    });

    it('leaves a module exporting anything but components to the modules importing it', () => {
        class Widget extends CivComponent { }
        const hot = new FakeHot();
        acceptHotModule(hot, { Widget, helper: () => 1 });
        assert.ok(!hot.accepted);
    });

    it('asks for a full reload when the class observes other attributes', () => {
        class Tagged extends CivComponent {
            static observedAttributes = ['a'];
        }
        const hot = new FakeHot();
        acceptHotModule(hot, { Tagged });
        {
            class Tagged extends CivComponent {
                static observedAttributes = ['a', 'b'];
            }
            const nextHot = hot.next();
            acceptHotModule(nextHot, { Tagged });
            assert.ok(nextHot.invalidated);
        }
    });
});

describe('hot module replacement of scoped sheets', () => {
    /** jsdom has no constructable sheets: this one keeps the text it is given, with no rules. */
    class TextSheet {
        cssRules = [];
        text = '';
        replaceSync(text: string) {
            this.text = text;
        }
    }
    const NativeCSSStyleSheet = globalThis.CSSStyleSheet;
    before(() => {
        globalThis.CSSStyleSheet = TextSheet as unknown as typeof CSSStyleSheet;
        Reflect.set(document, 'adoptedStyleSheets', []);
        // Nor `CustomElementRegistry.getName()`: none of these classes is a custom element.
        Reflect.set(customElements, 'getName', () => null);
    });
    after(() => {
        globalThis.CSSStyleSheet = NativeCSSStyleSheet;
        Reflect.deleteProperty(document, 'adoptedStyleSheets');
        Reflect.deleteProperty(customElements, 'getName');
    });
    function scopedSheetsFor(cls: typeof CivComponent) {
        return (document.adoptedStyleSheets as unknown as TextSheet[]).filter((x) => x.text.includes(`.${identify(cls)})`));
    }

    it('drops the sheet of a version whose instances were remounted as ones of the class loaded first', async () => {
        const hot = new FakeHot();
        class Card extends CivComponent { }
        Template(html`<p>v1</p>`, 'p { color: red; }')(Card);
        acceptHotModule(hot, { Card });
        const CardV1 = Card;
        // Rendered first, it has its identifier.
        await mount(CardV1);

        // A module run again makes an instance of its own version of the class.
        const hot2 = hot.next();
        let CardV2: typeof CivComponent;
        {
            class Card extends CivComponent {
                v = 2;
            }
            Template(html`<p>v2</p>`, 'p { color: green; }')(Card);
            acceptHotModule(hot2, { Card });
            CardV2 = Card;
        }
        const { instance, wrapper } = await mount(CardV2);
        assert.notStrictEqual(identify(CardV2), identify(CardV1));
        assert.strictEqual(scopedSheetsFor(CardV2).length, 1);

        {
            class Card extends CivComponent {
                v = 3;
            }
            Template(html`<p>v3</p>`, 'p { color: blue; }')(Card);
            acceptHotModule(hot2.next(), { Card });
        }
        const fresh = componentOf(wrapper.firstElementChild);
        assert.ok(isDisposed(instance));
        assert.ok(fresh instanceof CardV1);
        assert.strictEqual(wrapper.textContent, 'v3');
        assert.strictEqual(scopedSheetsFor(CardV2).length, 0);
        assert.strictEqual(scopedSheetsFor(CardV1).length, 1);
    });

    it('keeps the sheet of a version still in use', async () => {
        const hot = new FakeHot();
        class Badge extends CivComponent { }
        Template(html`<b>v1</b>`, 'b { color: red; }')(Badge);
        acceptHotModule(hot, { Badge });

        // Only the sheet changes: instances are restyled, not remounted, and keep their class.
        const hot2 = hot.next();
        let BadgeV2: typeof CivComponent;
        {
            class Badge extends CivComponent { }
            Template(html`<b>v1</b>`, 'b { color: green; }')(Badge);
            acceptHotModule(hot2, { Badge });
            BadgeV2 = Badge;
        }
        const { instance } = await mount(BadgeV2);
        {
            class Badge extends CivComponent { }
            Template(html`<b>v1</b>`, 'b { color: blue; }')(Badge);
            acceptHotModule(hot2.next(), { Badge });
        }
        assert.ok(!isDisposed(instance));
        assert.strictEqual(scopedSheetsFor(BadgeV2).length, 1);
    });
});
