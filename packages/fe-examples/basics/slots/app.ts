import { CivComponent, css, Emits, html, Reactive, ResolveComponents, Template } from '@civkit/fe';

// In DOM mode, the children of a component tag are moved into the component's <slot>s: those with
// a `slot` attribute into the <slot> of that name, the rest into the unnamed one. They stay the
// parent's nodes, bound to the parent: the components below know nothing of what they show.

// Layout only: a title, a body and a row of actions.
@Template(
    html`
<section class="panel">
    <div class="panel-title"><slot name="title">Untitled</slot></div>
    <div class="panel-body"><slot></slot></div>
    <div class="panel-actions"><slot name="actions"></slot></div>
</section>`,
    css`
:host {
    &.panel {
        border: 1px solid #ccc;
        border-radius: 4px;
        padding: 0 16px;
        min-width: 280px;
    }

    .panel-title {
        border-bottom: 1px solid #eee;
    }

    .panel-actions {
        border-top: 1px solid #eee;
        padding: 8px 0;
        text-align: right;
    }
}`)
export class Panel extends CivComponent { }

// State of its own (open or not), around content that is not its own.
@Template(
    html`
<div class="disclosure">
    <button type="button" class="disclosure-toggle" @click="open = !open">
        {{ open ? '▾' : '▸' }} <slot name="summary">Details</slot>
    </button>
    <div .hidden="!open"><slot></slot></div>
</div>`,
    css`
:host .disclosure-toggle {
    border: none;
    background: none;
    padding: 8px 0;
    cursor: pointer;
}`)
export class Disclosure extends CivComponent {

    @Reactive
    open = true;

}

// Shows the quantity it is given, and asks for a new one: whoever gave it decides.
@Template(html`
<span class="stepper">
    <button type="button" .disabled="value <= 0" @click="request(value - 1)">-</button>
    <output>{{ value }}</output>
    <button type="button" @click="request(value + 1)">+</button>
</span>`)
@Emits({ quantityChange: CustomEvent<number> })
export class Stepper extends CivComponent {

    @Reactive
    value = 0;

    request(quantity: number) {
        this.element.dispatchEvent(new CustomEvent('quantityChange', { detail: quantity }));
    }
}

interface CartLine {
    name: string;
    price: number;
    quantity: number;
}

// Fills the slots of two Panels. The first holds a Disclosure, whose slots hold a Stepper per
// product: every binding in them, down to the Steppers' properties and events, is this class's.
@ResolveComponents({ Panel, Disclosure, Stepper })
@Template(
    html`
<main class="shop">
    <Panel>
        <h2 slot="title">Products</h2>
        <Disclosure>
            <span slot="summary">{{ lines.length }} products, {{ count }} in the cart</span>
            <ul class="lines">
                <li *for="line of lines" :class="{ picked: line.quantity > 0 }">
                    <span class="name">{{ line.name }}</span>
                    <span class="price">{{ money(line.price) }}</span>
                    <Stepper .value="line.quantity" @quantity-change="line.quantity = $event.detail"></Stepper>
                </li>
            </ul>
        </Disclosure>
    </Panel>

    <Panel>
        <h2 slot="title">Cart</h2>
        <p *if="!count">The cart is empty.</p>
        <ul *else class="lines">
            <li *for="line of picked">
                <span class="name">{{ line.quantity }} × {{ line.name }}</span>
                <span class="price">{{ money(line.price * line.quantity) }}</span>
            </li>
        </ul>
        <p class="total">Total: {{ money(total) }}</p>
        <button slot="actions" type="button" .disabled="!count" @click="empty()">Empty the cart</button>
    </Panel>
</main>`,
    css`
:host {
    &.shop {
        display: flex;
        gap: 16px;
        align-items: flex-start;
        font-family: sans-serif;
    }

    .lines {
        list-style: none;
        padding: 0;
    }

    .lines li {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 4px 0;
    }

    .lines .name {
        flex: 1;
    }

    .lines li.picked .name {
        font-weight: bold;
    }

    .total {
        text-align: right;
        font-weight: bold;
    }
}`)
export default class SlotsApp extends CivComponent {

    @Reactive
    lines: CartLine[] = [
        { name: 'Apples', price: 0.5, quantity: 0 },
        { name: 'Bread', price: 2.25, quantity: 1 },
        { name: 'Cheese', price: 4.8, quantity: 0 },
        { name: 'Coffee', price: 7.5, quantity: 0 },
    ];

    get picked() {
        return this.lines.filter((line) => line.quantity > 0);
    }

    get count() {
        return this.lines.reduce((sum, line) => sum + line.quantity, 0);
    }

    get total() {
        return this.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
    }

    money(amount: number) {
        return `$${amount.toFixed(2)}`;
    }

    empty() {
        for (const line of this.lines) {
            line.quantity = 0;
        }
    }
}
