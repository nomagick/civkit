import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { propertyInjectorFactory, DefineProperty, SetOnPrototype, Coercible, DIContainer } from '@civkit/fe';

class Clock { now = 1; }

function makeContainer() {
    const resolved: unknown[] = [];
    const instances = new Map<unknown, unknown>();
    const container: DIContainer = {
        resolve(token: any) {
            resolved.push(token);
            if (!instances.has(token)) {
                instances.set(token, typeof token === 'function' ? new token() : { token });
            }

            return instances.get(token) as any;
        },
    };

    return { container, resolved };
}

describe('propertyInjectorFactory', () => {
    it('resolves the declared property type by default and sets it on the prototype', () => {
        const { container, resolved } = makeContainer();
        const Inject = propertyInjectorFactory(container);

        class Dto extends Coercible {
            @Inject() clock!: Clock;
        }

        assert.deepEqual(resolved, [Clock]);
        assert.ok(new Dto().clock instanceof Clock);
        assert.equal(new Dto().clock, new Dto().clock);
        assert.equal(Object.hasOwn(new Dto(), 'clock'), false);
    });

    it('resolves an explicit token', () => {
        const { container } = makeContainer();
        const Inject = propertyInjectorFactory(container);
        const TOKEN = Symbol('cfg');

        class Dto {
            @Inject(TOKEN) cfg!: { token: symbol; };
        }

        assert.equal(new Dto().cfg.token, TOKEN);
    });
});

describe('DefineProperty / SetOnPrototype', () => {
    it('SetOnPrototype puts a writable, enumerable value on the prototype', () => {
        class A {
            @SetOnPrototype(5) n!: number;
        }

        const a = new A();
        assert.equal(a.n, 5);
        assert.deepEqual(Object.getOwnPropertyDescriptor(A.prototype, 'n'), {
            value: 5, enumerable: true, writable: true, configurable: true,
        });
    });

    it('DefineProperty rejects methods and accessors', () => {
        assert.throws(() => {
            class A {
                @DefineProperty({ value: 1 })
                m() { }
            }
            return A;
        }, /cannot be used on a method/);
    });
});
