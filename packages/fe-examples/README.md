# `@civkit/fe-examples`

Runnable examples for `@civkit/fe` and `@civkit/fe-aot`. Private: never published.

Build the monorepo once from its root (`npm run build`), then, in this directory:

| Command | |
|---|---|
| `npm start` | Serves the examples in `basics/` on <http://localhost:3006> with Rsbuild's dev server. |
| `npm run build:basics` | Builds them into `dist/`. |
| `npm test` | Builds `aot-csp/` and checks that it runs under a strict Content Security Policy. |

## `basics/`

One example per directory: an `index.html` page, its component in `app.ts` (or `app.ets`), and `main.ts`, which mounts it.

`tsc` compiles them into `build/basics/`, through [`@civkit/fe-rsbuild`](../fe-rsbuild/README.md), and Rsbuild bundles that JavaScript with each page; see `rsbuild.config.js`. `checked-counter/` is written as an `.ets` file, so its template is type-checked against the class ([`@civkit/fe-tsmapper`](../fe-tsmapper/README.md)).

## `aot-csp/`

An app compiled ahead of time so it runs without `'unsafe-eval'`. See its [README](aot-csp/README.md).
