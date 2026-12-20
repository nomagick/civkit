import {
    REACTIVE_TEMPLATE_DOM,
    REACTIVE_TEMPLATE_SHEET,
    ReactiveTemplateMixin,
} from '@civkit/fe/dom-template';
import { DEFAULT_SCOPE_HELPER } from './expr.ts';
import {
    compileComponent,
    compileDocument,
    CompiledComponentOutput,
    CompiledDocumentOutput,
    ComponentStyleSheetInfo,
    indentLines,
    TemplateCompileError,
} from './template.ts';

export interface ExpressionBundleInput {
    expressions?: Iterable<[string, string]>;
    generators?: Iterable<[string, string]>;
    modelExpressions?: Iterable<string>;
}

export interface AddComponentOptions {
    /**
     * Recursively discover and collect child components registered via `@ResolveComponents`
     * (`.components`) and inherited base class templates. Defaults to `true`.
     */
    recursive?: boolean;
}

export interface EmitExpressionsModuleOptions {
    /** Module specifier to import `CivComponent` and `resolveScope` from. Defaults to `'@civkit/fe'`. */
    runtimeImportSource?: string;
    /** Scope helper identifier used inside compiled expression functions. Defaults to `'__civScope'`. */
    scopeHelper?: string;
    /**
     * Automatically call `registerExpressions()` when the emitted module is imported.
     * Defaults to `true`.
     */
    autoRegister?: boolean;
    /** Sort emitted entries by expression key for deterministic build output. Defaults to `true`. */
    sort?: boolean;
    /** Value assigned to `CivComponent.jitFallback` by `registerExpressions()`. Omitted by default. */
    jitFallback?: 'ignore' | 'warn' | 'throw';
}

export function groupErrors(errors: Error[], heading?: string): AggregateError {
    const body = errors.map((e) => e.message).join('\n');
    return new AggregateError(errors, heading ? `${heading}\n${indentLines(body)}` : body);
}

export function flattenErrors(err: unknown): Error[] {
    if (err instanceof AggregateError && !(err instanceof TemplateCompileError)) {
        return err.errors;
    }
    return [err instanceof Error ? err : new Error(String(err))];
}

function throwIfErrors(errors: Error[]): void {
    if (errors.length) {
        throw groupErrors(errors);
    }
}

export function isComponentClass(value: unknown): value is ReactiveTemplateMixin {
    if (typeof value !== 'function' || !value.prototype) {
        return false;
    }
    if (REACTIVE_TEMPLATE_DOM in value.prototype || REACTIVE_TEMPLATE_SHEET in value.prototype) {
        return true;
    }
    const comps = (value as any).components;
    if (comps && typeof comps === 'object') {
        for (const key in comps) {
            if (typeof comps[key] === 'function') {
                return true;
            }
        }
    }
    return false;
}

/**
 * Collects and deduplicates AOT-compiled expressions from live loaded `CivComponent` classes
 * (in Node.js + jsdom or a browser-like environment) and emits a single central JS module
 * that registers them into `CivComponent.registerExpressions`.
 */
export class ExpressionCollector {
    readonly expressions = new Map<string, { code: string; isModel: boolean }>();
    readonly generators = new Map<string, string>();
    readonly styles = new Map<ReactiveTemplateMixin, ComponentStyleSheetInfo>();
    readonly components = new Set<ReactiveTemplateMixin>();
    readonly scopeHelper: string;

    protected _visitedDocs = new WeakSet<Document>();

    constructor(scopeHelper: string = DEFAULT_SCOPE_HELPER) {
        this.scopeHelper = scopeHelper;
    }

    /** Merge compiled expressions/generators into this collector. */
    add(bundle: ExpressionBundleInput): this {
        const modelSet = new Set(bundle.modelExpressions || []);

        if (bundle.expressions) {
            for (const [key, code] of bundle.expressions) {
                const isModel = modelSet.has(key);
                const existing = this.expressions.get(key);
                if (!existing || (isModel && !existing.isModel)) {
                    this.expressions.set(key, { code, isModel });
                }
            }
        }

        if (bundle.generators) {
            for (const [key, code] of bundle.generators) {
                if (!this.generators.has(key)) {
                    this.generators.set(key, code);
                }
            }
        }

        return this;
    }

    /** Extract and merge expressions directly from a live DOM `Document`. */
    addDocument(doc: Document): CompiledDocumentOutput {
        const compiled = compileDocument(doc, { scopeHelper: this.scopeHelper });
        this._visitedDocs.add(doc);
        this.add(compiled);
        return compiled;
    }

    /**
     * Pick the live template `Document` and CSS sheet directly from a loaded component class
     * in the JS engine, compile its expressions, and (when `recursive` is true) walk its
     * prototype chain and `.components` registry (`@ResolveComponents`).
     */
    addComponent(
        componentClass: ReactiveTemplateMixin,
        options: AddComponentOptions = {},
    ): CompiledComponentOutput | undefined {
        const errors: Error[] = [];
        const result = this._addComponent(componentClass, options, errors);
        throwIfErrors(errors);
        return result;
    }

    protected _addComponent(
        componentClass: ReactiveTemplateMixin,
        options: AddComponentOptions,
        errors: Error[],
    ): CompiledComponentOutput | undefined {
        if (typeof componentClass !== 'function' || !componentClass.prototype) {
            return undefined;
        }
        if (this.components.has(componentClass)) {
            return undefined;
        }
        this.components.add(componentClass);

        const recursive = options.recursive ?? true;

        const ownTpl = Object.prototype.hasOwnProperty.call(componentClass.prototype, REACTIVE_TEMPLATE_DOM)
            ? componentClass.prototype[REACTIVE_TEMPLATE_DOM]
            : undefined;
        const ownSheet = Object.prototype.hasOwnProperty.call(componentClass.prototype, REACTIVE_TEMPLATE_SHEET)
            ? componentClass.prototype[REACTIVE_TEMPLATE_SHEET]
            : undefined;

        let result: CompiledComponentOutput | undefined;
        try {
            result = compileComponent(componentClass, { scopeHelper: this.scopeHelper });
        } catch (err) {
            const doc: Document | undefined = componentClass.prototype[REACTIVE_TEMPLATE_DOM]?.document;
            if (!doc || !this._visitedDocs.has(doc)) {
                if (doc) {
                    this._visitedDocs.add(doc);
                }
                errors.push(err instanceof Error ? err : new Error(String(err)));
            }
        }
        if (result?.document && !this._visitedDocs.has(result.document)) {
            this._visitedDocs.add(result.document);
            this.add(result);
        } else if (result && ownTpl?.document && !this._visitedDocs.has(ownTpl.document)) {
            this._visitedDocs.add(ownTpl.document);
            this.add(result);
        }

        if (ownSheet) {
            this.styles.set(componentClass, ownSheet);
        } else if (result?.sheet && !this.styles.has(componentClass)) {
            this.styles.set(componentClass, result.sheet);
        }

        if (recursive) {
            // Walk base class chain for inherited @Template / @CSS
            const parentCtor = Object.getPrototypeOf(componentClass);
            if (isComponentClass(parentCtor) && !this.components.has(parentCtor)) {
                this._addComponent(parentCtor, options, errors);
            }

            // Walk child components registered via @ResolveComponents
            const childRegistry = (componentClass as any).components;
            if (childRegistry && typeof childRegistry === 'object') {
                for (const key in childRegistry) {
                    const child = childRegistry[key];
                    if (typeof child === 'function' && child.prototype && !this.components.has(child)) {
                        this._addComponent(child, options, errors);
                    }
                }
            }
        }

        return result;
    }

    /**
     * Collect all loaded component classes from an imported JS module namespace
     * (e.g., `collector.addModule(await import('./app'))`) or an iterable of classes.
     */
    addModule(
        moduleOrValues: Record<string, unknown> | Iterable<unknown>,
        options: AddComponentOptions = {},
    ): this {
        const values = typeof (moduleOrValues as any)?.[Symbol.iterator] === 'function'
            ? (moduleOrValues as Iterable<unknown>)
            : Object.values(moduleOrValues as Record<string, unknown>);

        const errors: Error[] = [];
        for (const val of values) {
            if (isComponentClass(val)) {
                this._addComponent(val, options, errors);
            }
        }
        throwIfErrors(errors);
        return this;
    }

    get size(): number {
        return this.expressions.size + this.generators.size;
    }

    /**
     * Emit a single standalone ES module containing all collected expressions & generators
     * and registering them into `CivComponent`.
     */
    emitModule(options: EmitExpressionsModuleOptions = {}): string {
        const runtimeSource = options.runtimeImportSource || '@civkit/fe';
        const scopeHelper = options.scopeHelper || this.scopeHelper;
        const autoRegister = options.autoRegister ?? true;
        const sort = options.sort ?? true;
        const jitFallback = options.jitFallback;
        if (jitFallback !== undefined && !['ignore', 'warn', 'throw'].includes(jitFallback)) {
            throw new TypeError(`Invalid jitFallback: ${jitFallback}. Expected 'ignore', 'warn' or 'throw'.`);
        }

        const exprEntries = Array.from(this.expressions.entries()).map(
            ([k, v]): [string, string] => [k, v.code],
        );
        const genEntries = Array.from(this.generators.entries());

        if (sort) {
            exprEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
            genEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        }

        const formatEntries = (entries: Array<[string, string]>) =>
            entries.length
                ? `\n${entries.map(([k, fn]) => `    [${JSON.stringify(k)}, ${fn}],`).join('\n')}\n`
                : '';

        const lines: string[] = [
            `import { CivComponent, resolveScope as ${scopeHelper} } from ${JSON.stringify(runtimeSource)};`,
            '',
            `export const expressions = [${formatEntries(exprEntries)}];`,
            '',
            `export const generators = [${formatEntries(genEntries)}];`,
            '',
            'export function registerExpressions() {',
            '    CivComponent.registerExpressions(expressions, generators);',
            ...(jitFallback ? [`    CivComponent.jitFallback = ${JSON.stringify(jitFallback)};`] : []),
            '}',
        ];

        if (autoRegister) {
            lines.push('', 'registerExpressions();');
        }

        return lines.join('\n') + '\n';
    }
}
