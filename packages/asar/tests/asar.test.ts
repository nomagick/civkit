import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
    ASAR_HEADER_SIZE_BYTE_LENGTH, AsarArchive, buildArchiveHeader, createError, DirectoryMetadata, FileMetadata,
    LinkMetadata, MAX_LEVEL_OF_SYMLINKS, naiveSplitPath, readArchiveHeader, readArchiveHeaderSync, splitPath,
    SynchronousAsarArchive,
} from '@civkit/asar/archive';
import { AsarArchiveWriter } from '@civkit/asar/writer';

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks).toString();
}

function openFdCount() {
    return fs.readdirSync(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd').length;
}

describe('asar path helpers', () => {
    it('naiveSplitPath() drops empty segments', () => {
        assert.deepEqual(naiveSplitPath('/a//b/c/'), ['a', 'b', 'c']);
        assert.deepEqual(naiveSplitPath(''), []);
    });

    it('splitPath() separates the archive from the path inside it', () => {
        assert.deepEqual(splitPath('/opt/app.asar/lib/index.js'), {
            isAsar: true, asarPath: '/opt/app.asar', filePath: path.join('lib', 'index.js'),
        });
        assert.deepEqual(splitPath('/opt/app.asar'), { isAsar: true, asarPath: '/opt/app.asar', filePath: '' });
        assert.deepEqual(splitPath('/opt/app/lib/index.js'), { isAsar: false });
    });
});

describe('createError()', () => {
    it('builds fs-like errors', () => {
        const cases: Array<[any, string, number | undefined, RegExp]> = [
            ['NOT_FOUND', 'ENOENT', -2, /^ENOENT, f not found in a$/],
            ['NOT_DIR', 'ENOTDIR', -20, /ENOTDIR/],
            ['IS_DIR', 'EISDIR', -21, /EISDIR/],
            ['NO_ACCESS', 'EACCES', -13, /permission denied, access 'f'/],
            ['READ_ONLY', 'EROFS', -30, new RegExp(`read-only file system, open '${path.join('a', 'f').replace(/\\/g, '\\\\')}'`)],
            ['INVALID_ARCHIVE', 'CORRUPT_ARCHIVE', undefined, /^Invalid package a$/],
        ];
        for (const [type, code, errno, msg] of cases) {
            const err = createError(type, { asarPath: 'a', filePath: 'f' });
            assert.ok(err instanceof Error);
            assert.equal(err.code, code);
            assert.equal(err.errno, errno);
            assert.match(err.message, msg);
        }
        assert.equal(createError('INVALID_ARCHIVE' as any).message, 'Invalid ASAR package');
    });

    it('throws for an unknown error type', () => {
        assert.throws(() => createError('WHATEVER' as any), /Invalid error type "WHATEVER"/);
    });
});

describe('archive header', () => {
    let tmp: string;
    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-asar-hdr-'));
    });
    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    const header: DirectoryMetadata = { files: { 'a.txt': { offset: '0', size: 3 }, d: { files: {} } } };

    it('buildArchiveHeader() lays out a 4-byte aligned pickle', () => {
        for (const h of [header, { files: {} }, { files: { x: { link: 'yy' } } }]) {
            const buf = buildArchiveHeader(h as DirectoryMetadata);
            const json = JSON.stringify(h);
            assert.equal(buf.byteLength % 4, 0);
            assert.equal(buf.readUInt32LE(0), 4);
            assert.equal(buf.readUInt32LE(4), buf.byteLength - ASAR_HEADER_SIZE_BYTE_LENGTH);
            assert.equal(buf.readUInt32LE(8), buf.byteLength - 12);
            assert.equal(buf.readUInt32LE(12), Buffer.byteLength(json));
            assert.equal(buf.subarray(16, 16 + Buffer.byteLength(json)).toString(), json);
        }
    });

    it('readArchiveHeaderSync() and readArchiveHeader() read it back', async () => {
        const buf = buildArchiveHeader(header);
        const f = path.join(tmp, 'h.asar');
        fs.writeFileSync(f, Buffer.concat([buf, Buffer.from('abc')]));

        const fd = fs.openSync(f, 'r');
        try {
            assert.deepEqual(readArchiveHeaderSync(fd), { header, bodyOffset: buf.byteLength });
        } finally {
            fs.closeSync(fd);
        }

        const handle = await fs.promises.open(f, 'r');
        try {
            assert.deepEqual(await readArchiveHeader(handle), { header, bodyOffset: buf.byteLength });
        } finally {
            await handle.close();
        }
    });

    it('consume=true closes the descriptor', async () => {
        const f = path.join(tmp, 'c.asar');
        fs.writeFileSync(f, buildArchiveHeader(header));
        const fd = fs.openSync(f, 'r');
        readArchiveHeaderSync(fd, true);
        assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' });
    });

    it('rejects files that are not archives with CORRUPT_ARCHIVE', async () => {
        const tooShort = path.join(tmp, 'short');
        fs.writeFileSync(tooShort, 'abc');
        const truncated = path.join(tmp, 'truncated');
        const trunc = Buffer.alloc(12);
        trunc.writeUInt32LE(4, 0);
        trunc.writeUInt32LE(100, 4);
        fs.writeFileSync(truncated, trunc);
        const notJson = path.join(tmp, 'notjson');
        const hb = buildArchiveHeader(header);
        hb.write('#', 16);
        fs.writeFileSync(notJson, hb);

        for (const f of [tooShort, truncated, notJson]) {
            assert.throws(() => readArchiveHeaderSync(fs.openSync(f, 'r'), true), { code: 'CORRUPT_ARCHIVE' }, f);
            await assert.rejects(readArchiveHeader(await fs.promises.open(f, 'r'), true), { code: 'CORRUPT_ARCHIVE' }, f);
        }
    });
});

describe('AsarArchiveWriter + readers', () => {
    let tmp: string;
    let src: string;
    let archivePath: string;

    before(async () => {
        // realpath: on macOS os.tmpdir() lives behind the /var symlink
        tmp = fs.realpathSync(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-asar-')));
        src = path.join(tmp, 'src');
        fs.mkdirSync(path.join(src, 'lib', 'deep'), { recursive: true });
        fs.writeFileSync(path.join(src, 'index.js'), 'console.log("hi");\n');
        fs.writeFileSync(path.join(src, 'lib', 'a.txt'), 'AAAA');
        fs.writeFileSync(path.join(src, 'lib', 'deep', 'b.txt'), 'BBBBBB');
        fs.writeFileSync(path.join(src, 'lib', 'debug.log'), 'noise');
        fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\n');
        fs.chmodSync(path.join(src, 'run.sh'), 0o755);
        fs.symlinkSync(path.join('lib', 'a.txt'), path.join(src, 'link-to-a'));
        fs.symlinkSync('lib', path.join(src, 'link-to-lib'));

        archivePath = path.join(tmp, 'app.asar');
        const w = new AsarArchiveWriter(archivePath);
        await w.putDirRecursively(src, ['**', '!**/*.log'], ['lib/deep', 'lib/deep/**']);
        await w.putFileByBuffer('extra/buffered.txt', Buffer.from('from a buffer'), true);
        await w.writeToFile();
        await w.close();
    });

    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    describe('writer', () => {
        it('opens the target and becomes ready with the file handle', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w1.asar'));
            const events: string[] = [];
            w.on('open', () => events.push('open'));
            const fd = await w.readyPromise;
            assert.equal(fd, w.fd);
            assert.deepEqual(events, ['open']);
            await w.close();
        });

        it('ensureDir() builds the directory tree and refuses to pass through files', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w2.asar'));
            await w.readyPromise;
            const node = w.ensureDir('a/b/c');
            assert.deepEqual(node, { files: {} });
            assert.equal(w.ensureDir('a/b/c'), node);
            assert.deepEqual(w.header, { files: { a: { files: { b: { files: { c: { files: {} } } } } } } });
            await w.putFileByBuffer('a/file', Buffer.from('x'));
            assert.throws(() => w.ensureDir('a/file/sub'), { code: 'ENOTDIR' });
            await w.close();
        });

        it('ensureDir() is safe against prototype names', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w3.asar'));
            await w.readyPromise;
            w.ensureDir('__proto__/x');
            assert.ok(Object.hasOwn(w.header.files, '__proto__'));
            assert.equal(({} as any).x, undefined);
            await w.close();
        });

        it('putFileByBuffer() appends to the body and records offsets', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w4.asar'));
            await w.readyPromise;
            const a = await w.putFileByBuffer('a', Buffer.from('12345'));
            const b = await w.putFileByBuffer('/dir/b', Buffer.from('67'), true);
            assert.deepEqual(a, { offset: '0', size: 5, executable: undefined });
            assert.deepEqual(b, { offset: '5', size: 2, executable: true });
            assert.equal(w.bodyOffset, 7);
            await assert.rejects(w.putFileByBuffer('/', Buffer.from('x')), { code: 'ENOTDIR' });
            await w.close();
        });

        it('putFileByPath() records files, symlinks and refuses directories', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w5.asar'));
            await w.readyPromise;
            const f = await w.putFileByPath('x/run.sh', path.join(src, 'run.sh')) as FileMetadata;
            assert.equal(f.size, 10);
            assert.equal(f.executable, process.platform === 'win32' ? undefined : true);
            const l = await w.putFileByPath('link', path.join(src, 'link-to-a'), undefined, src) as LinkMetadata;
            assert.equal(l.link, path.join('lib', 'a.txt'));
            await assert.rejects(w.putFileByPath('d', path.join(src, 'lib')), { code: 'EISDIR' });
            await assert.rejects(w.putFileByPath('', path.join(src, 'run.sh')), { code: 'ENOTDIR' });
            await w.close();
        });

        it('putDirRecursively() honours include/exclude globs and marks unpacked entries', async () => {
            const archive = new SynchronousAsarArchive(archivePath);
            const files = archive.header.files;
            assert.deepEqual(Object.keys(files).sort(), ['extra', 'index.js', 'lib', 'link-to-a', 'link-to-lib', 'run.sh']);
            const lib = files.lib as DirectoryMetadata;
            assert.deepEqual(Object.keys(lib.files).sort(), ['a.txt', 'deep']);
            assert.equal((lib.files['a.txt'] as FileMetadata).unpacked, undefined);
            const deep = lib.files.deep as DirectoryMetadata;
            assert.equal((deep.files['b.txt'] as FileMetadata).unpacked, true);
            assert.equal(deep.unpacked, true);
            assert.equal(lib.unpacked, undefined);
            assert.deepEqual(files['link-to-a'], { link: path.join('lib', 'a.txt') });
        });

        it('putDirRecursively() stores symlinks relative to a source root reached through a symlink', async () => {
            const alias = path.join(tmp, 'src-alias');
            fs.symlinkSync(src, alias);
            const w = new AsarArchiveWriter(path.join(tmp, 'w-alias.asar'));
            await w.readyPromise;
            await w.putDirRecursively(alias, ['link-to-a']);
            await w.close();
            assert.deepEqual(w.header.files['link-to-a'], { link: path.join('lib', 'a.txt') });
        });

        it('putDirRecursively() includes no files without globs', async () => {
            const w = new AsarArchiveWriter(path.join(tmp, 'w6.asar'));
            await w.readyPromise;
            await w.putDirRecursively(src);
            assert.ok(w.scanned > 0);
            const lib = w.header.files.lib as DirectoryMetadata;
            assert.deepEqual(Object.keys(lib.files), ['deep']);
            assert.equal(w.chunks.length, 0);
            await w.close();
        });
    });

    describe('SynchronousAsarArchive', () => {
        let archive: SynchronousAsarArchive;
        before(() => {
            archive = new SynchronousAsarArchive(archivePath);
        });
        after(() => {
            archive.close();
        });

        it('loads the header on construction', () => {
            assert.ok(archive.header.files);
            assert.ok(archive.bodyOffset > 0);
        });

        it('throws for missing or corrupt files', () => {
            assert.throws(() => new SynchronousAsarArchive(path.join(tmp, 'nope.asar')), { code: 'ENOENT' });
            const bad = path.join(tmp, 'bad.asar');
            fs.writeFileSync(bad, 'xx');
            assert.throws(() => new SynchronousAsarArchive(bad), { code: 'CORRUPT_ARCHIVE' });
        });

        it('seekFNode() normalises paths and follows symlinks', () => {
            assert.equal(archive.seekFNode(''), undefined);
            assert.equal(archive.seekFNode('/'), undefined);
            assert.equal(archive.seekFNode('nope'), undefined);
            assert.equal(archive.seekFNode('index.js/below'), undefined);
            const a = archive.seekFNode('lib/a.txt');
            assert.equal((a as FileMetadata).size, 4);
            assert.equal(archive.seekFNode('./lib/deep/../a.txt'), a);
            assert.equal(archive.seekFNode('link-to-a'), a);
            assert.equal(archive.seekFNode('link-to-lib/a.txt'), a);
            assert.equal(archive.seekFNode('link-to-lib/deep/b.txt'), archive.seekFNode('lib/deep/b.txt'));
            assert.ok((archive.seekFNode('lib') as DirectoryMetadata).files);
        });

        it('seekFNode() gives up on chains longer than MAX_LEVEL_OF_SYMLINKS', () => {
            assert.equal(MAX_LEVEL_OF_SYMLINKS, 10);
            const chained = new SynchronousAsarArchive(archivePath);
            const files: DirectoryMetadata['files'] = { l0: { files: { x: { offset: '0', size: 1 } } } };
            for (let i = 1; i <= 15; i++) {
                files[`l${i}`] = { link: `l${i - 1}` };
            }
            chained.header = { files };
            assert.equal((chained.seekFNode('l3/x') as FileMetadata).size, 1);
            const target = (files.l0 as DirectoryMetadata).files.x;
            assert.equal(chained.seekFNode('l3/x'), target);
            assert.notEqual(chained.seekFNode('l15/x'), target, 'does not resolve past the depth limit');
        });

        it('seekFNode() survives symlink cycles', () => {
            const looped = new SynchronousAsarArchive(archivePath);
            looped.header = { files: { a: { link: 'b' }, b: { link: 'a' } } };
            assert.doesNotThrow(() => looped.seekFNode('a'));
        });

        it('readFile() returns file contents', () => {
            assert.equal(archive.readFile('index.js').toString(), 'console.log("hi");\n');
            assert.equal(archive.readFile('lib/deep/b.txt').toString(), 'BBBBBB');
            assert.equal(archive.readFile('extra/buffered.txt').toString(), 'from a buffer');
            assert.equal(archive.readFile('link-to-a').toString(), 'AAAA');
            assert.equal(archive.readFile(archive.seekFNode('lib/a.txt')!).toString(), 'AAAA');
        });

        it('readFile() fails for missing paths, directories and nodes without size', () => {
            assert.throws(() => archive.readFile('missing'), { code: 'ENOENT' });
            assert.throws(() => archive.readFile('lib'), { code: 'EISDIR' });
            assert.throws(() => archive.readFile({ link: 'x' }), { code: 'ENOENT' });
        });

        it('readFile() does not leak file descriptors', {
            skip: process.platform === 'win32' ? 'needs /dev/fd' : false,
        }, () => {
            const before = openFdCount();
            for (let i = 0; i < 20; i++) {
                archive.readFile('lib/a.txt');
            }
            assert.equal(openFdCount(), before);
        });

        it('createReadStream() streams a file and honours start', async () => {
            assert.equal(await readAll(archive.createReadStream('lib/deep/b.txt')), 'BBBBBB');
            assert.equal(await readAll(archive.createReadStream('index.js', { start: 8 })), 'log("hi");\n');
            assert.equal(await readAll(archive.createReadStream(archive.seekFNode('lib/a.txt')!)), 'AAAA');
        });

        it('createReadStream() honours end relative to the file start', async () => {
            assert.equal(await readAll(archive.createReadStream('index.js', { start: 0, end: 6 })), 'console');
        });

        it('createReadStream() never reads past the end of the entry', async () => {
            assert.equal(await readAll(archive.createReadStream('lib/a.txt', { start: 2, end: 100 })), 'AA');
        });

        it('createReadStream() takes a string option as the encoding', async () => {
            const chunks: unknown[] = [];
            for await (const c of archive.createReadStream('lib/a.txt', 'utf-8' as any)) {
                chunks.push(c);
            }
            assert.deepEqual(chunks, ['AAAA']);
        });

        it('createReadStream() computes the absolute byte range of the entry', () => {
            const node = archive.seekFNode('lib/deep/b.txt') as FileMetadata;
            const created = fs.createReadStream;
            let seen: any;
            // capture the options handed to fs instead of opening, to pin down the range arithmetic
            (fs as any).createReadStream = (p: string, opts: any) => {
                seen = { p, opts };

                return Readable.from([]);
            };
            try {
                archive.createReadStream(node, { start: 2 });
            } finally {
                (fs as any).createReadStream = created;
            }
            assert.equal(seen.p, archivePath);
            assert.equal(Number(seen.opts.start), archive.bodyOffset + Number(node.offset) + 2);
            assert.equal(Number(seen.opts.end), archive.bodyOffset + Number(node.offset) + node.size - 1);
        });

        it('createReadStream() refuses links, directories and missing paths', () => {
            assert.throws(() => archive.createReadStream('missing'), { code: 'ENOENT' });
            assert.throws(() => archive.createReadStream('lib'), { code: 'EISDIR' });
            assert.throws(() => archive.createReadStream({ link: 'lib/a.txt' }), { code: 'EACCES' });
        });

        it('createReadStream() with write flags errors with EROFS', async () => {
            const s = archive.createReadStream('lib/a.txt', { flags: 'w' });
            await assert.rejects(readAll(s), { code: 'EROFS' });
            assert.equal(fs.readFileSync(path.join(src, 'lib', 'a.txt'), 'utf-8'), 'AAAA');
            const archived = new SynchronousAsarArchive(archivePath);
            assert.equal(archived.readFile('lib/a.txt').toString(), 'AAAA', 'the archive was not truncated');
        });

        it('iterNodes() walks directories, links and files', () => {
            const entries = [...archive.iterNodes()].map((x) => [x.path, x.isDir, x.isLink, x.isFile]);
            const byPath = new Map(entries.map((x) => [x[0], x.slice(1)]));
            assert.deepEqual(byPath.get('.'), [true, false, false]);
            assert.deepEqual(byPath.get(path.join('lib', 'deep')), [true, false, false]);
            assert.deepEqual(byPath.get('link-to-lib'), [false, true, false]);
            assert.deepEqual(byPath.get(path.join('lib', 'deep', 'b.txt')), [false, false, true]);
            assert.equal(byPath.has(path.join('lib', 'debug.log')), false);
        });

        it('unpack() extracts only unpacked entries by default', async () => {
            const target = path.join(tmp, 'partial-unpack');
            const a = new SynchronousAsarArchive(archivePath);
            await a.unpack(target);
            assert.equal(fs.readFileSync(path.join(target, 'lib', 'deep', 'b.txt'), 'utf-8'), 'BBBBBB');
            assert.ok(!fs.existsSync(path.join(target, 'index.js')));
            assert.equal(a.fd, undefined, 'the source descriptor is closed afterwards');
        });

        it('unpack(target, true) extracts everything, symlinks included', {
            skip: process.platform === 'win32' ? 'symlinks' : false,
        }, async () => {
            const target = path.join(tmp, 'full-unpack');
            await new SynchronousAsarArchive(archivePath).unpack(target, true);
            assert.equal(fs.readFileSync(path.join(target, 'index.js'), 'utf-8'), 'console.log("hi");\n');
            assert.equal(fs.readFileSync(path.join(target, 'extra', 'buffered.txt'), 'utf-8'), 'from a buffer');
            assert.equal(fs.readlinkSync(path.join(target, 'link-to-a')), path.join('lib', 'a.txt'));
            assert.equal(fs.readFileSync(path.join(target, 'link-to-lib', 'deep', 'b.txt'), 'utf-8'), 'BBBBBB');
            assert.ok(fs.statSync(path.join(target, 'run.sh')).mode & 0o100, 'executable bit survives');
        });

        it('unpack() defaults to "<archive>.unpacked"', async () => {
            await new SynchronousAsarArchive(archivePath).unpack();
            assert.ok(fs.existsSync(path.join(`${archivePath}.unpacked`, 'lib', 'deep', 'b.txt')));
        });

        it('unpack() creates the directories of unpacked files whose directory is not marked', async () => {
            const p = path.join(tmp, 'files-only.asar');
            const w = new AsarArchiveWriter(p);
            await w.putDirRecursively(src, ['**'], ['lib/deep/**']);
            await w.writeToFile();
            await w.close();
            const target = path.join(tmp, 'files-only-unpacked');
            await new SynchronousAsarArchive(p).unpack(target);
            assert.equal(fs.readFileSync(path.join(target, 'lib', 'deep', 'b.txt'), 'utf-8'), 'BBBBBB');
        });

        it('unpack(target, true) extracts empty files too', async () => {
            const p = path.join(tmp, 'with-empty.asar');
            const w = new AsarArchiveWriter(p);
            await w.putFileByBuffer('empty.txt', Buffer.alloc(0));
            await w.putFileByBuffer('full.txt', Buffer.from('x'));
            await w.writeToFile();
            await w.close();
            const target = path.join(tmp, 'with-empty-unpacked');
            await new SynchronousAsarArchive(p).unpack(target, true);
            assert.ok(fs.existsSync(path.join(target, 'full.txt')));
            assert.equal(fs.readFileSync(path.join(target, 'empty.txt'), 'utf-8'), '');
        });

        it('reads and streams empty files', async () => {
            const p = path.join(tmp, 'with-empty.asar');
            const sync = new SynchronousAsarArchive(p);
            assert.equal(sync.readFile('empty.txt').length, 0);
            assert.equal(await readAll(sync.createReadStream('empty.txt')), '');
            await assert.rejects(readAll(sync.createReadStream('empty.txt', { flags: 'w' })), { code: 'EROFS' });
            const a = new AsarArchive(p);
            await a.readyPromise;
            assert.equal((await a.readFile('empty.txt')).length, 0);
            assert.equal(await readAll(a.createReadStream('empty.txt')), '');
            await a.close();
        });

        it('unpack() on Windows copies link targets instead of making symlinks', async () => {
            const target = path.join(tmp, 'win32-unpack');
            const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
            Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
            try {
                await new SynchronousAsarArchive(archivePath).unpack(target, true);
            } finally {
                Object.defineProperty(process, 'platform', platform);
            }
            assert.ok(!fs.lstatSync(path.join(target, 'link-to-a')).isSymbolicLink());
            assert.equal(fs.readFileSync(path.join(target, 'link-to-a'), 'utf-8'), 'AAAA');
            assert.ok(!fs.existsSync(path.join(target, 'link-to-lib')), 'links to directories are skipped');
        });
    });

    describe('AsarArchive (async)', () => {
        it('emits open, header and ready, and resolves readyPromise', async () => {
            const a = new AsarArchive(archivePath);
            const events: string[] = [];
            a.on('open', () => events.push('open'));
            a.on('header', (h, offset) => {
                assert.equal(h, a.header);
                assert.equal(offset, a.bodyOffset);
                events.push('header');
            });
            await a.readyPromise;
            assert.deepEqual(events, ['open', 'header']);
            assert.ok((a.header.files.lib as DirectoryMetadata).files);
        });

        it('readyPromise rejects for a missing archive', async () => {
            const a = new AsarArchive(path.join(tmp, 'missing.asar'));
            await assert.rejects(a.readyPromise, { code: 'ENOENT' });
        });

        it('seekFNode() and createReadStream() behave like the synchronous reader', async () => {
            const a = new AsarArchive(archivePath);
            await a.readyPromise;
            const sync = new SynchronousAsarArchive(archivePath);
            for (const p of ['lib/a.txt', 'link-to-lib/deep/b.txt', 'lib', 'missing']) {
                assert.deepEqual(a.seekFNode(p), sync.seekFNode(p));
            }
            assert.throws(() => a.createReadStream('lib'), { code: 'EISDIR' });
            assert.equal(await readAll(a.createReadStream('link-to-a')), 'AAAA');
            assert.equal(await readAll(a.createReadStream('index.js', { start: 8 })), 'log("hi");\n');
            assert.throws(() => a.createReadStream('lib'), { code: 'EISDIR' });
            assert.throws(() => a.createReadStream('missing'), { code: 'ENOENT' });
            assert.throws(() => a.createReadStream({ link: 'x' }), { code: 'EACCES' });
            await assert.rejects(readAll(a.createReadStream('lib/a.txt', { flags: 'a' })), { code: 'EROFS' });
        });

        it('readFile() rejects for missing paths, directories and nodes without size', async () => {
            const a = new AsarArchive(archivePath);
            await a.readyPromise;
            await assert.rejects(a.readFile('missing'), { code: 'ENOENT' });
            await assert.rejects(a.readFile('lib'), { code: 'EISDIR' });
            await assert.rejects(a.readFile({ link: 'x' }), { code: 'ENOENT' });
        });

        it('readFile() returns file contents', async () => {
            const a = new AsarArchive(archivePath);
            await a.readyPromise;
            // Slow the read down by one macrotask so the outcome does not depend on thread-pool timing.
            const realOpen = fs.promises.open;
            const opened = mock.method(fs.promises, 'open', async (...args: Parameters<typeof realOpen>) => {
                const handle = await realOpen(...args);
                const realRead = handle.read.bind(handle);
                (handle as any).read = (...readArgs: any[]) => new Promise((resolve, reject) => {
                    setImmediate(() => (realRead as any)(...readArgs).then(resolve, reject));
                });

                return handle;
            });
            try {
                assert.equal((await a.readFile('lib/deep/b.txt')).toString(), 'BBBBBB');
            } finally {
                opened.mock.restore();
            }
        });

        it('close() is a no-op without an open source handle', async () => {
            const a = new AsarArchive(archivePath);
            await a.readyPromise;
            assert.equal(await a.close(), undefined);
        });
    });
});
