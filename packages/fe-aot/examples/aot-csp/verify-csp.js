import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (!context.conditions?.includes('require')) {
            if (
                (specifier.startsWith('./') || specifier.startsWith('../')) &&
                context.parentURL?.startsWith('file://')
            ) {
                const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
                if (!fs.existsSync(base) || fs.statSync(base).isDirectory()) {
                    if (fs.existsSync(`${base}.js`)) {
                        return nextResolve(pathToFileURL(`${base}.js`).href, context);
                    }
                    if (fs.existsSync(path.join(base, 'index.js'))) {
                        return nextResolve(pathToFileURL(path.join(base, 'index.js')).href, context);
                    }
                }
            }
        }
        return nextResolve(specifier, context);
    },
});

const { setupDomEnvironment } = await import('@civkit/fe-aot');
const teardownDom = await setupDomEnvironment();

// 1. Link / import both generated expression registry files BEFORE mounting components
await import('./dist/expressions.components');
await import('./dist/expressions.dynamic');

const { CivComponent } = await import('@civkit/fe');
const { TaskApp } = await import('./dist/components/task-app');
const { StatusBanner } = await import('./dist/dynamic/status-banner');

// 2. Enforce strict CSP: forbid `new Function` everywhere (except jsdom's internal nwsapi selector compiler)
const OrigFunction = globalThis.Function;
globalThis.Function = function (...args) {
    if (new Error().stack?.includes('nwsapi')) {
        return OrigFunction(...args);
    }
    throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source.");
};

const flush = async () => {
    await new Promise((r) => setTimeout(r, 30));
    await new Promise((r) => setTimeout(r, 30));
};

try {
    const banner = new StatusBanner();
    const app = new TaskApp();
    document.body.append(banner.element, app.element);
    await flush();

    // Verify dynamic / top-level-await StatusBanner rendered with zero eval
    assert.ok(banner.element.textContent.includes('CSP Mode:'));
    assert.ok(banner.element.textContent.includes('strict (no unsafe-eval)'));

    // Verify TaskApp + nested @ResolveComponents TaskItem rendered with zero eval
    assert.strictEqual(app.element.querySelector('h1').textContent, 'Strict CSP Tasks (1 remaining)');
    assert.strictEqual(app.element.querySelectorAll('li.task-row').length, 2);

    // Add a new task via *model + @submit.prevent
    const input = app.element.querySelector('#new-task');
    input.value = 'Ship strict CSP bundle';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    app.element.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    assert.strictEqual(app.tasks.length, 3);
    assert.strictEqual(app.element.querySelector('h1').textContent, 'Strict CSP Tasks (2 remaining)');
    assert.strictEqual(app.element.querySelectorAll('li.task-row').length, 3);

    // Toggle task completion via child TaskItem
    app.toggleTask(app.tasks[2]);
    await flush();
    assert.strictEqual(app.element.querySelector('h1').textContent, 'Strict CSP Tasks (1 remaining)');

    console.log(
        `Strict CSP verification passed! ` +
        `Cache size: ${CivComponent.expressionMap.size} expressions, ` +
        `${CivComponent.generatorExpressionMap.size} generator(s) — 0 dynamic Function calls.`,
    );

    banner.cleanup();
    app.cleanup();
} finally {
    globalThis.Function = OrigFunction;
    await teardownDom();
}
process.exit(0);
