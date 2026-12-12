import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';

import { HTTPService, HTTPServiceError, HTTPServiceConfig } from '@civkit/core/http';

class TestHTTP extends HTTPService { }

function readBody(req: http.IncomingMessage) {
    return new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

let server: http.Server;
let origin: string;
const pendingTimers = new Set<NodeJS.Timeout>();

function later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
        pendingTimers.delete(t);
        fn();
    }, ms);
    pendingTimers.add(t);
}

before(async () => {
    server = http.createServer(async (req, res) => {
        const url = new URL(req.url!, 'http://localhost');
        const body = await readBody(req);
        const json = (status: number, data: any, headers: http.OutgoingHttpHeaders = {}) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
            res.end(JSON.stringify(data));
        };

        switch (url.pathname) {
            case '/api/echo': {
                return json(200, {
                    method: req.method,
                    path: url.pathname,
                    query: url.search,
                    headers: req.headers,
                    body: body.toString('utf-8'),
                });
            }
            case '/api/text': {
                res.writeHead(200, { 'Content-Type': 'text/plain' });

                return res.end('hello text');
            }
            case '/api/bin': {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });

                return res.end(Buffer.from([1, 2, 3]));
            }
            case '/api/no-content': {
                res.writeHead(204);

                return res.end();
            }
            case '/api/bad-json': {
                res.writeHead(200, { 'Content-Type': 'application/json' });

                return res.end('{not json');
            }
            case '/api/err-json': {
                return json(400, { error: 'bad input' });
            }
            case '/api/err-text': {
                res.writeHead(500, { 'Content-Type': 'text/plain' });

                return res.end('boom');
            }
            case '/api/err-bin': {
                res.writeHead(502, { 'Content-Type': 'application/octet-stream' });

                return res.end('x');
            }
            case '/api/cookies': {
                res.writeHead(200, { 'Set-Cookie': ['a=1', 'b=2'], 'Content-Type': 'text/plain' });

                return res.end('ok');
            }
            case '/api/stream': {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                res.write('chunk1-');
                later(() => res.end('chunk2'), 5);

                return;
            }
            case '/api/slow-body': {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.write('partial');
                later(() => res.end('rest'), 300);

                return;
            }
            case '/api/slow-headers': {
                later(() => res.end('late'), 300);

                return;
            }
            default: {
                res.writeHead(404);
                res.end();
            }
        }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    for (const t of pendingTimers) {
        clearTimeout(t);
    }
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
});

function makeService(config?: HTTPServiceConfig) {
    return new TestHTTP(`${origin}/api/`, config);
}

describe('HTTPService.urlOf', () => {
    it('merges base params and query params with array / nullish handling', () => {
        const svc = new TestHTTP('http://example.com/api/', { baseParams: { key: 'k' } });
        const url = new URL(svc.urlOf('/foo', { a: [1, 2], b: [], c: null, d: NaN, e: undefined, f: 'x', key: 'override' }));
        assert.equal(url.pathname, '/api/foo');
        assert.deepEqual(url.searchParams.getAll('a'), ['1', '2']);
        assert.equal(url.searchParams.get('b'), '');
        assert.equal(url.searchParams.get('c'), '');
        assert.equal(url.searchParams.get('d'), '');
        assert.equal(url.searchParams.get('e'), '');
        assert.equal(url.searchParams.get('f'), 'x');
        assert.equal(url.searchParams.get('key'), 'override');
    });

    it('collapses duplicate slashes and leaves foreign origins alone', () => {
        const svc = new TestHTTP('http://example.com/api');
        assert.equal(svc.urlOf('//x//y'), 'http://x//y');
        assert.equal(svc.urlOf('/x//y'), 'http://example.com/api/x/y');
        assert.equal(svc.urlOf('https://other.example/z?q=1'), 'https://other.example/z?q=1');
        assert.equal(svc.urlOf('/plain'), 'http://example.com/api/plain');
    });

    it('does not duplicate the base path for relative paths', () => {
        const svc = new TestHTTP('http://example.com/api/');
        assert.equal(svc.urlOf('foo'), 'http://example.com/api/foo');
        assert.equal(svc.urlOf('/foo'), 'http://example.com/api/foo');
        assert.equal(new TestHTTP('http://example.com/api').urlOf('foo'), 'http://example.com/api/foo');
    });
});

describe('HTTPService requests', () => {
    it('GETs JSON, attaches serial/config/data/parsed and emits lifecycle events in order', async () => {
        const svc = makeService({ baseHeaders: { 'x-base': 'b' }, baseParams: { token: 't' } });
        const events: string[] = [];
        svc.on('request', (config, serial) => events.push(`request:${serial}:${(config as any).url}`));
        svc.on('response', (_r, serial) => events.push(`response:${serial}`));
        svc.on('parsed', (_p, _r, serial) => events.push(`parsed:${serial}`));

        const r = await svc.getWithSearchParams('/echo', { q: 'v' }, { headers: { 'x-extra': 'e' } } as any);
        assert.equal(r.status, 200);
        assert.equal(r.serial, 0);
        assert.equal(r.config.url, `${origin}/api/echo?token=t&q=v`);
        assert.equal(r.data, r.parsed);
        assert.equal(r.data.method, 'GET');
        assert.equal(r.data.query, '?token=t&q=v');
        assert.equal(r.data.headers['x-base'], 'b');
        assert.equal(r.data.headers['x-extra'], 'e');
        assert.deepEqual(events, [`request:0:${r.config.url}`, 'response:0', 'parsed:0']);

        const r2 = await svc.get('/echo');
        assert.equal(r2.serial, 1);
        assert.equal(svc.counter, 2);
    });

    it('sets Accept from responseType unless already given', async () => {
        const svc = makeService();
        const r1 = await svc.get('/echo', { responseType: 'json' });
        assert.equal(r1.data.headers.accept, 'application/json');
        const r2 = await svc.get('/echo', { responseType: 'json', headers: { Accept: 'application/x-custom' } });
        assert.equal(r2.data.headers.accept, 'application/x-custom');
        const r3 = await svc.get('/text', { responseType: 'text' });
        assert.equal(r3.data, 'hello text');
        assert.equal(r3.config.headers instanceof Headers, true);
        assert.equal((r3.config.headers as Headers).get('accept'), '*/*');
    });

    it('postJson sends a JSON body with content-type', async () => {
        const svc = makeService();
        const r = await svc.postJsonWithSearchParams('/echo', { s: 1 }, { hello: ['world'] });
        assert.equal(r.data.method, 'POST');
        assert.equal(r.data.query, '?s=1');
        assert.match(r.data.headers['content-type'], /^application\/json/);
        assert.deepEqual(JSON.parse(r.data.body), { hello: ['world'] });
    });

    it('postForm sends urlencoded data', async () => {
        const svc = makeService();
        const r = await svc.postForm('/echo', { a: '1', b: ['x', 'y'], c: 'sp ace' });
        assert.equal(r.data.headers['content-type'], 'application/x-www-form-urlencoded');
        assert.equal(r.data.body, 'a=1&b=x&b=y&c=sp%20ace');
    });

    it('postMultipart sends form-data, skipping nullish values', async () => {
        const svc = makeService();
        const r = await svc.postMultipart('/echo', [
            ['field', 'value'],
            ['file', new Blob(['file-content'], { type: 'text/plain' }), 'a.txt'],
            ['skipped', undefined as any],
        ]);
        assert.match(r.data.headers['content-type'], /^multipart\/form-data; boundary=/);
        assert.match(r.data.body, /name="field"\r\n\r\nvalue/);
        assert.match(r.data.body, /name="file"; filename="a.txt"/);
        assert.match(r.data.body, /file-content/);
        assert.doesNotMatch(r.data.body, /skipped/);
    });

    it('postBinary sends Buffer, string and Blob bodies', async () => {
        const svc = makeService();
        assert.equal((await svc.postBinary('/echo', Buffer.from('buf'))).data.body, 'buf');
        assert.equal((await svc.postBinary('/echo', 'strïng')).data.body, 'strïng');
        assert.equal((await svc.postBinary('/echo', new Blob(['blob']))).data.body, 'blob');
    });

    it('postBinary sends a Node Readable body', async () => {
        const svc = makeService();
        const r = await svc.postBinary('/echo', Readable.from([Buffer.from('ab'), Buffer.from('cd')]));
        assert.equal(r.data.body, 'abcd');
        const web = await svc.postBinary('/echo', Readable.toWeb(Readable.from([Buffer.from('ef')])) as any);
        assert.equal(web.data.body, 'ef');
    });

    it('delete uses the DELETE method', async () => {
        const svc = makeService();
        const r = await svc.deleteWithSearchParams('/echo', { id: 3 });
        assert.equal(r.data.method, 'DELETE');
        assert.equal(r.data.query, '?id=3');
        assert.equal((await svc.delete('/echo')).data.method, 'DELETE');
    });
});

describe('HTTPService response parsing', () => {
    it('handles buffer, blob, raw, 204, invalid JSON and unknown content types', async () => {
        const svc = makeService();

        const buf = await svc.get('/bin', { responseType: 'buffer' });
        assert.ok(Buffer.isBuffer(buf.data));
        assert.deepEqual([...buf.data], [1, 2, 3]);

        const blob = await svc.get('/bin', { responseType: 'blob' });
        assert.ok(blob.data instanceof Blob);
        assert.equal(blob.data.size, 3);

        const raw = await svc.get('/echo', { raw: true });
        assert.equal(raw.data, raw);
        assert.equal(((await raw.json()) as any).method, 'GET');

        const noContent = await svc.get('/no-content', { responseType: 'json' });
        assert.equal(noContent.status, 204);
        assert.equal(noContent.data, '');

        const badJson = await svc.get('/bad-json');
        assert.equal(badJson.data, '{not json');

        const bin = await svc.get('/bin');
        assert.equal(bin.data, bin);
        assert.deepEqual([...new Uint8Array(await bin.arrayBuffer())], [1, 2, 3]);
    });

    it('responseType stream yields a cancellable Node Readable', async () => {
        const svc = makeService();
        const r = await svc.get('/stream', { responseType: 'stream' });
        assert.ok(r.data instanceof Readable);
        assert.equal(typeof (r.data as any).cancel, 'function');
        const chunks: Buffer[] = [];
        for await (const c of r.data) {
            chunks.push(Buffer.from(c));
        }
        assert.equal(Buffer.concat(chunks).toString(), 'chunk1-chunk2');
    });
});

describe('HTTPService errors', () => {
    it('rejects non-2xx JSON with HTTPServiceError carrying status, parsed body and response', async () => {
        const svc = makeService();
        let exceptionEvent: any[] | undefined;
        svc.on('exception', (...args) => {
            exceptionEvent = args;
        });
        const err: any = await svc.get('/err-json').then(
            () => assert.fail('should reject'),
            (e) => e
        );
        assert.ok(err instanceof HTTPServiceError);
        assert.equal(err.status, 400);
        assert.equal(err.serial, 0);
        assert.deepEqual(err.err, { error: 'bad input' });
        assert.equal(err.cause, err.err);
        assert.equal(err.response?.status, 400);
        assert.equal(err.config?.url, `${origin}/api/err-json`);
        assert.match(err.message, /^Req\(0 400 GET http:\/\/127\.0\.0\.1:\d+\/api\/err-json\): \{ error: 'bad input' \}$/);
        assert.ok(exceptionEvent);
        assert.equal(exceptionEvent[0], err);
        assert.equal(exceptionEvent[1], err.response);
        assert.equal(exceptionEvent[2], 0);
    });

    it('wraps text error bodies into Error and binary bodies into the Response', async () => {
        const svc = makeService();
        await assert.rejects(svc.get('/err-text'), (err: any) => {
            assert.equal(err.status, 500);
            assert.ok(err.err instanceof Error);
            assert.equal(err.err.message, 'boom');
            assert.match(err.stack, /Which was derived from:/);

            return true;
        });
        await assert.rejects(svc.get('/err-bin'), (err: any) => {
            assert.equal(err.status, 502);
            assert.equal(err.err, err.response);

            return true;
        });
    });

    it('omits the request body from error config', async () => {
        const svc = makeService();
        await assert.rejects(svc.postJson('/err-json', { secret: 1 }), (err: any) => {
            assert.equal(err.config.method, 'POST');
            assert.equal('body' in err.config, false);

            return true;
        });
    });

    it('uses the overridable Error class', async () => {
        class MyError extends HTTPServiceError { }
        const svc = makeService();
        svc.Error = MyError as typeof HTTPServiceError;
        await assert.rejects(svc.get('/err-json'), MyError);
    });

    it('rejects on network failure without a response', async () => {
        const tmp = http.createServer();
        await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', r));
        const port = (tmp.address() as AddressInfo).port;
        await new Promise((r) => tmp.close(r));

        const svc = new TestHTTP(`http://127.0.0.1:${port}/`);
        const events: any[] = [];
        svc.on('exception', (e, r) => events.push([e, r]));
        await assert.rejects(svc.get('/x'), (err: any) => {
            assert.ok(err instanceof HTTPServiceError);
            assert.equal(err.response, undefined);
            assert.match(err.message, /^Req\(0 \?\?\? GET /);

            return true;
        });
        assert.equal(events.length, 1);
        assert.equal(events[0][1], undefined);
    });

    it('cancel() aborts the request', async () => {
        const svc = makeService();
        const p = svc.get('/slow-headers');
        p.cancel();
        await assert.rejects(p, (err: any) => {
            assert.ok(err instanceof HTTPServiceError);
            assert.equal((err.err as Error).name, 'AbortError');

            return true;
        });
    });

    it('times out while reading a slow body', async () => {
        const svc = makeService({ requestOptions: { timeout: 50 } });
        await assert.rejects(svc.get('/slow-body'), (err: any) => {
            assert.ok(err instanceof HTTPServiceError);
            assert.equal(err.status, 200);
            assert.match(err.message, /Timeout of 50ms exceeded/);

            return true;
        });
    });

    it('times out before response headers without leaking an unhandled rejection', async () => {
        const unhandled: any[] = [];
        const listener = (reason: any) => unhandled.push(reason);
        process.on('unhandledRejection', listener);
        try {
            const svc = makeService({ requestOptions: { timeout: 30 } });
            await assert.rejects(svc.get('/slow-headers'), (err: any) => {
                assert.ok(err instanceof HTTPServiceError);
                assert.match(err.message, /Timeout of 30ms exceeded/);
                assert.equal(err.response, undefined);

                return true;
            });
            await new Promise((r) => setTimeout(r, 20));
        } finally {
            process.removeListener('unhandledRejection', listener);
        }
        assert.deepEqual(unhandled, []);
    });
});

describe('HTTPServiceError', () => {
    it('maps err <-> cause and builds a descriptive message', () => {
        const inner = new Error('inner');
        const e = new HTTPServiceError(7, { err: inner, config: { method: 'post', url: 'http://x/y' } });
        assert.equal(e.err, inner);
        assert.equal(e.cause, inner);
        assert.equal(e.message, 'Req(7 ??? POST http://x/y): Error: inner');
        assert.equal(e.status, undefined);
        e.err = { replaced: true };
        assert.deepEqual(e.cause, { replaced: true });
    });
});

describe('setupCookieEvents', () => {
    it('emits set-cookie for responses carrying Set-Cookie', async () => {
        const svc = makeService();
        svc.setupCookieEvents();
        const cookies: string[] = [];
        svc.on('set-cookie', (c: string, _r: any, serial: number) => cookies.push(`${serial}:${c}`));
        await svc.get('/cookies');
        await svc.get('/text');
        assert.ok(cookies.length >= 1);
        assert.ok(cookies.every((c) => c.startsWith('0:')));
        assert.match(cookies.join(';'), /a=1/);
        assert.match(cookies.join(';'), /b=2/);
    });

    it('emits one set-cookie event per cookie', async () => {
        const svc = makeService();
        svc.setupCookieEvents();
        const cookies: string[] = [];
        svc.on('set-cookie', (c: string) => cookies.push(c));
        await svc.get('/cookies');
        assert.deepEqual(cookies, ['a=1', 'b=2']);
    });
});
