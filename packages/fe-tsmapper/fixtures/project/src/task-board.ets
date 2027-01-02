import { CivComponent, html, ResolveComponents, Template } from '@civkit/fe';
import { TaskItem, type Task } from './task-item.ets';
import { TaskTag } from './task-tag.ts';

const boardTemplate = html`
    <ul class="board" @removed="dropped($event)">
        <TaskItem *for="task of tasks" .task="task" :variant="'compact'"
            @task-picked="pick($event.detail)" @removed="dropped($event)" @click="clicked($event)"></TaskItem>
        <TaskTag @tagged="tag = $event.detail"></TaskTag>
    </ul>
`;

@ResolveComponents({ TaskItem, TaskTag })
@Template(boardTemplate)
export class TaskBoard extends CivComponent {
    private tasks: Task[] = [];
    protected tag = '';

    protected pick(task: Task) {
        return task;
    }

    protected dropped(event: CustomEvent<Task> | ErrorEvent) {
        return event;
    }

    protected clicked(event: PointerEvent) {
        return event;
    }
}

export const firstRow = html<TaskBoard, { Row: typeof TaskItem }>`<Row .task="tasks[0]"></Row>`;
