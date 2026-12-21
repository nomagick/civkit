import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DecodingMode } from 'entities/decode';
import { ComponentDirective, decodeCharacterReferences, SourceText } from '@civkit/fe-tsmapper';

describe('SourceText', () => {
    const file = 'xx<p title="a &amp;&amp; b">';

    it('maps a verbatim slice one-to-one', () => {
        const text = SourceText.verbatim(file, 2, 8);
        assert.equal(text.text, '<p tit');
        assert.deepEqual(text.originalRange(1, 3), { start: 3, end: 5 });
    });

    it('maps decoded parts as a whole and kept parts exactly', () => {
        const value = SourceText.verbatim(file, file.indexOf('a &'), file.lastIndexOf('"'));
        const decoded = decodeCharacterReferences(value, DecodingMode.Attribute);
        assert.equal(decoded.text, 'a && b');
        // `b` sits after both references, and still maps to itself.
        assert.deepEqual(decoded.originalRange(5, 6), { start: file.indexOf('b"'), end: file.indexOf('b"') + 1 });
        // The second `&` maps to the second `&amp;`.
        const second = file.indexOf('&amp;', file.indexOf('&amp;') + 1);
        assert.deepEqual(decoded.originalRange(3, 4), { start: second, end: second + 5 });
        assert.equal(decoded.pieces.filter((p) => !p.exact).length, 2);
    });

    it('slices through decoded text', () => {
        const value = SourceText.verbatim(file, file.indexOf('a &'), file.lastIndexOf('"'));
        const decoded = decodeCharacterReferences(value, DecodingMode.Attribute).slice(5);
        assert.equal(decoded.text, 'b');
        assert.equal(decoded.pieces.length, 1);
        assert.equal(decoded.pieces[0].originalStart, file.indexOf('b"'));
    });

    it('leaves unknown references alone', () => {
        const decoded = decodeCharacterReferences(SourceText.verbatim('a &nosuch; b'), DecodingMode.Legacy);
        assert.equal(decoded.text, 'a &nosuch; b');
        assert.ok(decoded.pieces.every((p) => p.exact));
    });
});

describe('ComponentDirective', () => {
    const read = (comment: string) => ComponentDirective.fromComment(SourceText.verbatim(comment));

    it('reads an export name', () => {
        const d = read(' civ:component TaskItem ')!;
        assert.equal(d.exportName?.text, 'TaskItem');
        assert.equal(d.specifier, undefined);
        assert.deepEqual(d.exportName!.originalRange(0, 8), { start: 15, end: 23 });
    });

    it('reads a module and export', () => {
        const d = read(' civ:component ./shared/rows.ts#TaskRow ')!;
        assert.equal(d.specifier?.text, './shared/rows.ts');
        assert.equal(d.exportName?.text, 'TaskRow');
    });

    it('reads a module alone', () => {
        const d = read('civ:component ../rows.ts')!;
        assert.equal(d.specifier?.text, '../rows.ts');
        assert.equal(d.exportName, undefined);
    });

    it('ignores other comments', () => {
        assert.equal(read(' just a comment '), undefined);
        assert.equal(read(' civ:componentX Foo '), undefined);
        assert.equal(read(' civ:component '), undefined);
        assert.equal(read(' civ:component Foo Bar '), undefined);
    });
});
