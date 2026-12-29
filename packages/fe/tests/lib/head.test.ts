import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DocumentHead, documentHead } from '@civkit/fe';

function metaContent(name: string) {
    return [...document.head.querySelectorAll('meta')].filter((el) => el.getAttribute('name') === name).map((el) => el.content);
}

const OWN = '<title>Site</title><meta charset="utf-8"><meta name="description" content="The site">' +
    '<link rel="icon" href="/favicon.ico">';

describe('DocumentHead', () => {
    let head: DocumentHead;

    beforeEach(() => {
        document.head.innerHTML = OWN;
        head = new DocumentHead(document.head);
    });

    afterEach(() => {
        for (const claim of [...head.claims]) {
            claim[Symbol.dispose]();
        }
    });

    it('is shared on document.head', () => {
        assert.equal(Reflect.get(document.head, Symbol.for('civkit:documentHead')), documentHead);
    });

    it('sets the title of the last claim, and the one before once withdrawn, then the page\'s own', () => {
        const layout = head.claim({ title: 'Layout' });
        const page = head.claim({ title: 'Page' });
        assert.equal(document.title, 'Page');

        head.claim({ meta: [{ name: 'robots', content: 'noindex' }] });
        assert.equal(document.title, 'Page', 'a claim without a title leaves it');

        page[Symbol.dispose]();
        assert.equal(document.title, 'Layout');
        layout[Symbol.dispose]();
        assert.equal(document.title, 'Site');
    });

    it('keeps the elements of its claims between two comments, leaving the page\'s own', () => {
        const claim = head.claim({ meta: [{ name: 'description', content: 'A post' }] });
        assert.deepEqual(metaContent('description'), ['The site', 'A post']);
        assert.equal(document.head.innerHTML, `${OWN}<!-- civkit:head --><meta name="description" content="A post"><!-- /civkit:head -->`);

        claim[Symbol.dispose]();
        assert.equal(document.head.innerHTML, `${OWN}<!-- civkit:head --><!-- /civkit:head -->`);
    });

    it('lets the last claim win for the same tag, adds the others, and drops what is withdrawn', () => {
        const layout = head.claim({
            meta: [{ property: 'og:site_name', content: 'Site' }, { name: 'description', content: 'Layout' }],
            link: [{ rel: 'canonical', href: '/a' }, { rel: 'alternate', hreflang: 'de', href: '/de/a' }],
        });
        const page = head.claim({
            meta: [{ name: 'description', content: 'Page' }],
            link: [{ rel: 'canonical', href: '/b' }, { rel: 'alternate', hreflang: 'fr', href: '/fr/a' }],
        });

        assert.deepEqual(metaContent('description'), ['The site', 'Page']);
        const canonical = document.head.querySelectorAll('link[rel="canonical"]');
        assert.equal(canonical.length, 1);
        assert.equal(canonical[0].getAttribute('href'), '/b');
        assert.equal(document.head.querySelectorAll('link[rel="alternate"]').length, 2);
        assert.equal(document.head.querySelector('meta[property="og:site_name"]')?.getAttribute('content'), 'Site');

        page[Symbol.dispose]();
        assert.deepEqual(metaContent('description'), ['The site', 'Layout']);
        assert.equal(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'), '/a');
        assert.equal(document.head.querySelectorAll('link[rel="alternate"]').length, 1);

        layout[Symbol.dispose]();
        assert.equal(document.head.innerHTML, `${OWN}<!-- civkit:head --><!-- /civkit:head -->`);
    });

    it('follows a claim\'s tags as they change', () => {
        const claim = head.claim({ title: 'Loading', meta: [{ name: 'description', content: 'Loading' }] });

        claim.tags = { title: 'Post', meta: [{ name: 'description', content: 'Post', lang: 'en' }] };
        assert.equal(document.title, 'Post');
        assert.deepEqual(metaContent('description'), ['The site', 'Post']);
        assert.equal(document.head.querySelectorAll('meta[lang="en"]').length, 1);
    });

    it('withdraws a claim once its signal aborts', () => {
        const abort = new AbortController();
        head.claim({ title: 'Page' }, { signal: abort.signal });
        assert.equal(document.title, 'Page');

        abort.abort();
        assert.equal(document.title, 'Site');
        assert.equal(head.claims.length, 0);

        head.claim({ title: 'Too late' }, { signal: abort.signal });
        assert.equal(document.title, 'Site');
    });
});
