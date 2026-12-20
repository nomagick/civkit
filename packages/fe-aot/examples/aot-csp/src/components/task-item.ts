import { CivComponent, css, html, Reactive, Template } from '@civkit/fe';

export interface Task {
    id: number;
    title: string;
    done: boolean;
}

@Template(
    html`
        <li class="task-row" :class="{ done: task && task.done }">
            <label>
                <input
                    type="checkbox"
                    .checked="task && task.done"
                    @change="onToggle && onToggle(task)"
                />
                <span class="title">{{ task ? task.title : '' }}</span>
            </label>
            <button type="button" class="remove" @click="onRemove && onRemove(task)">x</button>
        </li>
    `,
    css`
        :host .task-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 0;
        }
        :host .task-row.done .title {
            text-decoration: line-through;
            opacity: 0.6;
        }
    `,
)
export class TaskItem extends CivComponent {
    @Reactive
    task?: Task;

    @Reactive
    onToggle?: (task: Task) => void;

    @Reactive
    onRemove?: (task: Task) => void;
}
