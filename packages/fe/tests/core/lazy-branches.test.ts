import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, elementToComponentMap, html, Reactive, ResolveComponents, Template } from '@civkit/fe';

/** Waits until `instance` has rendered: its tasks are digested on the next tick, and built on the frame after. */
async function settle(instance: CivComponent) {
    const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
    do {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    } while (internals._pendingConstructions.size || internals._nextFrameRecept);
}

interface Status {
    domain: string;
    ok: boolean;
    list: string[];
}

class Panel extends CivComponent {
    static made = 0;
    static last?: Panel;
    label?: string;
    seen: unknown[] = [];
    constructor() {
        super();
        Panel.made++;
        Panel.last = this;
        this.watch('label', (v) => this.seen.push(v));
    }
}
Reactive(Panel.prototype, 'label');
Template(html`<i>{{ label }}</i>`)(Panel);

/** Renders a component whose template is `tpl`, with reactive state; the errors it emits are kept. */
async function render(tpl: string, status?: Status) {
    @ResolveComponents({ PANEL: Panel })
    class Page extends CivComponent {
        status = status;
        open = true;
        label = 'a';
        hits = 0;
        items = [{ name: 'a', on: true }, { name: 'b', on: false }];
    }
    for (const key of ['status', 'open', 'label', 'hits', 'items']) {
        Reactive(Page.prototype, key);
    }
    Template(html([tpl] as unknown as TemplateStringsArray))(Page);
    const instance = new Page();
    const errors: unknown[] = [];
    instance.on('error', (err: unknown) => errors.push(err));
    const host = document.createElement('div');
    document.body.append(host);
    instance.replaceElement(host);
    await settle(instance);

    return { instance, errors, text: () => instance.element.textContent };
}

const STATUS: Status = { domain: 'a.com', ok: true, list: ['x'] };

describe('*if branches', () => {
    it('evaluate and make nothing in a branch not shown', async () => {
        const made = Panel.made;
        const { instance, errors, text } = await render('<div><p *if="status">{{ status.domain }}<panel></panel></p></div>');
        assert.deepStrictEqual(errors, []);
        assert.strictEqual(Panel.made, made);
        assert.strictEqual(text(), '');

        instance.status = { ...STATUS };
        await settle(instance);
        assert.strictEqual(Panel.made, made + 1);
        assert.strictEqual(text(), 'a.com');
    });

    it('stop a branch being hidden by the same change, its branches and lists included', async () => {
        const { instance, errors, text } = await render(
            '<div><section *if="status"><p *if="status.ok">{{ status.domain }}</p><b *for="x of status.list">{{ x }}</b></section></div>',
            { ...STATUS },
        );
        assert.strictEqual(text(), 'a.comx');

        instance.status = undefined;
        await settle(instance);
        assert.deepStrictEqual(errors, []);
        assert.strictEqual(text(), '');

        instance.status = { ...STATUS, domain: 'b.com', list: ['y'] };
        await settle(instance);
        assert.strictEqual(text(), 'b.comy');
        assert.deepStrictEqual(errors, []);
    });

    it('dispose of a component in a branch hidden, and make a new one when shown again', async () => {
        const made = Panel.made;
        const { instance, errors } = await render('<div><section *if="open"><panel .label="label"></panel></section></div>');
        const panel = elementToComponentMap.get(instance.element.querySelector('section .__civ_component')!) as Panel;
        assert.ok(panel instanceof Panel);

        instance.open = false;
        await settle(instance);
        instance.label = 'b';
        await settle(instance);
        assert.deepStrictEqual(panel.seen, ['a']);
        assert.strictEqual((panel as unknown as { _signal: AbortSignal; })._signal.aborted, true);

        instance.open = true;
        await settle(instance);
        assert.strictEqual(Panel.made, made + 2);
        assert.strictEqual(instance.element.querySelector('section')!.textContent, 'b');
        assert.deepStrictEqual(errors, []);
    });

    it('hide a branch before what is in it runs, even after its group ran again without changing', async () => {
        const { instance, errors, text } = await render(
            '<div><section *if="open && status"><p *if="status.ok">{{ status.domain }}</p></section></div>',
            { ...STATUS },
        );
        assert.strictEqual(text(), 'a.com');
        // The group runs again and chooses the same branch.
        instance.open = 1 as unknown as boolean;
        await settle(instance);

        instance.status = undefined;
        await settle(instance);
        assert.deepStrictEqual(errors, []);
        assert.strictEqual(text(), '');
    });

    it('stop every kind of task in a branch once hidden', async () => {
        const { instance, errors } = await render(
            '<div><section *if="open" :title="label" .lang="label">{{ label }}<input *model="label"><i *html="label"></i>'
            + '<em *if="label">{{ label }}</em><b *for="x of [label]">{{ x }}</b><panel .label="label"></panel></section></div>',
        );
        const section = instance.element.querySelector('section')!;
        const input = section.querySelector('input')!;
        const panel = Panel.last!;
        assert.strictEqual(section.textContent, 'aaaaa');
        assert.strictEqual(input.value, 'a');

        instance.open = false;
        await settle(instance);
        instance.label = 'b';
        await settle(instance);
        assert.strictEqual(section.getAttribute('title'), 'a');
        assert.strictEqual(section.lang, 'a');
        assert.strictEqual(section.textContent, 'aaaaa');
        assert.strictEqual(input.value, 'a');
        assert.deepStrictEqual(panel.seen, ['a']);
        assert.strictEqual((panel as unknown as { _signal: AbortSignal; })._signal.aborted, true);

        input.value = 'typed';
        input.dispatchEvent(new Event('input'));
        assert.strictEqual(instance.label, 'b');
        assert.deepStrictEqual(errors, []);
    });

    it('dispose of a component made in a branch hidden before it is in the page', async () => {
        const { instance } = await render('<div><section *if="open"><panel></panel></section></div>');
        instance.open = false;
        await settle(instance);

        instance.open = true;
        // The branch is rendered and the component made, but not yet put in the page...
        (instance as unknown as { __digestMaintenanceTasks(): void; }).__digestMaintenanceTasks();
        const panel = Panel.last!;
        // ...when the branch is hidden again.
        instance.open = false;
        instance.flush();
        assert.strictEqual((panel as unknown as { _signal: AbortSignal; })._signal.aborted, true);
    });

    it('show and hide a component whose template root has the *if', async () => {
        class Modal extends CivComponent {
            show = false;
        }
        Reactive(Modal.prototype, 'show');
        Template(html`<div *if="show" class="mask"><p>{{ show }}</p></div>`)(Modal);
        @ResolveComponents({ MODAL: Modal })
        class Host extends CivComponent {
            open = false;
        }
        Reactive(Host.prototype, 'open');
        Template(html`<main><modal .show="open"></modal></main>`)(Host);
        const host = new Host();
        const el = document.createElement('div');
        document.body.append(el);
        host.replaceElement(el);
        await settle(host);
        assert.strictEqual(host.element.querySelector('.mask'), null);

        host.open = true;
        await settle(host);
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.strictEqual(host.element.querySelector('.mask')?.textContent, 'true');

        host.open = false;
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.strictEqual(host.element.querySelector('.mask'), null);
    });

    it('stop listening to the document once hidden', async () => {
        const { instance } = await render('<div><p *if="open" @@keydown="hits++">x</p></div>');
        document.dispatchEvent(new Event('keydown'));
        assert.strictEqual(instance.hits, 1);

        instance.open = false;
        await settle(instance);
        document.dispatchEvent(new Event('keydown'));
        assert.strictEqual(instance.hits, 1);
    });

    it('with *for on the same element, render only the items for which it holds', async () => {
        const { instance, errors, text } = await render('<ul><li *for="x of items" *if="x.on">{{ x.name }}</li></ul>');
        assert.strictEqual(text(), 'a');

        instance.items[1].on = true;
        await settle(instance);
        assert.strictEqual(text(), 'ab');

        instance.items[0].on = false;
        await settle(instance);
        assert.strictEqual(text(), 'b');
        assert.deepStrictEqual(errors, []);
    });
});
