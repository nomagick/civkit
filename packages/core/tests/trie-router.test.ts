import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { TrieRouter } from '@civkit/core/trie-router';

// fillRouteVecRoutine() is debounced with @perNextTick(); param routes become matchable after a tick.
const tick = () => new Promise<void>((resolve) => process.nextTick(resolve));

describe('TrieRouter', () => {
    it('matches static routes exactly, returning data with empty props', async () => {
        const r = new TrieRouter<string>();
        r.register('/users/list', 'list');
        r.register('/health', 'health');
        await tick();

        assert.deepEqual(r.match('/users/list'), [['list', {}]]);
        assert.deepEqual(r.match('/health'), [['health', {}]]);
        assert.deepEqual(r.match('/users'), []);
        assert.deepEqual(r.match('/users/list/extra'), []);
        assert.deepEqual(r.match('/nothing'), []);
    });

    it('register() returns the leaf node and accumulates multiple data entries', async () => {
        const r = new TrieRouter<number>();
        const n1 = r.register('/a/b', 1);
        const n2 = r.register('/a/b', 2);
        assert.equal(n1, n2);
        assert.deepEqual(n1.fullPath, ['', '', 'a', 'b']);
        assert.deepEqual(n1.payload!.data, [1, 2]);
        await tick();
        assert.deepEqual(r.match('/a/b'), [[1, {}], [2, {}]]);
    });

    it('normalizes multi-segment routes with or without a leading delimiter', async () => {
        const r = new TrieRouter<string>();
        r.register('a/b', 'x');
        await tick();
        assert.deepEqual(r.match('/a/b'), [['x', {}]]);
        assert.deepEqual(r.match('a/b'), [['x', {}]]);
    });

    it('normalizes single-segment routes the same way as multi-segment ones', async () => {
        const r = new TrieRouter<string>();
        r.register('health', 'h');
        r.register('/ping', 'p');
        await tick();
        assert.deepEqual(r.match('/health'), [['h', {}]]);
        assert.deepEqual(r.match('health'), [['h', {}]]);
        assert.deepEqual(r.match('ping'), [['p', {}]]);
    });

    it('accepts array routes for both register and match', async () => {
        const r = new TrieRouter<string>();
        r.register(['', 'x', ':id'], 'arr');
        await tick();
        assert.deepEqual(r.match(['', 'x', '9']), [['arr', { id: '9' }]]);
        assert.deepEqual(r.match('/x/9'), [['arr', { id: '9' }]]);
    });

    it('captures :param segments into props, right after register()', async () => {
        const r = new TrieRouter<string>();
        r.register('/users/:id/posts/:postId', 'post');
        // match() prepares the routes registered in this tick on demand.
        assert.deepEqual(r.match('/users/1/posts/2'), [['post', { id: '1', postId: '2' }]]);
        await tick();
        assert.deepEqual(r.match('/users/1/posts/2'), [['post', { id: '1', postId: '2' }]]);
        assert.deepEqual(r.match('/users/1/posts'), []);
        assert.deepEqual(r.match('/users/1/posts/2/3'), []);
    });

    it('URI-decodes params and falls back to the raw value on malformed escapes', async () => {
        const r = new TrieRouter<string>();
        r.register('/f/:name', 'f');
        await tick();
        assert.deepEqual(r.match('/f/hello%20world'), [['f', { name: 'hello world' }]]);
        assert.deepEqual(r.match('/f/%E0%A4%A'), [['f', { name: '%E0%A4%A' }]]);
    });

    it('captures the rest of the path with ::param', async () => {
        const r = new TrieRouter<string>();
        r.register('/static/::path', 'static');
        await tick();
        assert.deepEqual(r.match('/static/a/b/c%20d'), [['static', { path: 'a/b/c d' }]]);
        assert.deepEqual(r.match('/static/x'), [['static', { path: 'x' }]]);
        // Rest match needs at least one remaining segment.
        assert.deepEqual(r.match('/static'), []);
    });

    it('returns all candidates: param branches first, then rest matches', async () => {
        const r = new TrieRouter<string>();
        r.register('/api/::rest', 'rest');
        r.register('/api/:a/:b', 'ab');
        r.register('/api/:x/:y', 'xy');
        await tick();
        assert.deepEqual(r.match('/api/1/2'), [
            ['ab', { a: '1', b: '2' }],
            ['xy', { x: '1', y: '2' }],
            ['rest', { rest: '1/2' }],
        ]);
        assert.deepEqual(r.match('/api/1'), [['rest', { rest: '1' }]]);
    });

    it('prefers a fully-matching static route over params', async () => {
        const r = new TrieRouter<string>();
        r.register('/users/:id', 'byId');
        r.register('/users/me', 'me');
        await tick();
        assert.deepEqual(r.match('/users/me'), [['me', {}]]);
        assert.deepEqual(r.match('/users/42'), [['byId', { id: '42' }]]);
    });

    it('falls back to a param route when a static sibling prefix dead-ends', async () => {
        const r = new TrieRouter<string>();
        r.register('/users/:id', 'byId');
        r.register('/users/me/profile', 'profile');
        await tick();
        assert.deepEqual(r.match('/users/me'), [['byId', { id: 'me' }]]);
        assert.deepEqual(r.match('/users/me/profile'), [['profile', {}]]);
    });

    it('backtracks through several levels, including to a rest route', async () => {
        const r = new TrieRouter<string>();
        r.register('/a/:x/c', 'param');
        r.register('/a/b/d', 'static');
        r.register('/files/::path', 'rest');
        r.register('/files/docs/index', 'index');
        await tick();
        assert.deepEqual(r.match('/a/b/c'), [['param', { x: 'b' }]]);
        assert.deepEqual(r.match('/a/b/d'), [['static', {}]]);
        assert.deepEqual(r.match('/files/docs/other'), [['rest', { path: 'docs/other' }]]);
        assert.deepEqual(r.match('/files/docs/index'), [['index', {}]]);
    });

    it('honours a custom delimiter', async () => {
        const r = new TrieRouter<string>();
        r.delimiter = '.';
        r.register('svc.:method', 'm');
        r.register('svc.raw.::rest', 'r');
        await tick();
        assert.deepEqual(r.match('svc.ping'), [['m', { method: 'ping' }]]);
        assert.deepEqual(r.match('.svc.raw.a.b'), [['r', { rest: 'a.b' }]]);
    });

    it('falls back to a top-level catch-all under a known prefix', async () => {
        const r = new TrieRouter<string>();
        r.register('/zh', 'zh');
        r.register('/zh/posts/:slug', 'post');
        r.register('/::rest', 'rest');
        await tick();
        assert.deepEqual(r.match('/zh/nope'), [['rest', { rest: 'zh/nope' }]]);
        assert.deepEqual(r.match('/zh/posts/a/b'), [['rest', { rest: 'zh/posts/a/b' }]]);
        assert.deepEqual(r.match('/zh/posts/a'), [['post', { slug: 'a' }]]);
        assert.deepEqual(r.match('/zh'), [['zh', {}]]);
    });

    it('backtracks from a static node that holds no route', async () => {
        const r = new TrieRouter<string>();
        r.register('/:lang', 'lang');
        r.register('/posts/:slug', 'post');
        await tick();
        assert.deepEqual(r.match('/posts'), [['lang', { lang: 'posts' }]]);
    });

    it('fills a catch-all with the actual, decoded segments', async () => {
        const r = new TrieRouter<string>();
        r.register('/posts/:slug', 'post');
        r.register('/::rest', 'rest');
        await tick();
        assert.deepEqual(r.match('/posts/a%20b/c'), [['rest', { rest: 'posts/a b/c' }]]);
    });

    it('matches the root route and lets a catch-all take everything else', async () => {
        const r = new TrieRouter<string>();
        r.register('/', 'root');
        r.register('/::rest', 'rest');
        await tick();
        assert.deepEqual(r.match('/'), [['root', {}]]);
        assert.deepEqual(r.match('/x'), [['rest', { rest: 'x' }]]);
    });
});
