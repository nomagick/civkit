import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, html, Reactive, Template } from '@civkit/fe';

/** Waits until `instance` has rendered: its tasks are digested on the next tick, and built on the frame after. */
async function settle(instance: CivComponent) {
    const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
    do {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    } while (internals._pendingConstructions.size || internals._nextFrameRecept);
}

interface User {
    name: string;
    tags: string[];
}

/** Renders a component whose template is `tpl`, with a reactive `user`; the errors it emits are kept. */
async function render(tpl: string, user: User | null) {
    class Profile extends CivComponent {
        user = user;
    }
    Reactive(Profile.prototype, 'user');
    Template(html([tpl] as unknown as TemplateStringsArray))(Profile);
    const instance = new Profile();
    const errors: unknown[] = [];
    instance.on('error', (err: unknown) => errors.push(err));
    const host = document.createElement('div');
    document.body.append(host);
    instance.replaceElement(host);
    await settle(instance);

    return { instance, errors, text: () => instance.element.textContent };
}

describe('expressions that throw', () => {
    it('render once what they read is set, after failing on the first render', async () => {
        const { instance, errors, text } = await render('<div><p :title="user.name">{{ user.name }}</p></div>', null);
        assert.ok(errors.length >= 2);

        instance.user = { name: 'Ann', tags: [] };
        await settle(instance);
        assert.strictEqual(text(), 'Ann');
        assert.strictEqual(instance.element.querySelector('p')?.getAttribute('title'), 'Ann');
    });

    it('render again after failing on a later run', async () => {
        const { instance, errors, text } = await render('<div><p>{{ user.name }}</p></div>', { name: 'Bob', tags: [] });
        assert.strictEqual(text(), 'Bob');

        instance.user = null;
        await settle(instance);
        assert.strictEqual(errors.length, 1);

        instance.user = { name: 'Cat', tags: [] };
        await settle(instance);
        assert.strictEqual(text(), 'Cat');
    });

    it('toggle a branch once its condition stops throwing', async () => {
        const { instance, text } = await render('<div><p *if="user.name">named</p><p *else>anonymous</p></div>', null);

        instance.user = { name: 'Dan', tags: [] };
        await settle(instance);
        assert.strictEqual(text(), 'named');
    });

    it('toggle a branch when an earlier condition changes, while a later one throws', async () => {
        class Gate extends CivComponent {
            open = false;
            user: User | null = null;
        }
        Reactive(Gate.prototype, 'open');
        Reactive(Gate.prototype, 'user');
        Template(html(['<div><p *if="open">open</p><p *elif="user.name">named</p><p *else>closed</p></div>'] as unknown as TemplateStringsArray))(Gate);
        const instance = new Gate();
        instance.on('error', () => undefined);
        const host = document.createElement('div');
        document.body.append(host);
        instance.replaceElement(host);
        await settle(instance);

        instance.open = true;
        await settle(instance);
        assert.strictEqual(instance.element.textContent, 'open');
    });

    it('render a *for once its iterable stops throwing', async () => {
        const { instance, text } = await render('<div><b *for="tag of user.tags">{{ tag }}</b></div>', null);

        instance.user = { name: 'Eve', tags: ['a', 'b'] };
        await settle(instance);
        assert.strictEqual(text(), 'ab');
    });
});
