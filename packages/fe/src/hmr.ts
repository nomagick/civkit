/**
 * Hot module replacement of components, for dev builds: `@civkit/fe-rsbuild` imports it into each
 * module it compiles.
 *
 * Importing it merges `HotComponent` into `CivComponent`, so it has to be imported before any
 * component is made, or any class made by `CivComponent.customElement()`.
 */
import { CIV_SCOPED_SHEET_CACHE, CivComponent, elementToComponentMap, isCivComponent, placeHolderElementToRealElementMap } from "./civ-component.ts";
import { CivRouter } from "./civ-router.ts";
import { RegistryRouter, type RouteEntry } from "./civ-registry-router.ts";
import { ComponentRenderTask, DomMaintenanceTaskType, NodeGroupToggleTask } from "./dom.ts";
import { REACTIVE_TEMPLATE_DOM, REACTIVE_TEMPLATE_IDENTIFIER, REACTIVE_TEMPLATE_SHEET, identify, templateSourcesOf } from "./lib/dom-template.ts";
import { mixin } from "@civkit/core/lang";
import { RouteRegistry, type RouteComponentClass } from "./lib/route-registry.ts";
import { resetRunOnce } from "@civkit/core/decorators/once";
import { unwrap } from "./lib/reactive-kit.ts";
import { REACTIVE_CFG, REACTIVE_KIT } from "./lib/reactive.ts";
import { TrieNode } from "@civkit/core/trie";
import { componentFlagClass } from "./protocol.ts";

type ComponentClass = typeof CivComponent;

/** The module's hot API, as the bundler gives it (`import.meta.webpackHot`). */
export interface HotModule {
    readonly data?: Record<string, unknown>;
    accept(): void;
    dispose(callback: (data: Record<string, unknown>) => void): void;
    invalidate(): void;
}

const HOT_DATA_KEY = 'civkitComponents';

/** Static members a hot update leaves on the class: worked out from the template, or kept for good. */
const STATIC_KEPT: PropertyKey[] = [
    'prototype', 'name', 'length', 'mode', 'expressionMap', 'elemTraitsLookup', 'generatorExpressionMap',
    REACTIVE_TEMPLATE_IDENTIFIER,
];

/** The live components, in the order they were made. */
const hotInstances = new Set<WeakRef<HotComponent>>();
/** The component whose template a component was made for, and its tag's task there, by the component. */
const renderedBy = new WeakMap<CivComponent, { parent: HotComponent; task: ComponentRenderTask; }>();
/** The template slots a component's parent filled, by name ('' for the default slot), by the component. */
const filledSlotsOf = new WeakMap<CivComponent, Map<string, Element>>();
/**
 * While a component replacing another renders first, by that component: the components the one replaced
 * rendered, by class and place, to take over; and those taken over.
 */
const reusePools = new WeakMap<CivComponent, { components: TrieNode<unknown, HotComponent[]>; claimed: HotComponent[]; }>();
/** The class first loaded under an export, by each class a later run of the module made for it. */
const firstVersions = new WeakMap<ComponentClass, ComponentClass>();
/** The class whose members a first-loaded class now has, by that first-loaded class. */
const currentVersions = new WeakMap<ComponentClass, ComponentClass>();

/** `CivComponent`'s own methods, which those of `HotComponent` take the place of and call. */
const base = {
    setupReactivity: CivComponent.prototype['_setupReactivity'],
    digestTasks: CivComponent.prototype['_digestTasks'],
    replaceElement: CivComponent.prototype.replaceElement,
};

/**
 * Makes an instance of `cls` with the constructor of its latest version, which a class keeps from its
 * first run: the instance is still one of `cls`, the class the app refers to.
 */
function constructLatest<T extends object>(cls: RouteComponentClass<T>, args: unknown[]): T {
    return Reflect.construct(currentVersions.get(cls as never) ?? cls, args, cls);
}

/**
 * What hot module replacement adds to `CivComponent`, merged into it on import. Its methods are copied
 * onto `CivComponent.prototype`, so they call the methods they override through `base`, never `super`.
 */
class HotComponent extends CivComponent {

    protected override _setupReactivity() {
        base.setupReactivity.call(this);
        hotInstances.add(new WeakRef(this));
    }

    protected override _digestTasks() {
        // A component replaced shares its state with its replacement, and is not to render with it.
        if (this._signal?.aborted) {
            this._pendingTasks = [];

            return;
        }
        base.digestTasks.call(this);
    }

    override replaceElement(el: Element, relTask?: ComponentRenderTask) {
        const names = Array.from(el.querySelectorAll(':scope>[slot]:not([slot=""])'), (x) => x.getAttribute('slot')!);
        const target = base.replaceElement.call(this, el, relTask);
        if (!this.__shadowRoot) {
            // The slots `replaceElement` put the parent's content in.
            const filled = new Map<string, Element>();
            const defaultSlot = target.querySelector('slot:not([name])');
            if (defaultSlot) {
                filled.set('', defaultSlot);
            }
            for (const name of names) {
                const slot = target.querySelector(`slot[name="${name}"]`);
                if (slot) {
                    filled.set(name, slot);
                }
            }
            filledSlotsOf.set(this, filled);
        }

        return target;
    }

    protected override _constructComponent(compCls: ComponentClass, task?: ComponentRenderTask): CivComponent {
        if (!task) {
            return constructLatest(compCls, []);
        }
        const reuse = reusePools.get(this);
        let instance: CivComponent | undefined;
        if (reuse) {
            const found = reuse.components.seek(compCls, ...nsValuesOf(task.ns));
            instance = found.found ? found.payload?.shift() : undefined;
            if (instance) {
                reuse.claimed.push(instance as HotComponent);
            }
        }
        instance ??= constructLatest(compCls, []);
        renderedBy.set(instance, { parent: this, task });

        return instance;
    }

    /**
     * Makes a new instance of the class, with `args`, to take the place of this one, which is disposed:
     * the latest constructor and field initializers run, then the `@Reactive` fields the class still has
     * take their values from this one. The components it rendered are taken over by place, kept as they are.
     */
    protected _remount(args: unknown[]): HotComponent {
        // One made from a later version of the class (a module imported anew) becomes one of the first.
        const cls = firstVersions.get(this.constructor as ComponentClass) ?? this.constructor as ComponentClass;
        const oldRoot = this.element;
        const container = this.__shadowRoot ?? oldRoot;

        const components = new TrieNode<unknown, HotComponent[]>(null);
        for (const ref of hotInstances) {
            const instance = ref.deref();
            const rendered = instance && renderedBy.get(instance);
            if (rendered?.parent !== this || instance!._signal.aborted) {
                continue;
            }
            const constructor = instance!.constructor as ComponentClass;
            const node = components.insert(firstVersions.get(constructor) ?? constructor, ...nsValuesOf(rendered.task.ns));
            (node.payload ??= []).push(instance!);
        }

        // Taken out of the page, as the components are made to expect; those taken over come back.
        if (oldRoot.isConnected) {
            const leaving: unknown[] = Array.from(container.querySelectorAll(`.${componentFlagClass}`), (el) => elementToComponentMap.get(el));
            if (!(this instanceof Element)) {
                leaving.push(this);
            }
            for (const comp of leaving) {
                const disconnected = comp && Reflect.get(comp, 'disconnectedCallback');
                if (typeof disconnected === 'function') {
                    Reflect.apply(disconnected, comp, []);
                }
            }
        }
        // The filled slots hold the parent's nodes, which the parent's tasks still refer to: they are kept.
        const filledSlots = filledSlotsOf.get(this);
        for (const slot of filledSlots?.values() ?? []) {
            slot.remove();
        }
        if (!this.__shadowRoot) {
            oldRoot.replaceChildren();
        }
        // Out of what is left of the old content, for the new one to put them in place (a `*for` keeps an
        // element that has a parent elsewhere where it is).
        for (const node of components.traverse()) {
            for (const child of (node.payload as HotComponent[] | undefined) ?? []) {
                child.element.remove();
            }
        }

        const fresh = constructLatest(cls, args) as HotComponent;
        reusePools.set(fresh, { components, claimed: [] });
        const state: object = this[REACTIVE_KIT].target;
        for (const key in fresh[REACTIVE_CFG]) {
            if (Object.hasOwn(state, key)) {
                Reflect.set(fresh[REACTIVE_KIT].proxy, key, unwrap(Reflect.get(state, key) as object));
            }
        }
        const freshRoot = fresh.replaceElement(oldRoot);

        if (filledSlots?.size) {
            const freshSlots = filledSlotsOf.get(fresh) ?? new Map<string, Element>();
            // Slots in an `*if` branch are out of the tree until the branch is chosen.
            const roots: ParentNode[] = [fresh.__shadowRoot ?? freshRoot];
            for (const task of fresh._pendingTasks) {
                if (task.type !== DomMaintenanceTaskType.SUBTREE_TOGGLE) {
                    continue;
                }
                for (const pair of task.exprGroup) {
                    const name = pair[1].getAttribute('name') ?? '';
                    const filled = pair[1].tagName === 'SLOT' && filledSlots.get(name);
                    if (filled) {
                        pair[1] = filled;
                        freshSlots.set(name, filled);
                        continue;
                    }
                    roots.push(pair[1]);
                }
            }
            for (const root of roots) {
                for (const slot of root.querySelectorAll('slot')) {
                    const name = slot.getAttribute('name') ?? '';
                    const filled = filledSlots.get(name);
                    if (filled) {
                        slot.replaceWith(filled);
                        freshSlots.set(name, filled);
                    }
                }
            }
            filledSlotsOf.set(fresh, freshSlots);
        }

        // The parent's tasks for the tag: its properties and listeners go to the new component.
        const rendered = renderedBy.get(this);
        if (rendered) {
            const { parent, task } = rendered;
            renderedBy.set(fresh, rendered);
            placeHolderElementToRealElementMap.set(task.sub, freshRoot);
            for (const t of parent._placeHolderElementToTasksMap?.get(task.sub) ?? []) {
                if (t.type === DomMaintenanceTaskType.SUBTREE_TOGGLE) {
                    for (const pair of t.exprGroup) {
                        if (pair[1] === oldRoot) {
                            pair[1] = freshRoot;
                        }
                    }
                    continue;
                }
                if (!('tgt' in t)) {
                    continue;
                }
                if (t.tgt === this) {
                    Reflect.set(t, 'tgt', fresh);
                } else if (t.tgt === oldRoot) {
                    Reflect.set(t, 'tgt', freshRoot);
                } else {
                    continue;
                }
                parent._pendingTasks.push(t);
            }
            parent.flush();
        }

        fresh.flush();
        const { claimed } = reusePools.get(fresh)!;
        reusePools.delete(fresh);
        for (const child of claimed) {
            child.flush();
        }
        for (const node of components.traverse()) {
            // `traverse` gives the nodes untyped.
            for (const child of (node.payload as HotComponent[] | undefined) ?? []) {
                const doomed: object[] = [child];
                for (const el of child.element.querySelectorAll(`.${componentFlagClass}`)) {
                    doomed.push(elementToComponentMap.get(el) ?? el);
                }
                for (const x of doomed) {
                    const dispose = Reflect.get(x, Symbol.dispose);
                    if (typeof dispose === 'function') {
                        Reflect.apply(dispose, x, []);
                    }
                }
            }
        }
        this[Symbol.dispose]();

        return fresh;
    }

    /** Puts the class's current sheet in place of `staleSheet` in the shadow root. */
    protected _restyle(staleSheet?: CSSStyleSheet) {
        if (!this.__shadowRoot) {
            return;
        }
        const sheets = this.__shadowRoot.adoptedStyleSheets.filter((x) => x !== staleSheet);
        const sheet = this[REACTIVE_TEMPLATE_SHEET];
        if (sheet) {
            if (!sheet.sheet) {
                sheet.sheet = new CSSStyleSheet();
                sheet.sheet.replaceSync(sheet.text);
            }
            if (!sheets.includes(sheet.sheet)) {
                sheets.push(sheet.sheet);
            }
        }
        this.__shadowRoot.adoptedStyleSheets = sheets;
    }

    /**
     * Gives `cls` the members of `next`, a later version of it, and remounts its live instances, or
     * only restyles them when just the sheet changed. Returns why the page has to reload instead, if it does.
     */
    static replace(cls: ComponentClass, next: ComponentClass): string | undefined {
        const prev = currentVersions.get(cls) ?? cls;
        currentVersions.set(cls, next);

        const nextBase = Object.getPrototypeOf(next);
        if ((firstVersions.get(nextBase) ?? nextBase) !== Object.getPrototypeOf(cls)) {
            return `${cls.name} extends another class`;
        }
        if (JSON.stringify(Reflect.get(prev, 'observedAttributes')) !== JSON.stringify(Reflect.get(next, 'observedAttributes'))) {
            return `${cls.name} observes other attributes`;
        }
        const prevDom = prev.prototype[REACTIVE_TEMPLATE_DOM];
        const nextDom = next.prototype[REACTIVE_TEMPLATE_DOM];
        if (Boolean(prevDom) !== Boolean(nextDom) || prevDom?.isElementTemplate !== nextDom?.isElementTemplate) {
            return `${cls.name} has another kind of template`;
        }
        if (prev.prototype[REACTIVE_TEMPLATE_SHEET] && !next.prototype[REACTIVE_TEMPLATE_SHEET]) {
            return `${cls.name} has no CSS any more`;
        }
        const prevMode = cls.mode;
        const declaredMode = Object.hasOwn(next, 'mode') ? next.mode : 'auto';
        if (declaredMode !== 'auto' && declaredMode !== prevMode) {
            return `${cls.name} is rendered in another mode`;
        }

        const prevSources = templateSourcesOf(prev);
        const nextSources = templateSourcesOf(next);
        const sheetChanged = prevSources.filter(isSheet).join('\n') !== nextSources.filter(isSheet).join('\n');
        // The class's own source covers its constructor, field initializers, methods and getters.
        const classChanged = prev.toString() !== next.toString() ||
            prevSources.filter((x) => !isSheet(x)).join('\n') !== nextSources.filter((x) => !isSheet(x)).join('\n');

        const instances: HotComponent[] = [];
        for (const ref of hotInstances) {
            const instance = ref.deref();
            if (!instance) {
                hotInstances.delete(ref);
                continue;
            }
            // Or one made from a later version of the class, as a module imported anew gives it.
            const constructor = instance.constructor as ComponentClass;
            if (!instance._signal.aborted && (constructor.prototype instanceof cls || constructor === cls || firstVersions.get(constructor) === cls)) {
                instances.push(instance);
            }
        }
        if (classChanged) {
            for (const instance of instances) {
                const constructor = firstVersions.get(instance.constructor as ComponentClass) ?? instance.constructor;
                // Its constructor calls that of `cls`, which a class keeps from its first run.
                if (constructor !== cls) {
                    return `${cls.name} is in use through ${constructor.name}, which extends it`;
                }
                if (!renderedBy.has(instance) && !HotComponent._routedEntryOf(instance) && constructor.length) {
                    return `${cls.name} takes constructor arguments that neither a template nor a router gives`;
                }
            }
        }

        const staleSheet = Reflect.get(cls.prototype, REACTIVE_TEMPLATE_SHEET)?.sheet as CSSStyleSheet | undefined;
        const staleMembers = Object.getOwnPropertyDescriptors(cls.prototype);
        const staleStatics = Object.getOwnPropertyDescriptors(cls);
        // Unless the template is worked out again, the live instances keep using what was worked out from it.
        const rework = classChanged || sheetChanged;
        syncOwnProperties(cls.prototype, next.prototype, new Set(rework ? ['constructor'] : ['constructor', REACTIVE_TEMPLATE_DOM, REACTIVE_TEMPLATE_SHEET]));
        syncOwnProperties(cls, next, new Set(rework ? STATIC_KEPT : [...STATIC_KEPT, 'components']));
        // Such as the constructor's parameter types and decorators, which routers give arguments by.
        for (const key of Reflect.getOwnMetadataKeys(next)) {
            Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, next), cls);
        }
        for (const ref of hotInstances) {
            const router = ref.deref();
            if (router instanceof RegistryRouter) {
                (Reflect.get(router.registry, 'paramOptions') as WeakMap<Function, unknown>).delete(cls);
            }
        }
        if (!rework) {
            return undefined;
        }

        if (Object.hasOwn(next, 'mode')) {
            cls.mode = next.mode;
        } else {
            Reflect.deleteProperty(cls, 'mode');
        }
        if (Object.hasOwn(cls, 'components')) {
            // A child class from a module run again is replaced by the one loaded first, as everywhere else.
            const components = Object.create(Object.getPrototypeOf(cls.components));
            for (const [k, v] of Object.entries(cls.components)) {
                components[k] = firstVersions.get(v) ?? v;
            }
            cls.components = components;
        }
        resetRunOnce(cls);
        for (const key of ['expressionMap', 'elemTraitsLookup', 'generatorExpressionMap']) {
            if (Object.hasOwn(cls, key)) {
                Reflect.deleteProperty(cls, key);
            }
        }

        // The template, and the sheet scoped from it, are worked out through an instance of the class
        // itself; subclasses without their own template use what it works out. It is the same template
        // when only the sheet changed, worked out the same way, for the live instances to go on with.
        const own = instances.find((x): boolean => x.constructor === cls);
        if (own) {
            own._digestTemplateMagicExpressions(cls.mode);
            if (cls.mode !== prevMode) {
                return `${cls.name} is rendered in another mode`;
            }
        } else if (instances.some((x) => !Object.hasOwn(x.constructor.prototype, REACTIVE_TEMPLATE_DOM))) {
            return `${cls.name} is only used through subclasses that inherit its template`;
        }

        if (!classChanged) {
            for (const instance of instances) {
                instance._restyle(staleSheet);
            }

            return undefined;
        }
        // The instances to replace keep the members and static members they had: their own code takes them
        // down, and until then a parent remounted may keep them rendering with what was worked out for them.
        const { prototype: _prototype, ...statics } = staleStatics;
        const staleClass = Object.defineProperties(function () { }, statics) as unknown as ComponentClass;
        Object.setPrototypeOf(staleClass, Object.getPrototypeOf(cls));
        const stalePrototype = Object.create(Object.getPrototypeOf(cls.prototype), staleMembers);
        Object.defineProperty(stalePrototype, 'constructor', { value: staleClass, writable: true, configurable: true });
        Object.defineProperty(staleClass, 'prototype', { value: stalePrototype });
        firstVersions.set(staleClass, cls);
        for (const instance of instances) {
            if (instance.constructor === cls) {
                Object.setPrototypeOf(instance, stalePrototype);
            }
        }
        // Parents come first, being made first: the children a parent takes over are remounted after it.
        for (const instance of instances) {
            if (instance._signal.aborted) {
                continue;
            }
            const routed = HotComponent._routedEntryOf(instance);
            if (!routed) {
                instance._remount([]);
                continue;
            }
            if (routed.router instanceof CivRouter) {
                routed.entry.component = instance._remount([]);
                continue;
            }
            // The arguments a registry router gives the constructor, for the same URL.
            const entry = routed.entry as RouteEntry;
            const args = routed.router.registry.argsOf(instance.constructor, entry.match, {
                query: entry.reflection.url.searchParams,
                reflection: entry.reflection,
            });
            const oldRoot = instance.element;
            entry.component = instance._remount(args);
            const outlet = Reflect.get(routed.router, 'outlet') as NodeGroupToggleTask;
            if (outlet.chosen === oldRoot) {
                outlet.chosen = entry.component.element;
            }
        }
        // Instances of the version before, which a module run again made, were remounted as ones of `cls`,
        // which keeps its identifier: the sheet scoped for the identifier of that version goes, if unused.
        const staleIdentifier = identify(prev);
        const scopedSheet = CIV_SCOPED_SHEET_CACHE.get(staleIdentifier);
        if (prev !== cls && scopedSheet) {
            let inUse = false;
            for (const ref of hotInstances) {
                const instance = ref.deref();
                if (instance && !instance._signal.aborted && identify(instance.constructor as ComponentClass) === staleIdentifier) {
                    inUse = true;
                    break;
                }
            }
            if (!inUse) {
                CIV_SCOPED_SHEET_CACHE.delete(staleIdentifier);
                document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== scopedSheet);
            }
        }

        return undefined;
    }

    /** The live router showing or keeping `instance`, and its entry for it. */
    protected static _routedEntryOf(instance: CivComponent):
        { router: RegistryRouter; entry: RouteEntry; } | { router: CivRouter; entry: NonNullable<CivRouter['current']>; } | undefined {
        for (const ref of hotInstances) {
            const router = ref.deref();
            if (router instanceof RegistryRouter) {
                const entries: (RouteEntry | undefined)[] = [router.current, Reflect.get(router, 'shown'), ...router.inventory.values()];
                const entry = entries.find((x) => x?.component === instance);
                if (entry) {
                    return { router, entry };
                }
            } else if (router instanceof CivRouter && router.current?.component === instance) {
                return { router, entry: router.current };
            }
        }

        return undefined;
    }
}

/** What hot module replacement changes in `RouteRegistry`, merged into it on import. */
class HotRouteRegistry extends RouteRegistry {
    protected override _instantiate<T extends object>(cls: RouteComponentClass<T>, args: unknown[]): T {
        return constructLatest(cls, args);
    }
}

CivComponent.hmr = true;
mixin(CivComponent.prototype, HotComponent.prototype);
mixin(RouteRegistry.prototype, HotRouteRegistry.prototype);

/**
 * Accepts the hot updates of a module whose exports are all component classes. The classes a later
 * run of the module makes are not used: their members go to the classes first loaded, which the
 * rest of the app (parents, routes, the custom element registry) refers to, and the live instances
 * are remounted with them. A module exporting anything else is left alone, so its update goes on
 * to the modules importing it.
 */
export function acceptHotModule(hot: HotModule, moduleExports: Record<string, unknown>) {
    const exported = Object.entries(moduleExports);
    if (!exported.length || !exported.every(([, x]) => isComponentClass(x))) {
        return;
    }
    const previous = hot.data?.[HOT_DATA_KEY] as Map<string, ComponentClass> | undefined;
    const firsts = new Map<string, ComponentClass>();
    let reloadReason: string | undefined;
    for (const [name, cls] of exported as [string, ComponentClass][]) {
        const first = previous?.get(name);
        if (!first || first === cls) {
            firsts.set(name, cls);
            continue;
        }
        firstVersions.set(cls, first);
        firsts.set(name, first);
        try {
            reloadReason ??= HotComponent.replace(first, cls);
        } catch (err) {
            console.error(`[civ-fe] Hot update of ${name} failed.`, err);
            reloadReason ??= 'its hot update failed';
        }
    }
    hot.dispose((data) => {
        data[HOT_DATA_KEY] = firsts;
    });
    hot.accept();
    if (reloadReason) {
        console.warn(`[civ-fe] ${reloadReason}: the update needs a full reload.`);
        hot.invalidate();
    }
}

/** Whether a template source (`templateSourcesOf`) is a sheet's. */
function isSheet(source: string) {
    return source.startsWith('css:') || source.startsWith('global-css:');
}

function isComponentClass(x: unknown): x is ComponentClass {
    return typeof x === 'function' && !!x.prototype && isCivComponent(x.prototype);
}

/**
 * The values of a template's namespace, outermost first: for a tag in a `*for`, its items, which tell
 * apart the components of one tag. Proxies are unwrapped, as each component has its own.
 */
function nsValuesOf(ns: Record<string, unknown> | undefined): unknown[] {
    const values: unknown[] = [];
    for (let level: object | null | undefined = ns; level && level !== Object.prototype; level = Object.getPrototypeOf(level)) {
        values.unshift(...Object.values(level).map((x) => (x && typeof x === 'object') ? unwrap(x) : x));
    }

    return values;
}

/** Makes the own properties of `target` those of `source`, but for the keys in `kept`. */
function syncOwnProperties(target: object, source: object, kept: Set<PropertyKey>) {
    for (const key of Reflect.ownKeys(target)) {
        if (!kept.has(key) && !Object.hasOwn(source, key)) {
            Reflect.deleteProperty(target, key);
        }
    }
    for (const key of Reflect.ownKeys(source)) {
        if (!kept.has(key)) {
            Object.defineProperty(target, key, Object.getOwnPropertyDescriptor(source, key)!);
        }
    }
}
