import { CivComponent, css, html, Reactive, ResolveComponents, Template } from '@civkit/fe';
import { Task, TaskItem } from './task-item';

@ResolveComponents({ TaskItem })
@Template(
    html`
        <main class="task-app">
            <h1>{{ heading }} ({{ remainingCount }} remaining)</h1>
            <form @submit.prevent="addTask()">
                <input id="new-task" *model="draft" placeholder="Add a task..." />
                <button id="add-btn" type="submit">Add</button>
            </form>

            <ul *if="tasks.length">
                <TaskItem
                    *for="item of tasks"
                    .task="item"
                    .onToggle="toggleTask"
                    .onRemove="removeTask"
                ></TaskItem>
            </ul>
            <p id="empty" *elif="tasks.length === 0">All done — nothing left.</p>
        </main>
    `,
    css`
        :host .task-app {
            font-family: system-ui, sans-serif;
            max-width: 480px;
            margin: 16px auto;
        }
    `,
)
export class TaskApp extends CivComponent {
    @Reactive
    heading = 'Strict CSP Tasks';

    @Reactive
    draft = '';

    @Reactive
    tasks: Task[] = [
        { id: 1, title: 'Compile expressions with civ-fe-aot', done: true },
        { id: 2, title: 'Enable strict Content-Security-Policy', done: false },
    ];

    private nextId = 3;

    get remainingCount(): number {
        return this.tasks.filter((t) => !t.done).length;
    }

    addTask(): void {
        const text = this.draft.trim();
        if (!text) {
            return;
        }
        this.tasks.push({ id: this.nextId++, title: text, done: false });
        this.draft = '';
    }

    toggleTask = (task: Task): void => {
        task.done = !task.done;
    };

    removeTask = (task: Task): void => {
        const idx = this.tasks.indexOf(task);
        if (idx !== -1) {
            this.tasks.splice(idx, 1);
        }
    };
}
