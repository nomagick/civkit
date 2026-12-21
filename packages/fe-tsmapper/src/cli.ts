#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { EtsProjectEmitter } from './ets-emitter.ts';
import { TypeScriptParser } from './ets-source.ts';

const USAGE = `Usage: civ-fe-ets [-p <tsconfig.json>] [--listEmittedFiles]

Emits JavaScript for the project's .ets files, which tsc does not emit.
Run it alongside \`tsc --runExternalCode\`, which type-checks them and emits their declarations.`;

const { values } = parseArgs({
    options: {
        project: { type: 'string', short: 'p', default: 'tsconfig.json' },
        listEmittedFiles: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
    },
});

if (values.help) {
    console.log(USAGE);
    process.exit(0);
}

const parser = new TypeScriptParser();
try {
    const result = new EtsProjectEmitter(parser).emit(values.project);
    if (result.errors) {
        process.stderr.write(result.errors);
        process.exitCode = 1;
    }
    if (values.listEmittedFiles) {
        for (const file of result.written) {
            console.log(`TSFILE: ${file}`);
        }
    }
} catch (err) {
    process.stderr.write(`civ-fe-ets: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
} finally {
    parser.close();
}
