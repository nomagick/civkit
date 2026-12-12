import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ensureDir, ensureDirSync, existsSimpleFile, fileExists, iterFileContents } from '@civkit/core/file-system';

describe('file-system utils', () => {
    let tmp: string;

    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-'));
    });

    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    describe('fileExists', () => {
        it('is true for files and directories, false for missing paths', async () => {
            const f = path.join(tmp, 'exists.txt');
            await fs.promises.writeFile(f, 'x');
            assert.equal(await fileExists(f), true);
            assert.equal(await fileExists(tmp), true);
            assert.equal(await fileExists(path.join(tmp, 'nope')), false);
        });
    });

    describe('existsSimpleFile', () => {
        it('returns Stats for a regular file', async () => {
            const f = path.join(tmp, 'simple.txt');
            await fs.promises.writeFile(f, 'hello');
            const st = await existsSimpleFile(f);
            assert.ok(st);
            assert.equal(st.size, 5);
        });

        it('returns undefined for directories, symlinks and missing paths', async () => {
            const target = path.join(tmp, 'simple-target.txt');
            await fs.promises.writeFile(target, 'x');
            const link = path.join(tmp, 'simple-link');
            await fs.promises.symlink(target, link);

            assert.equal(await existsSimpleFile(tmp), undefined);
            assert.equal(await existsSimpleFile(link), undefined);
            assert.equal(await existsSimpleFile(path.join(tmp, 'missing')), undefined);
        });
    });

    describe('ensureDir', () => {
        it('creates nested directories and returns the first created path', async () => {
            const d = path.join(tmp, 'a', 'b', 'c');
            const r = await ensureDir(d);
            assert.equal(r, path.join(tmp, 'a'));
            assert.ok((await fs.promises.stat(d)).isDirectory());
        });

        it('returns true for an existing directory', async () => {
            assert.equal(await ensureDir(tmp), true);
        });

        it('returns false (and creates nothing) when the path is a file', async () => {
            const f = path.join(tmp, 'is-a-file');
            await fs.promises.writeFile(f, '');
            assert.equal(await ensureDir(f), false);
            assert.ok((await fs.promises.stat(f)).isFile());
        });

        it('rejects when a parent is a file', async () => {
            const f = path.join(tmp, 'parent-file');
            await fs.promises.writeFile(f, '');
            await assert.rejects(ensureDir(path.join(f, 'child')), { code: 'ENOTDIR' });
        });
    });

    describe('ensureDirSync', () => {
        it('creates directories (synchronously, despite returning a promise)', async () => {
            const d = path.join(tmp, 'sync', 'x');
            const p = ensureDirSync(d);
            // the mkdir already happened before the promise settles
            assert.ok(fs.statSync(d).isDirectory());
            assert.equal(await p, path.join(tmp, 'sync'));
            assert.equal(await ensureDirSync(d), true);
        });
    });

    describe('iterFileContents', () => {
        it('yields the whole file in block-sized chunks', async () => {
            const f = path.join(tmp, 'blocks.bin');
            const data = Buffer.alloc(1000);
            for (let i = 0; i < data.length; i++) {
                data[i] = i % 251;
            }
            await fs.promises.writeFile(f, data);

            const sizes: number[] = [];
            const parts: Buffer[] = [];
            for await (const chunk of iterFileContents(f, 256)) {
                sizes.push(chunk.byteLength);
                // the underlying buffer is reused between iterations, copy it
                parts.push(Buffer.from(chunk));
            }
            assert.deepEqual(sizes, [256, 256, 256, 232]);
            assert.deepEqual(Buffer.concat(parts), data);
        });

        it('yields nothing for an empty file', async () => {
            const f = path.join(tmp, 'empty.bin');
            await fs.promises.writeFile(f, '');
            const chunks: Buffer[] = [];
            for await (const chunk of iterFileContents(f)) {
                chunks.push(chunk);
            }
            assert.equal(chunks.length, 0);
        });

        it('rejects for a missing file', async () => {
            const it = iterFileContents(path.join(tmp, 'missing.bin'));
            await assert.rejects(it.next(), { code: 'ENOENT' });
        });

        it('closes the file when iteration stops early', async () => {
            const f = path.join(tmp, 'early.bin');
            await fs.promises.writeFile(f, Buffer.alloc(100));
            const gen = iterFileContents(f, 10);
            const first = await gen.next();
            assert.equal(first.value!.byteLength, 10);
            const done = await gen.return(undefined);
            assert.equal(done.done, true);
        });
    });
});
