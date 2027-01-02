import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EtsTemplateFile, HtmlTemplateFile, SpanMapKind, TypeScriptParser, DIAGNOSTIC_INVALID_EXPRESSION, DIAGNOSTIC_ATTRIBUTE_CASE } from '@civkit/fe-tsmapper';
import { assertValidMappings, offsetOf, originalOffsetOf } from './helpers.ts';

describe('HtmlTemplateFile', () => {
    const transform = (content: string, fileName = '/p/src/task-list.html') => {
        const result = new HtmlTemplateFile(fileName, content).transform();
        assertValidMappings(result, content);

        return result;
    };

    it('types the template against the sibling module by default', () => {
        const result = transform('<h1>{{ heading }}</h1>');
        assert.ok(result.text.includes('import type * as __civModule from "./task-list.ts";'));
        assert.ok(result.text.includes('type __Host = __CivPickComponent<typeof __civModule>;'));
        assert.ok(result.text.includes('(__s["heading"]);'));
        assert.ok(result.text.includes('export default __civTemplateText;'));
    });

    it('imports the class a civ:component directive names, mapped to the directive', () => {
        const content = '<!-- civ:component ./other.ts#Panel -->\n<h1>{{ title }}</h1>';
        const result = transform(content);
        const importAt = result.text.indexOf('import type { Panel as __Host } from "./other.ts";');
        assert.ok(importAt >= 0, result.text);
        assert.equal(originalOffsetOf(result, importAt + 'import type { '.length), offsetOf(content, 'Panel'));
        assert.equal(originalOffsetOf(result, result.text.indexOf('./other.ts')), offsetOf(content, './other.ts'));
    });

    it('turns *for, *if, *elif and *else into code, with loop variables as locals', () => {
        const content = [
            '<ul *if="items.length">',
            '  <li *for="[i, item] of items.entries()" @click="pick(item, $event)">{{ i }} {{ item.name }}</li>',
            '</ul>',
            '<p *elif="loading">…</p>',
            '<p *else>none</p>',
        ].join('\n');
        const text = transform(content).text;
        const order = [
            'if (__s["items"].length) {',
            'for (const [i, item] of __s["items"].entries()) {',
            'const $event = null! as __CivEvent<"click">;',
            '__civHandler($event, (__s["pick"](item, $event)));',
            '(i);',
            '(item.name);',
            'else if (__s["loading"]) {',
            'else {',
        ];
        let at = 0;
        for (const piece of order) {
            const found = text.indexOf(piece, at);
            assert.ok(found >= 0, `missing, or out of order: ${piece}\n${text}`);
            at = found;
        }
    });

    it('maps identifiers back through character references', () => {
        const content = '<p :title="a &amp;&amp; b"></p>';
        const result = transform(content);
        const virtualB = result.text.indexOf('__s["b"]') + '__s["'.length;
        assert.equal(originalOffsetOf(result, virtualB), offsetOf(content, 'b"'));
    });

    it('writes *model as the assignment the runtime compiles', () => {
        assert.ok(transform('<input *model="draft">').text.includes('__s["draft"] = __civAny;'));
    });

    it('reports invalid expressions where they are written, as the runtime would fail on them', () => {
        const content = '<p>{{ a; b }}</p><input *model="x + 1">';
        const result = transform(content);
        assert.deepEqual(result.diagnostics?.map((d) => [d.code, d.start]), [
            [DIAGNOSTIC_INVALID_EXPRESSION, offsetOf(content, ';')],
            [DIAGNOSTIC_INVALID_EXPRESSION, offsetOf(content, 'x + 1')],
        ]);
    });

    it('reports named bindings written with capitals, which HTML lower-cases', () => {
        const content = '<p .fooBar="a" :aria-label="b" @@myEvent.stop="c()" *If="d" .innerHTML="e"></p>';
        const result = transform(content);
        assert.deepEqual(result.diagnostics?.map((d) => [d.code, d.start, d.length]), [
            [DIAGNOSTIC_ATTRIBUTE_CASE, offsetOf(content, '.fooBar'), '.fooBar'.length],
            [DIAGNOSTIC_ATTRIBUTE_CASE, offsetOf(content, '@@myEvent.stop'), '@@myEvent.stop'.length],
            [DIAGNOSTIC_ATTRIBUTE_CASE, offsetOf(content, '.innerHTML'), '.innerHTML'.length],
        ]);
        assert.match(result.diagnostics![0].messageText, /'\.fooBar' is read as '\.foobar'.*Write '\.foo-bar' instead/);
        assert.match(result.diagnostics![1].messageText, /Write '@@my-event\.stop' instead/);
        // Kebab case cannot spell `innerHTML`.
        assert.ok(!result.diagnostics![2].messageText.includes('Write'), result.diagnostics![2].messageText);
    });

    it('follows the runtime: no text in *plain elements, nothing in <template>, no empty expressions', () => {
        const text = transform('<p *plain>{{ skipped }}<b>{{ kept }}</b></p><template>{{ inert }}</template><a :href="">x</a>').text;
        assert.ok(!text.includes('skipped'));
        assert.ok(text.includes('__s["kept"]'));
        assert.ok(!text.includes('inert'));
        assert.ok(!text.includes('(__civAny);'), text);
    });
});

describe('EtsTemplateFile', () => {
    const parser = new TypeScriptParser();
    after(() => parser.close());
    const transform = (content: string) => {
        const result = new EtsTemplateFile('/p/src/a.ets', content, { tags: new Set(['html', 'xhtml', 'svg']), parser }).transform();
        assertValidMappings(result, content);

        return result;
    };

    it('keeps the file as written and checks a template at the end of its class', () => {
        const content = [
            "import { html, Template, CivComponent } from '@civkit/fe';",
            '@Template(html`<p>{{ secret }}</p>`)',
            'export class A extends CivComponent {',
            '    private secret = 1;',
            '}',
            '',
        ].join('\n');
        const result = transform(content);
        const classEnd = content.lastIndexOf('}');
        assert.ok(result.text.startsWith(content.slice(0, classEnd)), result.text);
        assert.ok(result.text.slice(classEnd).startsWith('\nstatic { const __civClass = this;\n;(function (this: InstanceType<typeof __civClass>) {\n'), result.text);
        assert.ok(result.text.endsWith('});\n}\n}\n'), result.text);
        // Inside the class: property access, private members included.
        const virtualSecret = result.text.indexOf('__s.secret') + '__s.'.length;
        assert.equal(originalOffsetOf(result, virtualSecret), offsetOf(content, 'secret }}'));
        // The template text itself is left unmapped in the copy of the file: the check maps it.
        assert.equal(originalOffsetOf(result, content.indexOf('secret }}')), undefined);
    });

    it('reports capitalized bindings in html and svg snippets, not in xhtml or svg documents', () => {
        const content = [
            'class A {',
            '    a = html`<p .fooBar="x"></p>`;',
            '    b = svg`<rect :pathLength="x"/>`;',
            '    c = xhtml`<p .fooBar="x"></p>`;',
            '    d = svg`<svg><rect :pathLength="x"/></svg>`;',
            '}',
            '',
        ].join('\n');
        const result = transform(content);
        assert.deepEqual(result.diagnostics?.filter((d) => d.code === DIAGNOSTIC_ATTRIBUTE_CASE).map((d) => d.start), [
            offsetOf(content, '.fooBar'),
            offsetOf(content, ':pathLength'),
        ]);
    });

    it('checks a template of a class declared inside a function, in that function', () => {
        const content = 'export function make(n: number) {\n    return class Made { t = html`<p>{{ n2 }}</p>`; n2 = n; };\n}\n';
        const result = transform(content);
        const block = result.text.indexOf('static {');
        assert.ok(block > 0 && block < result.text.indexOf('};\n}'), result.text);
        assert.equal(originalOffsetOf(result, result.text.indexOf('__s.n2') + '__s.'.length), offsetOf(content, 'n2 }}'));
    });

    it('maps identifiers back through escape sequences', () => {
        const content = 'class A {\n    t = html`<p>\\u0041\\n{{ value }}</p>`;\n}\n';
        const result = transform(content);
        const virtualValue = result.text.indexOf('__s.value') + '__s.'.length;
        assert.equal(originalOffsetOf(result, virtualValue), offsetOf(content, 'value'));
    });

    it('keeps the map valid in the half-typed states of an edit', () => {
        // Each used to map one original range twice, or out of order.
        const templates = [
            '<p>${x}{{ a }}</p>',
            '<p :title="a" class="${x}">{{ b }}</p>',
            '<p :title="a" *if="b">x</p>',
            '<p :title="x" *for="x of xs">{{ x }}</p>',
            '<b\\utton @click="a++">-</button>',
            '<p *if="b">1</p><p *else>{{ a - b }} to go.</p{>',
            '<p>{{ a - b </p>',
        ];
        for (const tpl of templates) {
            transform(`declare const x: string;\nclass A { a = 1; b = true; xs = [1]; t = html\`${tpl}\`; }\n`);
        }
    });

    it('checks templates outside their class through the type argument', () => {
        const content = 'export const t = html<Panel>`<p>{{ title }}</p>`;\n';
        const result = transform(content);
        assert.ok(result.text.includes('(function (this: Panel) {'), result.text);
        assert.ok(result.text.includes('(__s["title"]);'));
    });

    it('leaves alone templates with no class, holes, other tags and member tags', () => {
        const content = [
            'const a = html`<p>{{ orphan }}</p>`;',
            'class B { t = html`<p>{{ ${x} }} {{ fine }}</p>`; u = other`{{ no }}`; v = lit.html`{{ nope }}`; }',
        ].join('\n');
        const text = transform(content).text;
        assert.ok(!text.includes('orphan)'));
        assert.ok(text.includes('__s.fine'));
        assert.ok(!text.includes('__s.no'));
        assert.ok(!text.includes('__s.nope'));
    });

    it('maps the tags of resolved child components to their classes', () => {
        const content = [
            "import { html, Template, CivComponent, ResolveComponents } from '@civkit/fe';",
            "import * as rows from './rows.ets';",
            "@ResolveComponents({ TaskItem, 'task-row': rows.TaskRow, Inline: class extends CivComponent { } })",
            '@Template(html`<ul><taskitem .task="t"></TaskItem><task-row></task-row><inline></inline><p></p></ul>`)',
            'export class A extends CivComponent {',
            '    static override components = { ...CivComponent.components, Extra };',
            '    t = 1;',
            '}',
            'class TaskItem extends CivComponent { }',
            'class Extra extends CivComponent { }',
            '',
        ].join('\n');
        const result = transform(content);
        const text = result.text;
        const atomAt = (virtual: number) => result.mappings!.find(([vStart, , , , kind]) => kind === SpanMapKind.Atom && vStart === virtual);
        const tagRefs = (classRef: string) => {
            const written = `(null! as typeof ${classRef});`;
            const found: [number, number][] = [];
            for (let at = text.indexOf(written); at >= 0; at = text.indexOf(written, at + 1)) {
                const segment = atomAt(at + '(null! as typeof '.length);
                assert.ok(segment, `${classRef} at ${at} is not mapped`);
                found.push([segment[2], segment[3]]);
            }

            return found;
        };
        // Matched regardless of case; start and end tags both map, with tag-name length.
        assert.deepEqual(tagRefs('TaskItem'), [
            [offsetOf(content, 'taskitem'), 'taskitem'.length],
            [offsetOf(content, 'TaskItem>'), 'TaskItem'.length],
        ]);
        assert.deepEqual(tagRefs('rows.TaskRow'), [
            [offsetOf(content, 'task-row>'), 'task-row'.length],
            [offsetOf(content, 'task-row>', 1), 'task-row'.length],
        ]);
        // Not a name: left alone. Not a component: nothing written.
        assert.ok(!text.includes('typeof class'), text);
        assert.equal(text.match(/null! as typeof/g)?.length, 4, text);
        // The tag comes before the element's own expressions.
        assert.ok(text.indexOf('(null! as typeof TaskItem);') < text.indexOf('(__s.t)'), text);
        // `.task` is checked against the component's property, its name mapped to the written one.
        const propCheck = '__civSet<(typeof TaskItem.prototype)["task"]>((__s.t));';
        assert.ok(text.includes(propCheck), text);
        const nameAt = text.indexOf(propCheck) + '__civSet<(typeof TaskItem.prototype)["'.length;
        assert.ok(result.mappings!.some(([vStart, , start]) => vStart === nameAt && start === offsetOf(content, 'task="t"')), text);
    });

    it('reads components from a static components initializer, and for a type argument naming a class of the file', () => {
        const content = [
            "import { html, CivComponent } from '@civkit/fe';",
            'export class A extends CivComponent {',
            '    static override components = { Extra };',
            '}',
            'class Extra extends CivComponent { }',
            'export const tpl = html<A>`<extra></extra>`;',
            '',
        ].join('\n');
        const text = transform(content).text;
        assert.equal(text.match(/\(null! as typeof Extra\);/g)?.length, 2, text);
    });

    it('checks a template held by a variable against the first class it is decorated on or set to', () => {
        const content = [
            "import { html, Template, CivComponent } from '@civkit/fe';",
            'const tpl = html`<p>{{ secret }}</p>`;',
            'const field = html`<p>{{ other }}</p>`;',
            '@Template(tpl)',
            'export class A extends CivComponent {',
            '    private secret = 1;',
            '}',
            'export class B extends CivComponent {',
            '    static template = tpl;',
            '    template = field;',
            '    other = 2;',
            '}',
            '',
        ].join('\n');
        const result = transform(content);
        const text = result.text;
        // Each check goes in its own class's static block, with property access.
        const aEnd = text.indexOf('}\nexport class B');
        const secretAt = text.indexOf('__s.secret');
        assert.ok(secretAt >= 0 && secretAt < aEnd, text);
        assert.ok(text.indexOf('__s.other') > aEnd, text);
        assert.equal(text.match(/__s\.secret/g)?.length, 1, text);
        assert.equal(originalOffsetOf(result, secretAt + '__s.'.length), offsetOf(content, 'secret }}'));
    });

    it('leaves a variable-held template alone when its class comes before it', () => {
        const content = [
            "import { html, CivComponent } from '@civkit/fe';",
            'export class A extends CivComponent {',
            '    template = tpl;',
            '}',
            'const tpl = html`<p>{{ late }}</p>`;',
            '',
        ].join('\n');
        assert.ok(!transform(content).text.includes('__s.late'));
    });

    it('resolves child component tags through the second type argument, ahead of the host components', () => {
        const content = [
            "import { html, CivComponent, ResolveComponents } from '@civkit/fe';",
            "import * as rows from './rows.ets';",
            '@ResolveComponents({ Item: Other })',
            'export class A extends CivComponent { }',
            'class TaskItem extends CivComponent { }',
            'class Other extends CivComponent { }',
            "export const tpl = html<A, { Item: typeof TaskItem; 'task-row': typeof rows.TaskRow; bad: string }>`<item></item><task-row></task-row><bad></bad>`;",
            '',
        ].join('\n');
        const text = transform(content).text;
        assert.equal(text.match(/\(null! as typeof TaskItem\);/g)?.length, 2, text);
        assert.equal(text.match(/\(null! as typeof rows\.TaskRow\);/g)?.length, 2, text);
        assert.equal(text.match(/null! as typeof/g)?.length, 4, text);
    });
});
