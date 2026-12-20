import { createTransitionGroup } from './transition-group.ts';
import { createTransition } from './transition.ts';
import { teleport } from './teleport.ts';
import { getEventTarget } from './misc.ts';

export const mixins = {
    createTransition,
    createTransitionGroup,
    teleport,
    getEventTarget,
} as const;

