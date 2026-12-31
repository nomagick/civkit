import { CivComponent } from "./civ-component.ts";

export * from "./civ-component.ts";
export * from "./lib/attr.ts";
export * from "./lib/dom-template.ts";
export * from "@civkit/core/event-emitter";
export * from "./lib/history.ts";
export * from "./lib/head.ts";
export * from "./lib/scroll-restoration.ts";
export * from "./lib/reactive-kit.ts";
export * from "./lib/reactive.ts";
export * from "./lib/reactive-storage.ts";
export * from "@civkit/core/trie";
export * from "@civkit/core/decorators/per-tick";
export { setImmediate } from "@civkit/core/platform";
export * from "@civkit/core/decorators/once";
export * from "@civkit/core/decorators/debounce";
export * from "@civkit/core/defer";
export * from "@civkit/core/decorators/max-concurrency";
export * from "@civkit/core/decorators/retry";
export * from "@civkit/core/async-service";
export * from "@civkit/core/coercible";
export * from "./lib/logger.ts";
export * from "@civkit/core/property-injector";
export * from "@civkit/core/decorators/throttle";
export * from "./lib/errors.ts";
export * from "./lib/route-registry.ts";
export * from "./civ-router.ts";
export * from "./civ-registry-router.ts";
export { resolveScope } from "./utils/scope.ts";


export default CivComponent;
