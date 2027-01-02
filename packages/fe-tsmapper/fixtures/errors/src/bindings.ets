import { CivComponent, html, Reactive, ResolveComponents, Template } from '@civkit/fe';

@Template(html`<p>{{ count }} {{ secret }}</p>`)
export class Child extends CivComponent {
    @Reactive
    count = 0;

    private secret = '';
}

class Store {
    saved = 0;

    save(this: Store, event: MouseEvent) {
        this.saved = event.button;
    }
}

@ResolveComponents({ Child })
@Template(html`
    <input .value="count" .valu="label" .hidden="maybe" .checked="flag" .title="maybe" .style="{ color: label }" />
    <p :data-x="items" :title="count" :style="{ colr: label, 'background-color': label }" :class="count"></p>
    <Child .count="label" .secret="count" .missing-prop="count"></Child>
    <my-el .anything="items" :class="{ on: flag }"></my-el>
    <p :class="['a', label]" :style="['color: red', label]"></p>
    <button @click="onSave" @focus="onSave" @keydown="onKey" @@keydown="onKey" @@visibilitychange="$element.hidden" $ref="onInput"></button>
    <a @click="store.save" @dblclick="store.save($event)" @auxclick="($ev) => store.save($ev)"></a>
    <input @input="onKey" @change="maybe ? onSave : undefined" @blur="label = 'x'" @focus="items.reverse()" $ref="onInput" />
`)
export class Bindings extends CivComponent {
    @Reactive
    label = 'b';

    @Reactive
    count = 0;

    @Reactive
    flag?: boolean;

    @Reactive
    maybe?: string;

    @Reactive
    items: string[] = [];

    store = new Store();

    onSave(event: MouseEvent) {
        return event.button;
    }

    onKey(event: KeyboardEvent) {
        return event.key;
    }

    onInput(element: HTMLInputElement) {
        return element.value;
    }
}
