import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from '@civkit/core/platform';
import {
    CivComponent, CustomElement, CSS, ElementTemplate, html, ResolveComponents, RouteRegistry, Template,
} from '@civkit/fe';

async function settle(instance: CivComponent) {
    const internals = instance as unknown as { _pendingConstructions: Map<unknown, unknown>; _nextFrameRecept?: unknown; };
    do {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    } while (internals._pendingConstructions.size || internals._nextFrameRecept);
}

/** Settles `instance` until `done()`, for child components, which are constructed in later rounds. */
async function settleUntil(instance: CivComponent, done: () => boolean) {
    for (let i = 0; i < 20 && !done(); i++) {
        await settle(instance);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
}

describe('class decorators on abstract classes', () => {
    it('@Template and @ResolveComponents: an abstract base page carries the template its subclasses render', async () => {
        class Badge extends CivComponent { }
        Template(html`<b>badge</b>`)(Badge);

        @ResolveComponents({ Badge })
        @Template(html`<p><i>{{ title() }}</i> <Badge></Badge></p>`)
        abstract class BasePage extends CivComponent {
            abstract title(): string;
        }

        class PostPage extends BasePage {
            title() {
                return 'post';
            }
        }

        const host = document.createElement('div');
        document.body.append(host);
        const page = new PostPage();
        page.replaceElement(host);
        await settleUntil(page, () => !!page.element.querySelector('b'));

        assert.equal(page.element.textContent, 'post badge');
    });

    // Not constructed: jsdom has no CSSStyleSheet.replaceSync() for @CSS.
    it('@ElementTemplate and @CSS take an abstract class', () => {
        @CSS('section { color: red; }')
        @ElementTemplate(html`<section></section>`)
        abstract class Base extends CivComponent { }
        assert.equal(typeof Base, 'function');
    });

    it('@CustomElement takes an abstract class', () => {
        @CustomElement('civ-abstract-base-el')
        abstract class BaseEl extends HTMLElement {
            abstract label(): string;
        }
        @CustomElement('civ-concrete-el')
        class ConcreteEl extends BaseEl {
            label() {
                return 'concrete';
            }
        }

        const el = document.createElement('civ-concrete-el');
        assert.ok(el instanceof ConcreteEl);
        assert.ok(el instanceof BaseEl);
        assert.equal((el as ConcreteEl).label(), 'concrete');
        assert.equal(customElements.get('civ-abstract-base-el'), BaseEl);
    });

    it('@Route takes an abstract class', () => {
        const registry = new RouteRegistry();
        const { Route } = registry.decorators();

        @Route('/abstract')
        abstract class AbstractPage {
            abstract render(): string;
        }

        assert.equal(registry.match('/abstract')?.definition.component, AbstractPage);
    });
});
