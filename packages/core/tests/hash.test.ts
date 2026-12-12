import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

import { HashManager, HMacManager, SaltedHashManager, objHashMd5B64Of } from '@civkit/core/hash';

const sha256 = (x: string | Buffer) => createHash('sha256').update(x).digest();

function expectedSalted(seed: string, content: string | Buffer) {
    const seedHash = sha256(seed);
    const targetHash = sha256(content);
    const fusion = Buffer.alloc(seedHash.length + targetHash.length);
    seedHash.forEach((v, i) => { fusion[2 * i] = v; });
    targetHash.forEach((v, i) => { fusion[2 * i + 1] = v; });

    return sha256(fusion);
}

function streamOf(...chunks: string[]) {
    return Readable.from(chunks.map((x) => Buffer.from(x)));
}

describe('HashManager', () => {
    it('defaults to sha256 hex', () => {
        const h = new HashManager();
        assert.equal(h.hash('hello'), createHash('sha256').update('hello').digest('hex'));
        assert.equal(h.hash(Buffer.from('hello')), h.hash('hello'));
    });

    it('honours algorithm and output format, including per-call override', () => {
        const md5b64 = new HashManager('md5', 'base64');
        assert.equal(md5b64.hash('x'), createHash('md5').update('x').digest('base64'));
        const buf = md5b64.hash<Buffer>('x', 'buffer');
        assert.ok(Buffer.isBuffer(buf));
        assert.deepEqual(buf, createHash('md5').update('x').digest());

        const binary = new HashManager<Buffer>('sha1', 'buffer');
        assert.deepEqual(binary.hash('x'), createHash('sha1').update('x').digest());
        assert.equal(binary.hash<string>('x', 'hex'), createHash('sha1').update('x').digest('hex'));
    });

    it('throws for an unknown algorithm', () => {
        assert.throws(() => new HashManager('no-such-alg').hash('x'));
    });

    it('accepts ArrayBuffer input as its signature declares', () => {
        const h = new HashManager();
        const ab = new Uint8Array([104, 105]).buffer;
        assert.equal(h.hash(ab), h.hash('hi'));
    });

    it('hashStream() equals hashing the concatenated content', async () => {
        const h = new HashManager();
        assert.equal(await h.hashStream(streamOf('hel', 'lo', ' world')), h.hash('hello world'));
        const raw = await h.hashStream<Buffer>(streamOf('abc'), 'buffer');
        assert.deepEqual(raw, sha256('abc'));
    });

    it('hashStream() rejects when the stream errors', async () => {
        const h = new HashManager();
        const s = new Readable({ read() { this.destroy(new Error('stream broke')); } });
        await assert.rejects(h.hashStream(s), /stream broke/);
    });
});

describe('HMacManager', () => {
    it('signs with the key using sha256 hex by default', () => {
        const m = new HMacManager('secret');
        assert.equal(m.key, 'secret');
        assert.equal(m.sign('payload'), createHmac('sha256', 'secret').update('payload').digest('hex'));
        assert.notEqual(m.sign('payload'), new HMacManager('other').sign('payload'));
    });

    it('honours algorithm / output format', () => {
        const m = new HMacManager('k', 'sha1', 'base64');
        assert.equal(m.sign('x'), createHmac('sha1', 'k').update('x').digest('base64'));
        assert.deepEqual(m.sign('x', 'buffer'), createHmac('sha1', 'k').update('x').digest());
    });

    it('sign() accepts ArrayBuffer input as its signature declares', () => {
        const m = new HMacManager('k');
        assert.equal(m.sign(new Uint8Array([104, 105]).buffer), m.sign('hi'));
    });

    it('signStream() matches sign() of the whole content', async () => {
        const m = new HMacManager('k');
        assert.equal(await m.signStream(streamOf('a', 'b', 'c')), m.sign('abc'));
        assert.deepEqual(await m.signStream(streamOf('abc'), 'buffer'), createHmac('sha256', 'k').update('abc').digest());
        assert.equal(await m.signStream(streamOf('abc'), 'base64'), createHmac('sha256', 'k').update('abc').digest('base64'));
    });

    it('signStream() rejects on stream error', async () => {
        const m = new HMacManager('k');
        const s = new Readable({ read() { this.destroy(new Error('nope')); } });
        await assert.rejects(m.signStream(s), /nope/);
    });
});

describe('SaltedHashManager', () => {
    it('interleaves seed hash and target hash bytes before re-hashing', () => {
        const s = new SaltedHashManager('seed');
        assert.equal(s.hash('content'), expectedSalted('seed', 'content').toString('hex'));
        assert.equal(s.hash('content', 'base64'), expectedSalted('seed', 'content').toString('base64'));
        const bufInstance = new SaltedHashManager<Buffer>('seed', 'sha256', 'buffer');
        assert.deepEqual(bufInstance.hash('content'), expectedSalted('seed', 'content'));
    });

    it('hash() honours a per-call "buffer" output format', () => {
        const s = new SaltedHashManager('seed');
        assert.deepEqual(s.hash<Buffer>('content', 'buffer'), expectedSalted('seed', 'content'));
    });

    it('depends on the seed and differs from a plain hash', () => {
        const a = new SaltedHashManager('a');
        const b = new SaltedHashManager('b');
        assert.notEqual(a.hash('x'), b.hash('x'));
        assert.notEqual(a.hash('x'), new HashManager().hash('x'));
        assert.equal(a.hash('x'), new SaltedHashManager('a').hash('x'));
    });

    it('hashStream() works when the instance output format is buffer', async () => {
        const s = new SaltedHashManager<Buffer>('seed', 'sha256', 'buffer');
        assert.deepEqual(await s.hashStream(streamOf('con', 'tent')), expectedSalted('seed', 'content'));
        assert.equal(await s.hashStream<string>(streamOf('content'), 'hex'), expectedSalted('seed', 'content').toString('hex'));
    });

    it('hashStream() works with the default (hex) output format', async () => {
        const s = new SaltedHashManager('seed');
        assert.equal(await s.hashStream(streamOf('content')), s.hash('content'));
        assert.deepEqual(await s.hashStream<Buffer>(streamOf('content'), 'buffer'), expectedSalted('seed', 'content'));
    });
});

describe('objHashMd5B64Of', () => {
    it('produces md5 base64 by default and is stable across key order', () => {
        const h = objHashMd5B64Of({ a: 1, b: [1, 2] });
        assert.match(h, /^[A-Za-z0-9+/]{22}==$/);
        assert.equal(objHashMd5B64Of({ b: [1, 2], a: 1 }), h);
        assert.notEqual(objHashMd5B64Of({ a: 1, b: [2, 1] }), h);
    });

    it('base64url output is url-safe, unpadded and consistent with base64', () => {
        for (const input of [{ a: 1 }, { b: 2 }, 'x', [1, 2, 3], { q: 'y' }]) {
            const b64 = objHashMd5B64Of(input);
            const url = objHashMd5B64Of(input, { enc: 'base64url' });
            assert.match(url, /^[A-Za-z0-9_-]+$/);
            assert.equal(url, b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
        }
    });

    it('supports alternative algorithms and encodings', () => {
        assert.match(objHashMd5B64Of({ a: 1 }, { alg: 'sha256', enc: 'hex' }), /^[0-9a-f]{64}$/);
        assert.match(objHashMd5B64Of({ a: 1 }, { enc: 'hex' }), /^[0-9a-f]{32}$/);
        const buf = objHashMd5B64Of({ a: 1 }, { enc: 'buffer' }) as unknown as Buffer;
        assert.ok(Buffer.isBuffer(buf));
        assert.equal(buf.toString('base64'), objHashMd5B64Of({ a: 1 }));
    });
});
