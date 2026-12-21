# `@civkit/fe-tsmapper`

A TypeScript 7.1+ content mapper that type-checks Civ-FE templates against the component class they run on.

Templates stay plain strings at runtime; nothing about them changes. For type-checking, the mapper rewrites each template as a block of code in the context of its host class, plus the template's own scopes. TypeScript then checks it, and its errors, hover, go-to-definition and rename map back onto the template text.

| Template | Checked as |
|---|---|
| `{{ expr }}`, `:attr`, `.prop`, `*text`, `*html` | `expr;` |
| `*for="[i, item] of items.entries()"` | `for (const [i, item] of this.items.entries()) { …the element… }` |
| `*if` / `*elif` / `*else` | `if / else if / else`, so types narrow inside |
| `@click="…"`, `@@keydown="…"` | a block with `$event: PointerEvent` (from the event name) and `$element` (from the tag) |
| `$ref="…"` / `ref:` | a block with `$element` |
| `*model="target"` | `target = value;`, so the target must be assignable |

Names resolve the way the runtime resolves them: template locals first (loop variables, `$event`, `$element`), then the component, then globals.

## Files it handles

- **`.html` / `.tpl`.** A template file. It is checked against the class exported by the sibling `.ts` file of the same name (`task-list.html` → `./task-list.ts`). When that module exports more than one class, or the class lives elsewhere, name it with a directive comment:

  ```html
  <!-- civ:component TaskList -->
  <!-- civ:component ./shared/rows.ts#TaskRow -->
  ```

  Importers see the file's default export as `string`. Loading it at runtime is your bundler's job, for example with a raw or text loader.

- **`.ets`.** TypeScript whose `html`, `xhtml` and `svg` tagged templates are checked. A template is checked against the class it is written in, decorators included, as in `@Template(html\`…\`)` or `template = html\`…\``. Elsewhere, name the class with a type argument: `html<TaskItem>\`…\``.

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
npx civ-fe-vscode settings    # file associations in ./.vscode/settings.json, for the whole team
```

The extension is a grammar-only VS Code extension, shipped in this package. It provides:
- highlighting of `html` tagged strings as HTML, and of `xhtml` / `svg` as XML (`${}` holes stay TypeScript);
- JavaScript highlighting in `{{ }}` and in template attributes (`:attr`, `.prop`, `@event`, `@@event`, `*if`, `$ref`, `civ:…`, `bind:…`, and the rest), in tagged strings and in `.html` / `.tpl` files;
- `.ets` opened as TypeScript and `.tpl` as HTML.

`install` takes `--code code-insiders` for another VS Code build, and `--extensions-dir <dir>` to pass on. `civ-fe-vscode vsix [file]` only writes the `.vsix`, for *Extensions › … › Install from VSIX…*.

`settings` adds just the file associations (`.ets` → TypeScript, `.tpl` → HTML), so the language server sees `.ets` files for teammates without the extension. It leaves a `settings.json` that has comments untouched, and prints the lines to add instead.

### Options

```jsonc
{ "package": "@civkit/fe-tsmapper", "options": { "tags": ["html", "xhtml", "svg"] } }
```

`tags` lists the tag names checked in `.ets` files.

## Diagnostics

Type errors are TypeScript's own, placed on the template text.

The mapper itself reports one error, `civ9001`, for expressions the runtime could not compile: syntax errors, statement lists such as `a(); b()`, or a `*model` target that cannot be assigned. TypeScript treats these as syntax errors. Until they are fixed, the file is not type-checked, and the project's semantic errors are not reported.

## Limitations

- **Private members and `.html` files.** A private member used only from a `.html` template is reported as unused (TS6133), since TypeScript counts references to private members only within the class's own file. Make such members `protected`. In `.ets` files, private members work as they do at runtime.
- **Error reporting needs `noImplicitAny`.** `.html` templates reach members by element access (`__s["name"]`), so private members are reachable. A misspelled member is therefore reported only under `noImplicitAny` (part of `strict`).
- **Rename from a cursor at an identifier's first character.** Renaming from a template fails when the cursor sits exactly on the first character of an identifier that directly follows other expression text, as in `Math.round(progress)`. TypeScript resolves that boundary to the preceding mapped text. Anywhere else in the identifier works.
- **Templates with `${…}` holes.** Expressions containing a hole are not checked.
- **Child-component bindings.** `.prop` on a child component (`<TaskItem .task="…">`) is checked as an expression, not against the child component's property type.
