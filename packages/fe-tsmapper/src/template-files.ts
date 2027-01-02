import { basename, extname } from 'node:path';
import { ComponentDirective } from './component-directive.ts';
import { EtsSourceFile, type EtsClass, type EtsTemplate, type TypeScriptParser } from './ets-source.ts';
import { MappedCodeBuilder, TEMPLATE_FEATURES } from './mapped-code.ts';
import type { Diagnostic, TransformResult } from './protocol.ts';
import { SourceText, type SourceRange } from './source-text.ts';
import { TemplateCodeGenerator, type ComponentReference, type ScopeAccess } from './template-codegen.ts';
import { TemplateDocument } from './template-document.ts';

/** Picks the class exported by a module: `__CivPickComponent<typeof import(...)>`. */
const PICK_COMPONENT = 'type __CivPickComponent<M> = { [K in keyof M]: M[K] extends abstract new (...args: any) => infer I ? I : never }[keyof M];\n';

/**
 * An `.html` / `.tpl` template file. It becomes a module whose default export is the template
 * text (a `string`, for importers), plus a function that type-checks the template against its
 * component class: the class named by a `civ:component` directive, or else the class exported
 * by the sibling `.ts` file of the same name.
 */
export class HtmlTemplateFile {
    readonly document: TemplateDocument;
    readonly directive: ComponentDirective | undefined;

    constructor(
        readonly fileName: string,
        readonly content: string,
    ) {
        this.document = new TemplateDocument(SourceText.verbatim(content));
        this.directive = this.document.comments
            .map((comment) => ComponentDirective.fromComment(comment))
            .find((directive) => directive !== undefined);
    }

    /** `./task-item.ts` for `task-item.html`. */
    get siblingSpecifier() {
        return `./${basename(this.fileName, extname(this.fileName))}.ts`;
    }

    transform(): TransformResult {
        const out = new MappedCodeBuilder();
        this._writeHostImport(out);

        const gen = new TemplateCodeGenerator(out, { access: 'element' });
        out.append('(function (this: __Host) {\n');
        gen.writePrelude('__Host');
        gen.writeNodes(this.document.nodes, []);
        out.append('});\n');
        out.append('declare const __civTemplateText: string;\nexport default __civTemplateText;\n');

        return { ...out.build('.ts'), diagnostics: gen.diagnostics };
    }

    protected _writeHostImport(out: MappedCodeBuilder) {
        const directive = this.directive;
        const writeSpecifier = () => {
            if (directive?.specifier) {
                out.append('"').appendSource(directive.specifier, { features: TEMPLATE_FEATURES }).append('"');
            } else {
                out.append(JSON.stringify(this.siblingSpecifier));
            }
        };
        if (directive?.exportName) {
            out.append('import type { ').appendSource(directive.exportName, { features: TEMPLATE_FEATURES }).append(' as __Host } from ');
            writeSpecifier();
            out.append(';\n');

            return;
        }
        out.append('import type * as __civModule from ');
        writeSpecifier();
        out.append(';\n').append(PICK_COMPONENT).append('type __Host = __CivPickComponent<typeof __civModule>;\n');
    }
}

export interface EtsTemplateFileOptions {
    /** Tag names whose templates are checked. */
    tags: ReadonlySet<string>;
    parser: TypeScriptParser;
}

/** A template to check, and the component class type it runs against. */
interface CheckedTemplate {
    template: EtsTemplate;
    /** Host type text, written where the check needs it. */
    hostType: string;
    access: ScopeAccess;
    /** The class whose body the check goes in; the end of the file without one. */
    within?: EtsClass;
    /** The class the template runs on, when it is in this file: its child components resolve tag names. */
    host?: EtsClass;
}

/** Inside a class's static block, the class itself: `this` there is its constructor. */
const CLASS_REF = '__civClass';

/** The static member an `@Emits` argument becomes, by its place among the class's: `__civEmits0`, …. */
const EMITS_MEMBER = '__civEmits';
/** The file's own key in `CivEmittedEvents`, where the types of its `@Emits` arguments go. */
const EMITS_KEY = '__civEmitsKey';

/**
 * An `.ets` file: TypeScript whose tagged templates (`html`, `xhtml`, `svg`) are type-checked.
 * The file maps to itself, template literals included and left as they are; only their text is
 * unmapped there. The checks are added after it, and they map the template text:
 *
 *     class A { @Template(html`<p>{{ name }}</p>`) … }
 *       ->  class A { … static { const __civClass = this; (function (this: InstanceType<typeof __civClass>) { … __s.name … }); } }
 *
 * - A template runs against the class it is decorated on or set to: the class it is written in,
 *   decorators included, or, for a template held by a variable, the first class whose decorators
 *   or property initializers name it. Its check goes in a static block at the end of that class's
 *   body: in the class's own scope, however it is declared (in a function, as a class
 *   expression), and inside the class, so private members are reachable, as the runtime reaches
 *   them.
 * - Otherwise the first type argument names the class (html<TaskItem>`...`). The check goes at
 *   the end of the enclosing class body, or of the file, and reaches members by element access.
 *
 * Templates with neither are not checked. Tags of child components resolve through the host's
 * `@ResolveComponents`, and through the second type argument (html<A, { TaskItem: typeof TaskItem }>`...`).
 *
 * The events a named top-level class declares with `@Emits({ … })` become the type of a static member,
 * which the file adds to the global `CivEmittedEvents`, under a key of its own: templates anywhere see
 * them, as the runtime keeps them in one map. The argument moves into the member, and the decorator is
 * checked with its type:
 *
 *     @Emits({ picked: CustomEvent<Task> }) class A { … }
 *       ->  @Emits(null! as typeof A.__civEmits0) class A { … static readonly __civEmits0 = { picked: CustomEvent<Task> }; }
 *           declare const __civEmitsKey: unique symbol;
 *           declare global { interface CivEmittedEvents { [__civEmitsKey]: typeof A.__civEmits0; } }
 */
export class EtsTemplateFile {
    readonly source: EtsSourceFile;
    readonly diagnostics: Diagnostic[] = [];

    constructor(
        readonly fileName: string,
        readonly content: string,
        options: EtsTemplateFileOptions,
    ) {
        this.source = new EtsSourceFile(fileName, content, options.tags).read(options.parser);
    }

    transform(): TransformResult {
        const out = new MappedCodeBuilder();
        const checked = this._checkedTemplates();
        const byClass = new Map<EtsClass, CheckedTemplate[]>();
        const atEnd: CheckedTemplate[] = [];
        for (const x of checked) {
            if (x.within) {
                byClass.set(x.within, [...byClass.get(x.within) ?? [], x]);
            } else {
                atEnd.push(x);
            }
        }
        const emitting = new Map<EtsClass, SourceRange[]>();
        for (const cls of this.source.classes) {
            // Not one holding a checked template: the template maps in place.
            const moved = cls.emits.filter((arg) => !checked.some((x) => x.template.literal.start < arg.end && arg.start < x.template.literal.end));
            if (cls.name && cls.topLevel && !cls.ambient && cls.bodyEnd !== undefined && moved.length) {
                emitting.set(cls, moved);
            }
        }
        const bodies = new Set([...byClass.keys(), ...emitting.keys()]);
        // In file order: each literal as written, each moved `@Emits` argument, and each class's members before its closing brace.
        const stops: { at: number; literal?: EtsTemplate; emits?: { cls: EtsClass; arg: SourceRange; idx: number; }; body?: EtsClass; }[] = [
            ...checked.map((x) => ({ at: x.template.literal.start, literal: x.template })),
            ...[...emitting].flatMap(([cls, args]) => args.map((arg, idx) => ({ at: arg.start, emits: { cls, arg, idx } }))),
            ...[...bodies].map((cls) => ({ at: cls.bodyEnd!, body: cls })),
        ].sort((a, b) => a.at - b.at);

        let cursor = 0;
        for (const stop of stops) {
            out.appendOriginal(this.content, cursor, stop.at);
            cursor = stop.at;
            if (stop.literal) {
                this._writeLiteral(out, stop.literal);
                cursor = stop.literal.literal.end;
            } else if (stop.emits) {
                const { cls, arg, idx } = stop.emits;
                // A type query: the class is not used before its declaration.
                out.appendAnchored(`null! as typeof ${cls.name}.${EMITS_MEMBER}${idx}`, SourceText.verbatim(this.content, arg.start, arg.end));
                cursor = arg.end;
            } else if (stop.body) {
                emitting.get(stop.body)?.forEach((arg, idx) => {
                    out.append(`\nstatic readonly ${EMITS_MEMBER}${idx} = `).appendOriginal(this.content, arg.start, arg.end).append(';');
                });
                const checks = byClass.get(stop.body);
                if (checks) {
                    out.append(`\nstatic { const ${CLASS_REF} = this;\n`);
                    checks.forEach((x) => this._writeCheck(out, x));
                    out.append('}\n');
                }
            }
        }
        out.appendOriginal(this.content, cursor, this.content.length);
        atEnd.forEach((x) => this._writeCheck(out, x));
        if (emitting.size) {
            const types = [...emitting].flatMap(([cls, args]) => args.map((_, idx) => `typeof ${cls.name}.${EMITS_MEMBER}${idx}`));
            out.append(`\ndeclare const ${EMITS_KEY}: unique symbol;\ndeclare global { interface CivEmittedEvents { [${EMITS_KEY}]: ${types.join(' | ')}; } }\n`);
        }

        return { ...out.build('.ts'), diagnostics: this.diagnostics };
    }

    protected _checkedTemplates(): CheckedTemplate[] {
        const checked: CheckedTemplate[] = [];
        // Checks go in a class's body: one that runs, and is complete. The template must come
        // before its end, so the check maps the template text in file order.
        const bodyFor = (template: EtsTemplate, cls: EtsClass | undefined) =>
            cls && !cls.ambient && cls.bodyEnd !== undefined && template.literal.end <= cls.bodyEnd ? cls : undefined;
        for (const template of this.source.templates) {
            const host = bodyFor(template, template.host);
            const typeArgument = template.typeArgument && this._textOf(template.typeArgument);
            if (host && (!typeArgument || typeArgument === host.name)) {
                checked.push({ template, hostType: `InstanceType<typeof ${CLASS_REF}>`, access: 'property', within: host, host });
            } else if (typeArgument) {
                const named = this.source.classes.filter((cls) => cls.name === typeArgument);
                checked.push({
                    template,
                    hostType: typeArgument,
                    access: 'element',
                    within: bodyFor(template, template.container),
                    host: named.length === 1 ? named[0] : undefined,
                });
            }
        }
        checked.sort((a, b) => a.template.literal.start - b.template.literal.start);

        // A template inside another one's hole is left alone: that hole maps its text already.
        const outermost: CheckedTemplate[] = [];
        for (const x of checked) {
            const last = outermost[outermost.length - 1];
            if (!last || x.template.literal.start >= last.template.literal.end) {
                outermost.push(x);
            }
        }

        return outermost;
    }

    protected _textOf(range: SourceRange) {
        return this.content.slice(range.start, range.end);
    }

    /** The literal as written: its holes map to themselves, its text is left to the check. */
    protected _writeLiteral(out: MappedCodeBuilder, template: EtsTemplate) {
        let cursor = template.literal.start;
        for (const hole of template.holes) {
            out.append(this.content.slice(cursor, hole.start));
            out.appendOriginal(this.content, hole.start, hole.end);
            cursor = hole.end;
        }
        out.append(this.content.slice(cursor, template.literal.end));
    }

    /** `;(function (this: Host) { <check> });` */
    protected _writeCheck(out: MappedCodeBuilder, checked: CheckedTemplate) {
        out.append(`;(function (this: ${checked.hostType}) {\n`);
        // The type argument's components after the host's, so they take precedence.
        const components: ComponentReference[] = [...checked.host?.components ?? [], ...checked.template.components]
            .map((entry) => ({ key: entry.key, classRef: this._textOf(entry.value) }));
        const { tag, text } = checked.template;
        // As the runtime's `XHTML` and `SVG` decide: an svg snippet is parsed as HTML.
        const xml = tag === 'xhtml' || (tag === 'svg' && text.text.slice(0, 4).toLowerCase() === '<svg');
        const gen = new TemplateCodeGenerator(out, { access: checked.access, components, xml });
        gen.writePrelude(checked.hostType);
        gen.writeNodes(new TemplateDocument(text).nodes, []);
        this.diagnostics.push(...gen.diagnostics);
        out.append('});\n');
    }
}
