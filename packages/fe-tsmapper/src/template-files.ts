import { basename, extname } from 'node:path';
import { ComponentDirective } from './component-directive.ts';
import { EtsSourceFile, type EtsTemplate, type TypeScriptParser } from './ets-source.ts';
import { MappedCodeBuilder } from './mapped-code.ts';
import type { Diagnostic, TransformResult } from './protocol.ts';
import { SourceText, type SourceRange } from './source-text.ts';
import { TemplateCodeGenerator, type ScopeAccess } from './template-codegen.ts';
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

        const gen = new TemplateCodeGenerator(out, 'element');
        out.append('(function (this: __Host) {\n');
        gen.writePrelude(() => out.append('__Host'));
        gen.writeNodes(this.document.nodes, []);
        out.append('});\n');
        out.append('declare const __civTemplateText: string;\nexport default __civTemplateText;\n');

        return { ...out.build('.ts'), diagnostics: gen.diagnostics };
    }

    protected _writeHostImport(out: MappedCodeBuilder) {
        const directive = this.directive;
        const writeSpecifier = () => {
            if (directive?.specifier) {
                out.append('"').appendSource(directive.specifier).append('"');
            } else {
                out.append(JSON.stringify(this.siblingSpecifier));
            }
        };
        if (directive?.exportName) {
            out.append('import type { ').appendSource(directive.exportName).append(' as __Host } from ');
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
}

/**
 * An `.ets` file: TypeScript whose tagged templates (`html`, `xhtml`, `svg`) are type-checked.
 * The file maps to itself, except that each checked template's literal is replaced, in place,
 * with one whose only hole holds the generated check:
 *
 *     html`<p>{{ name }}</p>`  ->  html`${(function (this: Host) { … __s.name … })}`
 *
 * The tag call keeps its type, and the check sits where the template text was, so the file's
 * code and template text stay in order. The template runs against:
 * - the class it is written in, decorators included: checked from inside that class, so
 *   private members are reachable, as the runtime reaches them;
 * - otherwise the class its type argument names (html<TaskItem>`...`).
 *
 * Templates with neither are not checked.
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
        let cursor = 0;
        for (const checked of this._checkedTemplates()) {
            const literal = checked.template.literal;
            if (literal.start < cursor) {
                // Inside a template already replaced (in one of its holes).
                continue;
            }
            out.appendOriginal(this.content, cursor, literal.start);
            this._writeLiteral(out, checked);
            cursor = literal.end;
        }
        out.appendOriginal(this.content, cursor, this.content.length);

        return { ...out.build('.ts'), diagnostics: this.diagnostics };
    }

    protected _checkedTemplates(): CheckedTemplate[] {
        const checked: CheckedTemplate[] = [];
        for (const template of this.source.templates) {
            const host = template.host;
            const hostName = host?.name && !host.ambient ? host.name : undefined;
            const typeArgument = template.typeArgument && this._textOf(template.typeArgument);
            if (hostName && (!typeArgument || typeArgument === hostName)) {
                checked.push({ template, hostType: `InstanceType<typeof ${hostName}>`, access: 'property' });
            } else if (typeArgument) {
                checked.push({ template, hostType: typeArgument, access: 'element' });
            }
        }

        return checked.sort((a, b) => a.template.literal.start - b.template.literal.start);
    }

    protected _textOf(range: SourceRange) {
        return this.content.slice(range.start, range.end);
    }

    /** `` `${hole}…${(function (this: Host) { <check> })}` `` in place of the template literal. */
    protected _writeLiteral(out: MappedCodeBuilder, checked: CheckedTemplate) {
        out.append('`');
        // The template's own holes stay, so their code is still checked.
        for (const hole of checked.template.holes) {
            out.append('${').appendOriginal(this.content, hole.start, hole.end).append('}');
        }
        out.append(`\${(function (this: ${checked.hostType}) {\n`);
        const gen = new TemplateCodeGenerator(out, checked.access);
        gen.writePrelude(() => out.append(checked.hostType));
        gen.writeNodes(new TemplateDocument(checked.template.text).nodes, []);
        this.diagnostics.push(...gen.diagnostics);
        out.append('})}`');
    }
}
