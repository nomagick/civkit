import { html, Template } from './tags.ts';
import { shout } from './util.ets';

@Template(html`<p>{{ greeting }}, {{ shout(name) }}</p>`)
export class Greeter {
    static template?: string;

    protected greeting = 'Hello';
    private name = 'world';

    shout(text: string) {
        return shout(text);
    }

    greet(): string {
        return `${this.greeting}, ${this.shout(this.name)}`;
    }
}
