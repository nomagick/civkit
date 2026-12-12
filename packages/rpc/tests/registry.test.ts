import 'reflect-metadata';
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { container } from 'tsyringe';

import {
    makeRPCKit, getParamNames, AbstractRPCRegistry,
    RPCHost, RPCReflection, RPCEnvelope, IntegrityEnvelope,
    RestParameters, Coercible, Prop, Dto,
    RPCMethodNotFoundError, ParamValidationError, ResourceNotFoundError,
    RPC_CALL_ENVIRONMENT, PICK_RPC_PARAM_DECORATION_META_KEY,
    RawString, assignTransferProtocolMeta, TPM,
} from '@civkit/rpc';

function makeRegistry() {
    const child = container.createChildContainer();
    const Kit = makeRPCKit(child);
    const registry = new Kit();
    const decorators = registry.decorators();

    return { registry, child, ...decorators };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('getParamNames', () => {
    it('extracts parameter names from functions, arrows and methods', () => {
        assert.deepEqual(getParamNames(function f(a: any, b: any) { return [a, b]; }), ['a', 'b']);
        assert.deepEqual(getParamNames((x: any, y: any) => [x, y]), ['x', 'y']);
        const obj = { m(first: any) { return first; } };
        assert.deepEqual(getParamNames(obj.m), ['first']);
        assert.deepEqual(getParamNames(() => 1), []);
    });

    it('strips default values and comments', () => {
        // eslint-disable-next-line no-new-func
        const fn = new Function('a = 1, /* skipped */ b, c = "x"', 'return a;');
        assert.deepEqual(getParamNames(fn), ['a', 'b', 'c']);
    });

    it('keeps rest parameter markers', () => {
        // eslint-disable-next-line no-new-func
        const fn = new Function('a, ...rest', 'return a;');
        assert.deepEqual(getParamNames(fn), ['a', '...rest']);
    });
});

describe('makeRPCKit', () => {
    it('creates a registry class bound to the given container', () => {
        const child = container.createChildContainer();
        const Kit = makeRPCKit(child);
        const r = new Kit();
        assert.ok(r instanceof AbstractRPCRegistry);
        assert.equal(r.container, child);
        assert.equal((Kit as any).envelope, RPCEnvelope);
    });

    it('decorators() exposes Method/RPCMethod/Param/Ctx/RPCReflect', () => {
        const { registry, ...d } = makeRegistry();
        assert.ok(registry);
        for (const k of ['Method', 'RPCMethod', 'Param', 'Ctx', 'RPCReflect']) {
            assert.equal(typeof (d as any)[k], 'function', k);
        }
    });
});

describe('registration', () => {
    it('registers under the method name by default and prepares on the next tick', async () => {
        const { registry, Method } = makeRegistry();
        class Host extends RPCHost {
            @Method()
            hello() {
                return 'hi';
            }
        }

        const conf = registry.conf.get('hello')!;
        assert.ok(conf);
        assert.equal(conf.hostProto, Host.prototype);
        assert.equal(conf.nameOnProto, 'hello');
        assert.equal(conf._func, undefined, 'not prepared within the registering tick');
        await tick();
        assert.equal(conf._func, Host.prototype.hello);
        assert.ok(conf.host instanceof Host);
        assert.equal(registry.host('hello'), conf.host);
    });

    it('accepts a string name and name aliases', async () => {
        const { registry, Method, RPCMethod } = makeRegistry();
        class Host extends RPCHost {
            @Method('greet')
            a() {
                return 'a';
            }

            @RPCMethod({ name: ['b1', 'b2'] })
            b() {
                return 'b';
            }
        }
        assert.ok(Host);
        await registry.serviceReady();
        assert.deepEqual([...registry.conf.keys()].sort(), ['b1', 'b2', 'greet']);
        assert.equal(registry.conf.get('b1'), registry.conf.get('b2'));
        assert.equal(await registry.exec('b2', {}), 'b');
        assert.equal(await registry.exec('greet', {}), 'a');
    });

    it('rejects duplicated names', () => {
        const { Method } = makeRegistry();
        assert.throws(() => {
            class Host extends RPCHost {
                @Method('dup')
                a() { }

                @Method('dup')
                b() { }
            }
            assert.ok(Host);
        }, /Duplicated RPC: dup/);
    });

    it('rejects non-method targets', () => {
        const { Method } = makeRegistry();
        assert.throws(() => {
            class Host extends RPCHost {
                @(Method() as any)
                get x() {
                    return 1;
                }
            }
            assert.ok(Host);
        }, /Method decorator can only be used on simple method/);
    });

    it('register() validates its input', () => {
        const { registry } = makeRegistry();
        assert.throws(() => registry.register({ name: 'x' }), /could not find api function/);
        assert.throws(
            () => registry.register({ name: 'x', hostProto: { y: 1 }, nameOnProto: 'y' }),
            /found non-function entity/
        );
        assert.throws(
            () => registry.register({ name: '', method() { }, hostProto: RPCHost.prototype }),
            ParamValidationError
        );
    });

    it('prepares synchronously once the registry is ready', async () => {
        const { registry, Method } = makeRegistry();
        await registry.serviceReady();
        class Late extends RPCHost {
            @Method()
            late() {
                return 1;
            }
        }
        assert.equal(registry.conf.get('late')!._func, Late.prototype.late);
        assert.equal(registry.prepare(registry.conf.get('late')!), Late.prototype.late, 'prepare is idempotent');
        assert.throws(() => registry.prepare(undefined as any), /RPCOptions required/);
    });

    it('dump() lists [name, func, conf] and resolves hosts through the container', async () => {
        const { registry, Method } = makeRegistry();
        class Host extends RPCHost {
            @Method()
            a() { }

            @Method()
            b() { }
        }
        await registry.serviceReady();
        const dumped = registry.dump();
        assert.deepEqual(dumped.map(([k]) => k), ['a', 'b']);
        assert.equal(dumped[0][1], Host.prototype.a);
        assert.equal(dumped[1][2], registry.conf.get('b'));
    });

    it('records design types, param names and return type', async () => {
        const { registry, Method } = makeRegistry();
        class Host extends RPCHost {
            @Method({ desc: 'docs' })
            async calc(x: number, label: string): Promise<string> {
                return `${label}${x}`;
            }
        }
        assert.ok(Host);
        const conf = registry.conf.get('calc')!;
        assert.deepEqual(conf.paramTypes, [Number, String]);
        assert.deepEqual(conf.paramNames, ['x', 'label']);
        assert.equal(conf.returnType, Promise);
        assert.equal(conf.desc, 'docs');
    });

    it('drops the trailing rest parameter from names and types', () => {
        const { registry, Method } = makeRegistry();
        class Host extends RPCHost {
            @Method()
            variadic(first: string, ...rest: any[]) {
                return [first, rest];
            }
        }
        assert.ok(Host);
        const conf = registry.conf.get('variadic')!;
        assert.deepEqual(conf.paramNames, ['first']);
        assert.deepEqual(conf.paramTypes, [String]);
    });

    it('Param decorators store per-method param metadata on the prototype', () => {
        const { Method, Param } = makeRegistry();
        class Host extends RPCHost {
            @Method()
            m(@Param('a') _a: string, @Param({ path: 'b', required: true }) _b: number) { }
        }
        const meta = Reflect.getMetadata(PICK_RPC_PARAM_DECORATION_META_KEY, Host.prototype);
        assert.equal(meta.m[0].path, 'a');
        assert.equal(meta.m[0].type, String);
        assert.equal(meta.m[1].path, 'b');
        assert.equal(meta.m[1].type, Number);
        assert.equal(meta.m[1].required, true);
    });
});

describe('exec(): parameter fitting', () => {
    const { registry, Method, Param, Ctx, RPCReflect } = makeRegistry();

    enum Color {
        RED = 'red',
        BLUE = 'blue',
    }

    class Payload extends Coercible {
        @Prop({ required: true })
        name!: string;

        @Prop({ default: 1 })
        count!: number;
    }

    class Auth extends Dto<{ token: string; }> {
        token?: string;

        static override from(input: any) {
            const r = super.from(input) as Auth;
            r.token = input[RPC_CALL_ENVIRONMENT]?.token;
            return r;
        }
    }

    const seen: any = {};

    class Host extends RPCHost {
        @Method()
        typed(@Param('n') n: number, @Param('flag') flag: boolean, @Param('when') when: Date) {
            return { n, flag, when };
        }

        @Method()
        required(@Param('id', { required: true }) id: string) {
            return id;
        }

        @Method()
        optional(@Param('n', { type: Number, required: false, validate: (x: number) => x > 0 }) n?: number) {
            return n;
        }

        @Method()
        withDefault(@Param('n', { default: 7 }) n: number) {
            return n;
        }

        @Method()
        enumParam(@Param('color', { type: Color }) color: Color) {
            return color;
        }

        @Method()
        arrayParam(@Param('ids', { arrayOf: Number }) ids: number[]) {
            return ids;
        }

        @Method()
        coercibleParam(payload: Payload) {
            return payload;
        }

        @Method()
        undecoratedPrimitive(x: string) {
            return x;
        }

        @Method()
        context(@Ctx() ctx: any, @RPCReflect() reflect: RPCReflection, auth: Auth) {
            seen.ctx = ctx;
            seen.reflect = reflect;
            seen.auth = auth;
            return 'ok';
        }

        @Method()
        rest(@Param('a') a: string, rest: RestParameters) {
            return { a, rest };
        }

        @Method()
        multiSource(@Param('primary') @Param('fallback') v: string) {
            return v;
        }

        @Method()
        softMulti(
            @Param('a', { required: false, type: Number, validate: Number.isFinite })
            @Param('b', { required: false, type: Number, validate: Number.isFinite })
            v: number
        ) {
            return v;
        }
    }

    before(async () => {
        await registry.serviceReady();
    });

    it('coerces primitives by design type', async () => {
        const r = await registry.exec('typed', { n: '42', flag: 'true', when: '2020-01-01T00:00:00Z' });
        assert.equal(r.n, 42);
        assert.equal(r.flag, true);
        assert.ok(r.when instanceof Date);
        assert.equal(r.when.toISOString(), '2020-01-01T00:00:00.000Z');
    });

    it('throws ParamValidationError on bad or missing input', async () => {
        await assert.rejects(registry.exec('typed', { flag: 'maybe' }), ParamValidationError);
        // Number follows Number() semantics in @civkit/core: non-numeric input yields NaN, not an error.
        assert.ok(Number.isNaN((await registry.exec('typed', { n: 'not-a-number' })).n));
        await assert.rejects(registry.exec('required', {}), (err: any) => {
            assert.ok(err instanceof ParamValidationError);
            assert.equal(err.path, 'id');
            assert.match(err.readableMessage, /Required but not provided/);
            return true;
        });
    });

    it('required: false swallows coercion errors into undefined', async () => {
        assert.equal(await registry.exec('optional', { n: '3' }), 3);
        assert.equal(await registry.exec('optional', { n: '-1' }), undefined);
        assert.equal(await registry.exec('optional', { n: 'abc' }), undefined);
        assert.equal(await registry.exec('optional', {}), undefined);
    });

    it('applies defaults', async () => {
        assert.equal(await registry.exec('withDefault', {}), 7);
        assert.equal(await registry.exec('withDefault', { n: 1 }), 1);
    });

    it('validates enums', async () => {
        assert.equal(await registry.exec('enumParam', { color: 'red' }), 'red');
        await assert.rejects(registry.exec('enumParam', { color: 'green' }), ParamValidationError);
    });

    it('coerces arrays', async () => {
        assert.deepEqual(await registry.exec('arrayParam', { ids: ['1', 2] }), [1, 2]);
    });

    it('casts undecorated Coercible params from the whole input', async () => {
        const r = await registry.exec('coercibleParam', { name: 'n' });
        assert.ok(r instanceof Payload);
        assert.equal(r.name, 'n');
        assert.equal(r.count, 1);
        await assert.rejects(registry.exec('coercibleParam', {}), ParamValidationError);
    });

    it('leaves undecorated primitive params undefined', async () => {
        assert.equal(await registry.exec('undecoratedPrimitive', { x: 'value' }), undefined);
    });

    it('injects env via @Ctx, reflection via @RPCReflect, and env-aware Dtos', async () => {
        const env = { token: 't0k' };
        const ac = new AbortController();
        assert.equal(await registry.exec('context', { q: 1 }, env, ac.signal), 'ok');
        assert.equal(seen.ctx, env);
        assert.equal(seen.reflect.name, 'context');
        assert.equal(seen.reflect.registry, registry);
        assert.deepEqual(seen.reflect.input, { q: 1 });
        assert.equal(seen.reflect.env, env);
        assert.equal(seen.reflect.signal, ac.signal);
        assert.equal(seen.reflect.conf, registry.conf.get('context'));
        assert.ok(seen.auth instanceof Auth);
        assert.equal(seen.auth.token, 't0k');
    });

    it('provides an AbortSignal even when none is passed', async () => {
        await registry.exec('context', {});
        assert.ok(seen.reflect.signal instanceof AbortSignal);
        assert.equal(seen.reflect.signal.aborted, false);
    });

    it('rejects right away when the signal is already aborted', async () => {
        const ac = new AbortController();
        ac.abort(new Error('cancelled'));
        await assert.rejects(registry.exec('context', {}, {}, ac.signal), /cancelled/);
    });

    it('collects unconsumed input keys into RestParameters', async () => {
        const r = await registry.exec('rest', { a: 'x', b: 2, c: { d: 1 } });
        assert.equal(r.a, 'x');
        assert.ok(r.rest instanceof RestParameters);
        assert.equal(r.rest.b, 2);
        assert.deepEqual(r.rest.c, { d: 1 });
        assert.equal(r.rest.a, undefined);
    });

    it('with several @Param on one argument the outermost decorator wins when both are present', async () => {
        assert.equal(await registry.exec('multiSource', { primary: 'p', fallback: 'f' }), 'p');
        assert.equal(await registry.exec('multiSource', { fallback: 'f' }), 'f');
        assert.equal(await registry.exec('multiSource', { primary: 'p' }), 'p');
    });

    it('with several optional @Param, invalid sources are skipped', async () => {
        assert.equal(await registry.exec('softMulti', { a: 'x', b: '2' }), 2);
        assert.equal(await registry.exec('softMulti', { a: '1', b: 'x' }), 1);
        assert.equal(await registry.exec('softMulti', {}), undefined);
    });

    it('fitInputToArgs() throws for unknown methods', () => {
        assert.throws(() => registry.fitInputToArgs('nope', {}), /Unknown method: nope/);
    });

    it('host() throws RPCMethodNotFoundError for unknown methods', () => {
        assert.throws(() => registry.host('nope'), RPCMethodNotFoundError);
        assert.ok(registry.host('typed') instanceof Host);
    });

    it('exec() of an unknown method rejects with RPCMethodNotFoundError', async () => {
        await assert.rejects(registry.exec('nope', {}), RPCMethodNotFoundError);
    });

    it('exec() of a registered but not yet prepared method rejects with RPCMethodNotFoundError', async () => {
        const fresh = makeRegistry();
        class H extends RPCHost {
            @fresh.Method()
            soon() {
                return 1;
            }
        }
        assert.ok(H);
        await assert.rejects(fresh.registry.exec('soon', {}), RPCMethodNotFoundError);
        await tick();
        assert.equal(await fresh.registry.exec('soon', {}), 1);
    });
});

describe('exec(): results and hooks', () => {
    const { registry, Method, RPCReflect } = makeRegistry();
    const log: string[] = [];

    class Host extends RPCHost {
        value = 'host-value';

        @Method()
        syncValue() {
            return this.value;
        }

        @Method()
        async asyncValue() {
            return this.value;
        }

        @Method()
        syncThrow() {
            throw new ResourceNotFoundError('sync');
        }

        @Method()
        async asyncThrow() {
            throw new ResourceNotFoundError('async');
        }

        @Method()
        async hooked(@RPCReflect() r: RPCReflection) {
            r.then((v) => { log.push(`then1:${v}`); });
            r.then((v) => { log.push(`then2:${v}`); });
            r.finally((v) => { log.push(`finally:${v}`); });
            r.catch(() => { log.push('catch'); });
            return 'v';
        }

        @Method()
        syncHooked(@RPCReflect() r: RPCReflection) {
            r.then((v) => { log.push(`then:${v}`); });
            r.catch(() => { log.push('catch'); });
            return 's';
        }

        @Method()
        async hookedThrow(@RPCReflect() r: RPCReflection) {
            r.then(() => { log.push('then'); }, (err) => { log.push(`thenReject:${err.message}`); });
            r.catch((err, returned) => { log.push(`catch:${err.message}:${returned}`); });
            r.finally((returned) => { log.push(`finally:${returned}`); });
            throw new Error('boom');
        }

        @Method()
        syncHookedThrow(@RPCReflect() r: RPCReflection) {
            r.catch((err) => { log.push(`catch:${err.message}`); });
            throw new Error('sync boom');
        }

        @Method()
        async earlyReturn(@RPCReflect() r: RPCReflection) {
            r.return('early');
            return 'late';
        }

        @Method()
        async salvaged(@RPCReflect() r: RPCReflection) {
            r.return('salvage');
            throw new Error('after salvage');
        }

        @Method()
        async recovered(@RPCReflect() r: RPCReflection) {
            r.catch(() => {
                r.return('recovered');
            });
            throw new Error('to be recovered');
        }

        @Method()
        thenable() {
            return { then: (resolve: (v: any) => void) => resolve('from-thenable') };
        }
    }

    before(async () => {
        await registry.serviceReady();
    });

    it('calls the method with the host instance as this', async () => {
        assert.equal(await registry.exec('syncValue', {}), 'host-value');
        assert.equal(await registry.exec('asyncValue', {}), 'host-value');
        assert.ok(registry.host('syncValue') instanceof Host);
    });

    it('rejects for sync throws and async rejections', async () => {
        await assert.rejects(registry.exec('syncThrow', {}), /sync/);
        await assert.rejects(registry.exec('asyncThrow', {}), /async/);
    });

    it('supports thenables', async () => {
        assert.equal(await registry.exec('thenable', {}), 'from-thenable');
    });

    it('runs then/finally hooks in reverse registration order after success, and no catch hooks', async () => {
        log.length = 0;
        assert.equal(await registry.exec('hooked', {}), 'v');
        await tick();
        assert.deepEqual(log, ['finally:v', 'then2:v', 'then1:v']);
    });

    it('runs then hooks for sync methods', async () => {
        log.length = 0;
        assert.equal(await registry.exec('syncHooked', {}), 's');
        await tick();
        assert.deepEqual(log, ['then:s']);
    });

    it('runs catch hooks (incl. then-rejectors and finally) before rejecting', async () => {
        log.length = 0;
        await assert.rejects(registry.exec('hookedThrow', {}), /boom/);
        assert.deepEqual(log, ['finally:undefined', 'catch:boom:undefined', 'thenReject:boom']);
    });

    it('runs catch hooks for sync throws', async () => {
        log.length = 0;
        await assert.rejects(registry.exec('syncHookedThrow', {}), /sync boom/);
        assert.deepEqual(log, ['catch:sync boom']);
    });

    it('reflect.return() settles the call early with its value', async () => {
        assert.equal(await registry.exec('earlyReturn', {}), 'early');
    });

    it('a value returned via reflect.return() wins over a later throw', async () => {
        assert.equal(await registry.exec('salvaged', {}), 'salvage');
    });

    it('catch hooks may recover the call via reflect.return()', async () => {
        assert.equal(await registry.exec('recovered', {}), 'recovered');
    });
});

describe('call(): envelopes', () => {
    const { registry, child, Method, Param, Ctx, RPCReflect } = makeRegistry();

    @TPM({ envelope: null })
    class NoEnvelope {
        constructor(public v: number) { }
    }

    class Host extends RPCHost {
        @Method()
        plain() {
            return { a: 1 };
        }

        @Method()
        withMeta(@RPCReflect() _r: RPCReflection) {
            return this.setResultMeta({ list: [1] }, { total: 1 });
        }

        @Method({ envelope: IntegrityEnvelope })
        integrity() {
            return { b: 2 };
        }

        @Method({ envelope: null })
        nullEnvelope() {
            return { c: 3 };
        }

        @Method({ envelope: IntegrityEnvelope })
        raw() {
            return new RawString('raw text');
        }

        @Method({ envelope: IntegrityEnvelope })
        noEnvelopeResult() {
            return new NoEnvelope(1);
        }

        @Method({ envelope: IntegrityEnvelope })
        envelopeFromResult() {
            return assignTransferProtocolMeta({ d: 4 }, { envelope: RPCEnvelope, code: 202 });
        }

        @Method()
        fails() {
            throw new ResourceNotFoundError('missing');
        }

        @Method({ envelope: IntegrityEnvelope })
        failsIntegrity() {
            throw new ResourceNotFoundError('missing');
        }
    }

    before(async () => {
        assert.ok(Host);
        await registry.serviceReady();
    });

    it('wraps results with the registry default envelope', async () => {
        const r = await registry.call('plain', {});
        assert.deepEqual(r, { tpm: { code: 200 }, output: { a: 1 }, succ: true });
        assert.ok(child.isRegistered(RPCEnvelope), 'envelope instance is cached in the container');
    });

    it('uses per-method envelopes and passes result meta', async () => {
        const r = await registry.call('integrity', {});
        assert.equal(r.succ, true);
        assert.deepEqual(r.output, { code: 200, status: 20000, data: { b: 2 }, meta: undefined });

        const fresh = makeRegistry();
        class IntegrityKit extends (makeRPCKit(fresh.child)) {
            static envelope = IntegrityEnvelope;
        }
        const reg2 = new IntegrityKit();
        class H2 extends RPCHost {
            @reg2.Method()
            listing() {
                return this.setResultMeta([1, 2], { total: 2 });
            }
        }
        assert.ok(H2);
        await reg2.serviceReady();
        const r2 = await reg2.call('listing', {});
        assert.deepEqual(r2.output.meta, { total: 2 });
        assert.deepEqual([...r2.output.data], [1, 2]);
    });

    it('envelope: null on the method means the plain RPCEnvelope', async () => {
        const r = await registry.call('nullEnvelope', {});
        assert.deepEqual(r.output, { c: 3 });
    });

    it('result TPM envelope overrides the method envelope', async () => {
        const raw = await registry.call('raw', {});
        assert.equal(`${raw.output}`, 'raw text');
        assert.equal(raw.tpm!.contentType, 'text/plain; charset=utf-8');

        const ne = await registry.call('noEnvelopeResult', {});
        assert.ok(ne.output instanceof NoEnvelope);

        const fr = await registry.call('envelopeFromResult', {});
        assert.equal(fr.output.d, 4);
        assert.equal(fr.output.data, undefined, 'not wrapped by IntegrityEnvelope');
        assert.equal(fr.tpm!.code, 202);
    });

    it('overrideEnvelopeClass beats everything', async () => {
        const r = await registry.call('raw', {}, { overrideEnvelopeClass: IntegrityEnvelope });
        assert.equal((r.output as any).code, 200);
        assert.equal(`${(r.output as any).data}`, 'raw text');
    });

    it('wraps errors with succ: false and keeps the original error', async () => {
        const r = await registry.call('fails', {});
        assert.equal(r.succ, false);
        assert.ok(r.err instanceof ResourceNotFoundError);
        assert.equal(r.tpm!.code, 404);
        assert.equal(r.output.message, 'missing');

        const r2 = await registry.call('failsIntegrity', {});
        assert.equal(r2.succ, false);
        assert.equal(r2.tpm!.status, 40401);
        assert.equal(r2.output.status, 40401);
    });

    it('wraps param validation errors as 400', async () => {
        class P extends RPCHost {
            @Method()
            needsId(@Param('id', { required: true }) id: string) {
                return id;
            }
        }
        assert.ok(P);
        const r = await registry.call('needsId', {});
        assert.equal(r.succ, false);
        assert.ok(r.err instanceof ParamValidationError);
        assert.equal(r.tpm!.code, 400);
    });

    it('passes env and signal through to the method', async () => {
        const seen: any[] = [];
        class E extends RPCHost {
            @Method()
            envAware(@Ctx() ctx: any, @RPCReflect() r: RPCReflection) {
                seen.push(ctx, r.signal);
                return 1;
            }
        }
        assert.ok(E);
        const ac = new AbortController();
        const env = { e: 1 };
        await registry.call('envAware', {}, { env, signal: ac.signal });
        assert.equal(seen[0], env);
        assert.equal(seen[1], ac.signal);
    });
});
