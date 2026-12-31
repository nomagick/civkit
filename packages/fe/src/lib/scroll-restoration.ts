import { historyEvents } from './history.ts';
import { setImmediate } from '@civkit/core/platform';

const SCROLL_RESTORATION = Symbol.for('civkit:scrollRestoration');
/** The key of an entry's id, in its state. */
const ENTRY = 'civkit:entry';
const STORAGE_KEY = 'civkit:scroll';

export interface ScrollPosition {
    left: number;
    top: number;
}

/**
 * The page's scroll for each history entry, put back on the frame the page of the entry is drawn: where it was on
 * Back and Forward, and after a reload; at the fragment or the top on a new entry. A replaced entry keeps the scroll.
 *
 * An entry is told by an id it is given in its state, an object then; an entry whose state is something else than an
 * object or nothing has its scroll put at the top. A page still loading may `hold()` the scroll until it calls
 * `settle()`.
 */
export class ScrollRestoration implements EventListenerObject {
    /** By the id of their history entry. */
    readonly positions = new Map<string, ScrollPosition>();

    /** Where the scroll goes: a position, or the element of a fragment. */
    target?: ScrollPosition | { hash: string; };

    /** The id of the current entry. */
    protected entry?: string;
    /** The entry whose page holds the scroll until it calls `settle()`. */
    protected held?: string;
    protected following = false;

    /** Starts keeping the page's scroll: called once, by the application. */
    follow() {
        if (this.following) {
            return;
        }
        this.following = true;
        historyEvents.addEventListener('pushState', this);
        historyEvents.addEventListener('replaceState', this);
        historyEvents.addEventListener('popstate', this);
        window.addEventListener('pagehide', this);
        history.scrollRestoration = 'manual';
        try {
            for (const [k, position] of JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]')) {
                this.positions.set(k, position);
            }
        } catch {
            // Storage disabled, or not ours.
        }
        this.entry = this.mark();
        // A reload: back to where it was. A first load: the browser looked for the fragment before the page was there.
        const target = (this.entry && this.positions.get(this.entry)) ??
            (location.hash ? { hash: decodeURIComponent(location.hash.slice(1)) } : undefined);
        if (target) {
            this.restore(target);
        }
    }

    /** For the page of the current entry, still loading: the scroll waits for its `settle()`. */
    hold() {
        // Its constructor may run before this hears of the move to its entry.
        this.held = this.mark();
    }

    /**
     * The page of the current entry is ready: puts the scroll where `target` says, held or not, once the fonts still
     * loading are there, as they change the height of the page.
     */
    async settle() {
        this.held = undefined;
        if (document.fonts?.status === 'loading') {
            await document.fonts.ready;
        }
        this.apply();
    }

    /** EventListenerObject: called by the DOM for each event it listens to, see follow(). */
    handleEvent(event: Event) {
        if (event.type === 'replaceState') {
            // The id goes on in the state that replaced it.
            this.entry = this.mark(this.entry);

            return;
        }
        // The page left is still on screen.
        if (this.entry) {
            this.positions.set(this.entry, { left: window.scrollX, top: window.scrollY });
        }
        if (event.type === 'pagehide') {
            try {
                sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...this.positions]));
            } catch {
                // Storage disabled or full: positions are not kept across a reload.
            }

            return;
        }
        this.entry = this.mark();
        const position = event.type === 'popstate' && this.entry ? this.positions.get(this.entry) : undefined;
        this.restore(position ?? (location.hash ?
            { hash: decodeURIComponent(location.hash.slice(1)) } :
            { left: 0, top: 0 }));
    }

    /**
     * Gives the current entry the id `id`, or a new one if it has none, in its state; without the history's
     * `replaceState` patched for its events, which this is no change of. The id, or nothing for a state that is not
     * an object.
     */
    protected mark(id?: string): string | undefined {
        const state: unknown = history.state;
        if (state !== null && state !== undefined && (typeof state !== 'object' || Array.isArray(state))) {
            return undefined;
        }
        const own = (state as Record<string, unknown> | null)?.[ENTRY];
        if (typeof own === 'string' && (!id || own === id)) {
            return own;
        }
        id ??= crypto.randomUUID();
        History.prototype.replaceState.call(history, { ...state, [ENTRY]: id }, '');

        return id;
    }

    /**
     * Puts the scroll at `target` on the next frame, after the page is drawn: civ-fe draws on the next tick and frame,
     * this asks for its frame from the tick after, once the fonts still loading are there.
     */
    protected async restore(target: NonNullable<this['target']>) {
        this.target = target;
        if (this.held !== this.entry) {
            this.held = undefined;
        }
        await new Promise((resolve) => setImmediate(resolve));
        if (document.fonts?.status === 'loading') {
            await document.fonts.ready;
        }
        await new Promise(requestAnimationFrame);
        if (this.target === target) {
            this.apply();
        }
    }

    protected apply() {
        const target = this.target;
        if (!target || (this.held && this.held === this.entry)) {
            return;
        }
        this.target = undefined;
        const el = 'hash' in target ? document.getElementById(target.hash) : undefined;
        if (el) {
            el.scrollIntoView();

            return;
        }
        window.scrollTo({ ...('hash' in target ? { left: 0, top: 0 } : target), behavior: 'instant' });
    }
}

/** The page's. Kept on `history`, so two copies of this module share it. */
export const scrollRestoration: ScrollRestoration = Reflect.get(history, SCROLL_RESTORATION) ?? new ScrollRestoration();

if (!Reflect.has(history, SCROLL_RESTORATION)) {
    Reflect.set(history, SCROLL_RESTORATION, scrollRestoration);
}
