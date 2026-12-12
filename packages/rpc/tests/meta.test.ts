import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    assignMeta, extractMeta,
    assignTransferProtocolMeta, extractTransferProtocolMeta, withTransferProtocolMeta,
    transferProtocolMetaDecorated, TPM, MixTPM,
    RawString, RawBuffer,
    RPC_MARSHAL, RPC_RESULT_META_SYMBOL, RPC_TRANSFER_PROTOCOL_META_SYMBOL,
    RPCEnvelope,
} from '@civkit/rpc';

describe('assignMeta / extractMeta', () => {
    it('attaches meta to an object in place and returns the same object', () => {
        const obj = { a: 1 };
        const r = assignMeta(obj, { total: 3 });
        assert.equal(r, obj);
        assert.deepEqual(extractMeta(obj), { total: 3 });
        assert.deepEqual((obj as any)[RPC_RESULT_META_SYMBOL], { total: 3 });
        assert.deepEqual(Object.keys(obj), ['a'], 'symbol key is not an enumerable string key');
    });

    it('deep merges subsequent meta into the existing one', () => {
        const obj = {};
        assignMeta(obj, { page: { size: 10 }, a: 1 });
        assignMeta(obj, { page: { no: 2 }, b: 2 });
        assert.deepEqual(extractMeta(obj), { page: { size: 10, no: 2 }, a: 1, b: 2 });
    });

    it('copies inherited meta before merging so the prototype is not mutated', () => {
        const proto = {};
        assignMeta(proto, { shared: { x: 1 } });
        const child = Object.create(proto);
        assignMeta(child, { shared: { y: 2 } });

        assert.deepEqual(extractMeta(child), { shared: { x: 1, y: 2 } });
        assert.deepEqual(extractMeta(proto), { shared: { x: 1 } });
    });

    it('boxes primitives into a marshalable wrapper', () => {
        const boxed = assignMeta(42, { unit: 'kg' });
        assert.equal(typeof boxed, 'object');
        assert.deepEqual(extractMeta(boxed as any), { unit: 'kg' });
        assert.equal((boxed as any)[RPC_MARSHAL](), 42);
        assert.equal(JSON.stringify({ v: boxed }), '{"v":42}');
    });

    it('works on functions', () => {
        const fn = () => 1;
        assert.equal(assignMeta(fn, { a: 1 }), fn);
        assert.deepEqual((fn as any)[RPC_RESULT_META_SYMBOL], { a: 1 });
    });

    it('extractMeta returns undefined for non-objects and objects without meta', () => {
        assert.equal(extractMeta(null as any), undefined);
        assert.equal(extractMeta(1 as any), undefined);
        assert.equal(extractMeta('x' as any), undefined);
        assert.equal(extractMeta({}), undefined);
    });
});

describe('assignTransferProtocolMeta / extractTransferProtocolMeta', () => {
    it('returns input untouched when meta is not given', () => {
        const obj = {};
        assert.equal(assignTransferProtocolMeta(obj), obj);
        assert.equal(extractTransferProtocolMeta(obj), undefined);
        assert.equal(assignTransferProtocolMeta(5 as any), 5);
    });

    it('derives status from a 3-digit code', () => {
        const obj = assignTransferProtocolMeta({}, { code: 404 });
        assert.deepEqual(extractTransferProtocolMeta(obj), { code: 404, status: 40400 });
    });

    it('derives code from a 5-digit status', () => {
        const obj = assignTransferProtocolMeta({}, { status: 40102 });
        assert.deepEqual(extractTransferProtocolMeta(obj), { code: 401, status: 40102 });
    });

    it('does not derive anything for out-of-range or non-integer values', () => {
        assert.deepEqual(extractTransferProtocolMeta(assignTransferProtocolMeta({}, { code: 42 })), { code: 42 });
        assert.deepEqual(extractTransferProtocolMeta(assignTransferProtocolMeta({}, { status: 500 })), { status: 500 });
        assert.deepEqual(extractTransferProtocolMeta(assignTransferProtocolMeta({}, { code: 200.5 })), { code: 200.5 });
    });

    it('keeps explicit code and status as given', () => {
        const obj = assignTransferProtocolMeta({}, { code: 200, status: 20001 });
        assert.deepEqual(extractTransferProtocolMeta(obj), { code: 200, status: 20001 });
    });

    it('merges repeated assignments, including headers', () => {
        const obj = {};
        assignTransferProtocolMeta(obj, { code: 201, headers: { a: '1' } });
        assignTransferProtocolMeta(obj, { contentType: 'text/html', headers: { b: '2' } });
        assert.deepEqual(extractTransferProtocolMeta(obj), {
            code: 201, status: 20100, contentType: 'text/html', headers: { a: '1', b: '2' },
        });
    });

    it('clones inherited meta before merging', () => {
        const proto = assignTransferProtocolMeta({}, { code: 200, headers: { a: '1' } });
        const child = Object.create(proto);
        assignTransferProtocolMeta(child, { headers: { b: '2' } });
        assert.deepEqual(extractTransferProtocolMeta(child)!.headers, { a: '1', b: '2' });
        assert.deepEqual(extractTransferProtocolMeta(proto)!.headers, { a: '1' });
    });

    it('boxes primitives', () => {
        const boxed = assignTransferProtocolMeta('hello', { contentType: 'text/plain' });
        assert.equal((boxed as any)[RPC_MARSHAL](), 'hello');
        assert.equal((boxed as any).toJSON(), 'hello');
        assert.equal(extractTransferProtocolMeta(boxed)!.contentType, 'text/plain');
    });

    it('extract works on functions and rejects primitives', () => {
        const fn = function () { };
        assignTransferProtocolMeta(fn, { code: 302 });
        assert.equal(extractTransferProtocolMeta(fn)!.status, 30200);
        assert.equal(extractTransferProtocolMeta(undefined), undefined);
        assert.equal(extractTransferProtocolMeta(1 as any), undefined);
    });

    it('withTransferProtocolMeta is an alias', () => {
        assert.equal(withTransferProtocolMeta, assignTransferProtocolMeta);
    });
});

describe('TPM decorators', () => {
    it('@TPM puts meta on the class prototype so instances inherit it', () => {
        @TPM({ code: 201, contentType: 'application/x-foo' })
        class Created { }

        assert.deepEqual(extractTransferProtocolMeta(Created.prototype), {
            code: 201, status: 20100, contentType: 'application/x-foo',
        });
        assert.equal(extractTransferProtocolMeta(new Created())!.code, 201);
    });

    it('transferProtocolMetaDecorated decorates instances directly', () => {
        const obj = {};
        transferProtocolMetaDecorated({ code: 418 }, obj);
        assert.equal(extractTransferProtocolMeta(obj)!.status, 41800);
    });

    it('MixTPM creates a named subclass carrying the meta without touching the base', () => {
        class Base { x = 1; }
        const Mixed = MixTPM({ code: 202, headers: { 'x-a': 'b' } }, Base);

        assert.notEqual(Mixed, Base);
        assert.ok(new Mixed() instanceof Base);
        assert.match(Mixed.name, /^BaseWithTPM-[A-Za-z0-9_-]+$/);
        assert.equal(extractTransferProtocolMeta(new Mixed())!.code, 202);
        assert.equal(extractTransferProtocolMeta(Base.prototype), undefined);

        const Same = MixTPM({ code: 202, headers: { 'x-a': 'b' } }, Base);
        assert.equal(Same.name, Mixed.name, 'name is a stable hash of the meta');
        const Other = MixTPM({ code: 203 }, Base);
        assert.notEqual(Other.name, Mixed.name);
    });

    it('RawString and RawBuffer opt out of envelopes and pose as String/Buffer', () => {
        assert.equal(RawString.name, 'String');
        assert.equal(RawBuffer.name, 'Buffer');

        const s = new RawString('abc');
        assert.equal(`${s}`, 'abc');
        assert.deepEqual(extractTransferProtocolMeta(s), { envelope: null, contentType: 'text/plain; charset=utf-8' });

        assert.deepEqual(extractTransferProtocolMeta(RawBuffer.prototype), {
            envelope: null, contentType: 'application/octet-stream',
        });
    });

    it('meta symbol is exported for custom getters', () => {
        class Custom {
            get [RPC_TRANSFER_PROTOCOL_META_SYMBOL]() {
                return { code: 409, envelope: RPCEnvelope };
            }
        }
        assert.equal(extractTransferProtocolMeta(new Custom())!.code, 409);
    });
});
