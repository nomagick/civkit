import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
    CivComponent,
    resolveScope,
    Reactive,
    ResolveComponents,
    Template,
    html,
    svg,
    xhtml,
    scss,
} from '@civkit/fe';
import { ExpressionCollector, compileComponent } from '@civkit/fe-aot';
import { GeneratorFunction } from '@civkit/fe/lang';
import { REACTIVE_TEMPLATE_SHEET } from '@civkit/fe';

/**
 * Executes an emitted central expressions ES module in strict mode against the real
 * `CivComponent` and `resolveScope` exports (simulating `import './civ-expressions'`).
 */
function executeEmittedExpressionsModule(moduleCode: string): void {
    const body = moduleCode
        .replace(/^import\s+\{[^}]+\}\s+from\s+["'][^"']+["'];?\s*$/gm, '')
        .replace(/\bexport\s+/g, '');
    const runner = vm.runInThisContext(
        `(function (CivComponent, __civScope) { "use strict";\n${body}\n})`,
    ) as (C: typeof CivComponent, s: typeof resolveScope) => void;
    runner(CivComponent, resolveScope);
}

async function flushRender(): Promise<void> {
    await new Promise((r) => setTimeout(r, 30));
    await new Promise((r) => setTimeout(r, 30));
}

describe('AOT Live Component Inspection, Central Expressions Module & Strict CSP Runtime', () => {
    it('picks templates and CSS directly from loaded components (including scss & async-built components) and runs under strict CSP', async () => {
        // 1. Standard component with scss`...` evaluated natively when loaded
        @Template(html`
            <div>
                <h1 :class="{ active: isActive }" :style="{ color }">{{ title }} ({{ count }})</h1>
                <button id="inc" @click="increment()">+</button>
                <button id="toggle" @click="isActive = !isActive">Toggle</button>
                <input id="inp" *model="title" />
                <p id="branch-a" *if="count === 0">zero</p>
                <p id="branch-b" *elif="count === 1">one</p>
                <p id="branch-c" *else>many</p>
                <ul>
                    <li *for="[idx, item] of items.entries()" :title="idx">{{ idx }}:{{ item.name }}</li>
                </ul>
                <span $ref="captureRef($element)">ref-target</span>
            </div>
        `, scss`
            $bold: bold;
            :host {
                .active { font-weight: $bold; }
            }
        `)
        class CounterWidget extends CivComponent {
            @Reactive title = 'Hello';
            @Reactive count = 0;
            @Reactive isActive = true;
            @Reactive color = 'green';
            @Reactive items = [{ name: 'alpha' }, { name: 'beta' }];
            capturedEl?: Element;

            increment() {
                this.count++;
            }
            captureRef(el: Element) {
                this.capturedEl = el;
            }
        }

        // 2. Dynamically & asynchronously generated component (impossible for static AST scanners!)
        // Also tests cross-component literal text isolation: CounterWidget has `title`, while
        // DynamicBadge has a plain text node `"title"` next to `{{ badgeLabel }}`.
        async function createDynamicBadge(accentColor: string) {
            await Promise.resolve();
            const dynamicMarkup = `<section><p id="literal-mix" :data="isActive">title<span>!</span>{{ badgeLabel }}</p></section>`;
            const dynamicCss = `:host { color: ${accentColor}; }`;

            @Template(dynamicMarkup, dynamicCss)
            class DynamicBadge extends CivComponent {
                @Reactive isActive = true;
                @Reactive title = 'SHOULD_NOT_REPLACE_LITERAL';
                @Reactive badgeLabel = 'async-ok';
            }
            return DynamicBadge;
        }
        const DynamicBadge = await createDynamicBadge('#123456');

        // 3. Another read-only `title` consumer loaded BEFORE CounterWidget (`*model="title"`)
        @Template(html`<div :data-t="title"></div>`)
        class ReadOnlyTitleComp extends CivComponent {
            @Reactive title = 'ro';
        }

        // Collect directly from live loaded component classes (or module namespace)
        const collector = new ExpressionCollector();
        collector.addModule({
            ReadOnlyTitleComp,
            CounterWidget,
            DynamicBadge,
            notAComponent: 123,
            plainHelper: () => 'ignored',
        });

        // Verify live evaluated CSS was picked straight off the loaded classes
        assert.ok(collector.styles.get(CounterWidget)?.text.includes(':host .active{font-weight:bold}'));
        assert.strictEqual(collector.styles.get(DynamicBadge)?.text, ':host { color: #123456; }');

        // Verify deduplication in central emitted module (`"title"` entry key appears once, upgraded to 2-arg *model)
        const emittedModule = collector.emitModule();
        assert.ok(emittedModule.includes('import { CivComponent, resolveScope as __civScope } from "@civkit/fe";'));
        assert.strictEqual(emittedModule.match(/\["title",/g)?.length, 1);
        assert.ok(!emittedModule.includes('new Function'));

        const origFunction = globalThis.Function;
        const origReplaceSync = (globalThis.CSSStyleSheet?.prototype as any)?.replaceSync;
        const origGetName = (customElements as any).getName;
        if (globalThis.CSSStyleSheet && typeof origReplaceSync !== 'function') {
            (globalThis.CSSStyleSheet.prototype as any).replaceSync = function (t: string) {
                (this as any)._cssText = t;
            };
        }
        if (typeof origGetName !== 'function') {
            (customElements as any).getName = () => null;
        }
        if (!document.adoptedStyleSheets) {
            Object.defineProperty(document, 'adoptedStyleSheets', { value: [], configurable: true, writable: true });
        }

        // Load the single central expressions module once (simulating `import './civ-expressions'`)
        executeEmittedExpressionsModule(emittedModule);

        const cspThrow = function (...args: string[]) {
            // jsdom's internal CSS selector engine (nwsapi) compiles selectors via Function;
            // real browsers execute querySelector natively in C++. Forbid Function everywhere else.
            if (new Error().stack?.includes('nwsapi')) {
                return origFunction(...args);
            }
            throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source.");
        };
        (globalThis as any).Function = cspThrow;

        try {
            const widget = new CounterWidget();
            const badge = new DynamicBadge();
            document.body.append(widget.element, badge.element);
            await flushRender();

            const h1 = widget.element.querySelector('h1')!;
            assert.strictEqual(h1.textContent, 'Hello (0)');
            assert.strictEqual(h1.classList.contains('active'), true);
            assert.strictEqual((h1 as HTMLElement).style.color, 'green');
            assert.strictEqual(widget.element.querySelector('#branch-a')?.textContent, 'zero');
            assert.strictEqual(widget.element.querySelector('#branch-b'), null);
            assert.strictEqual(widget.element.querySelectorAll('li').length, 2);
            assert.strictEqual(widget.element.querySelectorAll('li')[0].textContent, '0:alpha');
            assert.strictEqual(widget.element.querySelectorAll('li')[1].getAttribute('title'), '1');
            assert.strictEqual(widget.capturedEl?.textContent, 'ref-target');

            // Verify async-built component rendered under strict CSP & kept literal text `"title"` intact
            const literalMix = badge.element.querySelector('#literal-mix')!;
            assert.strictEqual(literalMix.textContent, 'title!async-ok');
            assert.strictEqual(literalMix.getAttribute('data'), 'true');

            const sheetMeta = (widget as any)[REACTIVE_TEMPLATE_SHEET];
            assert.ok(sheetMeta.text.includes(':host .active{font-weight:bold}'));

            (widget.element.querySelector('#inc') as HTMLButtonElement).click();
            await flushRender();
            assert.strictEqual(widget.count, 1);
            assert.strictEqual(h1.textContent, 'Hello (1)');
            assert.strictEqual(widget.element.querySelector('#branch-a'), null);
            assert.strictEqual(widget.element.querySelector('#branch-b')?.textContent, 'one');

            (widget.element.querySelector('#toggle') as HTMLButtonElement).click();
            await flushRender();
            assert.strictEqual(widget.isActive, false);
            assert.strictEqual(h1.classList.contains('active'), false);

            const inp = widget.element.querySelector('#inp') as HTMLInputElement;
            assert.strictEqual(inp.value, 'Hello');
            inp.value = 'StrictCSP';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            await flushRender();
            assert.strictEqual(widget.title, 'StrictCSP');
            assert.strictEqual(h1.textContent, 'StrictCSP (1)');

            widget.items.push({ name: 'gamma' });
            await flushRender();
            assert.strictEqual(widget.element.querySelectorAll('li').length, 3);
            assert.strictEqual(widget.element.querySelectorAll('li')[2].textContent, '2:gamma');

            widget.element.remove();
            widget.cleanup();
            badge.element.remove();
            badge.cleanup();
        } finally {
            (globalThis as any).Function = origFunction;
            CivComponent.expressionMap.clear();
            CivComponent.generatorExpressionMap.clear();
            if (globalThis.CSSStyleSheet && typeof origReplaceSync !== 'function') {
                delete (globalThis.CSSStyleSheet.prototype as any).replaceSync;
            }
            if (typeof origGetName !== 'function') {
                delete (customElements as any).getName;
            }
        }
    });

    it('recursively discovers @ResolveComponents child graphs (including cycles), SVG snippets, and XHTML classes and matches JIT behavior', async () => {
        // Private leaf child discovered only through RootShell -> AotTreeItem -> LeafBadge
        @Template(html`<em class="leaf">{{ tag }}</em>`)
        class LeafBadge extends CivComponent {
            @Reactive tag = 'leaf';
        }

        @ResolveComponents({ AotTreeItem: undefined as any, LeafBadge })
        @Template(html`
            <li>
                <span class="name">{{ model.name }}</span>
                <ul *if="isFolder">
                    <AotTreeItem *for="model of model.children" .model="model"></AotTreeItem>
                </ul>
            </li>
        `)
        class AotTreeItem extends CivComponent {
            @Reactive model?: { name: string; children?: any[] };
            get isFolder() {
                return Array.isArray(this.model?.children);
            }
        }
        AotTreeItem.components.AotTreeItem = AotTreeItem;

        @ResolveComponents({ JitTreeItem: undefined as any })
        @Template(html`
            <li>
                <span class="name">{{ model.name }}</span>
                <ul *if="isFolder">
                    <JitTreeItem *for="model of model.children" .model="model"></JitTreeItem>
                </ul>
            </li>
        `)
        class JitTreeItem extends CivComponent {
            @Reactive model?: { name: string; children?: any[] };
            get isFolder() {
                return Array.isArray(this.model?.children);
            }
        }
        JitTreeItem.components.JitTreeItem = JitTreeItem;

        @Template(svg`<text :x="x" :y="y">{{ label }}</text>`)
        class AotSvgText extends CivComponent {
            @Reactive x = 10;
            @Reactive y = 20;
            @Reactive label = 'Axis';
        }
        @Template(svg`<text :x="x" :y="y">{{ label }}</text>`)
        class JitSvgText extends CivComponent {
            @Reactive x = 10;
            @Reactive y = 20;
            @Reactive label = 'Axis';
        }

        @Template(xhtml`<div><div render:for="item of list"><input type="text" prop:value="item.text" on:input="item.text = $event.target.value" /></div></div>`)
        class AotXhtmlList extends CivComponent {
            @Reactive list = [{ text: 'one' }, { text: 'two' }];
        }

        // Single root collector call discovers AotTreeItem (cyclic) + private LeafBadge automatically
        const collector = new ExpressionCollector();
        collector.addComponent(AotTreeItem);
        collector.addComponent(AotSvgText);
        collector.addComponent(AotXhtmlList);

        assert.strictEqual(collector.components.has(LeafBadge), true);
        assert.strictEqual(collector.expressions.has('{{ tag }}'), true);

        const data = {
            name: 'root',
            children: [
                { name: 'child-1' },
                { name: 'child-2', children: [{ name: 'grandchild' }] },
            ],
        };

        // Instantiate JIT components BEFORE registering AOT expressions
        const jitTree = new JitTreeItem();
        jitTree.model = structuredClone(data);
        const jsvg = new JitSvgText();
        document.body.append(jitTree.element, jsvg.element);
        await flushRender();

        // Register central AOT expressions and run AOT components
        executeEmittedExpressionsModule(collector.emitModule());
        try {
            const aotTree = new AotTreeItem();
            aotTree.model = structuredClone(data);
            const asvg = new AotSvgText();
            document.body.append(aotTree.element, asvg.element);
            await flushRender();

            const names = (el: Element) => Array.from(el.querySelectorAll('.name')).map((n) => n.textContent);
            assert.deepStrictEqual(names(aotTree.element), ['root', 'child-1', 'child-2', 'grandchild']);
            assert.deepStrictEqual(names(aotTree.element), names(jitTree.element));

            // XHTML expressions picked straight off AotXhtmlList class and executable
            const xhtmlCompiled = compileComponent(AotXhtmlList);
            assert.ok(xhtmlCompiled.generators.some(([k]) => k === 'item of list'));
            const mockComp = { list: [{ text: 'one' }, { text: 'two' }] };
            const ns = Object.create(null);
            const gen = CivComponent.generatorExpressionMap.get('item of list')!.call(mockComp as any, ns);
            assert.strictEqual(gen.next().value, mockComp.list);
            const firstIterNs = gen.next().value;
            assert.strictEqual(CivComponent.expressionMap.get('item.text')!.call(mockComp as any, firstIterNs), 'one');
            const evNs = Object.create(firstIterNs);
            evNs.$event = { target: { value: 'updated-one' } };
            CivComponent.expressionMap.get('item.text = $event.target.value')!.call(mockComp as any, evNs);
            assert.strictEqual(mockComp.list[0].text, 'updated-one');

            assert.strictEqual(asvg.element.tagName.toLowerCase(), 'text');
            assert.strictEqual(asvg.element.getAttribute('x'), '10');
            assert.strictEqual(asvg.element.textContent, 'Axis');
            assert.strictEqual(asvg.element.textContent, jsvg.element.textContent);

            aotTree.element.remove();
            aotTree.cleanup();
            asvg.element.remove();
            asvg.cleanup();
        } finally {
            jitTree.element.remove();
            jitTree.cleanup();
            jsvg.element.remove();
            jsvg.cleanup();
            CivComponent.expressionMap.clear();
            CivComponent.generatorExpressionMap.clear();
        }
    });

    it('handles generator detection safely even when function.name is stripped/mangled by a minifier', () => {
        const gen = function* (_ns: Record<string, unknown>) {
            yield [1, 2];
        };
        Object.defineProperty(gen, 'name', { value: 'a' });
        assert.strictEqual(gen instanceof GeneratorFunction, true);
    });
});
