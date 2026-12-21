import type { SourceText } from './source-text.ts';

export const COMPONENT_DIRECTIVE = 'civ:component';

/**
 * `<!-- civ:component Target -->`: names the component class an `.html` / `.tpl` template runs
 * against, when it is not the one class exported by the sibling `.ts` file. `Target` is one of:
 * - `TaskItem`: an export of the sibling `.ts` file;
 * - `./shared/rows.ts#TaskRow`: an export of another module;
 * - `./shared/rows.ts`: the component class exported by another module.
 */
export class ComponentDirective {
    constructor(
        /** The module specifier, when the directive names one. */
        readonly specifier: SourceText | undefined,
        /** The export name, when the directive names one. */
        readonly exportName: SourceText | undefined,
    ) { }

    /** Reads the directive from a comment's text, if it is one. */
    static fromComment(comment: SourceText): ComponentDirective | undefined {
        const text = comment.text;
        const start = text.length - text.trimStart().length;
        if (!text.startsWith(COMPONENT_DIRECTIVE, start)) {
            return undefined;
        }
        const after = start + COMPONENT_DIRECTIVE.length;
        const rest = text.slice(after);
        const targetStart = after + (rest.length - rest.trimStart().length);
        if (targetStart === after) {
            // `civ:componentX`, or nothing after the keyword.
            return undefined;
        }
        const target = comment.slice(targetStart, targetStart + text.slice(targetStart).trimEnd().length);
        if (!target.length || target.text.split('').some((ch) => ch.trim() === '')) {
            return undefined;
        }

        const hash = target.text.lastIndexOf('#');
        if (hash >= 0) {
            return new ComponentDirective(target.slice(0, hash), target.slice(hash + 1));
        }
        if (target.text.startsWith('.') || target.text.startsWith('/')) {
            return new ComponentDirective(target, undefined);
        }

        return new ComponentDirective(undefined, target);
    }
}
