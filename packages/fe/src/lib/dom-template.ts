/* eslint-disable @typescript-eslint/no-unused-vars */
import { nsCollection } from "../protocol.ts";


export const REACTIVE_TEMPLATE_IDENTIFIER = Symbol('REACTIVE_TEMPLATE_IDENTIFIER');
const REACTIVE_TEMPLATE_SOURCE = Symbol('REACTIVE_TEMPLATE_SOURCE');
export const REACTIVE_TEMPLATE_DOM = Symbol('REACTIVE_TEMPLATE_DOM');
export const REACTIVE_TEMPLATE_SHEET = Symbol('REACTIVE_TEMPLATE_SHEET');
/** Any class, abstract ones included: a base class can carry the template its subclasses render. */
type AnyClass = abstract new (...args: any[]) => unknown;
export interface ReactiveTemplateMixin extends AnyClass {
    [REACTIVE_TEMPLATE_IDENTIFIER]?: string;
    [REACTIVE_TEMPLATE_DOM]?: {
        document: Document,
        isElementTemplate?: boolean;
    };
    [REACTIVE_TEMPLATE_SHEET]?: {
        text: string;
        isGlobal?: boolean;
        sheet?: CSSStyleSheet;
        scopedText?: string;
    };
}

const identifyListeners = new Set<(target: ReactiveTemplateMixin) => void>();

export function onComponentIdentified(listener: (target: ReactiveTemplateMixin) => void): () => void {
    identifyListeners.add(listener);
    return () => {
        identifyListeners.delete(listener);
    };
}

const BASE62_DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function notifyIdentified(target: ReactiveTemplateMixin) {
    for (const listener of identifyListeners) {
        listener(target);
    }
}

/**
 * 53-bit string hash (cyrb53), in base 62 (at most 9 characters). Not cryptographic: it only
 * has to keep component identifiers apart and stay the same across loads and builds.
 */
export function hashText(text: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

    let n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
    let out = '';
    do {
        out = BASE62_DIGITS[n % 62] + out;
        n = Math.floor(n / 62);
    } while (n > 0);

    return out;
}

/**
 * Records template/sheet source text on the class itself, for `identify` to hash.
 * Drops an identifier computed before, as it no longer covers all the sources.
 */
function addTemplateSource(target: ReactiveTemplateMixin, kind: string, text: string) {
    const isFirstSource = !Object.hasOwn(target, REACTIVE_TEMPLATE_SOURCE);
    const sources: string[] = isFirstSource ? [] : Reflect.get(target, REACTIVE_TEMPLATE_SOURCE);
    sources.push(`${kind}:${text}`);
    Reflect.set(target, REACTIVE_TEMPLATE_SOURCE, sources);
    Reflect.deleteProperty(target, REACTIVE_TEMPLATE_IDENTIFIER);

    if (isFirstSource) {
        notifyIdentified(target);
    }
}

/** The template and sheet source texts given to the class itself, each as `<kind>:<text>`. */
export function templateSourcesOf(target: ReactiveTemplateMixin): readonly string[] {
    return Object.hasOwn(target, REACTIVE_TEMPLATE_SOURCE) ? Reflect.get(target, REACTIVE_TEMPLATE_SOURCE) : [];
}

/**
 * The identifier of a component class: `<ClassName>-<hash>`, the same on every load and build.
 *
 * - A class with its own template or sheet hashes their source text.
 * - A class without either takes the identifier of the nearest ancestor that has one.
 * - Otherwise the class name is hashed.
 */
export function identify(target: ReactiveTemplateMixin): string {
    if (!(typeof target === 'function')) {
        throw new TypeError("Only Class can be identified");
    }

    if (Object.hasOwn(target, REACTIVE_TEMPLATE_IDENTIFIER)) {
        return target[REACTIVE_TEMPLATE_IDENTIFIER]!;
    }

    let id: string;
    if (Object.hasOwn(target, REACTIVE_TEMPLATE_SOURCE)) {
        const sources: string[] = Reflect.get(target, REACTIVE_TEMPLATE_SOURCE);
        id = `${target.name}-${hashText(sources.join('\n'))}`;
    } else if (Reflect.has(target, REACTIVE_TEMPLATE_SOURCE)) {
        return identify(Object.getPrototypeOf(target));
    } else {
        id = `${target.name}-${hashText(target.name)}`;
        notifyIdentified(target);
    }

    Reflect.set(target, REACTIVE_TEMPLATE_IDENTIFIER, id);

    return id;
}

export function HTML(text: string, isElementTemplate?: boolean) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof target !== 'function') {
            throw new TypeError("HTML decorator is intended for classes themselves.");
        }
        addTemplateSource(target, isElementTemplate ? 'element-html' : 'html', text);

        const doc = new DOMParser().parseFromString(text, 'text/html');

        if (!doc.body.firstElementChild && !doc.head.firstElementChild) {
            throw new Error("Invalid HTML template");
        }
        Reflect.set(target.prototype, REACTIVE_TEMPLATE_DOM, { document: doc, isElementTemplate });
    };
}

export function SVG(text: string) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof target !== 'function') {
            throw new TypeError("SVG decorator is intended for classes themselves.");
        }
        addTemplateSource(target, 'svg', text);

        let doc: Document;

        const isSnippet = !text.slice(0, 4).toLowerCase().startsWith('<svg');
        if (isSnippet) {
            doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${text}</svg>`, 'text/html');
            const rootElement = doc.body.firstElementChild?.firstElementChild;
            if (rootElement) {
                doc.body.insertBefore(rootElement, doc.body.firstElementChild);
            }
        } else {
            doc = new DOMParser().parseFromString(text, 'image/svg+xml');
        }

        Reflect.set(target.prototype, REACTIVE_TEMPLATE_DOM, { document: doc });
    };
}

export const INJECTED_NS_PREFIX = 'https://civkit.naiver.org/';

export function XHTML(text: string) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof target !== 'function') {
            throw new TypeError("XHTML decorator is intended for classes themselves.");
        }
        addTemplateSource(target, 'xhtml', text);

        const nsInjections = [
            'xmlns="http://www.w3.org/1999/xhtml"',
            ...nsCollection.map((ns) => `xmlns:${ns}="${INJECTED_NS_PREFIX}${ns}"`),
        ];
        const firstClose = text.indexOf('>');
        if (firstClose === -1) {
            throw new Error("Invalid XHTML template");
        }
        text = text.slice(0, firstClose) + ' ' + nsInjections.join(' ') + text.slice(firstClose);

        const doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');

        Reflect.set(target.prototype, REACTIVE_TEMPLATE_DOM, { document: doc });
    };
}

/**
 * Rewrites a parsed sheet's selectors in place, between shadow-root (`:host`) and `@scope`
 * (`:scope`) forms. Nested rules and rules in `@media`, `@supports`, ... are included.
 */
export function mangleSelectorText(cssRules: CSSRuleList, direction: 'toScoped' | 'toShadow' = 'toScoped'): void {
    for (let i = 0; i < cssRules.length; i++) {
        // Checked by shape: not every DOM has `CSSGroupingRule`.
        const rule = cssRules[i] as CSSRule & { selectorText?: unknown; cssRules?: CSSRuleList; };
        if (typeof rule.selectorText === 'string') {
            rule.selectorText = direction === 'toScoped' ? toScopedSelector(rule.selectorText) : toShadowSelector(rule.selectorText);
        }
        if (rule.cssRules) {
            mangleSelectorText(rule.cssRules, direction);
        }
    }
}

/**
 * `:host` -> `:scope`, `:host(X)` -> `:scope:is(X)`. `:host-context()` is left as is.
 *
 * Expects `selectorText` as the browser serializes it, where `:host` can only be followed by `(`,
 * `-context` or the rest of the selector. A `:host` inside an attribute value would be rewritten too.
 */
export function toScopedSelector(selectorText: string): string {
    const [before, ...afterEachHost] = selectorText.split(':host');

    const rewritten = afterEachHost.map((after) => {
        if (after.startsWith('-context')) {
            return `:host${after}`;
        }

        return after.startsWith('(') ? `:scope:is${after}` : `:scope${after}`;
    });

    return `${before}${rewritten.join('')}`;
}

/** `:scope` -> `:host`. */
export function toShadowSelector(selectorText: string): string {
    return selectorText.replaceAll(':scope', ':host');
}

export function CSS(text: string, isGlobal: boolean = false) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof target !== 'function') {
            throw new TypeError("CSS decorator is intended for classes themselves.");
        }
        addTemplateSource(target, isGlobal ? 'global-css' : 'css', text);

        Reflect.set(target.prototype, REACTIVE_TEMPLATE_SHEET, { text, isGlobal });
    };
}

export interface TypedString {
    value: string;
    type: string;
}

export function Template(html: string | TypedString, css?: string) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof html === 'string') {
            HTML(html)(target);
        } else if (html.type === 'application/xhtml+xml') {
            XHTML(html.value)(target);
        } else if (html.type === 'image/svg+xml') {
            SVG(html.value)(target);
        } else {
            HTML(html.value)(target);
        }
        if (css) {
            CSS(css)(target);
        }
    };
}

export function ElementTemplate(html: string | TypedString, css?: string) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof html === 'string') {
            HTML(html, true)(target);
        } else if (html.type === 'application/xhtml+xml') {
            throw new Error("XHTML is not supported as Element template.");
        } else if (html.type === 'image/svg+xml') {
            throw new Error("SVG is not supported as Element template.");
        } else {
            HTML(html.value, true)(target);
        }
        if (css) {
            CSS(css)(target);
        }
    };
}


// HTML no-op template formatter
function _noop(strings: TemplateStringsArray, ...values: any[]): string {
    let result = '';
    for (let i = 0; i < strings.length; i++) {
        result += strings[i];
        if (i < values.length) {
            result += values[i];
        }
    }
    return result;
}

/**
 * Template tags. Their type parameters only inform `@civkit/fe-tsmapper`: `_Host` is the class the
 * template's expressions resolve against, `_Components` its child components by tag name
 * (`{ TaskItem: typeof TaskItem }`).
 */
export function html<_Host = unknown, _Components = unknown>(strings: TemplateStringsArray, ...values: any[]): string {
    return _noop(strings, ...values);
}

export const css = _noop;

export function xhtml<_Host = unknown, _Components = unknown>(strings: TemplateStringsArray, ...values: any[]): TypedString {
    return {
        value: _noop(strings, ...values),
        type: 'application/xhtml+xml'
    };
}

export function svg<_Host = unknown, _Components = unknown>(strings: TemplateStringsArray, ...values: any[]): TypedString {
    return {
        value: _noop(strings, ...values),
        type: 'image/svg+xml'
    };
}
