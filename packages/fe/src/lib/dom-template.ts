/* eslint-disable @typescript-eslint/no-unused-vars */
import { nsCollection } from "../protocol.ts";


let serial = 1;
export const REACTIVE_TEMPLATE_IDENTIFIER = Symbol('REACTIVE_TEMPLATE_IDENTIFIER');
export const REACTIVE_TEMPLATE_DOM = Symbol('REACTIVE_TEMPLATE_DOM');
export const REACTIVE_TEMPLATE_SHEET = Symbol('REACTIVE_TEMPLATE_SHEET');
export interface ReactiveTemplateMixin {
    new(...args: unknown[]): unknown;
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

export function identify(target: ReactiveTemplateMixin, reIdentity?: any): string {
    if (!(typeof target === 'function')) {
        throw new TypeError("Only Class can be identified");
    }

    const n = Reflect.get(target, REACTIVE_TEMPLATE_IDENTIFIER);
    if (n && !reIdentity) {
        return n;
    }

    const thisSerial = serial++;

    const nn = `${target.name}-0x${thisSerial.toString(16)}`;

    Reflect.set(target, REACTIVE_TEMPLATE_IDENTIFIER, nn);

    if (identifyListeners.size) {
        for (const listener of identifyListeners) {
            listener(target);
        }
    }

    return nn;
}

export function HTML(text: string, isElementTemplate?: boolean) {
    return function <T extends ReactiveTemplateMixin>(target: T) {
        if (typeof target !== 'function') {
            throw new TypeError("HTML decorator is intended for classes themselves.");
        }
        identify(target);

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
        identify(target);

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
        identify(target);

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
        identify(target, !target.hasOwnProperty(REACTIVE_TEMPLATE_IDENTIFIER));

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

export function html<_Host = unknown>(strings: TemplateStringsArray, ...values: any[]): string {
    return _noop(strings, ...values);
}

export const css = _noop;

export function xhtml<_Host = unknown>(strings: TemplateStringsArray, ...values: any[]): TypedString {
    return {
        value: _noop(strings, ...values),
        type: 'application/xhtml+xml'
    };
}

export function svg<_Host = unknown>(strings: TemplateStringsArray, ...values: any[]): TypedString {
    return {
        value: _noop(strings, ...values),
        type: 'image/svg+xml'
    };
}
