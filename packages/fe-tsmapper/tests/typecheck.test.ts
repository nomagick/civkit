import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixturesDir, offsetOf, tscBin } from './helpers.ts';

/** Type-checks a fixture project through the mapper, as `tsc --runExternalCode` does. */
function check(project: string) {
    const run = spawnSync(process.execPath, [tscBin, '-p', path.join(fixturesDir, project), '--runExternalCode', '--pretty', 'false'], {
        cwd: path.join(fixturesDir, project),
        encoding: 'utf8',
    });
    const errors = run.stdout.split('\n')
        // Diagnostic lines: `file(line,col): error CODE: message`; continuation lines are indented.
        .filter((line) => line && !line.startsWith(' '))
        .map((line) => {
            const open = line.indexOf('(');
            const close = line.indexOf(')', open);
            const [lineNo, col] = line.slice(open + 1, close).split(',').map(Number);
            const rest = line.slice(close + 2).trim();
            const code = rest.slice('error '.length, rest.indexOf(':'));

            return { file: line.slice(0, open), line: lineNo, col, code };
        });

    return { status: run.status, errors, output: run.stdout + run.stderr };
}

/** `file(line,col)` of the `nth` occurrence of `needle` in a fixture file. */
function at(project: string, file: string, needle: string, nth: number = 0) {
    const text = fs.readFileSync(path.join(fixturesDir, project, file), 'utf8');
    const offset = offsetOf(text, needle, nth);
    const before = text.slice(0, offset).split('\n');

    return { file, line: before.length, col: before[before.length - 1].length + 1 };
}

describe('type-checking templates through tsc --runExternalCode', () => {
    it('accepts a correct project: .ets and .html templates, private members, narrowing, loop variables', () => {
        const { status, output } = check('project');
        assert.equal(output, '');
        assert.equal(status, 0);
    });

    it('reports each template mistake on the template text', () => {
        const { errors, output } = check('errors');
        const widget = 'src/widget.ets';
        const bindings = 'src/bindings.ets';
        assert.deepEqual(errors, [
            // `.prop` against the element's property, or the child component's; `:attr` as the attribute's text.
            { ...at('errors', bindings, 'count" .valu'), code: 'TS2345' },
            { ...at('errors', bindings, 'valu='), code: 'TS2551' },
            { ...at('errors', bindings, 'maybe" .checked'), code: 'TS2345' },
            { ...at('errors', bindings, 'items" :title'), code: 'TS2345' },
            { ...at('errors', bindings, 'colr'), code: 'TS2353' },
            { ...at('errors', bindings, 'count"></p>'), code: 'TS2345' },
            { ...at('errors', bindings, 'label" .secret'), code: 'TS2345' },
            { ...at('errors', bindings, 'count" .missing-prop'), code: 'TS2345' },
            { ...at('errors', bindings, 'missing-prop'), code: 'TS2339' },
            // A handler whose value is a function: it must take the event, or for `$ref` the element.
            { ...at('errors', bindings, 'onSave" @keydown'), code: 'TS2769' },
            { ...at('errors', bindings, 'onInput"></button>'), code: 'TS2769' },
            // Called with the component as `this`, not the store.
            { ...at('errors', bindings, 'store.save" @dblclick'), code: 'TS2769' },
            { ...at('errors', bindings, 'onKey" @change'), code: 'TS2769' },
            { ...at('errors', bindings, 'maybe ? onSave'), code: 'TS2769' },
            { ...at('errors', 'src/panel-view.html', 'notOnPanel'), code: 'TS7053' },
            // An `@Emits` argument that is not a map of event classes, reported where it is written.
            { ...at('errors', widget, '{ wrongKind'), code: 'TS2345' },
            { ...at('errors', widget, 'missingAfterEntity'), code: 'TS2339' },
            { ...at('errors', widget, 'missingName'), code: 'TS2339' },
            { ...at('errors', widget, 'toUpperCase'), code: 'TS2339' },
            { ...at('errors', widget, 'length', 0), code: 'TS2540' },
            { ...at('errors', widget, 'key'), code: 'TS2339' },
            { ...at('errors', widget, 'nope'), code: 'TS2339' },
            { ...at('errors', widget, 'notOnNumber'), code: 'TS2339' },
            { ...at('errors', widget, 'detachedMissing'), code: 'TS7053' },
            { ...at('errors', 'src/wrong-export.html', 'NoSuchPanel'), code: 'TS2305' },
        ], output);
    });

    it('reports expressions the runtime cannot compile as syntax errors', () => {
        const { errors, output } = check('syntax');
        assert.deepEqual(errors, [
            { ...at('syntax', 'src/model.ets', 'count + 1'), code: 'civ9001' },
            { ...at('syntax', 'src/syntax.ets', ' }}'), code: 'civ9001' },
        ], output);
    });
});
