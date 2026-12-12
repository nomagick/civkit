import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    isConstructor, NATIVE_CLASS_PROTOTYPES, chainEntries, chainEntriesSimple, chainEntriesDesc,
    digConstructablePrototype, isPrimitiveType, isPrimitiveLike, stringifyErrorLike, marshalErrorLike,
    sortObjectKeys, reverseObjectKeys, parseUrl, carefulAssign, strongerAssign,
} from '@civkit/core/lang';

const SYM = Symbol('sym');

class Base {
    baseField = 'base';
    get baseGetter() {
        return 'bg';
    }
    baseMethod() {
        return 'bm';
    }
}
Object.defineProperty(Base.prototype, 'enumOnProto', { value: 'ep', enumerable: true });

class Derived extends Base {
    ownField = 'own';
    [SYM] = 'symval';
    override get baseGetter() {
        return 'derived-bg';
    }
}

describe('isConstructor', () => {
    it('accepts classes and plain functions, rejects arrows and non-functions', () => {
        assert.equal(isConstructor(class { }), true);
        assert.equal(isConstructor(function plain() { }), true);
        assert.equal(isConstructor(Date), true);
        assert.equal(isConstructor(() => 0), false);
        assert.equal(isConstructor({}), false);
        assert.equal(isConstructor(null), false);
        assert.equal(isConstructor(async function af() { }), false);
    });

    it('NATIVE_CLASS_PROTOTYPES indexes global constructor prototypes', () => {
        assert.equal(NATIVE_CLASS_PROTOTYPES.get(Date.prototype), Date);
        assert.equal(NATIVE_CLASS_PROTOTYPES.get(Map.prototype), Map);
        assert.equal(NATIVE_CLASS_PROTOTYPES.has(Base.prototype), false);
    });
});

describe('chainEntries / chainEntriesSimple', () => {
    it('collects own enumerable fields and stops at native prototypes', () => {
        const d = new Derived();
        const keys = chainEntries(d).map(([k]) => k);
        // Class prototypes are not constructors, so only enumerable props there count.
        assert.deepEqual(keys.sort(), ['baseField', 'enumOnProto', 'ownField']);
        const entry = chainEntries(d).find(([k]) => k === 'ownField')!;
        assert.equal(entry[1], 'own');
        assert.equal(entry[2].writable, true);
    });

    it('includes enumerable symbols when asked', () => {
        const d = new Derived();
        const withSym = chainEntries(d, true);
        assert.ok(withSym.some(([k, v]) => k === SYM && v === 'symval'));
        assert.ok(!chainEntries(d).some(([k]) => k === (SYM as any)));
    });

    it('lists static members of a constructor but not built-in function props', () => {
        class WithStatic {
            static foo = 1;
            static bar() {
                return 2;
            }
        }
        const keys = chainEntries(WithStatic).map(([k]) => k);
        assert.ok(keys.includes('foo'));
        assert.ok(keys.includes('bar'));
        assert.ok(!keys.includes('length'));
        assert.ok(!keys.includes('name'));
        assert.ok(!keys.includes('prototype'));
    });

    it('first occurrence along the chain wins', () => {
        const proto = { a: 'proto', b: 'proto' };
        const o = Object.create(proto);
        o.a = 'own';
        const m = new Map(chainEntriesSimple(o).map(([k, v]) => [k, v]));
        assert.equal(m.get('a'), 'own');
        assert.equal(m.get('b'), 'proto');
    });

    it('chainEntriesSimple walks all the way to Object.prototype skipping non-enumerables', () => {
        const o = Object.create({ inherited: 1 }, { hidden: { value: 2, enumerable: false } });
        o.visible = 3;
        assert.deepEqual(chainEntriesSimple(o).map(([k]) => k).sort(), ['inherited', 'visible']);
    });
});

describe('chainEntriesDesc', () => {
    it('includes prototype methods and getters but not constructor', () => {
        const keys = chainEntriesDesc(new Derived()).map(([k]) => k);
        for (const k of ['ownField', 'baseField', 'baseGetter', 'baseMethod', 'enumOnProto']) {
            assert.ok(keys.includes(k), `expected ${k}`);
        }
        assert.ok(!keys.includes('constructor'));
        // Derived override comes first, so its getter wins.
        const desc = chainEntriesDesc(new Derived()).find(([k]) => k === 'baseGetter')![1];
        assert.equal(desc.get!.call(new Derived()), 'derived-bg');
    });

    it('can include symbols', () => {
        const r = chainEntriesDesc(new Derived(), true);
        assert.ok(r.some(([k, d]) => k === SYM && d.value === 'symval'));
    });
});

describe('digConstructablePrototype / isPrimitiveType / isPrimitiveLike', () => {
    it('digConstructablePrototype finds the nearest prototype with a constructor', () => {
        assert.equal(digConstructablePrototype(new Derived()), Derived.prototype);
        assert.equal(digConstructablePrototype({}), Object.prototype);
        assert.equal(digConstructablePrototype(Object.create(null)), undefined);
        assert.equal(digConstructablePrototype(1 as any), undefined);
        assert.equal(digConstructablePrototype(null as any), undefined);
    });

    it('isPrimitiveType recognizes primitive wrappers, Object and nullish', () => {
        for (const t of [String, Number, Boolean, Symbol, BigInt, Object, null, undefined]) {
            assert.equal(isPrimitiveType(t), true);
        }
        assert.equal(isPrimitiveType(Date), false);
        assert.equal(isPrimitiveType(Array), false);
    });

    it('isPrimitiveLike', () => {
        assert.equal(isPrimitiveLike(1), true);
        assert.equal(isPrimitiveLike('s'), true);
        assert.equal(isPrimitiveLike(null), true);
        assert.equal(isPrimitiveLike(Object.create(null)), true);
        assert.equal(isPrimitiveLike(new Date()), true);
        assert.equal(isPrimitiveLike(Buffer.from('x')), true);
        assert.equal(isPrimitiveLike({}), false);
        assert.equal(isPrimitiveLike([]), false);
        assert.equal(isPrimitiveLike(new Derived()), false);
        assert.equal(isPrimitiveLike(new Derived(), new Set([Derived.prototype])), true);
    });
});

describe('stringifyErrorLike / marshalErrorLike', () => {
    it('stringifyErrorLike handles nullish, strings, errors and objects', () => {
        assert.equal(stringifyErrorLike(null), 'null');
        assert.equal(stringifyErrorLike(undefined), 'null');
        assert.equal(stringifyErrorLike('oops'), 'oops');
        assert.equal(stringifyErrorLike(new TypeError('bad')), 'TypeError: bad');
        assert.equal(stringifyErrorLike({ a: { b: 1 } }), '{ a: { b: 1 } }');
    });

    it('marshalErrorLike passes through non-errors', () => {
        const o = { a: 1 };
        assert.equal(marshalErrorLike(o), o);
        assert.equal(marshalErrorLike('s'), 's');
        assert.equal(marshalErrorLike(null), null);
    });

    it('marshalErrorLike flattens own enumerable props plus name/message', () => {
        const err: any = new RangeError('out');
        err.code = 'E_OUT';
        const r = marshalErrorLike(err) as any;
        assert.deepEqual(r, { code: 'E_OUT', name: 'RangeError', message: 'out' });
    });

    it('marshalErrorLike prefers toJSON and recursively marshals an assigned cause', () => {
        const err: any = new Error('outer');
        err.toJSON = () => ({ custom: true, cause: new Error('inner') });
        assert.deepEqual(marshalErrorLike(err), { custom: true, cause: { name: 'Error', message: 'inner' } });

        const err2: any = new Error('outer2');
        err2.cause = new Error('inner2');
        assert.deepEqual((marshalErrorLike(err2) as any).cause, { name: 'Error', message: 'inner2' });
    });

    it('marshalErrorLike keeps a cause passed via the Error constructor options', () => {
        const err = new Error('outer', { cause: new Error('inner') });
        assert.deepEqual((marshalErrorLike(err) as any).cause, { name: 'Error', message: 'inner' });
    });
});

describe('object helpers', () => {
    it('sortObjectKeys / reverseObjectKeys', () => {
        assert.deepEqual(Object.keys(sortObjectKeys({ b: 1, c: 2, a: 3 })), ['a', 'b', 'c']);
        assert.deepEqual(Object.keys(reverseObjectKeys({ b: 1, c: 2, a: 3 })), ['a', 'c', 'b']);
    });

    it('parseUrl returns URL or undefined', () => {
        assert.equal(parseUrl('https://example.com/x?y=1')?.searchParams.get('y'), '1');
        assert.equal(parseUrl('not a url'), undefined);
    });

    it('carefulAssign defines missing props, sets plain ones, skips accessors and non-configurables', () => {
        let setterCalls = 0;
        const target: any = {
            plain: 1,
            get acc() {
                return 'acc';
            },
            set acc(_v: any) {
                setterCalls++;
            },
        };
        Object.defineProperty(target, 'locked', { value: 'L', configurable: false, writable: true, enumerable: true });
        const source = { plain: 2, acc: 'x', locked: 'changed' };
        Object.defineProperty(source, 'fresh', { value: 'F', enumerable: false, writable: false, configurable: true });

        carefulAssign(target, source);
        assert.equal(target.plain, 2);
        assert.equal(target.acc, 'acc');
        assert.equal(setterCalls, 0);
        assert.equal(target.locked, 'L');
        const freshDesc = Object.getOwnPropertyDescriptor(target, 'fresh')!;
        assert.equal(freshDesc.value, 'F');
        assert.equal(freshDesc.enumerable, false);
        assert.equal(freshDesc.writable, false);
    });

    it('carefulAssign sets via Reflect.set so existing descriptor flags are kept', () => {
        const target: any = {};
        Object.defineProperty(target, 'x', { value: 1, writable: true, enumerable: false, configurable: true });
        carefulAssign(target, { x: 2 });
        assert.equal(target.x, 2);
        assert.equal(Object.getOwnPropertyDescriptor(target, 'x')!.enumerable, false);
    });

    it('strongerAssign replaces descriptors of configurable data props', () => {
        const target: any = {};
        Object.defineProperty(target, 'x', { value: 1, writable: true, enumerable: false, configurable: true });
        const source = {};
        Object.defineProperty(source, 'x', { get: () => 'g', enumerable: true, configurable: true });
        strongerAssign(target, source);
        const desc = Object.getOwnPropertyDescriptor(target, 'x')!;
        assert.equal(typeof desc.get, 'function');
        assert.equal(target.x, 'g');
        assert.equal(desc.enumerable, true);

        // existing accessor is kept
        strongerAssign(target, { x: 'plain' });
        assert.equal(target.x, 'g');
    });
});
