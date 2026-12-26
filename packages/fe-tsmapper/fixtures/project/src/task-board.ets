import { CivComponent, html, ResolveComponents, Template } from '@civkit/fe';
import { TaskItem, type Task } from './task-item.ets';

@ResolveComponents({ TaskItem })
@Template(html`
    <ul class="board">
        <TaskItem *for="task of tasks" .task="task"></TaskItem>
    </ul>
`)
export class TaskBoard extends CivComponent {
    tasks: Task[] = [];
}
