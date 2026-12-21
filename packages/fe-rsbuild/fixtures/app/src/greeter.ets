import { html, Template } from './tags.ts';

@Template(html`<p>{{ greeting }}, {{ name }}</p>`)
export class Greeter {
    static template?: string;

    protected greeting = 'Hello';
    private name = 'world';
}
