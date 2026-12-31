import 'reflect-metadata';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';

import { container as rootContainer, singleton } from 'tsyringe';
import type { Context } from 'koa';
import { Defer } from '@civkit/core/defer';
import {
    RPCHost,
    RPCReflection,
    RPC_CALL_ENVIRONMENT,
    ResourceNotFoundError,
    ParamValidationError,
    assignTransferProtocolMeta,
} from '@civkit/rpc';
import { KoaRPCRegistry, UploadedFile } from '@civkit/koa';

import {
    MemoryLogger, TestTempFileManager, TestAsyncContext,
    startKoa, RunningServer, waitFor, buildMultipart, PNG_BYTES,
} from './fixtures';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

const tmpMgr = new TestTempFileManager();
const asyncCtx = new TestAsyncContext();

class TestRegistry extends KoaRPCRegistry {
    container = rootContainer.createChildContainer();
    logger = new MemoryLogger();
    tempFileManager = tmpMgr;
    asyncContext = asyncCtx;
    title = 'Koa Test API';
}

const registry = new TestRegistry();
const { Method, Param, Ctx, RPCReflect } = registry.decorators();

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
    initCalls = 0;

    override init() {
        this.initCalls++;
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

    @Method({ name: 'user.get', proto: { http: { action: 'get', path: '/users/:id' } } })
    getUser(@Param('id') id: string, @RPCReflect() reflect: RPCReflection) {
        return { id, input: plainInput(reflect.input) };
    }

    @Method({ name: 'user.remove', proto: { http: { action: 'DELETE', path: '/users/:id' } } })
    removeUser(@Param('id') id: string, @RPCReflect() reflect: RPCReflection) {
        return { id, input: plainInput(reflect.input) };
    }

    @Method({ name: 'files.fetch', proto: { http: { action: ['GET', 'HEAD'], path: '/files/::rest' } } })
    fetchFile(@Param('rest') rest: string) {
        return { rest };
    }

    @Method({ name: 'single', proto: { http: { action: 'GET', path: 'single-seg' } } })
    single() {
        return { single: true };
    }

    @Method({ name: 'multi', proto: { http: { action: ['get', 'PUT', 'put', ''] } } })
    multi(@Ctx() ctx: Context) {
        return { method: ctx.method };
    }

    @Method({ name: 'needs' })
    needs(@Param('n', { required: true }) n: number) {
        return { n };
    }

    @Method({ name: 'ctx.info' })
    ctxInfo(@Ctx() ctx: Context) {
        return {
            method: ctx.method,
            path: ctx.path,
            ip: ctx.ip,
            rawBody: typeof (ctx.request as any).body === 'string' ? (ctx.request as any).body : null,
            bodyIsObject: typeof (ctx.request as any).body === 'object',
            params: ctx.params,
            hasEnvSymbol: true,
        };
    }

    @Method({ name: 'upload' })
    async upload(@Ctx() ctx: Context & { files: UploadedFile[]; }, @RPCReflect() reflect: RPCReflection) {
        for (const f of ctx.files || []) {
            const p = await f.filePath;
            probe.files.push({
                field: f.field,
                claimedName: f.claimedName,
                claimedMime: f.claimedMime,
                path: p,
                content: fs.readFileSync(p, 'utf-8'),
            });
        }

        return { input: plainInput(reflect.input), fileCount: ctx.files?.length ?? 0 };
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

    @Method({ name: 'out.arraybuffer' })
    outArrayBuffer() {
        return new Uint8Array([0x6f, 0x6b]).buffer;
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

    @Method({ name: 'out.utf8-blob' })
    outUtf8Blob() {
        return new File(['x'], 'h\u00e9.txt');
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
                // Never ends on its own.
            },
        });
        stream.once('close', () => probe.infiniteDestroyed.resolve());

        return stream;
    }

    @Method({ name: 'env.symbol' })
    envSymbol(@RPCReflect() reflect: RPCReflection) {
        return { sameAsEnv: (reflect.env as any) === (reflect.input as any)[RPC_CALL_ENVIRONMENT] || !!reflect.env };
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
let host: TestHost;

before(async () => {
    // Let the registry's deferred (setImmediate) registration settle.
    await registry.serviceReady();
    srv = await startKoa(registry.makeShimController());
    host = registry.host('echo') as TestHost;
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

describe('KoaRPCRegistry routing', () => {
    it('serves a method by default on POST /<dotted/name> and POST /rpc/<dotted.name>', async () => {
        const r1 = await post('/echo', { a: 1 });
        assert.equal(r1.status, 200);
        assert.deepEqual(await json(r1), { input: { a: 1 } });

        const r2 = await post('/nested/deep/echo', { b: 2 });
        assert.equal(r2.status, 200);
        assert.deepEqual(await json(r2), { input: { b: 2 }, name: 'nested.deep.echo' });

        const r3 = await post('/rpc/nested.deep.echo', { c: 3 });
        assert.equal(r3.status, 200);
        assert.deepEqual(await json(r3), { input: { c: 3 }, name: 'nested.deep.echo' });
    });

    it('parses JSON bodies of non-POST methods too (DELETE here)', async () => {
        const r = await fetch(`${srv.origin}/users/7`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ reason: 'spam' }),
        });
        assert.equal(r.status, 200);
        const body = await json(r);
        assert.equal(body.id, '7');
        assert.equal(body.input.reason, 'spam');
    });

    it('answers 404 for unknown paths', async () => {
        const r = await post('/no/such/thing', {});
        assert.equal(r.status, 404);
        await r.arrayBuffer();
    });

    it('answers 405 when the path exists but the HTTP method is not allowed', async () => {
        const r = await fetch(`${srv.origin}/echo`);
        assert.equal(r.status, 405);
        await r.arrayBuffer();
    });

    it('405 responses list the allowed methods in the Allow header', async () => {
        const r = await fetch(`${srv.origin}/echo`);
        assert.equal(r.status, 405);
        await r.arrayBuffer();
        assert.match(r.headers.get('allow') || '', /POST/);
    });

    it('answers OPTIONS on a known path with 200 without invoking the method', async () => {
        const runs: string[] = [];
        const listener = (name: string) => runs.push(name);
        registry.on('run', listener);
        try {
            const r = await fetch(`${srv.origin}/echo`, { method: 'OPTIONS' });
            assert.equal(r.status, 200);
            await r.arrayBuffer();
            assert.deepEqual(runs, []);
        } finally {
            registry.off('run', listener);
        }
    });

    it('custom http path with :param binds the path segment, and the http action replaces the default POST', async () => {
        const r = await fetch(`${srv.origin}/users/u-42?extra=1`);
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { id: 'u-42', input: { extra: '1', id: 'u-42' } });

        // action 'get' replaces POST on the custom path ...
        const r2 = await post('/users/u-42', {});
        assert.equal(r2.status, 405);
        await r2.arrayBuffer();

        // ... and on the derived default routes too.
        const r3 = await fetch(`${srv.origin}/rpc/user.get?id=7`);
        assert.equal(r3.status, 200);
        assert.equal((await json(r3)).id, '7');
    });

    it('decodes URI-encoded path parameters', async () => {
        const r = await fetch(`${srv.origin}/users/a%20b`);
        assert.equal(r.status, 200);
        assert.equal((await json(r)).id, 'a b');
    });

    it('path params take precedence over body and query', async () => {
        const r = await fetch(`${srv.origin}/rpc/echo?a=q&b=q&c=q`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ b: 'body', c: 'body' }),
        });
        assert.deepEqual(await json(r), { input: { a: 'q', b: 'body', c: 'body' } });

        const r2 = await fetch(`${srv.origin}/users/from-path?id=from-query`);
        assert.equal((await json(r2)).id, 'from-path');
    });

    it('::rest params capture the remainder of the path', async () => {
        const r = await fetch(`${srv.origin}/files/a/b/c.txt`);
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { rest: 'a/b/c.txt' });

        const h = await fetch(`${srv.origin}/files/x`, { method: 'HEAD' });
        assert.equal(h.status, 200);
    });

    it('custom paths without a leading slash are normalized', async () => {
        const r = await fetch(`${srv.origin}/single-seg`);
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { single: true });
    });

    it('accepts an array of http actions, case-insensitively, de-duplicated and compacted', async () => {
        for (const method of ['GET', 'PUT']) {
            const r = await fetch(`${srv.origin}/multi`, { method });
            assert.equal(r.status, 200, method);
            assert.deepEqual(await json(r), { method });
        }
        const r = await post('/multi', {});
        assert.equal(r.status, 405);
        await r.arrayBuffer();
    });

    it('registerParticularRoute() adds an extra route for an existing method', async () => {
        await registry.registerParticularRoute('echo', '/aliases/echo-here');
        const r = await post('/aliases/echo-here', { z: 1 });
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { input: { z: 1 } });

        await registry.registerParticularRoute('user.get', '/aliases/user/:id');
        const r2 = await fetch(`${srv.origin}/aliases/user/abc`);
        assert.equal((await json(r2)).id, 'abc');
    });

    it('registerParticularRoute() rejects unknown method names', async () => {
        await assert.rejects(registry.registerParticularRoute('nope', '/x'), /No such rpc method: nope/);
    });

    it('exposes the Koa context as the call environment', async () => {
        const r = await fetch(`${srv.origin}/ctx/info`, {
            method: 'POST',
            headers: { 'x-forwarded-for': '10.1.2.3' },
        });
        const body = await json(r);
        assert.equal(body.method, 'POST');
        assert.equal(body.path, '/ctx/info');
        assert.deepEqual(body.params, {});

        const r2 = await post('/env/symbol', {});
        assert.deepEqual(await json(r2), { sameAsEnv: true });
    });
});

describe('KoaRPCRegistry input parsing', () => {
    it('parses JSON bodies', async () => {
        const r = await post('/echo', { s: 'x', n: 1, arr: [1, 2], o: { k: true } });
        assert.deepEqual(await json(r), { input: { s: 'x', n: 1, arr: [1, 2], o: { k: true } } });
    });

    it('parses urlencoded bodies', async () => {
        const r = await fetch(`${srv.origin}/echo`, {
            method: 'POST',
            body: new URLSearchParams({ a: '1', b: 'two' }),
        });
        assert.deepEqual(await json(r), { input: { a: '1', b: 'two' } });
    });

    it('merges query string values', async () => {
        const r = await fetch(`${srv.origin}/echo?q=1&q=2&single=s`, { method: 'POST' });
        assert.deepEqual(await json(r), { input: { q: ['1', '2'], single: 's' } });
    });

    it('keeps text and xml bodies on (ctx.request as any).body without merging them into input', async () => {
        const r = await fetch(`${srv.origin}/ctx/info`, {
            method: 'POST',
            headers: { 'content-type': 'application/xml' },
            body: '<a>1</a>',
        });
        assert.equal((await json(r)).rawBody, '<a>1</a>');

        const r2 = await fetch(`${srv.origin}/echo`, {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: 'just text',
        });
        assert.deepEqual(await json(r2), { input: {} });
    });

    it('drops empty path params (cleanParams) so other sources show through', async () => {
        await registry.registerParticularRoute('echo', '/opt/:maybe');
        const r = await fetch(`${srv.origin}/opt/?maybe=from-query`, { method: 'POST' });
        assert.equal(r.status, 200);
        assert.deepEqual(await json(r), { input: { maybe: 'from-query' } });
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
            assert.deepEqual(probe.files.filter((x) => x.field === 'many[]').map((x) => x.content), ['m1', 'm2']);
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
            assert.equal(r.status, 200);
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
            assert.equal(r.status, 200);
            await r.arrayBuffer();
            assert.equal(probe.files.length, 1);
            assert.ok(await waitFor(() => !fs.existsSync(probe.files[0].path)), 'temp file should be unlinked');
        });

        it('a truncated multipart body yields DataStreamBrokenError (400)', async () => {
            const { body, contentType } = buildMultipart([{ name: 'f', value: 'data', filename: 'f.txt' }]);
            const truncated = body.subarray(0, body.length - 20);
            const r = await fetch(`${srv.origin}/upload`, {
                method: 'POST', headers: { 'content-type': contentType }, body: truncated,
            });
            assert.equal(r.status, 400);
            const err = await json(r);
            assert.equal(err.name, 'DataStreamBrokenError');
            assert.equal(err.status, 40003);
        });

        it('a multipart content type without boundary is a 500', async () => {
            const r = await fetch(`${srv.origin}/upload`, {
                method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'x',
            });
            assert.equal(r.status, 500);
            assert.equal(await r.text(), 'internal server error');
        });
    });
});

describe('KoaRPCRegistry output handling', () => {
    it('serializes plain objects as JSON', async () => {
        const r = await post('/echo', { a: 1 });
        assert.match(r.headers.get('content-type')!, /^application\/json; charset=utf-8/);
        await r.arrayBuffer();
    });

    it('serves strings as text/plain', async () => {
        const r = await post('/out/string');
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
        assert.equal(await r.text(), 'plain text');
    });

    it('sniffs the content type of Buffers', async () => {
        const r = await post('/out/buffer');
        assert.equal(r.status, 200);
        assert.match(r.headers.get('content-type')!, /^image\/png/);
        assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG_BYTES);
    });

    it('respects the TPM content type on Buffers', async () => {
        const r = await post('/out/typed-buffer');
        assert.equal(r.headers.get('content-type'), 'application/x-custom');
        assert.equal(await r.text(), 'xyz');
    });

    it('converts typed arrays and ArrayBuffers to Buffers', async () => {
        const r = await post('/out/u8');
        assert.equal(await r.text(), 'hi');
        const r2 = await post('/out/arraybuffer');
        assert.equal(await r2.text(), 'ok');
    });

    it('pipes binary Readables', async () => {
        const r = await post('/out/stream');
        assert.equal(r.status, 200);
        assert.equal(await r.text(), 'chunk1-chunk2');
    });

    it('encodes object-mode Readables as NDJSON', async () => {
        const r = await post('/out/objstream');
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('content-type'), 'application/x-ndjson; charset=UTF-8');
        assert.equal(await r.text(), '{"a":1}\n{"b":2}\n');
    });

    it('encodes async iterables as NDJSON', async () => {
        const r = await post('/out/generator');
        assert.equal(r.headers.get('content-type'), 'application/x-ndjson; charset=UTF-8');
        assert.equal(await r.text(), '{"n":1}\n{"n":2}\n');
    });

    it('serves Files as attachments with type, length and an encoded filename', async () => {
        const r = await post('/out/blob');
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('content-type'), 'text/plain');
        assert.equal(r.headers.get('content-length'), '10');
        assert.equal(
            r.headers.get('content-disposition'),
            `attachment; filename="my file.txt"; filename*=UTF-8''my%20file.txt`
        );
        assert.equal(await r.text(), 'hello blob');

        const r2 = await post('/out/utf8-blob');
        assert.ok(r2.headers.get('content-disposition')!.endsWith(`; filename*=UTF-8''h%C3%A9.txt`));
        await r2.arrayBuffer();
    });

    it('serves anonymous Blobs without a content disposition', async () => {
        const r = await post('/out/anon-blob');
        assert.equal(r.headers.get('content-disposition'), null);
        assert.equal(await r.text(), 'abc');
    });

    it('applies transfer-protocol metadata: status code and headers (undefined headers skipped)', async () => {
        const r = await post('/out/tpm');
        assert.equal(r.status, 201);
        assert.equal(r.headers.get('x-custom'), 'yes');
        assert.equal(r.headers.has('x-skipped'), false);
        assert.deepEqual(await json(r), { ok: true });
    });

    it('applies the TPM content type on strings', async () => {
        const r = await post('/out/tpm-string');
        assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal(await r.text(), '<b>hi</b>');
    });

    it('a null result is serialized as JSON null (Koa 3, same as express)', async () => {
        const r = await post('/out/null');
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
        assert.equal(await r.text(), 'null');
    });

    it('_RESPONSE_STREAM_MODE "direct" pipes streams and blobs straight into the response', async () => {
        registry._RESPONSE_STREAM_MODE = 'direct';
        try {
            const r = await post('/out/objstream');
            assert.equal(r.status, 200);
            assert.equal(await r.text(), '{"a":1}\n{"b":2}\n');

            const r2 = await post('/out/blob');
            assert.equal(r2.headers.get('content-type'), 'text/plain');
            assert.equal(await r2.text(), 'hello blob');
        } finally {
            registry._RESPONSE_STREAM_MODE = 'koa';
        }
    });
});

describe('KoaRPCRegistry error mapping', () => {
    it('maps ApplicationErrors to their HTTP code and JSON body', async () => {
        const r = await post('/fail/app');
        assert.equal(r.status, 404);
        assert.match(r.headers.get('content-type')!, /^application\/json/);
        const body = await json(r);
        assert.equal(body.name, 'ResourceNotFoundError');
        assert.equal(body.status, 40401);
        assert.equal(body.code, 404);
        assert.equal(body.message, 'nothing here');
    });

    it('maps async ApplicationErrors too', async () => {
        const r = await post('/fail/async');
        assert.equal(r.status, 400);
        const body = await json(r);
        assert.equal(body.name, 'ParamValidationError');
        assert.equal(body.message, 'bad thing');
    });

    it('missing required params are a 400 ParamValidationError', async () => {
        const r = await post('/needs', {});
        assert.equal(r.status, 400);
        assert.equal((await json(r)).name, 'ParamValidationError');

        const ok = await post('/needs', { n: '5' });
        assert.deepEqual(await json(ok), { n: 5 });
    });

    it('maps plain Errors to 500 and logs a warning with a redacted request brief', async () => {
        const r = await post('/fail/plain', {}, { authorization: 'Bearer secret-token-1234', cookie: 'sid=abc' });
        assert.equal(r.status, 500);
        await r.arrayBuffer();
        const warn = registry.logger.records.find((x) => x.level === 'warn' && x.message === 'Error serving incoming request');
        assert.ok(warn, 'expected a warning');
        const brief = (warn!.args[1] as any).brief;
        assert.equal(brief.method, 'POST');
        assert.equal(brief.url, '/fail/plain');
        assert.match(brief.headers.authorization, /^\[REDACTED \d+ characters ends with 1234\]$/);
        assert.match(brief.headers.cookie, /^\[REDACTED \d+ characters\]$/);
        assert.equal((warn!.args[1] as any).err.message, 'boom');
    });

    it('emits run / ran / fail events with the Koa context as env', async () => {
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
            assert.equal(typeof env.request, 'object');
            assert.equal(typeof env.path, 'string');
        }
    });

    it('revives a crippled host before serving the request', async () => {
        const flaky = registry.host('flaky.ping') as FlakyHost;
        const r1 = await post('/flaky/ping');
        const before = (await json(r1)).initCalls;
        flaky.emit('crippled');
        assert.equal(flaky.serviceStatus, 'crippled');
        const r2 = await post('/flaky/ping');
        assert.equal(r2.status, 200);
        assert.equal((await json(r2)).initCalls, before + 1);
        assert.ok(registry.logger.messages('info').some((x) => x.includes('recovered successfully')));
    });

    it('logs failures happening outside the RPC call (host cannot start)', async () => {
        assert.equal(registry.conf.get('broken.ping')?.hostProto, BrokenHost.prototype);
        const r = await post('/broken/ping');
        await r.arrayBuffer();
        assert.notEqual(r.status, 200);
        assert.ok(registry.logger.records.some((x) => x.level === 'warn' && (x.args[1] as any)?.err?.message === 'host cannot start'));
    });

    it('failures outside the RPC call produce a 5xx response', async () => {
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
        const reason = await within(probe.aborted.promise, 'aborted');
        assert.equal(reason, 'Connection closed by the other end.');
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

describe('KoaRPCRegistry CORS', () => {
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
                'access-control-request-headers': 'x-foo, content-type',
            },
        });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.test');
        assert.equal(r.headers.get('access-control-allow-methods'), 'GET,POST,OPTIONS,HEAD,PUT,DELETE,PATCH,TRACE');
        assert.equal(r.headers.get('access-control-allow-headers'), 'x-foo, content-type');
        await r.arrayBuffer();
    });

    it('answers preflights on unknown paths with 404 (route lookup still applies)', async () => {
        const r = await fetch(`${srv.origin}/nowhere`, {
            method: 'OPTIONS',
            headers: { origin: 'https://example.test', 'access-control-request-method': 'POST' },
        });
        assert.equal(r.status, 404);
        assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.test');
        await r.arrayBuffer();
    });
});

describe('KoaRPCRegistry OpenAPI endpoint', () => {
    it('serves the OpenAPI document with http-style paths by default', async () => {
        const r = await fetch(`${srv.origin}/openapi.json`);
        assert.equal(r.status, 200);
        assert.match(r.headers.get('content-type')!, /^application\/json/);
        const doc = await json(r);
        assert.equal(doc.openapi, '3.0.0');
        assert.equal(doc.info.title, 'Koa Test API');
        assert.equal(doc.info.description, 'Koa Test API openapi document');
        assert.deepEqual(doc.info['x-logo'], { url: '/favicon.ico' });
        assert.deepEqual(doc.servers, [{ url: `${srv.origin}/` }]);
        assert.ok(doc.paths['/echo']?.post, 'http-style /echo documented');
        assert.ok(doc.paths['/users/{id}']?.get, 'custom path with param documented');
        assert.ok(doc.paths['/files/{rest}']?.get, '::rest documented as a path param');
        assert.equal(doc.paths['/rpc/echo'], undefined, 'rpc-style paths filtered out by default');
    });

    it('can be filtered to rpc-style paths', async () => {
        const r = await fetch(`${srv.origin}/openapi.json?style=rpc`);
        const doc = await json(r);
        assert.ok(doc.paths['/rpc/echo']?.post);
        assert.equal(doc.paths['/echo'], undefined);
    });

    it('only answers GET, and carries CORS headers', async () => {
        const r = await post('/openapi.json', {});
        assert.equal(r.status, 405);
        await r.arrayBuffer();

        const r2 = await fetch(`${srv.origin}/openapi.json`, { headers: { origin: 'https://docs.test' } });
        assert.equal(r2.headers.get('access-control-allow-origin'), 'https://docs.test');
        await r2.arrayBuffer();
    });
});

describe('KoaRPCRegistry helpers', () => {
    it('briefHeaders() flattens values and redacts credentials', () => {
        const r = registry.briefHeaders({
            'x-a': 'a',
            'set-cookie': ['c1', 'c2'],
            'x-n': undefined,
            authorization: 'Basic abcdefgh',
            cookie: 'k=v',
        });
        assert.deepEqual(r, {
            'x-a': 'a',
            'set-cookie': 'c1,c2',
            'x-n': 'undefined',
            authorization: '[REDACTED 14 characters ends with efgh]',
            cookie: '[REDACTED 3 characters]',
        });
    });

    it('briefBody() summarizes binary, streaming and large bodies', () => {
        assert.equal(registry.briefBody(Buffer.alloc(3)), '[Buffer(3)]');
        assert.equal(registry.briefBody(new Blob(['abcd'])), '[Blob(4)]');
        assert.equal(registry.briefBody(Readable.from([])), '[Stream]');
        assert.equal(registry.briefBody('x'.repeat(2000)), '[LargeTextAlike(2000)]');
        assert.equal(registry.briefBody('short'), 'short');
        const obj = { a: 1 };
        assert.equal(registry.briefBody(obj), obj);
        assert.equal(registry.briefBody(undefined), undefined);
    });

    it('host() resolves the RPC host instance', () => {
        assert.ok(host instanceof TestHost);
        assert.ok(host.initCalls >= 1);
    });
});
