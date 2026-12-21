import { CivComponent, html, Template } from '@civkit/fe';

@Template(html`<input *model="count + 1" />`)
export class Model extends CivComponent {
    count = 0;
}
