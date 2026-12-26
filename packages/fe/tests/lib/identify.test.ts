import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CivComponent, CSS, HTML, Template } from '@civkit/fe';
import { hashText, identify, onComponentIdentified } from '@civkit/fe/dom-template';

describe('identify', () => {
    it('is <ClassName>-<hash of template and sheet source>', () => {
        @Template('<p>{{ a }}</p>', ':host { color: red; }')
        class Foo extends CivComponent { }

        assert.equal(identify(Foo), `Foo-${hashText('html:<p>{{ a }}</p>\ncss::host { color: red; }')}`);
    });

    it('is the same for separately declared classes with the same name and sources', () => {
        const declare = () => {
            @Template('<p>same</p>', 'p { margin: 0; }')
            class Same extends CivComponent { }

            return Same;
        };
        const first = declare();
        const second = declare();

        assert.notEqual(first, second);
        assert.equal(identify(first), identify(second));
    });

    it('does not depend on the order classes are identified in', () => {
        const declare = () => {
            @Template('<b>one</b>')
            class One extends CivComponent { }
            @Template('<b>two</b>')
            class Two extends CivComponent { }

            return [One, Two] as const;
        };
        const [one1, two1] = declare();
        const [one2, two2] = declare();
        const ids1 = [identify(one1), identify(two1)];
        const ids2 = [identify(two2), identify(one2)].reverse();

        assert.deepEqual(ids1, ids2);
    });

    it('covers a sheet applied before the template', () => {
        @HTML('<p>x</p>')
        @CSS('p { color: blue; }')
        class CssFirst extends CivComponent { }

        assert.equal(identify(CssFirst), `CssFirst-${hashText('css:p { color: blue; }\nhtml:<p>x</p>')}`);
    });

    it('drops an identifier computed before a source was added', () => {
        @HTML('<p>x</p>')
        class Late extends CivComponent { }
        const before = identify(Late);
        CSS('p { color: red; }')(Late);

        assert.notEqual(identify(Late), before);
    });

    it('gives a subclass without its own sources the identifier of its ancestor', () => {
        @Template('<p>parent</p>')
        class Parent extends CivComponent { }
        class Child extends Parent { }
        class GrandChild extends Child { }

        assert.equal(identify(Child), identify(Parent));
        assert.equal(identify(GrandChild), identify(Parent));
    });

    it('gives a subclass with its own sheet an identifier of its own', () => {
        @Template('<p>parent</p>')
        class Parent extends CivComponent { }
        @CSS('p { color: red; }')
        class Child extends Parent { }

        assert.notEqual(identify(Child), identify(Parent));
        assert.match(identify(Child), /^Child-/);
    });

    it('hashes the class name of a class without template or sheet', () => {
        class Bare extends CivComponent { }

        assert.equal(identify(Bare), `Bare-${hashText('Bare')}`);
    });

    it('notifies listeners once a class gets its first source', () => {
        const seen: unknown[] = [];
        const dispose = onComponentIdentified((target) => seen.push(target));
        try {
            @Template('<p>n</p>', 'p { color: red; }')
            class Noticed extends CivComponent { }
            identify(Noticed);

            assert.deepEqual(seen, [Noticed]);
        } finally {
            dispose();
        }
    });

    it('throws for anything but a class', () => {
        assert.throws(() => identify({} as any), TypeError);
    });
});

describe('hashText', () => {
    it('is base 62, at most 9 characters, and stable', () => {
        for (const text of ['', 'a', 'Bare', '<p>{{ a }}</p>', 'x'.repeat(10_000)]) {
            const hash = hashText(text);
            assert.match(hash, /^[0-9a-zA-Z]{1,9}$/);
            assert.equal(hashText(text), hash);
        }
        assert.notEqual(hashText('a'), hashText('b'));
    });
});
