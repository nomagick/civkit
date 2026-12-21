import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { VscodeSetup } from '@civkit/fe-tsmapper';
import { packageRoot } from './helpers.ts';

const require = createRequire(import.meta.url);
const extensionDir = path.join(packageRoot, 'vscode-extension');

/** VS Code's bundled grammars, when VS Code is installed where its platform puts it. */
function findVscodeExtensions(): string | undefined {
    const candidates = [
        '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions',
        '/usr/share/code/resources/app/extensions',
        path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'resources', 'app', 'extensions'),
    ];

    return candidates.find((dir) => fs.existsSync(path.join(dir, 'typescript-basics')));
}

/** Reads back a stored zip: names and contents, checking each CRC. */
function readStoredZip(zip: Buffer): Map<string, Buffer> {
    const entries = new Map<string, Buffer>();
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    let at = zip.readUInt32LE(end + 16);
    for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
        assert.equal(zip.readUInt32LE(at), 0x02014b50);
        const crc = zip.readUInt32LE(at + 16);
        const size = zip.readUInt32LE(at + 24);
        const nameLength = zip.readUInt16LE(at + 28);
        const localAt = zip.readUInt32LE(at + 42);
        const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
        const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
        const data = zip.subarray(dataAt, dataAt + size);
        assert.equal(crc32(data), crc, name);
        entries.set(name, data);
        at += 46 + nameLength;
    }

    return entries;
}

describe('VS Code setup', () => {
    const setup = new VscodeSetup();

    it('packs the grammar extension as a VSIX, versioned as this package', () => {
        const entries = readStoredZip(setup.packVsix());
        assert.deepEqual([...entries.keys()], [
            '[Content_Types].xml',
            'extension.vsixmanifest',
            'extension/package.json',
            'extension/extension.js',
            'extension/icon.png',
            'extension/icon.svg',
            'extension/icons/ets.svg',
            'extension/language-configuration.json',
            'extension/syntaxes/ets.tmLanguage.json',
            'extension/syntaxes/tagged-template.tmLanguage.json',
            'extension/syntaxes/template-expression.tmLanguage.json',
            'extension/syntaxes/template-holes.tmLanguage.json',
        ]);
        const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
        assert.equal(JSON.parse(entries.get('extension/package.json')!.toString('utf8')).version, version);
        assert.ok(entries.get('extension.vsixmanifest')!.toString('utf8').includes(`Id="civ-fe-templates" Version="${version}" Publisher="civkit"`));
        // The extension's icon, and the .ets file icon.
        assert.ok(entries.get('extension.vsixmanifest')!.toString('utf8').includes('<Icon>extension/icon.png</Icon>'));
        assert.equal(entries.get('extension/icon.png')!.subarray(1, 4).toString('latin1'), 'PNG');
        const manifest = JSON.parse(entries.get('extension/package.json')!.toString('utf8'));
        const ets = manifest.contributes.languages.find((l: { id: string; }) => l.id === 'civ-ets');
        assert.ok(entries.has(`extension/${ets.icon.dark.slice(2)}`) && entries.has(`extension/${ets.icon.light.slice(2)}`));
        assert.deepEqual(entries.get('extension/syntaxes/tagged-template.tmLanguage.json'), fs.readFileSync(path.join(extensionDir, 'syntaxes', 'tagged-template.tmLanguage.json')));
    });

    it('registers the mapped extensions with the TypeScript 7 extension', async () => {
        const script = require(path.join(extensionDir, 'extension.js'));
        const registered: unknown[] = [];
        const disposable = { dispose() { } };
        const fakeVscode = {
            extensions: {
                getExtension: (id: string) => id === 'TypeScriptTeam.native-preview' ? {
                    activate: async () => ({ registerContentMappers: (...args: unknown[]) => (registered.push(args), disposable) }),
                } : undefined,
            },
        };
        const context = { subscriptions: [] as unknown[] };
        await script.activate(context, fakeVscode);
        // The same extensions as the mapper's manifest.
        const mapper = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).typescript.contentMapper;
        assert.deepEqual(registered, [['civkit.civ-fe-templates', [{ extensions: script.MAPPED_EXTENSIONS }]]]);
        assert.deepEqual([...script.MAPPED_EXTENSIONS].sort(), [...mapper.extensions].sort());
        assert.deepEqual(context.subscriptions, [disposable]);

        // Without the TypeScript 7 extension: nothing to do.
        const quiet = { subscriptions: [] as unknown[] };
        await script.activate(quiet, { extensions: { getExtension: () => undefined } });
        assert.deepEqual(quiet.subscriptions, []);
    });

    it('adds file associations to workspace settings, keeping what is there', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-vscode-test-'));
        try {
            fs.mkdirSync(path.join(dir, '.vscode'));
            const file = path.join(dir, '.vscode', 'settings.json');
            // `.ets` as `typescript` makes the TypeScript 7 extension sync each edit twice: removed.
            fs.writeFileSync(file, JSON.stringify({ 'editor.tabSize': 4, 'files.associations': { '*.foo': 'bar', '*.ets': 'typescript' } }));
            assert.equal(setup.writeWorkspaceSettings(dir).written, true);
            assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
                'editor.tabSize': 4,
                'files.associations': { '*.foo': 'bar', '*.tpl': 'html' },
            });

            fs.writeFileSync(file, '{\n    // mine\n    "editor.tabSize": 2\n}\n');
            const result = setup.writeWorkspaceSettings(dir);
            assert.equal(result.written, false);
            assert.ok(fs.readFileSync(file, 'utf8').includes('// mine'));
            assert.ok(result.snippet.includes('"*.tpl": "html"'));
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    const code = spawnSync('code', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
    it('installs with VS Code\'s command line', { skip: code.status === 0 ? false : 'VS Code\'s `code` command is not available' }, () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civ-fe-vscode-test-'));
        try {
            const extensionsDir = path.join(dir, 'extensions');
            const result = setup.install({ code: 'code', extraArgs: ['--extensions-dir', extensionsDir], workDir: dir });
            assert.equal(result.status, 0, result.output);
            const list = spawnSync('code', ['--extensions-dir', extensionsDir, '--list-extensions'], { encoding: 'utf8', shell: process.platform === 'win32' });
            assert.ok(list.stdout.includes(setup.extensionId), list.stdout);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('template grammars', async () => {
    const vscodeExtensions = findVscodeExtensions();
    const skip = vscodeExtensions ? false : 'VS Code (for its TypeScript, HTML and XML grammars) is not installed';

    /** Tokenizes `lines` in `scope`, with VS Code's grammars plus ours: `[text, scopes]` per token. */
    async function tokenize(scope: string, lines: string[]): Promise<[string, string][]> {
        const vsctm = require('vscode-textmate');
        const oniguruma = require('vscode-oniguruma');
        await oniguruma.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
        const files: Record<string, string> = {
            'source.ts': path.join(vscodeExtensions!, 'typescript-basics', 'syntaxes', 'TypeScript.tmLanguage.json'),
            'source.js': path.join(vscodeExtensions!, 'javascript', 'syntaxes', 'JavaScript.tmLanguage.json'),
            'text.html.basic': path.join(vscodeExtensions!, 'html', 'syntaxes', 'html.tmLanguage.json'),
            'text.xml': path.join(vscodeExtensions!, 'xml', 'syntaxes', 'xml.tmLanguage.json'),
            'source.css': path.join(vscodeExtensions!, 'css', 'syntaxes', 'css.tmLanguage.json'),
            'source.ets': path.join(extensionDir, 'syntaxes', 'ets.tmLanguage.json'),
            'inline.civ-fe.tagged-template': path.join(extensionDir, 'syntaxes', 'tagged-template.tmLanguage.json'),
            'inline.civ-fe.template-holes': path.join(extensionDir, 'syntaxes', 'template-holes.tmLanguage.json'),
            'inline.civ-fe.template-expression': path.join(extensionDir, 'syntaxes', 'template-expression.tmLanguage.json'),
        };
        const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'package.json'), 'utf8'));
        const registry = new vsctm.Registry({
            onigLib: Promise.resolve({
                createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
                createOnigString: (text: string) => new oniguruma.OnigString(text),
            }),
            loadGrammar: async (name: string) => files[name] ? vsctm.parseRawGrammar(fs.readFileSync(files[name], 'utf8'), files[name]) : null,
            getInjections: (name: string) => manifest.contributes.grammars
                .filter((g: { injectTo?: string[]; }) => g.injectTo?.includes(name))
                .map((g: { scopeName: string; }) => g.scopeName),
        });
        const grammar = await registry.loadGrammar(scope);
        const tokens: [string, string][] = [];
        let state = vsctm.INITIAL;
        for (const line of lines) {
            const result = grammar.tokenizeLine(line, state);
            for (const token of result.tokens) {
                tokens.push([line.slice(token.startIndex, token.endIndex), token.scopes.join(' ')]);
            }
            state = result.ruleStack;
        }

        return tokens;
    }

    const scopeOf = (tokens: [string, string][], text: string) => tokens.find(([t]) => t === text)?.[1] ?? `(no token ${JSON.stringify(text)})`;

    it('highlights html`` as HTML, with JavaScript in {{ }} and template attributes', { skip }, async () => {
        const tokens = await tokenize('source.ts', ['@Template(html<TaskItem>`<li :class="{ done: task.done }" lang="plain">{{ task.title }}</li>`)']);
        assert.match(scopeOf(tokens, 'TaskItem'), /meta\.type\.parameters\.ts/);
        assert.match(scopeOf(tokens, 'li'), /meta\.embedded\.block\.html .*entity\.name\.tag\.html/);
        assert.match(scopeOf(tokens, ':class'), /entity\.other\.attribute-name\.civ-fe/);
        assert.match(scopeOf(tokens, 'done'), /meta\.embedded\.expression\.civ-fe source\.js/);
        assert.match(scopeOf(tokens, 'plain'), /string\.quoted\.double\.html/);
        assert.match(scopeOf(tokens, 'title'), /meta\.embedded\.expression\.civ-fe source\.js .*variable\.other\.property\.js/);
    });

    it('highlights xhtml`` and svg`` as XML, every template attribute included', { skip }, async () => {
        const tokens = await tokenize('source.ts', ['const s = svg`<circle *if="r > 0" :cx="x" class="c"/>`;']);
        assert.match(scopeOf(tokens, 'circle'), /meta\.embedded\.block\.xml .*entity\.name\.tag\.localname\.xml/);
        assert.match(scopeOf(tokens, ':cx'), /entity\.other\.attribute-name\.civ-fe/);
        assert.match(scopeOf(tokens, 'x'), /source\.js/);
        assert.match(scopeOf(tokens, 'c'), /string\.quoted\.double\.xml/);
    });

    it('highlights css`` as CSS, native nesting included', { skip }, async () => {
        const tokens = await tokenize('source.ts', ['const s = css`:host { color: red; & .title { font-weight: ${w}; } }`;']);
        assert.match(scopeOf(tokens, 'color'), /meta\.embedded\.block\.css .*support\.type\.property-name\.css/);
        assert.match(scopeOf(tokens, 'title'), /meta\.embedded\.block\.css .*entity\.other\.attribute-name\.class\.css/);
        assert.match(scopeOf(tokens, 'w'), /meta\.template\.expression\.ts/);
    });

    it('leaves other template strings alone, and keeps ${} holes TypeScript', { skip }, async () => {
        const tokens = await tokenize('source.ts', ['const a = `{{ plain }}`, b = html`<p title="${tip}">${value}</p>`;']);
        assert.doesNotMatch(scopeOf(tokens, '{{ plain }}'), /civ-fe/);
        assert.match(scopeOf(tokens, 'value'), /meta\.template\.expression\.ts/);
        assert.match(scopeOf(tokens, 'tip'), /meta\.template\.expression\.ts/);
    });

    it('highlights .ets files as TypeScript, templates included', { skip }, async () => {
        const tokens = await tokenize('source.ets', ['export class A { private n = 1; t = html`<p :title="n">{{ n }}</p>`; }']);
        assert.match(scopeOf(tokens, 'class'), /^source\.ets .*storage\.type\.class\.ts/);
        assert.match(scopeOf(tokens, 'p'), /meta\.embedded\.block\.html .*entity\.name\.tag\.html/);
        assert.match(scopeOf(tokens, ':title'), /entity\.other\.attribute-name\.civ-fe/);
    });

    it('declares .ets as a language of its own, not typescript', () => {
        const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'package.json'), 'utf8'));
        const ets = manifest.contributes.languages.find((l: { extensions?: string[]; }) => l.extensions?.includes('.ets'));
        assert.equal(ets.id, 'civ-ets');
    });

    it('highlights template expressions in .html files', { skip }, async () => {
        const tokens = await tokenize('text.html.basic', ['<p $ref="keep" @@keydown="k($event)" bind:title="t">Hi {{ user.name }}</p>']);
        for (const name of ['$ref', '@@keydown', 'bind:title']) {
            assert.match(scopeOf(tokens, name), /entity\.other\.attribute-name\.civ-fe/);
        }
        assert.match(scopeOf(tokens, '$event'), /source\.js/);
        assert.match(scopeOf(tokens, 'user'), /meta\.embedded\.expression\.civ-fe source\.js/);
    });
});
