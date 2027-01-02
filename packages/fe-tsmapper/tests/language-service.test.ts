import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixturesDir, linkMapperInto, offsetOf, tscBin } from './helpers.ts';

/** Just enough of an LSP client to drive `tsc --lsp --stdio`. */
class LspClient {
    protected _proc: ChildProcess;
    protected _buffer = Buffer.alloc(0);
    protected _nextId = 1;
    protected _pending = new Map<number, (message: any) => void>();

    constructor(readonly root: string) {
        this._proc = spawn(process.execPath, [tscBin, '--lsp', '--stdio'], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
        this._proc.stdout!.on('data', (chunk: Buffer) => this._receive(chunk));
    }

    protected _receive(chunk: Buffer) {
        this._buffer = Buffer.concat([this._buffer, chunk]);
        for (; ;) {
            const headerEnd = this._buffer.indexOf('\r\n\r\n');
            if (headerEnd < 0) {
                return;
            }
            const length = Number(this._buffer.subarray(0, headerEnd).toString('ascii').split(':')[1]);
            if (this._buffer.length < headerEnd + 4 + length) {
                return;
            }
            const message = JSON.parse(this._buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8'));
            this._buffer = this._buffer.subarray(headerEnd + 4 + length);
            if (message.method && message.id !== undefined) {
                // A server request (configuration, registration): answer it emptily.
                const result = message.method === 'workspace/configuration' ? message.params.items.map(() => null) : null;
                this._write({ jsonrpc: '2.0', id: message.id, result });
            } else if (message.id !== undefined && this._pending.has(message.id)) {
                this._pending.get(message.id)!(message);
                this._pending.delete(message.id);
            }
        }
    }

    protected _write(message: object) {
        const body = Buffer.from(JSON.stringify(message), 'utf8');
        this._proc.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
        this._proc.stdin!.write(body);
    }

    request(method: string, params?: unknown): Promise<any> {
        const id = this._nextId++;

        return new Promise((resolve, reject) => {
            this._pending.set(id, (message) => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
            this._write(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params });
        });
    }

    /** Resolves once hovering `needle` in `file` answers: the project, and its mapper, are loaded. */
    async ready(file: string, needle: string) {
        for (; ;) {
            const result = await this.request('textDocument/hover', { textDocument: { uri: this.uri(file) }, position: this.position(file, needle) }).catch(() => null);
            if (result) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }

    notify(method: string, params?: unknown) {
        this._write(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params });
    }

    uri(file: string) {
        return pathToFileURL(path.join(this.root, file)).href;
    }

    async start(files: string[]) {
        await this.request('initialize', {
            processId: process.pid,
            rootUri: pathToFileURL(this.root).href,
            workspaceFolders: [{ uri: pathToFileURL(this.root).href, name: 'fixture' }],
            // Definition links carry the span the editor underlines: `originSelectionRange`.
            capabilities: { textDocument: { definition: { linkSupport: true } } },
            initializationOptions: { runExternalCode: true },
        });
        this.notify('initialized', {});
        for (const file of files) {
            const languageId = file.endsWith('.html') ? 'html' : 'typescript';
            this.notify('textDocument/didOpen', {
                textDocument: { uri: this.uri(file), languageId, version: 1, text: fs.readFileSync(path.join(this.root, file), 'utf8') },
            });
        }
    }

    /** The LSP position of the `nth` `needle` in a file. */
    position(file: string, needle: string, nth: number = 0) {
        const text = fs.readFileSync(path.join(this.root, file), 'utf8');
        const before = text.slice(0, offsetOf(text, needle, nth)).split('\n');

        return { line: before.length - 1, character: before[before.length - 1].length };
    }

    /**
     * A position inside the `nth` `needle`, as an editor's cursor usually is. (A position exactly
     * at an identifier's first character, right after other template text, falls on the boundary
     * between two mapped segments, and TypeScript resolves it to the earlier one: rename refuses.)
     */
    inside(file: string, needle: string, nth: number = 0) {
        const at = this.position(file, needle, nth);

        return { line: at.line, character: at.character + 1 };
    }

    async stop() {
        try {
            await this.request('shutdown');
            this.notify('exit');
        } finally {
            this._proc.kill();
        }
    }
}

/** `file@line:character` of each location or edit, for comparison. */
const where = (uri: string, range: { start: { line: number; character: number; }; }) =>
    `${uri.slice(uri.lastIndexOf('/') + 1)}@${range.start.line}:${range.start.character}`;

describe('language service features through the mapper', () => {
    linkMapperInto(path.join(fixturesDir, 'project'));
    const client = new LspClient(path.join(fixturesDir, 'project'));
    const files = ['src/task-list.html', 'src/task-list.ts', 'src/task-item.ets', 'src/task-board.ets', 'src/task-tag.ts'];

    before(async () => {
        await client.start(files);
        await client.ready('src/task-list.html', 'heading');
        await client.ready('src/task-item.ets', 'secretNote');
        await client.ready('src/task-board.ets', 'tasks"');
    });
    after(() => client.stop());

    it('goes from a .html template to the class member', async () => {
        const result = await client.request('textDocument/definition', {
            textDocument: { uri: client.uri('src/task-list.html') },
            position: client.position('src/task-list.html', 'heading'),
        });
        const locations = (Array.isArray(result) ? result : [result]).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
        const decl = client.position('src/task-list.ts', 'heading');
        assert.deepEqual(locations, [`task-list.ts@${decl.line}:${decl.character}`]);
    });

    it('goes from a child component tag in an .ets template to the component class', async () => {
        const decl = client.position('src/task-item.ets', 'TaskItem extends');
        const tags = [
            // Through the class the template is decorated on, and its @ResolveComponents.
            client.inside('src/task-board.ets', 'TaskItem *for'),
            client.inside('src/task-board.ets', 'TaskItem>'),
            // Through the second type argument.
            client.inside('src/task-board.ets', 'Row .task'),
            client.inside('src/task-board.ets', 'Row>'),
        ];
        for (const at of tags) {
            const result = await client.request('textDocument/definition', { textDocument: { uri: client.uri('src/task-board.ets') }, position: at });
            const locations = (Array.isArray(result) ? result : [result]).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
            assert.deepEqual(locations, [`task-item.ets@${decl.line}:${decl.character}`]);
        }
    });

    it('describes a child component tag in an .ets template as its class', async () => {
        const result = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-board.ets') },
            position: client.inside('src/task-board.ets', 'TaskItem *for'),
        });
        assert.match(JSON.stringify(result.contents), /class TaskItem/);
    });

    it('goes from a .prop binding to the property it sets: on a child component, on an element', async () => {
        const onComponent = await client.request('textDocument/definition', {
            textDocument: { uri: client.uri('src/task-board.ets') },
            position: client.inside('src/task-board.ets', 'task="task"'),
        });
        const decl = client.position('src/task-item.ets', 'task?: Task');
        const locations = (Array.isArray(onComponent) ? onComponent : [onComponent]).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
        assert.deepEqual(locations, [`task-item.ets@${decl.line}:${decl.character}`]);

        const onElement = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-item.ets') },
            position: client.inside('src/task-item.ets', 'checked='),
        });
        assert.match(JSON.stringify(onElement.contents), /HTMLInputElement\.checked: boolean/);
    });

    it('goes from an :attr name to the element\'s property of that name, a custom element\'s included', async () => {
        const definitionAt = async (needle: string) => {
            const result = await client.request('textDocument/definition', {
                textDocument: { uri: client.uri('src/task-item.ets') },
                position: client.inside('src/task-item.ets', needle),
            });

            return (Array.isArray(result) ? result : result ? [result] : []).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
        };
        const src = await definitionAt('src="coverUrl"');
        assert.ok(src.some((l) => l.startsWith('lib.dom.d.ts@')), JSON.stringify(src));

        const tone = client.position('src/task-item.ets', "tone = 'info'");
        assert.deepEqual(await definitionAt('tone="tone"'), [`task-item.ets@${tone.line}:${tone.character}`]);

        const ariaLabel = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-item.ets') },
            position: client.inside('src/task-item.ets', 'aria-label='),
        });
        assert.match(JSON.stringify(ariaLabel.contents), /ariaLabel/);
        assert.deepEqual(await definitionAt('data-role='), []);

        const onComponent = await client.request('textDocument/definition', {
            textDocument: { uri: client.uri('src/task-board.ets') },
            position: client.inside('src/task-board.ets', 'variant='),
        });
        const variant = client.position('src/task-item.ets', "variant = 'plain'");
        const locations = (Array.isArray(onComponent) ? onComponent : [onComponent]).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
        assert.ok(locations.includes(`task-item.ets@${variant.line}:${variant.character}`), JSON.stringify(locations));
    });

    it('links just the name of an :attr or @event, not its prefix', async () => {
        for (const needle of ['src="coverUrl"', 'click="(task', 'aria-label=']) {
            const result = await client.request('textDocument/definition', {
                textDocument: { uri: client.uri('src/task-item.ets') },
                position: client.inside('src/task-item.ets', needle),
            });
            const at = client.position('src/task-item.ets', needle);
            const name = needle.slice(0, needle.indexOf('='));
            const origins = (Array.isArray(result) ? result : [result]).map((l: any) => l.originSelectionRange);
            assert.ok(origins.length > 0, needle);
            for (const origin of origins) {
                assert.deepEqual(origin, { start: at, end: { line: at.line, character: at.character + name.length } }, needle);
            }
        }
    });

    it('goes from an @event name to its entry in the event map', async () => {
        const result = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-item.ets') },
            position: client.inside('src/task-item.ets', 'click='),
        });
        assert.match(JSON.stringify(result.contents), /GlobalEventHandlersEventMap\[\\"click\\"\]: PointerEvent/);
    });

    it('goes from an @event name to the events declared anywhere, by @Emits or CivEmittedEvents', async () => {
        const definitionAt = async (needle: string) => {
            const result = await client.request('textDocument/definition', {
                textDocument: { uri: client.uri('src/task-board.ets') },
                position: client.inside('src/task-board.ets', needle),
            });

            return (Array.isArray(result) ? result : [result]).map((l: any) => where(l.uri ?? l.targetUri, l.range ?? l.targetSelectionRange));
        };
        const picked = client.position('src/task-item.ets', 'taskPicked:');
        assert.deepEqual(await definitionAt('task-picked='), [`task-item.ets@${picked.line}:${picked.character}`]);
        const tagged = client.position('src/task-tag.ts', 'tagged: CustomEvent<string>;');
        assert.deepEqual(await definitionAt('tagged='), [`task-tag.ts@${tagged.line}:${tagged.character}`]);

        const event = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-board.ets') },
            position: client.inside('src/task-board.ets', '$event)" @click'),
        });
        assert.match(JSON.stringify(event.contents), /CustomEvent<Task> \| ErrorEvent/);
        // On an element too, as the event bubbles to it.
        const bubbled = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-board.ets') },
            position: client.inside('src/task-board.ets', '$event)">'),
        });
        assert.match(JSON.stringify(bubbled.contents), /CustomEvent<Task> \| ErrorEvent/);
    });

    it('leaves an event name that no event map declares unlinked', async () => {
        const at = { textDocument: { uri: client.uri('src/task-item.ets') }, position: client.inside('src/task-item.ets', 'tone-change=') };
        const hover = await client.request('textDocument/hover', at);
        const definition = await client.request('textDocument/definition', at);
        const typeDefinition = await client.request('textDocument/typeDefinition', at);
        const highlights = await client.request('textDocument/documentHighlight', at);
        const references = await client.request('textDocument/references', { ...at, context: { includeDeclaration: true } });
        assert.deepEqual({ hover, definition, typeDefinition, highlights, references }, {
            hover: null, definition: [], typeDefinition: [], highlights: [], references: [],
        });
    });

    it('describes a private member used in an .ets template', async () => {
        const result = await client.request('textDocument/hover', {
            textDocument: { uri: client.uri('src/task-item.ets') },
            position: client.position('src/task-item.ets', 'secretNote'),
        });
        assert.match(JSON.stringify(result.contents), /secretNote: string/);
    });

    it('renames a member in the class and in its .html template together', async () => {
        const result = await client.request('textDocument/rename', {
            textDocument: { uri: client.uri('src/task-list.ts') },
            position: client.position('src/task-list.ts', 'heading'),
            newName: 'title',
        });
        const edits = Object.entries(result.changes as Record<string, any[]>)
            .flatMap(([uri, list]) => list.map((e) => where(uri, e.range)))
            .sort();
        const inTs = client.position('src/task-list.ts', 'heading');
        const inHtml = client.position('src/task-list.html', 'heading');
        assert.deepEqual(edits, [`task-list.html@${inHtml.line}:${inHtml.character}`, `task-list.ts@${inTs.line}:${inTs.character}`].sort());
    });

    it('renames from inside an .ets template', async () => {
        const result = await client.request('textDocument/rename', {
            textDocument: { uri: client.uri('src/task-item.ets') },
            position: client.inside('src/task-item.ets', 'progress'),
            newName: 'ratio',
        });
        const edits = (Object.values(result.changes as Record<string, any[]>)[0]).map((e) => `${e.range.start.line}:${e.range.start.character}`).sort();
        const uses = [0, 1].map((nth) => client.position('src/task-item.ets', 'progress', nth)).map((p) => `${p.line}:${p.character}`).sort();
        assert.deepEqual(edits, uses);
    });

    it('leaves templates alone when formatting', async () => {
        const file = 'src/task-item.ets';
        const result: any[] = await client.request('textDocument/formatting', {
            textDocument: { uri: client.uri(file) },
            options: { tabSize: 4, insertSpaces: true },
        });
        // The formatter sees the generated code (`__s.task` for `task`); its edits there would
        // land in the template wrongly.
        const first = client.position(file, 'html`').line;
        const last = client.position(file, 'css`').line;
        const inTemplate = result.filter((e) => e.range.end.line >= first && e.range.start.line < last);
        assert.deepEqual(inTemplate, []);
    });
});
