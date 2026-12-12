import 'reflect-metadata';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import * as rpc from '@civkit/rpc';
import {
    ApplicationError, StatusCode, APPLICATION_ERROR,
    ParamValidationError, ResourceNotFoundError, InternalServerError, RPCMethodNotFoundError,
    AuthenticationFailedError,
    COERCIBLE_OPTIONS_SYMBOL,
    RPC_MARSHAL,
    extractTransferProtocolMeta,
} from '@civkit/rpc';

describe('StatusCode decorator', () => {
    it('derives a 3-digit protocol code from a 5-digit status', () => {
        @StatusCode(42999)
        class Custom extends ApplicationError { }

        const e = new Custom('m');
        assert.equal(e.status, 42999);
        assert.equal(e.code, 429);
        assert.equal(Custom.prototype.status, 42999);
        assert.equal(Custom.prototype.code, 429);
    });

    it('uses a small status as-is for the code', () => {
        @StatusCode(404)
        class Small extends ApplicationError { }

        const e = new Small();
        assert.equal(e.status, 404);
        assert.equal(e.code, 404);
    });

    it('registers code/status props with defaults for coercion and docs', () => {
        const opts = (ResourceNotFoundError as any)[COERCIBLE_OPTIONS_SYMBOL];
        assert.equal(opts.code.default, 404);
        assert.equal(opts.status.default, 40401);
        assert.equal(opts.code.type, Number);
    });

    it('registers the class name as the default of the name prop', () => {
        const opts = (ResourceNotFoundError as any)[COERCIBLE_OPTIONS_SYMBOL];
        assert.equal(opts.name.default, 'ResourceNotFoundError');
    });
});

describe('ApplicationError', () => {
    const origEnv = process.env.NODE_ENV;
    afterEach(() => {
        if (origEnv === undefined) {
            delete process.env.NODE_ENV;
        } else {
            process.env.NODE_ENV = origEnv;
        }
    });

    it('defaults: status 50000, code 500, message = status, name = class name', () => {
        const e = new ApplicationError();
        assert.ok(e instanceof Error);
        assert.equal(e.status, 50000);
        assert.equal(e.code, 500);
        assert.equal(e.name, 'ApplicationError');
        assert.equal(e.message, '50000');
        assert.equal(e.readableMessage, 'ApplicationError: 50000');
    });

    it('accepts a string message', () => {
        const e = new ResourceNotFoundError('gone');
        assert.equal(e.message, 'gone');
        assert.equal(e.readableMessage, 'ResourceNotFoundError: gone');
        assert.equal(e.toString(), 'ResourceNotFoundError: 40401; gone');
    });

    it('accepts a detail object and exposes extra keys via detail', () => {
        const e = new ResourceNotFoundError({ message: 'nope', id: 3 });
        assert.equal(e.message, 'nope');
        assert.equal(e.id, 3);
        assert.deepEqual(e.detail, { id: 3 });
    });

    it('uses readableMessage from detail with the name prefix', () => {
        const e = new ResourceNotFoundError({ message: 'm', readableMessage: 'friendly' });
        assert.equal(e.readableMessage, 'ResourceNotFoundError: friendly');
    });

    it('recomputes code when an own status is passed in detail', () => {
        const e = new ApplicationError({ status: 40302 });
        assert.equal(e.status, 40302);
        assert.equal(e.code, 403);
    });

    it('wraps an Error detail as cause and chains stacks', () => {
        const cause = new Error('root cause');
        const e = new InternalServerError(cause);
        assert.equal(e.cause, cause);
        assert.equal(e.error, cause);
        assert.equal(e.err, cause);
        assert.match(e.stack, /Which was derived from:/);
        assert.ok(e.stack.includes('root cause'));

        const other = new Error('other');
        e.error = other;
        assert.equal(e.cause, other);
        e.err = undefined;
        assert.equal(e.cause, undefined);
    });

    it('toObject/toJSON omit stack outside dev', () => {
        process.env.NODE_ENV = 'production';
        const e = new AuthenticationFailedError({ message: 'bad token', uid: 'u1' });
        const o = e.toObject();
        assert.deepEqual(o, {
            uid: 'u1',
            code: 401,
            name: 'AuthenticationFailedError',
            status: 40102,
            message: 'bad token',
            readableMessage: 'AuthenticationFailedError: bad token',
        });
        assert.deepEqual(JSON.parse(JSON.stringify(e)), o);
    });

    it('toObject includes stack in dev', () => {
        process.env.NODE_ENV = 'development';
        const e = new AuthenticationFailedError('x');
        assert.equal(typeof e.toObject().stack, 'string');
    });

    it('exposes transfer protocol meta from its status', () => {
        const e = new ResourceNotFoundError('x');
        assert.deepEqual(extractTransferProtocolMeta(e), {
            code: 404, status: 40401, contentType: 'application/json',
        });
    });

    it('[RPC_MARSHAL] exports a plain object with data: null and carries the TPM', () => {
        process.env.NODE_ENV = 'production';
        const e = new ResourceNotFoundError({ message: 'm' });
        const out = (e as any)[RPC_MARSHAL]();
        assert.equal(out.data, null);
        assert.equal(out.code, 404);
        assert.equal(out.status, 40401);
        assert.equal(out.message, 'm');
        assert.ok(!(out instanceof Error));
        assert.equal(extractTransferProtocolMeta(out)!.code, 404);
    });

    it('from(string) creates an instance of the subclass with a fixed stack', () => {
        const e = ResourceNotFoundError.from('boom');
        assert.ok(e instanceof ResourceNotFoundError);
        assert.equal(e.message, 'boom');
        assert.equal(e.code, 404);
        assert.equal(e.status, 40401);
        assert.equal(typeof e.stack, 'string');
    });

    it('from(object) coerces known and extra props', () => {
        const e = ResourceNotFoundError.from({ message: 'x', extra: 1 });
        assert.equal(e.message, 'x');
        assert.equal(e.extra, 1);
    });

    it('from() keeps the class name', () => {
        const e = ResourceNotFoundError.from('boom');
        assert.equal(e.name, 'ResourceNotFoundError');
    });

    it('from() derives code from a given status like the constructor does', () => {
        const e = ApplicationError.from({ message: 'x', status: 40001 });
        assert.equal(e.status, 40001);
        assert.equal(e.code, 400);
    });

    it('from() keeps an explicit code', () => {
        const e = ApplicationError.from({ message: 'x', status: 40001, code: 418 });
        assert.equal(e.code, 418);
        assert.equal(ResourceNotFoundError.from('x').code, 404);
    });
});

describe('ParamValidationError', () => {
    it('includes the path in readableMessage', () => {
        const e = new ParamValidationError({ path: 'a.b', message: 'bad value' });
        assert.equal(e.code, 400);
        assert.equal(e.status, APPLICATION_ERROR.PARAM_VALIDATION_ERROR);
        assert.equal(e.readableMessage, 'ParamValidationError(a.b): bad value');
    });

    it('prefers detail.readableMessage', () => {
        const e = new ParamValidationError({ path: 'q', readableMessage: 'friendly' });
        assert.equal(e.readableMessage, 'ParamValidationError(q): friendly');
    });

    it('accepts a string', () => {
        const e = new ParamValidationError('RPC name is required');
        assert.equal(e.message, 'RPC name is required');
        assert.equal(e.readableMessage, 'ParamValidationError(undefined): RPC name is required');
    });

    it('can be constructed without detail', () => {
        const e = new ParamValidationError();
        assert.equal(e.status, 40001);
    });
});

describe('built-in error classes', () => {
    const expected: Array<[string, number]> = [
        ['ParamValidationError', 40001],
        ['AuthenticationFailedError', 40102],
        ['AuthenticationRequiredError', 40103],
        ['ResourceNotFoundError', 40401],
        ['RPCMethodNotFoundError', 40402],
        ['RequestedEntityNotFoundError', 40403],
        ['ResourceMethodNotAllowedError', 40501],
        ['IncompatibleMethodError', 40502],
        ['TimeoutExpectingEventError', 40801],
        ['TimeoutExpectingTaskCompleteError', 40802],
        ['OperationNotAllowedError', 40301],
        ['SecurityInspectionRequiredError', 40303],
        ['AccountSuspendedError', 40304],
        ['AssertionFailureError', 42206],
        ['TooManyRequestsError', 42901],
        ['TooManyTriesError', 42902],
        ['ResourceIdConflictError', 40901],
        ['ResourcePolicyDenyError', 40902],
        ['DataCorruptionError', 42201],
        ['DataStreamBrokenError', 40003],
        ['UnexpectedMimeTypeError', 40004],
        ['DownstreamServiceError', 50002],
        ['ServerSubprocessError', 50003],
        ['InternalServerError', 50001],
        ['NotImplementedError', 50005],
        ['NoAppropriateX509CertificateError', 50102],
        ['IdentifierNamespaceOccupiedError', 42202],
        ['ExternalServiceFailureError', 42204],
        ['DownstreamServiceFailureError', 42205],
        ['SubmittedDataMalformedError', 42203],
        ['RequestPayloadTooLargeError', 41301],
        ['SandboxBuildNotFoundError', 50004],
        ['ResponseStreamClosedError', 50006],
        ['SSOSuperUserRequiredError', 40302],
    ];

    for (const [name, status] of expected) {
        it(`${name} has status ${status}`, () => {
            const Cls = (rpc as any)[name] as typeof ApplicationError;
            assert.equal(typeof Cls, 'function');
            const e = new Cls({ message: 'm' });
            assert.ok(e instanceof ApplicationError);
            assert.equal(e.name, name);
            assert.equal(e.status, status);
            assert.equal(e.code, Math.floor(status / 100));
        });
    }

    it('RPCMethodNotFoundError carries method detail', () => {
        const e = new RPCMethodNotFoundError({ message: 'x', method: 'foo' });
        assert.equal(e.method, 'foo');
        assert.equal(e.code, 404);
    });
});
