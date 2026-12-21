import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { RsbuildPlugin, RsbuildPluginAPI } from '@rsbuild/core';
import type { EtsProject, EtsProjectEmitter, TypeScriptParser } from '@civkit/fe-tsmapper';
import { EtsWatcher } from './ets-watcher.ts';
import { TscCommand } from './tsc.ts';

export const PLUGIN_NAME = 'civkit:tsc';

/** Files tsc compiles itself. Any other file a project lists is handled by a content mapper. */
const COMPILED_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']);

export interface PluginCivTscOptions {
    /** The tsconfig to compile, or its directory, relative to the Rsbuild root. Default `tsconfig.json`. */
    project?: string;
    /**
     * The TypeScript package whose `tsc` runs, as resolved from the project's directory.
     * Default `typescript`. An alias works too, such as `typescript-7`.
     */
    typescript?: string;
}

/**
 * Compiles a project with tsc before Rsbuild bundles it, so the bundler only sees JavaScript.
 *
 * - `rsbuild build`: runs tsc once, then emits the project's `.ets` files (which tsc type-checks
 *   but never emits). Errors from either fail the build.
 * - `rsbuild dev` and `rsbuild build --watch`: the same first compile, which only reports
 *   errors; then `tsc --watch`, and re-emits each `.ets` file as it changes.
 *
 * `.ets` support needs `@civkit/fe-tsmapper` and TypeScript 7.1 or later. Without
 * `@civkit/fe-tsmapper` installed, the plugin runs tsc only.
 */
export function pluginCivTsc(options: PluginCivTscOptions = {}): RsbuildPlugin {
    return {
        name: PLUGIN_NAME,
        setup(api) {
            const session = new TscSession({ api, options });
            api.onBeforeCreateCompiler(() => session.compile());
            api.onBeforeBuild(({ isFirstCompile, isWatch }) => {
                if (!isFirstCompile) {
                    return;
                }
                if (!isWatch && !session.succeeded) {
                    throw new Error(`${PLUGIN_NAME}: TypeScript compilation failed; see the errors above.`);
                }
                if (isWatch) {
                    session.watch();
                }
            });
            // Rsbuild creates the dev compiler after the dev server is set up, so watching starts
            // once the first compile (which runs tsc first) is done.
            api.onAfterDevCompile(({ isFirstCompile }) => {
                if (isFirstCompile) {
                    session.watch();
                }
            });
            api.onCloseDevServer(() => session.close());
            api.onCloseBuild(() => session.close());
            api.onExit(() => session.close());
        },
    };
}

/** The `.ets` support of `@civkit/fe-tsmapper`, when it is installed. */
interface EtsSupport {
    parser: TypeScriptParser;
    emitter: EtsProjectEmitter;
}

/** One Rsbuild run's compiles and watchers. */
export class TscSession {
    /** Whether the last full compile reported no errors. */
    succeeded = false;
    protected _tsc?: TscCommand;
    protected _ets?: EtsSupport;
    protected _etsProject?: EtsProject;
    protected _tscWatch?: ChildProcess;
    protected _etsWatcher?: EtsWatcher;

    constructor(readonly config: { api: RsbuildPluginAPI; options: PluginCivTscOptions; }) { }

    /** The tsconfig file, absolute. */
    get configFile(): string {
        const project = path.resolve(this.config.api.context.rootPath, this.config.options.project ?? 'tsconfig.json');

        return fs.statSync(project).isDirectory() ? path.join(project, 'tsconfig.json') : project;
    }

    /** Compiles everything once: tsc, then the `.ets` files. */
    async compile(): Promise<void> {
        const configFile = this.configFile;
        this._ets ??= await loadEtsSupport();
        this._etsProject = this._ets?.emitter.load(configFile);
        this._tsc ??= new TscCommand({
            project: configFile,
            bin: TscCommand.resolveBin({ typescript: this.config.options.typescript ?? 'typescript', from: path.dirname(configFile) }),
            runExternalCode: this._usesContentMappers(),
        });

        const tscSucceeded = await this._tsc.run();
        const etsSucceeded = this._emitEts();
        this.succeeded = tscSucceeded && etsSucceeded;
    }

    /** Starts watching, once: `tsc --watch`, and the `.ets` files. */
    watch(): void {
        if (!this._tsc || this._tscWatch) {
            return;
        }
        this._tscWatch = this._tsc.watch();
        if (this._ets && this._etsProject?.etsFiles.length) {
            const logger = this.config.api.logger;
            this._etsWatcher = new EtsWatcher({
                emitter: this._ets.emitter,
                project: this._etsProject,
                log: {
                    info: (message) => logger.info(`[${PLUGIN_NAME}] ${message}`),
                    error: (message) => logger.error(`[${PLUGIN_NAME}] ${message}`),
                },
            });
            this._etsWatcher.start();
        }
    }

    close(): void {
        this._tscWatch?.kill();
        this._tscWatch = undefined;
        this._etsWatcher?.close();
        this._etsWatcher = undefined;
        this._ets?.parser.close();
        this._ets = undefined;
    }

    /** A project that lists files tsc does not compile itself has content mappers to run. */
    protected _usesContentMappers(): boolean {
        return !!this._etsProject?.fileNames.some((file) => !COMPILED_EXTENSIONS.has(path.extname(file)));
    }

    protected _emitEts(): boolean {
        if (!this._ets || !this._etsProject) {
            return true;
        }
        const result = this._ets.emitter.emit(this._etsProject);
        if (result.errors) {
            this.config.api.logger.error(`[${PLUGIN_NAME}] ${result.errors.trimEnd()}`);

            return false;
        }

        return true;
    }
}

async function loadEtsSupport(): Promise<EtsSupport | undefined> {
    try {
        import.meta.resolve('@civkit/fe-tsmapper');
    } catch {
        // Not installed: an optional peer.
        return undefined;
    }
    // Installed: any failure to load it is a real problem, so it is not caught.
    const tsmapper = await import('@civkit/fe-tsmapper');
    const parser = new tsmapper.TypeScriptParser();

    return { parser, emitter: new tsmapper.EtsProjectEmitter(parser) };
}
