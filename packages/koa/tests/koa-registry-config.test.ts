import 'reflect-metadata';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { container as rootContainer, singleton } from 'tsyringe';
import type { Context, Next } from 'koa';
import {
    RPCHost,
    RPCReflection,
    ApplicationError,
    IntegrityEnvelope,
    RPC_TRANSFER_PROTOCOL_META_SYMBOL,
    assignMeta,
    StatusCode,
} from '@civkit/rpc';
import { KoaRPCRegistry, UploadedFile } from '@civkit/koa';

import {
    MemoryLogger, TestTempFileManager, TestAsyncContext, startKoa, RunningServer, waitFor, PNG_BYTES,
} from './fixtures';

@StatusCode(42901)
class RateLimitedError extends ApplicationError {
    protected override get [RPC_TRANSFER_PROTOCOL_META_SYMBOL]() {
        return {
            code: 429,
            status: 42901,
            contentType: 'application/json',
            headers: { 'retry-after': '5', 'x-not-set': undefined },
        };
    }
}

const tmpMgr = new TestTempFileManager();

class ConfiguredRegistry extends KoaRPCRegistry {
    static override envelope = IntegrityEnvelope;

    container = rootContainer.createChildContainer();
    logger = new MemoryLogger();
    tempFileManager = tmpMgr;
    asyncContext = new TestAsyncContext();
    title = 'Configured';

    override routerPrefix = '/api';
    override rpcPrefix = '/call';
    override openapiJsonPath = '/spec.json';
    override _BODY_PARSER_LIMIT = '1kb';

    constructor() {
        super();
        // Opt-in middlewares: one-shot CORS preflight answering, raw binary bodies, and a test hook that throws.
        this.koaMiddlewares.splice(1, 0, this.__CORSAllowOnceMiddleware, this.throwingMiddleware);
        this.koaMiddlewares.push(this.__binaryParse.bind(this));
    }

    throwingMiddleware = async (ctx: Context, next: Next) => {
        const what = ctx.get('x-throw');
        if (what === 'app') {
            throw new RateLimitedError({ message: 'slow down' });
        }
        if (what === 'plain') {
            throw new Error('kaboom');
        }

        return next();
    };

    protected override getOpenAPIInfo() {
        return { ...super.getOpenAPIInfo(), version: '9.9.9' };
    }

    protected override mergeToOpenAPI() {
        return { ...super.mergeToOpenAPI(), 'x-extra': true };
    }
}

const registry = new ConfiguredRegistry();
const { Method, RPCReflect } = registry.decorators();
const seenFiles: string[] = [];

@singleton()
class EnvelopedHost extends RPCHost {
    override init() {
        this.emit('ready');
    }

    @Method()
    hello() {
        return { msg: 'hi' };
    }

    @Method({ name: 'with.meta' })
    withMeta() {
        return assignMeta({ x: 1 }, { total: 5 });
    }

    @Method({ name: 'raw', envelope: null })
    raw() {
        return { x: 1 };
    }

    @Method({ name: 'bin' })
    bin() {
        return PNG_BYTES;
    }

    @Method({ name: 'oops' })
    oops() {
        throw new Error('boom');
    }

    @Method({ name: 'limited' })
    limited() {
        throw new RateLimitedError({ message: 'too fast' });
    }

    @Method({ name: 'upload' })
    async upload(@RPCReflect() reflect: RPCReflection) {
        const file = reflect.input.file as UploadedFile | undefined;
        if (!file) {
            return { file: null, input: reflect.input };
        }
        const p = await file.filePath;
        seenFiles.push(p);

        return {
            content: fs.readFileSync(p, 'utf-8'),
            mediaType: file.claimedContentType?.mediaType,
            subType: file.claimedContentType?.subType,
            fileCount: reflect.input.__files.length,
        };
    }
}

let srv: RunningServer;

before(async () => {
    await registry.serviceReady();
    srv = await startKoa(registry.makeShimController(), (ctx) => {
        // The shim always calls next(); only answer for paths it did not own.
        if (!ctx.path.startsWith('/api')) {
            ctx.body = 'fell through';
        }
    });
});

after(async () => {
    await srv?.close();
    tmpMgr.cleanup();
});

function json(r: Response): Promise<any> {
    return r.json() as Promise<any>;
}

function post(path: string, body?: any, headers: Record<string, string> = {}) {
    return fetch(`${srv.origin}${path}`, {
        method: 'POST',
        headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe('KoaRPCRegistry with routerPrefix / rpcPrefix', () => {
    it('serves methods under the router prefix and the custom rpc prefix', async () => {
        assert.ok(registry.host('hello') instanceof EnvelopedHost);
        const r = await post('/api/hello', {});
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { code: 200, status: 20000, data: { msg: 'hi' } });

        const r2 = await post('/api/call/hello', {});
        assert.equal(r2.status, 200);
        assert.equal((await json(r2)).data.msg, 'hi');

        const r3 = await post('/api/rpc/hello', {});
        assert.equal(r3.status, 404);
        await r3.arrayBuffer();
    });

    it('passes requests outside the prefix down the Koa middleware stack', async () => {
        const r = await post('/hello', {});
        assert.equal(r.status, 200);
        assert.equal(await r.text(), 'fell through');
    });
});

describe('KoaRPCRegistry envelopes', () => {
    it('IntegrityEnvelope wraps results and carries assigned meta', async () => {
        const r = await post('/api/with/meta', {});
        assert.match(r.headers.get('content-type')!, /^application\/json/);
        assert.deepEqual(await json(r), { code: 200, status: 20000, data: { x: 1 }, meta: { total: 5 } });
    });

    it('a per-method envelope: null bypasses the registry envelope', async () => {
        const r = await post('/api/raw', {});
        assert.deepEqual(await json(r), { x: 1 });
    });

    it('binary output passes through the envelope unwrapped', async () => {
        const r = await post('/api/bin', {});
        assert.match(r.headers.get('content-type')!, /^image\/png/);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG_BYTES);
    });

    it('plain errors become a 500 envelope', async () => {
        const r = await post('/api/oops', {});
        assert.equal(r.status, 500);
        const body = await json(r);
        assert.equal(body.code, 500);
        assert.equal(body.status, 50000);
    });

    it('ApplicationError transfer-protocol headers are applied on RPC failures', async () => {
        const r = await post('/api/limited', {});
        assert.equal(r.status, 429);
        assert.equal(r.headers.get('retry-after'), '5');
        assert.equal(r.headers.has('x-not-set'), false);
        const body = await json(r);
        assert.equal(body.status, 42901);
        assert.equal(body.message, 'too fast');
    });
});

describe('KoaRPCRegistry basic error handler', () => {
    it('maps ApplicationErrors thrown by middlewares to their code, headers and JSON body', async () => {
        const r = await post('/api/hello', {}, { 'x-throw': 'app' });
        assert.equal(r.status, 429);
        assert.equal(r.headers.get('retry-after'), '5');
        assert.equal(r.headers.has('x-not-set'), false);
        assert.match(r.headers.get('content-type')!, /^application\/json/);
        const body = await json(r);
        assert.equal(body.name, 'RateLimitedError');
        assert.equal(body.message, 'slow down');
        assert.ok(registry.logger.messages('warn').includes('HTTP framework stack error: slow down'));
    });

    it('maps other errors to a plain 500', async () => {
        const r = await post('/api/hello', {}, { 'x-throw': 'plain' });
        assert.equal(r.status, 500);
        assert.equal(await r.text(), 'internal server error');
    });
});

describe('KoaRPCRegistry opt-in middlewares', () => {
    it('__CORSAllowOnceMiddleware answers preflights itself, echoing method and headers', async () => {
        const r = await fetch(`${srv.origin}/api/hello`, {
            method: 'OPTIONS',
            headers: {
                origin: 'https://a.test',
                'access-control-request-method': 'PATCH',
                'access-control-request-headers': 'x-one',
            },
        });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), 'https://a.test');
        assert.equal(r.headers.get('access-control-allow-methods'), 'PATCH');
        assert.equal(r.headers.get('access-control-allow-headers'), 'x-one');
        assert.equal(r.headers.get('access-control-allow-credentials'), 'true');
        // Short-circuits before the allow-all middleware.
        assert.equal(r.headers.get('access-control-max-age'), null);
        await r.arrayBuffer();
    });

    it('__CORSAllowOnceMiddleware lets non-preflight and origin-less requests through', async () => {
        const r = await fetch(`${srv.origin}/api/hello`, { method: 'OPTIONS' });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), null);
        await r.arrayBuffer();
    });

    it('__binaryParse caches a raw body as input.file with the claimed content type', async () => {
        seenFiles.length = 0;
        const r = await fetch(`${srv.origin}/api/upload`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-thing' },
            body: 'binary!',
        });
        assert.equal(r.status, 200);
        assert.deepEqual((await json(r)).data, { content: 'binary!', mediaType: 'application', subType: 'x-thing', fileCount: 1 });
        assert.ok(await waitFor(() => !fs.existsSync(seenFiles[0])), 'raw body temp file should be unlinked');
    });

    it('__binaryParse handles chunked bodies without a content length', async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('part1-'));
                controller.enqueue(new TextEncoder().encode('part2'));
                controller.close();
            },
        });
        const r = await fetch(`${srv.origin}/api/upload`, {
            method: 'POST',
            body: stream,
            duplex: 'half',
        } as RequestInit);
        assert.equal(r.status, 200);
        const { data } = await json(r);
        assert.equal(data.content, 'part1-part2');
        assert.equal(data.subType, 'octet-stream');
    });

    it('__binaryParse leaves already-parsed bodies alone', async () => {
        const r = await post('/api/upload', { a: 1 });
        assert.deepEqual((await json(r)).data, { file: null, input: { a: 1 } });
    });
});

describe('KoaRPCRegistry configuration', () => {
    it('serves OpenAPI on the custom path, relative to the router prefix, with overridden info', async () => {
        const r = await fetch(`${srv.origin}/api/spec.json`);
        assert.equal(r.status, 200);
        const doc = await json(r);
        assert.deepEqual(doc.servers, [{ url: `${srv.origin}/api` }]);
        assert.equal(doc.info.title, 'Configured');
        assert.equal(doc.info.version, '9.9.9');
        assert.equal(doc['x-extra'], true);
        assert.ok(doc.paths['/hello']?.post);

        const rpc = await json(await fetch(`${srv.origin}/api/spec.json?style=rpc`));
        assert.ok(rpc.paths['/call/hello']?.post);
    });

    it('a subclass _BODY_PARSER_LIMIT override limits request bodies', async () => {
        const r = await post('/api/hello', { pad: 'x'.repeat(4096) });
        await r.arrayBuffer();
        assert.ok(r.status >= 400, `expected rejection, got ${r.status}`);
    });
});
