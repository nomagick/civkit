import {
    attrToTrait,
    isMagicForAttr,
} from '@civkit/fe/protocol';
import {
    REACTIVE_TEMPLATE_DOM,
    REACTIVE_TEMPLATE_SHEET,
    ReactiveTemplateMixin,
} from '@civkit/fe/dom-template';
import { parseTemplate } from '@civkit/fe/template-parser';
import {
    compileExpression,
    compileForExpression,
    compileInterpolation,
    compileModelExpression,
    DEFAULT_SCOPE_HELPER,
} from './expr.ts';

// Standard DOM bitmasks / nodeType constants (realm-independent across browser DOM & jsdom)
const SHOW_ELEMENT = 1;
const SHOW_TEXT = 4;
const FILTER_ACCEPT = 1;
const FILTER_SKIP = 3;
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export interface CompileDocumentOptions {
    /** Name of the runtime scope helper function referenced by generated expressions. */
    scopeHelper?: string;
}

export interface CompiledDocumentOutput {
    expressions: Array<[string, string]>;
    generators: Array<[string, string]>;
    /** Expression keys in `expressions` compiled with `*model` 2-arg read/write support. */
    modelExpressions: string[];
}

export interface ComponentStyleSheetInfo {
    text: string;
    isGlobal?: boolean;
    sheet?: CSSStyleSheet;
    scopedText?: string;
}

export interface CompiledComponentOutput extends CompiledDocumentOutput {
    component: ReactiveTemplateMixin;
    document?: Document;
    isElementTemplate?: boolean;
    sheet?: ComponentStyleSheetInfo;
    /** Resolved CSS text picked from the loaded component class, if any. */
    css?: string;
}

export function indentLines(text: string, prefix: string = '  '): string {
    return text.split('\n').map((line) => prefix + line).join('\n');
}

/** Groups the per-expression errors of one template, labelled by its component class when known. */
export class TemplateCompileError extends AggregateError {
    readonly component?: ReactiveTemplateMixin;

    constructor(errors: Error[], component?: ReactiveTemplateMixin) {
        const label = component ? component.name || '(anonymous component)' : 'Template';
        super(errors, `${label}:\n${indentLines(errors.map((e) => e.message).join('\n'))}`);
        this.name = 'TemplateCompileError';
        this.component = component;
    }
}

/**
 * Walks a live DOM `Document` (browser DOM or jsdom) without mutating it and compiles
 * all `@civkit/fe` template expressions and `*for` generators found in it.
 */
export function compileDocument(
    dom: Document,
    options: CompileDocumentOptions = {},
): CompiledDocumentOutput {
    const scopeHelper = options.scopeHelper || DEFAULT_SCOPE_HELPER;
    const expressions = new Map<string, string>();
    const generators = new Map<string, string>();
    const modelExpressions = new Set<string>();
    const errors = new Map<string, Error>();
    const attempt = (where: string, fn: () => void) => {
        if (errors.has(where)) {
            return;
        }
        try {
            fn();
        } catch (err) {
            errors.set(where, new Error(`Cannot compile ${where}: ${err instanceof Error ? err.message : String(err)}`, { cause: err }));
        }
    };

    const root = dom.documentElement;
    if (!root) {
        return { expressions: [], generators: [], modelExpressions: [] };
    }

    // Mirrors CivComponent._digestTemplateMagicExpressions TreeWalker directly on live DOM
    const walker = dom.createTreeWalker(root, SHOW_ELEMENT | SHOW_TEXT, (node: Node) => {
        if (node.nodeType === TEXT_NODE) {
            if (node.textContent?.includes('{{') && node.textContent.includes('}}')) {
                return FILTER_ACCEPT;
            }
            return FILTER_SKIP;
        }
        if (node.nodeType !== ELEMENT_NODE) {
            return FILTER_SKIP;
        }
        if (!(node as Element).attributes.length) {
            return FILTER_SKIP;
        }
        return FILTER_ACCEPT;
    });

    let node: Node | null = walker.currentNode;
    while (node) {
        if (node.nodeType === TEXT_NODE) {
            const tpl = node.textContent || '';
            const parsed = parseTemplate(tpl);
            if (parsed.length && parsed.some((x) => x.type === 'expression') && !expressions.has(tpl)) {
                attempt(`text ${JSON.stringify(tpl)}`, () => expressions.set(tpl, compileInterpolation(tpl, { scopeHelper })));
            }
        } else if (node.nodeType === ELEMENT_NODE) {
            const elem = node as Element;
            for (let i = 0; i < elem.attributes.length; i++) {
                const attr = elem.attributes[i];
                const name = attr.name;
                const expr = attr.value.trim();
                const trait = attrToTrait(name, expr);
                if (!trait) {
                    continue;
                }
                if (trait.length === 1 || !trait.includes(expr) || !expr) {
                    continue;
                }
                const where = `${name}=${JSON.stringify(expr)}`;
                if (trait[0] === 'model') {
                    // Model sync takes precedence because it supports both read and 2-arg assignment
                    attempt(where, () => {
                        expressions.set(expr, compileModelExpression(expr, { scopeHelper }));
                        modelExpressions.add(expr);
                    });
                }
                if (isMagicForAttr(name)) {
                    if (!generators.has(expr)) {
                        attempt(where, () => generators.set(expr, compileForExpression(expr, { scopeHelper }).code));
                    }
                } else if (trait[0] !== 'model' && !expressions.has(expr)) {
                    attempt(where, () => expressions.set(expr, compileExpression(expr, { scopeHelper })));
                }
            }
        }
        node = walker.nextNode();
    }

    if (errors.size) {
        throw new TemplateCompileError(Array.from(errors.values()));
    }

    return {
        expressions: Array.from(expressions.entries()),
        generators: Array.from(generators.entries()),
        modelExpressions: Array.from(modelExpressions),
    };
}

/**
 * Picks the live template `Document` (`REACTIVE_TEMPLATE_DOM`) and CSS sheet
 * (`REACTIVE_TEMPLATE_SHEET`) directly from a loaded `CivComponent` class in the JS engine
 * (supporting static, dynamic, or async-built templates & styles) and compiles all of its
 * template expressions ahead of time.
 */
export function compileComponent(
    componentClass: ReactiveTemplateMixin,
    options: CompileDocumentOptions = {},
): CompiledComponentOutput {
    if (typeof componentClass !== 'function' || !componentClass.prototype) {
        throw new TypeError('compileComponent expects a loaded component class constructor.');
    }

    const tplData = componentClass.prototype[REACTIVE_TEMPLATE_DOM] as
        | { document: Document; isElementTemplate?: boolean }
        | undefined;
    const sheet = componentClass.prototype[REACTIVE_TEMPLATE_SHEET] as
        | ComponentStyleSheetInfo
        | undefined;

    let compiled: CompiledDocumentOutput = { expressions: [], generators: [], modelExpressions: [] };
    if (tplData?.document) {
        try {
            compiled = compileDocument(tplData.document, options);
        } catch (err) {
            if (err instanceof TemplateCompileError) {
                throw new TemplateCompileError(err.errors, componentClass);
            }
            throw err;
        }
    }

    return {
        component: componentClass,
        document: tplData?.document,
        isElementTemplate: tplData?.isElementTemplate,
        sheet,
        css: sheet?.text,
        ...compiled,
    };
}
