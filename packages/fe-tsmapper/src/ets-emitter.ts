import fs from 'node:fs';
import path from 'node:path';
import { toRootedFilePath } from 'typescript/path';
import { formatDiagnostics, ScriptKind } from 'typescript/sync';
import type { CompilerOptions, Diagnostic } from 'typescript/sync';
import { isCallExpression, isExportDeclaration, isIdentifier, isImportDeclaration, isStringLiteral, SyntaxKind, type Node } from 'typescript/ast';
import type { TypeScriptParser } from './ets-source.ts';

const ETS = '.ets';
const SOURCE_MAP_COMMENT = '//# sourceMappingURL=';
const INLINE_SOURCE_MAP_PREFIX = 'data:application/json;base64,';

export interface EtsEmitResult {
    /** Files written, absolute. */
    written: string[];
    /** Problems found, formatted as tsc formats them. Nothing is written for a file with problems. */
    errors: string;
}

/** A project's configuration, as far as emitting its `.ets` files needs it. */
export interface EtsProject {
    /** The tsconfig file, absolute. */
    configFile: string;
    options: CompilerOptions;
    rootDir: string;
    /** All the project's files, absolute, `.ets` and content-mapped ones included. */
    fileNames: string[];
    /** The project's `.ets` files, absolute. */
    etsFiles: string[];
    /** Problems in the configuration, formatted as tsc formats them. */
    errors: string;
}

interface EtsOutput {
    js: string;
    map?: string;
}

interface TranspiledEts {
    file: string;
    output?: EtsOutput;
    diagnostics: Diagnostic[];
}

/**
 * Emits JavaScript for a project's `.ets` files, which tsc does not: TypeScript never emits
 * JavaScript for content-mapped files. Each file is transpiled on its own (no type-checking;
 * `tsc --runExternalCode` does that) with the project's compiler options, into the place tsc
 * would put it, and its `.ets` imports are rewritten to `.js`.
 *
 * Declarations are left to tsc, which emits them for `.ets` files from the checked program
 * (as `x.d.ts` with `"outputExtensions": { ".ets": ".js" }` on the mapper entry).
 */
export class EtsProjectEmitter {
    constructor(protected readonly parser: TypeScriptParser) { }

    /** `project` is a tsconfig file, or a directory holding `tsconfig.json`, as with `tsc -p`. */
    load(project: string): EtsProject {
        const api = this.parser.api;
        let configFile = path.resolve(project);
        if (fs.statSync(configFile).isDirectory()) {
            configFile = path.join(configFile, 'tsconfig.json');
        }
        const parsed = api.parseConfigFile(configFile);
        const options = parsed.options;
        const fileNames = parsed.fileNames.map((f) => path.resolve(f));

        return {
            configFile,
            options,
            rootDir: path.resolve(options.rootDir ?? path.dirname(configFile)),
            fileNames,
            etsFiles: fileNames.filter((f) => path.extname(f) === ETS),
            errors: parsed.errors?.length ? formatDiagnostics(parsed.errors, api) : '',
        };
    }

    /**
     * Emits every `.ets` file of a project (a tsconfig file or its directory). If any file has
     * problems, nothing is written.
     */
    emit(project: string | EtsProject): EtsEmitResult {
        const loaded = typeof project === 'string' ? this.load(project) : project;
        if (loaded.errors || !this._emitsJavaScript(loaded)) {
            return { written: [], errors: loaded.errors };
        }
        const transpiled = loaded.etsFiles.map((file) => this._transpile({ project: loaded, file }));
        const diagnostics = transpiled.flatMap((x) => x.diagnostics);
        if (diagnostics.length) {
            return { written: [], errors: formatDiagnostics(diagnostics, this.parser.api) };
        }

        return { written: transpiled.flatMap((x) => this._write({ project: loaded, ...x })), errors: '' };
    }

    /** Emits one `.ets` file of a loaded project, as after an edit. */
    emitFile(target: { project: EtsProject; file: string; }): EtsEmitResult {
        if (target.project.errors || !this._emitsJavaScript(target.project)) {
            return { written: [], errors: target.project.errors };
        }
        const transpiled = this._transpile(target);
        if (transpiled.diagnostics.length) {
            return { written: [], errors: formatDiagnostics(transpiled.diagnostics, this.parser.api) };
        }

        return { written: this._write({ project: target.project, ...transpiled }), errors: '' };
    }

    protected _emitsJavaScript(project: EtsProject): boolean {
        return !project.options.noEmit && !project.options.emitDeclarationOnly;
    }

    protected _transpile(target: { project: EtsProject; file: string; }): TranspiledEts {
        const { project, file } = target;
        const transpiled = this.parser.api.transpileModule(fs.readFileSync(file, 'utf8'), {
            // Named as the `.ts` it stands for, so the output and its map get `.js` names.
            fileName: file.slice(0, -ETS.length) + '.ts',
            compilerOptions: project.options,
            reportDiagnostics: true,
        });
        if (transpiled.diagnostics?.length) {
            const fileName = toRootedFilePath(file, undefined);

            return { file, diagnostics: transpiled.diagnostics.map((d) => ({ ...d, fileName })) };
        }
        const jsFile = this._outputPath({ file, rootDir: project.rootDir, outDir: project.options.outDir });

        return { file, diagnostics: [], output: this._finish({ file, jsFile, js: transpiled.outputText, map: transpiled.sourceMapText }) };
    }

    protected _write(target: { project: EtsProject; file: string; output?: EtsOutput; }): string[] {
        if (!target.output) {
            return [];
        }
        const jsFile = this._outputPath({ file: target.file, rootDir: target.project.rootDir, outDir: target.project.options.outDir });
        fs.mkdirSync(path.dirname(jsFile), { recursive: true });
        fs.writeFileSync(jsFile, target.output.js);
        if (target.output.map === undefined) {
            return [jsFile];
        }
        fs.writeFileSync(`${jsFile}.map`, target.output.map);

        return [jsFile, `${jsFile}.map`];
    }

    /** Where tsc would put a file's JavaScript: under `outDir` by its path from `rootDir`, or beside it. */
    protected _outputPath(target: { file: string; rootDir: string; outDir?: string; }): string {
        const jsName = path.basename(target.file, ETS) + '.js';
        if (!target.outDir) {
            return path.join(path.dirname(target.file), jsName);
        }
        const relative = path.relative(target.rootDir, path.dirname(target.file));
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error(`${target.file} is not under rootDir ${target.rootDir}.`);
        }

        return path.join(target.outDir, relative, jsName);
    }

    /** Rewrites `.ets` imports, and points the source map at the `.ets` source. */
    protected _finish(emitted: { file: string; jsFile: string; js: string; map?: string; }): EtsOutput {
        let js = this._rewriteSpecifiers(emitted.js, emitted.jsFile);
        let map = emitted.map;
        const lines = js.split('\n');
        const last = lines[lines.length - 1];
        if (last.startsWith(SOURCE_MAP_COMMENT)) {
            const url = last.slice(SOURCE_MAP_COMMENT.length);
            if (url.startsWith(INLINE_SOURCE_MAP_PREFIX)) {
                const inline = this._fixSourceMap({ map: Buffer.from(url.slice(INLINE_SOURCE_MAP_PREFIX.length), 'base64').toString('utf8'), ...emitted });
                lines[lines.length - 1] = SOURCE_MAP_COMMENT + INLINE_SOURCE_MAP_PREFIX + Buffer.from(inline, 'utf8').toString('base64');
            } else {
                lines[lines.length - 1] = `${SOURCE_MAP_COMMENT}${path.basename(emitted.jsFile)}.map`;
            }
            js = lines.join('\n');
        }
        if (map !== undefined) {
            map = this._fixSourceMap({ map, ...emitted });
        }

        return { js, map };
    }

    protected _fixSourceMap(target: { map: string; file: string; jsFile: string; }): string {
        const map = JSON.parse(target.map);
        map.file = path.basename(target.jsFile);
        if (!map.sourceRoot) {
            map.sources = [path.relative(path.dirname(target.jsFile), target.file).split(path.sep).join('/')];
        } else {
            map.sources = [path.basename(target.file)];
        }

        return JSON.stringify(map);
    }

    /**
     * Rewrites relative module specifiers ending in `.ets` to `.js`, in static imports and
     * exports, `import()` and `require()`. (On those lines, source map columns past the
     * specifier shift by the one character dropped.)
     */
    protected _rewriteSpecifiers(js: string, jsFile: string): string {
        const edits: number[] = [];
        this.parser.parse({ fileName: jsFile, text: js, scriptKind: ScriptKind.JS }, (sourceFile) => {
            const visit = (node: Node): void => {
                let specifier: Node | undefined;
                if (isImportDeclaration(node) || isExportDeclaration(node)) {
                    specifier = node.moduleSpecifier;
                } else if (isCallExpression(node)) {
                    const callee = node.expression;
                    const isImport = callee.kind === SyntaxKind.ImportKeyword;
                    const isRequire = isIdentifier(callee) && callee.text === 'require';
                    if (isImport || isRequire) {
                        specifier = node.arguments[0];
                    }
                }
                if (specifier && isStringLiteral(specifier) && isRelativeEts(specifier.text)) {
                    // The `.ets` ends just before the closing quote.
                    edits.push(specifier.end - 1 - ETS.length);
                }
                node.forEachChild(visit);
            };
            visit(sourceFile);
        });

        let out = js;
        for (const at of edits.sort((a, b) => b - a)) {
            out = out.slice(0, at) + '.js' + out.slice(at + ETS.length);
        }

        return out;
    }
}

function isRelativeEts(specifier: string): boolean {
    return (specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith(ETS);
}
