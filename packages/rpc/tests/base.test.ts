import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import {
    RPCHost, Dto, RPCParam, rpcExport, rpcExportDeep,
    RPCEnvelope, IntegrityEnvelope,
    RPC_CALL_ENVIRONMENT, RPC_MARSHAL,
    Coercible, Prop,
    ParamValidationError, ResourceNotFoundError,
    assignTransferProtocolMeta, extractTransferProtocolMeta, TPM,
    COERCIBLE_OPTIONS_SYMBOL,
} from '@civkit/rpc';

const marshal = <T>(v: T) => ({ [RPC_MARSHAL]: () => v });

describe('RPCHost', () => {
    it('sets and reads result meta', () => {
        class Host extends RPCHost { }
        const host = new Host();
        const result = { items: [] };
        assert.equal(host.setResultMeta(result, { total: 0 }), result);
        assert.deepEqual(host.getResultMeta(result), { total: 0 });
        assert.equal(host.getResultMeta({}), undefined);
    });
});

describe('Dto', () => {
    class Query extends Dto<{ ip: string; }> {
        @Prop({ required: true })
        q!: string;

        @Prop({ default: 10 })
        limit!: number;

        get env() {
            return this[RPC_CALL_ENVIRONMENT];
        }
    }

    it('RPCParam is an alias of Dto', () => {
        assert.equal(RPCParam, Dto);
    });

    it('coerces input like a Coercible', () => {
        const q = Query.from({ q: 'x', limit: '5' });
        assert.ok(q instanceof Query);
        assert.equal(q.q, 'x');
        assert.equal(q.limit, 5);
        assert.equal(Query.from({ q: 'y' }).limit, 10);
    });

    it('carries over the call environment when present as an own key', () => {
        const env = { ip: '127.0.0.1' };
        const q = Query.from({ q: 'x', [RPC_CALL_ENVIRONMENT]: env });
        assert.equal(q.env, env);

        const inherited = Object.create({ [RPC_CALL_ENVIRONMENT]: env });
        inherited.q = 'x';
        assert.equal(Query.from(inherited).env, undefined);
    });

    it('turns CoercionError into ParamValidationError with readable message', () => {
        assert.throws(() => Query.from({}), (err: any) => {
            assert.ok(err instanceof ParamValidationError);
            assert.equal(err.path, 'q');
            assert.equal(err.code, 400);
            assert.equal(err.readableMessage, 'ParamValidationError(q): Required but not provided.');
            return true;
        });
    });

    it('re-throws ApplicationErrors untouched', () => {
        class Strict extends Dto {
            @Prop({
                type: String,
                validate: () => { throw new ResourceNotFoundError('custom'); },
            })
            x?: string;
        }
        // The validator error is wrapped as the cause of a CoercionError, which is translated.
        assert.throws(() => Strict.from({ x: 'a' }), ParamValidationError);

        class Explodes extends Dto {
            static override from(input: object) {
                return super.from(input);
            }
            constructor() {
                super();
                throw new ResourceNotFoundError('in ctor');
            }
        }
        assert.throws(() => Explodes.from({}), (err: any) => err instanceof ResourceNotFoundError && err.message === 'in ctor');
    });

    it('re-throws other errors untouched', () => {
        class Explodes extends Dto {
            constructor() {
                super();
                throw new TypeError('plain');
            }
        }
        assert.throws(() => Explodes.from({}), TypeError);
    });
});

describe('rpcExport', () => {
    it('returns plain values as-is', async () => {
        const o = { a: 1 };
        assert.equal(await rpcExport(o), o);
        assert.equal(await rpcExport(1), 1);
        assert.equal(await rpcExport(null), null);
        assert.equal(await rpcExport(undefined), undefined);
    });

    it('follows RPC_MARSHAL chains, including async ones', async () => {
        assert.equal(await rpcExport(marshal(marshal(7))), 7);
        assert.deepEqual(await rpcExport({ [RPC_MARSHAL]: async () => ({ z: 1 }) }), { z: 1 });
    });

    it('gives up after 10 levels of marshaling', async () => {
        const loop: any = { [RPC_MARSHAL]: () => loop };
        await assert.rejects(rpcExport(loop), /Maximum rpc export stack depth reached/);
    });
});

describe('rpcExportDeep', () => {
    it('returns primitives and streams as-is', async () => {
        assert.equal(await rpcExportDeep('s'), 's');
        assert.equal(await rpcExportDeep(3), 3);
        const d = new Date();
        assert.equal(await rpcExportDeep(d), d);
        const stream = Readable.from([]);
        assert.equal(await rpcExportDeep(stream), stream);
    });

    it('marshals a top-level marshalable', async () => {
        assert.equal(await rpcExportDeep(marshal('x')), 'x');
    });

    it('marshals one level of plain array members', async () => {
        const out = await rpcExportDeep([marshal(1), 2, marshal([marshal(3)])]);
        assert.ok(Array.isArray(out));
        assert.equal(out[0], 1);
        assert.equal(out[1], 2);
        assert.equal(out[2].length, 1, 'only one level deep');
        assert.equal(typeof out[2][0][RPC_MARSHAL], 'function');
    });

    it('marshals one level of object members onto an object inheriting from the input', async () => {
        const input = { a: marshal(5), b: 2 };
        const out = await rpcExportDeep(input);
        assert.equal(out.a, 5);
        assert.equal(out.b, 2);
        assert.equal(Object.getPrototypeOf(out), input);
        assert.deepEqual(JSON.parse(JSON.stringify(out)), { a: 5, b: 2 });
    });

    it('marshals members of array subclasses by index', async () => {
        class MyArr extends Array { }
        const arr = MyArr.from([marshal('a'), marshal('b')]);
        const out = await rpcExportDeep(arr);
        assert.equal(out[0], 'a');
        assert.equal(out[1], 'b');
        assert.ok(!Object.hasOwn(out, 'undefined'));
    });
});

describe('RPCEnvelope', () => {
    const env = new RPCEnvelope();

    it('wrap() exports the data and defaults code to 200', async () => {
        const r = await env.wrap(marshal({ a: 1 }));
        assert.deepEqual(r, { tpm: { code: 200 }, output: { a: 1 } });
    });

    it('wrap() picks up TPM from the exported value or the original', async () => {
        const data = assignTransferProtocolMeta({ x: 1 }, { code: 201, headers: { a: 'b' } });
        const r = await env.wrap(data);
        assert.equal(r.tpm!.code, 201);
        assert.deepEqual(r.tpm!.headers, { a: 'b' });

        const outer = assignTransferProtocolMeta(marshal({ y: 1 }), { contentType: 'text/x' });
        const r2 = await env.wrap(outer);
        assert.equal(r2.tpm!.contentType, 'text/x');
        assert.deepEqual(r2.output, { y: 1 });
    });

    it('wrapError() defaults to 500 and uses error TPM', async () => {
        const plain = new Error('x');
        const r = await env.wrapError(plain);
        assert.equal(r.tpm!.code, 500);
        assert.equal(r.output, plain);

        const r2 = await env.wrapError(new ResourceNotFoundError('nf'));
        assert.equal(r2.tpm!.code, 404);
        assert.equal(r2.tpm!.status, 40401);
        assert.equal(r2.output.message, 'nf');
        assert.equal(r2.output.data, null);
    });

    it('describeWrap() is identity', () => {
        const opts = { name: 'x', returnType: String };
        assert.equal(env.describeWrap(opts), opts);
    });
});

describe('IntegrityEnvelope', () => {
    const env = new IntegrityEnvelope();

    it('wraps json-ish data into {code,status,data,meta}', async () => {
        const r = await env.wrap({ a: 1 }, { total: 1 });
        assert.deepEqual(r, {
            tpm: { code: 200, status: 20000, contentType: 'application/json' },
            output: { code: 200, status: 20000, data: { a: 1 }, meta: { total: 1 } },
        });
    });

    it('mirrors TPM code/status into the body', async () => {
        const data = assignTransferProtocolMeta({ a: 1 }, { code: 201 });
        const r = await env.wrap(data);
        assert.equal(r.tpm.code, 201);
        assert.equal(r.tpm.status, 20100);
        assert.equal((r.output as any).code, 201);
        assert.equal((r.output as any).status, 20100);
    });

    it('does not wrap streams, buffers or blobs', async () => {
        const stream = Readable.from(['a']);
        const rs = await env.wrap(stream);
        assert.equal(rs.output, stream);
        assert.equal(rs.tpm.contentType, undefined);

        const buf = Buffer.from('x');
        assert.equal((await env.wrap(buf)).output, buf);

        const blob = new Blob(['x']);
        assert.equal((await env.wrap(blob)).output, blob);

        const pipeLike = { pipe() { } };
        assert.equal((await env.wrap(pipeLike)).output, pipeLike);
    });

    it('wrapError() marshals an ApplicationError', async () => {
        const r = await env.wrapError(new ResourceNotFoundError({ message: 'nf', id: 1 }));
        assert.deepEqual(r.tpm, { code: 404, status: 40401, contentType: 'application/json' });
        assert.equal(r.output.code, 404);
        assert.equal(r.output.status, 40401);
        assert.equal(r.output.message, 'nf');
        assert.equal(r.output.id, 1);
    });

    it('wrapError() turns plain errors into a 500 body', async () => {
        const r = await env.wrapError(new Error('plain'));
        assert.deepEqual(r.tpm, { code: 500, status: 50000, contentType: 'application/json' });
        assert.deepEqual(r.output, { code: 500, status: 50000, message: 'plain', name: 'Error' });
    });

    it('wrapError() fills message for objects lacking code/status/message', async () => {
        const r = await env.wrapError({ reason: 'x' });
        assert.deepEqual(r.output, { code: 500, status: 50000, message: 'Unknown error', reason: 'x' });
    });

    it('wrapError() does not spread a thrown string into characters', async () => {
        const r = await env.wrapError('oops');
        assert.ok(!Object.hasOwn(r.output, '0'));
    });

    describe('describeWrap()', () => {
        class Foo extends Coercible {
            @Prop()
            a?: string;
        }
        class Meta extends Coercible {
            @Prop()
            total?: number;
        }

        it('wraps each return type into a named envelope class', () => {
            const d: any = env.describeWrap({ name: 'x', returnType: Foo, returnMetaType: Meta, desc: 'kept' });
            assert.equal(d.desc, 'kept');
            assert.ok(Array.isArray(d.returnType));
            const [Wrapped] = d.returnType as any[];
            assert.equal(Wrapped.name, 'IntegrityEnvelopeWrappedFooWithMetaMeta');
            assert.deepEqual(extractTransferProtocolMeta(Wrapped.prototype), {
                code: 200, status: 20000, contentType: 'application/json',
            });
            const props = Wrapped[COERCIBLE_OPTIONS_SYMBOL];
            assert.deepEqual(Object.keys(props).sort(), ['code', 'data', 'meta', 'status']);
            assert.equal(props.data.type, Foo);
            assert.equal(props.meta.type, Meta);
            assert.equal(props.code.partOf, 'IntegrityEnvelope');
        });

        it('inherits TPM of the wrapped type', () => {
            @TPM({ code: 201, headers: { x: 'y' } })
            class Created extends Coercible { }
            const d = env.describeWrap({ name: 'x', returnType: Created });
            const [Wrapped] = d.returnType as any[];
            assert.equal(extractTransferProtocolMeta(Wrapped.prototype)!.code, 201);
            assert.deepEqual(extractTransferProtocolMeta(Wrapped.prototype)!.headers, { x: 'y' });
        });

        it('keeps binary/stream return types unwrapped', () => {
            class MyStream extends Readable { }
            const d = env.describeWrap({ name: 'x', returnType: [Buffer, Readable, MyStream, Blob, Foo] });
            const types = d.returnType as any[];
            assert.equal(types[0], Buffer);
            assert.equal(types[1], Readable);
            assert.equal(types[2], MyStream);
            assert.equal(types[3], Blob);
            assert.equal(types[4].name, 'IntegrityEnvelopeWrappedFoo');
        });

        it('wraps returnArrayOf / returnDictOf into a single class', () => {
            const d: any = env.describeWrap({ name: 'x', returnArrayOf: [Foo, String], returnMetaType: [Meta, Foo] });
            assert.equal(d.returnArrayOf, undefined);
            const W = d.returnType as any;
            assert.equal(W.name, 'IntegrityEnvelopeWrappedFooAndStringWithMetaMetaAndFoo');
            assert.deepEqual(W[COERCIBLE_OPTIONS_SYMBOL].data.arrayOf, [Foo, String]);
            assert.equal(extractTransferProtocolMeta(W.prototype)!.status, 20000);

            const d2 = env.describeWrap({ name: 'x', returnDictOf: Foo });
            const W2 = d2.returnType as any;
            assert.equal(W2.name, 'IntegrityEnvelopeWrappedFoo');
            assert.equal(W2[COERCIBLE_OPTIONS_SYMBOL].data.dictOf, Foo);
        });
    });
});
