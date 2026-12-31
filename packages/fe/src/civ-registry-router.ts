import { CivComponent, isCivComponent } from './civ-component.ts';
import { DomConstructionTaskType, type NodeDetachTask, type NodeGroupToggleTask } from './dom.ts';
import { Defer, type Deferred } from '@civkit/core/defer';
import { RouteNotFoundError } from './lib/errors.ts';
import { setImmediate } from '@civkit/core/platform';
import { identify } from './lib/dom-template.ts';
import { historyEvents } from './lib/history.ts';
import { Reactive } from './lib/reactive.ts';
import { type RegisteredRoute, type RouteMatch, type RouteRegistry } from './lib/route-registry.ts';

export interface RouteFailure {
    error: unknown;
    url: URL;
    router: RegistryRouter;
}

/** What a route component gets with `@RouteReflect()`. */
export class RouteReflection<R extends RegistryRouter = RegistryRouter> {
    readonly router: R;
    readonly definition: RegisteredRoute;
    /** `url`, `path` and `params` follow the URL while the component is reused. */
    url: URL;
    /** The matched pattern, e.g. `/posts/:slug`. */
    path: string;
    params: Record<string, string>;
    /** Set on a catch route. */
    readonly failure?: RouteFailure;
    /**
     * Off: the component is put on screen without a view transition. The route's `transition` by default; set it in
     * the constructor, or in the `reuse` function for each time the component is shown again.
     */
    transition: boolean;
    protected _reuse: boolean | ((...args: any[]) => unknown) = false;
    protected _loading = false;
    protected _loaded?: Deferred<void>;

    constructor(init: Pick<RouteReflection<R>, 'router' | 'definition' | 'url' | 'path' | 'params' | 'failure'>) {
        this.router = init.router;
        this.definition = init.definition;
        this.url = init.url;
        this.path = init.path;
        this.params = init.params;
        this.failure = init.failure;
        this.transition = init.definition.transition !== false;
    }

    /**
     * The query's parameters (a repeated one as an array), with the route's over them on a conflict: its `params`,
     * then the static `params` of its definition. What the component's parameters are given from.
     */
    get input(): Record<string, unknown> {
        const input: Record<string, unknown> = {};
        for (const [k, v] of this.url.searchParams) {
            const prev = input[k];
            input[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
        }

        return Object.assign(input, this.params, this.definition.params);
    }

    get reuse() {
        return this._reuse;
    }

    /**
     * On (`true` or a function): the router keeps the component in its inventory and shows it whenever its route
     * matches, giving it each new URL of its route in `url`, `path` and `params`. A function is then called with the
     * arguments the constructor would take for that URL; what it throws, or a navigation it starts, goes as from the
     * constructor. Off: takes it out.
     */
    set reuse(on: boolean | ((...args: any[]) => unknown)) {
        if (on && this.failure) {
            throw new Error('A catch route is not reused.');
        }
        this._reuse = on;
        if (!on) {
            if (this.router.inventory.get(this.definition)?.reflection === this) {
                this.router.inventory.delete(this.definition);
            }

            return;
        }
        // Switched on in the constructor, there is no entry yet: the router adds it once shown.
        if (this.router.current?.reflection === this) {
            this.router.inventory.set(this.definition, this.router.current);
        }
    }

    get loading() {
        return this._loading;
    }

    /** On while the component loads what it shows: the router's `loading` follows it while the component is shown. */
    set loading(on: boolean) {
        this._loading = on;
        if (!on) {
            this._loaded?.resolve();
            this._loaded = undefined;
        }
        if (this.router.current?.reflection === this) {
            this.router.loading = on;
        }
    }

    /** Resolves once `loading` is off: a view transition holds the page as it was until then. */
    get loaded(): Promise<void> {
        if (!this._loading) {
            return Promise.resolve();
        }
        this._loaded ??= Defer();

        return this._loaded.promise;
    }

    /** Takes the component out of the router's inventory: the router holds no reference to it once left. */
    dispose() {
        this.reuse = false;
    }
}

export interface RouteEntry<R extends RegistryRouter = RegistryRouter> {
    key: string;
    match: RouteMatch;
    reflection: RouteReflection<R>;
    component: CivComponent;
    /** For the `reuse` function of the component kept, given a new URL: called as it is put on screen. */
    args?: unknown[];
}

const XLINK_NS = 'http://www.w3.org/1999/xlink';

let serial = 0;

/**
 * Shows the route of its registry that the URL under its `base` matches. Routers are independent of each other and
 * follow `historyEvents`. A route that fails to open is replaced by its catch route, in the history too; without
 * one, the error is emitted.
 */
export abstract class RegistryRouter extends CivComponent implements EventListenerObject {
    abstract registry: RouteRegistry;

    readonly base: string;

    current?: RouteEntry<this>;

    /** Components left with `reuse` on, by route. */
    readonly inventory = new Map<RegisteredRoute, RouteEntry<this>>();

    anchor: Comment;

    /**
     * Until this time after the page loaded (`performance.now()`, in ms), a URL without a route waits, loading, for
     * a route registered later to take it; only then is it not found.
     */
    stallUntil = 10_000;

    protected pending?: { key: string; abort: AbortController; };
    /** The entry in the outlet: `current` once swapped in, which a view transition defers. */
    protected shown?: RouteEntry<this>;
    protected outlet: NodeGroupToggleTask;
    protected following?: AbortController;
    protected redirecting = false;
    protected stall?: ReturnType<typeof setTimeout>;
    /** The router's view transition, until its update is done: a navigation meanwhile is put on screen in it. */
    protected viewTransition?: ViewTransition;
    /** A navigation came during the update of `viewTransition`: the update swaps again. */
    protected swapAgain = false;
    /** Holds a swap while its component loads; resolved to lift it, as a newer navigation takes over. */
    protected blockade?: Deferred<void>;
    @Reactive
    protected _loading = false;

    constructor(base = '') {
        super();
        this.base = base.endsWith('/') ? base.slice(0, -1) : base;
        this.anchor = document.createComment(
            `===> Civ Registry Router Anchor ${identify(this.constructor as typeof CivComponent)} ${this.base || '/'} #${serial++} <===`
        );
        this.element.appendChild(this.anchor);
        this.outlet = { type: DomConstructionTaskType.GROUP_TOGGLE, anchor: this.anchor, chosen: null, rest: [] };
        // For a router put in the document by hand.
        setImmediate(this.connectedCallback.bind(this));
    }

    /** Reactive. On while a route's module loads, and while the shown component's `reflection.loading` is on. */
    get loading() {
        return this._loading;
    }

    /** For the shown component's `reflection.loading`; a route's module loading keeps it on. */
    set loading(on: boolean) {
        this._loading = on || this.pending !== undefined;
    }

    connectedCallback() {
        if (this.following || !this.element.isConnected) {
            return;
        }
        this.following = new AbortController();
        const signal = this.following.signal;
        // The router itself is the listener (EventListenerObject): the DOM calls its handleEvent().
        historyEvents.addEventListener('pushState', this, { signal });
        historyEvents.addEventListener('replaceState', this, { signal });
        historyEvents.addEventListener('popstate', this, { signal });
        this.registry.addEventListener('register', this, { signal });
        // Links within its own element only; a nested router sees a click first, and takes it from the outer ones.
        this.element.addEventListener('click', this, { signal });
        this.exec(new URL(location.href));
    }

    /** EventListenerObject: called by the DOM for each event the router listens to, see connectedCallback(). */
    handleEvent(event: Event) {
        if (event.type !== 'click') {
            if (event.type === 'stall') {
                // A timer may fire a little early: matching again then waits out the rest.
                this.stall = undefined;
            }
            const failure = this.current?.reflection.failure;
            // A route registered later may take the URL that had none, which gave way to the catch route: back to it.
            if (event.type === 'register' && failure?.error instanceof RouteNotFoundError) {
                if (this.registry.match(failure.url.pathname.slice(this.base.length) || '/')) {
                    this.navigate(failure.url, { replace: true });
                }

                return;
            }
            if (!this.redirecting) {
                // Back or Forward the browser already animated (a swipe) is not animated again.
                const popped = (event as CustomEvent).detail?.[1] as PopStateEvent | undefined;
                this.exec(new URL(location.href), { transition: !popped?.hasUAVisualTransition });
            }

            return;
        }
        const ev = event as MouseEvent;
        if (ev.defaultPrevented || (ev.button !== undefined && ev.button !== 0) ||
            ev.metaKey || ev.altKey || ev.ctrlKey || ev.shiftKey) {
            return;
        }
        // composedPath() sees through shadow roots.
        let anchor: Element | undefined;
        for (const node of ev.composedPath()) {
            if (node instanceof Element && node.localName === 'a' &&
                (node.hasAttribute('href') || node.hasAttributeNS(XLINK_NS, 'href'))) {
                anchor = node;
                break;
            }
        }
        if (!anchor || (anchor.getAttribute('target') || '_self').toLowerCase() !== '_self' ||
            anchor.hasAttribute('download') ||
            (anchor.getAttribute('rel') || '').toLowerCase().split(/\s+/).includes('external')) {
            return;
        }
        let url: URL;
        try {
            url = new URL(anchor.getAttribute('href') ?? anchor.getAttributeNS(XLINK_NS, 'href') ?? '', document.baseURI);
        } catch {
            return;
        }
        if (url.origin !== location.origin) {
            return;
        }
        // An in-page jump. `hash` is '' for both no fragment and an empty one; only `href` keeps the `#`.
        if ((url.hash !== '' || url.href.endsWith('#')) &&
            url.pathname === location.pathname && url.search === location.search) {
            return;
        }
        const path = url.pathname === this.base ? '/' :
            url.pathname.startsWith(`${this.base}/`) ? url.pathname.slice(this.base.length) : undefined;
        if (path === undefined || !this.registry.match(path)) {
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        this.navigate(url);
    }

    disconnectedCallback() {
        this.following?.abort();
        this.following = undefined;
        this.pending?.abort.abort();
        this.pending = undefined;
        this.loading = this.current?.reflection.loading ?? false;
        clearTimeout(this.stall);
        this.stall = undefined;
    }

    navigate(target: string | URL, options: { replace?: boolean; } = {}) {
        const url = new URL(target, location.href);
        if (url.origin !== location.origin) {
            throw new Error(`Cannot navigate to another origin: ${url.origin}`);
        }
        if (options.replace || url.href === location.href) {
            history.replaceState(history.state, '', url);
        } else {
            history.pushState(null, '', url);
        }

        return url;
    }

    protected async exec(url: URL, options: { failure?: RouteFailure; transition?: boolean; } = {}): Promise<void> {
        const failure = options.failure;
        try {
            const path = url.pathname === this.base ? '/' :
                url.pathname.startsWith(`${this.base}/`) ? url.pathname.slice(this.base.length) : undefined;
            if (path === undefined) {
                this.clear();

                return;
            }
            const match = this.registry.match(path);
            if (!match && !failure && performance.now() < this.stallUntil) {
                // Routes may still be registering: the route on screen stays, and a route registered in time is shown.
                const key = `\n${path}`;
                if (this.pending?.key !== key) {
                    this.pending?.abort.abort();
                    this.pending = { key, abort: new AbortController() };
                }
                this.loading = true;
                // Matches again once the time is up, then not found.
                this.stall ??= setTimeout(this.handleEvent.bind(this), this.stallUntil - performance.now(), new Event('stall'));

                return;
            }
            if (!match) {
                const error = new RouteNotFoundError({ message: `No route at ${url.pathname}.`, route: url.pathname });
                this.clear();
                if (!failure && this.registry.catcherOf(error)) {
                    this.throw(error, url);
                }

                return;
            }
            // A `::rest` route stays the same whatever the rest and the query.
            const restIdx = match.path.split('/').findIndex((x) => x.startsWith('::'));
            const key = restIdx < 0 ?
                `${match.path}\n${path}\n${url.search}` :
                `${match.path}\n${path.split('/').slice(0, restIdx).join('/')}`;
            if (!failure && this.pending?.key === key) {
                return;
            }
            this.pending?.abort.abort();
            this.pending = undefined;
            if (!failure && this.current?.key === key) {
                return;
            }
            const reused = failure ? undefined : this.inventory.get(match.definition);
            const navigation = { key, abort: new AbortController() };
            this.pending = navigation;
            let entry: RouteEntry<this>;
            try {
                if (reused) {
                    const changed = reused.key !== key;
                    reused.key = key;
                    reused.match = match;
                    reused.reflection.url = url;
                    reused.reflection.path = match.path;
                    reused.reflection.params = match.params;
                    const reuse = reused.reflection.reuse;
                    if (changed && typeof reuse === 'function') {
                        // Called as it is put on screen, see swap().
                        reused.args = this.registry.argsOf(reused.component.constructor, match, {
                            query: url.searchParams,
                            reflection: reused.reflection,
                        });
                    }
                    entry = reused;
                } else {
                    const reflection = new RouteReflection({
                        router: this,
                        definition: match.definition,
                        url,
                        path: match.path,
                        params: match.params,
                        failure,
                    });
                    const constructed = this.registry.construct(match, {
                        query: url.searchParams,
                        reflection,
                        signal: navigation.abort.signal,
                    });
                    let component: unknown;
                    // Only await a lazy load, so a route at hand is shown synchronously.
                    if (constructed instanceof Promise) {
                        this.loading = true;
                        component = await constructed;
                    } else {
                        component = constructed;
                    }
                    if (!isCivComponent(component)) {
                        throw new Error(`The route at ${match.path} gave no component.`);
                    }
                    entry = { key, match, reflection, component };
                }
            } catch (err) {
                if (this.pending !== navigation) {
                    return;
                }
                this.pending = undefined;
                // A failing catch route is not caught again.
                if (failure) {
                    this.emit('error', err);
                } else {
                    this.throw(err, url);
                }

                return;
            }
            // Its constructor, or the reuse function of the one reused, navigated elsewhere.
            if (this.pending !== navigation) {
                if (!reused) {
                    entry.component[Symbol.dispose]();
                }

                return;
            }
            this.pending = undefined;
            if (reused) {
                // A detach still queued from leaving it within this frame would take it off screen again.
                for (const [rel, task] of this._pendingConstructions) {
                    if (task.type === DomConstructionTaskType.DETACH && task.sub === reused.component.element) {
                        this._pendingConstructions.delete(rel);
                    }
                }
            } else if (entry.reflection.reuse) {
                this.inventory.set(match.definition, entry);
            }
            const previous = this.current;
            this.current = entry;
            // Overtaken before its view transition put it on screen.
            if (previous && previous !== entry && previous !== this.shown) {
                this.leave(previous);
            }
            if (this.viewTransition) {
                // A view transition started now would skip the one under way: its update puts this one on screen.
                this.swapAgain = true;
                this.blockade?.resolve();
            } else if (this.shown && options.transition !== false && entry.reflection.transition &&
                'startViewTransition' in document) {
                this.startViewTransition();
            } else {
                this.swap();
            }
        } finally {
            // However it ended, unless another navigation is under way.
            if (!this.pending) {
                this.loading = this.current?.reflection.loading ?? false;
            }
        }
    }

    /** Replaces `url` with the catch route for `error`; without one, emits `error`. */
    throw(error: unknown, url = new URL(location.href)) {
        const catcher = this.registry.catcherOf(error);
        if (!catcher) {
            this.emit('error', error);

            return;
        }
        const catchPath = catcher.paths.find((p) => !p.includes(':'));
        if (!catchPath) {
            this.emit('error', new Error(`The catch route at ${catcher.paths[0]} has no path without parameters.`));

            return;
        }
        const target = new URL(`${this.base}${catchPath}`, url);
        // Others follow the URL; this router shows the catch route with its failure instead.
        this.redirecting = true;
        try {
            history.replaceState(history.state, '', target);
        } finally {
            this.redirecting = false;
        }
        this.exec(target, { failure: { error, url, router: this } });
    }

    /**
     * The browser takes the page as it is before it calls back, and runs no frames until the update returns: the swap
     * is made then, at once.
     */
    protected async startViewTransition() {
        const transition = document.startViewTransition(this.updateViewTransition.bind(this));
        this.viewTransition = transition;
        // Skipped, by the browser or another script, these reject: the update runs all the same.
        Promise.allSettled([transition.ready, transition.finished]);
        try {
            await transition.updateCallbackDone;
        } catch (err) {
            this.emit('error', err);
        } finally {
            if (this.viewTransition === transition) {
                this.viewTransition = undefined;
            }
        }
    }

    /** The update of `viewTransition`: swaps again for each navigation made in the meantime. */
    protected async updateViewTransition() {
        do {
            this.swapAgain = false;
            await this.swap({ now: true });
        } while (this.swapAgain);
    }

    protected clear() {
        this.pending?.abort.abort();
        this.pending = undefined;
        const previous = this.current;
        this.current = undefined;
        if (previous && previous !== this.shown) {
            this.leave(previous);
        }
        this.swap();
    }

    /**
     * Puts `current`, as it is by now, in the outlet in place of the entry shown, first calling its `reuse` function
     * with the arguments for its new URL: on the next tick and frame, or `now`, for a view transition, whose update
     * callback must leave the page changed once it returns or, while the component is loading, once its promise
     * resolves. Up to the first wait, all of it runs at once.
     */
    protected async swap(options: { now?: boolean; } = {}) {
        this.blockade?.resolve();
        const entry = this.current;
        const args = entry?.args;
        if (entry && args) {
            entry.args = undefined;
            try {
                (entry.reflection.reuse as (...args: unknown[]) => unknown)(...args);
            } catch (err) {
                this.throw(err, entry.reflection.url);

                return;
            }
            // It navigated elsewhere: that navigation puts its own route on screen.
            if (this.current !== entry) {
                return;
            }
        }
        if (entry === this.shown) {
            // On screen already: only a reuse function to have called, in a view transition.
            if (!args || !options.now) {
                return;
            }
        } else {
            if (this.shown) {
                this.leave(this.shown);
            }
            this.shown = entry;
            this.outlet.chosen = entry?.component.element ?? null;
            this._setConstruction(this.outlet, this.outlet);
            if (!options.now) {
                this._digestTasks();

                return;
            }
            this.flush();
        }
        if (!entry) {
            return;
        }
        // The component renders on its own tick and frame too: one level, for its own content.
        entry.component.flush();
        // Loading, it holds the transition, the page kept as it was, until what it loads is there.
        if (entry.reflection.loading) {
            const blockade = Defer<void>();
            this.blockade = blockade;
            await Promise.race([entry.reflection.loaded, blockade.promise]);
            if (this.blockade === blockade) {
                this.blockade = undefined;
            }
            // Left while loading, as a newer navigation took over: that one is put on screen.
            if (this.current !== entry) {
                return;
            }
            // Components it creates with what it loaded digest on their next tick, queued before this one.
            await new Promise((resolve) => setImmediate(resolve));
            entry.component.flush();
        }
    }

    protected leave(entry: RouteEntry<this>) {
        const keep = entry.reflection.reuse;
        const el = entry.component.element;
        if (el.isConnected) {
            const task: NodeDetachTask = { type: DomConstructionTaskType.DETACH, sub: el, dispose: !keep };
            this._setConstruction(task, task);

            return;
        }
        el.parentNode?.removeChild(el);
        if (!keep) {
            entry.component[Symbol.dispose]();
        }
    }

    protected override _cleanup() {
        this.disconnectedCallback();
        const entries = new Set([this.current, this.shown, ...this.inventory.values()]);
        this.current = undefined;
        this.shown = undefined;
        this.inventory.clear();
        for (const entry of entries) {
            entry?.component[Symbol.dispose]();
        }
        super._cleanup();
    }
}
