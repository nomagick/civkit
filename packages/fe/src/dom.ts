import type { EventHandlerTrait, Traits } from "./protocol.ts";
import type { CivComponent } from "./civ-component.ts";

export enum DomMaintenanceTaskType {
    ATTR_SYNC = 'attrSync',
    PROP_SYNC = 'propSync',
    /** A property of the element itself, even where a child component replaces it (`:class`, `:style`). */
    ELEMENT_PROP_SYNC = 'elementPropSync',
    MODEL_SYNC = 'modelSync',
    TPL_SYNC = 'tplSync',
    EVENT_BRIDGE = 'eventBridge',
    SUBTREE_TOGGLE = 'subtreeToggle',
    SUBTREE_RENDER = 'subtreeRender',
    COMPONENT_RENDER = 'componentRender',
    ELEMENT_REF = 'elementRef',
}

export interface AttrSyncTask {
    type: DomMaintenanceTaskType.ATTR_SYNC;
    attr: Attr;
    expr: string;
    ns?: Record<string, unknown>;
}

export interface PropSyncTask {
    type: DomMaintenanceTaskType.PROP_SYNC | DomMaintenanceTaskType.ELEMENT_PROP_SYNC;
    tgt: CivComponent | Element;
    prop: string;
    expr: string;
    ns?: Record<string, unknown>;
}

export interface ModelSyncTask {
    type: DomMaintenanceTaskType.MODEL_SYNC;
    tgt: Element;
    expr: string;
    ns?: Record<string, unknown>;
}

export interface TplSyncTask {
    type: DomMaintenanceTaskType.TPL_SYNC;
    text: Text;
    expr: string;
    ns?: Record<string, unknown>;
}

export interface EventBridgeTask {
    type: DomMaintenanceTaskType.EVENT_BRIDGE;
    tgt: EventTarget;
    event: string;
    expr: string;
    evTraits?: EventHandlerTrait[];
    ns?: Record<string, unknown>;
}

export interface SubtreeRenderTask {
    type: DomMaintenanceTaskType.SUBTREE_RENDER;
    tpl: Element;
    anchor: [Element, Node, Node];
    expr: string;
    injectNs: string[];
    ns?: Record<string, unknown>;
}

export interface SubtreeToggleTask {
    type: DomMaintenanceTaskType.SUBTREE_TOGGLE;
    anchor: Node;
    exprGroup: [string | null, Element][];
    /** Branches rendered only when chosen, and disposed of when no longer: not so for an `*if` on a `*for` item. */
    lazy?: boolean;
    /** In the order groups are made: one in a branch after the group of that branch. */
    order?: number;
    /** The branch shown: its element, the copy of it rendered, and what disposes of that. */
    shown?: [Element, Element, AbortController];
    ns?: Record<string, unknown>;
}

export interface ComponentRenderTask {
    type: DomMaintenanceTaskType.COMPONENT_RENDER;
    sub: Element;
    comp: string;
    traits: Traits;
    ns?: Record<string, unknown>;
}

export interface ElementReferenceTask {
    type: DomMaintenanceTaskType.ELEMENT_REF;
    tgt: Element;
    expr: string;
    ns?: Record<string, unknown>;
}

export type DomMaintenanceTask =
    | SubtreeRenderTask
    | ComponentRenderTask
    | AttrSyncTask
    | PropSyncTask
    | ModelSyncTask
    | TplSyncTask
    | SubtreeToggleTask
    | EventBridgeTask
    | ElementReferenceTask;


export enum DomConstructionTaskType {
    SET_ATTR = 'setAttr',
    SET_PROP = 'setProp',
    ATTACH = 'attach',
    DETACH = 'detach',
    REPLACE = 'replace',
    SEQUENCE_MANGLE = 'sequenceMangle',
    GROUP_TOGGLE = 'groupToggle',
}

export interface SetAttrTask {
    type: DomConstructionTaskType.SET_ATTR;
    sub: Attr;
    val: any;
}
export interface SetPropTask {
    type: DomConstructionTaskType.SET_PROP;
    sub: Node;
    prop: string;
    val: any;
    fn?: (tsk: SetPropTask) => void;
}
export interface NodeAttachTask {
    type: DomConstructionTaskType.ATTACH;
    sub: Node;
    anchor: Node;
}
export interface NodeDetachTask {
    type: DomConstructionTaskType.DETACH;
    sub: Node;
    dispose?: boolean;
}
export interface NodeReplaceTask {
    type: DomConstructionTaskType.REPLACE;
    tgt: Node;
    sub: Node;
}
export interface NodeSequenceMangleTask {
    type: DomConstructionTaskType.SEQUENCE_MANGLE;
    anchor: [Element, Node, Node];
    seq: Node[];
}
export interface NodeGroupToggleTask {
    type: DomConstructionTaskType.GROUP_TOGGLE;
    anchor: Node;
    chosen: Node | null;
    rest: Node[];
    /** The nodes in `rest` are done with: their tasks and components are disposed of. */
    dispose?: boolean;
}

export type DomConstructionTask = SetAttrTask | SetPropTask | NodeAttachTask |
    NodeDetachTask | NodeReplaceTask | NodeSequenceMangleTask | NodeGroupToggleTask;

