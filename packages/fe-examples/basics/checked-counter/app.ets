import { CivComponent, html, Reactive, Template } from '@civkit/fe';

// An .ets file is TypeScript whose html`...` templates are type-checked against the class they
// sit in (by @civkit/fe-tsmapper): a misspelled member below is a compile error, not a blank page.
@Template(html`
<div>
    <button @click="step(-1)">-</button>
    <span>{{ count }}</span>
    <button @click="step(1)">+</button>
    <p *if="count >= limit">That is plenty.</p>
    <p *else>{{ limit - count }} to go.</p>
</div>`)
export default class CheckedCounter extends CivComponent {

    @Reactive
    count = 0;

    // Private members are visible to the class's own templates.
    private readonly limit = 5;

    step(delta: number) {
        this.count = Math.max(0, this.count + delta);
    }
}
