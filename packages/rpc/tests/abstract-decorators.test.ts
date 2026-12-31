import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { container } from 'tsyringe';

import {
    APPLICATION_ERROR, ApplicationError, extractTransferProtocolMeta, makeRPCKit, RPCHost, StatusCode, TPM,
} from '@civkit/rpc';
import type { AbstractThreadedServiceRegistry } from '@civkit/rpc/threaded';

describe('rpc decorators on abstract classes', () => {
    it('@TPM takes an abstract class: its subclasses carry the metadata', () => {
        @TPM({ code: 201, contentType: 'application/x-foo' })
        abstract class Created {
            abstract id(): string;
        }
        class CreatedPost extends Created {
            id() {
                return 'p';
            }
        }

        assert.equal(extractTransferProtocolMeta(new CreatedPost())!.code, 201);
    });

    it('@Method and @Param take methods of an abstract host', () => {
        const registry = new (makeRPCKit(container.createChildContainer()))();
        const { Method, Param } = registry.decorators();

        abstract class BaseHost extends RPCHost {
            @Method('abstract.echo')
            echo(@Param('text') text: string) {
                return `${this.prefix()}${text}`;
            }

            abstract prefix(): string;
        }

        assert.equal(registry.conf.get('abstract.echo')!.hostProto, BaseHost.prototype);
    });

    it('@RPCMethod, @Threaded and @MainThread take methods of an abstract host (typing)', () => {
        // Typed as the real decorators, so the compiler checks the same signatures; they register nothing.
        const RPCMethod: ReturnType<AbstractThreadedServiceRegistry['RPCMethod']> = () => undefined;
        const Threaded: ReturnType<AbstractThreadedServiceRegistry['Threaded']> = (_tgt, _name, desc) => desc;
        const MainThread: ReturnType<AbstractThreadedServiceRegistry['MainThread']> = (_tgt, _name, desc) => desc;

        abstract class BaseHost extends RPCHost {
            @RPCMethod
            a() {
                return this.prefix();
            }

            @Threaded
            b() {
                return this.prefix();
            }

            @MainThread
            c() {
                return this.prefix();
            }

            abstract prefix(): string;
        }
        assert.equal(typeof BaseHost.prototype.a, 'function');
    });

    it('rpc error codes on an abstract ApplicationError', () => {
        @StatusCode(APPLICATION_ERROR.OPERATION_NOT_ALLOWED)
        abstract class Forbidden extends ApplicationError { }
        class ReadOnlyError extends Forbidden { }

        assert.equal(new ReadOnlyError('no').code, 403);
    });
});
