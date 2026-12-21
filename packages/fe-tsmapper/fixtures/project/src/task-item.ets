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
                <input type="checkbox" .checked="task && task.done" @change="task && onToggle && onToggle(task)" />
                <span class="title">{{ task ? task.title : '' }}</span>
                <small>{{ secretNote }} / {{ Math.round(progress * 100) }}%</small>
            </label>
            <button type="button" class="remove" @click="(task && onRemove && onRemove(task), $event.preventDefault())">x</button>
        </li>
    `,
    css`:host .task-row { display: flex; }`,
)
export class TaskItem extends CivComponent {
    @Reactive
    task?: Task;

    @Reactive
    onToggle?: (task: Task) => void;

    @Reactive
    onRemove?: (task: Task) => void;

    private secretNote = 'private, as the runtime allows';
    protected progress = 0.5;
}
