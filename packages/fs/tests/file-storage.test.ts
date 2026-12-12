import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { AbstractStorageManager } from '@civkit/fs/file-storage';
import { FancyFile } from '@civkit/fs/fancy-file';

class Storage extends AbstractStorageManager {
    constructor(public storageRoot: string) {
        super();
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks).toString();
}

describe('AbstractStorageManager', () => {
    let base: string;
    let store: Storage;

    before(async () => {
        base = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-storage-'));
        store = new Storage(path.join(base, 'store'));
        await store.serviceReady();
    });

    after(async () => {
        await fs.promises.rm(base, { recursive: true, force: true });
    });

    it('init creates the storage root', () => {
        assert.ok(fs.statSync(path.join(base, 'store')).isDirectory());
        assert.equal(store.dirGrid.get(''), true);
    });

    describe('path layout', () => {
        it('pathScatter() spreads a name over two levels of two characters', () => {
            assert.equal(store.pathScatter('abcdef0123'), path.join('ab', 'cd', 'ef0123'));
            assert.equal(store.pathScatter('abc'), path.join('ab', 'c'));
        });

        it('fullPath() places the default file inside the scattered directory', () => {
            assert.equal(store.fullPath('abcdef'), path.join(store.storageRoot, 'ab', 'cd', 'ef', 'DEFAULT'));
        });

        it('fullPath() refuses ".." in either part', () => {
            assert.throws(() => store.fullPath('ab..cd'), /Illegal path names/);
            assert.throws(() => store.fullPath('abcdef', '../x'), /Illegal path names/);
        });

        it('fullPath() uses the given file name', () => {
            assert.equal(store.fullPath('abcdef', 'x.txt'), path.join(store.storageRoot, 'ab', 'cd', 'ef', 'x.txt'));
        });

        it('randomName() is 48 hex characters', async () => {
            const a = await store.randomName();
            assert.match(a, /^[0-9a-f]{48}$/);
            assert.notEqual(a, await store.randomName());
        });

        it('securePathFor() creates the scattered directory once', async () => {
            const p = await store.securePathFor('zzyyxx');
            assert.equal(p, store.fullPath('zzyyxx'));
            assert.ok(fs.statSync(path.dirname(p)).isDirectory());
            assert.equal(store.dirGrid.get(store.pathScatter('zzyyxx')), true);
        });
    });

    describe('storing', () => {
        it('storeBuffer() stores into the given directory', async () => {
            const r = await store.storeBuffer(Buffer.from('buffer data'), 'bufdir01');
            assert.deepEqual(r, ['bufdir01', 'DEFAULT']);
            assert.equal(fs.readFileSync(store.fullPath('bufdir01'), 'utf-8'), 'buffer data');
        });

        it('storeBuffer() picks a random directory when none is given', async () => {
            const [dir, name] = await store.storeBuffer(Buffer.from('random'));
            assert.match(dir, /^[0-9a-f]{48}$/);
            assert.equal(name, 'DEFAULT');
            assert.equal(fs.readFileSync(store.fullPath(dir), 'utf-8'), 'random');
        });

        it('storeBuffer() has the data on disk once it resolves', async () => {
            const [dir] = await store.storeBuffer(Buffer.from('must be there'), 'flushchk');
            assert.equal(fs.readFileSync(store.fullPath(dir), 'utf-8'), 'must be there');
        });

        it('storeReadable() stores a stream that ends later', async () => {
            const src = new PassThrough();
            const p = store.storeReadable(src, 'readable1');
            setImmediate(() => {
                src.write('part 1, ');
                src.end('part 2');
            });
            assert.deepEqual(await p, ['readable1', 'DEFAULT']);
            assert.equal(fs.readFileSync(store.fullPath('readable1'), 'utf-8'), 'part 1, part 2');
        });

        it('storeReadable() rejects on a source error once piping, and without a stream', async () => {
            const src = new PassThrough();
            const p = store.storeReadable(src, 'errored1');
            while (!src.listenerCount('end')) {
                await new Promise((r) => setImmediate(r));
            }
            src.destroy(new Error('source broke'));
            await assert.rejects(p, /source broke/);
            await assert.rejects(store.storeReadable(null as any), /No stream to store/);
        });

        it('storeReadable() rejects on a source error raised while it prepares the directory', async () => {
            const src = new PassThrough();
            src.on('error', () => 'keep the test process alive');
            const p = store.storeReadable(src, 'errored2');
            src.destroy(new Error('early break'));
            const timeout = new Promise((resolve) => setTimeout(() => resolve('still pending'), 50));
            await assert.rejects(Promise.race([p, timeout.then((x) => { throw new Error(String(x)); })]), /early break/);
        });

        it('stores variants of one entry side by side', async () => {
            await store.storeBuffer(Buffer.from('original'), 'variant1');
            assert.deepEqual(await store.storeBuffer(Buffer.from('cropped'), 'variant1', 'cropped'), ['variant1', 'cropped']);
            const f = FancyFile.auto(Buffer.from('thumb'), path.join(base, 'thumb-src'));
            assert.deepEqual(await store.storeFancyFile(f, 'variant1', 'thumb'), ['variant1', 'thumb']);
            assert.equal(fs.readFileSync(store.fullPath('variant1'), 'utf-8'), 'original');
            assert.equal(fs.readFileSync(store.fullPath('variant1', 'cropped'), 'utf-8'), 'cropped');
            assert.equal(await readAll(await store.getStream('variant1', 'thumb')), 'thumb');
            assert.equal(await store.alreadyStored('variant1', 'cropped'), true);
            assert.equal(await store.alreadyStored('variant1', 'missing'), false);
            await store.erase('variant1', 'cropped');
            assert.ok(!fs.existsSync(store.fullPath('variant1', 'cropped')));
            assert.ok(fs.existsSync(store.fullPath('variant1')), 'erasing a variant keeps the original');
        });

        it('storeReadable() rejects when the target cannot be written', async () => {
            fs.mkdirSync(store.fullPath('blocked1'), { recursive: true });
            const src = Readable.from([Buffer.from('x')]);
            await assert.rejects(store.storeReadable(src, 'blocked1'), { code: 'EISDIR' });
            assert.ok(src.destroyed, 'the source is cleaned up');
        });

        it('storeFancyFile() copies a FancyFile and resolves when written', async () => {
            const f = FancyFile.auto(Buffer.from('fancy content'), path.join(base, 'fancy-src'));
            const r = await store.storeFancyFile(f, 'fancy001');
            assert.deepEqual(r, ['fancy001', 'DEFAULT']);
            assert.equal(fs.readFileSync(store.fullPath('fancy001'), 'utf-8'), 'fancy content');
        });

        it('storeFancyFile() rejects without a file or when the source is gone', async () => {
            await assert.rejects(store.storeFancyFile(null as any), /No file to store/);
            const missing = FancyFile.auto(new URL('file:///definitely/not/here'));
            await assert.rejects(store.storeFancyFile(missing, 'missing1'), { code: 'ENOENT' });
        });

        it('storeLocalFile() copies a file from disk', async () => {
            const src = path.join(base, 'local-src.txt');
            fs.writeFileSync(src, 'from disk');
            const [dir] = await store.storeLocalFile(src);
            assert.equal(fs.readFileSync(store.fullPath(dir), 'utf-8'), 'from disk');
            assert.ok(fs.existsSync(src), 'the source is left in place');
        });
    });

    describe('reading and erasing', () => {
        before(async () => {
            const f = FancyFile.auto(Buffer.from('0123456789'), path.join(base, 'digits'));
            await store.storeFancyFile(f, 'digits01');
        });

        it('alreadyStored() is false for missing entries and directories', async () => {
            assert.equal(await store.alreadyStored('notstored'), false);
            fs.mkdirSync(store.fullPath('dirasfile'), { recursive: true });
            assert.equal(await store.alreadyStored('dirasfile'), false);
        });

        it('alreadyStored() is true for an existing file, whatever the size hint', async () => {
            assert.equal(await store.alreadyStored('digits01'), true);
            assert.equal(await store.alreadyStored('digits01', undefined, 10), true);
            assert.equal(await store.alreadyStored('digits01', undefined, 99), true);
        });

        it('getStream() reads the stored file, optionally a range', async () => {
            assert.equal(await readAll(await store.getStream('digits01')), '0123456789');
            assert.equal(await readAll(await store.getStream('digits01', undefined, { start: 3, end: 5 })), '345');
        });

        it('getStream() and getLocalStream() reject for missing files', async () => {
            await assert.rejects(store.getStream('notthere'), { code: 'ENOENT' });
            await assert.rejects(store.getLocalStream(path.join(base, 'nope')), { code: 'ENOENT' });
        });

        it('getFancyFile() and accessLocalFile() wrap the stored file', async () => {
            const f = store.getFancyFile('digits01');
            assert.equal(await f.size, 10);
            assert.equal(await f.fileName, 'DEFAULT');

            const g = store.accessLocalFile('digits01', undefined, 'digits.txt');
            assert.equal(await g.fileName, 'digits.txt');
            await g.unlink();
            assert.ok(fs.existsSync(store.fullPath('digits01')), 'a local file is not unlinked without force');
        });

        it('_sizeOf() reports the stored size', async () => {
            assert.equal(await store._sizeOf(store.fullPath('digits01')), 10);
        });

        it('erase() unlinks a stored file and fails for missing ones', async () => {
            await store.storeFancyFile(FancyFile.auto(Buffer.from('x'), path.join(base, 'erase-src')), 'erase001');
            await store.erase('erase001');
            assert.ok(!fs.existsSync(store.fullPath('erase001')));
            await assert.rejects(store.erase('erase001'), { code: 'ENOENT' });
        });
    });
});
