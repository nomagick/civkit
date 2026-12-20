import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
    compileExpression,
    compileForExpression,
    compileInterpolation,
    compileModelExpression,
} from '@civkit/fe-aot';
import { jitExpression, jitForExpression, jitInterpolation, jitModelExpression } from '@civkit/fe/jit';
import { extractForLoopTokens } from '@civkit/fe/lang';
import { resolveScope } from '@civkit/fe/scope';

type Kind = 'expr' | 'tpl' | 'model' | 'for';
type Ctx = { comp: any; ns: any };
type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

interface ParityCase {
    kind: Kind;
    expr: string;
    setup?: () => Ctx;
    writeValue?: unknown;
}

const GLOBAL_PREFIX = '__parity_';

function defaultCtx(): Ctx {
    const comp: any = {
        a: 1,
        b: 2,
        name: 'comp',
        title: 'T',
        list: [1, 2, 3],
        objs: [{ a: 1 }, { a: 2, b: 5 }],
        obj: { deep: { v: 1 }, x: 1, y: 2 },
        pair: { a: 7, b: 8 },
        Klass: class { v: number; constructor(v: number) { this.v = v * 10; } },
        count: 0,
        inc() { this.count++; return this.count; },
        whoAmI() { return this.name; },
        tag(strings: TemplateStringsArray, ...vals: unknown[]) { return strings.join('|') + vals.join(','); },
    };
    return { comp, ns: Object.create(null) };
}

function snapshot(value: unknown): unknown {
    if (!value || typeof value !== 'object') {
        return value;
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
        const v = (value as any)[key];
        out[key] = typeof v === 'function' ? `[fn ${v.name}]` : snapshot(v);
    }
    return out;
}

function collectGlobals(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(globalThis)) {
        if (key.startsWith(GLOBAL_PREFIX)) {
            out[key] = (globalThis as any)[key];
            delete (globalThis as any)[key];
        }
    }
    return out;
}

function capture(fn: () => unknown): Outcome {
    try {
        return { ok: true, value: snapshot(fn()) };
    } catch (err) {
        return { ok: false, error: (err as Error)?.constructor?.name ?? String(err) };
    }
}

function buildAot(kind: Kind, expr: string): Function {
    const code = kind === 'expr' ? compileExpression(expr)
        : kind === 'tpl' ? compileInterpolation(expr)
            : kind === 'model' ? compileModelExpression(expr)
                : compileForExpression(expr).code;
    return new Function('__civScope', `"use strict"; return (${code});`)(resolveScope);
}

function buildJit(kind: Kind, expr: string): Function {
    return kind === 'expr' ? jitExpression(expr)
        : kind === 'tpl' ? jitInterpolation(expr)
            : kind === 'model' ? jitModelExpression(expr)
                : jitForExpression(expr);
}

function runCase(build: (kind: Kind, expr: string) => Function, c: ParityCase) {
    const { comp, ns } = (c.setup || defaultCtx)();
    const result = capture(() => {
        const fn = build(c.kind, c.expr);
        if (c.kind === 'model' && 'writeValue' in c) {
            return fn.call(comp, ns, c.writeValue);
        }
        if (c.kind === 'for') {
            for (const name of extractForLoopTokens(c.expr)) {
                Reflect.set(ns, name, undefined);
            }
            const it = fn.call(comp, ns) as Generator;
            const yields: unknown[] = [snapshot(it.next().value)];
            for (const yielded of it) {
                yields.push(snapshot(yielded));
            }
            return yields;
        }
        return fn.call(comp, ns);
    });
    return { result, comp: snapshot(comp), ns: snapshot(ns), globals: collectGlobals() };
}

function assertParity(c: ParityCase) {
    const jit = runCase(buildJit, c);
    const aot = runCase(buildAot, c);
    assert.ok(
        isDeepStrictEqual(jit, aot),
        `${c.kind} ${JSON.stringify(c.expr)}${'writeValue' in c ? ` <- ${JSON.stringify(c.writeValue)}` : ''}\n` +
        `JIT: ${JSON.stringify(jit)}\nAOT: ${JSON.stringify(aot)}`,
    );
}

function withUnscopables(): Ctx {
    const ctx = defaultCtx();
    ctx.comp.hidden = 'should-not-be-visible';
    ctx.comp[Symbol.unscopables] = { hidden: true };
    return ctx;
}

function withNsChain(): Ctx {
    const ctx = defaultCtx();
    let stored = 1;
    const parent = Object.create(null, {
        acc: { get() { return stored; }, set(v) { stored = v * 2; }, enumerable: true },
    });
    parent.a = 100;
    ctx.ns = Object.create(parent);
    ctx.ns.$event = { delta: 7 };
    return ctx;
}

const cases: ParityCase[] = [
    { kind: 'expr', expr: 'a + b' },
    { kind: 'expr', expr: 'this.a + this.b' },
    { kind: 'expr', expr: 'missing' },
    { kind: 'expr', expr: 'typeof missing' },
    { kind: 'expr', expr: 'delete missing' },
    { kind: 'expr', expr: 'missing += 1' },
    { kind: 'expr', expr: 'missing++' },
    { kind: 'expr', expr: 'missing ??= 1' },
    { kind: 'expr', expr: `${GLOBAL_PREFIX}created = 5` },
    { kind: 'expr', expr: `[${GLOBAL_PREFIX}x, a] = [3, 4]` },
    { kind: 'expr', expr: `({ a: ${GLOBAL_PREFIX}y, b } = pair)` },
    { kind: 'expr', expr: 'a = 10, b = 20' },
    { kind: 'expr', expr: 'a(); b()' },
    { kind: 'expr', expr: 'inc(); inc()' },
    { kind: 'expr', expr: 'inc();' },
    { kind: 'expr', expr: 'inc(), inc()' },
    { kind: 'expr', expr: 'inc() // trailing comment' },
    { kind: 'expr', expr: 'if (a) inc()' },
    { kind: 'expr', expr: 'whoAmI()' },
    { kind: 'expr', expr: 'list.map(v => v * a)' },
    { kind: 'expr', expr: 'list.map(function (v) { return v * this.k; }, { k: 3 })' },
    { kind: 'expr', expr: 'list.map(({ length }, i) => i + a)' },
    { kind: 'expr', expr: 'new Klass(a).v' },
    { kind: 'expr', expr: 'tag`x${a}y${b}`' },
    { kind: 'expr', expr: 'obj?.deep?.missing?.x' },
    { kind: 'expr', expr: '{ a, b, c: a + b, [name]: 1 }' },
    { kind: 'expr', expr: '`${a}-${name}`' },
    { kind: 'expr', expr: 'undefined === void 0 && isNaN(NaN)' },
    { kind: 'expr', expr: 'Math.max(...list)' },
    { kind: 'expr', expr: 'JSON.stringify(obj)' },
    { kind: 'expr', expr: 'typeof toString' },
    { kind: 'expr', expr: 'hidden', setup: withUnscopables },
    { kind: 'expr', expr: 'typeof hidden', setup: withUnscopables },
    { kind: 'expr', expr: 'a + b + $event.delta', setup: withNsChain },
    { kind: 'expr', expr: 'acc = 7, acc', setup: withNsChain },
    { kind: 'expr', expr: 'b = $event.delta', setup: withNsChain },

    { kind: 'tpl', expr: 'Hi {{ name }} and {{ a + b }}!' },
    { kind: 'tpl', expr: '{{ missing }}' },
    { kind: 'tpl', expr: '{{ typeof missing }} / {{ list.length }}' },

    { kind: 'model', expr: 'title' },
    { kind: 'model', expr: 'title', writeValue: 'new title' },
    { kind: 'model', expr: 'title;', writeValue: 'semi' },
    { kind: 'model', expr: 'obj.deep.v', writeValue: 42 },
    { kind: 'model', expr: 'obj[name]', writeValue: 'computed' },
    { kind: 'model', expr: 'missingModel' },
    { kind: 'model', expr: `${GLOBAL_PREFIX}model`, writeValue: 'g' },
    { kind: 'model', expr: 'acc', writeValue: 5, setup: withNsChain },

    { kind: 'for', expr: 'item of list' },
    { kind: 'for', expr: '[i, v] of list.entries()' },
    { kind: 'for', expr: '{ a: x, b = 9 } of objs' },
    { kind: 'for', expr: 'k in obj' },
    { kind: 'for', expr: 'item of missingList' },
];

describe('JIT/AOT expression parity', () => {
    afterEach(() => {
        collectGlobals();
    });

    for (const c of cases) {
        const label = `${c.kind} ${c.expr}${'writeValue' in c ? ` <- ${JSON.stringify(c.writeValue)}` : ''}${c.setup ? ` (${c.setup.name})` : ''}`;
        it(label, () => assertParity(c));
    }

    it('rejects bare `arguments`, which the JIT path would expose as its internal [ns, assignment]', () => {
        assert.throws(() => compileExpression('arguments[0]'), /arguments/);
        assert.doesNotThrow(() => compileExpression('list.map(function () { return arguments.length; })'));
    });
});
