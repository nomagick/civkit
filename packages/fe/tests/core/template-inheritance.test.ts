import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, CSS, html, identify, Reactive, Template } from '@civkit/fe';

/** Waits until `instance` has rendered: its tasks are digested on the next tick, and built on the frame after. */
async function settle(instance: CivComponent) {
    const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
    do {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    } while (internals._pendingConstructions.size || internals._nextFrameRecept);
}

async function render(instance: CivComponent) {
    const host = document.createElement('div');
    document.body.append(host);
    instance.replaceElement(host);
    await settle(instance);

    return (instance.element.shadowRoot ?? instance.element) as Element;
}

/** A base class with a template, and a subclass that inherits it; made anew for each test, to be first rendered there. */
function makeClasses() {
    class Item extends CivComponent { }
    Template(html(['<span>item</span>'] as unknown as TemplateStringsArray))(Item);

    class Base extends CivComponent {
        static override components = { ...CivComponent.components, Item };
        who = 'base';
    }
    Reactive(Base.prototype, 'who');
    Template(html(['<div><p :title="who">hi {{ who }}</p><Item></Item></div>'] as unknown as TemplateStringsArray))(Base);

    class Child extends Base {
        override who = 'child';
    }

    return { Base, Child };
}

describe('template inheritance', () => {
    it('renders an inherited template for a subclass rendered before its base class', async () => {
        const { Child } = makeClasses();
        const root = await render(new Child());
        const p = root.querySelector('p')!;

        assert.strictEqual(p.textContent, 'hi child');
        assert.strictEqual(p.getAttribute('title'), 'child');
        assert.strictEqual(p.hasAttribute(':title'), false);
        assert.strictEqual(root.querySelector('span')?.textContent, 'item');
    });

    it('renders the base class after a subclass has', async () => {
        const { Base, Child } = makeClasses();
        await render(new Child());
        const root = await render(new Base());
        const p = root.querySelector('p')!;

        assert.strictEqual(p.textContent, 'hi base');
        assert.strictEqual(p.getAttribute('title'), 'base');
        assert.strictEqual(root.querySelector('span')?.textContent, 'item');
    });

    it('renders a subclass after its base class has', async () => {
        const { Base, Child } = makeClasses();
        await render(new Base());
        const root = await render(new Child());

        assert.strictEqual(root.querySelector('p')?.textContent, 'hi child');
    });

    it('keeps updating an inherited template', async () => {
        const { Child } = makeClasses();
        const instance = new Child();
        const root = await render(instance);
        instance.who = 'changed';
        await settle(instance);

        assert.strictEqual(root.querySelector('p')?.textContent, 'hi changed');
    });
});

describe('sheet of an inherited template, in dom mode', () => {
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

    it("scopes a subclass's own sheet", async () => {
        const { Child } = makeClasses();
        class Styled extends Child { }
        CSS('p { color: red; }')(Styled);
        const root = await render(new Styled());

        assert.strictEqual(root.querySelector('p')?.textContent, 'hi child');
        assert.ok(root.classList.contains(identify(Styled)));
        assert.strictEqual(scopedSheetsFor(Styled).length, 1);
    });

    it('scopes an inherited sheet once, for the identifier the classes share', async () => {
        const { Base, Child } = makeClasses();
        CSS('p { color: red; }')(Base);
        const root = await render(new Child());
        await render(new Base());

        assert.strictEqual(identify(Child), identify(Base));
        assert.ok(root.classList.contains(identify(Child)));
        assert.strictEqual(scopedSheetsFor(Base).length, 1);
    });
});
