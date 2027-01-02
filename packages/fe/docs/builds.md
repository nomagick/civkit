# Browser builds, tests and strict CSP

## TypeScript configuration

Use TypeScript decorators and assignment semantics for class fields so initializers invoke the accessors installed by `@Reactive`.

```json
{
    "compilerOptions": {
        "experimentalDecorators": true,
        "useDefineForClassFields": false,
        "moduleResolution": "bundler"
    }
}
```

For template checking, see [TypeScript 7.1+ support](templates.md#type-checking-with-typescript-71). The [Rsbuild plugin](../../fe-rsbuild/README.md) compiles TypeScript and emits JavaScript for `.ets` files before bundling.

## Dependency injection

If the application uses dependency injection, put `import 'reflect-metadata';` first in the application entry file, before importing the DI container or decorated services. Component files need no separate import. Enable `emitDecoratorMetadata` when the container infers injection tokens from TypeScript types.

## Browser resolution

`@civkit/core` selects browser or Node.js implementations through [package conditions](https://nodejs.org/api/packages.html#conditional-exports). This applies to `@civkit/core/platform` and the internal imports `#platform`, `#lang`, `#coercible-env` and `#logger-env`. The browser condition takes precedence and is also the fallback when neither condition is set.

| Environment | Configuration |
| --- | --- |
| Rsbuild, Rspack, webpack 5 | The `web` target works by default. If you override `resolve.conditionNames`, include `browser` and omit `node`. |
| esbuild | Use the default `platform: 'browser'`. |
| Rollup | Set `browser: true` or `exportConditions: ['browser']` in `@rollup/plugin-node-resolve`. Include `@rollup/plugin-commonjs` for core. |
| TypeScript | `moduleResolution: "bundler"` selects browser types by default. For `node16` or `nodenext`, add `"customConditions": ["browser"]`. Avoid a project reference to `@civkit/core`, which would resolve its imports with core's own compiler options. |
| Node.js with jsdom | Run `node --conditions=browser …` for tests or programmatic AOT compilation. The `civ-fe-aot` CLI sets the condition for core and `#` imports itself. |

## Ahead-of-time compilation for strict CSP

By default, this framework compiles template expressions at runtime. If your Content Security Policy disallows `'unsafe-eval'`, use `@civkit/fe-aot` with Node.js 22.15 or later. It loads your built component modules, including templates assembled dynamically or asynchronously, and writes a separate expression registry.

```sh
npm install -D @civkit/fe-aot
npx civ-fe-aot 'dist/components/**/*.js' -o dist/expressions.js
```

Include every expression the app will use. Load the registry before mounting any components, either through your bundler or with module scripts in this order.

```html
<script type="module" src="./dist/expressions.js"></script>
<script type="module" src="./dist/main.js"></script>
```

The [strict CSP example](../../fe-examples/aot-csp/README.md) shows how to build and verify an app with runtime compilation disabled.

[Back to this framework’s README](../README.md)
