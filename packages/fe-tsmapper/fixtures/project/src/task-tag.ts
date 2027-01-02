import { CivComponent } from '@civkit/fe';

/** A component written in TypeScript, declaring its events with `static events`. */
export class TaskTag extends CivComponent {
    static override events = { tagged: CustomEvent<string> };
}
