import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

import { BFsWalk, WalkEntity } from '@civkit/misc/bfswalk';

// Layout:
//   root/a.txt
//   root/中文.txt
//   root/sub/b.txt
//   root/sub/deep/c.txt
//   root/abs-link -> <root>/sub/b.txt   (absolute symlink)
let root: string;

before(async () => {
    const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-bfswalk-'));
    root = await fs.promises.realpath(tmp);
    await fs.promises.mkdir(path.join(root, 'sub', 'deep'), { recursive: true });
    await fs.promises.writeFile(path.join(root, 'a.txt'), 'a');
    await fs.promises.writeFile(path.join(root, '中文.txt'), 'zh');
    await fs.promises.writeFile(path.join(root, 'sub', 'b.txt'), 'bb');
    await fs.promises.writeFile(path.join(root, 'sub', 'deep', 'c.txt'), 'ccc');
    await fs.promises.symlink(path.join(root, 'sub', 'b.txt'), path.join(root, 'abs-link'));
});

after(async () => {
    await fs.promises.rm(root, { recursive: true, force: true });
});

type Ev = { type: string; relativePath: string | Buffer; path: string | Buffer; };

function rel(entries: { type: string; relativePath: string | Buffer; }[]) {
    return entries.map((x) => `${x.type}:${x.relativePath.toString()}`).sort();
}

function collectWalk(w: BFsWalk) {
    const events: Ev[] = [];
    for (const type of ['file', 'dir', 'symlink', 'other']) {
        w.on(type, (e: WalkEntity) => events.push({ type, relativePath: e.relativePath, path: e.path }));
    }

    return new Promise<Ev[]>((resolve, reject) => {
        w.once('end', () => resolve(events));
        w.once('error', reject);
    });
}

async function iterAll(w: BFsWalk) {
    const out: Ev[] = [];
    for await (const { type, result } of w.iterBWalk()) {
        out.push({ type, relativePath: result.relativePath, path: result.path });
    }

    return out;
}

const ALL = [
    'dir:',
    'dir:sub',
    'dir:sub/deep',
    'file:a.txt',
    'file:sub/b.txt',
    'file:sub/deep/c.txt',
    'file:中文.txt',
].map((x) => x.replaceAll('/', path.sep)).sort();

describe('BFsWalk constructor', () => {
    it('applies defaults', () => {
        const w = new BFsWalk('/x');
        assert.ok(Buffer.isBuffer(w.origPath));
        assert.equal(w.origPath.toString(), '/x');
        assert.equal(w.followSymink, false);
        assert.equal(w.autoDecode, 'utf-8');
        assert.equal(w.symlinkDepth, 30);
        assert.equal(w.depthFirst, true);
        assert.equal(w.rootPrefix.length, 0);
    });

    it('accepts a Buffer path and custom options', () => {
        const w = new BFsWalk(Buffer.from('/y'), {
            followSymlink: true, autoDecode: false, symlinkDepth: 3, depthFirst: false, rootPrefix: 'p',
        });
        assert.equal(w.origPath.toString(), '/y');
        assert.equal(w.followSymink, true);
        assert.equal(w.autoDecode, false);
        assert.equal(w.symlinkDepth, 3);
        assert.equal(w.depthFirst, false);
        assert.equal(w.rootPrefix.toString(), 'p');
    });
});

describe('BFsWalk.walkOut', () => {
    it('lists files and dirs with decoded string paths and stats', async () => {
        const entries = await BFsWalk.walkOut(root);
        assert.deepEqual(rel(entries), ALL);
        const c = entries.find((x) => x.relativePath === path.join('sub', 'deep', 'c.txt'))!;
        assert.equal(c.path, path.join(root, 'sub', 'deep', 'c.txt'));
        assert.equal(c.stats.size, 3);
        assert.equal(c.type, 'file');
        const zh = entries.find((x) => x.relativePath === '中文.txt')!;
        assert.equal(zh.path, path.join(root, '中文.txt'));
        assert.ok(entries.find((x) => x.relativePath === '')!.stats.isDirectory());
    });

    it('returns raw Buffers when autoDecode is false', async () => {
        const entries = await BFsWalk.walkOut(root, { autoDecode: false });
        for (const e of entries) {
            assert.ok(Buffer.isBuffer(e.path));
            assert.ok(Buffer.isBuffer(e.relativePath));
        }
        const zh = entries.find((x) => x.path.toString() === path.join(root, '中文.txt'));
        assert.ok(zh);
        assert.equal(zh.type, 'file');
        assert.equal(entries.length, ALL.length);
    });

    it('Buffer relative paths match the decoded ones (no leading separator)', async () => {
        const entries = await BFsWalk.walkOut(root, { autoDecode: false });
        assert.deepEqual(rel(entries), ALL);
    });

    it('decodes with presumed fs encoding when autoDecode is true', async () => {
        const entries = await BFsWalk.walkOut(root, { autoDecode: true });
        assert.deepEqual(rel(entries), ALL);
        assert.ok(entries.every((x) => typeof x.path === 'string' && typeof x.relativePath === 'string'));
    });

    it('decodes with presumed fs encoding when autoDecode is "auto"', async () => {
        const entries = await BFsWalk.walkOut(root, { autoDecode: 'auto' });
        assert.deepEqual(rel(entries), ALL);
    });

    it('prefixes relative paths with rootPrefix', async () => {
        const entries = await BFsWalk.walkOut(path.join(root, 'sub'), { rootPrefix: 'pre' });
        assert.deepEqual(rel(entries), ['dir:pre', 'dir:pre/deep', 'file:pre/b.txt', 'file:pre/deep/c.txt']
            .map((x) => x.replaceAll('/', path.sep)));
    });

    it('prefixes Buffer relative paths with rootPrefix', async () => {
        const entries = await BFsWalk.walkOut(path.join(root, 'sub'), { rootPrefix: 'pre', autoDecode: false });
        assert.ok(rel(entries).includes(`file:${path.join('pre', 'deep', 'c.txt')}`));
    });

    it('walks a single file', async () => {
        const entries = await BFsWalk.walkOut(path.join(root, 'a.txt'));
        assert.deepEqual(rel(entries), ['file:']);
    });

    it('produces the same set breadth-first', async () => {
        const entries = await BFsWalk.walkOut(root, { depthFirst: false, throttle: 2 });
        assert.deepEqual(rel(entries), ALL);
    });

    it('walk() emits an error event for a missing path', async () => {
        const w = BFsWalk.walk(path.join(root, 'missing'));
        const [err] = await once(w, 'error');
        assert.equal(err.code, 'ENOENT');
    });

    it('rejects for a missing path', async () => {
        await assert.rejects(BFsWalk.walkOut(path.join(root, 'missing')), { code: 'ENOENT' });
    });
});

describe('BFsWalk.walk (events)', () => {
    it('emits symlink without following by default, then end once', async () => {
        const w = new BFsWalk(root);
        let ends = 0;
        w.on('end', () => ends++);
        const p = collectWalk(w);
        await w.bwalk();
        const events = await p;
        assert.ok(rel(events).includes('symlink:abs-link'));
        assert.ok(!rel(events).includes('file:abs-link'));
        assert.equal(ends, 1);
        assert.equal(w._kInstances, 0);
    });

    it('static walk() starts immediately and returns the instance', async () => {
        const w = BFsWalk.walk(root);
        assert.ok(w instanceof BFsWalk);
        const events = await collectWalk(w);
        assert.deepEqual(rel(events.filter((x) => x.type !== 'symlink')), ALL);
    });

    it('emits dirs before their children in depth-first mode', async () => {
        const w = new BFsWalk(root);
        const p = collectWalk(w);
        await w.bwalk();
        const order = (await p).map((e) => String(e.relativePath));
        for (const [i, p1] of order.entries()) {
            const parent = path.dirname(p1);
            if (p1 && parent !== '.') {
                assert.ok(order.indexOf(parent) < i, `${parent} before ${p1}`);
            }
        }
    });

    it('follows absolute symlinks, reporting the link\'s relative path', async () => {
        const w = BFsWalk.walk(root, { followSymlink: true });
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
            const w = BFsWalk.walk(loopRoot, { followSymlink: true, symlinkDepth: 2 });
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
            ].map((x) => x.replaceAll('/', path.sep)));
        } finally {
            await fs.promises.rm(loopRoot, { recursive: true, force: true });
        }
    });

    it('follows relative symlinks', async () => {
        const relLink = path.join(root, 'rel-link');
        await fs.promises.symlink('sub', relLink);
        try {
            const entries = await BFsWalk.walkOut(root, { followSymlink: true });
            assert.ok(rel(entries).includes(`file:${path.join('rel-link', 'b.txt')}`));
        } finally {
            await fs.promises.rm(relLink, { force: true });
        }
    });
});

describe('BFsWalk.iterBWalk', () => {
    it('yields every entry including symlinks', async () => {
        const out = await iterAll(new BFsWalk(root));
        assert.deepEqual(rel(out), [...ALL, 'symlink:abs-link'].sort());
        assert.equal(out[0].relativePath, '');
        assert.equal(out[0].type, 'dir');
    });

    it('yields Buffers when autoDecode is false', async () => {
        const out = await iterAll(new BFsWalk(root, { autoDecode: false, rootPrefix: 'r' }));
        assert.ok(out.every((x) => Buffer.isBuffer(x.path) && Buffer.isBuffer(x.relativePath)));
        assert.deepEqual(rel(out), [...ALL, 'symlink:abs-link'].map((x) => x.replace(':', `:r${path.sep}`).replace(/\/$/, '')).sort());
    });

    it('yields the same set breadth-first, with top-level entries before nested ones', async () => {
        const out = await iterAll(new BFsWalk(root, { depthFirst: false, followSymlink: true }));
        assert.ok(rel(out).includes('file:abs-link'));
        const idxDeep = out.findIndex((x) => x.relativePath === path.join('sub', 'deep'));
        const idxA = out.findIndex((x) => x.relativePath === 'a.txt');
        assert.ok(idxA < idxDeep);
    });

    it('follows relative symlinks', async () => {
        const relLink = path.join(root, 'rel-link2');
        await fs.promises.symlink('sub', relLink);
        try {
            const out = await iterAll(new BFsWalk(root, { followSymlink: true }));
            assert.ok(rel(out).includes(`file:${path.join('rel-link2', 'b.txt')}`));
        } finally {
            await fs.promises.rm(relLink, { force: true });
        }
    });

    it('throws for a missing path', async () => {
        const w = new BFsWalk(path.join(root, 'missing'));
        await assert.rejects(w.iterBWalk().next(), { code: 'ENOENT' });
    });
});
