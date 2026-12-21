import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vsix, type ZipEntry } from './vsix.ts';

/** The grammar extension shipped in this package (`vscode-extension/`). */
const EXTENSION_DIR = fileURLToPath(new URL('../vscode-extension/', import.meta.url));
const PACKAGE_JSON = fileURLToPath(new URL('../package.json', import.meta.url));

/** What the workspace settings map: `.tpl` opens as HTML. */
export const FILE_ASSOCIATIONS: Readonly<Record<string, string>> = {
    '*.tpl': 'html',
};

/**
 * Associations removed from workspace settings. With `.ets` opened as `typescript`, the
 * TypeScript 7 extension syncs it twice (as TypeScript, and as a content-mapped file): each edit
 * reaches the language server twice, and its copy of the file goes wrong.
 */
export const HARMFUL_ASSOCIATIONS: Readonly<Record<string, string>> = {
    '*.ets': 'typescript',
};

export interface SettingsResult {
    file: string;
    /** The file was written. When false, it holds comments, and `snippet` is for adding by hand. */
    written: boolean;
    snippet: string;
}

/**
 * Sets VS Code up for Civ-FE templates:
 * - an extension highlighting `html` (as HTML), `xhtml` / `svg` (as XML) and `css` tagged strings, and
 *   the JavaScript in `{{ }}` and template attributes; it also highlights `.ets` as TypeScript (as
 *   a language of its own, `civ-ets`), opens `.tpl` as HTML, and registers the mapped extensions
 *   with the TypeScript 7 extension, so its language server serves those files;
 * - workspace settings opening `.tpl` as HTML, for teammates without the extension.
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
        const entries = fs.readdirSync(EXTENSION_DIR, { recursive: true, withFileTypes: true })
            .filter((x) => x.isFile())
            .map((x) => path.relative(EXTENSION_DIR, path.join(x.parentPath, x.name)).split(path.sep).join('/'))
            .filter((name) => name !== 'package.json')
            .sort();
        for (const name of entries) {
            files.push({ name, data: fs.readFileSync(path.join(EXTENSION_DIR, name)) });
        }

        return vsix({
            publisher: manifest.publisher,
            name: manifest.name,
            version: manifest.version,
            displayName: manifest.displayName,
            description: manifest.description,
            engine: manifest.engines.vscode,
            icon: manifest.icon,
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

    /**
     * Adds the file associations to a workspace's `.vscode/settings.json`, keeping what is there,
     * and removes the {@link HARMFUL_ASSOCIATIONS}.
     */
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
        const associations = { ...settings['files.associations'], ...FILE_ASSOCIATIONS };
        for (const [pattern, language] of Object.entries(HARMFUL_ASSOCIATIONS)) {
            if (associations[pattern] === language) {
                delete associations[pattern];
            }
        }
        settings['files.associations'] = associations;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(settings, null, 4) + '\n');

        return { file, written: true, snippet };
    }
}
