import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Defer, ScrollRestoration, historyEvents, scrollRestoration } from '@civkit/fe';

function scrolled(top: number) {
    window.scrollTo({ left: 0, top });
}

/** Past the frame the page is drawn on. */
async function drawn() {
    await new Promise((resolve) => setTimeout(resolve, 30));
}

async function back() {
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    history.back();
    await popped;
}

describe('ScrollRestoration', () => {
    const origScrollTo = window.scrollTo;
    let keepers: ScrollRestoration[] = [];

    function keeper() {
        const made = new ScrollRestoration();
        keepers.push(made);
        made.follow();

        return made;
    }

    beforeEach(() => {
        // jsdom has no layout: scrollTo() sets the position as asked.
        window.scrollTo = function scrollTo(opts: ScrollToOptions) {
            window.scrollX = opts.left ?? window.scrollX;
            window.scrollY = opts.top ?? window.scrollY;
        } as typeof window.scrollTo;
        history.replaceState(null, '', `/start-${Math.random()}`);
        history.scrollRestoration = 'auto';
        window.scrollY = 0;
    });

    afterEach(() => {
        for (const made of keepers) {
            for (const type of ['pushState', 'replaceState', 'popstate']) {
                historyEvents.removeEventListener(type, made);
            }
            window.removeEventListener('pagehide', made);
        }
        keepers = [];
        window.scrollTo = origScrollTo;
        sessionStorage.clear();
    });

    it('is shared on history, and keeps nothing until it follows', () => {
        assert.equal(Reflect.get(history, Symbol.for('civkit:scrollRestoration')), scrollRestoration);
        assert.equal(history.state, null);
        keeper();
        assert.equal(history.scrollRestoration, 'manual');
        assert.equal(typeof history.state?.['civkit:entry'], 'string');
    });

    it('goes to the top of a new entry, and back where it was on Back, on the frame the page is drawn', async () => {
        keeper();
        scrolled(500);
        history.pushState({ page: 2 }, '', '/next');
        assert.equal(history.state.page, 2);
        assert.equal(window.scrollY, 500, 'the page left stays as it was until the next one is drawn');
        await drawn();
        assert.equal(window.scrollY, 0);

        scrolled(200);
        await back();
        assert.equal(window.scrollY, 200);
        await drawn();
        assert.equal(window.scrollY, 500);

        const entry = history.state['civkit:entry'];
        history.replaceState(null, '', '/replaced');
        assert.equal(history.state['civkit:entry'], entry, 'a replaced entry keeps its id');
        await drawn();
        assert.equal(window.scrollY, 500, 'and the scroll');

        history.pushState(null, '', '/next');
        await drawn();
        await back();
        await drawn();
        assert.equal(window.scrollY, 500);
    });

    it('waits for the settle() of a page that holds it, even one constructed first', async () => {
        const kept = new ScrollRestoration();
        // A router that hears of the move first.
        const construct = () => kept.hold();
        historyEvents.on('pushState', construct);
        keepers.push(kept);
        kept.follow();
        try {
            scrolled(500);
            history.pushState(null, '', '/loading');
            await drawn();
            assert.equal(window.scrollY, 500);
            kept.settle();
            assert.equal(window.scrollY, 0);
        } finally {
            historyEvents.off('pushState', construct);
        }

        scrolled(300);
        history.pushState(null, '', '/left-loading');
        kept.hold();
        history.pushState(null, '', '/next');
        await drawn();
        assert.equal(window.scrollY, 0, 'the hold of a page left does not hold the next');
    });

    it('waits for the fonts still loading, which change the height of the page', async () => {
        const fonts = Defer<void>();
        Reflect.set(document, 'fonts', { status: 'loading', ready: fonts.promise });
        try {
            const kept = keeper();
            scrolled(500);
            history.pushState(null, '', '/fonts');
            await drawn();
            assert.equal(window.scrollY, 500);
            fonts.resolve();
            await drawn();
            assert.equal(window.scrollY, 0);

            // A page that holds it: settle() waits for them too.
            const later = Defer<void>();
            Reflect.set(document, 'fonts', { status: 'loading', ready: later.promise });
            const construct = () => kept.hold();
            historyEvents.on('pushState', construct);
            try {
                scrolled(300);
                history.pushState(null, '', '/fonts-held');
                await drawn();
                const settled = kept.settle();
                assert.equal(window.scrollY, 300);
                later.resolve();
                await settled;
                assert.equal(window.scrollY, 0);
            } finally {
                historyEvents.off('pushState', construct);
            }
        } finally {
            Reflect.deleteProperty(document, 'fonts');
        }
    });

    it('goes to the element of the fragment, or the top without it', async () => {
        keeper();
        const into: Element[] = [];
        const origScrollIntoView = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) {
            into.push(this);
        };
        const el = document.createElement('h2');
        el.id = 'part 2';
        document.body.append(el);
        try {
            scrolled(500);
            history.pushState(null, '', '/doc#part%202');
            await drawn();
            assert.deepEqual(into, [el]);

            history.pushState(null, '', '/doc#nowhere');
            await drawn();
            assert.equal(window.scrollY, 0);
        } finally {
            Element.prototype.scrollIntoView = origScrollIntoView;
            el.remove();
        }
    });

    it('keeps the positions across a reload, in the session storage', async () => {
        keeper();
        scrolled(700);
        window.dispatchEvent(new Event('pagehide'));

        window.scrollY = 0;
        keeper();
        await drawn();
        assert.equal(window.scrollY, 700);
    });

    it('puts at the top an entry whose state is no object', async () => {
        keeper();
        history.pushState('mine', '', '/mine');
        assert.equal(history.state, 'mine');
        scrolled(400);
        history.pushState(null, '', '/next');
        await drawn();
        await back();
        await drawn();
        assert.equal(window.scrollY, 0);
    });
});
