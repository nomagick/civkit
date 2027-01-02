# Template bindings and type checking

Expressions resolve names first against template locals, then component members, then globals.

| Syntax | Semantics |
| --- | --- |
| `{{ item.name }}` | Text interpolation |
| `:title="hint"` | HTML attribute |
| `.checked="item.done"` | Property on the DOM element or resolved child component |
| `:class="{ done: item.done }"`, `:style="{ color }"` | Classes and styles on the element, including a child component’s root |
| `@click="select(item)"` | Element event handler with access to `$event` and `$element` |
| `@@keydown="onKey($event)"` | Document event handler with `$element` bound to `document` |
| `*model="draft"` | Two-way form binding to an assignable expression |
| `*if`, `*elif`, `*else` | Conditional rendering |
| `*for="item of items"` | One subtree per iteration |

Property bindings on a child target its component instance. Attribute bindings, including `:class` and `:style`, target its root element. See [form bindings](../../fe-examples/basics/form-bindings/app.ts) and [list identity and conditional rendering](reactivity.md).

## Binding names in HTML

The HTML parser lowercases attribute names before this framework sees them. In an `html` template, `.fooBar` becomes `.foobar`. Write `.foo-bar` to set `fooBar`, or `@my-event` to listen for `myEvent`.

For names such as `innerHTML`, use an `xhtml` template to preserve case. This framework also parses an `svg` template as XML when it starts with `<svg`. Other `svg` snippets use the HTML parser.

## Type checking with TypeScript 7.1+

[`@civkit/fe-tsmapper`](../../fe-tsmapper/README.md) checks property assignments against the target element or child component, verifies handler signatures, and narrows types inside conditional branches. It also checks attribute values, style names and `*model` targets, and flags capitals in HTML binding names (`civ9002`).

Use [an `.ets` file](../../fe-examples/basics/checked-counter/app.ets) for inline tagged templates. For a separate `.html` or `.tpl` file, the mapper finds the class in the sibling `.ts` file or reads a `<!-- civ:component Name -->` comment. Editor support includes hover, go to definition and rename for component members.

## Typed component events

Declare events with `@Emits({ taskPicked: CustomEvent<Task> })` on `TaskItem`. Declarations are global, not per component: an event bubbles, so it can be handled on any element. The decorator does nothing at runtime. In `.ets` files the mapper adds them to the global interface `CivEmittedEvents`. In `.ts` files, add the entry yourself: `declare global { interface CivEmittedEvents { taskItem: { taskPicked: CustomEvent<Task> } } }`.

In any template, the mapper infers `$event.detail` of `@task-picked` as `Task` and checks the call to `pick`. Go to definition on `@task-picked` opens the declaration.

```html
<TaskItem .task="task" @task-picked="pick($event.detail)"></TaskItem>
```

Dispatch the declared event with `this.element.dispatchEvent(new CustomEvent('taskPicked', { detail: task }))`. The `domEmit('taskPicked', task)` helper stores its arguments as an array in `detail`, so its corresponding event type is `CustomEvent<[Task]>`.

[Back to this framework’s README](../README.md)
