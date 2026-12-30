import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    RouteRegistry, Coercible, Prop,
    ParamValidationError, RouteNotFoundError, ResourceNotFoundError, ApplicationError,
} from '@civkit/fe';

function open<T>(registry: RouteRegistry, url: string, reflection?: unknown) {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    const match = registry.match(pathname);
    assert.ok(match, `No route at ${pathname}`);

    return registry.construct<T & object>(match, { query: searchParams, reflection }) as T;
}

describe('RouteRegistry', () => {
    it('constructs a route component with its parameters, whole-input Coercible and reflection, from a match', () => {
        const registry = new RouteRegistry();
        const { Route, Param, RouteReflect } = registry.decorators();

        class Api { }
        class Query extends Coercible {
            @Prop({ default: 1, validate: (n: number) => Number.isInteger(n) && n >= 1 })
            page!: number;
        }

        @Route('posts/:slug')
        class PostPage {
            constructor(
                @Param('slug') public slug: string,
                @Param('tag', { arrayOf: String, default: [] }) public tags: string[],
                public query: Query,
                @RouteReflect() public reflection: object,
                public api: Api,
                public plain: string,
                @Param('missing', { required: false, type: Number, validate: () => false }) public optional?: number,
            ) { }
        }

        const match = registry.match('/posts/hello')!;
        assert.equal(match.definition.component, PostPage);
        assert.equal(match.path, '/posts/:slug');
        assert.deepEqual(match.params, { slug: 'hello' });

        const reflection = {};
        const page = registry.construct<PostPage>(match, { query: new URLSearchParams('page=3&tag=a&tag=b&slug=query'), reflection });
        assert.ok(page instanceof PostPage);
        assert.equal(page.slug, 'hello');
        assert.deepEqual(page.tags, ['a', 'b']);
        assert.ok(page.query instanceof Query);
        assert.equal(page.query.page, 3);
        assert.equal(page.reflection, reflection);
        assert.equal(page.api, undefined);
        assert.equal(page.plain, undefined);
        assert.equal(page.optional, undefined);
    });

    it('gives a route\'s static params to its parameters as from the URL, over the path\'s and the query\'s', () => {
        const registry = new RouteRegistry();
        const { Param } = registry.decorators();

        class DocPage {
            constructor(
                @Param('section') public section: string,
                @Param('id') public id: number,
                @Param('lang') public lang: string,
            ) { }
        }
        registry.register({ path: '/guide/:id', component: DocPage, params: { section: 'guide', lang: 'en' } });
        registry.register({ path: '/api/:id', component: DocPage, params: { section: 'api', id: '0' } });

        const guide = open<DocPage>(registry, '/guide/3?section=other&lang=fr');
        assert.equal(guide.section, 'guide');
        assert.equal(guide.id, 3);
        assert.equal(guide.lang, 'en');
        const api = open<DocPage>(registry, '/api/7?lang=fr');
        assert.equal(api.section, 'api');
        assert.equal(api.id, 0);
        assert.equal(api.lang, 'fr');
    });

    it('emits register once on the next tick, however many routes were registered', async () => {
        const registry = new RouteRegistry();
        let emitted = 0;
        registry.addEventListener('register', () => {
            emitted++;
        });
        class Page { }
        registry.register({ path: '/a', component: Page });
        registry.register({ path: '/b', component: Page });
        assert.equal(emitted, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(emitted, 1);

        registry.register({ path: '/c', component: Page });
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(emitted, 2);
    });

    it('rejects input the parameters do not take, as a ParamValidationError', () => {
        const registry = new RouteRegistry();
        const { Route, Param } = registry.decorators();

        @Route('/pages/:page')
        class Paged {
            constructor(@Param('page', { validate: (n: number) => n >= 1 }) public page: number) { }
        }
        void Paged;

        assert.throws(() => open(registry, '/pages/0'), ParamValidationError);
        assert.throws(() => open(registry, '/pages/x'), ParamValidationError);
        assert.equal(open<Paged>(registry, '/pages/2').page, 2);
    });

    it('wants a name for a plain-typed @Param()', () => {
        const { Param } = new RouteRegistry().decorators();
        assert.throws(() => {
            class Unnamed {
                constructor(@Param() public slug: string) { }
            }
            void Unnamed;
        }, /needs a name/);
    });

    it('tries the @Param()s stacked on a parameter in turn: the last with a value wins, a failing optional one is skipped', () => {
        const registry = new RouteRegistry();
        const { Route, Param } = registry.decorators();

        @Route('/search')
        class Search {
            constructor(
                @Param('q') @Param('query', { required: false }) public q: string,
                @Param('n', { validate: Number.isInteger }) @Param('limit', { required: false, validate: Number.isInteger }) public n: number,
            ) { }
        }

        // Decorators apply bottom-up: `query` is tried before `q`.
        assert.equal(open<Search>(registry, '/search?q=a&query=b').q, 'a');
        assert.equal(open<Search>(registry, '/search?query=b').q, 'b');
        assert.equal(open<Search>(registry, '/search?n=3&limit=x').n, 3);
        assert.throws(() => open(registry, '/search?n=x'), ParamValidationError);
    });

    it('passes an inherited constructor its parameters', () => {
        const registry = new RouteRegistry();
        const { Route, Param } = registry.decorators();

        class Base {
            constructor(@Param('id') public id: number) { }
        }
        @Route('/items/:id')
        class Item extends Base { }

        const item = open<Item>(registry, '/items/7');
        assert.ok(item instanceof Item);
        assert.equal(item.id, 7);
    });

    it('matches static paths before parameters, and ::rest for the rest of the path', () => {
        const registry = new RouteRegistry();
        class A { }
        class B { }
        class C { }
        registry.register({ path: ['/', '/posts/new'], component: A });
        registry.register({ path: '/posts/:slug', component: B });
        registry.register({ path: '/admin/::rest', component: C });

        assert.equal(registry.match('/')?.definition.component, A);
        assert.equal(registry.match('/posts/new')?.definition.component, A);
        assert.deepEqual(registry.match('/posts/a%20b')?.params, { slug: 'a b' });
        assert.deepEqual(registry.match('/admin/users/1')?.params, { rest: 'users/1' });
        assert.equal(registry.match('/admin/users/1')?.path, '/admin/::rest');
        assert.equal(registry.match('/admin')?.definition.component, C);
        assert.deepEqual(registry.match('/admin')?.params, {});
        assert.equal(registry.match('/nowhere'), undefined);
    });

    it('tells /a from /a/ unless strictTrailingSlash is off', () => {
        const registry = new RouteRegistry();
        class A { }
        class B { }
        class C { }
        class D { }
        registry.register({ path: '/', component: A });
        registry.register({ path: '/endp', component: A });
        registry.register({ path: '/endp/:id', component: B });
        registry.register({ path: '/dir/', component: C });
        registry.register({ path: '/files/::rest', component: D });

        assert.deepEqual(registry.match('/endp/')?.params, { id: '' });
        assert.equal(registry.match('/dir'), undefined);

        registry.strictTrailingSlash = false;
        assert.equal(registry.match('/')?.definition.component, A);
        assert.equal(registry.match('/endp/')?.path, '/endp');
        assert.deepEqual(registry.match('/endp/1/')?.params, { id: '1' });
        assert.equal(registry.match('/dir')?.path, '/dir/');
        assert.equal(registry.match('/dir/')?.path, '/dir/');
        assert.equal(registry.match('/files/')?.definition.component, D);
        assert.deepEqual(registry.match('/files/a/')?.params, { rest: 'a' });
        assert.equal(registry.match('/nowhere/'), undefined);
    });

    it('refuses a path twice, and a route without exactly one of a component and a load()', () => {
        const registry = new RouteRegistry();
        class A { }
        registry.register({ path: '/a', component: A });
        assert.throws(() => registry.register({ path: 'a', component: A }), /Duplicated route: \/a/);
        assert.throws(() => registry.register({ path: '/b' }), /either a component class or a load/);
        assert.throws(() => registry.register({ path: '/c', component: A, load: async () => A }), /either/);
    });

    it('picks the catch route of the closest error class', () => {
        const registry = new RouteRegistry();
        class Any { }
        class NotFound { }
        class App { }
        class Thrown { }
        registry.register({ path: '/oops', catch: Error, component: Any });
        registry.register({ path: '/thrown', catch: Object, component: Thrown });
        registry.register({ path: '/404', catch: [RouteNotFoundError, ResourceNotFoundError], component: NotFound });
        registry.register({ path: '/app-error', catch: ApplicationError, component: App });

        assert.equal(registry.catcherOf(new RouteNotFoundError('x'))?.component, NotFound);
        assert.equal(registry.catcherOf(new ParamValidationError('x'))?.component, App);
        assert.equal(registry.catcherOf(new TypeError('x'))?.component, Any);
        assert.equal(registry.catcherOf('a string')?.component, Thrown);
        assert.equal(registry.catcherOf({ message: 'not an error' })?.component, Thrown);
        assert.equal(registry.catcherOf(null)?.component, Thrown);
        assert.equal(new RouteRegistry().catcherOf(new Error('x')), undefined);
    });

    it('constructs a lazy route once its module has loaded, unless aborted by then, and loads again after a failure', async () => {
        const registry = new RouteRegistry();
        const { Param } = registry.decorators();
        class Lazy {
            static constructed = 0;

            constructor(@Param('id') public id: number) {
                Lazy.constructed++;
            }
        }
        let loads = 0;
        let fail = true;
        registry.register({
            path: '/lazy/:id',
            load: async () => {
                loads++;
                if (fail) {
                    throw new Error('offline');
                }

                return { default: Lazy };
            },
        });

        await assert.rejects(Promise.resolve(open(registry, '/lazy/1')), /offline/);
        fail = false;

        const abort = new AbortController();
        const match = registry.match('/lazy/1')!;
        const aborted = registry.construct(match, { signal: abort.signal });
        assert.ok(aborted instanceof Promise);
        abort.abort(new Error('not wanted'));
        await assert.rejects(aborted, /not wanted/);
        assert.equal(Lazy.constructed, 0);

        const lazy = open<Lazy>(registry, '/lazy/2');
        assert.ok(lazy instanceof Lazy);
        assert.equal(lazy.id, 2);
        assert.equal(Lazy.constructed, 1);
        assert.equal(loads, 2);
    });
});
