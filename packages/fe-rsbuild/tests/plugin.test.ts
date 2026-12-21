import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRsbuild } from '@rsbuild/core';
import { pluginCivTsc } from '@civkit/fe-rsbuild';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(packageRoot, 'fixtures', 'app');
// Inside the monorepo, so the copies resolve typescript-7 and @civkit/fe-tsmapper from its node_modules.
const workDir = path.join(packageRoot, '.test-work');

/** A fresh copy of the fixture project, so tests can edit it. */
function copyFixture(name: string): string {
    const dir = path.join(workDir, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(fixture, dir, { recursive: true, filter: (src) => !src.includes(`${path.sep}out`) && !src.includes(`${path.sep}dist`) });

    return dir;
}

function rsbuildFor(dir: string) {
    return createRsbuild({
        cwd: dir,
        config: {
            logLevel: 'error',
            source: { entry: { index: './out/main.js' } },
            output: { distPath: { root: 'dist' }, filenameHash: false, minify: false },
            server: { port: 0, printUrls: false },
            dev: { hmr: false, liveReload: false },
            // The monorepo's `typescript` is 6.x; .ets needs 7.1.
            plugins: [pluginCivTsc({ typescript: 'typescript-7' })],
        },
    });
}

function read(file: string): string {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

async function until(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 30000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
        if (Date.now() > deadline) {
            throw new Error(`timed out waiting for ${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

after(() => fs.rmSync(workDir, { recursive: true, force: true }));

describe('pluginCivTsc', () => {
    it('compiles .ts with tsc and .ets with the emitter, then bundles the JavaScript', async () => {
        const dir = copyFixture('build');
        const rsbuild = await rsbuildFor(dir);
        const result = await rsbuild.build();
        await result.close();

        assert.ok(fs.existsSync(path.join(dir, 'out', 'main.js')));
        assert.match(read(path.join(dir, 'out', 'main.js')), /from '\.\/greeter\.js'/);
        assert.ok(fs.existsSync(path.join(dir, 'out', 'greeter.js')));
        const bundle = read(path.join(dir, 'dist', 'static', 'js', 'index.js'));
        assert.ok(bundle.includes('<p>{{ greeting }}, {{ name }}</p>'), 'the .ets template is bundled');
        assert.ok(bundle.includes('main: '), 'the .ts entry is bundled');
    });

    it('fails the build when a template does not type-check', async () => {
        const dir = copyFixture('type-error');
        const greeter = path.join(dir, 'src', 'greeter.ets');
        fs.writeFileSync(greeter, read(greeter).replace('{{ name }}', '{{ nmae }}'));
        const rsbuild = await rsbuildFor(dir);

        await assert.rejects(rsbuild.build(), /TypeScript compilation failed/);
    });

    it('fails the build when an .ets file does not parse', async () => {
        const dir = copyFixture('syntax-error');
        fs.writeFileSync(path.join(dir, 'src', 'broken.ets'), 'export const x = ;\n');
        const rsbuild = await rsbuildFor(dir);

        await assert.rejects(rsbuild.build(), /TypeScript compilation failed/);
    });

    it('recompiles .ts and re-emits .ets files as they change in dev', async () => {
        const dir = copyFixture('dev');
        const rsbuild = await rsbuildFor(dir);
        const mainJs = path.join(dir, 'out', 'main.js');
        const { server, port } = await rsbuild.startDevServer();
        try {
            const bundle = async () => (await fetch(`http://localhost:${port}/static/js/index.js`)).text();
            await until('the first bundle', async () => (await bundle()).includes('{{ greeting }}'));
            // tsc --watch compiles everything once more before it watches; an edit made during
            // that compile goes unnoticed. Its rewrite of main.js marks the end of it.
            const firstWrite = fs.statSync(mainJs).mtimeMs;
            await until('tsc --watch to finish its first compile', () => fs.statSync(mainJs).mtimeMs !== firstWrite);

            const greeter = path.join(dir, 'src', 'greeter.ets');
            fs.writeFileSync(greeter, read(greeter).replace('{{ greeting }}, {{ name }}', '{{ greeting }} again, {{ name }}'));
            await until('greeter.js to be re-emitted', () => read(path.join(dir, 'out', 'greeter.js')).includes(' again, '));
            await until('the bundle to pick up the .ets change', async () => (await bundle()).includes(' again, '));

            const main = path.join(dir, 'src', 'main.ts');
            fs.writeFileSync(main, read(main).replace('main: ', 'edited main: '));
            await until('tsc --watch to recompile main.ts', () => read(mainJs).includes('edited main: '));
            await until('the bundle to pick up the .ts change', async () => (await bundle()).includes('edited main: '));

            const added = path.join(dir, 'src', 'added.ets');
            fs.writeFileSync(added, 'export const added = 1;\n');
            await until('a new .ets file to be emitted', () => fs.existsSync(path.join(dir, 'out', 'added.js')));
        } finally {
            await server.close();
        }
    });
});
