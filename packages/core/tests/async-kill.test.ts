import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';

// async-kill replaces globalThis.Promise on import, so every scenario runs in a
// short-lived `node -e` child to keep this test process pristine.
const ASYNC_KILL_PATH = require.resolve('@civkit/core/async-kill');
const ASYNC_CTX_PATH = require.resolve('@civkit/core/async-context');

function runScenario(body: string): Promise<any> {
    const script = `
const k = require(process.argv[1]);
const ac = require(process.argv[2]);
const out = {};
const done = () => process.stdout.write(JSON.stringify(out));
(async () => { ${body} })().then(done, (e) => { out.fatal = String(e && e.stack || e); done(); });
`;

    return new Promise((resolve, reject) => {
        execFile(process.execPath, ['--no-warnings', '-e', script, ASYNC_KILL_PATH, ASYNC_CTX_PATH], { timeout: 10000 }, (err, stdout, stderr) => {
            if (err) {
                reject(new Error(`child failed: ${err.message}\n${stderr}`));

                return;
            }
            try {
                const parsed = JSON.parse(stdout);
                if (parsed.fatal) {
                    reject(new Error(parsed.fatal));

                    return;
                }
                resolve(parsed);
            } catch (e) {
                reject(new Error(`bad child output: ${stdout}\n${stderr}`));
            }
        });
    });
}

describe('async-kill', () => {
    it('installs PromiseWithKill globally on import and can be dismissed / reinstalled', async () => {
        const r = await runScenario(`
            out.installed = Promise === k.PromiseWithKill;
            k.dismissAsyncKill();
            out.dismissed = Promise !== k.PromiseWithKill;
            k.dismissAsyncKill();
            out.dismissedTwice = Promise !== k.PromiseWithKill;
            k.setupAsyncKill();
            k.setupAsyncKill();
            out.reinstalled = Promise === k.PromiseWithKill;
        `);
        assert.deepEqual(r, { installed: true, dismissed: true, dismissedTwice: true, reinstalled: true });
    });

    it('passes values through when there is no trace context or it was not killed', async () => {
        const r = await runScenario(`
            out.noCtx = await new Promise((res) => setTimeout(res, 1, 'a')).then((v) => v + '!');
            out.inCtx = await ac.defaultAsyncContext.run(() => new Promise((res) => res('b')).then((v) => v + '?'), {});
        `);
        assert.deepEqual(r, { noCtx: 'a!', inCtx: 'b?' });
    });

    it('turns continuations into AbortError rejections after asyncKill()', async () => {
        const r = await runScenario(`
            // Note: no \`await\` inside the killed context, an awaiting async function would just never resume.
            out.called = false;
            out.result = await new Promise((resolve) => {
                ac.defaultAsyncContext.run(() => {
                    const p = new Promise((res) => setTimeout(res, 5, 'v'));
                    k.asyncKill();
                    p.then(() => { out.called = true; }).then(
                        () => resolve('resolved'),
                        (e) => { out.isAbort = e instanceof k.AbortError; resolve(e.constructor.name + ':' + e.message); }
                    );
                }, {});
            });
        `);
        assert.equal(r.called, false);
        assert.equal(r.result, 'AbortError:Async operation aborted.');
        assert.equal(r.isAbort, true);
    });

    it('uses the provided error as kill reason, and does not affect other contexts', async () => {
        const r = await runScenario(`
            const killed = ac.defaultAsyncContext.run(() => {
                k.asyncKill(new RangeError('custom'));
                return Promise.resolve(1).then(() => 'nope').then(null, (e) => e.name + ':' + e.message);
            }, {});
            const healthy = ac.defaultAsyncContext.run(() => Promise.resolve(2).then((v) => v * 2), {});
            out.killed = await killed;
            out.healthy = await healthy;
        `);
        assert.deepEqual(r, { killed: 'RangeError:custom', healthy: 4 });
    });

    it('AbstractAsyncContextWithKill.kill delegates to asyncKill', async () => {
        const r = await runScenario(`
            class Ctx extends k.AbstractAsyncContextWithKill {}
            const ctx = new Ctx();
            out.result = await ac.defaultAsyncContext.run(() => {
                ctx.kill();
                return Promise.resolve(1).then(() => 'nope').then(null, (e) => e instanceof k.AbortError);
            }, {});
            out.marked = ac.defaultAsyncContext.run(() => { ctx.kill(); return ac.getTraceCtx()[k.ASYNC_KILL]; }, {});
        `);
        assert.deepEqual(r, { result: true, marked: true });
    });

    it('preserves the resolved value through then()/catch() without an onFulfilled handler', async () => {
        const r = await runScenario(`
            out.viaCatch = await new Promise((res) => res(5)).catch(() => 0);
            out.viaEmptyThen = await Promise.resolve(6).then();
            out.viaNullThen = await Promise.resolve(7).then(null, () => 0);
        `);
        assert.deepEqual(r, { viaCatch: 5, viaEmptyThen: 6, viaNullThen: 7 });
    });
});
