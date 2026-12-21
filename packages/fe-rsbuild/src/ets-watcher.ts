import fs from 'node:fs';
import path from 'node:path';
import type { EtsProject, EtsProjectEmitter } from '@civkit/fe-tsmapper';

const ETS = '.ets';
/** Editors often write a file in several steps; emit once they are done. */
const SETTLE_MS = 50;

export interface EtsWatcherConfig {
    emitter: EtsProjectEmitter;
    project: EtsProject;
    /** Where problems and emitted files are reported. */
    log: {
        info(message: string): void;
        error(message: string): void;
    };
}

/**
 * Re-emits a project's `.ets` files as they change. tsc's own watch mode type-checks them but
 * never emits their JavaScript.
 *
 * It watches the tsconfig's directory. An `.ets` file the project does not list yet (a new
 * file) makes it read the tsconfig again, to see whether the project includes it now.
 */
export class EtsWatcher {
    protected _watcher?: fs.FSWatcher;
    protected readonly _pending = new Map<string, NodeJS.Timeout>();
    protected _project: EtsProject;

    constructor(readonly config: EtsWatcherConfig) {
        this._project = config.project;
    }

    get project(): EtsProject {
        return this._project;
    }

    start(): void {
        const dir = path.dirname(this._project.configFile);
        this._watcher = fs.watch(dir, { recursive: true }, (_event, name) => {
            if (name && path.extname(name) === ETS) {
                this._schedule(path.join(dir, name));
            }
        });
    }

    close(): void {
        this._watcher?.close();
        this._watcher = undefined;
        for (const timer of this._pending.values()) {
            clearTimeout(timer);
        }
        this._pending.clear();
    }

    protected _schedule(file: string): void {
        clearTimeout(this._pending.get(file));
        this._pending.set(file, setTimeout(() => {
            this._pending.delete(file);
            this._changed(file);
        }, SETTLE_MS));
    }

    protected _changed(file: string): void {
        if (!fs.existsSync(file)) {
            return;
        }
        if (!this._project.etsFiles.includes(file)) {
            this._project = this.config.emitter.load(this._project.configFile);
            if (!this._project.etsFiles.includes(file)) {
                return;
            }
        }
        const result = this.config.emitter.emitFile({ project: this._project, file });
        if (result.errors) {
            this.config.log.error(result.errors.trimEnd());

            return;
        }
        this.config.log.info(`emitted ${path.relative(path.dirname(this._project.configFile), file)}`);
    }
}
