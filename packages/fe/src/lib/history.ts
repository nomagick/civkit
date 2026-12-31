import { EventEmitter } from '@civkit/core/event-emitter';

const HISTORY_EVENTS = Symbol.for('civkit:historyEvents');

/**
 * Emits `pushState`, `replaceState` (with their arguments) and `popstate` (with the state and the event), whoever writes the history. Kept on
 * `history`, so two copies of this module patch it once.
 */
export const historyEvents: EventEmitter = Reflect.get(history, HISTORY_EVENTS) ?? new EventEmitter();

if (!Reflect.has(history, HISTORY_EVENTS)) {
    Reflect.set(history, HISTORY_EVENTS, historyEvents);

    const pushState = history.pushState;
    history.pushState = function (this: History, ...args: Parameters<History['pushState']>) {
        pushState.apply(this, args);
        historyEvents.emit('pushState', ...args);
    };
    const replaceState = history.replaceState;
    history.replaceState = function (this: History, ...args: Parameters<History['replaceState']>) {
        replaceState.apply(this, args);
        historyEvents.emit('replaceState', ...args);
    };
    window.addEventListener('popstate', (ev) => historyEvents.emit('popstate', ev.state, ev));
}
