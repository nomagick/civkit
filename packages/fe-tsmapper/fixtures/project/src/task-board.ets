import { CivComponent, html, ResolveComponents, Template } from '@civkit/fe';
import { TaskItem, type Task } from './task-item.ets';

const boardTemplate = html`
    <ul class="board">
        <TaskItem *for="task of tasks" .task="task" :variant="'compact'"></TaskItem>
    </ul>
`;

@ResolveComponents({ TaskItem })
@Template(boardTemplate)
export class TaskBoard extends CivComponent {
    private tasks: Task[] = [];
}

export const firstRow = html<TaskBoard, { Row: typeof TaskItem }>`<Row .task="tasks[0]"></Row>`;
