import { appendFileSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';
import { TypeScriptParser } from './ets-source.ts';
import type {
    CloseProjectParams,
    InitializeParams,
    InitializeResult,
    OpenProjectParams,
    OpenProjectResult,
    OptionDiagnosticResult,
    PositionEncoding,
    SpanMapSegment,
    TransformParams,
    TransformResult,
} from './protocol.ts';
import { EtsTemplateFile, HtmlTemplateFile } from './template-files.ts';

export const DIAGNOSTIC_SOURCE = 'civ';
export const DEFAULT_TAGS = ['html', 'xhtml', 'svg'];

/** Options of a `contentMappers` entry in tsconfig.json. */
export interface CivMapperOptions {
    /** Tag names whose templates are checked in `.ets` files. Default `["html", "xhtml", "svg"]`. */
    tags?: string[];
    /**
     * An absolute file path: appends each `transform` request and its result to it, one JSON
     * object per line. For diagnosing what TypeScript asks of the mapper.
     */
    trace?: string;
}

interface ProjectState {
    tags: ReadonlySet<string>;
    trace?: string;
}

const OPTION_DIAGNOSTIC_INVALID = 9101;

/**
 * The content mapper: answers TypeScript's `initialize`, `openProject`, `transform` and
 * `closeProject` requests.
 */
export class CivTemplateMapper {
    protected _encoding: PositionEncoding = 'utf-16';
    protected _projects = new Map<string, ProjectState>();
    protected _parser = new TypeScriptParser();

    initialize(params: InitializeParams): InitializeResult {
        this._encoding = params.positionEncodings.includes('utf-16') ? 'utf-16' : 'utf-8';

        return { positionEncoding: this._encoding, diagnosticSource: DIAGNOSTIC_SOURCE };
    }

    openProject(params: OpenProjectParams): OpenProjectResult {
        const optionDiagnostics: OptionDiagnosticResult[] = [];
        let tags = DEFAULT_TAGS;
        const options = params.options as CivMapperOptions | undefined;
        if (options?.tags !== undefined) {
            if (Array.isArray(options.tags) && options.tags.every((t) => typeof t === 'string' && t)) {
                tags = options.tags;
            } else {
                optionDiagnostics.push({ path: ['tags'], messageText: '"tags" must be an array of tag names.', code: OPTION_DIAGNOSTIC_INVALID });
            }
        }
        let trace: string | undefined;
        if (options?.trace !== undefined) {
            if (typeof options.trace === 'string' && isAbsolute(options.trace)) {
                trace = options.trace;
            } else {
                optionDiagnostics.push({ path: ['trace'], messageText: '"trace" must be an absolute file path.', code: OPTION_DIAGNOSTIC_INVALID });
            }
        }
        this._projects.set(params.projectHandle, { tags: new Set(tags), trace });

        return optionDiagnostics.length ? { optionDiagnostics } : {};
    }

    closeProject(params: CloseProjectParams): null {
        this._projects.delete(params.projectHandle);

        return null;
    }

    transform(params: TransformParams): TransformResult {
        const project: ProjectState = this._projects.get(params.projectHandle) ?? { tags: new Set(DEFAULT_TAGS) };
        const result = extname(params.fileName) === '.ets'
            ? new EtsTemplateFile(params.fileName, params.content, { tags: project.tags, parser: this._parser }).transform()
            : new HtmlTemplateFile(params.fileName, params.content).transform();

        const encoded = this._encoding === 'utf-8' ? toUtf8(result, params.content) : result;
        if (project.trace) {
            appendFileSync(project.trace, JSON.stringify({ time: new Date().toISOString(), encoding: this._encoding, params, result: encoded }) + '\n');
        }

        return encoded;
    }

    close() {
        this._parser.close();
    }
}

/** UTF-16 offset -> UTF-8 byte offset, for one text. */
class Utf8Offsets {
    protected _table?: Uint32Array;

    constructor(protected readonly text: string) { }

    at(offset: number): number {
        this._table ??= this._buildTable();

        return this._table[Math.max(0, Math.min(offset, this.text.length))];
    }

    protected _buildTable(): Uint32Array {
        const table = new Uint32Array(this.text.length + 1);
        let bytes = 0;
        for (let i = 0; i < this.text.length; i++) {
            table[i] = bytes;
            const code = this.text.charCodeAt(i);
            const next = this.text.charCodeAt(i + 1);
            if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
                // A surrogate pair: one 4-byte character. Its second half sits after all 4 bytes.
                bytes += 4;
                table[++i] = bytes;
            } else {
                // A lone surrogate is encoded as U+FFFD, 3 bytes like the rest of the BMP above U+07FF.
                bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
            }
        }
        table[this.text.length] = bytes;

        return table;
    }
}

function toUtf8(result: TransformResult, original: string): TransformResult {
    const virtual = new Utf8Offsets(result.text);
    const source = new Utf8Offsets(original);
    const mappings = result.mappings?.map((seg): SpanMapSegment => {
        const [vStart, vLength, oStart, oLength, kind] = seg;
        const converted: SpanMapSegment = [
            virtual.at(vStart),
            virtual.at(vStart + vLength) - virtual.at(vStart),
            source.at(oStart),
            source.at(oStart + oLength) - source.at(oStart),
            kind,
        ];

        return seg.length === 6 ? [...converted, seg[5]] as SpanMapSegment : converted;
    });
    const diagnostics = result.diagnostics?.map((d) => ({
        ...d,
        start: source.at(d.start),
        length: source.at(d.start + d.length) - source.at(d.start),
    }));

    return { ...result, mappings, diagnostics };
}
