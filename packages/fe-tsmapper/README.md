# `@civkit/fe-tsmapper`

A TypeScript 7.1+ content mapper that type-checks Civ-FE templates against the component class they run on.

Templates stay plain strings at runtime; nothing about them changes. For type-checking, the mapper rewrites each template as a block of code in the context of its host class, plus the template's own scopes. TypeScript then checks it, and its errors, hover, go-to-definition and rename map back onto the template text.

| Template | Checked as |
|---|---|
| `{{ expr }}`, `*text`, `*html` | `expr;` |
| `.prop="expr"` | set on the element: `expr` must fit `HTMLInputElement['prop']` (by the tag). On a child component, its property instead |
| `:attr="expr"` | set as the attribute's text: `expr` must be a string, number, bigint, boolean, `null` or `undefined` |
| `:class` / `:style` | a string, an array (class names / declarations), or an object: class names to toggle / declarations, whose names are checked. Set on the element, also on a child component's |
| `*for="[i, item] of items.entries()"` | `for (const [i, item] of this.items.entries()) { …the element… }` |
| `*if` / `*elif` / `*else` | `if / else if / else`, so types narrow inside |
| `@click="…"`, `@@keydown="…"` | a block with `$event: PointerEvent` (from the event name) and `$element` (from the tag; the `document` for `@@`). A function value must take the event, as the runtime calls it with it, with the component as `this`: `@click="store.save"` is reported when `save` declares `this: Store`. Write `store.save($event)` or `($ev) => store.save($ev)` |
| `$ref="…"` / `ref:` | a block with `$element`. A function value must take the element |
| `*model="target"` | `target = value;`, so the target must be assignable |

Names resolve the way the runtime resolves them: template locals first (loop variables, `$event`, `$element`), then the component, then globals.

`.prop` follows what the runtime does with the value. On an element, `null` and `undefined` are accepted where the runtime sets them as `''` (`value`, `title`, `id`, …), and by boolean properties. A `DOMTokenList` property (`.class-list`) takes what `:class` takes, `.style` what `:style` takes. On a tag that is neither a known element (`HTMLElementTagNameMap`, `SVGElementTagNameMap`) nor a resolved child component, `.prop` is not checked: declare a custom element in `HTMLElementTagNameMap` to have it checked. On an element or a component, the property name leads to its declaration (go to definition, hover, rename). `.filter-key` is the property `filterKey`.

Attribute and event names lead to their declarations too (go to definition, hover, find references), where there is one; no rename, as the attribute keeps its own spelling. An `:attr` name leads to the element's property of that name (`:src` on `<img>` to `HTMLImageElement.src`, `:aria-label` to `ariaLabel`), a custom element declared in `HTMLElementTagNameMap` included, and on a child component also to the component's own property, as an `@Attr` property declares it (override names are not followed). An `@event` name leads to its entry in `HTMLElementEventMap`, an `@@event` name to `DocumentEventMap` (go to definition and hover only); a custom event, which neither declares, is left alone.

`@event` and `@@event` also know the events declared with `@Emits({ taskPicked: CustomEvent<Task> })`, on any component, and on any element or the document too: an event is handled wherever it reaches, so the declarations are global. `@Emits` is for type checking only; it does nothing at runtime. `CustomEvent<Task>` there is an instantiation expression, the `CustomEvent` class at runtime. A name may have several classes, in an array, or declared again: `$event` is any of them, or also the standard event of that name. A name nobody declares is a `CustomEvent<any>`. The event name leads to where it is declared. The mapper reads `@Emits` in `.ets` files only, on a named top-level class: its argument becomes the type of a static member, `__civEmits0`, …, which the file adds to the global interface `CivEmittedEvents`; the file's declarations carry both. Elsewhere, add an entry yourself, of events or event classes: `declare global { interface CivEmittedEvents { taskTag: { tagged: CustomEvent<string> } } }`.

In `.ets` files, the tag of a child component (`<TaskItem>`, `</TaskItem>`) leads to its class: go to definition, hover and find references. Tags resolve through the host class's own `@ResolveComponents({ … })` decorators and `static components = { … }` initializer, and through the template's second type argument, which takes precedence: `html<TaskList, { TaskItem: typeof TaskItem }>\`…\``. Keys match tag names regardless of case, as the runtime matches them. Only entries whose value names a class are followed (`TaskItem`, `'task-row': rows.TaskRow`, `typeof rows.TaskRow`). Spreads, computed keys and inherited components are not.

## Files it handles

- **`.html` / `.tpl`.** A template file. It is checked against the class exported by the sibling `.ts` file of the same name (`task-list.html` → `./task-list.ts`). When that module exports more than one class, or the class lives elsewhere, name it with a directive comment:

  ```html
  <!-- civ:component TaskList -->
  <!-- civ:component ./shared/rows.ts#TaskRow -->
  ```

  Importers see the file's default export as `string`. Loading it at runtime is your bundler's job, for example with a raw or text loader.

- **`.ets`.** TypeScript whose `html`, `xhtml` and `svg` tagged templates are checked. A template is checked against the class it is decorated on or set to:
  - the class it is written in, decorators included, as in `@Template(html\`…\`)` or `template = html\`…\``;
  - for a template held by a variable (`const tpl = html\`…\``), the first class whose decorators or property initializers name that variable, as in `@Template(tpl)` or `static template = tpl`. The template must come before the end of that class. Variable names are matched by name, without scoping.

  Elsewhere, name the class with the first type argument, `html<TaskItem>\`…\``. The optional second type argument lists child components by tag name (see above).

  TypeScript emits declarations for `.ets` files but no JavaScript: `civ-fe-ets` emits it (see below), or have your bundler compile `.ets` as TypeScript.

## Setup

```sh
npm install -D @civkit/fe-tsmapper
```

```jsonc
// tsconfig.json
{
    "compilerOptions": {
        // For `.ets` declarations named `.d.ts` and imports of `./x.ets` rewritten to `./x.js`:
        "rewriteRelativeImportExtensions": true
    },
    "include": ["src"],
    "contentMappers": [
        // Add "outputExtensions": { ".ets": ".js" } to emit `.ets` declarations under `.js` names.
        { "package": "@civkit/fe-tsmapper" }
    ]
}
```

- **CLI.** Mappers run external code, so tsc needs the flag: `tsc --runExternalCode`.
- **Editor.** The TypeScript 7 extension loads mappers in trusted workspaces only, and only from packages inside the open workspace. In a monorepo with hoisted `node_modules`, open the folder that contains them.

### Emitting `.ets`

tsc type-checks `.ets` files and emits their declarations, but never their JavaScript. `civ-fe-ets` emits it. Run it after tsc:

```jsonc
// package.json
"scripts": {
    "build": "tsc --runExternalCode && civ-fe-ets"
}
```

`civ-fe-ets` reads the same tsconfig (`-p <tsconfig.json | dir>`, default `tsconfig.json`). It transpiles each `.ets` file with the project's compiler options, using TypeScript's own `transpileModule`, without type-checking. Output goes where tsc puts the other files (`outDir`, laid out from `rootDir`), with source maps pointing at the `.ets` source.

It also rewrites `./x.ets` imports to `./x.js`. Imports of `.ets` from `.ts` files are tsc's to rewrite: give the mapper entry `"outputExtensions": { ".ets": ".js" }` and set `rewriteRelativeImportExtensions`. `--listEmittedFiles` prints what it wrote.

With Rsbuild, [`@civkit/fe-rsbuild`](../fe-rsbuild/README.md) runs both before bundling, and in dev re-emits each `.ets` file as it changes. From code, `EtsProjectEmitter` does the same: `load(project)` reads the tsconfig, `emit(project)` emits every `.ets` file, `emitFile({ project, file })` just one.

### VS Code

```sh
npx civ-fe-vscode install     # the Civ-FE Templates extension, through VS Code's `code` command
npx civ-fe-vscode settings    # .tpl as HTML in ./.vscode/settings.json, for the whole team
```

The extension is shipped in this package: grammars, plus a few lines that register the mapped extensions with the TypeScript 7 extension. It provides:
- highlighting of `html` tagged strings as HTML, of `xhtml` / `svg` as XML, and of `css` as CSS (`${}` holes stay TypeScript);
- JavaScript highlighting in `{{ }}` and in template attributes (`:attr`, `.prop`, `@event`, `@@event`, `*if`, `$ref`, `civ:…`, `bind:…`, and the rest), in tagged strings and in `.html` / `.tpl` files;
- `.ets` highlighted as TypeScript, as a language of its own (`civ-ets`) with a file icon, and `.tpl` opened as HTML;
- the mapped extensions (`.ets`, `.html`, `.tpl`) registered with the TypeScript 7 extension, which then has its language server serve these files (hover, errors, …) from the moment one opens, even with no `.ts` file of the project open.

`install` takes `--code code-insiders` for another VS Code build, and `--extensions-dir <dir>` to pass on. `civ-fe-vscode vsix [file]` only writes the `.vsix`, for *Extensions › … › Install from VSIX…*.

`settings` adds just the `.tpl` → HTML file association. It leaves a `settings.json` that has comments untouched, and prints the lines to add instead.

Do not associate `.ets` with `typescript`, in the extension's place or in `files.associations`. The TypeScript 7 extension syncs content-mapped files with the language server by their extension, on top of TypeScript documents: an `.ets` opened as `typescript` has each edit sent twice, and the server's copy of the file goes wrong (highlighting, errors and hints drift from the text). `settings` removes a `"*.ets": "typescript"` association it finds. The language server handles `.ets` files without any association.

### Options

```jsonc
{ "package": "@civkit/fe-tsmapper", "options": { "tags": ["html", "xhtml", "svg"] } }
```

`tags` lists the tag names checked in `.ets` files.

`trace`, an absolute file path, makes the mapper append each `transform` request (the text TypeScript sent) and its result to that file, one JSON object per line. For diagnosing what the language server asks of the mapper.

## Diagnostics

Type errors are TypeScript's own, placed on the template text.

The mapper itself reports two errors:

- `civ9001`, for expressions the runtime could not compile: syntax errors, statement lists such as `a(); b()`, or a `*model` target that cannot be assigned.
- `civ9002`, for an attribute, property or event binding whose name is written with capitals (`.fooBar`, `:ariaLabel`, `@myEvent`) in a template the runtime parses as HTML. HTML lower-cases attribute names, so `.fooBar` binds `foobar`. Write the name in kebab case (`.foo-bar`), which the runtime turns into camel case, or use an `xhtml` template. `xhtml` templates, and `svg` templates starting with `<svg`, are parsed as XML and are not reported.

TypeScript treats these as syntax errors. Until they are fixed, the file is not type-checked, and the project's semantic errors are not reported.

## Limitations

- **Private members and `.html` files.** A private member used only from a `.html` template is reported as unused (TS6133), since TypeScript counts references to private members only within the class's own file. Make such members `protected`. In `.ets` files, private members work as they do at runtime.
- **Error reporting needs `noImplicitAny`.** `.html` templates, and `.ets` templates checked through a type argument from outside their class, reach members by element access (`__s["name"]`), so private members are reachable. A misspelled member is therefore reported only under `noImplicitAny` (part of `strict`). Templates written in their class are checked from inside it, by property access.
- **Editing features in templates.** The formatter, linked editing and auto-insert leave template text alone, and so do inlay hints: TypeScript would compute them on the generated code. In `.ets` files, the code around templates is formatted as usual.
- **Rename from a cursor at an identifier's first character.** Renaming from a template fails when the cursor sits exactly on the first character of an identifier that directly follows other expression text, as in `Math.round(progress)`. TypeScript resolves that boundary to the preceding mapped text. Anywhere else in the identifier works.
- **Templates with `${…}` holes.** Expressions containing a hole are not checked.
- **Child-component tags in `.html` files.** Their tags do not lead to the component class: the components are declared in the sibling `.ts` file, which the mapper does not read.
- **`this` of handlers.** A function used as a handler is checked against the component as `this` only where it declares a `this` parameter. A method that uses `this` without declaring it is not reported.
- **Read-only properties.** `.prop` is checked against the type the property reads as, so setting a `readonly` property is not reported.
