import { GeneratorFunction } from './lang.ts';
import { parseTemplate } from './template-parser.ts';

export const forExpRegex = /^(?<expr1>.+?)\s+(?<typ>in|of)\s+(?<expr2>.+)$/;

export function stripTrailingSemicolon(expr: string): string {
    const trimmed = expr.trim();
    return trimmed.endsWith(';') ? trimmed.slice(0, -1).trimEnd() : trimmed;
}

export function jitInterpolation(tpl: string): Function {
    const parsed = parseTemplate(tpl);
    return new Function(
        `with(this) {
                        with(arguments[0]) {
                            return [${parsed.map((x) => x.type === 'expression' ? x.value : JSON.stringify(x.value)).join(', ')}];
                            }
                        }`);
}

export function jitExpression(expr: string): Function {
    return new Function(
        `with(this) { with(arguments[0]) { return (${stripTrailingSemicolon(expr)}\n); } }`
    );
}

export function jitModelExpression(expr: string): Function {
    const target = stripTrailingSemicolon(expr);
    return new Function(
        `with(this) { with(arguments[0]) { if (arguments.length >= 2) { ${target} = arguments[1];} return ${target}; } }`
    );
}

export function jitForExpression(expr: string): Function {
    const matched = expr.match(forExpRegex);
    if (!matched) {
        throw new Error(`Invalid expression for *for: ${expr}`);
    }
    const { expr1, typ, expr2 } = matched.groups!;
    const genFn = new GeneratorFunction(`with(this) { with(arguments[0]) { const __iterable_ = ${expr2}; yield __iterable_; for (${expr1} ${typ} __iterable_) { yield arguments[0]; } } }`) as unknown as Function;
    Object.defineProperty(genFn, 'name', {
        value: `*${genFn.name}`,
        configurable: true
    });
    return genFn;
}
