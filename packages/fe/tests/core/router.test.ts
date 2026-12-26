/**
 * CivRouter: which link clicks the router takes over, Back/Forward, and route matching right after
 * registration.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, CivRouter, html, Template } from '@civkit/fe';
import type { RouteDefinition } from '@civkit/fe';

class Page extends CivComponent { }

@Template(html`<div></div>`)
class TestRouter extends CivRouter {
    routes: RouteDefinition[] = [
        { path: '/', component: Page },
        { path: '/about', component: Page },
        { path: '/posts/:slug', component: Page },
    ];

    navigations: string[] = [];

    // Match (prepareGoto sets current and currentUrl) and record, without rendering.
    override async gotoPath(path: string | URL) {
        const url = new URL(String(path), window.location.href);
        this.prepareGoto({ path: url });
        this.navigations.push(url.href);

        return undefined;
    }

    /** Makes `url` the current view without a click or a popstate. */
    show(url: string | URL) {
        this.prepareGoto({ path: new URL(String(url), 'http://localhost/') });
    }

    get routePath() {
        return this.current?.route.path;
    }
}

let router: TestRouter;
let host: HTMLElement;

/** Clicks `el` and reports whether the router took the click over. */
function click(el: Element, init: MouseEventInit = {}) {
    let prevented: boolean | undefined;
    // Runs after the router's document listener: records the outcome, then stops jsdom's own navigation.
    const probe = (ev: Event) => {
        prevented = ev.defaultPrevented;
        ev.preventDefault();
    };
    window.addEventListener('click', probe, { once: true });
    const before = router.navigations.length;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0, ...init }));
    window.removeEventListener('click', probe);

    return { routed: prevented === true, navigations: router.navigations.slice(before) };
}

function link(markup: string) {
    host.innerHTML = markup;

    return host.firstElementChild!;
}

describe('CivRouter link clicks', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/');
        host = document.createElement('div');
        document.body.appendChild(host);
        router = new TestRouter();
    });

    afterEach(() => {
        router.cleanup();
        host.remove();
        history.replaceState(null, '', '/');
    });

    it('routes a click on a plain same-origin link', () => {
        const r = click(link('<a href="/about">About</a>'));

        assert.equal(r.routed, true);
        assert.deepEqual(r.navigations, ['http://localhost/about']);
    });

    it('routes a click on an element inside the link', () => {
        const a = link('<a href="/about"><span class="meta-nav">Next</span> <strong>About</strong></a>');
        const r = click(a.querySelector('strong')!);

        assert.equal(r.routed, true);
        assert.deepEqual(r.navigations, ['http://localhost/about']);
    });

    it('routes a link to a parameterized route right after construction', () => {
        // The trie prepares `:param` routes lazily; matching must not wait for the next tick.
        const r = click(link('<a href="/posts/hello-world">Post</a>'));

        assert.equal(r.routed, true);
        assert.deepEqual(r.navigations, ['http://localhost/posts/hello-world']);
    });

    it('routes links whose rel only describes the relationship', () => {
        for (const rel of ['home', 'bookmark', 'tag', 'author', 'prev next', 'nofollow', 'noopener noreferrer']) {
            const r = click(link(`<a href="/about" rel="${rel}">About</a>`));

            assert.equal(r.routed, true, `rel="${rel}"`);
        }
    });

    it('leaves rel="external" to the browser', () => {
        assert.equal(click(link('<a href="/about" rel="external">About</a>')).routed, false);
        assert.equal(click(link('<a href="/about" rel="nofollow External">About</a>')).routed, false);
    });

    it('routes target="_self" and leaves other targets to the browser', () => {
        assert.equal(click(link('<a href="/about" target="_self">About</a>')).routed, true);
        assert.equal(click(link('<a href="/about" target="_blank">About</a>')).routed, false);
        assert.equal(click(link('<a href="/about" target="frame1">About</a>')).routed, false);
    });

    it('leaves download links to the browser, including a bare download attribute', () => {
        assert.equal(click(link('<a href="/about" download>About</a>')).routed, false);
        assert.equal(click(link('<a href="/about" download="about.html">About</a>')).routed, false);
    });

    it('leaves same-origin URLs that match no route to the browser', () => {
        const r = click(link('<a href="/feed.xml">Feed</a>'));

        assert.equal(r.routed, false);
        assert.deepEqual(r.navigations, []);
    });

    it('leaves other origins to the browser', () => {
        assert.equal(click(link('<a href="https://example.com/about">Elsewhere</a>')).routed, false);
    });

    it('leaves anchors within the current page to the browser', () => {
        history.replaceState(null, '', '/about?x=1');

        assert.equal(click(link('<a href="#comments">Comments</a>')).routed, false);
        assert.equal(click(link('<a href="#">Top</a>')).routed, false);
        assert.equal(click(link('<a href="/about?x=1#comments">Comments</a>')).routed, false);
        // The same fragment on another page is a navigation.
        assert.equal(click(link('<a href="/posts/a#comments">Comments</a>')).routed, true);
    });

    it('ignores modified, non-primary and already handled clicks', () => {
        const a = link('<a href="/about">About</a>');

        assert.equal(click(a, { metaKey: true }).routed, false);
        assert.equal(click(a, { ctrlKey: true }).routed, false);
        assert.equal(click(a, { shiftKey: true }).routed, false);
        assert.equal(click(a, { altKey: true }).routed, false);
        assert.equal(click(a, { button: 1 }).routed, false);

        a.addEventListener('click', (ev) => ev.preventDefault(), { once: true });
        const r = click(a);
        assert.deepEqual(r.navigations, []);
    });

    it('ignores clicks outside links and on anchors without href', () => {
        assert.equal(click(link('<p>Text</p>')).routed, false);
        assert.equal(click(link('<a name="placeholder">Not a link</a>')).routed, false);
    });

    it('routes a link inside a shadow root', () => {
        const shadowHost = link('<div></div>');
        const shadow = shadowHost.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<a href="/about"><span>About</span></a>';
        const r = click(shadow.querySelector('span')!);

        assert.equal(r.routed, true);
        assert.deepEqual(r.navigations, ['http://localhost/about']);
    });

    it('routes an SVG link', () => {
        const svg = link('<svg xmlns="http://www.w3.org/2000/svg"><a href="/about"><text>About</text></a></svg>');
        const r = click(svg.querySelector('text')!);

        assert.equal(r.routed, true);
        assert.deepEqual(r.navigations, ['http://localhost/about']);
    });

    it('resolves relative hrefs against the document', () => {
        history.replaceState(null, '', '/posts/a');
        const r = click(link('<a href="b">B</a>'));

        assert.deepEqual(r.navigations, ['http://localhost/posts/b']);
    });
});

describe('CivRouter Back/Forward', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/');
        router = new TestRouter();
    });

    afterEach(() => {
        router.cleanup();
        history.replaceState(null, '', '/');
    });

    /** Renders `from`, moves the URL to `to` as Back/Forward would, and fires popstate with `state`. */
    function traverse(from: string, to: string, state: unknown = null) {
        router.show(from);
        history.replaceState(state, '', to);
        const before = router.navigations.length;
        window.dispatchEvent(new PopStateEvent('popstate', { state }));

        return router.navigations.slice(before);
    }

    it('renders an entry the browser created for a fragment, though it has no router state', () => {
        // /about -> #main (browser entry) -> / (router) -> Back.
        assert.deepEqual(traverse('/', '/about#main'), ['http://localhost/about#main']);
        assert.equal(router.routePath, '/about');
    });

    it('renders entries pushed by the router', () => {
        assert.deepEqual(traverse('/about', '/posts/a', { __type: 'routerState', path: '/posts/:slug' }), ['http://localhost/posts/a']);
    });

    it('only scrolls between anchors of the same view', () => {
        assert.deepEqual(traverse('/about', '/about#main'), []);
        assert.deepEqual(traverse('/about#main', '/about'), []);
        assert.deepEqual(traverse('/about#a', '/about#b'), []);
    });

    it('re-renders when only the search changes', () => {
        assert.deepEqual(traverse('/about?page=1', '/about?page=2'), ['http://localhost/about?page=2']);
    });

    it('ignores URLs matching no route', () => {
        assert.deepEqual(traverse('/', '/nowhere'), []);
    });
});

describe('CivRouter rebuildRoutes', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/');
        host = document.createElement('div');
        document.body.appendChild(host);
        router = new TestRouter();
        router.show('/');
    });

    afterEach(() => {
        router.cleanup();
        host.remove();
        history.replaceState(null, '', '/');
    });

    it('picks up routes added after the first match, parameterized ones included', () => {
        router.routes.push({ path: '/new', component: Page }, { path: '/tags/:tag', component: Page });
        assert.equal(click(link('<a href="/new">New</a>')).routed, false);

        router.rebuildRoutes();

        assert.equal(click(link('<a href="/new">New</a>')).routed, true);
        click(link('<a href="/tags/js">JS</a>'));
        assert.deepEqual(router.current?.routeParams, { tag: 'js' });
    });

    it('drops removed routes and keeps the others', () => {
        router.routes.splice(router.routes.findIndex((r) => r.path === '/about'), 1);
        router.rebuildRoutes();

        assert.equal(click(link('<a href="/about">About</a>')).routed, false);
        assert.equal(click(link('<a href="/posts/a">Post</a>')).routed, true);
    });

    it('follows the order of routes for routes with the same path', () => {
        const first = { path: '/about', component: Page, name: 'first' };
        router.routes.unshift(first);
        router.rebuildRoutes();
        router.show('/about');

        assert.equal(router.current?.route, first);
    });

    it('keeps the view on screen when its route is removed', () => {
        router.show('/about');
        router.routes.splice(router.routes.findIndex((r) => r.path === '/about'), 1);
        router.rebuildRoutes();

        assert.equal(router.routePath, '/about');
    });

    it('needs no call for changes made before the first match', () => {
        const fresh = new TestRouter();
        try {
            const route = { path: '/early', component: Page };
            fresh.routes.push(route);
            fresh.show('/early');

            assert.equal(fresh.current?.route, route);
            assert.equal(fresh.trieRouter.match('/early').length, 1);
        } finally {
            fresh.cleanup();
        }
    });

    it('drops routes registered on the trie directly', () => {
        router.trieRouter.register('/direct', { path: '/direct', component: Page });
        assert.equal(router.trieRouter.match('/direct').length, 1);

        router.rebuildRoutes();
        assert.equal(router.trieRouter.match('/direct').length, 0);
    });
});

describe('CivRouter route matching', () => {
    it('matches parameterized and rest routes registered in the same tick', () => {
        @Template(html`<div></div>`)
        class R extends CivRouter {
            routes: RouteDefinition[] = [];
            override async gotoPath() {
                return undefined;
            }
        }
        const r = new R();
        try {
            r.trieRouter.register('/posts/:slug', { component: Page, path: '/posts/:slug' });
            r.trieRouter.register('/::rest', { component: Page, path: '/::rest' });

            const [post] = r.trieRouter.match('/posts/hello');
            assert.equal(post?.[0].path, '/posts/:slug');
            assert.deepEqual(post?.[1], { slug: 'hello' });

            const [rest] = r.trieRouter.match('/a/b/c');
            assert.equal(rest?.[0].path, '/::rest');
            assert.deepEqual(rest?.[1], { rest: 'a/b/c' });
        } finally {
            r.cleanup();
        }
    });
});

describe('TrieRouter matching', () => {
    @Template(html`<div></div>`)
    class Bare extends CivRouter {
        routes: RouteDefinition[] = [];
        override async gotoPath() {
            return undefined;
        }
    }

    let bare: Bare;
    beforeEach(() => {
        bare = new Bare();
    });
    afterEach(() => {
        bare.cleanup();
    });

    /** Registers the paths, then returns [path, params] of every match for `url`, best first. */
    function matches(paths: string[], url: string) {
        for (const path of paths) bare.trieRouter.register(path, { path, component: Page });

        return bare.trieRouter.match(url).map(([route, params]) => [route.path, params]);
    }

    it('falls back to a top-level catch-all under a known prefix', () => {
        const routes = ['/zh', '/zh/posts/:slug', '/::rest'];

        assert.deepEqual(matches(routes, '/zh/nope'), [['/::rest', { rest: 'zh/nope' }]]);
        assert.deepEqual(bare.trieRouter.match('/zh/posts/a/b').map(([r, p]) => [r.path, p]), [['/::rest', { rest: 'zh/posts/a/b' }]]);
        assert.deepEqual(bare.trieRouter.match('/zh/posts/a').map(([r, p]) => [r.path, p]), [['/zh/posts/:slug', { slug: 'a' }]]);
        assert.deepEqual(bare.trieRouter.match('/zh').map(([r, p]) => [r.path, p]), [['/zh', {}]]);
    });

    it('prefers a static segment over a parameter', () => {
        const routes = ['/posts/new', '/posts/:slug'];

        assert.deepEqual(matches(routes, '/posts/new'), [['/posts/new', {}]]);
        assert.deepEqual(bare.trieRouter.match('/posts/x').map(([r, p]) => [r.path, p]), [['/posts/:slug', { slug: 'x' }]]);
    });

    it('backtracks from a static dead end to a parameter', () => {
        assert.deepEqual(matches(['/posts/new', '/posts/:slug/edit'], '/posts/new/edit'), [['/posts/:slug/edit', { slug: 'new' }]]);
    });

    it('backtracks from a static node that holds no route', () => {
        // `/posts` exists only as part of `/posts/:slug`.
        assert.deepEqual(matches(['/:lang', '/posts/:slug'], '/posts'), [['/:lang', { lang: 'posts' }]]);
    });

    it('picks the nearest catch-all', () => {
        const routes = ['/docs/::path', '/::rest'];

        assert.deepEqual(matches(routes, '/docs/a/b'), [['/docs/::path', { path: 'a/b' }]]);
        assert.deepEqual(bare.trieRouter.match('/other/a').map(([r, p]) => [r.path, p]), [['/::rest', { rest: 'other/a' }]]);
    });

    it('fills a catch-all with the actual, decoded segments', () => {
        // The dead end goes through `:slug`; the rest must hold the path, not the route's keys.
        assert.deepEqual(matches(['/posts/:slug', '/::rest'], '/posts/a%20b/c'), [['/::rest', { rest: 'posts/a b/c' }]]);
    });

    it('lists parameter matches before catch-all matches at the same level', () => {
        assert.deepEqual(matches(['/a/:x', '/a/::rest'], '/a/1'), [['/a/:x', { x: '1' }], ['/a/::rest', { rest: '1' }]]);
    });

    it('matches the root route and lets a catch-all take everything else', () => {
        const routes = ['/', '/::rest'];

        assert.deepEqual(matches(routes, '/'), [['/', {}]]);
        assert.deepEqual(bare.trieRouter.match('/x').map(([r, p]) => [r.path, p]), [['/::rest', { rest: 'x' }]]);
    });

    it('matches nothing when no route fits', () => {
        assert.deepEqual(matches(['/posts/:slug'], '/posts/a/b'), []);
    });
});
