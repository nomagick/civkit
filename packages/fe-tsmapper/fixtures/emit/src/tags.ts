// Stand-ins for @civkit/fe's tag and decorator, so the output runs in Node without a DOM.
export function html<_Host = unknown>(strings: TemplateStringsArray, ...values: unknown[]): string {
    return strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), '');
}

export function Template(text: string) {
    return (target: { template?: string; }) => {
        target.template = text;
    };
}

declare global {
    // Declared by @civkit/fe: where the mapper looks up the events declared with `@Emits`.
    interface CivEmittedEvents { }
}
