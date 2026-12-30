import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    CivComponent, Defer, Reactive, RegistryRouter, ResolveComponents, RouteRegistry, Template, html, historyEvents,
    ParamValidationError, ResourceNotFoundError, RouteNotFoundError,
} from '@civkit/fe';
import type { Deferred, RouteReflection } from '@civkit/fe';

const app = new RouteRegistry();
const { Route, Param, RouteReflect } = app.decorators();

@Route('/')
@Template(html`<p>home</p>`)
class HomePage extends CivComponent { }

@Route('/posts/:slug')
@Template(html`<p>post</p>`)
class PostPage extends CivComponent {
    constructor(
        @Param('slug') public slug: string,
        @Param('page', { default: 1, validate: Number.isInteger }) public page: number,
        @RouteReflect() public route: RouteReflection,
    ) {
        super();
        if (slug === 'broken') {
            throw new Error('Cannot construct');
        }
    }
}

@Route('/slow/:id')
@Template(html`<p>slow</p>`)
class SlowPage extends CivComponent {
    loading: Deferred<void> = Defer();

    constructor(@RouteReflect() route: RouteReflection) {
        super();
        this.loading.promise.catch((err) => {
            if (!this._signal.aborted) {
                route.router.throw(err);
            }
        });
    }

    get disposed() {
        return this._signal.aborted;
    }
}

@Route('/go-home')
@Template(html`<p>going</p>`)
class GoHomePage extends CivComponent {
    static constructed: GoHomePage[] = [];

    constructor(@RouteReflect() route: RouteReflection) {
        super();
        GoHomePage.constructed.push(this);
        route.router.navigate('/', { replace: true });
    }
}

@Route('/kept')
@Template(html`<p>kept</p>`)
class KeptPage extends CivComponent {
    constructor(@RouteReflect() public route: RouteReflection) {
        super();
        route.reuse = true;
    }
}

@Route('/tracks/:id')
@Template(html`<p>track</p>`)
class TrackPage extends CivComponent {
    updates: string[] = [];

    constructor(@Param('id') public id: string, @Param('t') public t: string | undefined, @RouteReflect() public route: RouteReflection) {
        super();
        route.reuse = this.update.bind(this);
    }

    update(id: string, t: string | undefined, route: RouteReflection) {
        assert.equal(route, this.route);
        this.id = id;
        this.t = t;
        this.updates.push(t ? `${id}?t=${t}` : id);
    }
}

@Route('/jump/:to')
@Template(html`<p>jump</p>`)
class JumpPage extends CivComponent {
    constructor(@Param('to') to: string, @RouteReflect() public route: RouteReflection) {
        super();
        route.reuse = this.jump.bind(this);
    }

    jump(to: string) {
        if (to === 'home') {
            this.route.router.navigate('/', { replace: true });
        } else if (to === 'boom') {
            throw new Error('Cannot take this URL');
        }
    }
}

@Route('/fetching/:id')
@Template(html`<p>fetching</p>`)
class FetchingPage extends CivComponent {
    constructor(@RouteReflect() public route: RouteReflection) {
        super();
        route.loading = true;
    }
}

@Route('/404', { catch: RouteNotFoundError })
@Template(html`<p>not found</p>`)
class NotFoundPage extends CivComponent {
    constructor(@RouteReflect() public route: RouteReflection) {
        super();
    }
}

@Route('/oops', { catch: Error })
@Template(html`<p>error</p>`)
class ErrorPage extends CivComponent {
    constructor(@RouteReflect() public route: RouteReflection) {
        super();
    }
}

@Template(html`<p>lazy</p>`)
class LazyPage extends CivComponent {
    static constructed = 0;

    constructor() {
        super();
        LazyPage.constructed++;
    }
}
const lazyLoads: Record<string, Deferred<typeof LazyPage>> = {
    '/lazy': Defer(), '/lazy-again': Defer(), '/lazy-back': Defer(), '/lazy-twice': Defer(), '/lazy-busy': Defer(),
};
for (const path of Object.keys(lazyLoads)) {
    app.register({ path, load: () => lazyLoads[path].promise });
}

const admin = new RouteRegistry();

@admin.Route('/')
@Template(html`<p>admin home</p>`)
class AdminHome extends CivComponent { }

@admin.Route('/users/:id')
@Template(html`<p>user</p>`)
class UserPage extends CivComponent {
    constructor(@Param('id', { validate: Number.isInteger }) public id: number, @RouteReflect() public route: RouteReflection) {
        super();
    }
}

@admin.Route('/invalid', { catch: ParamValidationError })
@Template(html`<p>invalid</p>`)
class AdminInvalidPage extends CivComponent {
    constructor(@RouteReflect() public route: RouteReflection) {
        super();
    }
}

let adminRouters: AdminRouter[] = [];

@Template(html`<div></div>`)
class AdminRouter extends RegistryRouter {
    registry = admin;
    override stallUntil = 0;

    constructor() {
        super('/admin');
        adminRouters.push(this);
    }
}

@ResolveComponents({ 'ADMIN-ROUTER': AdminRouter })
@Route('/admin/::rest')
@Template(html`<section><h1>admin</h1><admin-router></admin-router></section>`)
class AdminShell extends CivComponent { }

@Template(html`<main></main>`)
class AppRouter extends RegistryRouter {
    registry = app;
    override stallUntil = 0;
}

@Template(html`<main><b *if="loading">busy</b></main>`)
class BusyRouter extends RegistryRouter {
    registry = app;
}

const side = new RouteRegistry();
@side.Route('/posts/:slug')
@Template(html`<aside>related</aside>`)
class RelatedPosts extends CivComponent { }

@Template(html`<div></div>`)
class SideRouter extends RegistryRouter {
    registry = side;
    override stallUntil = 0;
}

const bare = new RouteRegistry();
bare.register({ path: '/', component: HomePage });
bare.register({ path: '/posts/:slug', component: PostPage });
class BrokenCatchPage extends CivComponent {
    constructor() {
        super();
        throw new Error('Broken catch route');
    }
}
bare.register({ path: '/invalid', catch: ParamValidationError, component: BrokenCatchPage });
@Template(html`<div></div>`)
class BareRouter extends RegistryRouter {
    registry = bare;
    override stallUntil = 0;
}

const late = new RouteRegistry();
late.register({ path: '/posts/:slug', component: PostPage });
late.register({ path: '/404', catch: RouteNotFoundError, component: NotFoundPage });
@Template(html`<div></div>`)
class LateRouter extends RegistryRouter {
    registry = late;
    override stallUntil = 0;
}

const lateBare = new RouteRegistry();
@Template(html`<div></div>`)
class LateBareRouter extends RegistryRouter {
    registry = lateBare;
}

function disposed(component: CivComponent) {
    return Reflect.get(component, '_signal').aborted as boolean;
}

async function settle(rounds = 4) {
    for (let i = 0; i < rounds; i++) {
        await new Promise<void>((resolve) => setImmediate(() => requestAnimationFrame(() => resolve())));
    }
}

let mounted: RegistryRouter[] = [];

async function mount<T extends RegistryRouter>(router: T, at?: string) {
    if (at) {
        history.replaceState(null, '', at);
    }
    document.body.append(router.element);
    mounted.push(router);
    await settle();

    return router;
}

function shown<T>(router: RegistryRouter, cls: new (...args: any[]) => T): T {
    const component = router.current?.component;
    assert.ok(component instanceof cls, `${router.constructor.name} shows ${component?.constructor.name}, not ${cls.name}`);

    return component as T;
}

function clickLink(href: string, within: Element) {
    const a = document.createElement('a');
    a.href = href;
    within.append(a);
    let reached: boolean | undefined;
    // Reached only by a click no router took; also stops jsdom's own navigation.
    const probe = (ev: Event) => {
        reached = !ev.defaultPrevented;
        ev.preventDefault();
    };
    window.addEventListener('click', probe, { once: true });
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 }));
    window.removeEventListener('click', probe);
    a.remove();

    return reached !== true;
}

async function back() {
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    history.back();
    await popped;
}

/**
 * Stands in for the browser's `document.startViewTransition()`: keeps each update for the test to call, as the browser
 * would once it has taken the page as it is, and settles the transition's promises with it.
 */
function fakeViewTransitions() {
    const updates: (() => Promise<void>)[] = [];
    Reflect.set(document, 'startViewTransition', (update: () => unknown) => {
        const done = Defer<void>();
        updates.push(async () => {
            try {
                await update();
                done.resolve();
            } catch (err) {
                done.reject(err);
                throw err;
            }
        });

        return { updateCallbackDone: done.promise, ready: done.promise, finished: done.promise };
    });

    return updates;
}

describe('RegistryRouter', () => {
    afterEach(() => {
        for (const router of mounted) {
            router.cleanup();
            router.element.remove();
        }
        mounted = [];
        adminRouters = [];
        // A new entry: no forward entries left for the next test's history to count.
        history.pushState(null, '', '/');
    });

    it('shows the route at the location once in the document, with its parameters, query and context', async () => {
        history.replaceState(null, '', '/posts/hello%20world?page=2');
        const before = history.length;
        const router = await mount(new AppRouter());

        const page = shown(router, PostPage);
        assert.equal(page.slug, 'hello world');
        assert.equal(page.page, 2);
        assert.equal(page.route.path, '/posts/:slug');
        assert.deepEqual(page.route.params, { slug: 'hello world' });
        assert.equal(page.route.url.searchParams.get('page'), '2');
        assert.deepEqual(page.route.input, { page: '2', slug: 'hello world' });
        assert.equal(page.route.router, router);
        assert.equal(page.route.definition, app.match('/posts/x')?.definition);
        assert.equal(disposed(page), false);
        assert.ok(page.element.isConnected);
        assert.ok(router.element.contains(page.element));
        assert.equal(history.length, before);
    });

    it('reflects the input as the query with the route\'s parameters over it, its static ones last', async () => {
        const router = await mount(new AppRouter(), '/posts/a?slug=q&tag=x&tag=y&page=3');
        const page = shown(router, PostPage);
        assert.equal(page.slug, 'a');
        assert.deepEqual(page.route.input, { slug: 'a', tag: ['x', 'y'], page: '3' });

        app.register({ path: '/docs/:slug', component: PostPage, params: { slug: 'fixed', section: 'docs' } });
        await settle(1);
        router.navigate('/docs/b?section=q&page=4');
        const doc = shown(router, PostPage);
        assert.equal(doc.slug, 'fixed');
        assert.deepEqual(doc.route.params, { slug: 'b' });
        assert.deepEqual(doc.route.input, { slug: 'fixed', section: 'docs', page: '4' });
    });

    it('follows links it has a route for into a new history entry, leaving the route it was on', async () => {
        const router = await mount(new AppRouter(), '/');
        const home = shown(router, HomePage);
        const before = history.length;

        assert.equal(clickLink('/posts/a', router.element), true);
        assert.equal(location.pathname, '/posts/a');
        assert.equal(history.length, before + 1);
        const page = shown(router, PostPage);
        await settle();
        assert.ok(page.element.isConnected);
        assert.equal(home.element.isConnected, false);

        assert.equal(clickLink('/elsewhere.pdf', router.element), false);
        assert.equal(location.pathname, '/posts/a');
        // Outside the router's element: not its link.
        assert.equal(clickLink('/', document.body), false);
        assert.equal(location.pathname, '/posts/a');
    });

    it('keeps the component while the route and its input stay, and constructs anew once they change', async () => {
        const router = await mount(new AppRouter(), '/posts/a');
        const first = shown(router, PostPage);

        router.navigate('/posts/a#comments');
        assert.equal(shown(router, PostPage), first);

        router.navigate('/posts/a?page=2');
        const second = shown(router, PostPage);
        assert.notEqual(second, first);
        assert.equal(second.page, 2);

        router.navigate('/posts/b?page=2');
        assert.equal(shown(router, PostPage).slug, 'b');
        await settle();
        assert.equal(disposed(first), true);
        assert.equal(disposed(second), true);
    });

    it('keeps a component that switched reuse on in its inventory, to show whenever its route matches', async () => {
        const router = await mount(new AppRouter(), '/posts/a');
        const a = shown(router, PostPage);
        assert.equal(a.route.reuse, false);
        a.route.reuse = true;
        assert.equal(router.inventory.get(a.route.definition)?.component, a);

        router.navigate('/posts/b?page=2');
        assert.equal(shown(router, PostPage), a);
        assert.equal(a.slug, 'a');
        assert.deepEqual(a.route.params, { slug: 'b' });
        assert.equal(a.route.url.searchParams.get('page'), '2');

        router.navigate('/');
        shown(router, HomePage);
        await settle();
        assert.equal(a.element.isConnected, false);
        assert.equal(disposed(a), false);
        assert.equal(router.inventory.get(a.route.definition)?.component, a);

        router.navigate('/posts/c');
        assert.equal(shown(router, PostPage), a);
        assert.deepEqual(a.route.params, { slug: 'c' });
        assert.equal(router.inventory.get(a.route.definition)?.component, a);
        await settle();
        assert.ok(a.element.isConnected);

        router.navigate('/');
        router.navigate('/posts/d');
        await settle();
        assert.equal(shown(router, PostPage), a);
        assert.ok(a.element.isConnected);

        a.route.dispose();
        assert.equal(a.route.reuse, false);
        assert.equal(router.inventory.size, 0);
        router.navigate('/');
        await settle();
        assert.equal(disposed(a), true);

        router.navigate('/kept');
        const kept = shown(router, KeptPage);
        assert.equal(router.inventory.get(kept.route.definition)?.component, kept);
        router.navigate('/');
        router.navigate('/kept');
        assert.equal(shown(router, KeptPage), kept);

        router.navigate('/nowhere');
        const notFound = shown(router, NotFoundPage);
        assert.throws(() => {
            notFound.route.reuse = true;
        }, /catch route is not reused/);

        router.cleanup();
        assert.equal(disposed(kept), true);
        assert.equal(router.inventory.size, 0);
    });

    it('calls a reused component\'s reuse function with its constructor\'s arguments for each new URL of its route', async () => {
        const router = await mount(new AppRouter(), '/tracks/1');
        const track = shown(router, TrackPage);
        assert.equal(track.id, '1');
        assert.deepEqual(track.updates, []);

        router.navigate('/tracks/2');
        assert.equal(shown(router, TrackPage), track);
        assert.equal(track.id, '2');

        // The same URL again is no change; another query is.
        router.navigate('/tracks/2');
        router.navigate('/tracks/2?t=30');
        assert.equal(track.t, '30');
        assert.deepEqual(track.updates, ['2', '2?t=30']);

        // Shown again from the inventory, after leaving the document or within the frame it left in.
        router.navigate('/');
        await settle();
        router.navigate('/tracks/3');
        assert.deepEqual(track.updates, ['2', '2?t=30', '3']);
        router.navigate('/');
        router.navigate('/tracks/4');
        assert.deepEqual(track.updates, ['2', '2?t=30', '3', '4']);
        // Back on the URL it was left on: no change.
        router.navigate('/');
        router.navigate('/tracks/4');
        assert.deepEqual(track.updates, ['2', '2?t=30', '3', '4']);
        await settle();
        assert.equal(shown(router, TrackPage), track);
        assert.ok(track.element.isConnected);
    });

    it('lets a reuse function navigate or fail as a constructor would, on screen or shown again', async () => {
        const router = await mount(new AppRouter(), '/jump/start');
        const jump = shown(router, JumpPage);
        const errors: unknown[] = [];
        router.on('error', (err: unknown) => errors.push(err));

        router.navigate('/jump/home');
        shown(router, HomePage);
        assert.equal(location.pathname, '/');
        await settle();
        assert.equal(jump.element.isConnected, false);
        assert.equal(disposed(jump), false);

        router.navigate('/jump/again');
        await settle();
        assert.equal(shown(router, JumpPage), jump);
        router.navigate('/jump/boom');
        const error = shown(router, ErrorPage);
        assert.equal((error.route.failure?.error as Error).message, 'Cannot take this URL');
        assert.equal(error.route.failure?.url.pathname, '/jump/boom');
        assert.equal(location.pathname, '/oops');

        // Off screen, left for another route a while ago.
        router.navigate('/jump/fine');
        router.navigate('/');
        await settle();
        assert.equal(jump.element.isConnected, false);
        router.navigate('/jump/boom');
        const again = shown(router, ErrorPage);
        assert.notEqual(again, error);
        assert.equal(again.route.failure?.url.pathname, '/jump/boom');
        assert.equal(location.pathname, '/oops');
        await settle();
        assert.equal(jump.element.isConnected, false);
        assert.equal(disposed(jump), false);
        assert.deepEqual(errors, []);
    });

    it('puts a route on screen in a view transition, the page left as it was until the browser calls back', async () => {
        const transitions = fakeViewTransitions();
        try {
            const router = await mount(new AppRouter(), '/');
            const home = shown(router, HomePage);
            // Not the first route shown.
            assert.equal(transitions.length, 0);

            router.navigate('/posts/a');
            const post = shown(router, PostPage);
            assert.equal(transitions.length, 1);
            await settle();
            assert.ok(home.element.isConnected);
            assert.equal(post.element.isConnected, false);
            // The browser runs no frames during the update callback: the page has changed once it returns.
            const update = transitions[0]();
            assert.ok(post.element.isConnected);
            assert.equal(home.element.isConnected, false);
            assert.equal(disposed(home), true);
            await update;

            // Overtaken before the browser called back: never on screen, and gone at once. The transition under
            // way shows the last one: a new one would skip it.
            router.navigate('/posts/b');
            const b = shown(router, PostPage);
            router.navigate('/posts/c');
            const c = shown(router, PostPage);
            assert.equal(disposed(b), true);
            assert.equal(transitions.length, 2);
            await transitions[1]();
            assert.ok(c.element.isConnected);
            assert.equal(post.element.isConnected, false);

            // A route can opt out.
            app.register({ path: '/plain', component: AdminHome, transition: false });
            await settle(1);
            router.navigate('/plain');
            const plain = shown(router, AdminHome);
            assert.equal(transitions.length, 2);
            await settle();
            assert.ok(plain.element.isConnected);

            // Back, already animated by the browser (a swipe), is not animated again.
            window.addEventListener('popstate', (ev) => {
                Object.defineProperty(ev, 'hasUAVisualTransition', { value: true });
            }, { once: true, capture: true });
            await back();
            const again = shown(router, PostPage);
            assert.equal(transitions.length, 2);
            await settle();
            assert.ok(again.element.isConnected);

            // The component decides on its reflection, either way.
            @Template(html`<p>quiet</p>`)
            class QuietPage extends CivComponent {
                constructor(@Param('mode') mode: string, @RouteReflect() route: RouteReflection) {
                    super();
                    route.transition = mode === 'on';
                }
            }
            app.register({ path: '/quiet/:mode', component: QuietPage });
            app.register({ path: '/loud/:mode', component: QuietPage, transition: false });
            await settle(1);
            router.navigate('/quiet/off');
            shown(router, QuietPage);
            assert.equal(transitions.length, 2);
            await settle();
            router.navigate('/loud/on');
            shown(router, QuietPage);
            assert.equal(transitions.length, 3);
            await transitions[2]();
        } finally {
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('has the incoming page rendered once a view transition\'s update returns, components within on their next tick', async () => {
        @Template(html`<h2>{{ title }}</h2>`)
        class ArticleCard extends CivComponent {
            title = 'no title given';
        }
        @ResolveComponents({ 'ARTICLE-CARD': ArticleCard })
        @Template(html`<section><h1>{{ heading }}</h1><article-card .title="cardTitle"></article-card></section>`)
        class ArticlePage extends CivComponent {
            heading = 'article heading';
            cardTitle = 'card title';
        }
        app.register({ path: '/article', component: ArticlePage });
        const transitions = fakeViewTransitions();
        try {
            const router = await mount(new AppRouter(), '/');
            router.navigate('/article');
            const page = shown(router, ArticlePage);
            assert.equal(transitions.length, 1);
            // Rendered on its own tick and frame, which the browser does not run during the update.
            assert.doesNotMatch(page.element.textContent ?? '', /card title/);
            // The browser has the transition active while it calls back: components digest without waiting.
            Reflect.set(document, 'activeViewTransition', {});
            try {
                transitions[0]();
            } finally {
                Reflect.deleteProperty(document, 'activeViewTransition');
            }
            assert.ok(page.element.isConnected);
            assert.match(page.element.textContent ?? '', /article heading/);
            await settle();
            assert.match(page.element.textContent ?? '', /card title/);
        } finally {
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('changes a reused component on screen in a view transition, its reuse function called from the update', async () => {
        @Template(html`<p>{{ id }}</p>`)
        class ChapterPage extends CivComponent {
            @Reactive
            id: string;

            constructor(@Param('id') id: string, @RouteReflect() public route: RouteReflection) {
                super();
                this.id = id;
                route.reuse = this.turn.bind(this);
            }

            turn(id: string) {
                if (id === 'bad') {
                    throw new Error('No such chapter');
                }
                this.id = id;
            }
        }
        app.register({ path: '/chapters/:id', component: ChapterPage });
        const transitions = fakeViewTransitions();
        try {
            const router = await mount(new AppRouter(), '/chapters/1');
            const chapter = shown(router, ChapterPage);
            assert.equal(chapter.element.textContent, '1');

            router.navigate('/chapters/2');
            assert.equal(transitions.length, 1);
            assert.equal(chapter.route.params.id, '2');
            // Not called until the browser has taken the page as it is.
            await settle();
            assert.equal(chapter.id, '1');
            assert.equal(chapter.element.textContent, '1');
            await transitions[0]();
            assert.equal(shown(router, ChapterPage), chapter);
            assert.equal(chapter.element.textContent, '2');

            // A failure goes to the catch route, as from the constructor: in the same transition, which a new one
            // would skip.
            router.navigate('/chapters/bad');
            await transitions[1]();
            assert.equal(transitions.length, 2);
            const error = shown(router, ErrorPage);
            assert.ok(error.element.isConnected);
            assert.equal((error.route.failure?.error as Error).message, 'No such chapter');
            assert.equal(error.route.failure?.url.pathname, '/chapters/bad');
            assert.equal(location.pathname, '/oops');
        } finally {
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('holds a view transition until the components a page creates with what it loaded are rendered too', async () => {
        @Template(html`<h3>{{ label }}</h3>`)
        class ShelfCard extends CivComponent {
            label = 'shelf card';
        }
        @ResolveComponents({ 'SHELF-CARD': ShelfCard })
        @Template(html`<div><p>shelf</p><section *if="ready"><shelf-card></shelf-card></section></div>`)
        class ShelfPage extends CivComponent {
            @Reactive
            ready = false;

            constructor(@RouteReflect() public route: RouteReflection) {
                super();
                route.loading = true;
            }

            loaded() {
                this.ready = true;
                this.route.loading = false;
            }
        }
        app.register({ path: '/shelf', component: ShelfPage });
        const transitions = fakeViewTransitions();
        try {
            const router = await mount(new AppRouter(), '/');
            router.navigate('/shelf');
            const shelf = shown(router, ShelfPage);
            // Active through the update, as in the browser.
            Reflect.set(document, 'activeViewTransition', {});
            const update = transitions[0]();
            shelf.loaded();
            await update;
            assert.match(shelf.element.textContent ?? '', /shelf card/);
        } finally {
            Reflect.deleteProperty(document, 'activeViewTransition');
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('holds a view transition while the component put on screen is loading, new or reused', async () => {
        @Template(html`<p>{{ id }}</p>`)
        class ScenePage extends CivComponent {
            @Reactive
            id: string;

            constructor(@Param('id') id: string, @RouteReflect() public route: RouteReflection) {
                super();
                this.id = id;
                route.loading = true;
                route.reuse = this.turn.bind(this);
            }

            turn(id: string) {
                this.id = id;
                this.route.loading = true;
            }
        }
        app.register({ path: '/scenes/:id', component: ScenePage });
        const transitions = fakeViewTransitions();
        let held = false;
        const hold = (update: () => unknown) => {
            held = true;
            const done = Promise.resolve(update()).then(() => {
                held = false;
            });

            return done;
        };
        try {
            const router = await mount(new AppRouter(), '/');

            // Constructed loading.
            router.navigate('/scenes/1');
            const scene = shown(router, ScenePage);
            const first = hold(transitions[0]);
            await settle();
            assert.equal(held, true);
            scene.route.loading = false;
            await first;
            assert.ok(scene.element.isConnected);
            assert.equal(scene.element.textContent, '1');

            // Reused on screen, its reuse function loading.
            router.navigate('/scenes/2');
            const second = hold(transitions[1]);
            await settle();
            assert.equal(held, true);
            assert.equal(scene.element.textContent, '2');
            scene.route.loading = false;
            await second;

            // Not loading: the update is done once it returns.
            router.navigate('/');
            await hold(transitions[2]);
            assert.ok(shown(router, HomePage).element.isConnected);
        } finally {
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('puts a navigation made during a view transition\'s update in it, even from a page failing as it loads', async () => {
        @Template(html`<p>failing</p>`)
        class FailingPage extends CivComponent {
            constructor(@RouteReflect() public route: RouteReflection) {
                super();
                route.loading = true;
            }

            fail() {
                this.route.router.throw(new Error('Load failed'));
            }
        }
        app.register({ path: '/failing', component: FailingPage });
        const transitions = fakeViewTransitions();
        try {
            const router = await mount(new AppRouter(), '/');
            router.navigate('/failing');
            const page = shown(router, FailingPage);
            Reflect.set(document, 'activeViewTransition', {});
            const update = transitions[0]();
            await settle();
            page.fail();
            // It waited for the failed page to load, which it never does: it shows the catch route instead.
            await update;
            assert.equal(transitions.length, 1);
            const error = shown(router, ErrorPage);
            assert.equal((error.route.failure?.error as Error).message, 'Load failed');
            assert.ok(error.element.isConnected);
            assert.equal(page.element.isConnected, false);
        } finally {
            Reflect.deleteProperty(document, 'activeViewTransition');
            Reflect.deleteProperty(document, 'startViewTransition');
        }
    });

    it('follows Back and Forward', async () => {
        const router = await mount(new AppRouter(), '/');
        router.navigate('/posts/a');
        shown(router, PostPage);
        await back();
        shown(router, HomePage);
        assert.equal(location.pathname, '/');
    });

    it('follows the history whoever writes it, through the shared historyEvents', async () => {
        const router = await mount(new AppRouter(), '/');
        const heard: string[] = [];
        const listener = (ev: Event) => heard.push(ev.type);
        historyEvents.addEventListener('pushState', listener);
        historyEvents.addEventListener('replaceState', listener);

        history.pushState(null, '', '/posts/a');
        shown(router, PostPage);
        history.replaceState(null, '', '/posts/b');
        assert.equal(shown(router, PostPage).slug, 'b');
        assert.deepEqual(heard, ['pushState', 'replaceState']);

        historyEvents.removeEventListener('pushState', listener);
        historyEvents.removeEventListener('replaceState', listener);
    });

    it('redirects a route that cannot be opened to its catch route, in place of its history entry', async () => {
        const router = await mount(new AppRouter(), '/');
        const before = history.length;

        router.navigate('/posts/broken');
        assert.equal(location.pathname, '/oops');
        assert.equal(history.length, before + 1);
        let failure = shown(router, ErrorPage).route.failure!;
        assert.equal((failure.error as Error).message, 'Cannot construct');
        assert.equal(failure.url.pathname, '/posts/broken');
        assert.equal(failure.router, router);

        router.navigate('/nowhere');
        assert.equal(location.pathname, '/404');
        failure = shown(router, NotFoundPage).route.failure!;
        assert.ok(failure.error instanceof RouteNotFoundError);

        router.navigate('/posts/a?page=x');
        assert.equal(location.pathname, '/oops');
        assert.ok(shown(router, ErrorPage).route.failure?.error instanceof ParamValidationError);
        assert.equal(history.length, before + 3);

        await back();
        assert.equal(location.pathname, '/404');
        assert.equal(shown(router, NotFoundPage).route.failure, undefined);
    });

    it('leaves a component on screen to itself, which goes to the catch route by asking', async () => {
        const router = await mount(new AppRouter(), '/');
        router.navigate('/slow/1');
        const before = history.length;
        const page = shown(router, SlowPage);

        page.emit('error', new Error('own business'));
        assert.equal(location.pathname, '/slow/1');
        assert.equal(shown(router, SlowPage), page);

        page.loading.reject(new ResourceNotFoundError({ message: 'No such thing' }));
        await settle(1);
        assert.equal(location.pathname, '/oops');
        assert.equal(history.length, before);
        const failure = shown(router, ErrorPage).route.failure!;
        assert.ok(failure.error instanceof ResourceNotFoundError);
        assert.equal(failure.url.pathname, '/slow/1');
        await settle();
        assert.equal(page.disposed, true);

        router.navigate('/slow/2');
        const left = shown(router, SlowPage);
        router.navigate('/');
        await settle();
        left.loading.reject(new Error('too late'));
        await settle(1);
        shown(router, HomePage);
        assert.equal(location.pathname, '/');
    });

    it('emits a failure it has no catch route for, and shows nothing for a URL it has no route for', async () => {
        history.replaceState(null, '', '/posts/broken');
        const router = new BareRouter();
        const errors: unknown[] = [];
        router.on('error', (err: unknown) => errors.push(err));
        await mount(router);
        assert.equal(errors.length, 1);
        assert.equal((errors[0] as Error).message, 'Cannot construct');
        assert.equal(router.current, undefined);
        assert.equal(location.pathname, '/posts/broken');

        router.navigate('/');
        shown(router, HomePage);
        router.navigate('/nowhere');
        assert.equal(router.current, undefined);
        assert.equal(errors.length, 1);

        router.navigate('/posts/a?page=x');
        assert.equal(location.pathname, '/invalid');
        assert.equal(errors.length, 2);
        assert.equal((errors[1] as Error).message, 'Broken catch route');
    });

    it('keeps a lazy route\'s module loading behind the route on screen, and drops it for a newer URL', async () => {
        const router = await mount(new AppRouter(), '/');
        router.navigate('/lazy');
        shown(router, HomePage);
        lazyLoads['/lazy'].resolve(LazyPage);
        await settle(1);
        shown(router, LazyPage);

        assert.equal(LazyPage.constructed, 1);

        router.navigate('/lazy-again');
        router.navigate('/posts/a');
        lazyLoads['/lazy-again'].resolve(LazyPage);
        await settle(1);
        shown(router, PostPage);
        assert.equal(LazyPage.constructed, 1);
    });

    it('is loading, reactively, while a route\'s module loads and while the shown component\'s reflection says so', async () => {
        const router = await mount(new BusyRouter(), '/');
        const busy = () => router.element.querySelector('b')?.textContent === 'busy';
        assert.equal(router.loading, false);
        assert.equal(busy(), false);

        router.navigate('/fetching/1');
        const fetching = shown(router, FetchingPage);
        assert.equal(router.loading, true);
        await settle();
        assert.equal(busy(), true);

        fetching.route.loading = false;
        assert.equal(router.loading, false);
        await settle();
        assert.equal(busy(), false);

        // Turned on again, then left while on: the flag follows the route shown.
        fetching.route.loading = true;
        router.navigate('/');
        assert.equal(router.loading, false);
        assert.equal(fetching.route.loading, true);
        await settle();
        assert.equal(busy(), false);

        router.navigate('/fetching/2');
        const second = shown(router, FetchingPage);
        // The component left reports late: the router is not concerned.
        fetching.route.loading = false;
        assert.equal(router.loading, true);
        second.route.loading = false;
        assert.equal(router.loading, false);
    });

    it('stays loading while a route\'s module loads, whatever the component on screen reports', async () => {
        const router = await mount(new AppRouter(), '/fetching/3');
        const fetching = shown(router, FetchingPage);
        assert.equal(router.loading, true);

        router.navigate('/lazy-busy');
        fetching.route.loading = false;
        shown(router, FetchingPage);
        assert.equal(router.loading, true);

        lazyLoads['/lazy-busy'].resolve(LazyPage);
        await settle(1);
        shown(router, LazyPage);
        assert.equal(router.loading, false);

        // A newer navigation drops a module still loading, and the flag with it.
        const pending = Defer<typeof LazyPage>();
        app.register({ path: '/lazy-dropped', load: () => pending.promise });
        router.navigate('/lazy-dropped');
        assert.equal(router.loading, true);
        router.navigate('/');
        shown(router, HomePage);
        assert.equal(router.loading, false);
    });

    it('tries a route registered later on its URL, back from the catch route the URL gave way to', async () => {
        const router = await mount(new LateRouter(), '/later?x=1');
        const notFound = shown(router, NotFoundPage);
        assert.equal(location.pathname, '/404');
        const before = history.length;

        // A route that does not take the URL changes nothing.
        late.register({ path: '/elsewhere', component: AdminHome });
        await settle(1);
        assert.equal(shown(router, NotFoundPage), notFound);
        assert.equal(location.pathname, '/404');

        late.register({ path: '/later', component: HomePage });
        shown(router, NotFoundPage);
        await settle(1);
        shown(router, HomePage);
        assert.equal(`${location.pathname}${location.search}`, '/later?x=1');
        assert.equal(history.length, before);
        await settle();
        assert.equal(disposed(notFound), true);
    });

    it('switches to a route registered later that matches its URL better, and keeps the one shown otherwise', async () => {
        const router = await mount(new LateRouter(), '/posts/new');
        const post = shown(router, PostPage);

        late.register({ path: '/posts/:slug/comments', component: AdminHome });
        await settle(1);
        assert.equal(shown(router, PostPage), post);

        late.register({ path: '/posts/new', component: HomePage });
        await settle(1);
        shown(router, HomePage);
        assert.equal(location.pathname, '/posts/new');
        await settle();
        assert.equal(disposed(post), true);
    });

    it('waits, loading, for a route registered in time for a URL without one, keeping the route on screen', async () => {
        const router = await mount(new LateBareRouter(), '/someday');
        assert.equal(router.current, undefined);
        assert.equal(router.loading, true);

        lateBare.register({ path: '/someday', component: HomePage });
        await settle(1);
        const home = shown(router, HomePage);
        assert.equal(router.loading, false);
        assert.ok(router.element.contains(home.element));

        router.navigate('/soon/1');
        assert.equal(shown(router, HomePage), home);
        assert.equal(router.loading, true);
        assert.equal(location.pathname, '/soon/1');
        lateBare.register({ path: '/soon/:id', component: AdminHome });
        await settle(1);
        shown(router, AdminHome);
        assert.equal(router.loading, false);
    });

    it('reports a URL not found once no route took it in time', async () => {
        const router = new LateRouter();
        router.stallUntil = performance.now() + 100;
        await mount(router, '/never');
        assert.equal(router.current, undefined);
        assert.equal(router.loading, true);
        assert.equal(location.pathname, '/never');

        await new Promise((resolve) => setTimeout(resolve, 150));
        const notFound = shown(router, NotFoundPage);
        assert.equal(router.loading, false);
        assert.equal(location.pathname, '/404');
        assert.equal(notFound.route.failure?.url.pathname, '/never');
    });

    it('shows only the navigation still current, whatever comes back late', async () => {
        const router = await mount(new AppRouter(), '/');
        const home = shown(router, HomePage);
        const constructed = LazyPage.constructed;

        router.navigate('/lazy-back');
        router.navigate('/');
        lazyLoads['/lazy-back'].resolve(LazyPage);
        await settle(1);
        assert.equal(shown(router, HomePage), home);
        assert.equal(location.pathname, '/');

        router.navigate('/lazy-twice');
        router.navigate('/lazy-twice#again');
        lazyLoads['/lazy-twice'].resolve(LazyPage);
        await settle(1);
        shown(router, LazyPage);
        assert.equal(LazyPage.constructed, constructed + 1);

        router.navigate('/go-home');
        assert.equal(location.pathname, '/');
        shown(router, HomePage);
        const [going] = GoHomePage.constructed;
        assert.ok(going);
        assert.equal(disposed(going), true);
    });

    it('runs a router in a route\'s component on its own base, and keeps the route while that router navigates', async () => {
        const router = await mount(new AppRouter(), '/admin/users/7');
        const shell = shown(router, AdminShell);
        assert.equal(adminRouters.length, 1);
        const [inner] = adminRouters;
        assert.equal(inner.base, '/admin');
        assert.match(router.anchor.data, /Civ Registry Router Anchor AppRouter-\w+ \/ #\d+/);
        assert.match(inner.anchor.data, /Civ Registry Router Anchor AdminRouter-\w+ \/admin #\d+/);
        assert.ok(shell.element.contains(inner.element));

        const user = shown(inner, UserPage);
        assert.equal(user.id, 7);
        assert.equal(user.route.router.base, '/admin');
        assert.equal(user.route.path, '/users/:id');

        const reachedShell: string[] = [];
        shell.element.addEventListener('click', (ev) => reachedShell.push((ev.target as HTMLAnchorElement).pathname));
        // The inner router's link: taken there, never reaching the outer router.
        assert.equal(clickLink('/admin', inner.element), true);
        assert.deepEqual(reachedShell, []);
        assert.equal(shown(router, AdminShell), shell);
        shown(inner, AdminHome);
        await settle();
        assert.equal(disposed(user), true);

        router.navigate('/admin/users/x');
        assert.equal(location.pathname, '/admin/invalid');
        assert.equal(shown(router, AdminShell), shell);
        assert.ok(shown(inner, AdminInvalidPage).route.failure?.error instanceof ParamValidationError);

        router.navigate('/admin/nowhere');
        assert.equal(location.pathname, '/admin/nowhere');
        assert.equal(shown(router, AdminShell), shell);
        assert.equal(inner.current, undefined);

        // Not the inner router's link: on to the outer router.
        assert.equal(clickLink('/posts/a', inner.element), true);
        assert.deepEqual(reachedShell, ['/posts/a']);
        shown(router, PostPage);
        await settle();
        assert.equal(inner.element.isConnected, false);
        assert.equal(disposed(shell), true);
        router.navigate('/admin');
        await settle();
        assert.equal(inner.current, undefined);
        assert.equal(adminRouters.length, 2);
        shown(adminRouters[1], AdminHome);
    });

    it('shares the URL with other routers on the page, knowing nothing of them, writing the history once', async () => {
        const main = await mount(new AppRouter(), '/');
        const aside = await mount(new SideRouter());
        shown(main, HomePage);
        assert.equal(aside.current, undefined);

        const before = history.length;
        assert.equal(clickLink('/posts/a', main.element), true);
        assert.equal(history.length, before + 1);
        shown(main, PostPage);
        const related = shown(aside, RelatedPosts);
        await settle();

        main.navigate('/');
        shown(main, HomePage);
        assert.equal(aside.current, undefined);
        assert.equal(related.element.isConnected, true);
        await settle();
        assert.equal(related.element.isConnected, false);

        main.navigate('/nowhere');
        assert.equal(location.pathname, '/404');
        shown(main, NotFoundPage);
        assert.equal(aside.current, undefined);
    });

    it('lives under the base it is constructed with', async () => {
        const router = new AppRouter('/app/');
        assert.equal(router.base, '/app');
        await mount(router, '/app/posts/a');
        assert.equal(shown(router, PostPage).route.router.base, '/app');

        router.navigate('/app/nowhere');
        assert.equal(location.pathname, '/app/404');
        shown(router, NotFoundPage);

        router.navigate('/elsewhere');
        assert.equal(router.current, undefined);
    });
});
