import 'reflect-metadata';
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';

import { container as rootContainer, singleton } from 'tsyringe';
import type { Context } from 'koa';
import { Defer, TimeoutError } from '@civkit/core/defer';
import { RPCHost, RPCReflection } from '@civkit/rpc';
import { KoaRPCRegistry, KoaServer } from '@civkit/koa';

import {
    MemoryLogger, TestTempFileManager, TestAsyncContext, listenOnLoopback, RunningServer, closeServer, waitFor,
} from './fixtures';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

const tmpMgr = new TestTempFileManager();
const asyncCtx = new TestAsyncContext();

class ServerRegistry extends KoaRPCRegistry {
    container = rootContainer.createChildContainer();
    logger = new MemoryLogger();
    tempFileManager = tmpMgr;
    asyncContext = asyncCtx;
    title = 'Server Test API';
}

const registry = new ServerRegistry();
const { Method, Ctx, RPCReflect } = registry.decorators();

const slowProbe = { entered: Defer<void>() };

@singleton()
class ServerHost extends RPCHost {
    override init() {
        this.emit('ready');
    }

    @Method({ name: 'hello', proto: { http: { action: ['GET', 'POST'] } } })
    hello() {
        return { hello: 'world' };
    }

    @Method({ name: 'trace' })
    trace() {
        return {
            traceId: asyncCtx.get('traceId'),
            spanId: asyncCtx.get('spanId'),
            parentSpanId: asyncCtx.get('parentSpanId') ?? null,
        };
    }

    @Method({ name: 'whoami' })
    whoami(@Ctx() ctx: Context) {
        return { ip: ctx.ip };
    }

    @Method({ name: 'stream' })
    stream() {
        return Readable.from([Buffer.from('abc'), Buffer.from('def')], { objectMode: false });
    }

    @Method({ name: 'slow' })
    async slow(@RPCReflect() reflect: RPCReflection) {
        slowProbe.entered.resolve();
        await new Promise((resolve) => reflect.signal.addEventListener('abort', resolve, { once: true }));

        return 'late';
    }
}

class TestServer extends KoaServer {
    logger = new MemoryLogger();
    failInit = false;

    constructor(public registry: ServerRegistry) {
        super(...arguments);
    }

    override async _init() {
        if (this.failInit) {
            throw new Error('init failed');
        }

        return super._init();
    }

    override registerRoutes() {
        this.koaApp.use(this.registry.makeShimController());
    }
}

class CustomizedServer extends TestServer {
    override title = 'Custom Title';
    override docsEndpoint = '';
    override healthCheckEndpoint = '/healthz';
    createdServers = 0;

    override getServer(handler: Parameters<KoaServer['getServer']>[0]) {
        this.createdServers++;

        return http.createServer(handler);
    }
}

class FailingServer extends TestServer {
    override async _init(): Promise<void> {
        await this.dependencyReady();
        throw new Error('cannot boot');
    }
}

let server: TestServer;
let srv: RunningServer;

function json(r: Response): Promise<any> {
    return r.json() as Promise<any>;
}

before(async () => {
    server = new TestServer(registry);
    await server.serviceReady();
    srv = await listenOnLoopback(server.httpServer as http.Server);
    // listen() binds every interface; the fixture binds loopback directly, so mark it listening by hand.
    server.listening = true;
});

after(async () => {
    if (server.listening) {
        await server.standDown();
    }
    await srv.close();
    tmpMgr.cleanup();
});

describe('KoaServer basics', () => {
    it('initializes once its dependencies are ready', () => {
        assert.equal(server.serviceStatus, 'ready');
        assert.ok(server.httpServer instanceof http.Server);
        assert.equal(server.koaApp.proxy, true);
        assert.equal(server.title, 'TestServer');
        assert.ok(server.logger.messages('info').includes('Server dependency ready'));
        assert.ok(server.logger.messages('info').some((x) => x.startsWith('Server starting at ')));
    });

    it('mounts the registry routes', async () => {
        assert.ok(registry.host('hello') instanceof ServerHost);
        const r = await fetch(`${srv.origin}/hello`);
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { hello: 'world' });
    });

    it('serves the health check', async () => {
        const r = await fetch(`${srv.origin}/ping`);
        assert.equal(r.status, 200);
        assert.equal(await r.text(), 'pone');
    });

    it('serves the ReDoc page, forwarding the query string to the OpenAPI url', async () => {
        const r = await fetch(`${srv.origin}/docs?style=rpc`);
        assert.equal(r.status, 200);
        assert.match(r.headers.get('content-type')!, /^text\/html/);
        const html = await r.text();
        assert.match(html, /<title>TestServer<\/title>/);
        assert.ok(html.includes(`Redoc.init('/openapi.json?style=rpc'`));
    });

    it('serves the registry OpenAPI document', async () => {
        const doc = await json(await fetch(`${srv.origin}/openapi.json`));
        assert.equal(doc.info.title, 'Server Test API');
        assert.ok(doc.paths['/hello'].get);
        assert.ok(doc.paths['/hello'].post);
    });

    it('trusts proxy headers (koaApp.proxy = true)', async () => {
        const r = await fetch(`${srv.origin}/whoami`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' } });
        assert.deepEqual(await json(r), { ip: '203.0.113.9' });
    });
});

describe('KoaServer trace context', () => {
    it('adopts the trace id and parent span from a W3C traceparent header', async () => {
        const traceId = '0af7651916cd43dd8448eb211c80319c';
        const r = await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` },
        });
        const body = await json(r);
        assert.equal(body.traceId, traceId);
        assert.equal(body.parentSpanId, 'b7ad6b7169203331');
        assert.match(body.spanId, /^[0-9a-f]{16}$/);
    });

    it('falls back to the Google Cloud trace header', async () => {
        const r = await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { 'x-cloud-trace-context': 'cloudtrace123/456;o=1' },
        });
        assert.equal((await json(r)).traceId, 'cloudtrace123');
    });

    it('generates a fresh trace id otherwise, and ignores unknown traceparent versions', async () => {
        const a = await json(await fetch(`${srv.origin}/trace`, { method: 'POST' }));
        const b = await json(await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { traceparent: `01-${'1'.repeat(32)}-${'2'.repeat(16)}-01` },
        }));
        assert.match(a.traceId, /^[0-9a-f]{32}$/);
        assert.match(b.traceId, /^[0-9a-f]{32}$/);
        assert.notEqual(a.traceId, b.traceId);
        assert.notEqual(b.traceId, '1'.repeat(32));
        assert.equal(b.parentSpanId, null);
    });
});

describe('KoaServer request logging', () => {
    it('logs incoming and completed requests, masking secret query params', async () => {
        server.logger.clear();
        const r = await fetch(`${srv.origin}/hello?secret=abc123&x=1`);
        await r.arrayBuffer();
        assert.ok(await waitFor(() => server.logger.messages('info').some((x) => x.startsWith('Request completed: 200 GET /hello?secret=***&x=1'))));
        const incoming = server.logger.messages('info').find((x) => x.startsWith('Incoming request: GET'));
        assert.ok(incoming?.startsWith('Incoming request: GET /hello?secret=***&x=1 '), incoming);
        assert.ok(!server.logger.messages().some((x) => x.includes('abc123')));
    });

    it('logs content type and size for requests with bodies', async () => {
        server.logger.clear();
        const r = await fetch(`${srv.origin}/hello`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ a: 1 }),
        });
        await r.arrayBuffer();
        assert.ok(server.logger.messages('info').some((x) => /^Incoming request: POST \/hello application\/json \S+/.test(x)));
    });

    it('counts streamed response bytes', async () => {
        server.logger.clear();
        const r = await fetch(`${srv.origin}/stream`, { method: 'POST' });
        assert.equal(await r.text(), 'abcdef');
        assert.ok(await waitFor(() => server.logger.messages('info').some((x) => x.startsWith('Request completed: 200 POST /stream'))));
    });

    it('logs cancelled requests when the client leaves before the handler returns', async () => {
        server.logger.clear();
        slowProbe.entered = Defer();
        const ac = new AbortController();
        const pending = fetch(`${srv.origin}/slow`, { method: 'POST', signal: ac.signal }).catch(() => undefined);
        await within(slowProbe.entered.promise, 'entered');
        ac.abort();
        await pending;
        assert.ok(await waitFor(() => server.logger.messages('info').some((x) => x.startsWith('Request cancelled: ??? POST /slow'))));
    });
});

describe('KoaServer health check failures', () => {
    it('answers 503 when the server is crippled and cannot come back', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const original = s.httpServer as http.Server;
        const running = await listenOnLoopback(original);
        try {
            s.failInit = true;
            s.emit('crippled');
            const r = await fetch(`${running.origin}/ping`);
            assert.equal(r.status, 503);
            assert.equal(await r.text(), 'Error: init failed');
            assert.ok(s.logger.messages('error').includes('Service not ready upon health check'));
        } finally {
            await running.close();
        }
    });

    it('revives a crippled server on /ping', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        try {
            s.emit('crippled');
            const r = await fetch(`${running.origin}/ping`);
            assert.equal(r.status, 200);
            assert.equal(await r.text(), 'pone');
            assert.equal(s.serviceStatus, 'ready');
        } finally {
            await running.close();
        }
    });

    it('a revived server serves each RPC call exactly once', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        const runs: string[] = [];
        const onRun = (name: string) => runs.push(name);
        registry.on('run', onRun);
        try {
            s.emit('crippled');
            await (await fetch(`${running.origin}/ping`)).arrayBuffer();
            runs.length = 0;
            await (await fetch(`${running.origin}/hello`)).arrayBuffer();
            assert.deepEqual(runs, ['hello']);
        } finally {
            registry.off('run', onRun);
            await running.close();
        }
    });

    it('standDown() after a revive closes the server that is actually listening', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        s.listening = true;
        try {
            s.emit('crippled');
            await (await fetch(`${running.origin}/ping`)).arrayBuffer();
            await s.standDown();
            assert.equal(running.server.listening, false);
        } finally {
            await running.close();
        }
    });
});

describe('KoaServer customization', () => {
    let custom: CustomizedServer;
    let running: RunningServer;

    before(async () => {
        custom = new CustomizedServer(registry);
        await custom.serviceReady();
        running = await listenOnLoopback(custom.httpServer as http.Server);
    });

    after(async () => {
        await running.close();
    });

    it('uses getServer() to create the HTTP server', () => {
        assert.equal(custom.createdServers, 1);
        assert.equal(custom.title, 'Custom Title');
    });

    it('serves the health check on a custom endpoint', async () => {
        const r = await fetch(`${running.origin}/healthz`);
        assert.equal(await r.text(), 'pone');
        const r2 = await fetch(`${running.origin}/ping`);
        assert.equal(r2.status, 404);
        await r2.arrayBuffer();
    });

    it('an empty docsEndpoint disables the docs page', async () => {
        const r = await fetch(`${running.origin}/docs`);
        assert.equal(r.status, 404);
        await r.arrayBuffer();
    });
});

describe('KoaServer lifecycle', () => {
    it('emits error and logs when startup fails', async () => {
        const s = new FailingServer(registry);
        const [err] = await once(s, 'error', { signal: AbortSignal.timeout(10_000) });
        assert.equal((err as Error).message, 'cannot boot');
        assert.ok(s.logger.messages('error').includes('Server start failed: Error: cannot boot'));
    });

    it('listen() waits for readiness, listens once on the given port, and flags listening', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const fake = mock.method(s.httpServer, 'listen', function (this: http.Server, _port: number, cb: () => void) {
            cb();

            return this;
        });
        try {
            const p1 = s.listen(4321);
            const p2 = s.listen(9999);
            assert.equal(p1, p2, 'runOnce returns the same promise');
            await p1;
            assert.equal(fake.mock.callCount(), 1);
            assert.equal(fake.mock.calls[0].arguments[0], 4321);
            assert.equal(s.listening, true);
            assert.ok(s.logger.messages('info').includes('Server listening on port 4321'));
        } finally {
            s.listening = false;
            fake.mock.restore();
        }
    });

    it('standDown() closes the HTTP server, including idle keep-alive connections', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        s.listening = true;
        // Leave an idle keep-alive connection behind.
        await (await fetch(`${running.origin}/ping`)).arrayBuffer();
        await s.standDown();
        assert.equal(s.listening, false);
        assert.equal(s.serviceStatus, 'init');
        assert.equal(running.server.listening, false);
        assert.ok(s.logger.messages('info').includes('Server closing...'));
    });

    it('standDown() on a server that is not listening just stands down', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        await s.standDown();
        assert.equal(s.serviceStatus, 'init');
        assert.ok(!s.logger.messages('info').includes('Server closing...'));
    });

    it('standDown() times out when connections do not go away', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        s.listening = true;
        s.shutdownGraceTimeout = 50;
        slowProbe.entered = Defer();
        const ac = new AbortController();
        const pending = fetch(`${running.origin}/slow`, { method: 'POST', signal: ac.signal }).catch(() => undefined);
        try {
            await within(slowProbe.entered.promise, 'entered');
            await assert.rejects(s.standDown(), TimeoutError);
            assert.ok(s.logger.messages('warn').includes('Timed out waiting for connections to gracefully close. Skipping...'));
        } finally {
            ac.abort();
            await pending;
            await closeServer(running.server);
        }
    });
});
