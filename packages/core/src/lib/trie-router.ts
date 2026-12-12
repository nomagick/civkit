import { perNextTick } from '../decorators/per-tick';
import { TrieNode } from '../utils/trie';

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

    root = new TrieNode<RouteKey, RouteVec<D>>('', {});

    register(inputRoute: string | RouteKey[], data: D) {
        const route = typeof inputRoute === 'string' ? this.stringToArrayRoute(inputRoute) : inputRoute;
        const node = this.root.insert(...route);
        node.payload ??= {};
        node.payload.data ??= [];
        node.payload.data.push(data);

        this.fillRouteVecRoutine();

        return node;
    }

    @perNextTick()
    fillRouteVecRoutine() {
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
            const altNode = node.parent?.seek('')?.[0];
            const tgt = altNode?.insert(node.key);
            if (tgt) {
                tgt.payload = node.payload;
            }
        }
    }

    protected stringToArrayRoute(route: string): RouteKey[] {
        const orig = route.split(this.delimiter);

        // A missing leading delimiter is implied: 'a/b' and 'a' route like '/a/b' and '/a'.
        return orig[0] === '' ? orig : ['', ...orig];
    }

    match(
        inputRoute: string | RouteKey[],
        inputPtr: TrieNode<RouteKey, RouteVec<D>> = this.root,
        props: Record<string, unknown> = {}
    ): [D, Record<string, unknown>][] {
        const route = typeof inputRoute === 'string' ? this.stringToArrayRoute(inputRoute) : inputRoute;
        const ptr: TrieNode<RouteKey, RouteVec<D>> = inputPtr;
        const stack = route;

        if (stack.length === 0) {
            return ptr.payload?.data ? ptr.payload?.data.map((x) => [x, props]) : [];
        }

        // Static segments take priority; params and rests are tried only when the static branch has no match.
        const staticChild = ptr.children.get(stack[0]);
        if (staticChild) {
            const staticMatches = this.match(stack.slice(1), staticChild, props);
            if (staticMatches.length) {
                return staticMatches;
            }
        }

        const nextSteps: Array<[TrieNode<RouteKey, RouteVec<D>>, Record<string, unknown>]> = [];
        const matchRests: Array<[D, Record<string, unknown>]> = [];

        for (const v of ptr.children.values()) {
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
