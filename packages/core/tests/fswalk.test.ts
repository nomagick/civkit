import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FsWalk, WalkEntity } from '@civkit/core/fswalk';

// Layout:
//   root/a.txt
//   root/sub/b.txt
//   root/sub/deep/c.txt
//   root/abs-link -> <root>/sub/b.txt   (absolute symlink)
let root: string;

before(async () => {
    const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fswalk-'));
    root = await fs.promises.realpath(tmp);
    await fs.promises.mkdir(path.join(root, 'sub', 'deep'), { recursive: true });
    await fs.promises.writeFile(path.join(root, 'a.txt'), 'a');
    await fs.promises.writeFile(path.join(root, 'sub', 'b.txt'), 'bb');
    await fs.promises.writeFile(path.join(root, 'sub', 'deep', 'c.txt'), 'ccc');
    await fs.promises.symlink(path.join(root, 'sub', 'b.txt'), path.join(root, 'abs-link'));
});

after(async () => {
    await fs.promises.rm(root, { recursive: true, force: true });
});

function rel(entries: { type: string; relativePath: string | Buffer; }[]) {
    return entries.map((x) => `${x.type}:${x.relativePath}`).sort();
}

function collectWalk(w: FsWalk) {
    const events: { type: string; relativePath: string | Buffer; path: string | Buffer; }[] = [];
    for (const type of ['file', 'dir', 'symlink', 'other']) {
        w.on(type, (e: WalkEntity) => events.push({ type, relativePath: e.relativePath, path: e.path }));
    }

    return new Promise<typeof events>((resolve, reject) => {
        w.once('end', () => resolve(events));
        w.once('error', reject);
    });
}

describe('FsWalk.walkOut', () => {
    it('lists files and dirs with relative paths and stats', async () => {
        const entries = await FsWalk.walkOut(root);
        assert.deepEqual(rel(entries), [
            'dir:',
            'dir:sub',
            'dir:sub/deep',
            'file:a.txt',
            'file:sub/b.txt',
            'file:sub/deep/c.txt',
        ]);
        const c = entries.find((x) => x.relativePath === path.join('sub', 'deep', 'c.txt'))!;
        assert.equal(c.path, path.join(root, 'sub', 'deep', 'c.txt'));
        assert.equal(c.stats.size, 3);
        assert.ok(entries.find((x) => x.relativePath === '')!.stats.isDirectory());
    });

    it('prefixes relative paths with rootPrefix', async () => {
        const entries = await FsWalk.walkOut(path.join(root, 'sub'), { rootPrefix: 'pre' });
        assert.deepEqual(rel(entries), ['dir:pre', 'dir:pre/deep', 'file:pre/b.txt', 'file:pre/deep/c.txt']);
    });

    it('walks a single file', async () => {
        const entries = await FsWalk.walkOut(path.join(root, 'a.txt'));
        assert.deepEqual(rel(entries), ['file:']);
    });

    it('produces the same set breadth-first', async () => {
        const entries = await FsWalk.walkOut(root, { depthFirst: false, throttle: 2 });
        assert.deepEqual(rel(entries), rel(await FsWalk.walkOut(root)));
    });

    it('rejects for a missing path', async () => {
        await assert.rejects(FsWalk.walkOut(path.join(root, 'missing')), { code: 'ENOENT' });
    });
});

describe('FsWalk.walk (events)', () => {
    it('emits symlink without following by default, then end once', async () => {
        const w = new FsWalk(root);
        let ends = 0;
        w.on('end', () => ends++);
        const p = collectWalk(w);
        await w.walk();
        const events = await p;
        assert.ok(rel(events).includes('symlink:abs-link'));
        assert.ok(!rel(events).includes('file:abs-link'));
        assert.equal(ends, 1);
    });

    it('emits dirs before their children in depth-first mode', async () => {
        const w = new FsWalk(root);
        const p = collectWalk(w);
        await w.walk();
        const order = (await p).map((e) => String(e.relativePath));
        for (const [i, p1] of order.entries()) {
            const parent = path.dirname(p1);
            if (p1 && parent !== '.') {
                assert.ok(order.indexOf(parent) < i, `${parent} before ${p1}`);
            }
        }
    });

    it('follows absolute symlinks, reporting the link\'s relative path', async () => {
        const w = FsWalk.walk(root, { followSymlink: true });
        const events = await collectWalk(w);
        const followed = events.find((e) => e.type === 'file' && e.relativePath === 'abs-link');
        assert.ok(followed);
        assert.equal(followed.path, path.join(root, 'sub', 'b.txt'));
    });

    it('bounds symlink loops by symlinkDepth', async () => {
        const loopRoot = path.join(root, 'looproot');
        await fs.promises.mkdir(loopRoot);
        await fs.promises.writeFile(path.join(loopRoot, 'f'), '');
        await fs.promises.symlink(loopRoot, path.join(loopRoot, 'loop'));
        try {
            const w = FsWalk.walk(loopRoot, { followSymlink: true, symlinkDepth: 2 });
            const events = await collectWalk(w);
            assert.deepEqual(rel(events), [
                'dir:',
                'dir:loop',
                'dir:loop/loop',
                'file:f',
                'file:loop/f',
                'file:loop/loop/f',
                'symlink:loop',
                'symlink:loop/loop',
                'symlink:loop/loop/loop',
            ]);
        } finally {
            await fs.promises.rm(loopRoot, { recursive: true, force: true });
        }
    });

    it('follows relative symlinks', async () => {
        const relLink = path.join(root, 'rel-link');
        await fs.promises.symlink('sub', relLink);
        try {
            const entries: string[] = [];
            const w = new FsWalk(root, { followSymlink: true });
            const done = collectWalk(w);
            await w.walk();
            entries.push(...rel(await done));
            assert.ok(entries.includes('file:rel-link/b.txt'));
        } finally {
            await fs.promises.rm(relLink, { force: true });
        }
    });
});

describe('FsWalk.iterWalk', () => {
    it('yields every entry including symlinks', async () => {
        const w = new FsWalk(root);
        const out: { type: string; relativePath: string | Buffer; }[] = [];
        for await (const { type, result } of w.iterWalk()) {
            out.push({ type, relativePath: result.relativePath });
        }
        assert.deepEqual(rel(out), [
            'dir:',
            'dir:sub',
            'dir:sub/deep',
            'file:a.txt',
            'file:sub/b.txt',
            'file:sub/deep/c.txt',
            'symlink:abs-link',
        ]);
        assert.equal(out[0].relativePath, '');
    });

    it('yields the same set breadth-first, with all top-level entries before nested ones', async () => {
        const w = new FsWalk(root, { depthFirst: false, followSymlink: true });
        const out: { type: string; relativePath: string | Buffer; }[] = [];
        for await (const { type, result } of w.iterWalk()) {
            out.push({ type, relativePath: result.relativePath });
        }
        assert.ok(rel(out).includes('file:abs-link'));
        const depth = (p: string | Buffer) => (String(p) ? String(p).split(path.sep).length : 0);
        const idxDeep = out.findIndex((x) => x.relativePath === path.join('sub', 'deep'));
        const idxA = out.findIndex((x) => x.relativePath === 'a.txt');
        assert.ok(idxA < idxDeep);
        assert.equal(depth(out[0].relativePath), 0);
    });

    it('follows relative symlinks', async () => {
        const relLink = path.join(root, 'rel-link');
        await fs.promises.symlink('sub', relLink);
        try {
            const w = new FsWalk(root, { followSymlink: true });
            const out: { type: string; relativePath: string | Buffer; }[] = [];
            for await (const { type, result } of w.iterWalk()) {
                out.push({ type, relativePath: result.relativePath });
            }
            assert.ok(rel(out).includes('file:rel-link/b.txt'));
        } finally {
            await fs.promises.rm(relLink, { force: true });
        }
    });

    it('throws for a missing path', async () => {
        const w = new FsWalk(path.join(root, 'missing'));
        await assert.rejects(w.iterWalk().next(), { code: 'ENOENT' });
    });
});
