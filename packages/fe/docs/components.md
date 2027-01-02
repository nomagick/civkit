# Components and rendering modes

This framework supports ordinary DOM elements and native custom elements in the same application. The component base class determines how an instance mounts. The static `mode` property controls where the template renders.

| Component declaration | Mounting | Default rendering (`mode = 'auto'`) |
| --- | --- | --- |
| `extends CivComponent` | `new TaskList().replaceElement(host)` replaces the placeholder with the template’s root element. | DOM (`'dom'`) |
| `extends CivComponent.customElement()` | `@CustomElement('task-list')` registers the class for use as `<task-list></task-list>`. | Shadow DOM (`'shadow'`) |

## DOM mode

`CivComponent` extends `EventTarget`. Each instance exposes its template root through `element`. Use a single root element. In this example, the `<ul>` replaces `<div id="app"></div>` and inherits its attributes and classes.

```ts
import { CivComponent, html, Reactive, Template } from '@civkit/fe';

@Template(html`
    <ul>
        <li *for="task of tasks">{{ task.title }}</li>
    </ul>
`)
export class TaskList extends CivComponent {
    @Reactive
    tasks: { title: string }[] = [];
}

const list = new TaskList();
list.replaceElement(document.getElementById('app')!);
```

## Native custom elements

To expose the same component as `<task-list></task-list>`, import `CustomElement` from `@civkit/fe`, add `@CustomElement('task-list')` above `@Template`, and change the base to `CivComponent.customElement()`. The browser instantiates the registered tag. Omit the explicit mount call.

Autonomous custom elements use an open shadow root by default. Set `static override mode = 'dom'` on the class to render into the host’s light DOM, or `'shadow'` to select Shadow DOM explicitly.

## Inheritance and composition

`@Template` associates markup and optional styles with a class. Subclasses can inherit the template and override the members it references.

`@ResolveComponents({ TaskItem })` maps a tag to a component class in the parent template. In DOM mode, a `TaskItem` with an `<li>` root replaces the `<TaskItem>` placeholder directly. The resulting list has no extra wrapper. See the [composition example](../../fe-examples/basics/simple-component/app.ts) and [typed component events](templates.md#typed-component-events).

This framework re-exports `AsyncService`, `Coercible`, decorators and property injection utilities from `@civkit/core`. Components can share domain models and services independently of the DOM hierarchy.

[Back to this framework’s README](../README.md)
