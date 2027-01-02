/// <reference types="node" />
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    onComponentIdentified,
    ReactiveTemplateMixin,
} from '@civkit/fe/dom-template';
import {
    AddComponentOptions,
    EmitExpressionsModuleOptions,
    ExpressionCollector,
    flattenErrors,
    groupErrors,
} from './registry.ts';
import { ComponentStyleSheetInfo } from './template.ts';

export interface CompileFilesOptions extends AddComponentOptions, EmitExpressionsModuleOptions {
    /** Base directory used to resolve relative paths and glob patterns. Defaults to `process.cwd()`. */
    cwd?: string;
    /** Output file path to write the generated expressions registry module to. */
    outFile?: string;
    /** Optional existing collector to accumulate into across calls. */
    collector?: ExpressionCollector;
    /** Automatically initialize a jsdom environment if `globalThis.DOMParser` is missing. Defaults to `true`. */
    setupDom?: boolean;
}

export interface CompileFilesResult {
    /** Absolute paths of all matched and loaded component files. */
    files: string[];
    /** All discovered component classes across the loaded files. */
    components: ReactiveTemplateMixin[];
    /** Number of deduplicated expressions emitted. */
    expressionCount: number;
    /** Number of deduplicated `*for` generators emitted. */
    generatorCount: number;
    /** Resolved CSS style sheets picked off loaded component classes. */
    styles: Map<ReactiveTemplateMixin, ComponentStyleSheetInfo>;
    /** Emitted standalone ES module source code. */
    code: string;
    /** Absolute path written to, if `options.outFile` was specified. */
    outFile?: string;
    /** The `ExpressionCollector` instance containing all collected expressions & styles. */
    collector: ExpressionCollector;
}

// Per-file cache of classes captured via `onComponentIdentified` during the initial ESM load,
// so repeated in-process `compileComponentFiles` calls still discover non-exported classes
// even when Node's ESM module cache returns the cached module without re-running decorators.
const identifiedByFileUrl = new Map<string, Set<ReactiveTemplateMixin>>();

const OVERRIDE_NODE_GLOBALS = new Set([
    'EventTarget',
    'Event',
    'CustomEvent',
    'AbortController',
    'AbortSignal',
]);

/**
 * Expands a list of file paths and/or glob patterns (via Node's native `fs.globSync`)
 * into a sorted, deduplicated array of absolute file paths.
 */
export function expandFilePatterns(patterns: string | string[], cwd: string = process.cwd()): string[] {
    const list = Array.isArray(patterns) ? patterns : [patterns];
    const resolved = new Set<string>();

    for (const pattern of list) {
        if (!pattern) {
            continue;
        }
        const literalPath = path.resolve(cwd, pattern);
        if (fs.existsSync(literalPath) && fs.statSync(literalPath).isFile()) {
            resolved.add(literalPath);
            continue;
        }

        const matches = fs.globSync(pattern, { cwd });
        for (const match of matches) {
            const abs = path.resolve(cwd, match);
            if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
                resolved.add(abs);
            }
        }
    }

    return Array.from(resolved).sort();
}

/**
 * Ensures a browser-like DOM environment (`DOMParser`, `document`, `window`, `HTMLElement`,
 * `customElements`, etc.) exists in `globalThis`. If `DOMParser` is already present (e.g.
 * browser or preloaded DOM), this is a no-op. Otherwise loads `jsdom` and exposes its
 * window globals onto `globalThis`.
 */
export async function setupDomEnvironment(): Promise<() => void> {
    if (typeof globalThis.DOMParser === 'function' && typeof globalThis.document === 'object') {
        return () => {};
    }

    let JSDOM: typeof import('jsdom').JSDOM;
    try {
        ({ JSDOM } = await import('jsdom'));
    } catch (err) {
        throw new Error(
            'A DOM environment (globalThis.DOMParser) is required to load CivComponent classes. ' +
            'Install `jsdom` or preload a DOM environment before running AOT compilation.',
            { cause: err },
        );
    }

    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', {
        url: 'http://localhost/',
    });
    const { window } = dom;

    const previous = new Map<string, PropertyDescriptor | undefined>();
    const seen = new Set<string>();
    let cur: object | null = window;
    while (cur && cur !== Object.prototype) {
        for (const key of Object.getOwnPropertyNames(cur)) {
            if (seen.has(key) || key.startsWith('_') || key === 'constructor') {
                continue;
            }
            seen.add(key);
            if (!OVERRIDE_NODE_GLOBALS.has(key) && key in globalThis) {
                continue;
            }
            const desc = Object.getOwnPropertyDescriptor(cur, key);
            if (!desc) {
                continue;
            }
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            if (desc.get) {
                Object.defineProperty(globalThis, key, {
                    configurable: true,
                    enumerable: desc.enumerable,
                    get: () => desc.get!.call(window),
                    set: desc.set ? (v) => desc.set!.call(window, v) : undefined,
                });
            } else {
                Object.defineProperty(globalThis, key, {
                    configurable: true,
                    writable: true,
                    enumerable: desc.enumerable,
                    value: typeof desc.value === 'function' && !/^[A-Z]/.test(key) ? desc.value.bind(window) : desc.value,
                });
            }
        }
        cur = Object.getPrototypeOf(cur);
    }

    if (globalThis.CSSStyleSheet && typeof (globalThis.CSSStyleSheet.prototype as any).replaceSync !== 'function') {
        (globalThis.CSSStyleSheet.prototype as any).replaceSync = function (text: string) {
            (this as any)._cssText = text;
        };
    }
    if (globalThis.customElements && typeof (globalThis.customElements as any).getName !== 'function') {
        (globalThis.customElements as any).getName = () => null;
    }
    // JSDOM 20 predates AbortSignal.any(), which the browsers civ-fe supports have.
    if (typeof globalThis.AbortSignal.any !== 'function') {
        globalThis.AbortSignal.any = (signals: Iterable<AbortSignal>) => {
            const ctl = new globalThis.AbortController();
            for (const signal of signals) {
                if (signal.aborted) {
                    ctl.abort(signal.reason);
                    break;
                }
                signal.addEventListener('abort', () => ctl.abort(signal.reason), { once: true, signal: ctl.signal });
            }

            return ctl.signal;
        };
    }
    if (!('adoptedStyleSheets' in window.document)) {
        Object.defineProperty(window.document, 'adoptedStyleSheets', { value: [], configurable: true, writable: true });
    }
    if (typeof globalThis.requestAnimationFrame !== 'function') {
        previous.set('requestAnimationFrame', undefined);
        previous.set('cancelAnimationFrame', undefined);
        (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
        (globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
    }

    return () => {
        window.close();
        for (const [prop, desc] of previous) {
            if (desc) {
                Object.defineProperty(globalThis, prop, desc);
            } else {
                delete (globalThis as any)[prop];
            }
        }
    };
}

async function collectFile(file: string, collector: ExpressionCollector, recursive: boolean): Promise<Error[]> {
    const fileUrl = pathToFileURL(file).href;
    const captured = new Set<ReactiveTemplateMixin>();
    const disposeHook = onComponentIdentified((target) => {
        captured.add(target);
    });

    let mod: Record<string, unknown>;
    try {
        mod = await import(fileUrl);
    } finally {
        disposeHook();
    }

    if (captured.size) {
        let cached = identifiedByFileUrl.get(fileUrl);
        if (!cached) {
            cached = new Set();
            identifiedByFileUrl.set(fileUrl, cached);
        }
        for (const cls of captured) {
            cached.add(cls);
        }
    }

    const errors: Error[] = [];
    const attempt = (fn: () => unknown) => {
        try {
            fn();
        } catch (err) {
            errors.push(...flattenErrors(err));
        }
    };
    for (const cls of identifiedByFileUrl.get(fileUrl) || []) {
        attempt(() => collector.addComponent(cls, { recursive }));
    }
    attempt(() => collector.addModule(mod, { recursive }));
    return errors;
}

/**
 * Loads component JS modules matched by `patterns` (file paths and/or globs) inside the JS
 * engine, picks live templates & CSS directly off all discovered `CivComponent` classes
 * (exported, non-exported `@CustomElement`, dynamic, or top-level-`await` classes), compiles
 * all expressions, and emits a standalone JS module that adds them to the central
 * `CivComponent` expression registry/cache.
 */
export async function compileComponentFiles(
    patterns: string | string[],
    options: CompileFilesOptions = {},
): Promise<CompileFilesResult> {
    const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
    const files = expandFilePatterns(patterns, cwd);
    if (!files.length) {
        const desc = Array.isArray(patterns) ? patterns.join(', ') : patterns;
        throw new Error(`No component files matched pattern(s): ${desc}`);
    }

    const teardownDom = options.setupDom === false ? () => {} : await setupDomEnvironment();
    const collector = options.collector || new ExpressionCollector(options.scopeHelper);
    const recursive = options.recursive ?? true;

    const fileErrors: Error[] = [];
    try {
        for (const file of files) {
            let errors: Error[];
            try {
                errors = await collectFile(file, collector, recursive);
            } catch (err) {
                errors = flattenErrors(err);
            }
            if (errors.length) {
                fileErrors.push(groupErrors(errors, `${path.relative(cwd, file) || file}:`));
            }
        }
    } finally {
        teardownDom();
    }
    if (fileErrors.length) {
        throw groupErrors(fileErrors, 'AOT compilation failed:');
    }

    const code = collector.emitModule({
        runtimeImportSource: options.runtimeImportSource,
        scopeHelper: options.scopeHelper,
        autoRegister: options.autoRegister,
        sort: options.sort,
        jitFallback: options.jitFallback,
    });

    let outFile: string | undefined;
    if (options.outFile) {
        outFile = path.resolve(cwd, options.outFile);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, code, 'utf8');
    }

    return {
        files,
        components: Array.from(collector.components),
        expressionCount: collector.expressions.size,
        generatorCount: collector.generators.size,
        styles: collector.styles,
        code,
        outFile,
        collector,
    };
}
