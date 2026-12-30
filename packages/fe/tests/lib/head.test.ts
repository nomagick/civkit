import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DocumentHead, documentHead } from '@civkit/fe';

function metaContent(name: string) {
    return [...document.head.querySelectorAll('meta')].filter((el) => el.getAttribute('name') === name).map((el) => el.content);
}

/** The head renders once per tick, on a microtask. */
const rendered = () => new Promise<void>((r) => queueMicrotask(r));

const OWN = '<title>Site</title><meta charset="utf-8"><meta name="description" content="The site">' +
    '<link rel="icon" href="/favicon.ico">';

describe('DocumentHead', () => {
    let head: DocumentHead;

    beforeEach(() => {
        document.head.innerHTML = OWN;
        head = new DocumentHead();
    });

    afterEach(async () => {
        for (const claim of [...head.claims]) {
            claim[Symbol.dispose]();
        }
        await rendered();
    });

    it('is shared on document.head', () => {
        assert.equal(Reflect.get(document.head, Symbol.for('civkit:documentHead')), documentHead);
    });

    it('renders the changes of a tick once, on a microtask', async () => {
        head.claim({ title: 'Layout' });
        head.claim({ title: 'Page' });
        assert.equal(document.title, 'Site');
        assert.equal(document.head.innerHTML, OWN);

        await rendered();
        assert.equal(document.title, 'Page');
    });

    it('sets the title of the last claim, and the one before once withdrawn, then the page\'s own', async () => {
        const layout = head.claim({ title: 'Layout' });
        const page = head.claim({ title: 'Page' });
        await rendered();
        assert.equal(document.title, 'Page');

        head.claim({ meta: [{ name: 'robots', content: 'noindex' }] });
        await rendered();
        assert.equal(document.title, 'Page', 'a claim without a title leaves it');

        page[Symbol.dispose]();
        await rendered();
        assert.equal(document.title, 'Layout');
        layout[Symbol.dispose]();
        await rendered();
        assert.equal(document.title, 'Site');
    });

    it('adds the elements of every claim after the page\'s own, made anew at each change', async () => {
        const layout = head.claim({
            meta: [{ name: 'description', content: 'Layout' }],
            link: [{ rel: 'canonical', href: '/a' }],
        });
        const page = head.claim({ meta: [{ name: 'description', content: 'Page' }] });
        await rendered();
        assert.equal(document.head.innerHTML, OWN + '<meta name="description" content="Layout">' +
            '<link rel="canonical" href="/a"><meta name="description" content="Page">');

        const before = document.head.querySelector('link[rel="canonical"]');
        page[Symbol.dispose]();
        await rendered();
        assert.deepEqual(metaContent('description'), ['The site', 'Layout']);
        assert.notEqual(document.head.querySelector('link[rel="canonical"]'), before);

        layout[Symbol.dispose]();
        await rendered();
        assert.equal(document.head.innerHTML, OWN);
    });

    it('follows a claim\'s tags as they change', async () => {
        const claim = head.claim({ title: 'Loading', meta: [{ name: 'description', content: 'Loading' }] });

        claim.tags = { title: 'Post', meta: [{ name: 'description', content: 'Post', lang: 'en' }] };
        await rendered();
        assert.equal(document.title, 'Post');
        assert.deepEqual(metaContent('description'), ['The site', 'Post']);
        assert.equal(document.head.querySelectorAll('meta[lang="en"]').length, 1);
    });

    it('withdraws a claim once its signal aborts', async () => {
        const abort = new AbortController();
        head.claim({ title: 'Page' }, { signal: abort.signal });
        await rendered();
        assert.equal(document.title, 'Page');

        abort.abort();
        await rendered();
        assert.equal(document.title, 'Site');
        assert.equal(head.claims.length, 0);

        head.claim({ title: 'Too late' }, { signal: abort.signal });
        await rendered();
        assert.equal(document.title, 'Site');
    });
});
