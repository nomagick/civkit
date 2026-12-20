# Civ-FE AOT Expression Compilation & Strict CSP Architecture

## 1. Goals & Design Principles

Enable websites built with `@civkit/fe` to run under **strict Content Security Policy** (no `'unsafe-eval'`) by pre-populating `CivComponent`'s central expression cache ahead of time — achieving a **100% cache hit** at runtime so `new Function` / `new GeneratorFunction` is never invoked.

**Core principles:**
- **Load live component classes — NEVER statically scan imports/decorators.** Templates and CSS in `@civkit/fe` can be produced by dynamic or async JS procedures. The compiler script loads the real `CivComponent` modules in Node.js (with jsdom or a preloaded DOM environment) and reads their live `REACTIVE_TEMPLATE_DOM` (`Document`) and `REACTIVE_TEMPLATE_SHEET` (`{ text, isGlobal, ... }`) directly off the classes (including exported classes, non-exported `@CustomElement` classes, `@ResolveComponents` subtrees, and dynamic / top-level-`await` classes).
- **Zero pollution in component files.** Because every compiled expression function uses runtime scope lookup (`resolveScope`) with no component-specific compile-time resolution, identical expression strings compile to the exact same function across all components. Component files are never rewritten.
- **Composable multi-file expression registries.** Each run of the compiler script (`civ-fe-aot`) takes a glob or list of component files and emits a standalone ES module that adds its compiled expressions into `CivComponent`'s central registry/cache (`CivComponent.registerExpressions(...)`). A project can run the compiler once or multiple times (e.g. per feature/chunk/package) and let the linker bundle or import all emitted expression files.
- **Minimal runtime footprint.** `src/civ-component.ts` looks up `CivComponent.expressionMap` / `CivComponent.generatorExpressionMap` as a cache before falling back to JIT `new Function` / `new GeneratorFunction`. Zero external runtime dependencies; `acorn` lives strictly in `civ-fe/compiler`.

---

## 2. Module Layout & CLI

```
src/
  index.ts                  # Existing entry (adds resolveScope export)
  civ-component.ts          # CivComponent.registerExpressions + central cache lookup + instanceof GeneratorFunction
  lib/
    dom-template.ts         # Adds lightweight onComponentIdentified hook (0 overhead when unused)
    scss.ts                 # Existing scss tag (evaluated naturally when components load)
  utils/
    scope.ts                # Zero-allocation runtime resolveScope(component, ns, prop) helper
  compiler/
    index.ts                # Compiler public entry (civ-fe/compiler)
    expr.ts                 # Pure-JS expression compiler (acorn -> __civScope(...).id rewriting)
    template.ts             # Live DOM Document (compileDocument) & live component class (compileComponent) extractor
    registry.ts             # ExpressionCollector: live component/module graph crawler, deduplicator & module emitter
    compile-files.ts        # Glob/file loader + jsdom bootstrap + compileComponentFiles() API
    cli.ts                  # Executable compiler script (`civ-fe-aot`)
```

`package.json`:
- `"bin"`: `{ "civ-fe-aot": "./build/compiler/cli.js" }`
- `"exports"`:
  - `"."` → `./build/index.js`
  - `"./compiler"` → `./build/compiler/index.js`
  - `"./scss"` → `./build/lib/scss.js`

---

## 3. End-to-End Workflow (Compiler → Linker → Strict CSP Runtime)

### Step 1: Run the compiler script (one or more times)
```bash
# Single bundle
civ-fe-aot 'dist/components/**/*.js' -o dist/civ-expressions.js

# Or multiple runs (per feature / package / lazy chunk)
civ-fe-aot 'dist/admin/**/*.js' -o dist/admin.expressions.js
civ-fe-aot 'dist/shop/**/*.js'  -o dist/shop.expressions.js
```

Or programmatically:
```ts
import { compileComponentFiles } from '@civkit/fe-aot';

await compileComponentFiles(['dist/admin/**/*.js'], {
    outFile: 'dist/admin.expressions.js',
});
```

Each emitted file is a standalone ES module:
```js
import { CivComponent, resolveScope as __civScope } from "@civkit/fe";

export const expressions = [ /* deduplicated [expr, fn] pairs */ ];
export const generators = [ /* deduplicated [forExpr, genFn] pairs */ ];

export function registerExpressions() {
    CivComponent.registerExpressions(expressions, generators);
}

registerExpressions();
```

### Step 2: Link / import emitted expression files
The application's linker or entry point bundles/imports all emitted expression modules (in any order — `CivComponent.registerExpressions` ensures 2-arg `*model` functions always take precedence over 1-arg read-only functions via `fn.length > existing.length`):
```js
import './admin.expressions';
import './shop.expressions';
```

### Step 3: 100% Cache Hit at Runtime (Strict CSP)
When any component mounts, `CivComponent._digestTemplateMagicExpressions` checks `CivComponent.expressionMap` and `CivComponent.generatorExpressionMap` as a cache before falling back to `new Function` / `new GeneratorFunction`. With all expressions pre-registered, every lookup hits the cache — zero dynamic code evaluation, while each component's own `constructor.expressionMap` only holds its own template's expressions (preserving literal sibling text node isolation in `TPL_SYNC`).

---

## 4. Verification & Testing

Tests run via **Node.js native test runner** (`node:test` + `node:assert/strict`) with `tests/tsconfig.json` compiling against `build/`:

1. `tests/utils/scope.test.ts` — `resolveScope` unit tests.
2. `tests/compiler/expr.test.ts` — Expression compiler tests executing every compiled function in strict mode via `vm.runInThisContext` against mock component + `ns` objects.
3. `tests/compiler/aot-integration.test.ts` — Live component loading (static `@Template` + `scss`, async component factories, cyclic `@ResolveComponents` child graphs, SVG snippets, XHTML), picked CSS styles, central module emission, JIT-vs-AOT parity, and strict CSP enforcement.
4. `tests/compiler/cli.test.ts` — Real standalone CLI subprocess runs (`node build/compiler/cli.js`) across multiple globs (exported, non-exported side-effect, and top-level-`await` components), emitting multiple registry files, linking both into `CivComponent`'s central cache, and verifying 100% cache hit under strict CSP.
