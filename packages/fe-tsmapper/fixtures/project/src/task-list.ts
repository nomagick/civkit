import { CivComponent, Reactive } from '@civkit/fe';
import type { Task } from './task-item.ets';

export class TaskList extends CivComponent {
    @Reactive
    heading = 'Tasks';

    @Reactive
    draft = '';

    @Reactive
    tasks: Task[] = [];

    protected selected?: Task;

    get remainingCount(): number {
        return this.tasks.filter((t) => !t.done).length;
    }

    select(task: Task) {
        this.selected = task;
    }
}
