import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CivComponent } from '@civkit/fe';
import { compileComponentFiles, expandFilePatterns } from '@civkit/fe-aot';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, '..');
const cliPath = path.join(repoRoot, 'build/cli.js');
const civEntryUrl = import.meta.resolve('@civkit/fe');

async function flushRender(): Promise<void> {
    await new Promise((r) => setTimeout(r, 30));
    await new Promise((r) => setTimeout(r, 30));
}

describe('civ-fe-aot CLI & multi-file central cache linking', () => {
    it('runs CLI across multiple globs to emit separate registry files, links both, and achieves 100% cache hit under strict CSP', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-aot-cli-'));
        try {
            fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
            fs.mkdirSync(path.join(tmpDir, 'area-a'), { recursive: true });
            fs.mkdirSync(path.join(tmpDir, 'area-b'), { recursive: true });

            // File 1 (area-a): exported component with *model, *for, @click, interpolation, nested css
            fs.writeFileSync(
                path.join(tmpDir, 'area-a/counter.js'),
                `
import { CivComponent, Template, html, css } from ${JSON.stringify(civEntryUrl)};

export class AreaACounter extends CivComponent {
    title = 'Initial';
    count = 0;
    items = ['x', 'y'];
    inc() { this.count++; }
}
Template(
    html\`
        <div>
            <h2>{{ title }}: {{ count }}</h2>
            <input id="title-inp" *model="title" />
            <button id="btn" @click="inc()">+</button>
            <ul><li *for="item of items">{{ item }}</li></ul>
        </div>
    \`,
    css\`:host { h2 { color: navy; } }\`
)(AreaACounter);
`,
            );

            // File 2 (area-a): NON-EXPORTED side-effect component (e.g. custom element / internal registry)
            fs.writeFileSync(
                path.join(tmpDir, 'area-a/side-effect.js'),
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};

class InternalBadge extends CivComponent {
    status = 'ready';
}
Template(html\`<span class="internal">{{ status.toUpperCase() }}</span>\`)(InternalBadge);
globalThis.__civTestInternalBadge = InternalBadge;
`,
            );

            // File 3 (area-b): dynamic + top-level await component that also reads `title` (read-only)
            fs.writeFileSync(
                path.join(tmpDir, 'area-b/async-card.js'),
                `
import { CivComponent, Template } from ${JSON.stringify(civEntryUrl)};

const dynamicLabel = await Promise.resolve('AsyncCard');
const dynamicMarkup = \`<article :data="title"><strong>\${dynamicLabel}</strong>: {{ subtitle }}</article>\`;
const dynamicCss = \`:host { display: block; }\`;

export class AreaBAsyncCard extends CivComponent {
    title = 'card-title';
    subtitle = 'loaded-async';
}
Template(dynamicMarkup, dynamicCss)(AreaBAsyncCard);
`,
            );

            // Run 1: compile area-a glob via standalone CLI subprocess (no --import setup hook!)
            const outA = path.join(tmpDir, 'dist/exprs-a.js');
            const stderrA = execFileSync(
                process.execPath,
                ['--no-webstorage', cliPath, 'area-a/**/*.js', '-o', outA, '--import-from', civEntryUrl],
                { cwd: tmpDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
            );
            assert.strictEqual(stderrA, '');
            assert.ok(fs.existsSync(outA));

            // Run 2: compile area-b glob via second independent CLI subprocess
            const outB = path.join(tmpDir, 'dist/exprs-b.js');
            execFileSync(
                process.execPath,
                ['--no-webstorage', cliPath, 'area-b/**/*.js', '-o', outB, '--import-from', civEntryUrl],
                { cwd: tmpDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
            );
            assert.ok(fs.existsSync(outB));

            const codeA = fs.readFileSync(outA, 'utf8');
            const codeB = fs.readFileSync(outB, 'utf8');
            // Verify non-exported InternalBadge expression was captured in Run 1
            assert.ok(codeA.includes('"{{ status.toUpperCase() }}"'));
            assert.ok(codeA.includes('"item of items"'));
            // Verify async top-level await component expression was captured in Run 2
            assert.ok(codeB.includes('": {{ subtitle }}"'));
            assert.ok(codeB.includes('["title",'));

            // Simulate linker importing BOTH generated expression files into the app
            // Import A (has 2-arg *model `title`) first, then B (has 1-arg read-only `title`)
            // — central cache MUST keep the 2-arg *model version!
            await import(pathToFileURL(outA).href);
            await import(pathToFileURL(outB).href);

            // Also import the component modules
            const { AreaACounter } = await import(pathToFileURL(path.join(tmpDir, 'area-a/counter.js')).href);
            await import(pathToFileURL(path.join(tmpDir, 'area-a/side-effect.js')).href);
            const InternalBadge = (globalThis as any).__civTestInternalBadge;
            const { AreaBAsyncCard } = await import(pathToFileURL(path.join(tmpDir, 'area-b/async-card.js')).href);

            // Enforce strict CSP: forbid `new Function` everywhere (except jsdom's nwsapi selector engine)
            const origFunction = globalThis.Function;
            const origReplaceSync = (globalThis.CSSStyleSheet?.prototype as any)?.replaceSync;
            const origGetName = (customElements as any).getName;
            if (globalThis.CSSStyleSheet && typeof origReplaceSync !== 'function') {
                (globalThis.CSSStyleSheet.prototype as any).replaceSync = function (t: string) {
                    (this as any)._cssText = t;
                };
            }
            if (typeof origGetName !== 'function') {
                (customElements as any).getName = () => null;
            }
            if (!document.adoptedStyleSheets) {
                Object.defineProperty(document, 'adoptedStyleSheets', { value: [], configurable: true, writable: true });
            }

            (globalThis as any).Function = function (...args: string[]) {
                if (new Error().stack?.includes('nwsapi')) {
                    return origFunction(...args);
                }
                throw new EvalError("CSP blocked 'unsafe-eval'");
            };

            try {
                const counter = new AreaACounter();
                const badge = new InternalBadge();
                const card = new AreaBAsyncCard();
                document.body.append(counter.element, badge.element, card.element);
                await flushRender();

                assert.strictEqual(counter.element.querySelector('h2')?.textContent, 'Initial: 0');
                assert.deepStrictEqual(
                    Array.from(counter.element.querySelectorAll('li')).map((li: any) => li.textContent),
                    ['x', 'y'],
                );
                assert.strictEqual(badge.element.textContent, 'READY');
                assert.strictEqual(card.element.getAttribute('data'), 'card-title');
                assert.strictEqual(card.element.textContent, 'AsyncCard: loaded-async');

                // Verify *model write still works (2-arg function was NOT overwritten by exprs-b.js!)
                const inp = counter.element.querySelector('#title-inp') as HTMLInputElement;
                inp.value = 'Updated';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                (counter.element.querySelector('#btn') as HTMLButtonElement).click();
                await flushRender();

                assert.strictEqual(counter.title, 'Updated');
                assert.strictEqual(counter.count, 1);

                counter.element.remove();
                counter.cleanup();
                badge.element.remove();
                badge.cleanup();
                card.element.remove();
                card.cleanup();
            } finally {
                (globalThis as any).Function = origFunction;
                delete (globalThis as any).__civTestInternalBadge;
                CivComponent.expressionMap.clear();
                CivComponent.generatorExpressionMap.clear();
                if (globalThis.CSSStyleSheet && typeof origReplaceSync !== 'function') {
                    delete (globalThis.CSSStyleSheet.prototype as any).replaceSync;
                }
                if (typeof origGetName !== 'function') {
                    delete (customElements as any).getName;
                }
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('supports programmatic compileComponentFiles with explicit file list and glob patterns', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-aot-api-'));
        try {
            fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
            const compFile = path.join(tmpDir, 'widget.js');
            fs.writeFileSync(
                compFile,
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};
export class SimpleWidget extends CivComponent { msg = 'hi'; }
Template(html\`<p>{{ msg }}</p>\`)(SimpleWidget);
`,
            );

            assert.deepStrictEqual(expandFilePatterns(['*.js'], tmpDir), [compFile]);

            const res = await compileComponentFiles(['*.js'], {
                cwd: tmpDir,
                outFile: 'out/expressions.js',
            });

            assert.strictEqual(res.files.length, 1);
            assert.strictEqual(res.expressionCount, 1);
            assert.strictEqual(res.generatorCount, 0);
            assert.ok(res.outFile && fs.existsSync(res.outFile));
            assert.ok(res.code.includes('import { CivComponent, resolveScope as __civScope } from "@civkit/fe";'));
            assert.ok(res.code.includes('"{{ msg }}"'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('reports every failing expression grouped by file, then by component class', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-aot-errors-'));
        try {
            fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ type: 'module' }));
            fs.writeFileSync(
                path.join(tmpDir, 'a.js'),
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};
export class BadOne extends CivComponent {}
Template(html\`<p :title="a b">{{ ok }}<span>{{ c d }}</span><i :title="a b"></i></p>\`)(BadOne);
export class BadTwo extends CivComponent {}
Template(html\`<input *model="1 +" />\`)(BadTwo);
`,
            );
            fs.writeFileSync(
                path.join(tmpDir, 'b.js'),
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};
export class BadThree extends CivComponent {}
Template(html\`<li *for="nonsense">{{ x }}</li>\`)(BadThree);
`,
            );
            fs.writeFileSync(
                path.join(tmpDir, 'c.js'),
                `
import { CivComponent, Template, html } from ${JSON.stringify(civEntryUrl)};
export class Fine extends CivComponent {}
Template(html\`<p>{{ msg }}</p>\`)(Fine);
`,
            );

            await assert.rejects(compileComponentFiles(['*.js'], { cwd: tmpDir }), (err: any) => {
                assert.ok(err instanceof AggregateError);
                assert.deepStrictEqual(err.message.split('\n').map((l: string) => l.replace(/^(\s*Cannot compile .*?=?".*?"): .*$/, '$1')), [
                    'AOT compilation failed:',
                    '  a.js:',
                    '    BadOne:',
                    '      Cannot compile :title="a b"',
                    '      Cannot compile text "{{ c d }}"',
                    '    BadTwo:',
                    '      Cannot compile *model="1 +"',
                    '  b.js:',
                    '    BadThree:',
                    '      Cannot compile *for="nonsense"',
                ]);
                return true;
            });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
