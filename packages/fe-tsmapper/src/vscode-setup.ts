import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vsix, type ZipEntry } from './vsix.ts';

/** The grammar extension shipped in this package (`vscode-extension/`). */
const EXTENSION_DIR = fileURLToPath(new URL('../vscode-extension/', import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));

/** What the workspace settings map: `.ets` opens as TypeScript, `.tpl` as HTML. */
export const FILE_ASSOCIATIONS: Readonly<Record<string, string>> = {
    '*.ets': 'typescript',
    '*.tpl': 'html',
};

export interface SettingsResult {
    file: string;
    /** The file was written. When false, it holds comments, and `snippet` is for adding by hand. */
    written: boolean;
    snippet: string;
}

/**
 * Sets VS Code up for Civ-FE templates:
 * - a grammar extension highlighting `html` (as HTML) and `xhtml` / `svg` (as XML) tagged
 *   strings, and the JavaScript in `{{ }}` and template attributes; it also opens `.ets` as
 *   TypeScript and `.tpl` as HTML;
 * - workspace settings with the same file associations, for teammates without the extension.
 */
export class VscodeSetup {
    /** The extension's manifest, versioned as this package. */
    protected _extensionManifest(): Record<string, any> {
        const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'package.json'), 'utf8'));
        manifest.version = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')).version;

        return manifest;
    }

    /** The extension, packaged as a VSIX. */
    packVsix(): Buffer {
        const manifest = this._extensionManifest();
        const files: ZipEntry[] = [{ name: 'package.json', data: Buffer.from(JSON.stringify(manifest, null, 4), 'utf8') }];
        const syntaxes = path.join(EXTENSION_DIR, 'syntaxes');
        for (const name of fs.readdirSync(syntaxes).sort()) {
            files.push({ name: `syntaxes/${name}`, data: fs.readFileSync(path.join(syntaxes, name)) });
        }

        return vsix({
            publisher: manifest.publisher,
            name: manifest.name,
            version: manifest.version,
            displayName: manifest.displayName,
            description: manifest.description,
            engine: manifest.engines.vscode,
        }, files);
    }

    get extensionId(): string {
        const manifest = this._extensionManifest();

        return `${manifest.publisher}.${manifest.name}`;
    }

    /** Writes the VSIX to `file`. */
    writeVsix(file: string): string {
        const target = path.resolve(file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, this.packVsix());

        return target;
    }

    /**
     * Installs the extension with VS Code's command line (`code`, or `code-insiders`, ...).
     * Extra arguments, such as `--extensions-dir`, are passed on.
     */
    install(options: { code: string; extraArgs?: string[]; workDir: string; }): { status: number | null; output: string; } {
        const vsixFile = this.writeVsix(path.join(options.workDir, `${this.extensionId}.vsix`));
        const run = spawnSync(options.code, [...options.extraArgs ?? [], '--install-extension', vsixFile, '--force'], {
            encoding: 'utf8',
            // `code` is a shell script on Windows.
            shell: process.platform === 'win32',
        });
        if (run.error) {
            return { status: null, output: `Could not run ${options.code}: ${run.error.message}` };
        }

        return { status: run.status, output: `${run.stdout}${run.stderr}` };
    }

    /** Adds the file associations to a workspace's `.vscode/settings.json`, keeping what is there. */
    writeWorkspaceSettings(workspace: string): SettingsResult {
        const file = path.join(path.resolve(workspace), '.vscode', 'settings.json');
        const snippet = JSON.stringify({ 'files.associations': FILE_ASSOCIATIONS }, null, 4);
        let settings: Record<string, any> = {};
        if (fs.existsSync(file)) {
            try {
                settings = JSON.parse(fs.readFileSync(file, 'utf8'));
            } catch {
                // JSON with comments: rewriting it would drop them.
                return { file, written: false, snippet };
            }
        }
        settings['files.associations'] = { ...settings['files.associations'], ...FILE_ASSOCIATIONS };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(settings, null, 4) + '\n');

        return { file, written: true, snippet };
    }
}
