# Civ-FE (`@civkit/fe`)

## Overview
Civ-FE is the frontend branch of CivKit, a TypeScript full-stack development framework created by professionals, for professionals, to build long-lasting reusable components and applications.

It aims to tackle some of the structural deficiencies plaguing the Frontend industry, filling the gap between "frontend" and general software engineering.

Web frontend developers had been mostly "new" to reference managing, and always repeatedly generate similar but new objects of specific structure. This is the root cause of frontend performance issue and a twisted mindset.
Same happens to OOP, a cornerstone of software engineering, causing major deficiency in code structure and maintainability.

Civ-FE is designed to address these issues, and provide a solid foundation for building scalable and maintainable web applications.

## Design Focus
- Careful, responsible reference and data management without using external libraries
- Solid OOP, Class hierarchy, Decorators and Dependency Injection
- Adherence to web standards

- Separation of template and logic
- Surgical DOM-data binding and updating
- Help with DOM, not hide from DOM

## Binding Names Are Case-Insensitive in HTML Templates
`html` templates are parsed as HTML, and HTML lower-cases attribute names. In a binding, `.fooBar="…"` sets `foobar`, `:ariaLabel` sets `arialabel`, and `@myEvent` listens for `myevent`. That is the HTML standard, not a Civ-FE bug.

Write binding names in kebab case instead. Civ-FE turns them into camel case: `.foo-bar` sets `fooBar`, and `@my-event` listens for `myEvent`. For a name kebab case cannot spell, such as `innerHTML`, use an `xhtml` template, which is parsed as XML and keeps the case. So does an `svg` template that starts with `<svg`. An `svg` snippet without `<svg` is parsed as HTML.

`@civkit/fe-tsmapper` reports a binding written with capitals in an HTML template (`civ9002`).

## Browser Side of `@civkit/core`
Civ-FE runs on `@civkit/core` (AsyncService, Coercible, decorators...). Where Node.js and browsers differ, core picks its side by [package conditions](https://nodejs.org/api/packages.html#conditional-exports), through its `#` imports (`#platform`, `#lang`, `#coercible-env`, `#logger-env`) and `@civkit/core/platform`: `browser` first, then `node` (Node's `events`, `process.nextTick`, lodash), and the browser side when neither is set.

- **Rsbuild / Rspack / webpack 5**: nothing to do for a `web` target, which resolves with `browser` and reads `imports`. If you set `resolve.conditionNames` yourself, keep `browser` in and `node` out: `conditionNames: ['browser', 'import', 'require', 'module', 'default']`.
- **esbuild**: nothing to do with `platform: 'browser'` (the default).
- **Rollup**: `@rollup/plugin-node-resolve` with `browser: true` (or `exportConditions: ['browser']`), plus `@rollup/plugin-commonjs` (core is CommonJS).
- **TypeScript**: with `moduleResolution: "bundler"`, nothing to do: types come from the browser side, e.g. `AsyncService` on the browser EventEmitter. `node16` / `nodenext` set `node`, so there add `"customConditions": ["browser"]`. In a monorepo, do not add a project reference to `@civkit/core`: TypeScript would then resolve core's imports with core's own options.
- **Node.js with jsdom** (tests, SSR-like tooling, calling `@civkit/fe-aot` programmatically): `node --conditions=browser ...` (or `NODE_OPTIONS=--conditions=browser`). The `civ-fe-aot` CLI does this itself, for `@civkit/core` and `#` imports only.

## AOT Compilation (Strict CSP)
Civ-FE supports strict Content Security Policy (`script-src 'self'`, no `'unsafe-eval'`) with zero source file pollution and full support for dynamic/async templates.

Install `@civkit/fe-aot` and run `civ-fe-aot` against your built component modules (one or more globs) to emit standalone expression registry files, then link them before your app entry point (via `<script type="module">` tags or your bundler/linker) so `CivComponent` achieves a 100% expression cache hit at runtime:

```bash
npm install -D @civkit/fe-aot
npx civ-fe-aot 'dist/components/**/*.js' -o dist/expressions.js
```

```html
<script type="module" src="./dist/expressions.js"></script>
<script type="module" src="./dist/main.js"></script>
```

See the full runnable example and documentation in [packages/fe-examples/aot-csp/README.md](../fe-examples/aot-csp/README.md).

## Type-Checked Templates (TypeScript 7.1+)
Templates are plain strings at runtime. With `@civkit/fe-tsmapper`, a TypeScript content mapper, TypeScript also checks them against their component class. It reports a misspelled member, a wrong type or an unassignable `*model` target on the template text, and hover, go-to-definition and rename reach into templates.

It checks `.html` / `.tpl` template files (typed by the sibling `.ts` file, or a `<!-- civ:component Name -->` comment) and `html` templates in `.ets` files (typed by their class, or `html<Component>`...``). See [packages/fe-tsmapper/README.md](../fe-tsmapper/README.md).

## FAQ
### Why another framework?
React: mixing template and logic, readability nightmare, superficial "functional programming", Edo-Tensei of PHP  
Vue: erosion of engineering principles, mindless copycat, normalization of bad practices, marketing over substance  
Angular: over engineering, arbitrary use of rxjs, KPI centric, corporate bloat

Thing in common: repelling of DOM, undermining long term career development of frontend developers.

### What about Functional Programming?
In frontend the term "functional programming" means totally different than in general software engineering. It is mostly a marketing term to justify their smart-ass APIs. It's just chained collection processing and value type to reference type wrapping. That is not functional programming.

### I was expecting "Immutability"
Immutability is not a magical word that makes everything better. It was needed because frameworks needs to simplify things, perhaps due to bad design in the first place.
Civ-FE aligns with the browser DOM, and not pretends to be "theoretical" to look superior.

### Too traditional
There's no such thing as "traditional" vs "modern". It's just solid engineering principles vs otherwise.
Web developing should be part of software engineering. Every other branch in software engineering has something of its own, and "traditional" tricks applies to all of them. "Frontend" is nothing special.
"Frontend" is not a somehow weakened version of software engineering and not comparable to the real thing.

### What happens to state management
Sadly "State management" is also something specific in frontend. Property management is essential in software engineering.
Looking at other branches of software engineering, nobody else has "state management". Developers are expected to simply manage props and variables in classes or memory references, using programming language features, just like in any other programming branches.

### My productivity is lower by applying any "principles"
Real productivity comes from the long lasting and reusing of code and components. Not the speed of creating fresh demos.
There's zero sense of productivity, when code is not maintainable and needs to be rewritten again and again just because there's a change in requirements or personnel.

