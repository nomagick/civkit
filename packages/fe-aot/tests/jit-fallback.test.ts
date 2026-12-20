import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CivComponent, Template, html, resolveScope } from '@civkit/fe';
import { CivFeError } from '@civkit/fe/error';
import { ExpressionCollector } from '@civkit/fe-aot';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, '..');
const cliPath = path.join(repoRoot, 'build/cli.js');
const civEntryUrl = import.meta.resolve('@civkit/fe');

function seedAotCache() {
    CivComponent.registerExpressions([['__seed__', function () { return 1; }]]);
}

function captureWarnings(): { messages: string[]; restore: () => void } {
    const messages: string[] = [];
    const orig = console.warn;
    console.warn = (...args: unknown[]) => {
        messages.push(args.map(String).join(' '));
    };
    return { messages, restore: () => { console.warn = orig; } };
}

describe('CivComponent.jitFallback', () => {
    afterEach(() => {
        CivComponent.jitFallback = 'ignore';
        CivComponent.expressionMap.clear();
        CivComponent.generatorExpressionMap.clear();
    });

    it('defaults to ignore: a cache miss JIT-compiles without a warning even when the AOT cache is populated', () => {
        assert.strictEqual(CivComponent.jitFallback, 'ignore');
        seedAotCache();

        @Template(html`<p :title="defaultLabel">{{ defaultLabel }}</p>`)
        class DefaultMiss extends CivComponent {
            defaultLabel = 'x';
        }

        const warn = captureWarnings();
        try {
            new DefaultMiss().cleanup();
        } finally {
            warn.restore();
        }
        assert.deepStrictEqual(warn.messages, []);
    });

    it('warn: does nothing while the AOT cache is empty', () => {
        CivComponent.jitFallback = 'warn';

        @Template(html`<p :title="emptyCacheLabel"></p>`)
        class EmptyCache extends CivComponent {
            emptyCacheLabel = 'x';
        }

        const warn = captureWarnings();
        try {
            new EmptyCache().cleanup();
        } finally {
            warn.restore();
        }
        assert.deepStrictEqual(warn.messages, []);
    });

    it('warn: warns for each kind of missed expression and still falls back to JIT', () => {
        CivComponent.jitFallback = 'warn';
        seedAotCache();

        @Template(html`
            <div>
                <p :title="warnTitle">{{ warnText }}</p>
                <input *model="warnModel" />
                <ul><li *for="warnItem of warnItems">x</li></ul>
            </div>
        `)
        class WarnMiss extends CivComponent {
            warnTitle = 't';
            warnText = 'x';
            warnModel = 'm';
            warnItems = [1];
        }

        const warn = captureWarnings();
        let comp: WarnMiss | undefined;
        try {
            comp = new WarnMiss();
        } finally {
            warn.restore();
        }
        comp.cleanup();

        const joined = warn.messages.join('\n');
        assert.match(joined, /\(expr\): warnTitle/);
        assert.match(joined, /\(tpl\): \{\{ warnText \}\}/);
        assert.match(joined, /\(model\): warnModel/);
        assert.match(joined, /\(for\): warnItem of warnItems/);
        assert.ok(warn.messages.every((m) => m.includes('AOT expression cache miss')));
    });

    it('warn: no warning when every expression hits the AOT cache', () => {
        @Template(html`<p :title="hitTitle">{{ hitTitle }}</p>`)
        class AllHit extends CivComponent {
            hitTitle = 'x';
        }
        const collector = new ExpressionCollector();
        collector.addComponent(AllHit);
        for (const [key, { code }] of collector.expressions) {
            const fn = new Function('__civScope', `"use strict"; return (${code});`)(resolveScope);
            CivComponent.registerExpressions([[key, fn]]);
        }

        CivComponent.jitFallback = 'warn';
        const warn = captureWarnings();
        try {
            new AllHit().cleanup();
        } finally {
            warn.restore();
        }
        assert.deepStrictEqual(warn.messages, []);
    });

    for (const [kind, markup, expr] of [
        ['expr', '<p :title="throwExpr"></p>', 'throwExpr'],
        ['tpl', '<p>{{ throwTpl }}</p>', '{{ throwTpl }}'],
        ['model', '<input *model="throwModel" />', 'throwModel'],
        ['for', '<ul><li *for="x of throwFor">x</li></ul>', 'x of throwFor'],
    ] as const) {
        it(`throw: a ${kind} miss throws CivFeError naming the component and expression`, () => {
            CivComponent.jitFallback = 'throw';
            seedAotCache();

            @Template(markup)
            class ThrowMiss extends CivComponent {
                throwExpr = 1;
                throwTpl = 1;
                throwModel = 1;
                throwFor = [1];
            }

            assert.throws(() => new ThrowMiss(), (err: unknown) => {
                assert.ok(err instanceof CivFeError);
                assert.ok(err.message.includes(`(${kind}): ${expr}`), err.message);
                assert.ok(err.message.includes('civ-fe-aot'));
                return true;
            });
        });
    }

    it('throw: a 1-arg precompiled function does not satisfy *model and counts as a miss', () => {
        CivComponent.registerExpressions([['readOnlyModel', function () { return 1; }]]);
        CivComponent.jitFallback = 'throw';

        @Template(html`<input *model="readOnlyModel" />`)
        class ModelNeedsTwoArgs extends CivComponent {
            readOnlyModel = 1;
        }

        assert.throws(() => new ModelNeedsTwoArgs(), /\(model\): readOnlyModel/);
    });
});

describe('jitFallback compiler option', () => {
    @Template(html`<p>{{ optLabel }}</p>`)
    class OptComp extends CivComponent {
        optLabel = 'x';
    }

    it('emits no policy assignment by default', () => {
        const collector = new ExpressionCollector();
        collector.addComponent(OptComp);
        assert.ok(!collector.emitModule().includes('jitFallback'));
    });

    for (const policy of ['ignore', 'warn', 'throw'] as const) {
        it(`sets CivComponent.jitFallback = "${policy}" inside registerExpressions()`, () => {
            const collector = new ExpressionCollector();
            collector.addComponent(OptComp);
            const code = collector.emitModule({ jitFallback: policy });
            const registerFn = code.slice(code.indexOf('export function registerExpressions()'));
            assert.ok(registerFn.includes(`CivComponent.jitFallback = "${policy}";`), registerFn);
        });
    }

    it('rejects an invalid policy', () => {
        const collector = new ExpressionCollector();
        assert.throws(() => collector.emitModule({ jitFallback: 'loud' as any }), TypeError);
    });

    it('CLI --jit-fallback passes the policy into the emitted module', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-aot-jit-'));
        try {
            fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
            fs.writeFileSync(
                path.join(tmpDir, 'comp.js'),
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};
export class CliComp extends CivComponent { label = 'x'; }
Template(html\`<p>{{ label }}</p>\`)(CliComp);
`,
            );
            const run = (...extra: string[]) => execFileSync(
                process.execPath,
                ['--no-webstorage', cliPath, 'comp.js', '--import-from', civEntryUrl, ...extra],
                { cwd: tmpDir, encoding: 'utf8' },
            );

            assert.ok(run('--jit-fallback', 'warn').includes('CivComponent.jitFallback = "warn";'));
            assert.ok(!run().includes('jitFallback'));
            assert.throws(() => run('--jit-fallback', 'loud'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
