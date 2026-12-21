import { CivComponent, html, Reactive, Template } from '@civkit/fe';

@Template(html`
    <section :title="label &amp;&amp; missingAfterEntity">
        <p>Line one\nthen {{ missingName }}</p>
        <p>{{ count.toUpperCase() }}</p>
        <input *model="label.length" />
        <button @click="$event.key">go</button>
        <ul><li *for="item of items">{{ item.nope }}</li></ul>
        <p *if="maybe">{{ maybe.length }}</p>
    </section>
`)
export class Widget extends CivComponent {
    @Reactive
    label = 'w';

    @Reactive
    count = 0;

    @Reactive
    items: { name: string }[] = [];

    @Reactive
    maybe?: string;
}

export const detached = html<Widget>`<p>{{ label }} {{ detachedMissing }}</p>`;
