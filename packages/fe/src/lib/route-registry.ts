import 'reflect-metadata';
import { CoercionError, inputSingle, isCoercibleClass, __patchPropOptionsEnumToSet, type PropOptions } from '@civkit/core/coercible';
import { ApplicationError, ParamValidationError } from './errors.ts';
import { EventEmitter } from '@civkit/core/event-emitter';
import { NATIVE_CLASS_PROTOTYPES } from '@civkit/core/lang';
import { perNextTick } from '@civkit/core/decorators/per-tick';
import { TrieRouter } from '@civkit/core/trie-router';

export const ROUTE_REFLECT = Symbol('RouteReflect');

export const PICK_ROUTE_PARAM_DECORATION_META_KEY = 'PickRouteParam';

/** A route's component class. Abstract ones are taken too: the registry constructs with `Reflect.construct`. */
export type RouteComponentClass<T extends object = object> = abstract new (...args: any[]) => T;

/** `RPCOptions` of `@civkit/rpc`, with `path` for `name`, plus `catch`; less the result and HTTP options. */
export interface RouteOptions {
    /** `::rest` takes the rest of the path, for a component holding a router of its own. */
    path: string | string[];
    name?: string | string[];
    desc?: string;
    markdown?: string;
    deprecated?: boolean;
    tags?: string[];
    /** Makes this a catch route for these classes: `Error` for any error, `Object` for anything thrown. */
    catch?: Function | Function[];
    /** Off: the route is put on screen without a view transition. */
    transition?: boolean;
    /** Parameters given to the component as if from the URL, over the path's and the query's of the same name. */
    params?: { [k: string]: unknown; };
    ext?: { [k: string]: any; };

    [k: string]: any;
}

export interface RouteRegistration extends RouteOptions {
    component?: RouteComponentClass;
    load?: () => Promise<RouteComponentClass | { default: RouteComponentClass; }>;
}

export interface RegisteredRoute extends RouteRegistration {
    paths: string[];
    catches: Function[];
}

type ParamOption = PropOptions<unknown> | PropOptions<unknown>[] | undefined;

export interface RouteMatch {
    definition: RegisteredRoute;
    path: string;
    params: Record<string, string>;
}

export interface RouteCall {
    query?: URLSearchParams;
    reflection?: unknown;
    /** A lazy route is not constructed once this is aborted. */
    signal?: AbortSignal;
}

/** Emits `register` on the next tick after routes are registered, at any time, so routers try them on their URL. */
export class RouteRegistry extends EventEmitter {
    definitions: RegisteredRoute[] = [];

    protected trie = new TrieRouter<{ definition: RegisteredRoute; path: string; implicit?: boolean; }>();
    protected paths = new Set<string>();
    protected paramOptions = new WeakMap<Function, ParamOption[]>();
    protected loading = new WeakMap<RegisteredRoute, Promise<void>>();
    protected loaded = new WeakMap<RegisteredRoute, Awaited<ReturnType<NonNullable<RouteRegistration['load']>>>>();

    register(registration: RouteRegistration): RegisteredRoute {
        const paths = [registration.path].flat().filter((x) => typeof x === 'string')
            .map((x) => (x.startsWith('/') ? x : `/${x}`));
        if (!paths.length) {
            throw new Error(`A route needs a path.`);
        }
        if (!registration.component === !registration.load) {
            throw new Error(`The route at ${paths[0]} needs either a component class or a load() for one.`);
        }
        for (const path of paths) {
            if (this.paths.has(path)) {
                throw new Error(`Duplicated route: ${path}`);
            }
        }
        const catches = [registration.catch ?? []].flat();
        const definition: RegisteredRoute = { ...registration, paths, catches };
        for (const path of paths) {
            this.paths.add(path);
            this.trie.register(path, { definition, path });
            // `/admin/::rest` also matches `/admin`.
            const restIdx = path.lastIndexOf('/::');
            if (restIdx >= 0 && !path.includes('/', restIdx + 1)) {
                this.trie.register(path.slice(0, restIdx) || '/', { definition, path, implicit: true });
            }
        }
        this.definitions.push(definition);
        this.announce();

        return definition;
    }

    /** Once per tick, however many routes it registered. */
    @perNextTick
    protected announce() {
        this.emit('register');
    }

    /** Off: `/a` and `/a/` match alike, tried without the trailing slash first. On by default. */
    get strictTrailingSlash() {
        return this.trie.strictTrailingSlash;
    }

    set strictTrailingSlash(strict: boolean) {
        this.trie.strictTrailingSlash = strict;
    }

    match(path: string): RouteMatch | undefined {
        const results = this.trie.match(path);
        const found = results.find(([x]) => !x.implicit) ?? results[0];
        if (!found) {
            return undefined;
        }
        const [{ definition, path: pattern }, params] = found;

        return { definition, path: pattern, params };
    }

    /** The catch route for the closest class of `err`; `Object` matches anything, last. */
    catcherOf(err: unknown): RegisteredRoute | undefined {
        const protos: unknown[] = [];
        if ((typeof err === 'object' && err !== null) || typeof err === 'function') {
            for (let proto = Object.getPrototypeOf(err); proto; proto = Object.getPrototypeOf(proto)) {
                protos.push(proto);
            }
        }
        let best: RegisteredRoute | undefined;
        let bestDistance = Infinity;
        for (const definition of this.definitions) {
            for (const cls of definition.catches) {
                let distance = protos.indexOf(cls.prototype);
                if (distance < 0 && cls === Object) {
                    distance = Number.MAX_SAFE_INTEGER;
                }
                if (distance >= 0 && distance < bestDistance) {
                    best = definition;
                    bestDistance = distance;
                }
            }
        }

        return best;
    }

    /** A promise only while a lazy route's module loads for the first time. */
    construct<T extends object = object>(match: RouteMatch, call: RouteCall = {}): T | Promise<T> {
        const definition = match.definition;
        if (definition.component || this.loaded.has(definition)) {
            return this._construct<T>(match, call);
        }
        let loading = this.loading.get(definition);
        if (!loading) {
            loading = definition.load!().then((loaded) => {
                this.loaded.set(definition, loaded);
            });
            loading.catch(() => this.loading.delete(definition));
            this.loading.set(definition, loading);
        }

        return loading.then(() => this._construct<T>(match, call));
    }

    protected _construct<T extends object = object>(match: RouteMatch, call: RouteCall = {}): T {
        if (call.signal?.aborted) {
            throw call.signal.reason;
        }
        const definition = match.definition;
        const loaded = this.loaded.get(definition);
        const cls = (definition.component ?? (typeof loaded === 'function' ? loaded : loaded?.default)) as
            RouteComponentClass<T> | undefined;
        if (typeof cls !== 'function') {
            throw new Error(`The route at ${match.path} loaded no component class.`);
        }

        return this._instantiate(cls, this.argsOf(cls, match, call));
    }

    protected _instantiate<T extends object>(cls: RouteComponentClass<T>, args: unknown[]): T {
        return Reflect.construct(cls, args);
    }

    /** The arguments the constructor of `cls` takes for `match` and `call`, by its parameter decorators. */
    argsOf(cls: Function, match: RouteMatch, call: RouteCall = {}): unknown[] {
        let paramOptions = this.paramOptions.get(cls);
        if (!paramOptions) {
            // A subclass without a constructor of its own inherits its parent's.
            let owner: object = cls;
            while (owner !== Function.prototype && !Reflect.hasOwnMetadata('design:paramtypes', owner)) {
                owner = Object.getPrototypeOf(owner);
            }
            const paramTypes: unknown[] = Reflect.getOwnMetadata('design:paramtypes', owner) ?? [];
            const paramPickerConf: ParamOption[] = Reflect.getOwnMetadata(PICK_ROUTE_PARAM_DECORATION_META_KEY, owner) ?? [];
            paramOptions = [];
            for (const [i, t] of paramTypes.entries()) {
                const propOps = paramPickerConf[i];
                if (Array.isArray(propOps)) {
                    paramOptions[i] = propOps.map((x) => ({ type: t, ...x }));
                } else if (propOps) {
                    paramOptions[i] = { type: t, ...propOps };
                } else if (isCoercibleClass(t)) {
                    paramOptions[i] = { type: t };
                }
            }
            this.paramOptions.set(cls, paramOptions);
        }

        const input: Record<string | symbol, unknown> = {};
        for (const [k, v] of call.query ?? []) {
            const prev = input[k];
            input[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
        }
        Object.assign(input, match.params, match.definition.params);
        input[ROUTE_REFLECT] = call.reflection;
        const args: unknown[] = [];
        try {
            for (const paramOption of paramOptions) {
                let r;
                for (const x of Array.isArray(paramOption) ? paramOption : paramOption ? [paramOption] : []) {
                    let cur;
                    try {
                        cur = inputSingle('Input', input, x.path, x);
                    } catch (err) {
                        if (x.required === false) {
                            continue;
                        }
                        throw err;
                    }
                    if (cur !== undefined) {
                        r = cur;
                    }
                }
                args.push(r);
            }
        } catch (err) {
            if (err instanceof ApplicationError) {
                throw err;
            }
            if (err instanceof CoercionError) {
                throw new ParamValidationError({
                    ...err,
                    readableMessage: (err.cause as any)?.message || err.reason,
                });
            }

            throw err;
        }

        return args;
    }

    Route(path: string | string[] | RouteOptions, options: Partial<RouteOptions> = {}) {
        const conf: RouteOptions = (typeof path === 'string' || Array.isArray(path)) ? { ...options, path } : { ...options, ...path };

        return <C extends RouteComponentClass>(tgt: C) => {
            if (typeof tgt !== 'function') {
                throw new Error(`@Route() is for component classes.`);
            }
            this.register({ ...conf, component: tgt });
        };
    }

    Param<T>(path?: string | symbol | PropOptions<T>, conf?: PropOptions<T>) {
        if (typeof path === 'string' || typeof path === 'symbol') {
            conf = { ...conf, path };
        } else if (typeof path === 'object') {
            conf = { ...path };
        } else {
            conf = { ...conf };
        }
        const PickCtxParamDecorator = (tgt: object, methodName: string | symbol | undefined, paramIdx: number) => {
            if (methodName !== undefined || typeof tgt !== 'function') {
                throw new Error(`Route parameter decorators are for a route component's constructor parameters.`);
            }
            const designType = (Reflect.getMetadata('design:paramtypes', tgt) || [])[paramIdx];
            if (!conf.type) {
                conf.type = designType;
            }
            // Parameter names are not read from source, which bundles minify.
            const t = conf.type as unknown;
            const plainType = typeof t !== 'function' || t === Object || NATIVE_CLASS_PROTOTYPES.has(t.prototype);
            if (conf.path === undefined && !conf.arrayOf && !conf.dictOf && plainType) {
                throw new Error(`@Param() on parameter ${paramIdx} of ${tgt.name}'s constructor needs a name, e.g. @Param('slug').`);
            }
            let paramConf: ParamOption[] | undefined = Reflect.getOwnMetadata(PICK_ROUTE_PARAM_DECORATION_META_KEY, tgt);
            if (!paramConf) {
                paramConf = [];
                Reflect.defineMetadata(PICK_ROUTE_PARAM_DECORATION_META_KEY, paramConf, tgt);
            }
            const patched = __patchPropOptionsEnumToSet(conf, designType) as PropOptions<unknown>;
            const cur = paramConf[paramIdx];
            if (Array.isArray(cur)) {
                cur.push(patched);
            } else if (cur) {
                paramConf[paramIdx] = [cur, patched];
            } else {
                paramConf[paramIdx] = patched;
            }
        };

        return PickCtxParamDecorator;
    }

    decorators() {
        const Route = this.Route.bind(this);
        const Param = this.Param.bind(this);
        const RouteReflect = (...args: any[]) => Param(ROUTE_REFLECT, ...args);

        return { Route, Param, RouteReflect };
    }
}
