import { perNextTick } from './tick.ts';
import { TrieNode } from './trie.ts';

export type RouteKey = `:${string}` | `::${string}` | string;

interface RouteVec<D = unknown> {

    matchAnyAsProp?: string;
    matchRest?: boolean;

    data?: D[];

}

function safeDecodeURIComponent(input: string) {
    try {
        return decodeURIComponent(input);
    } catch (err) {
        return input;
    }
}

export class TrieRouter<D = unknown> {

    delimiter = '/';

    /** Off: `/a` and `/a/` match alike, tried without the trailing slash first. */
    strictTrailingSlash = true;

    root = new TrieNode<RouteKey, RouteVec<D>>('', {});

    /** Set by register(), cleared once `:param` / `::rest` nodes are prepared for matching. */
    protected _routeVecsDirty = false;

    register(inputRoute: string | RouteKey[], data: D) {
        const route = typeof inputRoute === 'string' ? this.stringToArrayRoute(inputRoute) : inputRoute;
        const node = this.root.insert(...route);
        node.payload ??= {};
        node.payload.data ??= [];
        node.payload.data.push(data);

        this._routeVecsDirty = true;
        this.fillRouteVecRoutine();

        return node;
    }

    // Batches the preparation after a run of register() calls. match() also prepares on demand,
    // so a route registered in the current tick matches right away.
    @perNextTick
    fillRouteVecRoutine() {
        if (this._routeVecsDirty) {
            this._fillRouteVecs();
        }
    }

    protected _fillRouteVecs() {
        this._routeVecsDirty = false;
        const matchAnyNodes = [];
        for (const node of this.root.traverse()) {
            const key = node.key;
            node.payload ??= {};
            const data = node.payload as RouteVec<D>;
            if (key.startsWith('::')) {
                data.matchAnyAsProp = key.slice(2);
                data.matchRest = true;
                matchAnyNodes.push(node);
            } else if (key.startsWith(':')) {
                data.matchAnyAsProp = key.slice(1);
                matchAnyNodes.push(node);
            }
        }
        for (const node of matchAnyNodes) {
            const { found, ptr } = node.parent?.seek('') || {};
            if (found) {
                const tgt = ptr?.insert(node.key);
                if (tgt) {
                    tgt.payload = node.payload;
                }
            }
        }
    }

    protected stringToArrayRoute(route: string): RouteKey[] {
        const orig = route.split(this.delimiter);

        if (orig.length <= 1) {
            return orig;
        }

        const head = orig[0];
        const last = orig[orig.length - 1];
        const middle = orig.slice(1, orig.length - 1);

        if (head === '') {
            return [head, ...middle, last];
        }

        return ['', head, ...middle, last];
    }

    match(
        inputRoute: string | RouteKey[],
        inputPtr: TrieNode<RouteKey, RouteVec<D>> = this.root,
        props: Record<string, string> = {}
    ): [D, Record<string, string>][] {
        if (this._routeVecsDirty) {
            this._fillRouteVecs();
        }
        // Without the slash first: `/a/` is `/a`, not `/a/:param` with an empty param.
        if (!this.strictTrailingSlash && typeof inputRoute === 'string' && inputRoute !== this.delimiter) {
            const bare = inputRoute.endsWith(this.delimiter) ? inputRoute.slice(0, -this.delimiter.length) : inputRoute;
            const found = this.match(this.stringToArrayRoute(bare), inputPtr, props);
            if (found.length) {
                return found;
            }

            return this.match(this.stringToArrayRoute(`${bare}${this.delimiter}`), inputPtr, props);
        }
        const route = typeof inputRoute === 'string' ? this.stringToArrayRoute(inputRoute) : inputRoute;
        const ptr: TrieNode<RouteKey, RouteVec<D>> = inputPtr;
        const stack = route;

        if (stack.length === 0) {
            return ptr.payload?.data ? ptr.payload?.data.map((x) => [x, props]) : [];
        }

        // Static segments take priority; params and rests are tried only when the static branch has no match.
        const staticChild = ptr.children?.get(stack[0]);
        if (staticChild) {
            const staticMatches = this.match(stack.slice(1), staticChild, props);
            if (staticMatches.length) {
                return staticMatches;
            }
        }

        const nextSteps: Array<[TrieNode<RouteKey, RouteVec<D>>, Record<string, string>]> = [];
        const matchRests: Array<[D, Record<string, string>]> = [];

        for (const v of ptr.children?.values() || []) {
            if (!v.payload?.matchAnyAsProp) {
                continue;
            }
            if (v.payload?.matchRest) {
                if (v.payload?.data) {
                    const nextProps = { ...props, [v.payload.matchAnyAsProp]: safeDecodeURIComponent(stack.join(this.delimiter)) };
                    for (const x of v.payload.data) {
                        matchRests.push([x, nextProps]);
                    }
                }

                continue;
            }

            nextSteps.push([v, { ...props, [v.payload.matchAnyAsProp]: safeDecodeURIComponent(stack[0]) }]);
        }

        return nextSteps.flatMap(([node, props]) => this.match(stack.slice(1), node, props)).concat(matchRests);
    }


}
