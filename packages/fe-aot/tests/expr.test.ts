import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
    compileExpression,
    compileForExpression,
    compileInterpolation,
    compileModelExpression,
    rewriteJsExpression,
} from '@civkit/fe-aot/expr';
import { resolveScope } from '@civkit/fe/scope';

/**
 * Compiles and instantiates an AOT expression function in strict mode at global scope
 * via `vm.runInThisContext` (no access to local test variables, same-realm Object/Array prototypes).
 */
function runCompiled(fnSource: string, thisArg: any, ns: Record<string, unknown> = Object.create(null), ...extraArgs: unknown[]): any {
    const factory = vm.runInThisContext(`(function (__civScope) { "use strict"; return (${fnSource}); })`) as (s: typeof resolveScope) => Function;
    const fn = factory(resolveScope);
    return fn.call(thisArg, ns, ...extraArgs);
}

/**
 * Evaluates the same expression with the legacy JIT `with(this) { with(ns) { ... } }`
 * to cross-check runtime parity.
 */
function runJit(expr: string, thisArg: any, ns: Record<string, unknown> = Object.create(null)): any {
    const fn = new Function(`with (this) { with (arguments[0]) { return (${expr}); } }`);
    return fn.call(thisArg, ns);
}

describe('JS Expression Compiler — runtime execution in mock JS contexts', () => {
    it('evaluates arithmetic, member chains, computed properties, optional chaining, literals, `this`, and globals', () => {
        const comp = {
            count: 41,
            x: 'from-this',
            entry: { alpha: 'A', beta: 'B' },
            key: 'beta',
            a: { b: { c: 'deep' } } as any,
            stats: [{ label: 'HP', value: 100 }],
        };
        const ns = Object.create(null);
        ns.stat = { label: 'Mana' };

        assert.strictEqual(runCompiled(compileExpression('count + 1'), comp, ns), 42);
        assert.strictEqual(runCompiled(compileExpression('stat.label'), comp, ns), 'Mana');
        assert.strictEqual(runCompiled(compileExpression('entry[key]'), comp, ns), 'B');
        assert.strictEqual(runCompiled(compileExpression('a?.b?.c ?? null'), comp, ns), 'deep');

        comp.a = null;
        assert.strictEqual(runCompiled(compileExpression('a?.b?.c ?? null'), comp, ns), null);
        assert.strictEqual(runCompiled(compileExpression('true && !false && this.x'), comp, ns), 'from-this');

        const jsonExpr = 'JSON.stringify(stats, null, 2)';
        assert.strictEqual(
            runCompiled(compileExpression(jsonExpr), comp, ns),
            runJit(jsonExpr, comp, ns),
        );
    });

    it('evaluates shorthand object literals, ternary values, and computed object keys', () => {
        const comp = {
            color: 'teal',
            isFolder: true,
            a: false,
            b: 'yes',
            c: 'no',
            dynKey: 'role',
            val: 'admin',
        };

        assert.deepStrictEqual(runCompiled(compileExpression('{ color }'), comp), { color: 'teal' });
        assert.deepStrictEqual(
            runCompiled(compileExpression('{ bold: isFolder, active: a ? b : c }'), comp),
            { bold: true, active: 'no' },
        );
        assert.deepStrictEqual(
            runCompiled(compileExpression('{ [dynKey]: val }'), comp),
            { role: 'admin' },
        );
    });

    it('preserves local lexical scopes in arrows, destructured params, function blocks, and catch clauses even when component has same-named properties', () => {
        const comp = {
            // Distracting properties on `this` that MUST be shadowed by inner local bindings
            x: { done: false, owner: 'wrong' },
            name: 'wrong-name',
            score: -1,
            i: 999,
            el: { id: 'wrong-el' },
            k: 'wrong-k',
            e: { message: 'wrong-err' },

            // Real free variables expected to resolve from `this`
            currentUser: 'ada',
            baseScore: 10,
            prefix: '!',
            suffix: '_ok',
            fallback: 'recovered',
            items: [
                { id: '1', name: 'first', done: true, owner: 'ada', score: 50 },
                { id: '2', name: 'second', done: true, owner: 'bob' },
                { id: '3', name: 'third', done: false, owner: 'ada' },
            ],
            risky() {
                if (this !== comp) {
                    throw new Error('wrong-this');
                }
                throw new Error('boom');
            },
        };

        const filtered = runCompiled(
            compileExpression('items.filter(x => x.done && x.owner === currentUser)'),
            comp,
        );
        assert.deepStrictEqual(filtered, [comp.items[0]]);

        const mappedDestruct = runCompiled(
            compileExpression('items.map(({ name, score = baseScore }, i) => `${i}:${name}:${score}${prefix}`)'),
            comp,
        );
        assert.deepStrictEqual(mappedDestruct, ['0:first:50!', '1:second:10!', '2:third:10!']);

        const mappedBlock = runCompiled(
            compileExpression('items.map(function (el) { const k = el.id; return k + suffix; })'),
            comp,
        );
        assert.deepStrictEqual(mappedBlock, ['1_ok', '2_ok', '3_ok']);

        const caught = runCompiled(
            compileExpression('(() => { try { return risky(); } catch (e) { return e.message + ":" + fallback; } })()'),
            comp,
        );
        assert.strictEqual(caught, 'boom:recovered');
    });

    it('evaluates template literals, regex literals vs division, and shorthand destructuring assignments', () => {
        const comp: any = {
            name: 'Civ',
            count: 2,
            str: 'FooBar',
            a: 24,
            b: 3,
            c: 2,
            source: { a: 100, b: 200 },
        };

        assert.strictEqual(
            runCompiled(compileExpression('`hello ${name} (${count + 1})!`'), comp),
            'hello Civ (3)!',
        );
        assert.strictEqual(
            runCompiled(compileExpression('/^foo/i.test(str) && a / b / c'), comp),
            4,
        );

        runCompiled(compileExpression('({ a, b: c } = source)'), comp);
        assert.strictEqual(comp.a, 100);
        assert.strictEqual(comp.c, 200);
    });

    it('handles variables literally named `ns` without colliding with internal parameters', () => {
        const comp = { ns: { value: 10 } };
        const localNs = Object.create(null);
        localNs.ns = { value: 25 };

        assert.strictEqual(runCompiled(compileExpression('ns.value + 5'), comp), 15);
        assert.strictEqual(runCompiled(compileExpression('ns.value + 5'), comp, localNs), 30);
    });

    it('evaluates general expressions, sequence expressions, and multi-level ns shadowing', () => {
        const comp = {
            a: 1,
            b: 2,
            inc(n: number) {
                this.a += n;
                return this.a;
            },
        };

        assert.strictEqual(runCompiled(compileExpression('inc(b) + a'), comp), 6);

        runCompiled(compileExpression('a = 10, b = 20'), comp);
        assert.strictEqual(comp.a, 10);
        assert.strictEqual(comp.b, 20);
        assert.throws(() => compileExpression('a = 10; b = 20'), SyntaxError);

        const outerNs = Object.create(null);
        outerNs.a = 100;
        const innerNs = Object.create(outerNs);
        innerNs.$event = { delta: 7 };
        assert.strictEqual(runCompiled(compileExpression('a + b + $event.delta'), comp, innerNs), 127);
    });

    it('leaves undefined, NaN and Infinity reads unscoped, but not delete or assignment targets', () => {
        assert.strictEqual(
            rewriteJsExpression('x === undefined ? NaN : -Infinity'),
            '__civScope($__civ_this, $__civ_raw, "x").x === undefined ? NaN : -Infinity',
        );
        assert.strictEqual(rewriteJsExpression('typeof undefined'), 'typeof undefined');
        assert.strictEqual(rewriteJsExpression('({ NaN })'), '({ NaN })');
        assert.match(rewriteJsExpression('delete undefined'), /__civScope\(.*"undefined", 2\)/);
        assert.match(rewriteJsExpression('NaN = 1'), /__civScope\(.*"NaN", 1\)/);
        assert.strictEqual(runCompiled(compileExpression('[undefined, NaN, Infinity]'), {}).join(), ',NaN,Infinity');
    });

    it('preserves real `this` on bare calls (nested, optional, spread, inside function expressions, globals, and `new`)', () => {
        class Box {
            v: number;
            constructor(v: number) {
                this.v = v;
            }
        }
        const comp: any = {
            prefix: 'P',
            nums: [1, 2, 3],
            items: ['a', 'b'],
            Box,
            pkg: { Box },
            outer(x: string) {
                return `[${this.prefix}:${x}]`;
            },
            inner(n: number) {
                return `${this.prefix}-${n}`;
            },
            sum(...args: number[]) {
                return args.reduce((a, b) => a + b, 0) + (this === comp ? 100 : 0);
            },
            maybeFn: undefined as ((v: string) => string) | undefined,
            activeFn: undefined as Function | undefined,
        };
        comp.activeFn = comp.inner;

        assert.strictEqual(runCompiled(compileExpression('outer(inner(nums.length))'), comp), '[P:P-3]');
        assert.strictEqual(runCompiled(compileExpression('sum(...nums)'), comp), 106);

        const optCode = compileExpression('maybeFn?.(prefix)');
        assert.strictEqual(runCompiled(optCode, comp), undefined);
        comp.maybeFn = function (this: any, v: string) {
            return `${this === comp}:${v}`;
        };
        assert.strictEqual(runCompiled(optCode, comp), 'true:P');

        assert.deepStrictEqual(
            runCompiled(compileExpression('items.map(function (it) { return outer(it); })'), comp),
            ['[P:a]', '[P:b]'],
        );

        assert.strictEqual(runCompiled(compileExpression('activeFn === inner'), comp), true);
        assert.strictEqual(runCompiled(compileExpression('parseInt("42", 10)'), comp), 42);
        assert.strictEqual(runCompiled(compileExpression('Math.max(...nums)'), comp), 3);

        const d = runCompiled(compileExpression('new Date(1700000000000)'), comp);
        assert.ok(d instanceof Date);
        assert.strictEqual(d.getTime(), 1700000000000);

        const box1 = runCompiled(compileExpression('new Box(5)'), comp);
        assert.ok(box1 instanceof Box);
        assert.strictEqual(box1.v, 5);

        const box2 = runCompiled(compileExpression('new pkg.Box(7)'), comp);
        assert.ok(box2 instanceof Box);
        assert.strictEqual(box2.v, 7);
    });

    it('evaluates text interpolations', () => {
        const comp = { first: 'Ada', last: 'Lovelace' };
        assert.deepStrictEqual(
            runCompiled(compileInterpolation('Hello {{ first }} {{ last }}!'), comp),
            ['Hello ', 'Ada', ' ', 'Lovelace', '!'],
        );
    });

    it('evaluates *model read and 2-arg write', () => {
        const comp = { title: 'init', nested: { count: 3 } };
        const topCode = compileModelExpression('title');
        assert.strictEqual(runCompiled(topCode, comp), 'init');
        assert.strictEqual(runCompiled(topCode, comp, Object.create(null), 'updated'), 'updated');
        assert.strictEqual(comp.title, 'updated');

        const nestedCode = compileModelExpression('nested.count');
        assert.strictEqual(runCompiled(nestedCode, comp), 3);
        runCompiled(nestedCode, comp, Object.create(null), 7);
        assert.strictEqual(comp.nested.count, 7);
    });

    it('evaluates *for generators with simple, array, object, nested, default, rest, `in`, and shadowing patterns', () => {
        const comp = {
            fallbackRole: 'guest',
            users: [
                { name: 'Alice', meta: { tags: ['a', 'b'] } },
                { name: 'Bob', role: 'admin', meta: { tags: ['c'] } },
            ],
            dict: { k1: 1, k2: 2 },
            model: { name: 'root', children: [{ name: 'c1' }, { name: 'c2' }] },
        };

        const compiledObj = compileForExpression('{ name, role = fallbackRole, meta: { tags: [firstTag, ...restTags] } } of users');
        assert.strictEqual(compiledObj.operator, 'of');
        assert.deepStrictEqual(compiledObj.boundNames, ['name', 'role', 'firstTag', 'restTags']);

        const rawNs = Object.create(null);
        const it = runCompiled(compiledObj.code, comp, rawNs) as Generator<any>;
        assert.strictEqual(it.next().value, comp.users);

        const rows: any[] = [];
        for (const nsSnapshot of it) {
            rows.push({ ...nsSnapshot });
        }
        assert.deepStrictEqual(rows, [
            { name: 'Alice', role: 'guest', firstTag: 'a', restTags: ['b'] },
            { name: 'Bob', role: 'admin', firstTag: 'c', restTags: [] },
        ]);

        // `in` loop with `const` keyword
        const compiledIn = compileForExpression('const key in dict');
        assert.strictEqual(compiledIn.operator, 'in');
        assert.deepStrictEqual(compiledIn.boundNames, ['key']);
        const inIt = runCompiled(compiledIn.code, comp, Object.create(null)) as Generator<any>;
        assert.strictEqual(inIt.next().value, comp.dict);
        const keys: string[] = [];
        for (const snap of inIt) {
            keys.push(snap.key);
        }
        assert.deepStrictEqual(keys, ['k1', 'k2']);

        // Shadowing loop: `model of model.children` resolves iterable on `this.model` then shadows `ns.model`
        const compiledShadow = compileForExpression('model of model.children');
        const shadowNs = Object.create(null);
        const shadowIt = runCompiled(compiledShadow.code, comp, shadowNs) as Generator<any>;
        assert.strictEqual(shadowIt.next().value, comp.model.children);
        const childNames: string[] = [];
        const readChildName = compileExpression('model.name');
        for (const snap of shadowIt) {
            childNames.push(runCompiled(readChildName, comp, snap));
        }
        assert.deepStrictEqual(childNames, ['c1', 'c2']);
    });
});
