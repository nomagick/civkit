import 'reflect-metadata';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import express from 'express';
import { container as rootContainer, singleton } from 'tsyringe';
import {
    RPCHost,
    RPCReflection,
    ApplicationError,
    IntegrityEnvelope,
    RPC_TRANSFER_PROTOCOL_META_SYMBOL,
    StatusCode,
    assignMeta,
} from '@civkit/rpc';
import { ExpressRegistry, UploadedFile } from '@civkit/express';

import {
    MemoryLogger, TestTempFileManager, TestAsyncContext, startExpress, RunningServer, waitFor, PNG_BYTES,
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

class ConfiguredRegistry extends ExpressRegistry {
    static override envelope = IntegrityEnvelope;

    container = rootContainer.createChildContainer();
    logger = new MemoryLogger();
    tempFileManager = tmpMgr;
    asyncContext = new TestAsyncContext();
    title = 'Configured';
    override logoUrl = 'https://logo.test/l.png';
    override _BODY_PARSER_LIMIT = '1kb';

    constructor() {
        super();
        // Opt-in middlewares: one-shot CORS preflight answering, a test hook that fails, and raw binary bodies.
        this.expressMiddlewares.splice(2, 0, this.__CORSAllowOnceMiddleware.bind(this), this.throwingMiddleware);
        this.expressMiddlewares.push(this.__binaryParse.bind(this));
    }

    throwingMiddleware = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        const what = req.get('x-throw');
        if (what === 'app') {
            return next(new RateLimitedError({ message: 'slow down' }));
        }
        if (what === 'plain') {
            return next(new Error('kaboom'));
        }

        return next();
    };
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
            subType: file.claimedContentType?.subType,
            fileCount: reflect.input.__files.length,
        };
    }
}

let srv: RunningServer;

before(async () => {
    await registry.serviceReady();
    const router = express.Router();
    registry.registerMethodsToExpressRouter(router, '/spec.json');
    srv = await startExpress(router);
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

describe('ExpressRegistry envelopes', () => {
    it('IntegrityEnvelope wraps results and carries assigned meta', async () => {
        assert.ok(registry.host('hello') instanceof EnvelopedHost);
        assert.deepEqual(await json(await post('/hello', {})), { code: 200, status: 20000, data: { msg: 'hi' } });
        assert.deepEqual(await json(await post('/with/meta', {})), { code: 200, status: 20000, data: { x: 1 }, meta: { total: 5 } });
    });

    it('a per-method envelope: null bypasses the registry envelope', async () => {
        assert.deepEqual(await json(await post('/raw', {})), { x: 1 });
    });

    it('binary output passes through the envelope unwrapped', async () => {
        const r = await post('/bin', {});
        assert.match(r.headers.get('content-type')!, /^image\/png/);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG_BYTES);
    });

    it('ApplicationError transfer-protocol headers are applied on RPC failures', async () => {
        const r = await post('/limited', {});
        assert.equal(r.status, 429);
        assert.equal(r.headers.get('retry-after'), '5');
        assert.equal(r.headers.has('x-not-set'), false);
        const body = await json(r);
        assert.equal(body.status, 42901);
        assert.equal(body.message, 'too fast');
    });
});

describe('ExpressRegistry basic error handler', () => {
    it('maps ApplicationErrors raised by middlewares to their code, headers and JSON body', async () => {
        const r = await post('/hello', {}, { 'x-throw': 'app' });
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
        const r = await post('/hello', {}, { 'x-throw': 'plain' });
        assert.equal(r.status, 500);
        assert.equal(await r.text(), 'internal server error');
    });
});

describe('ExpressRegistry opt-in middlewares', () => {
    it('__CORSAllowOnceMiddleware lets origin-less and non-preflight requests through', async () => {
        const r = await fetch(`${srv.origin}/hello`, { method: 'OPTIONS' });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), null);
        await r.arrayBuffer();

        const r2 = await post('/hello', {}, { origin: 'https://a.test' });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers.get('access-control-allow-origin'), 'https://a.test');
        await r2.arrayBuffer();
    });

    it('__CORSAllowOnceMiddleware answers preflights itself, echoing method and headers', async () => {
        const r = await fetch(`${srv.origin}/hello`, {
            method: 'OPTIONS',
            headers: {
                origin: 'https://a.test',
                'access-control-request-method': 'PATCH',
                'access-control-request-headers': 'x-one',
            },
            signal: AbortSignal.timeout(200),
        });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-methods'), 'PATCH');
        assert.equal(r.headers.get('access-control-allow-headers'), 'x-one');
        await r.arrayBuffer();
    });

    it('__binaryParse caches a raw body as input.file with the claimed content type', async () => {
        seenFiles.length = 0;
        const r = await fetch(`${srv.origin}/upload`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-thing' },
            body: 'binary!',
        });
        assert.equal(r.status, 200);
        assert.deepEqual((await json(r)).data, { content: 'binary!', subType: 'x-thing', fileCount: 1 });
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
        const r = await fetch(`${srv.origin}/upload`, { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
        const { data } = await json(r);
        assert.equal(data.content, 'part1-part2');
        assert.equal(data.subType, 'octet-stream');
    });

    it('__binaryParse leaves already-parsed bodies alone', async () => {
        const r = await post('/upload', { a: 1 });
        assert.deepEqual((await json(r)).data, { file: null, input: { a: 1 } });
    });
});

describe('ExpressRegistry configuration', () => {
    it('a subclass _BODY_PARSER_LIMIT override limits request bodies', async () => {
        const r = await post('/hello', { pad: 'x'.repeat(4096) });
        await r.arrayBuffer();
        assert.ok(r.status >= 400, `expected rejection, got ${r.status}`);
    });

    it('registers the OpenAPI route on the given path (GET only)', async () => {
        const r = await post('/spec.json', {});
        assert.equal(r.status, 404);
        await r.arrayBuffer();
        const r2 = await fetch(`${srv.origin}/spec.json`);
        // Reached (not a 404); see the OpenAPI todo in express-registry.test.ts for why it is not a 200.
        assert.notEqual(r2.status, 404);
        await r2.arrayBuffer();
    });
});
