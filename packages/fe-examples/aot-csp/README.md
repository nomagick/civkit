# Civ-FE AOT Compilation (Strict CSP) Example

This example demonstrates how to run `@civkit/fe` applications under a **strict Content Security Policy** (`script-src 'self'`, **no `'unsafe-eval'`**) using Ahead-of-Time (AOT) expression compilation.

## How Civ-FE AOT Works

Unlike frameworks that statically scrape source files with fragile AST/regex heuristics, `@civkit/fe` treats templates and styles as live runtime values — they can be built dynamically or asynchronously (`top-level await`, helper functions, `scss\`...\``, etc.).

Expression AOT exists purely to unblock strict CSP:

1. **Load live component classes in Node.js (with `jsdom` or any preloaded DOM).**
   The `civ-fe-aot` compiler script imports your compiled component JS modules, discovers every `CivComponent` class (exported classes, non-exported `@CustomElement` classes, `@ResolveComponents` child graphs, and dynamic / top-level-`await` classes), and reads their live DOM `Document` directly off each class.
2. **Emit standalone expression registry files (zero pollution in component files).**
   Because compiled expressions resolve scope dynamically at runtime via `resolveScope` (no component-specific compile-time name resolution), identical expression strings compile to the exact same function across all components. Your component files are never rewritten or polluted with generated boilerplate.
3. **Link one or more emitted registry files into your app.**
   You can run `civ-fe-aot` once for the whole app or multiple times (e.g., per feature, route, or package). Each emitted file calls `CivComponent.registerExpressions(expressions, generators)` to populate `CivComponent`'s central expression cache.
4. **100% cache hit at runtime → strict CSP satisfied.**
   When a component mounts, `CivComponent` looks up `CivComponent.expressionMap` and `CivComponent.generatorExpressionMap` as a cache before falling back to JIT `new Function` / `new GeneratorFunction`. With all expressions pre-registered, every lookup hits the cache and dynamic code evaluation is never invoked.

---

## Project Structure

```
aot-csp/
  index.html                     # Strict CSP (<meta>) + links generated expression modules before main.js
  tsconfig.json                  # Compiles src/ -> dist/
  verify-csp.js                  # Automated Node + jsdom strict-CSP verification script
  src/                           # 100% untouched app source (zero AOT imports or boilerplate)
    components/
      task-item.ts               # Child component (@ResolveComponents)
      task-app.ts                # Root component (*model, *for, *if/*elif, @submit.prevent)
    dynamic/
      status-banner.ts           # Async top-level-await dynamically constructed template & CSS
    main.ts                      # Plain app entry mounting StatusBanner and TaskApp
```

---

## Step-by-Step: Build & Verify

From the monorepo root build once, then work inside `packages/fe-examples`. `npm test` there runs steps 2, 3 and 5; `npm run build:aot-csp` runs steps 2 and 3.

### 1. Build `@civkit/fe` and `@civkit/fe-aot`

```bash
npm run build              # from the monorepo root
cd packages/fe-examples
```

### 2. Compile the example's TypeScript source to JS

```bash
npx tsc -p aot-csp/tsconfig.json
```

### 3. Run `civ-fe-aot` to emit expression registry files

This example runs the compiler **twice** on two separate globs to show multi-file linking:

```bash
# Run 1: compile static components (automatically crawls @ResolveComponents -> TaskItem too)
npx civ-fe-aot \
  --cwd aot-csp \
  'dist/components/**/*.js' \
  -o dist/expressions.components.js

# Run 2: compile dynamically / asynchronously constructed components
npx civ-fe-aot \
  --cwd aot-csp \
  'dist/dynamic/**/*.js' \
  -o dist/expressions.dynamic.js
```

> In your own project, run it from the project directory without `--cwd`:
> ```bash
> npx civ-fe-aot 'dist/components/**/*.js' -o dist/expressions.components.js
> npx civ-fe-aot 'dist/dynamic/**/*.js'    -o dist/expressions.dynamic.js
> ```

Each generated file looks like:

```js
import { CivComponent, resolveScope as __civScope } from "@civkit/fe";

export const expressions = [
    ["draft", function ($__civ_raw, _val) { /* ... */ }],
    ["tasks.length === 0", function ($__civ_raw) { /* ... */ }],
    // ...
];

export const generators = [
    ["item of tasks", function* ($__civ_raw) { /* ... */ }],
];

export function registerExpressions() {
    CivComponent.registerExpressions(expressions, generators);
}

registerExpressions();
```

### 4. Link the generated expression files (zero source file pollution)

Keep `src/` completely untouched — link the generated expression files at the HTML or bundler/linker layer so they run before your app mounts:

- **HTML `<script type="module">` (as in [`index.html`](./index.html))**:
  Module scripts execute strictly in document order:
  ```html
  <script type="module" src="./dist/expressions.components.js"></script>
  <script type="module" src="./dist/expressions.dynamic.js"></script>
  <script type="module" src="./dist/main.js"></script>
  ```
- **Bundler / linker** (examples):
  - **esbuild**: `esbuild dist/main.js --bundle --format=esm --inject:dist/expressions.components.js --inject:dist/expressions.dynamic.js --outfile=dist/bundle.js`
  - **Webpack**: `entry: ['./dist/expressions.components.js', './dist/expressions.dynamic.js', './dist/main.js']`
  - **Rollup / Vite**: include the generated files before `./dist/main.js` in a build-time entry / plugin.

Serve under strict CSP:

```http
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self';
```

### 5. Verify strict CSP in Node.js (zero `'unsafe-eval'`)

Run the included verification script, which loads both emitted expression files, replaces `globalThis.Function` with an unconditional `EvalError` throw, mounts both `StatusBanner` and `TaskApp`, and exercises reactive updates, `*model`, `*for`, and child component events:

```bash
node --no-webstorage aot-csp/verify-csp.js
```

---

## CLI Reference (`civ-fe-aot`)

```bash
civ-fe-aot [options] <file-or-glob...>
```

Requires Node.js 22.15 or later. `jsdom` is a dependency of `@civkit/fe-aot`; pass `--no-dom` if you preload your own DOM environment.

| Option | Default | Description |
| :--- | :--- | :--- |
| `-o, --out <file>` | stdout | Write the emitted expressions module to `<file>` (creates parent directories). |
| `--import-from <specifier>` | `"@civkit/fe"` | Module specifier used in the generated `import { CivComponent, resolveScope }` statement. |
| `--cwd <dir>` | `process.cwd()` | Base directory for resolving file paths, globs, and `--out`. |
| `--no-recursive` | `true` (recursive) | Skip walking `@ResolveComponents` child graphs and base class prototype chains. |
| `--no-auto-register` | `true` (auto-register) | Export `registerExpressions()` without calling it automatically on module import. |
| `--jit-fallback <ignore\|warn\|throw>` | not set (`ignore`) | Sets `CivComponent.jitFallback` in `registerExpressions()`: what to do when an expression misses the AOT cache while one is registered. |
| `--no-dom` | `true` (jsdom) | Skip automatic `jsdom` bootstrap if you preload your own DOM environment. |
| `--no-resolve-extensionless` | `true` | Disable extensionless relative ESM import resolution for user modules. |
| `-h, --help` | — | Print help message. |

---

## Programmatic API (`@civkit/fe-aot`)

For custom build scripts or bundler plugins:

```ts
import { compileComponentFiles, ExpressionCollector } from '@civkit/fe-aot';

// Option A: compile directly from file paths / globs
const result = await compileComponentFiles(['dist/components/**/*.js'], {
    cwd: process.cwd(),
    outFile: 'dist/expressions.components.js',
});

// Option B: inspect live component classes / async factories directly
const collector = new ExpressionCollector();
collector.addComponent(TaskApp);                  // recursively discovers TaskItem
collector.addComponent(await buildDynamicComp()); // works with any dynamic/async class
const moduleSource = collector.emitModule();
```

### Multiple Registry Files & `*model` Precedence

When multiple generated expression files are imported in any order:
- `CivComponent.registerExpressions(expressions, generators)` merges all entries into `CivComponent.expressionMap` and `CivComponent.generatorExpressionMap`.
- If one file contains a read-only expression (`:value="draft"`, 1 parameter) and another contains a `*model` binding for the same key (`*model="draft"`, 2 parameters), `registerExpressions` always keeps the 2-parameter `*model` function regardless of import order (it behaves identically for 1-argument reads and handles 2-argument writes).

### Expression Semantics

AOT-compiled expressions behave the same as the JIT (`new Function` + `with`) path. `tests/compiler/parity.test.ts` checks this by running both paths on the same inputs.

- An expression must be a single JavaScript expression; use `a(), b()` rather than `a(); b()`. One trailing `;` is ignored.
- Reading an undefined name throws `ReferenceError`; `typeof` and `delete` on it do not. Assigning to an undefined name creates a global, as the JIT path's sloppy-mode `with` does.
- Bare `arguments` is rejected at compile time.
- Compiled expressions run in strict mode, which JIT code cannot (`with` is forbidden in strict mode). Two rare differences remain: `this` inside a nested `function () {}` is `undefined` instead of `globalThis`, and assigning to a read-only property throws instead of failing silently.
