import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mangleSelectorText, toScopedSelector, toShadowSelector } from '@civkit/fe';

describe('toScopedSelector', () => {
    it('turns :host and :host(X) into their @scope forms', () => {
        assert.equal(toScopedSelector(':host'), ':scope');
        assert.equal(toScopedSelector(':host .title, :host > p'), ':scope .title, :scope > p');
        assert.equal(toScopedSelector(':host(.active) .title'), ':scope:is(.active) .title');
        assert.equal(toScopedSelector(':host(:not(.a, .b))'), ':scope:is(:not(.a, .b))');
        assert.equal(toScopedSelector(':host-context(.dark) p'), ':host-context(.dark) p');
    });

    it('rewrites :host nested in other pseudo-classes', () => {
        assert.equal(toScopedSelector('p:not(:host)'), 'p:not(:scope)');
        assert.equal(toScopedSelector(':is(:host, .x) span'), ':is(:scope, .x) span');
    });

    it('leaves other pseudo-classes and pseudo-elements alone', () => {
        assert.equal(toScopedSelector('a:hover, p::before'), 'a:hover, p::before');
    });

    it('turns :scope back into :host', () => {
        assert.equal(toShadowSelector(':scope .title'), ':host .title');
    });
});

describe('mangleSelectorText', () => {
    /** Stand-in CSSOM rules: `selectorText` for style rules, `cssRules` for nested ones. */
    const rule = (selectorText: string | undefined, children?: object[]) => ({
        ...selectorText === undefined ? {} : { selectorText },
        ...children ? { cssRules: children } : {},
    });

    it('rewrites a style rule and its nested rules, at any depth, and rules in group rules', () => {
        const nestedChild = rule(':host > &');
        const styleWithNesting = rule(':host', [rule('& .title'), rule(':host(.on) &', [nestedChild])]);
        const inMedia = rule(':host p');
        const media = rule(undefined, [inMedia]);
        const sheet = [styleWithNesting, media] as unknown as CSSRuleList;

        mangleSelectorText(sheet, 'toScoped');

        assert.equal((styleWithNesting as any).selectorText, ':scope');
        assert.equal((styleWithNesting as any).cssRules[0].selectorText, '& .title');
        assert.equal((styleWithNesting as any).cssRules[1].selectorText, ':scope:is(.on) &');
        assert.equal((nestedChild as any).selectorText, ':scope > &');
        assert.equal((inMedia as any).selectorText, ':scope p');
    });
});
