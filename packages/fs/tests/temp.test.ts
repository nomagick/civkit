import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { AbstractTempFileManger } from '@civkit/fs/temp';
import { FancyFile } from '@civkit/fs/fancy-file';

class TempFiles extends AbstractTempFileManger {
    constructor(public rootDir: string) {
        super();
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }

    get tracked() {
        return this.trackedPaths;
    }
}

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks).toString();
}

describe('AbstractTempFileManger', () => {
    let base: string;
    let tmp: TempFiles;

    before(async () => {
        base = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-temp-'));
        tmp = new TempFiles(path.join(base, 'root'));
        await tmp.serviceReady();
    });

    after(async () => {
        await tmp.standDown();
        await fs.promises.rm(base, { recursive: true, force: true });
    });

    describe('init', () => {
        it('creates a missing rootDir recursively', async () => {
            const root = path.join(base, 'deep', 'er', 'root');
            const t = new TempFiles(root);
            await t.serviceReady();
            assert.ok(fs.statSync(root).isDirectory());
        });

        it('creates its own temp directory when no rootDir is given', async () => {
            const t = new TempFiles('');
            await t.serviceReady();
            try {
                assert.equal(path.dirname(t.rootDir), path.resolve(os.tmpdir()));
                assert.match(path.basename(t.rootDir), /^nodejs-application-/);
                assert.ok(fs.statSync(t.rootDir).isDirectory());
            } finally {
                await fs.promises.rm(t.rootDir, { recursive: true, force: true });
            }
        });

        it('says that rootDir is not a directory', async () => {
            const file = path.join(base, 'another-file');
            await fs.promises.writeFile(file, 'x');
            await assert.rejects(new TempFiles(file).serviceReady(), /not a dir/);
        });
    });

    describe('paths', () => {
        it('newName() is a random UUID', () => {
            assert.match(tmp.newName(), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            assert.notEqual(tmp.newName(), tmp.newName());
        });

        it('fullPath() resolves inside rootDir, with a random name by default', () => {
            assert.equal(tmp.fullPath('a/b.txt'), path.join(tmp.rootDir, 'a', 'b.txt'));
            assert.equal(tmp.fullPath('a/../b.txt'), path.join(tmp.rootDir, 'b.txt'));
            assert.equal(path.dirname(tmp.fullPath()), tmp.rootDir);
        });

        it('fullPath() refuses paths that escape rootDir', () => {
            assert.throws(() => tmp.fullPath('../escape'), /Security Violation/);
            assert.throws(() => tmp.fullPath('a/../../escape'), /Security Violation/);
            assert.throws(() => tmp.fullPath('/etc/passwd'), /Security Violation/);
        });

        it('fullPath() allows names that merely start with two dots', () => {
            assert.equal(tmp.fullPath('..hidden'), path.join(tmp.rootDir, '..hidden'));
            assert.equal(tmp.fullPath('a/..b'), path.join(tmp.rootDir, 'a', '..b'));
            assert.throws(() => tmp.fullPath('..'), /Security Violation/);
        });

        it('alloc() returns the full path and tracks it', () => {
            const p = tmp.alloc('tracked-name');
            assert.equal(p, path.join(tmp.rootDir, 'tracked-name'));
            assert.ok(tmp.tracked.has(p));
        });
    });

    describe('files', () => {
        it('touch() creates an empty file and hands back an open handle', async () => {
            const r = await tmp.touch('touched.txt');
            assert.ok(r.fileHandle);
            await r.fileHandle.write('via handle');
            await r.fileHandle.close();
            assert.equal(r.absPath, path.join(tmp.rootDir, 'touched.txt'));
            assert.equal(r.relativePath, 'touched.txt');
            assert.equal(r.fileName, 'touched.txt');
            assert.equal(fs.readFileSync(r.absPath, 'utf-8'), 'via handle');
        });

        it('touch() refuses to overwrite by default but honours flags', async () => {
            await tmp.touch('once.txt', { close: true });
            await assert.rejects(tmp.touch('once.txt', { close: true }), { code: 'EEXIST' });
            const r = await tmp.touch('once.txt', { close: true, flags: 'w' });
            assert.equal((r as any).fileHandle, undefined);
        });

        it('touch() without a name makes a random file in a subdir-free location', async () => {
            const r = await tmp.touch(undefined, { close: true });
            assert.equal(r.relativePath, r.fileName);
            assert.ok(fs.existsSync(r.absPath));
        });

        it('newWriteStream() and getReadStream() round trip', async () => {
            const ws = await tmp.newWriteStream('stream.txt');
            await new Promise<void>((resolve, reject) => {
                ws.on('error', reject);
                ws.end('streamed content', () => resolve());
            });
            assert.equal(await readAll(tmp.getReadStream('stream.txt')), 'streamed content');
            assert.equal(await readAll(tmp.getReadStream('stream.txt', { start: 9 })), 'content');
        });

        it('remove() deletes a file or directory and stops tracking it', async () => {
            const r = await tmp.touch('to-remove', { close: true });
            await tmp.mkdir('dir-to-remove/inner');
            await tmp.remove('to-remove');
            await tmp.remove('dir-to-remove');
            assert.ok(!fs.existsSync(r.absPath));
            assert.ok(!fs.existsSync(path.join(tmp.rootDir, 'dir-to-remove')));
            assert.ok(!tmp.tracked.has(r.absPath));
            await tmp.remove('never-existed');
        });

        it('remove() refuses to delete rootDir itself', async () => {
            await assert.rejects(tmp.remove('.'), /must not remove its rootDir/);
            await assert.rejects(tmp.remove('a/..'), /must not remove its rootDir/);
            assert.ok(fs.statSync(tmp.rootDir).isDirectory());
        });

        it('mkdir() creates nested directories', async () => {
            await tmp.mkdir('x/y/z');
            assert.ok(fs.statSync(path.join(tmp.rootDir, 'x/y/z')).isDirectory());
        });

        it('touchDir() creates a directory, random by default', async () => {
            const named = await tmp.touchDir('named-dir');
            assert.deepEqual(named, {
                absPath: path.join(tmp.rootDir, 'named-dir'),
                relativePath: 'named-dir',
                dirName: 'named-dir',
            });
            assert.ok(fs.statSync(named.absPath).isDirectory());

            const random = await tmp.touchDir();
            assert.ok(fs.statSync(random.absPath).isDirectory());
            assert.equal(path.dirname(random.absPath), tmp.rootDir);
        });
    });

    describe('caching into FancyFiles', () => {
        it('cacheBuffer() writes into rootDir', async () => {
            const f = tmp.cacheBuffer(Buffer.from('cached'), 'cached.txt');
            assert.ok(f instanceof FancyFile);
            const p = await f.filePath;
            assert.equal(path.dirname(p), tmp.rootDir);
            assert.ok(tmp.tracked.has(p));
            assert.equal(await f.fileName, 'cached.txt');
            assert.equal(fs.readFileSync(p, 'utf-8'), 'cached');
        });

        it('cacheText() encodes a string', async () => {
            const f = tmp.cacheText('some text');
            assert.equal(await f.size, 9);
            assert.equal(fs.readFileSync(await f.filePath, 'utf-8'), 'some text');
        });

        it('cacheReadable() drains a stream', async () => {
            const f = tmp.cacheReadable(Readable.from([Buffer.from('a'), Buffer.from('b')]), 'ab.bin');
            assert.equal(await f.fileName, 'ab.bin');
            assert.equal(fs.readFileSync(await f.filePath, 'utf-8'), 'ab');
        });

        it('access() wraps an existing file and does not unlink it unless forced', async () => {
            fs.writeFileSync(path.join(tmp.rootDir, 'existing.txt'), 'here');
            const f = tmp.access('existing.txt');
            assert.equal(await f.size, 4);
            await f.unlink();
            assert.ok(fs.existsSync(path.join(tmp.rootDir, 'existing.txt')));
        });

        it('bindPathTo() returns the object it was given', () => {
            const thing = {};
            assert.equal(tmp.bindPathTo(thing, 'bound'), thing);
            assert.throws(() => tmp.bindPathTo({}, '../outside'), /Security Violation/);
        });
    });

    describe('standDown and nuke', () => {
        it('standDown() removes tracked files and directories', async () => {
            const t = new TempFiles(path.join(base, 'standdown'));
            await t.serviceReady();
            const file = await t.touch('f', { close: true });
            const dir = await t.touchDir('d');
            fs.writeFileSync(path.join(dir.absPath, 'inner'), 'x');
            const untracked = path.join(t.rootDir, 'untracked');
            fs.writeFileSync(untracked, 'x');

            await t.standDown();
            assert.equal(t.serviceStatus, 'init');
            assert.ok(!fs.existsSync(file.absPath));
            assert.ok(!fs.existsSync(dir.absPath));
            assert.ok(fs.existsSync(untracked), 'only tracked paths are removed');
            assert.equal(t.tracked.size, 0);
        });

        it('nuke() empties rootDir and stands the service down', async () => {
            const t = new TempFiles(path.join(base, 'nuke'));
            await t.serviceReady();
            const name = `nuke-${randomUUID()}`;
            await t.touch(name, { close: true });
            await t.nuke();
            assert.equal(t.serviceStatus, 'init');
            assert.deepEqual(fs.readdirSync(t.rootDir), []);
        });
    });
});
