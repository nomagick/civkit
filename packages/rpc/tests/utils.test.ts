import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
    RestParameters, shallowDetectRestParametersKeys,
    cleanParams, normalizeRPCOutput,
    isCoercibleClass, COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL,
    extractTransferProtocolMeta,
} from '@civkit/rpc';
import { NDJsonStream, NDJsonDecodeStream } from '@civkit/rpc/nd-json';

async function collect(stream: Readable) {
    const chunks: any[] = [];
    for await (const x of stream) {
        chunks.push(x);
    }
    return chunks;
}

describe('RestParameters / shallowDetectRestParametersKeys', () => {
    it('RestParameters is a Coercible with an openapi catch-all schema', () => {
        assert.ok(isCoercibleClass(RestParameters));
        const additional = (RestParameters as any)[COERCIBLE_ADDITIONAL_OPTIONS_SYMBOL];
        assert.equal(additional.openapi.schema.type, 'object');
    });

    it('tracks which top-level keys were never read through the proxy', () => {
        const input = { a: 1, b: 2, c: 3 };
        const { proxy, etcKeys } = shallowDetectRestParametersKeys(input);
        assert.equal(proxy.a, 1);
        assert.equal(proxy.c, 3);
        assert.equal(proxy.c, 3);
        assert.deepEqual([...etcKeys], ['b']);
        assert.equal((proxy as any).nonexistent, undefined);
        assert.deepEqual([...etcKeys], ['b']);
    });
});

describe('cleanParams', () => {
    it('removes undefined and empty-string values in place', () => {
        const p = { a: 1, b: undefined, c: '', d: null, e: 0, f: false };
        const r = cleanParams(p);
        assert.equal(r, p);
        assert.deepEqual(p, { a: 1, d: null, e: 0, f: false });
    });

    it('returns undefined for missing or non-object input', () => {
        assert.equal(cleanParams(), undefined);
        assert.equal(cleanParams('x' as any), undefined);
    });
});

describe('normalizeRPCOutput', () => {
    it('turns typed arrays into Buffers sharing memory', () => {
        const u = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
        const out = normalizeRPCOutput(u);
        assert.ok(Buffer.isBuffer(out));
        assert.deepEqual([...out], [2, 3]);
        out[0] = 9;
        assert.equal(u[0], 9);
    });

    it('turns ArrayBuffers into Buffers', () => {
        const ab = new Uint8Array([5, 6]).buffer;
        const out = normalizeRPCOutput(ab);
        assert.ok(Buffer.isBuffer(out));
        assert.deepEqual([...out], [5, 6]);
    });

    it('leaves Buffers and streams alone', () => {
        const b = Buffer.from('x');
        assert.equal(normalizeRPCOutput(b), b);
        const s = Readable.from([]);
        assert.equal(normalizeRPCOutput(s), s);
    });

    it('turns async iterables into Readable streams', async () => {
        async function* gen() {
            yield 'a';
            yield 'b';
        }
        const out = normalizeRPCOutput(gen());
        assert.ok(out instanceof Readable);
        assert.deepEqual(await collect(out), ['a', 'b']);
    });

    it('passes through plain values', () => {
        const o = { a: 1 };
        assert.equal(normalizeRPCOutput(o), o);
        assert.equal(normalizeRPCOutput(null), null);
        assert.equal(normalizeRPCOutput('s'), 's');
    });
});

describe('NDJsonStream', () => {
    it('declares ndjson content type via TPM', () => {
        assert.equal(extractTransferProtocolMeta(NDJsonStream.prototype)!.contentType, 'application/x-ndjson; charset=UTF-8');
    });

    it('encodes objects as newline-delimited JSON', async () => {
        const s = new NDJsonStream();
        s.write({ a: 1 });
        s.write('str');
        s.end([1, 2]);
        const out = Buffer.concat(await collect(s)).toString('utf-8');
        assert.equal(out, '{"a":1}\n"str"\n[1,2]\n');
    });
});

describe('NDJsonDecodeStream', () => {
    it('decodes lines split across arbitrary chunks', async () => {
        const d = new NDJsonDecodeStream();
        const results = collect(d);
        d.write('{"a":');
        d.write('1}\n{"b":2}\n{"c"');
        d.write(Buffer.from(':3}\n'));
        d.end();
        assert.deepEqual(await results, [{ a: 1 }, { b: 2 }, { c: 3 }]);
    });

    it('round-trips with NDJsonStream', async () => {
        const items = [{ x: 1 }, { y: [1, 2] }, 'z', 42];
        const enc = new NDJsonStream();
        const dec = new NDJsonDecodeStream();
        const results = collect(dec);
        await pipeline(Readable.from(items, { objectMode: true }), enc, dec);
        assert.deepEqual(await results, items);
    });

    it('emits a trailing record without newline at the end', async () => {
        const d = new NDJsonDecodeStream();
        const results = collect(d);
        d.write('{"a":1}\n{"b":');
        d.write('2}');
        d.end();
        assert.deepEqual(await results, [{ a: 1 }, { b: 2 }]);
    });

    it('ignores blank lines', async () => {
        const d = new NDJsonDecodeStream();
        const results = collect(d);
        d.write('\n{"a":1}\n\n  \r\n{"b":2}\n\n');
        d.end('  ');
        assert.deepEqual(await results, [{ a: 1 }, { b: 2 }]);
    });

    it('reports a malformed trailing record as a stream error', async () => {
        const d = new NDJsonDecodeStream();
        const done = collect(d);
        d.end('{"a":1}\n{oops');
        await assert.rejects(done, SyntaxError);
    });

    it('reports malformed JSON as a stream error', async () => {
        const d = new NDJsonDecodeStream();
        const done = collect(d);
        assert.doesNotThrow(() => d.write('{oops}\n'));
        d.end();
        await assert.rejects(done, SyntaxError);
    });
});
