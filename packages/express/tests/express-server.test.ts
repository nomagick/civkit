import 'reflect-metadata';
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';

import express from 'express';
import { container as rootContainer, singleton } from 'tsyringe';
import { Defer, TimeoutError } from '@civkit/core/defer';
import { RPCHost, RPCReflection } from '@civkit/rpc';
import { ExpressRegistry, ExpressServer } from '@civkit/express';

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

class ServerRegistry extends ExpressRegistry {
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

    @Method({ name: 'hello', proto: { http: { action: 'GET' } } })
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
    whoami(@Ctx() ctx: { req: express.Request; }) {
        return { ip: ctx.req.ip };
    }

    @Method({ name: 'slow' })
    async slow(@RPCReflect() reflect: RPCReflection) {
        slowProbe.entered.resolve();
        await new Promise((resolve) => reflect.signal.addEventListener('abort', resolve, { once: true }));

        return 'late';
    }
}

class TestServer extends ExpressServer {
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
        this.registry.registerMethodsToExpressRouter(this.expressRootRouter);
    }
}

class CustomHealthServer extends TestServer {
    override healthCheckEndpoint = '/healthz';
}

class DocsServer extends TestServer {
    override registerOpenAPIDocsRoutes(url = '/api-docs', openapiUrl = '/spec.json') {
        return super.registerOpenAPIDocsRoutes(url, openapiUrl);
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

describe('ExpressServer basics', () => {
    it('initializes once its dependencies are ready', () => {
        assert.equal(server.serviceStatus, 'ready');
        assert.ok(server.httpServer instanceof http.Server);
        assert.equal(server.expressApp.get('trust proxy'), true);
        assert.ok(server.logger.messages('info').includes('Server dependency ready'));
    });

    it('mounts the registry routes on the root router', async () => {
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

    it('trusts proxy headers', async () => {
        const r = await fetch(`${srv.origin}/whoami`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' } });
        assert.deepEqual(await json(r), { ip: '203.0.113.9' });
    });

    it('serves the ReDoc page on /docs', async () => {
        const r = await fetch(`${srv.origin}/docs?style=rpc`);
        assert.equal(r.status, 200);
        const html = await r.text();
        assert.ok(html.includes(`Redoc.init('/openapi.json?style=rpc'`));
    });

    it('registerOpenAPIDocsRoutes() serves ReDoc when given an absolute url', async () => {
        const s = new DocsServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        try {
            const r = await fetch(`${running.origin}/api-docs?x=1`);
            assert.equal(r.status, 200);
            const html = await r.text();
            assert.ok(html.includes(`Redoc.init('/spec.json?x=1'`));
            assert.match(html, /<title>Redoc<\/title>/);
        } finally {
            await running.close();
        }
    });
});

describe('ExpressServer trace context', () => {
    it('adopts the trace id and parent span from a W3C traceparent header', async () => {
        const traceId = '0af7651916cd43dd8448eb211c80319c';
        const body = await json(await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { traceparent: `00-${traceId}-b7ad6b7169203331-01` },
        }));
        assert.equal(body.traceId, traceId);
        assert.equal(body.parentSpanId, 'b7ad6b7169203331');
        assert.match(body.spanId, /^[0-9a-f]{16}$/);
    });

    it('falls back to the Google Cloud trace header, then to a random id', async () => {
        const a = await json(await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { 'x-cloud-trace-context': 'cloudtrace123/456;o=1' },
        }));
        assert.equal(a.traceId, 'cloudtrace123');
        const b = await json(await fetch(`${srv.origin}/trace`, { method: 'POST' }));
        assert.match(b.traceId, /^[0-9a-f]{32}$/);
    });
});

describe('ExpressServer request logging', () => {
    it('logs incoming and completed requests, masking secret query params', async () => {
        server.logger.clear();
        await (await fetch(`${srv.origin}/hello?secret=abc123&x=1`)).arrayBuffer();
        assert.ok(await waitFor(() => server.logger.messages('info').some((x) => x.startsWith('Request completed: 200 GET /hello?secret=***&x=1 application/json'))));
        const incoming = server.logger.records.find((x) => x.message.startsWith('Incoming request: GET'));
        assert.ok(incoming?.message.startsWith('Incoming request: GET /hello?secret=***&x=1 '));
        assert.deepEqual(incoming?.args[1], { service: 'HTTP Server' });
        assert.ok(!server.logger.messages().some((x) => x.includes('abc123')));
    });

    it('logs content type and size for requests with bodies', async () => {
        server.logger.clear();
        await (await fetch(`${srv.origin}/trace`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ a: 1 }),
        })).arrayBuffer();
        assert.ok(server.logger.messages('info').some((x) => /^Incoming request: POST \/trace application\/json \S+/.test(x)));
    });
});

describe('ExpressServer health check and revival', () => {
    it('answers 503 when the server is crippled and cannot come back', async () => {
        const s = new TestServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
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

    it('serves the health check on a custom endpoint', async () => {
        const s = new CustomHealthServer(registry);
        await s.serviceReady();
        const running = await listenOnLoopback(s.httpServer as http.Server);
        try {
            assert.equal(await (await fetch(`${running.origin}/healthz`)).text(), 'pone');
            const r = await fetch(`${running.origin}/ping`);
            assert.equal(r.status, 404);
            await r.arrayBuffer();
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
            assert.equal(await r.text(), 'pone');
            assert.equal(s.serviceStatus, 'ready');
        } finally {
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

describe('ExpressServer lifecycle', () => {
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
            assert.equal(s.listen(9999), p1, 'runOnce returns the same promise');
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
