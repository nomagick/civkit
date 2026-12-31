import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Also, AutoConstructor, autoConstruct, Coercible, Prop } from '@civkit/core/coercible';
import { ApplicationError, StatusCode } from '@civkit/core/errors';
import { runOnce } from '@civkit/core/decorators';
import type { AbstractFinalizerService } from '@civkit/core/finalizer';

describe('decorators on abstract classes', () => {
    it('@Also and @Prop: an abstract Coercible base carries options its subclasses coerce with', () => {
        @Also({ dictOf: Number })
        abstract class BaseDto extends Coercible {
            @Prop({ required: true })
            name!: string;

            abstract label(): string;
        }

        class Dto extends BaseDto {
            label() {
                return `${this.name}!`;
            }
        }

        const dto = Dto.from({ name: 'n', a: '1', b: '2' }) as Dto & Record<string, unknown>;
        assert.equal(dto.label(), 'n!');
        assert.equal(dto.a, 1);
        assert.equal(dto.b, 2);
    });

    it('@AutoConstructor marks a static of an abstract class, used for its subclasses', () => {
        abstract class Shape {
            constructor(public input: unknown) { }

            abstract area(): number;

            @AutoConstructor
            static make(this: new (input: unknown) => Shape, input: unknown) {
                return new this(input);
            }
        }
        class Unit extends Shape {
            area() {
                return 1;
            }
        }

        const made = autoConstruct(Unit, 'x');
        assert.ok(made instanceof Unit);
        assert.equal(made.input, 'x');
    });

    it('@StatusCode takes an abstract ApplicationError', () => {
        @StatusCode(40901)
        abstract class ConflictError extends ApplicationError {
            abstract readonly what: string;
        }
        class VersionConflictError extends ConflictError {
            readonly what = 'version';
        }

        const err = new VersionConflictError('stale');
        assert.equal(err.status, 40901);
        assert.equal(err.code, 409);
        assert.equal(err.what, 'version');
    });

    it('method decorators take abstract classes', () => {
        abstract class Base {
            calls = 0;

            @runOnce()
            init() {
                return ++this.calls;
            }

            abstract name(): string;
        }
        class Impl extends Base {
            name() {
                return 'impl';
            }
        }

        const impl = new Impl();
        assert.equal(impl.init(), 1);
        assert.equal(impl.init(), 1);
    });

    it('@Finalizer takes a method of an abstract class (typing)', () => {
        // Typed as the real decorator, so the compiler checks the same signature; it registers nothing.
        const Finalizer: ReturnType<AbstractFinalizerService['Finalizer']> = () => undefined;

        abstract class Base {
            @Finalizer
            cleanup() {
                return this.name();
            }

            abstract name(): string;
        }
        assert.equal(typeof Base.prototype.cleanup, 'function');
    });
});
