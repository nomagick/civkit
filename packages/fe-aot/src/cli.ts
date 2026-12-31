#!/usr/bin/env node
/// <reference types="node" />
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const FE_SPECIFIER = /^@civkit\/fe(\/|$)/;
const CORE_SPECIFIER = /^@civkit\/core(\/|$)/;

function registerModuleResolver(resolveExtensionless: boolean): void {
    registerHooks({
        resolve(specifier, inputContext, nextResolve) {
            // Components run as in a browser (on jsdom): core's `#` imports and conditional exports take their browser
            // side. Only there, so that jsdom and the rest of Node.js-side dependencies resolve as usual.
            const context = (specifier.startsWith('#') || CORE_SPECIFIER.test(specifier)) && !inputContext.conditions?.includes('browser') ?
                { ...inputContext, conditions: [...(inputContext.conditions ?? []), 'browser'] } :
                inputContext;
            if (!context.conditions?.includes('require') && FE_SPECIFIER.test(specifier)) {
                try {
                    return nextResolve(specifier, context);
                } catch {
                    return nextResolve(specifier, { ...context, parentURL: import.meta.url });
                }
            }
            if (
                resolveExtensionless &&
                !context.conditions?.includes('require') &&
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
            return nextResolve(specifier, context);
        },
    });
}

const USAGE = `civ-fe-aot [options] <file-or-glob...>

Options:
  -o, --out <file>               Write generated expressions module to <file> (default: stdout)
      --import-from <specifier>  Module specifier for CivComponent/resolveScope (default: @civkit/fe)
      --cwd <dir>                Base directory for resolving globs/paths
      --no-recursive             Do not walk @ResolveComponents child graphs and prototype chains
      --no-auto-register         Do not call registerExpressions() automatically on import
      --jit-fallback <policy>    ignore | warn | throw: runtime action when an expression misses the AOT cache
      --no-dom                   Do not bootstrap jsdom if DOMParser is absent
      --no-resolve-extensionless Do not resolve extensionless relative ESM imports in user modules
  -h, --help                     Show this help
`;

const JIT_FALLBACK_POLICIES = ['ignore', 'warn', 'throw'] as const;

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        allowNegative: true,
        options: {
            'out': { type: 'string', short: 'o' },
            'import-from': { type: 'string', default: '@civkit/fe' },
            'cwd': { type: 'string' },
            'recursive': { type: 'boolean', default: true },
            'auto-register': { type: 'boolean', default: true },
            'jit-fallback': { type: 'string' },
            'dom': { type: 'boolean', default: true },
            'resolve-extensionless': { type: 'boolean', default: true },
            'help': { type: 'boolean', short: 'h' },
        },
    });

    if (values.help) {
        process.stdout.write(USAGE);
        return;
    }
    if (!positionals.length) {
        throw new Error(`Please provide at least one file path or glob pattern.\n\n${USAGE}`);
    }
    const jitFallback = values['jit-fallback'];
    if (jitFallback !== undefined && !(JIT_FALLBACK_POLICIES as readonly string[]).includes(jitFallback)) {
        throw new Error(`Invalid --jit-fallback: ${jitFallback}. Expected one of: ${JIT_FALLBACK_POLICIES.join(', ')}.`);
    }

    const patterns = positionals;
    registerModuleResolver(values['resolve-extensionless']);

    const { compileComponentFiles } = await import('./compile-files.ts');

    const res = await compileComponentFiles(patterns, {
        cwd: values.cwd,
        outFile: values.out,
        runtimeImportSource: values['import-from'],
        recursive: values.recursive,
        autoRegister: values['auto-register'],
        jitFallback: jitFallback as typeof JIT_FALLBACK_POLICIES[number] | undefined,
        setupDom: values.dom,
    });

    if (res.outFile) {
        process.stderr.write(
            `civ-fe-aot: compiled ${res.expressionCount} expression(s) and ${res.generatorCount} generator(s) ` +
            `from ${res.components.length} component(s) across ${res.files.length} file(s) -> ${res.outFile}\n`,
        );
    } else {
        process.stdout.write(res.code);
    }
}

main().then(
    () => process.exit(process.exitCode ?? 0),
    (err: unknown) => {
        process.stderr.write(`civ-fe-aot error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
    },
);
