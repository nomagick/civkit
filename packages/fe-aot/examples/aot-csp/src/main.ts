import { TaskApp } from './components/task-app';
import { StatusBanner } from './dynamic/status-banner';

const statusHost = document.getElementById('status');
if (statusHost) {
    new StatusBanner().replaceElement(statusHost);
}

const appHost = document.getElementById('app');
if (appHost) {
    new TaskApp().replaceElement(appHost);
}
