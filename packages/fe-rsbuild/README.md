# `@civkit/fe-rsbuild`

An [Rsbuild](https://rsbuild.rs) plugin that compiles a project with `tsc` before Rsbuild bundles it. TypeScript is compiled by TypeScript, and Rsbuild only bundles the JavaScript, HTML and other assets.

It also handles `.ets` files, TypeScript whose `html` templates [`@civkit/fe-tsmapper`](../fe-tsmapper/README.md) type-checks. tsc type-checks them but never emits their JavaScript, so the plugin emits it.

## Setup

```sh
npm install -D @civkit/fe-rsbuild @rsbuild/core
# For .ets files, also:
npm install -D @civkit/fe-tsmapper typescript@^7.1
```

```js
// rsbuild.config.js
import { defineConfig } from '@rsbuild/core';
import { pluginCivTsc } from '@civkit/fe-rsbuild';

export default defineConfig({
    // Entries point at what tsc emits.
    source: { entry: { index: './build/main.js' } },
    plugins: [pluginCivTsc()],
});
```

The tsconfig is an ordinary one that emits JavaScript (`outDir`, no `noEmit`). For `.ets` files, give it the content mapper, with `.ets` imports rewritten to `.js`:

```jsonc
// tsconfig.json
{
    "compilerOptions": {
        "outDir": "build",
        "rewriteRelativeImportExtensions": true
        // ...
    },
    "include": ["src/**/*.ts", "src/**/*.ets"],
    "contentMappers": [
        { "package": "@civkit/fe-tsmapper", "outputExtensions": { ".ets": ".js" } }
    ]
}
```

## What it does

- **`rsbuild build`.** Runs `tsc -p <project>` once, then emits the `.ets` files. A type error, or an `.ets` file that does not parse, fails the build. tsc's messages are printed as tsc prints them.
- **`rsbuild dev`, `rsbuild build --watch`.** The same first compile, whose errors are only reported. After the first bundle, it starts `tsc --watch` (which type-checks `.ets` files too) and re-emits each `.ets` file as it changes, including new ones the tsconfig includes. Rsbuild picks up the changed JavaScript. Both watchers stop with the dev server.

- **Hot module replacement (`rsbuild dev`, with `dev.hmr` on).** Each module tsc emits ends with a call to `@civkit/fe/hmr`. A module whose exports are all components takes its own updates: the classes first loaded get the new members, and each live instance is remounted, made anew with the latest constructor and field initializers, its `@Reactive` fields carried over, and the components it rendered kept as they are. Components made later, from templates or routes, use the latest constructor too. A CSS-only change restyles in place. Any other module, or a change that cannot be applied in place, falls back to Rsbuild's full reload.

`--runExternalCode`, which content mappers need, is passed when the project lists files tsc does not compile itself (such as `.ets` or `.html` templates).

Without `@civkit/fe-tsmapper` installed, the plugin runs tsc only.

## Options

| Option | Default | |
|---|---|---|
| `project` | `tsconfig.json` | The tsconfig, or its directory, relative to the Rsbuild root. |
| `typescript` | `typescript` | The TypeScript package whose `tsc` runs, resolved from the tsconfig's directory. An npm alias works, such as `typescript-7`. |

## Limitations

- In dev, tsc compiles everything twice at start: once before the first bundle, then again as `tsc --watch` starts. An edit saved during that second compile, about a second after the dev server is up, is not noticed until the next save.
- A remounted component is a new instance: a reference kept to the old one elsewhere (other than by its parent or router) goes stale. Non-`@Reactive` fields start over.
- A component made with `new` in the app's own code after an update runs the constructor of the version first loaded.
- These reload the page: changing a component's base class, `observedAttributes`, rendering mode or kind of template, or removing its CSS; changing a class that live subclasses extend; and a component that takes constructor arguments neither a template nor a router gives.
- An `.ets` file removed in dev leaves its emitted `.js` in place, as tsc does for `.ts` files.
