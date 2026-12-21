import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EtsProjectEmitter, TypeScriptParser } from '@civkit/fe-tsmapper';
import { fixturesDir, linkMapperInto, packageRoot, tscBin } from './helpers.ts';

const cli = path.join(packageRoot, 'build', 'cli.js');

function run(args: string[], cwd: string) {
    return spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
}

describe('civ-fe-ets', () => {
    it('emits runnable JavaScript for .ets files, next to what tsc emits', () => {
        const project = path.join(fixturesDir, 'emit');
        const out = path.join(project, 'out');
        fs.rmSync(out, { recursive: true, force: true });
        linkMapperInto(project);

        const tsc = run([tscBin, '-p', '.', '--runExternalCode', '--pretty', 'false'], project);
        assert.equal(tsc.stdout + tsc.stderr, '');
        // tsc emits declarations for .ets files, but no JavaScript.
        assert.ok(fs.existsSync(path.join(out, 'greeter.d.ts')));
        assert.ok(!fs.existsSync(path.join(out, 'greeter.js')));

        const emit = run([cli, '-p', '.', '--listEmittedFiles'], project);
        assert.equal(emit.status, 0, emit.stderr);
        assert.deepEqual(emit.stdout.trim().split('\n').map((line) => path.relative(out, line.slice('TSFILE: '.length))).sort(), [
            'greeter.js', 'greeter.js.map', 'util.js', 'util.js.map',
        ]);

        const greeter = fs.readFileSync(path.join(out, 'greeter.js'), 'utf8');
        assert.ok(greeter.includes("from './util.js'"), greeter);
        assert.ok(greeter.includes("from './tags.js'"), greeter);
        assert.ok(greeter.endsWith('//# sourceMappingURL=greeter.js.map\n') || greeter.endsWith('//# sourceMappingURL=greeter.js.map'), greeter);
        const map = JSON.parse(fs.readFileSync(path.join(out, 'greeter.js.map'), 'utf8'));
        assert.equal(map.file, 'greeter.js');
        assert.deepEqual(map.sources, ['../src/greeter.ets']);

        const main = run([path.join(out, 'main.js')], project);
        assert.equal(main.status, 0, main.stderr);
        assert.deepEqual(main.stdout.trim().split('\n'), [
            'Hello, WORLD',
            '<p>{{ greeting }}, {{ shout(name) }}</p>',
            'DYNAMIC',
        ]);
    });

    it('writes nothing and fails when an .ets file does not parse', () => {
        const project = path.join(fixturesDir, 'emit-broken');
        const out = path.join(project, 'out');
        fs.rmSync(out, { recursive: true, force: true });
        linkMapperInto(project);

        const emit = run([cli, '-p', 'tsconfig.json'], project);
        assert.equal(emit.status, 1);
        assert.match(emit.stderr, /broken\.ets.*error TS1109: Expression expected\./);
        assert.ok(!fs.existsSync(out));
    });
});

describe('EtsProjectEmitter', () => {
    it('loads a project and emits a single .ets file of it', () => {
        const project = path.join(fixturesDir, 'emit');
        const out = path.join(project, 'out');
        fs.rmSync(out, { recursive: true, force: true });
        const parser = new TypeScriptParser();
        try {
            const emitter = new EtsProjectEmitter(parser);
            const loaded = emitter.load(project);
            assert.equal(loaded.errors, '');
            assert.equal(loaded.configFile, path.join(project, 'tsconfig.json'));
            assert.deepEqual(loaded.etsFiles.map((f) => path.relative(project, f)).sort(), ['src/greeter.ets', 'src/util.ets']);

            const result = emitter.emitFile({ project: loaded, file: path.join(project, 'src', 'util.ets') });
            assert.equal(result.errors, '');
            assert.deepEqual(result.written.map((f) => path.relative(out, f)), ['util.js', 'util.js.map']);
            assert.ok(!fs.existsSync(path.join(out, 'greeter.js')));
        } finally {
            parser.close();
        }
    });

    it('reports a single file that does not parse, and writes nothing for it', () => {
        const project = path.join(fixturesDir, 'emit-broken');
        const out = path.join(project, 'out');
        fs.rmSync(out, { recursive: true, force: true });
        const parser = new TypeScriptParser();
        try {
            const emitter = new EtsProjectEmitter(parser);
            const loaded = emitter.load(path.join(project, 'tsconfig.json'));
            const broken = emitter.emitFile({ project: loaded, file: path.join(project, 'src', 'broken.ets') });
            assert.match(broken.errors, /broken\.ets.*error TS1109: Expression expected\./);
            assert.deepEqual(broken.written, []);
            const fine = emitter.emitFile({ project: loaded, file: path.join(project, 'src', 'fine.ets') });
            assert.equal(fine.errors, '');
            assert.deepEqual(fine.written.map((f) => path.basename(f)), ['fine.js', 'fine.js.map']);
        } finally {
            parser.close();
        }
    });
});
