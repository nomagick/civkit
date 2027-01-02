import { CivComponent, css, Emits, html, Reactive, Template } from '@civkit/fe';

export interface Task {
    id: number;
    title: string;
    done: boolean;
}

/** A custom element with a property of its own. */
export class TaskBadge extends HTMLElement {
    tone = 'info';
}

declare global {
    interface HTMLElementTagNameMap {
        'task-badge': TaskBadge;
    }
}

@Template(
    html`
        <li class="task-row" :class="{ done: task && task.done }">
            <label>
                <input type="checkbox" .checked="task && task.done" @change="task && onToggle && onToggle(task)" />
                <span class="title">{{ task ? task.title : '' }}</span>
                <img :src="coverUrl" :aria-label="task ? task.title : ''" :data-role="'cover'" />
                <task-badge :tone="tone" @tone-change="tone = $event.detail"></task-badge>
                <small>{{ secretNote }} / {{ Math.round(progress * 100) }}%</small>
            </label>
            <button type="button" class="remove" @click="(task && onRemove && onRemove(task), $event.preventDefault())">x</button>
        </li>
    `,
    css`:host .task-row { display: flex; }`,
)
@Emits({ taskPicked: CustomEvent<Task> })
@Emits({ removed: [CustomEvent<Task>, ErrorEvent] })
export class TaskItem extends CivComponent {
    @Reactive
    task?: Task;

    /** Set as the `variant` attribute, as an `@Attr` property would. */
    variant = 'plain';

    @Reactive
    onToggle?: (task: Task) => void;

    @Reactive
    onRemove?: (task: Task) => void;

    private secretNote = 'private, as the runtime allows';
    protected progress = 0.5;
    protected coverUrl = '';
    protected tone = 'info';
}
