# Civ-FE (`@civkit/fe`)

This framework uses object-oriented TypeScript to build reusable components and long-lived web applications. HTML templates bind component properties and methods directly to the DOM. The same templates and application logic work with ordinary DOM elements and native custom elements.

This framework tracks dependencies per binding and uses object identity to reconcile lists. It re-exports `AsyncService`, `Coercible`, and dependency injection utilities from `@civkit/core` so applications can share services and domain models across components.

## History and philosophy

I started this framework out of indignation at how often mainstream frontend development favored smart-ass hype over grounded principles from 2014 to 2024. It's not a secret that mainstream frontend frameworks often made it harder to learn and apply fundamental engineering principles through daily work.

Frontend development is software engineering for the browser. This framework builds on web standards and the principles of OOP. It automates DOM updates while preserving direct access to elements and native browser APIs.

Frontend is now doomed by AI and this framework won't help. Either way it's a catastrophic destruction of value and people loose their jobs.
Today I use this framework to hold frontend code written by agents to the same engineering standards as the rest of my codebase.

## Component model

`@Template` associates markup and optional styles with a component. Subclasses can inherit the template and override the members it references. For composition, `@ResolveComponents` maps tags in a parent template to child component types.

```ts
import { CivComponent, html, Reactive, Template } from '@civkit/fe';

@Template(html`
    <section>
        <p>{{ remaining }} remaining</p>
        <label *for="task of tasks">
            <input type="checkbox" *model="task.done">
            {{ task.title }}
        </label>
    </section>
`)
export class TaskList extends CivComponent {
    @Reactive
    tasks: { title: string; done: boolean }[] = [];

    get remaining() {
        return this.tasks.filter(task => !task.done).length;
    }
}
```

| Rendering mode | Declaration and mounting                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DOM            | Extend `CivComponent`. Call `new TaskList().replaceElement(host)` to replace the placeholder with the template’s `<section>`.                                          |
| Shadow DOM     | Extend `CivComponent.customElement()` and register the class with `@CustomElement('task-list')`. The browser mounts `<task-list>` with an open shadow root by default. |

Both modes can coexist. A registered custom element can also render into its light DOM with `static override mode = 'dom'`.

## Reactivity and DOM updates

- **Property tracking.** The `remaining` binding depends on the properties read by its getter. Changing `task.done` through `*model` updates the count without an explicit subscription.
- **Object identity.** Reordering `tasks` in place moves the existing rows with their objects. Replacing the objects with copies creates new rows.
- **Scheduling.** This framework batches binding evaluation in a microtask and applies DOM changes on the next animation frame. Use `flush()` for synchronous updates.

## Installation

```sh
npm install @civkit/fe @civkit/core reflect-metadata tsyringe
```

In `tsconfig.json`, set `experimentalDecorators` to `true` and `useDefineForClassFields` to `false`. If you use dependency injection, add `import 'reflect-metadata';` once at the top of the application entry file.

## Developer tools

**For the best development experience, use [`.ets` files](../fe-examples/basics/checked-counter/app.ets) for components with inline templates.** An `.ets` file is TypeScript with template checking in the scope of the component class. The mapper recognizes private members and lets you navigate from a child component tag to its class definition.

- **[TypeScript 7.1+](../fe-tsmapper/README.md#setup)** — `@civkit/fe-tsmapper` checks bindings and typed events across component boundaries. Diagnostics point directly to template expressions in `.ets`, `.html`, and `.tpl` files.
- **[VS Code](../fe-tsmapper/README.md#vs-code)** — The mapper ships with a syntax highlighting extension. Together with the TypeScript 7 extension, it supports hover, go to definition, and renaming component members from templates. Install it with `npx civ-fe-vscode install`.
- **[Rsbuild](../fe-rsbuild/README.md#setup)** — `@civkit/fe-rsbuild` runs `tsc`, emits JavaScript for `.ets` files, and supports hot module replacement. Compatible updates preserve `@Reactive` fields. CSS-only edits apply in place.
- **[Ahead-of-time compilation](docs/builds.md#ahead-of-time-compilation-for-strict-csp)** — `@civkit/fe-aot` precompiles template expressions for strict Content Security Policies that disallow `'unsafe-eval'`.

## Documentation

| Guide                                         | Topics                                                       |
| --------------------------------------------- | ------------------------------------------------------------ |
| [Components](docs/components.md)              | DOM and Shadow DOM, mounting, inheritance, composition       |
| [Reactivity](docs/reactivity.md)              | Reference identity, conditional rendering, update scheduling |
| [Templates](docs/templates.md)                | Bindings, typed events, TypeScript checks, editor support    |
| [Builds and tests](docs/builds.md)            | Bundlers, jsdom, ahead-of-time compilation for strict CSP    |
| [Runnable examples](../fe-examples/README.md) | Forms, lists, shared storage, routing                        |

