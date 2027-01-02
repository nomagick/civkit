import { CivComponent, Emits, html, Reactive, ResolveComponents, Template } from '@civkit/fe';

@Emits({ chosen: CustomEvent<number> })
export class Chip extends CivComponent { }

@Emits({ wrongKind: 5 })
export class BadChip extends CivComponent { }


@Template(html`
    <section :title="label &amp;&amp; missingAfterEntity">
        <p>Line one\nthen {{ missingName }}</p>
        <p>{{ count.toUpperCase() }}</p>
        <input *model="label.length" />
        <button @click="$event.key">go</button>
        <ul><li *for="item of items">{{ item.nope }}</li></ul>
        <p *if="maybe">{{ maybe.length }}</p>
        <Chip @chosen="$event.detail.notOnNumber"></Chip>
    </section>
`)
@ResolveComponents({ Chip })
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
