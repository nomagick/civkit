import { CivComponent, Emits } from '@civkit/fe';

/** A component written in TypeScript: the mapper does not read its `@Emits`, so it declares the types itself. */
@Emits({ tagged: CustomEvent<string> })
export class TaskTag extends CivComponent { }

declare global {
    interface CivEmittedEvents {
        taskTag: { tagged: CustomEvent<string>; };
    }
}
