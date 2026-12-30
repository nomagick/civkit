import { TrieRouter } from './lib/trie-router.ts';
import { CivComponent, isCivComponent } from './civ-component.ts';
import { DomConstructionTaskType, NodeGroupToggleTask } from './dom.ts';
import { setImmediate } from './lib/lang.ts';

let serial = 0;
const XLINK_NS = 'http://www.w3.org/1999/xlink';

type CustomRouteFunction = (this: CivRouter, params: {
    searchParams?: URLSearchParams;
    routeParams?: Record<string, unknown>;
}) => Promise<typeof CivComponent | CivComponent>;

type ComponentType = (typeof CivComponent | CivComponent) | CustomRouteFunction | string;

export interface RouterState {
    __type: 'routerState';
    path?: string;
    name?: string;
    [key: string]: unknown;
}

export interface RouteDefinition {
    name?: string;
    path?: string;
    component: ComponentType;
    transition?: boolean;
}

export abstract class CivRouter extends CivComponent {

    anchor: Comment;

    trieRouter: TrieRouter<RouteDefinition> = new TrieRouter();

    /** The URL of the view rendered last (set as a path navigation starts). */
    currentUrl?: URL;

    current?: {
        route: RouteDefinition;
        searchParams?: URLSearchParams;
        routeParams?: Record<string, unknown>;
        component?: CivComponent;
    };

    abstract routes: RouteDefinition[];

    constructor() {
        super();
        this.anchor = document.createComment(`===> Civ Router Anchor ${serial++} <===`);
        this.element.appendChild(this.anchor);

        const abortController = new AbortController();
        this._revokers ??= new Set();
        this._revokers.add(abortController);

        // Decided by URL, not by history state: entries the browser creates itself (fragment
        // navigation, a hash typed in the address bar) carry no router state but still need a view.
        window.addEventListener('popstate', (ev) => {
            const targetUrl = new URL(window.location.href);
            const from = this.currentUrl;
            // Same pathname and search as the view shown: at most an anchor moved, the browser scrolls.
            if (from && this.isSameView(targetUrl, from)) {
                return;
            }
            if (!this.matchUrl(targetUrl)) {
                return;
            }
            this.gotoPath(targetUrl, {
                overrideTransition: !ev.hasUAVisualTransition,
                state: 'ignore',
            });
        }, { signal: abortController.signal });
        document.addEventListener('click', (ev) => {
            const url = this.resolveLinkClick(ev);
            if (!url) {
                return;
            }
            ev.preventDefault();
            this.gotoPath(url);
        }, { signal: abortController.signal });

        setImmediate(() => {
            this.gotoPath(window.location.href, {
                overrideTransition: false,
                state: 'replace',
            });
        });
    }

    protected resolveLinkClick(ev: MouseEvent): URL | undefined {
        if (ev.defaultPrevented) return undefined;
        // don't redirect on right or middle click
        if (ev.button !== undefined && ev.button !== 0) return undefined;
        // don't redirect with control keys
        if (ev.metaKey || ev.altKey || ev.ctrlKey || ev.shiftKey) return undefined;

        // The nearest link around the click target. composedPath() sees through shadow roots, where
        // ev.target, as seen from the document, is the shadow host.
        let anchor: Element | undefined;
        for (const node of ev.composedPath()) {
            if (node instanceof Element && node.localName === 'a' && (node.hasAttribute('href') || node.hasAttributeNS(XLINK_NS, 'href'))) {
                anchor = node;
                break;
            }
        }
        if (!anchor) return undefined;

        const linkTarget = anchor.getAttribute('target');
        if (linkTarget && linkTarget.toLowerCase() !== '_self') return undefined;
        if (anchor.hasAttribute('download')) return undefined;
        if ((anchor.getAttribute('rel') || '').toLowerCase().split(/\s+/).includes('external')) return undefined;

        const rawHref = anchor.getAttribute('href') ?? anchor.getAttributeNS(XLINK_NS, 'href') ?? '';
        let url: URL;
        try {
            url = new URL(rawHref, document.baseURI);
        } catch {
            return undefined;
        }
        if (url.origin !== window.location.origin) return undefined;
        // An anchor within the current page: the browser scrolls, nothing to route.
        if (this.isInPageJump(url, new URL(window.location.href))) return undefined;
        // Same origin, but not one of ours (a file, a server-rendered page): let the browser load it.
        if (!this.matchUrl(url)) return undefined;

        return url;
    }

    protected matchUrl(url: URL): [RouteDefinition, Record<string, unknown>] | undefined {
        this._register();
        const [matched] = this.trieRouter.match(url.pathname);

        return matched;
    }

    protected isSameView(a: URL, b: URL) {
        return a.pathname === b.pathname && a.search === b.search;
    }

    protected isInPageJump(url: URL, from: URL) {
        // `hash` is '' both for no fragment and for an empty one (`#`); only `href` keeps the `#`.
        const hasFragment = url.hash !== '' || url.href.endsWith('#');

        return hasFragment && this.isSameView(url, from);
    }

    rebuildRoutes() {
        const strictTrailingSlash = this.trieRouter.strictTrailingSlash;
        this.trieRouter = new TrieRouter();
        this.trieRouter.strictTrailingSlash = strictTrailingSlash;
        this._routesRegistered = false;
        this._register();
    }

    private _routesRegistered = false;
    private _register() {
        if (this._routesRegistered || !this.routes) {
            return;
        }
        this._routesRegistered = true;
        for (const route of this.routes) {
            if (route.path) {
                this.trieRouter.register(route.path, route);
            }
        }
    }

    protected prepareGoto(target: {
        path?: string | URL;
        name?: string;
        routeParams?: Record<string, unknown>;
    }) {
        let route: RouteDefinition;
        let routeParams: Record<string, unknown>;
        let searchParams: URLSearchParams | undefined;
        let targetUrl: URL | undefined;
        if (target.path) {
            const path = target.path;
            targetUrl = typeof path === 'string' ? new URL(path, window.location.href) : path;
            if (targetUrl.origin !== window.location.origin) {
                throw new Error(`Cannot navigate to a different origin: ${targetUrl.origin}`);
            }
            const matchedRoute = this.matchUrl(targetUrl);
            if (!matchedRoute) {
                throw new Error(`No route matched for path: ${targetUrl.pathname}`);
            }
            searchParams = targetUrl.searchParams;
            [route, routeParams] = matchedRoute;
        } else if (target.name) {
            const matchedRoute = this.routes.find((r) => r.name === target.name);
            if (!matchedRoute) {
                throw new Error(`No route matched for name: ${target.name}`);
            }
            route = matchedRoute;
            routeParams = target.routeParams || {};
        } else {
            throw new Error('Either path or name must be provided to navigate');
        }


        const previousCurrent = this.current;

        this.current = {
            route,
            searchParams,
            routeParams,
        };
        if (targetUrl) {
            this.currentUrl = targetUrl;
        }

        const renderComp = async (component: ComponentType) => {
            if (isCivComponent(component)) {
                this.current!.component = component;
            } else if (isCivComponent((component as typeof CivComponent).prototype) || component === CivComponent) {
                this.current!.component = this._constructComponent(component as typeof CivComponent);
            } else {
                throw new Error(`Invalid component type for route: ${typeof component}`);
            }

            const rest = [];
            if (previousCurrent?.component) {
                rest.push(previousCurrent.component.element);
            }
            const task: NodeGroupToggleTask = {
                type: DomConstructionTaskType.GROUP_TOGGLE,
                anchor: this.anchor,
                chosen: this.current!.component.element,
                rest,
            };
            this._setConstruction(task, task);
            this._digestTasks();

            return new Promise<void>((resolve, _reject) => {
                window.addEventListener('tick', () => {
                    resolve();
                }, { once: true });
            });
        };

        let loadProcedure: () => Promise<CivComponent | typeof CivComponent> = () => Promise.resolve(route.component as CivComponent | typeof CivComponent);

        if (typeof route.component === 'function' && !isCivComponent((route.component as typeof CivComponent).prototype)) {
            loadProcedure = () => {
                return (route.component as CustomRouteFunction).call(this, this.current!);
            };
        } else if (typeof route.component === 'string') {
            loadProcedure = async () => {
                const result = (await import(route.component as string)).default;

                if (typeof result === 'function' && !isCivComponent((result as typeof CivComponent).prototype)) {
                    return (result as CustomRouteFunction).call(this, this.current!);
                }

                return result;
            };
        }

        return {
            targetUrl,
            renderComp,
            loadProcedure,
            previousCurrent,
        };
    }

    async gotoPath(path: string | URL, options: {
        overrideTransition?: boolean,
        state?: 'push' | 'replace' | 'ignore'
    } = {}) {
        const { overrideTransition, state = 'push' } = options;
        const { targetUrl, renderComp, loadProcedure } = this.prepareGoto({ path });
        const transition = overrideTransition ?? this.current!.route.transition;

        if ('startViewTransition' in document && transition !== false) {
            return new Promise((resolve, reject) => {
                document.startViewTransition(async () => {
                    try {
                        const component = await loadProcedure();

                        await renderComp(component);
                        if (state === 'push') {
                            history.pushState({
                                __type: 'routerState',
                                path: this.current!.route.path,
                            }, '', targetUrl);
                        } else if (state === 'replace') {
                            history.replaceState({
                                __type: 'routerState',
                                path: this.current!.route.path,
                            }, '', targetUrl);
                        }
                        resolve(this.current);
                    } catch (err) {
                        reject(err);
                    }
                });
            });
        }

        const component = await loadProcedure();

        await renderComp(component);
        if (state === 'push') {
            history.pushState({
                __type: 'routerState',
                path: this.current!.route.path,
            }, '', targetUrl);
        } else if (state === 'replace') {
            history.replaceState({
                __type: 'routerState',
                path: this.current!.route.path,
            }, '', targetUrl);
        }
        return this.current;
    }

    async gotoName(name: string, params?: Record<string, unknown>, options: {
        overrideTransition?: boolean,
        state?: 'push' | 'replace' | 'ignore'
    } = {}) {
        const { overrideTransition, state = 'push' } = options;
        const { targetUrl, renderComp, loadProcedure } = this.prepareGoto({
            name,
            routeParams: params,
        });
        const transition = overrideTransition ?? this.current!.route.transition;

        if ('startViewTransition' in document && transition !== false) {
            return new Promise((resolve, reject) => {
                document.startViewTransition(async () => {
                    try {
                        const component = await loadProcedure();

                        await renderComp(component);
                        if (state === 'push') {
                            history.pushState({
                                __type: 'routerState',
                                name,
                            }, '', targetUrl);
                        } else if (state === 'replace') {
                            history.replaceState({
                                __type: 'routerState',
                                name,
                            }, '', targetUrl);
                        }
                        resolve(this.current);
                    } catch (err) {
                        reject(err);
                    }
                });
            });
        }

        const component = await loadProcedure();

        await renderComp(component);
        if (state === 'push') {
            history.pushState({
                __type: 'routerState',
                name,
            }, '', targetUrl);
        } else if (state === 'replace') {
            history.replaceState({
                __type: 'routerState',
                name,
            }, '', targetUrl);
        }
        return this.current;
    }


}
