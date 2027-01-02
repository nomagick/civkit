# Reactivity and DOM updates

## Dependency tracking

`@Reactive` installs accessors on a component property. This framework records which reactive properties a binding reads, including reads through getters. A change schedules the dependent bindings for reevaluation.

Objects and arrays accessed through reactive fields are proxied. Write through the proxy so this framework observes the change. Use `unwrap(value)` from `@civkit/fe` when comparing a proxy with the original object by reference.

## List identity

For `*for="item of items"`, this framework matches objects by reference. The distinction matters when a row contains a child component or a DOM element with its own state.

| Operation | Effect on existing rows |
| --- | --- |
| `this.items.reverse()` | Moves existing subtrees with their items. |
| `this.items = unwrap(this.items).slice()` | Copies the array while preserving the original objects and their rows. |
| `this.items = [...this.items]` | Copies the reactive proxies into a new array. Wrapping those proxies again changes the references seen by the loop and recreates the rows. |
| `this.items = this.items.map(item => ({ ...item }))` | Creates new rows even when every `id` is unchanged. |

For `*for="[i, item] of items.entries()"`, both the index and the item participate in matching. An item that changes position gets a new row.

## Conditional rendering

Only the active `*if` / `*elif` / `*else` branch evaluates its bindings and constructs child components. Leaving a branch disposes of its children. Reentering it creates new instances. Keep state that must survive branch changes on the parent or in a shared model.

When `*if` and `*for` share an element, this framework evaluates the condition for each iteration.

## Scheduling

This framework batches binding evaluation in a microtask and applies pending DOM changes on the next animation frame. Call `component.flush()` to process that instance’s pending work synchronously before a DOM read. Updates during an active view transition flush synchronously.

See [lists and conditionals](../../fe-examples/basics/conditionals-and-loops/app.ts) and [shared reactive storage](../../fe-examples/basics/todos/app.ts).

[Back to this framework’s README](../README.md)
