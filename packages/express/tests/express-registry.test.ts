import 'reflect-metadata';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';

import express from 'express';
import { container as rootContainer, singleton } from 'tsyringe';
import { Defer } from '@civkit/core/defer';
import {
    RPCHost,
    RPCReflection,
    ResourceNotFoundError,
    ParamValidationError,
    assignTransferProtocolMeta,
} from '@civkit/rpc';
import { ExpressRegistry, UploadedFile } from '@civkit/express';

import {
    MemoryLogger, TestTempFileManager, TestAsyncContext,
    startExpress, RunningServer, waitFor, buildMultipart, PNG_BYTES,
} from './fixtures';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

const tmpMgr = new TestTempFileManager();
const asyncCtx = new TestAsyncContext();

class TestRegistry extends ExpressRegistry {
    container = rootContainer.createChildContainer();
    logger = new MemoryLogger();
    tempFileManager = tmpMgr;
    asyncContext = asyncCtx;
    title = 'Express Test API';
}

const registry = new TestRegistry();
const { Method, Param, Ctx, RPCReflect } = registry.decorators();

type ExpressEnv = { req: express.Request & { files?: UploadedFile[]; }; res: express.Response; };

const probe = {
    aborted: Defer<string>(),
    entered: Defer<void>(),
    infiniteDestroyed: Defer<void>(),
    files: [] as { field?: string; claimedName?: string; claimedMime?: string; path: string; content: string; }[],
};

function plainInput(input: Record<string, any>) {
    const r: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
        if (v instanceof Object && typeof (v as any).filePath?.then === 'function') {
            r[k] = '[file]';
            continue;
        }
        r[k] = v;
    }

    return r;
}

@singleton()
class TestHost extends RPCHost {
    override init() {
        this.emit('ready');
    }

    @Method()
    echo(@RPCReflect() reflect: RPCReflection) {
        return { input: plainInput(reflect.input) };
    }

    @Method({ name: 'nested.deep.echo' })
    nestedEcho(@RPCReflect() reflect: RPCReflection) {
        return { input: plainInput(reflect.input), name: reflect.name };
    }

    @Method({ name: 'user.get', proto: { http: { action: 'GET', path: '/users/:id' } } })
    getUser(@Param('id') id: string, @RPCReflect() reflect: RPCReflection) {
        return { id, input: plainInput(reflect.input) };
    }

    @Method({ name: 'multi', proto: { http: { action: ['get', 'PUT', 'bogus'] } } })
    multi(@Ctx() ctx: ExpressEnv) {
        return { method: ctx.req.method };
    }

    @Method({ name: 'needs' })
    needs(@Param('n', { required: true }) n: number) {
        return { n };
    }

    @Method({ name: 'ctx.info' })
    ctxInfo(@Ctx() ctx: ExpressEnv) {
        return {
            method: ctx.req.method,
            path: ctx.req.path,
            ip: ctx.req.ip,
            hasRes: typeof ctx.res.setHeader === 'function',
        };
    }

    @Method({ name: 'upload' })
    async upload(@Ctx() ctx: ExpressEnv, @RPCReflect() reflect: RPCReflection) {
        for (const f of ctx.req.files || []) {
            const p = await f.filePath;
            probe.files.push({
                field: f.field,
                claimedName: f.claimedName,
                claimedMime: f.claimedMime,
                path: p,
                content: fs.readFileSync(p, 'utf-8'),
            });
        }

        return { input: plainInput(reflect.input), fileCount: ctx.req.files?.length ?? 0 };
    }

    @Method({ name: 'out.string' })
    outString() {
        return 'plain text';
    }

    @Method({ name: 'out.buffer' })
    outBuffer() {
        return PNG_BYTES;
    }

    @Method({ name: 'out.typed-buffer' })
    outTypedBuffer() {
        return assignTransferProtocolMeta(Buffer.from('xyz'), { contentType: 'application/x-custom' });
    }

    @Method({ name: 'out.u8' })
    outU8() {
        return new Uint8Array([0x68, 0x69]);
    }

    @Method({ name: 'out.stream' })
    outStream() {
        return Readable.from([Buffer.from('chunk1-'), Buffer.from('chunk2')], { objectMode: false });
    }

    @Method({ name: 'out.objstream' })
    outObjStream() {
        return Readable.from([{ a: 1 }, { b: 2 }]);
    }

    @Method({ name: 'out.generator' })
    async *outGenerator() {
        yield { n: 1 };
        yield { n: 2 };
    }

    @Method({ name: 'out.blob' })
    outBlob() {
        return new File(['hello blob'], 'my file.txt', { type: 'text/plain' });
    }

    @Method({ name: 'out.anon-blob' })
    outAnonBlob() {
        return new Blob(['abc']);
    }

    @Method({ name: 'out.tpm' })
    outTpm() {
        return assignTransferProtocolMeta({ ok: true }, {
            code: 201,
            headers: { 'x-custom': 'yes', 'x-skipped': undefined },
        });
    }

    @Method({ name: 'out.tpm-string' })
    outTpmString() {
        return assignTransferProtocolMeta('<b>hi</b>', { contentType: 'text/html; charset=utf-8' });
    }

    @Method({ name: 'out.null' })
    outNull() {
        return null;
    }

    @Method({ name: 'sneaky' })
    sneaky(@Ctx() ctx: ExpressEnv) {
        ctx.res.end('sneaky write');

        return { official: true };
    }

    @Method({ name: 'fail.app' })
    failApp() {
        throw new ResourceNotFoundError({ message: 'nothing here' });
    }

    @Method({ name: 'fail.async' })
    async failAsync() {
        await Promise.resolve();
        throw new ParamValidationError({ message: 'bad thing', path: 'x' });
    }

    @Method({ name: 'fail.plain' })
    failPlain() {
        throw new Error('boom');
    }

    @Method({ name: 'slow' })
    async slow(@RPCReflect() reflect: RPCReflection) {
        probe.entered.resolve();
        const reason = await new Promise<string>((resolve) => {
            reflect.signal.addEventListener('abort', () => resolve(`${reflect.signal.reason}`), { once: true });
        });
        probe.aborted.resolve(reason);

        return { reason };
    }

    @Method({ name: 'infinite' })
    infinite() {
        let i = 0;
        const stream = new Readable({
            read() {
                if (i++ === 0) {
                    this.push('first-chunk');
                }
            },
        });
        stream.once('close', () => probe.infiniteDestroyed.resolve());

        return stream;
    }
}

@singleton()
class FlakyHost extends RPCHost {
    initCalls = 0;
    override init() {
        this.initCalls++;
        this.emit('ready');
    }

    @Method({ name: 'flaky.ping' })
    ping() {
        return { initCalls: this.initCalls };
    }
}

@singleton()
class BrokenHost extends RPCHost {
    override init() {
        throw new Error('host cannot start');
    }

    @Method({ name: 'broken.ping' })
    ping() {
        return 'unreachable';
    }
}

let srv: RunningServer;
const router = express.Router();

before(async () => {
    await registry.serviceReady();
    registry.registerMethodsToExpressRouter(router);
    srv = await startExpress(router);
});

after(async () => {
    await srv?.close();
    tmpMgr.cleanup();
});

beforeEach(() => {
    registry.logger.clear();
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

describe('ExpressRegistry routing', () => {
    it('serves a method on POST /<dotted/name> and POST /rpc/<dotted.name>', async () => {
        assert.ok(registry.host('echo') instanceof TestHost);
        const r1 = await post('/echo', { a: 1 });
        assert.equal(r1.status, 200);
        assert.deepEqual(await json(r1), { input: { a: 1 } });

        const r2 = await post('/nested/deep/echo', { b: 2 });
        assert.deepEqual(await json(r2), { input: { b: 2 }, name: 'nested.deep.echo' });

        const r3 = await post('/rpc/nested.deep.echo', { c: 3 });
        assert.deepEqual(await json(r3), { input: { c: 3 }, name: 'nested.deep.echo' });
    });

    it('unknown paths and unregistered methods fall through to the Express 404', async () => {
        const r = await post('/no/such/thing', {});
        assert.equal(r.status, 404);
        await r.arrayBuffer();

        const r2 = await fetch(`${srv.origin}/echo`);
        assert.equal(r2.status, 404);
        await r2.arrayBuffer();
    });

    it('answers HEAD and OPTIONS with an empty 200 without invoking the method', async () => {
        const runs: string[] = [];
        const listener = (name: string) => runs.push(name);
        registry.on('run', listener);
        try {
            for (const method of ['OPTIONS', 'HEAD']) {
                const r = await fetch(`${srv.origin}/echo`, { method });
                assert.equal(r.status, 200, method);
                assert.equal(await r.text(), '');
            }
            assert.deepEqual(runs, []);
        } finally {
            registry.off('run', listener);
        }
    });

    it('custom http path with :param binds the segment; http actions are added on top of POST', async () => {
        const r = await fetch(`${srv.origin}/users/u-42?extra=1`);
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { id: 'u-42', input: { extra: '1', id: 'u-42' } });

        // Unlike the Koa adapter, POST stays registered next to the declared action.
        const r2 = await post('/users/u-43', {});
        assert.equal(r2.status, 200);
        assert.equal((await json(r2)).id, 'u-43');

        const r3 = await fetch(`${srv.origin}/rpc/user.get?id=7`);
        assert.equal((await json(r3)).id, '7');
    });

    it('decodes URI-encoded path parameters', async () => {
        const r = await fetch(`${srv.origin}/users/a%20b`);
        assert.equal((await json(r)).id, 'a b');
    });

    it('path params take precedence over body, body over query', async () => {
        const r = await fetch(`${srv.origin}/rpc/echo?a=q&b=q&c=q`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ b: 'body', c: 'body' }),
        });
        assert.deepEqual(await json(r), { input: { a: 'q', b: 'body', c: 'body' } });

        const r2 = await fetch(`${srv.origin}/users/from-path?id=from-query`);
        assert.equal((await json(r2)).id, 'from-path');
    });

    it('parses query strings the Express 5 way: repeated keys become arrays, brackets stay literal', async () => {
        const r = await fetch(`${srv.origin}/users/7?x=1&x=2&a[b]=1&c[]=2&c[]=3`);
        assert.deepEqual((await json(r)).input, { id: '7', x: ['1', '2'], 'a[b]': '1', 'c[]': ['2', '3'] });
    });

    it('accepts an array of http actions case-insensitively and skips unknown verbs', async () => {
        for (const method of ['GET', 'PUT', 'POST']) {
            const r = await fetch(`${srv.origin}/multi`, { method });
            assert.equal(r.status, 200, method);
            assert.deepEqual(await json(r), { method });
        }
    });

    it('registerParticularRoute() adds an extra route for an existing method', async () => {
        await registry.registerParticularRoute('echo', router, '/aliases/echo-here');
        const r = await post('/aliases/echo-here', { z: 1 });
        assert.deepEqual(await json(r), { input: { z: 1 } });

        await registry.registerParticularRoute('user.get', router, '/aliases/user/:id');
        const r2 = await fetch(`${srv.origin}/aliases/user/abc`);
        assert.equal((await json(r2)).id, 'abc');

        const h = await fetch(`${srv.origin}/aliases/echo-here`, { method: 'OPTIONS' });
        assert.equal(h.status, 200);
        await h.arrayBuffer();
    });

    it('registerParticularRoute() rejects unknown method names', async () => {
        await assert.rejects(registry.registerParticularRoute('nope', router, '/x'), /No such rpc method: nope/);
    });

    it('makeShimController() rejects unknown method names', () => {
        assert.throws(() => registry.makeShimController('nope'), /Unknown rpc method: nope/);
    });

    it('exposes { req, res } as the call environment', async () => {
        const r = await fetch(`${srv.origin}/ctx/info`, { method: 'POST' });
        const body = await json(r);
        assert.equal(body.method, 'POST');
        assert.equal(body.path, '/ctx/info');
        assert.equal(body.hasRes, true);
    });
});

describe('ExpressRegistry input parsing', () => {
    it('parses JSON bodies', async () => {
        const r = await post('/echo', { s: 'x', n: 1, arr: [1, 2], o: { k: true } });
        assert.deepEqual(await json(r), { input: { s: 'x', n: 1, arr: [1, 2], o: { k: true } } });
    });

    it('parses urlencoded bodies (extended syntax)', async () => {
        const r = await fetch(`${srv.origin}/echo`, {
            method: 'POST',
            body: new URLSearchParams({ a: '1', 'o[k]': 'v' }),
        });
        assert.deepEqual(await json(r), { input: { a: '1', o: { k: 'v' } } });
    });

    it('merges query string values', async () => {
        const r = await fetch(`${srv.origin}/echo?q=1&q=2&single=s`, { method: 'POST' });
        assert.deepEqual(await json(r), { input: { q: ['1', '2'], single: 's' } });
    });

    it('malformed JSON is turned into a 500 by the basic error handler', async () => {
        const r = await fetch(`${srv.origin}/echo`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{not json',
        });
        assert.equal(r.status, 500);
        assert.equal(await r.text(), 'internal server error');
        assert.ok(registry.logger.messages('warn').some((x) => x.startsWith('HTTP framework stack error')));
    });

    describe('multipart/form-data', () => {
        beforeEach(() => {
            probe.files.length = 0;
        });

        it('parses fields, [] array fields and files', async () => {
            const form = new FormData();
            form.append('name', 'alice');
            form.append('tags[]', 'a');
            form.append('tags[]', 'b');
            form.append('doc', new Blob(['file content'], { type: 'text/plain' }), 'doc.txt');
            form.append('many[]', new Blob(['m1']), 'm1.bin');
            form.append('many[]', new Blob(['m2']), 'm2.bin');

            const r = await fetch(`${srv.origin}/upload`, { method: 'POST', body: form });
            assert.equal(r.status, 200);
            const body = await json(r);
            assert.equal(body.fileCount, 3);
            assert.equal(body.input.name, 'alice');
            assert.deepEqual(body.input.tags, ['a', 'b']);
            assert.equal(body.input.doc, '[file]');
            assert.equal(body.input.many.length, 2);

            const doc = probe.files.find((x) => x.field === 'doc')!;
            assert.equal(doc.claimedName, 'doc.txt');
            assert.equal(doc.claimedMime, 'text/plain');
            assert.equal(doc.content, 'file content');
        });

        it('JSON-typed fields are parsed, invalid JSON is kept as text, and field names are URI-decoded', async () => {
            const { body, contentType } = buildMultipart([
                { name: 'obj', value: '{"k":[1,2]}', contentType: 'application/json' },
                { name: 'bad', value: '{oops', contentType: 'application/json' },
                { name: 'enc%20oded', value: 'v' },
                { name: 'list[]', value: '1', contentType: 'application/json' },
            ]);
            const r = await fetch(`${srv.origin}/upload`, {
                method: 'POST', headers: { 'content-type': contentType }, body,
            });
            const { input } = await json(r);
            assert.deepEqual(input.obj, { k: [1, 2] });
            assert.equal(input.bad, '{oops');
            assert.equal(input['enc oded'], 'v');
            assert.deepEqual(input.list, [1]);
        });

        it('removes uploaded temp files once the response is done', async () => {
            const form = new FormData();
            form.append('f', new Blob(['temp']), 't.txt');
            const r = await fetch(`${srv.origin}/upload`, { method: 'POST', body: form });
            await r.arrayBuffer();
            assert.equal(probe.files.length, 1);
            assert.ok(await waitFor(() => !fs.existsSync(probe.files[0].path)), 'temp file should be unlinked');
        });

        it('a truncated multipart body is answered with DataStreamBrokenError (400)', async () => {
            const { body, contentType } = buildMultipart([{ name: 'f', value: 'data', filename: 'f.txt' }]);
            const truncated = body.subarray(0, body.length - 20);
            const r = await fetch(`${srv.origin}/upload`, {
                method: 'POST', headers: { 'content-type': contentType }, body: truncated,
                signal: AbortSignal.timeout(2000),
            });
            assert.equal(r.status, 400);
            assert.equal((await json(r)).name, 'DataStreamBrokenError');
        });
    });
});

describe('ExpressRegistry output handling', () => {
    it('serializes plain objects as JSON', async () => {
        const r = await post('/echo', { a: 1 });
        assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
        await r.arrayBuffer();
    });

    it('serves strings as text/plain', async () => {
        const r = await post('/out/string');
        assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.equal(await r.text(), 'plain text');
    });

    it('sniffs the content type of Buffers, unless TPM sets one', async () => {
        const r = await post('/out/buffer');
        assert.match(r.headers.get('content-type')!, /^image\/png/);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG_BYTES);

        const r2 = await post('/out/typed-buffer');
        assert.equal(r2.headers.get('content-type'), 'application/x-custom');
        assert.equal(await r2.text(), 'xyz');
    });

    it('converts typed arrays to Buffers', async () => {
        const r = await post('/out/u8');
        assert.equal(await r.text(), 'hi');
    });

    it('pipes binary Readables', async () => {
        const r = await post('/out/stream');
        assert.equal(await r.text(), 'chunk1-chunk2');
    });

    it('encodes object-mode Readables and async iterables as NDJSON', async () => {
        const r = await post('/out/objstream');
        assert.equal(r.headers.get('content-type'), 'application/x-ndjson; charset=UTF-8');
        assert.equal(await r.text(), '{"a":1}\n{"b":2}\n');

        const r2 = await post('/out/generator');
        assert.equal(await r2.text(), '{"n":1}\n{"n":2}\n');
    });

    it('serves Files as attachments; anonymous Blobs without disposition', async () => {
        const r = await post('/out/blob');
        assert.match(r.headers.get('content-type')!, /^text\/plain/);
        assert.equal(r.headers.get('content-length'), '10');
        assert.equal(r.headers.get('content-disposition'), `attachment; filename="my file.txt"; filename*=UTF-8''my%20file.txt`);
        assert.equal(await r.text(), 'hello blob');

        const r2 = await post('/out/anon-blob');
        assert.equal(r2.headers.get('content-disposition'), null);
        assert.equal(await r2.text(), 'abc');
    });

    it('applies transfer-protocol metadata: status code, headers and content type', async () => {
        const r = await post('/out/tpm');
        assert.equal(r.status, 201);
        assert.equal(r.headers.get('x-custom'), 'yes');
        assert.equal(r.headers.has('x-skipped'), false);
        assert.deepEqual(await json(r), { ok: true });

        const r2 = await post('/out/tpm-string');
        assert.equal(r2.headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal(await r2.text(), '<b>hi</b>');
    });

    it('a null result is serialized as JSON null', async () => {
        const r = await post('/out/null');
        assert.equal(r.status, 200);
        assert.equal(await r.text(), 'null');
    });

    it('_hack_block_unauthorized_send stops methods from writing the response themselves', async () => {
        registry._hack_block_unauthorized_send = true;
        try {
            const r = await post('/sneaky');
            assert.equal(r.status, 200);
            assert.deepEqual(await json(r), { official: true });
            assert.ok(registry.logger.messages('warn').some((x) => x.startsWith('Unauthorized send detected')));
        } finally {
            registry._hack_block_unauthorized_send = false;
        }
    });
});

describe('ExpressRegistry error mapping', () => {
    it('maps ApplicationErrors to their HTTP code and JSON body', async () => {
        const r = await post('/fail/app');
        assert.equal(r.status, 404);
        assert.match(r.headers.get('content-type')!, /^application\/json/);
        const body = await json(r);
        assert.equal(body.name, 'ResourceNotFoundError');
        assert.equal(body.status, 40401);
        assert.equal(body.message, 'nothing here');

        const r2 = await post('/fail/async');
        assert.equal(r2.status, 400);
        assert.equal((await json(r2)).message, 'bad thing');
    });

    it('missing required params are a 400 ParamValidationError', async () => {
        const r = await post('/needs', {});
        assert.equal(r.status, 400);
        assert.equal((await json(r)).name, 'ParamValidationError');

        const ok = await post('/needs', { n: '5' });
        assert.deepEqual(await json(ok), { n: 5 });
    });

    it('maps plain Errors to 500 and logs a warning with a redacted request brief', async () => {
        const r = await post('/fail/plain', { x: 1 }, { authorization: 'Bearer secret-token-1234', cookie: 'sid=abc' });
        assert.equal(r.status, 500);
        await r.arrayBuffer();
        const warn = registry.logger.records.find((x) => x.level === 'warn' && x.message === 'Error serving incoming request');
        assert.ok(warn);
        const brief = (warn!.args[1] as any).brief;
        assert.equal(brief.method, 'POST');
        assert.equal(brief.url, '/fail/plain');
        assert.deepEqual(brief.resp, { x: 1 });
        assert.match(brief.headers.authorization, /^\[REDACTED \d+ characters ends with 1234\]$/);
        assert.match(brief.headers.cookie, /^\[REDACTED \d+ characters\]$/);
    });

    it('emits run / ran / fail events with { req, res } as env', async () => {
        const events: [string, string, any][] = [];
        const onRun = (name: string, _input: any, env: any) => events.push(['run', name, env]);
        const onRan = (name: string, _input: any, _result: any, _t0: number, env: any) => events.push(['ran', name, env]);
        const onFail = (err: Error, name: string, _input: any, _t0: number, env: any) => events.push(['fail', `${name}:${err.message}`, env]);
        registry.on('run', onRun);
        registry.on('ran', onRan);
        registry.on('fail', onFail);
        try {
            await (await post('/echo', {})).arrayBuffer();
            await (await post('/fail/plain', {})).arrayBuffer();
        } finally {
            registry.off('run', onRun);
            registry.off('ran', onRan);
            registry.off('fail', onFail);
        }
        assert.deepEqual(events.map((x) => [x[0], x[1]]), [
            ['run', 'echo'],
            ['ran', 'echo'],
            ['run', 'fail.plain'],
            ['fail', 'fail.plain:boom'],
        ]);
        for (const [, , env] of events) {
            assert.equal(typeof env.req.method, 'string');
            assert.equal(typeof env.res.end, 'function');
        }
    });

    it('revives a crippled host before serving the request', async () => {
        const flaky = registry.host('flaky.ping') as FlakyHost;
        const before = (await json(await post('/flaky/ping'))).initCalls;
        flaky.emit('crippled');
        const r2 = await post('/flaky/ping');
        assert.equal(r2.status, 200);
        assert.equal((await json(r2)).initCalls, before + 1);
        assert.ok(registry.logger.messages('info').some((x) => x.includes('recovered successfully')));
    });

    it('failures outside the RPC call are logged and answered with the marshalled error', async () => {
        assert.equal(registry.conf.get('broken.ping')?.hostProto, BrokenHost.prototype);
        const r = await post('/broken/ping');
        const body = await json(r);
        assert.equal(body.message, 'host cannot start');
        assert.ok(registry.logger.records.some((x) => x.level === 'warn' && (x.args[1] as any)?.err?.message === 'host cannot start'));
    });

    it('failures outside the RPC call use a 5xx status', async () => {
        const r = await post('/broken/ping');
        await r.arrayBuffer();
        assert.equal(r.status, 500);
    });

    it('aborts the RPC signal when the client disconnects', async () => {
        probe.entered = Defer();
        probe.aborted = Defer();
        const ac = new AbortController();
        const pending = fetch(`${srv.origin}/slow`, { method: 'POST', signal: ac.signal }).catch((err) => err);
        await within(probe.entered.promise, 'entered');
        ac.abort();
        assert.equal(await within(probe.aborted.promise, 'aborted'), 'Connection closed by the other end.');
        assert.equal((await pending).name, 'AbortError');
    });

    it('destroys the output stream when the client goes away mid-stream', async () => {
        probe.infiniteDestroyed = Defer();
        const ac = new AbortController();
        const r = await fetch(`${srv.origin}/infinite`, { method: 'POST', signal: ac.signal });
        const reader = r.body!.getReader();
        const { value } = await reader.read();
        assert.equal(Buffer.from(value!).toString(), 'first-chunk');
        ac.abort();
        await reader.read().catch(() => undefined);
        await within(probe.infiniteDestroyed.promise, 'the stream to be destroyed');
        assert.ok(await waitFor(() => registry.logger.messages('warn').some((x) => x.startsWith('Response stream closed before readable ended'))));
    });
});

describe('ExpressRegistry CORS', () => {
    it('reflects the request origin on normal requests', async () => {
        const r = await post('/echo', {}, { origin: 'https://example.test' });
        assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.test');
        assert.equal(r.headers.get('access-control-allow-credentials'), 'true');
        assert.equal(r.headers.get('access-control-max-age'), '25200');
        await r.arrayBuffer();
    });

    it('adds no CORS headers without an Origin', async () => {
        const r = await post('/echo', {});
        assert.equal(r.headers.get('access-control-allow-origin'), null);
        await r.arrayBuffer();
    });

    it('answers preflights with allowed methods and echoed headers', async () => {
        const r = await fetch(`${srv.origin}/echo`, {
            method: 'OPTIONS',
            headers: {
                origin: 'https://example.test',
                'access-control-request-method': 'POST',
                'access-control-request-headers': 'x-foo',
            },
        });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.test');
        assert.equal(r.headers.get('access-control-allow-methods'), 'GET,POST,OPTIONS,HEAD,PUT,DELETE,PATCH,TRACE');
        assert.equal(r.headers.get('access-control-allow-headers'), 'x-foo');
        await r.arrayBuffer();
    });
});

describe('ExpressRegistry OpenAPI endpoint', () => {
    it('documents http and rpc style paths', () => {
        const doc = registry.openAPIManager.createOpenAPIObject('http://x', {}, TestRegistry.envelope, { style: 'http' });
        assert.ok(doc.paths['/echo']?.post);
        assert.ok(doc.paths['/users/{id}']?.get);
        assert.ok(doc.paths['/users/{id}']?.post);
        assert.equal(doc.paths['/rpc/echo'], undefined);
        const rpc = registry.openAPIManager.createOpenAPIObject('http://x', {}, TestRegistry.envelope, { style: 'rpc' });
        assert.ok(rpc.paths['/rpc/echo']?.post);
    });

    it('serves the OpenAPI document on GET /openapi.json', async () => {
        const r = await fetch(`${srv.origin}/openapi.json`);
        assert.equal(r.status, 200);
        const doc = await json(r);
        assert.equal(doc.info.title, 'Express Test API');
        assert.ok(doc.paths['/echo']);
    });
});

describe('ExpressRegistry helpers', () => {
    it('briefHeaders() flattens values and redacts credentials', () => {
        assert.deepEqual(registry.briefHeaders({
            'x-a': 'a',
            'set-cookie': ['c1', 'c2'],
            authorization: 'Basic abcdefgh',
            cookie: 'k=v',
        }), {
            'x-a': 'a',
            'set-cookie': 'c1,c2',
            authorization: '[REDACTED 14 characters ends with efgh]',
            cookie: '[REDACTED 3 characters]',
        });
    });

    it('briefBody() summarizes binary, streaming and large bodies', () => {
        assert.equal(registry.briefBody(Buffer.alloc(3)), '[Buffer(3)]');
        assert.equal(registry.briefBody(Readable.from([])), '[Stream]');
        assert.equal(registry.briefBody('x'.repeat(2000)), '[LargeTextAlike(2000)]');
        assert.equal(registry.briefBody('short'), 'short');
    });
});
