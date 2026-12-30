import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface TscCommandConfig {
    /** The tsconfig file, absolute. */
    project: string;
    /** The `tsc` script to run with Node. */
    bin: string;
    /** Pass `--runExternalCode`, which content mappers need. */
    runExternalCode: boolean;
}

/**
 * The `tsc` command line of a project. tsc prints to this process's own output, as it would in
 * a terminal, so its messages keep their format.
 */
export class TscCommand {
    constructor(readonly config: TscCommandConfig) { }

    /**
     * The `tsc` script of a TypeScript package as seen from a directory. `typescript` is the
     * package's name there, such as `typescript`, or an alias like `typescript-7`.
     */
    static resolveBin(target: { typescript: string; from: string; }): string {
        const require = createRequire(path.join(target.from, 'noop.js'));
        const manifestFile = require.resolve(`${target.typescript}/package.json`);
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.tsc;
        if (!bin) {
            throw new Error(`${target.typescript} (${manifestFile}) has no tsc command.`);
        }

        return path.join(path.dirname(manifestFile), bin);
    }

    /** Compiles once. Resolves to whether tsc reported no errors. */
    run(): Promise<boolean> {
        const child = this._spawn([]);

        return new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('exit', (code) => resolve(code === 0));
        });
    }

    /** Starts `tsc --watch`. Stop it with `kill()` on the returned process. */
    watch(): ChildProcess {
        return this._spawn(['--watch', '--preserveWatchOutput']);
    }

    /** The project's options as tsc resolves them (`--showConfig`), `extends` included. */
    async showConfig(): Promise<{ compilerOptions?: Record<string, unknown>; }> {
        const child = this._spawn(['--showConfig'], ['ignore', 'pipe', 'inherit']);
        const chunks: Buffer[] = [];
        for await (const chunk of child.stdout!) {
            chunks.push(chunk);
        }
        const code = child.exitCode ?? (await once(child, 'exit'))[0];
        if (code !== 0) {
            throw new Error(`tsc --showConfig failed for ${this.config.project}.`);
        }

        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }

    protected _spawn(extraArgs: string[], stdio: StdioOptions = 'inherit'): ChildProcess {
        const args = [this.config.bin, '-p', this.config.project, ...extraArgs];
        if (this.config.runExternalCode) {
            args.push('--runExternalCode');
        }

        return spawn(process.execPath, args, { stdio, cwd: path.dirname(this.config.project) });
    }
}
