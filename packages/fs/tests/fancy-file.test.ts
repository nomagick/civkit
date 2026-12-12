import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { ReadableStream } from 'node:stream/web';
import { pathToFileURL } from 'node:url';

import { FancyFile, ResolvedFile } from '@civkit/fs/fancy-file';
import { autoConstruct } from '@civkit/core/coercible';
import { RPC_MARSHAL, RPC_TRANSFER_PROTOCOL_META_SYMBOL } from '@civkit/rpc';

const sha256 = (x: Buffer | string) => createHash('sha256').update(x).digest('hex');

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks);
}

describe('FancyFile', () => {
    let tmp: string;
    let n = 0;
    const tmpPath = (name = `f${++n}`) => path.join(tmp, name);

    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-fancy-'));
    });
    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    describe('auto() input validation', () => {
        it('rejects falsy and non-object input', () => {
            assert.throws(() => FancyFile.auto(null as any), /Unrecognized Input/);
            assert.throws(() => FancyFile.auto('/etc/passwd' as any), /excepts an object/);
            assert.throws(() => FancyFile.auto(42 as any), /excepts an object/);
        });

        it('refuses plain objects, so uploaded {filePath} payloads cannot reach the file system', () => {
            assert.throws(() => FancyFile.auto({ filePath: '/etc/passwd' }), /Unrecognized Input/);
            assert.throws(() => FancyFile.auto({ fileBuffer: Buffer.from('x') }, tmpPath()), /Unrecognized Input/);
        });

        it('refuses non-file, non-data URLs', () => {
            assert.throws(() => FancyFile.auto(new URL('https://example.com/x')), /Unrecognized Input/);
        });

        it('refuses non-base64 data URLs with parameters', () => {
            assert.throws(() => FancyFile.auto(new URL('data:text/plain;charset=utf-8,hello') as any, tmpPath() as any), /base64/);
        });

        it('refuses plain non-base64 data URLs with its own error', () => {
            assert.throws(() => FancyFile.auto(new URL('data:text/plain,hello') as any, tmpPath() as any), /base64/);
        });

        it('accepts base64 data URLs that carry media type parameters', async () => {
            const url = new URL(`data:text/plain;charset=utf-8;base64,${Buffer.from('hi').toString('base64')}`);
            const target = tmpPath();
            const f = FancyFile.auto(url as any, target as any);
            assert.equal(await f.size, 2);
            assert.equal(await f.mimeType, 'text/plain');
            assert.equal(await f.filePath, target);
            assert.equal(await fs.promises.readFile(target, 'utf-8'), 'hi');
            assert.throws(() => FancyFile.auto(new URL('data:base64') as any, tmpPath() as any), /base64/);
        });

        it('is registered as the auto constructor for coercion', async () => {
            const target = tmpPath();
            const f = autoConstruct(FancyFile, Buffer.from('coerced'), target as any);
            assert.ok(f instanceof FancyFile);
            assert.equal(await f.filePath, target);
        });
    });

    describe('from a Buffer', () => {
        it('writes the buffer to the temp path and resolves every property', async () => {
            const target = tmpPath('hello.txt');
            const buff = Buffer.from('hello world\n');
            const f = FancyFile.auto(buff, target);

            assert.equal(await f.ready, target);
            assert.equal(await f.filePath, target);
            assert.equal(await fs.promises.readFile(target, 'utf-8'), 'hello world\n');
            assert.equal(await f.size, buff.byteLength);
            assert.equal(await f.fileName, 'hello.txt');
            assert.equal(await f.sha256Sum, sha256(buff));
            assert.equal(await f.mimeType, 'text/plain');
            const vec = await f.mimeVec;
            assert.equal(vec?.mediaType, 'text');
            assert.equal(vec?.attrs?.charset, 'us-ascii');
        });

        it('takes caller-provided metadata over detection', async () => {
            const f = FancyFile.auto(Buffer.from('<x/>'), tmpPath(), {
                fileName: 'claimed.svg', mimeType: 'image/svg+xml', sha256Sum: 'fake', size: 999,
            });
            assert.equal(await f.fileName, 'claimed.svg');
            assert.equal(await f.mimeType, 'image/svg+xml');
            assert.equal((await f.mimeVec)?.suffix, 'xml');
            assert.equal(await f.sha256Sum, 'fake');
            assert.equal(await f.size, 999);
        });

        it('takes a mimeVec as given', async () => {
            const mimeVec = { mediaType: 'application', subType: 'x-custom' };
            const f = FancyFile.auto(Buffer.from('x'), tmpPath(), { mimeVec });
            assert.equal(await f.mimeVec, mimeVec);
            assert.equal(await f.mimeType, 'application/x-custom');
        });

        it('rejects filePath when the temp path cannot be written', async () => {
            const f = FancyFile.auto(Buffer.from('x'), path.join(tmp, 'no-such-dir', 'f'));
            await assert.rejects(Promise.resolve(f.filePath), { code: 'ENOENT' });
        });
    });

    describe('from other binary inputs', () => {
        it('accepts an ArrayBuffer', async () => {
            const f = FancyFile.auto(new TextEncoder().encode('array buffer').buffer, tmpPath());
            assert.equal(await f.size, 12);
            assert.equal(await fs.promises.readFile(await f.filePath, 'utf-8'), 'array buffer');
        });

        it('accepts a typed array covering its whole buffer', async () => {
            const f = FancyFile.auto(new Uint8Array([1, 2, 3, 4]), tmpPath());
            assert.equal(await f.size, 4);
            assert.deepEqual([...await fs.promises.readFile(await f.filePath)], [1, 2, 3, 4]);
        });

        it('accepts a typed array view into a larger buffer', async () => {
            const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
            const f = FancyFile.auto(backing.subarray(2, 5), tmpPath());
            assert.equal(await f.size, 3);
            assert.deepEqual([...await fs.promises.readFile(await f.filePath)], [2, 3, 4]);
        });

        it('accepts a base64 data URL and takes its media type', async () => {
            const url = new URL(`data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`);
            const target = tmpPath();
            const f = FancyFile.auto(url as any, target as any);
            assert.equal(await f.filePath, target);
            assert.equal(await f.mimeType, 'image/gif');
            assert.equal(await f.size, 6);
            assert.equal(await fs.promises.readFile(target, 'utf-8'), 'GIF89a');
        });

        it('accepts a class instance carrying fileBuffer', async () => {
            class Upload {
                fileBuffer = Buffer.from('from instance');
                fileName = 'upload.bin';
            }
            const f = FancyFile.auto(new Upload(), tmpPath());
            assert.equal(await f.fileName, 'upload.bin');
            assert.equal(await f.size, 13);
        });
    });

    describe('from a local file', () => {
        it('reads stats from the file and never unlinks it unless forced', async () => {
            const src = tmpPath('local.json');
            await fs.promises.writeFile(src, '{"k": "v"}');
            const f = FancyFile.auto(pathToFileURL(src));

            assert.equal(await f.filePath, src);
            assert.equal(await f.size, 10);
            assert.equal(await f.fileName, 'local.json');
            assert.equal(await f.mimeType, 'application/json');
            assert.equal(await f.sha256Sum, sha256('{"k": "v"}'));
            assert.ok(f.fstat?.isFile());

            await f.unlink();
            assert.ok(fs.existsSync(src), 'unlink() without force keeps a local file');
            await f.unlink(true);
            assert.ok(!fs.existsSync(src));
        });

        it('takes partial metadata', async () => {
            const src = tmpPath();
            await fs.promises.writeFile(src, 'abc');
            const f = FancyFile.auto(pathToFileURL(src), { fileName: 'renamed.txt', mimeType: 'text/x-foo', sha256Sum: 'given' });
            assert.equal(await f.fileName, 'renamed.txt');
            assert.equal(await f.mimeType, 'text/x-foo');
            assert.equal(await f.sha256Sum, 'given');
        });

        it('accepts a class instance carrying filePath', async () => {
            const src = tmpPath();
            await fs.promises.writeFile(src, 'abc');
            class Ref {
                constructor(public filePath: string) { }
            }
            const f = FancyFile.auto(new Ref(src));
            assert.equal(await f.size, 3);
        });

        it('rejects every property when the file does not exist', async () => {
            const f = FancyFile.auto(pathToFileURL(path.join(tmp, 'missing-file')));
            await assert.rejects(Promise.resolve(f.filePath), { code: 'ENOENT' });
            await assert.rejects(Promise.resolve(f.size), { code: 'ENOENT' });
            await assert.rejects(Promise.resolve(f.fileName), { code: 'ENOENT' });
            await assert.rejects(f.resolve(), { code: 'ENOENT' });
        });
    });

    describe('from a stream', () => {
        it('drains a Node Readable into the temp path', async () => {
            const target = tmpPath('streamed.txt');
            const f = FancyFile.auto(Readable.from([Buffer.from('chunk one, '), Buffer.from('chunk two')]), target);
            assert.equal(await f.filePath, target);
            assert.equal(await fs.promises.readFile(target, 'utf-8'), 'chunk one, chunk two');
            assert.equal(await f.size, 20);
            assert.equal(await f.sha256Sum, sha256('chunk one, chunk two'));
            assert.equal(await f.fileName, 'streamed.txt');
            assert.equal(await f.mimeType, 'text/plain');
        });

        it('detects mime from the first 32KiB of a large stream', async () => {
            const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(100 * 1024, 7)]);
            const chunks: Buffer[] = [];
            for (let i = 0; i < png.byteLength; i += 8192) {
                chunks.push(png.subarray(i, i + 8192));
            }
            const f = FancyFile.auto(Readable.from(chunks), tmpPath());
            assert.equal(await f.mimeType, 'image/png');
            assert.equal(await f.size, png.byteLength);
        });

        it('uses provided metadata instead of counting and hashing', async () => {
            const f = FancyFile.auto(Readable.from([Buffer.from('xyz')]), tmpPath(), { mimeType: 'text/csv', size: 3, sha256Sum: 'given' });
            assert.equal(await f.mimeType, 'text/csv');
            assert.equal(await f.size, 3);
            assert.equal(await f.sha256Sum, 'given');
        });

        it('accepts a web ReadableStream', async () => {
            const web = new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('from the web'));
                    controller.close();
                },
            });
            const f = FancyFile.auto(web, tmpPath());
            assert.equal(await f.size, 12);
            assert.equal(await fs.promises.readFile(await f.filePath, 'utf-8'), 'from the web');
        });

        it('accepts a Blob and takes its type and size', async () => {
            const f = FancyFile.auto(new Blob(['a,b\n1,2\n'], { type: 'text/csv' }), tmpPath());
            assert.equal(await f.mimeType, 'text/csv');
            assert.equal(await f.size, 8);
            assert.equal(await fs.promises.readFile(await f.filePath, 'utf-8'), 'a,b\n1,2\n');
        });

        it('accepts a class instance carrying fileStream', async () => {
            class Upload {
                fileStream = Readable.from([Buffer.from('instance stream')]);
            }
            const f = FancyFile.auto(new Upload(), tmpPath());
            assert.equal(await f.size, 15);
        });

        it('rejects all properties when the source stream errors', async () => {
            const src = new PassThrough();
            const f = FancyFile.auto(src, tmpPath(), { mimeType: 'text/plain' });
            src.write('partial');
            src.destroy(new Error('boom'));
            await assert.rejects(Promise.resolve(f.filePath), /boom/);
            await assert.rejects(Promise.resolve(f.size), /boom/);
        });

        it('rejects when the temp path cannot be written', async () => {
            const f = FancyFile.auto(Readable.from([Buffer.from('x')]), path.join(tmp, 'nope', 'x'), { mimeType: 'text/plain', sha256Sum: 'x' });
            await assert.rejects(Promise.resolve(f.filePath), { code: 'ENOENT' });
        });
    });

    describe('property setters', () => {
        it('mimeVec accepts a content-type string', async () => {
            const f = new FancyFile();
            f.mimeVec = 'application/vnd.foo+json; charset=utf-8';
            assert.equal(await f.mimeType, 'application/vnd.foo+json');
            assert.equal((await f.mimeVec)?.attrs?.charset, 'utf-8');
        });

        it('a null mimeVec means application/octet-stream', async () => {
            const f = new FancyFile();
            f.mimeVec = null;
            assert.equal(await f.mimeVec, null);
            assert.equal(await f.mimeType, 'application/octet-stream');
        });

        it('values may be promises', async () => {
            const f = new FancyFile();
            f.fileName = Promise.resolve('later.txt');
            f.size = Promise.resolve(5);
            assert.equal(await f.fileName, 'later.txt');
            assert.equal(await f.size, 5);
        });
    });

    describe('resolve(), streams and unlink', () => {
        it('resolve() gathers everything into a cached ResolvedFile', async () => {
            const target = tmpPath('res.txt');
            const f = FancyFile.auto(Buffer.from('resolve me'), target);
            const r = await f.resolve();
            assert.ok(r instanceof ResolvedFile);
            assert.equal(r.__resolvedOf, f);
            assert.equal(r.filePath, target);
            assert.equal(r.fileName, 'res.txt');
            assert.equal(r.size, 10);
            assert.equal(r.mimeType, 'text/plain');
            assert.equal(r.mimeVec.subType, 'plain');
            assert.equal(r.sha256Sum, sha256('resolve me'));
            assert.equal(f.resolve(), f.resolve());
            assert.equal(await f.all, r);
            assert.equal(await (f as any)[RPC_MARSHAL](), r);
        });

        it('createReadStream() waits for the file and passes options through', async () => {
            const f = FancyFile.auto(Buffer.from('0123456789'), tmpPath());
            assert.equal((await readAll(await f.createReadStream())).toString(), '0123456789');
            assert.equal((await readAll(await f.createReadStream({ start: 2, end: 4 }))).toString(), '234');
        });

        it('unlink() removes a temp-backed file', async () => {
            const target = tmpPath();
            const f = FancyFile.auto(Buffer.from('bye'), target);
            await f.ready;
            await f.unlink();
            assert.ok(!fs.existsSync(target));
        });

        it('carries transfer protocol metadata on the class', () => {
            const meta = (FancyFile.prototype as any)[RPC_TRANSFER_PROTOCOL_META_SYMBOL];
            assert.equal(meta.contentType, 'application/octet-stream');
            assert.equal(meta.envelope, null);
        });
    });
});

describe('ResolvedFile', () => {
    let tmp: string;
    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-resolved-'));
    });
    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    it('describes itself for transfer: content type, length, disposition and checksum', async () => {
        const f = FancyFile.auto(Buffer.from('{"a":1}'), path.join(tmp, 'x'), { fileName: 'résumé "1".json', mimeType: 'application/json; charset=utf-8' });
        const r = await f.resolve();
        const meta = (r as any)[RPC_TRANSFER_PROTOCOL_META_SYMBOL];
        assert.equal(meta.contentType, 'application/json; charset=utf-8');
        assert.equal(meta.envelope, null);
        assert.equal(meta.headers['content-length'], '7');
        assert.equal(meta.headers['content-sha256'], sha256('{"a":1}'));
        assert.match(meta.headers['content-disposition'], /^attachment; filename=".*"; filename\*=UTF-8''r%C3%A9sum%C3%A9%20%221%22\.json$/);
    });

    it('falls back to application/octet-stream and an empty checksum', () => {
        const r = new ResolvedFile();
        r.fileName = 'x';
        r.size = 0;
        const meta = (r as any)[RPC_TRANSFER_PROTOCOL_META_SYMBOL];
        assert.equal(meta.contentType, 'application/octet-stream');
        assert.equal(meta.headers['content-sha256'], '');
    });

    it('marshals into a read stream decorated with its metadata', async () => {
        const f = FancyFile.auto(Buffer.from('payload'), path.join(tmp, 'y'));
        const r = await f.resolve();
        const marshalled = (r as any)[RPC_MARSHAL]();
        assert.ok(marshalled instanceof Readable);
        assert.equal((marshalled as any)[RPC_TRANSFER_PROTOCOL_META_SYMBOL].headers['content-length'], '7');
        assert.equal((await readAll(marshalled)).toString(), 'payload');
    });

    it('createReadStream() and unlink() work on the resolved path', async () => {
        const f = FancyFile.auto(Buffer.from('rf'), path.join(tmp, 'z'));
        const r = await f.resolve();
        assert.equal((await readAll(r.createReadStream())).toString(), 'rf');
        await r.unlink();
        assert.ok(!fs.existsSync(r.filePath));
    });
});
