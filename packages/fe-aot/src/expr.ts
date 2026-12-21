import * as acorn from 'acorn';
import { parseTemplate } from '@civkit/fe/template-parser';
import { stripTrailingSemicolon } from '@civkit/fe/jit';
import { SCOPE_PROBE, SCOPE_READ, SCOPE_WRITE } from '@civkit/fe/scope';

export const DEFAULT_SCOPE_HELPER = '__civScope';
const RAW_NS_IDENT = '$__civ_raw';
const THIS_IDENT = '$__civ_this';
const ITER_IDENT = '$__civ_iter';
const VAL_IDENT = '$__civ_val';

interface TextEdit {
    start: number;
    end: number;
    replacement: string;
    /** Set when the edit rewrites a free identifier into a scope lookup. */
    ref?: Omit<ScopeReference, 'start' | 'end'>;
}

/**
 * A free identifier in a template expression: one that the runtime resolves through
 * `ns`, then the component, then `globalThis` (see `resolveScope`).
 */
export interface ScopeReference {
    /** Offsets of the identifier in the analyzed source. */
    start: number;
    end: number;
    name: string;
    /** `SCOPE_READ`, `SCOPE_WRITE` or `SCOPE_PROBE`. */
    mode: number;
    /** The access must be parenthesized: it is the callee of `new`. */
    parens: boolean;
    /** Shorthand property (`{ x }`): the key must be kept when the value is rewritten. */
    shorthand: boolean;
}

interface RewriteContext {
    scopeHelper: string;
    thisIdent: string;
    rawNsIdent: string;
}

type AnyNode = acorn.AnyNode & Record<string, any>;

function assertNotArguments(name: string): void {
    if (name === 'arguments') {
        throw new SyntaxError('`arguments` is not supported in template expressions.');
    }
}

const GLOBAL_CONSTANTS = new Set(['undefined', 'NaN', 'Infinity']);

function isBoundOrConstant(scopes: Set<string>[], name: string): boolean {
    return GLOBAL_CONSTANTS.has(name) || isBound(scopes, name);
}

function isBound(scopes: Set<string>[], name: string): boolean {
    for (let i = scopes.length - 1; i >= 0; i--) {
        if (scopes[i].has(name)) {
            return true;
        }
    }
    return false;
}

function formatScopeAccess(ctx: RewriteContext, name: string, wrapParens: boolean = false, mode: number = SCOPE_READ): string {
    const modeArg = mode === SCOPE_READ ? '' : `, ${mode}`;
    const access = `${ctx.scopeHelper}(${ctx.thisIdent}, ${ctx.rawNsIdent}, ${JSON.stringify(name)}${modeArg}).${name}`;
    return wrapParens ? `(${access})` : access;
}

function applyEdits(source: string, edits: TextEdit[]): string {
    if (!edits.length) {
        return source;
    }
    const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
    let out = source;
    for (const edit of sorted) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
    }
    return out;
}

function collectPatternBindings(
    pattern: AnyNode | null | undefined,
    scope: Set<string>,
    scopes: Set<string>[],
    edits: TextEdit[],
    ctx: RewriteContext,
    boundNamesOut?: string[],
): void {
    if (!pattern) {
        return;
    }
    switch (pattern.type) {
        case 'Identifier': {
            scope.add(pattern.name);
            boundNamesOut?.push(pattern.name);
            break;
        }
        case 'RestElement': {
            collectPatternBindings(pattern.argument, scope, scopes, edits, ctx, boundNamesOut);
            break;
        }
        case 'ArrayPattern': {
            for (const elem of pattern.elements) {
                collectPatternBindings(elem, scope, scopes, edits, ctx, boundNamesOut);
            }
            break;
        }
        case 'ObjectPattern': {
            for (const prop of pattern.properties) {
                if (prop.type === 'RestElement') {
                    collectPatternBindings(prop.argument, scope, scopes, edits, ctx, boundNamesOut);
                } else if (prop.type === 'Property') {
                    if (prop.computed) {
                        walkNode(prop.key, scopes, edits, ctx);
                    }
                    collectPatternBindings(prop.value, scope, scopes, edits, ctx, boundNamesOut);
                }
            }
            break;
        }
        case 'AssignmentPattern': {
            collectPatternBindings(pattern.left, scope, scopes, edits, ctx, boundNamesOut);
            walkNode(pattern.right, scopes, edits, ctx);
            break;
        }
    }
}

function hoistDeclarations(
    stmts: AnyNode[],
    blockScope: Set<string>,
    fnScope: Set<string>,
): void {
    for (const stmt of stmts) {
        if (stmt.type === 'VariableDeclaration') {
            const targetScope = stmt.kind === 'var' ? fnScope : blockScope;
            for (const decl of stmt.declarations) {
                collectBindingNamesOnly(decl.id, targetScope);
            }
        } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
            blockScope.add(stmt.id.name);
        } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
            blockScope.add(stmt.id.name);
        }
    }
}

function collectBindingNamesOnly(pattern: AnyNode | null | undefined, scope: Set<string>): void {
    if (!pattern) {
        return;
    }
    switch (pattern.type) {
        case 'Identifier':
            scope.add(pattern.name);
            break;
        case 'RestElement':
            collectBindingNamesOnly(pattern.argument, scope);
            break;
        case 'ArrayPattern':
            for (const elem of pattern.elements) {
                collectBindingNamesOnly(elem, scope);
            }
            break;
        case 'ObjectPattern':
            for (const prop of pattern.properties) {
                if (prop.type === 'RestElement') {
                    collectBindingNamesOnly(prop.argument, scope);
                } else if (prop.type === 'Property') {
                    collectBindingNamesOnly(prop.value, scope);
                }
            }
            break;
        case 'AssignmentPattern':
            collectBindingNamesOnly(pattern.left, scope);
            break;
    }
}

function collectHoistedVars(node: AnyNode | null | undefined, fnScope: Set<string>): void {
    if (!node || typeof node !== 'object') {
        return;
    }
    if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression'
    ) {
        return;
    }
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
        for (const decl of node.declarations) {
            collectBindingNamesOnly(decl.id, fnScope);
        }
        return;
    }
    for (const key of Object.keys(node)) {
        if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') {
            continue;
        }
        const child = node[key];
        if (Array.isArray(child)) {
            for (const item of child) {
                if (item && typeof item === 'object' && typeof item.type === 'string') {
                    collectHoistedVars(item, fnScope);
                }
            }
        } else if (child && typeof child === 'object' && typeof child.type === 'string') {
            collectHoistedVars(child, fnScope);
        }
    }
}

function walkAssignmentTarget(
    target: AnyNode | null | undefined,
    scopes: Set<string>[],
    edits: TextEdit[],
    ctx: RewriteContext,
    mode: number = SCOPE_WRITE,
): void {
    if (!target) {
        return;
    }
    switch (target.type) {
        case 'Identifier': {
            if (!isBound(scopes, target.name)) {
                assertNotArguments(target.name);
                edits.push({
                    start: target.start,
                    end: target.end,
                    replacement: formatScopeAccess(ctx, target.name, false, mode),
                    ref: { name: target.name, mode, parens: false, shorthand: false },
                });
            }
            break;
        }
        case 'MemberExpression': {
            walkNode(target.object, scopes, edits, ctx);
            if (target.computed) {
                walkNode(target.property, scopes, edits, ctx);
            }
            break;
        }
        case 'ArrayPattern': {
            for (const elem of target.elements) {
                walkAssignmentTarget(elem, scopes, edits, ctx);
            }
            break;
        }
        case 'RestElement': {
            walkAssignmentTarget(target.argument, scopes, edits, ctx);
            break;
        }
        case 'AssignmentPattern': {
            walkAssignmentTarget(target.left, scopes, edits, ctx);
            walkNode(target.right, scopes, edits, ctx);
            break;
        }
        case 'ObjectPattern': {
            for (const prop of target.properties) {
                if (prop.type === 'RestElement') {
                    walkAssignmentTarget(prop.argument, scopes, edits, ctx);
                } else if (prop.type === 'Property') {
                    if (prop.computed) {
                        walkNode(prop.key, scopes, edits, ctx);
                    }
                    if (prop.shorthand) {
                        if (prop.value.type === 'Identifier') {
                            if (!isBound(scopes, prop.value.name)) {
                                edits.push({
                                    start: prop.value.start,
                                    end: prop.value.end,
                                    replacement: `${prop.value.name}: ${formatScopeAccess(ctx, prop.value.name, false, SCOPE_WRITE)}`,
                                    ref: { name: prop.value.name, mode: SCOPE_WRITE, parens: false, shorthand: true },
                                });
                            }
                        } else if (
                            prop.value.type === 'AssignmentPattern' &&
                            prop.value.left.type === 'Identifier'
                        ) {
                            if (!isBound(scopes, prop.value.left.name)) {
                                edits.push({
                                    start: prop.value.left.start,
                                    end: prop.value.left.end,
                                    replacement: `${prop.value.left.name}: ${formatScopeAccess(ctx, prop.value.left.name, false, SCOPE_WRITE)}`,
                                    ref: { name: prop.value.left.name, mode: SCOPE_WRITE, parens: false, shorthand: true },
                                });
                            }
                            walkNode(prop.value.right, scopes, edits, ctx);
                        } else {
                            walkAssignmentTarget(prop.value, scopes, edits, ctx);
                        }
                    } else {
                        walkAssignmentTarget(prop.value, scopes, edits, ctx);
                    }
                }
            }
            break;
        }
        default: {
            walkNode(target, scopes, edits, ctx);
            break;
        }
    }
}

function walkNode(
    node: AnyNode | null | undefined,
    scopes: Set<string>[],
    edits: TextEdit[],
    ctx: RewriteContext,
    fnScope?: Set<string>,
    inNewCallee: boolean = false,
): void {
    if (!node) {
        return;
    }

    switch (node.type) {
        case 'Identifier': {
            if (!isBoundOrConstant(scopes, node.name)) {
                assertNotArguments(node.name);
                edits.push({
                    start: node.start,
                    end: node.end,
                    replacement: formatScopeAccess(ctx, node.name, inNewCallee),
                    ref: { name: node.name, mode: SCOPE_READ, parens: inNewCallee, shorthand: false },
                });
            }
            return;
        }

        case 'Literal':
        case 'ThisExpression':
        case 'Super':
        case 'MetaProperty':
        case 'PrivateIdentifier':
        case 'EmptyStatement':
        case 'DebuggerStatement':
            return;

        case 'MemberExpression': {
            walkNode(node.object, scopes, edits, ctx, fnScope, inNewCallee);
            if (node.computed) {
                walkNode(node.property, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'ObjectExpression': {
            for (const prop of node.properties) {
                if (prop.type === 'SpreadElement') {
                    walkNode(prop.argument, scopes, edits, ctx, fnScope);
                } else if (prop.type === 'Property') {
                    if (prop.computed) {
                        walkNode(prop.key, scopes, edits, ctx, fnScope);
                    }
                    if (prop.shorthand && prop.value.type === 'Identifier') {
                        if (!isBoundOrConstant(scopes, prop.value.name)) {
                            edits.push({
                                start: prop.value.start,
                                end: prop.value.end,
                                replacement: `${prop.value.name}: ${formatScopeAccess(ctx, prop.value.name)}`,
                                ref: { name: prop.value.name, mode: SCOPE_READ, parens: false, shorthand: true },
                            });
                        }
                    } else {
                        walkNode(prop.value, scopes, edits, ctx, fnScope);
                    }
                }
            }
            return;
        }

        case 'AssignmentExpression': {
            walkAssignmentTarget(node.left, scopes, edits, ctx, node.operator === '=' ? SCOPE_WRITE : SCOPE_READ);
            walkNode(node.right, scopes, edits, ctx, fnScope);
            return;
        }

        case 'UpdateExpression': {
            walkAssignmentTarget(node.argument, scopes, edits, ctx, SCOPE_READ);
            return;
        }

        case 'ArrowFunctionExpression':
        case 'FunctionExpression':
        case 'FunctionDeclaration': {
            const localScope = new Set<string>();
            if (node.type !== 'ArrowFunctionExpression') {
                localScope.add('arguments');
            }
            if (node.id && node.type === 'FunctionExpression') {
                localScope.add(node.id.name);
            }
            scopes.push(localScope);
            for (const param of node.params) {
                collectPatternBindings(param, localScope, scopes, edits, ctx);
            }
            if (node.body.type === 'BlockStatement') {
                collectHoistedVars(node.body, localScope);
                hoistDeclarations(node.body.body, localScope, localScope);
                for (const stmt of node.body.body) {
                    walkNode(stmt, scopes, edits, ctx, localScope);
                }
            } else {
                walkNode(node.body, scopes, edits, ctx, localScope);
            }
            scopes.pop();
            return;
        }

        case 'BlockStatement':
        case 'Program': {
            const blockScope = new Set<string>();
            const activeFnScope = fnScope || blockScope;
            if (node.type === 'Program') {
                collectHoistedVars(node, activeFnScope);
            }
            hoistDeclarations(node.body, blockScope, activeFnScope);
            scopes.push(blockScope);
            for (const stmt of node.body) {
                walkNode(stmt, scopes, edits, ctx, activeFnScope);
            }
            scopes.pop();
            return;
        }

        case 'VariableDeclaration': {
            const currentScope = scopes[scopes.length - 1] || new Set<string>();
            for (const decl of node.declarations) {
                collectPatternBindings(decl.id, currentScope, scopes, edits, ctx);
                if (decl.init) {
                    walkNode(decl.init, scopes, edits, ctx, fnScope);
                }
            }
            return;
        }

        case 'CatchClause': {
            const catchScope = new Set<string>();
            scopes.push(catchScope);
            if (node.param) {
                collectPatternBindings(node.param, catchScope, scopes, edits, ctx);
            }
            walkNode(node.body, scopes, edits, ctx, fnScope);
            scopes.pop();
            return;
        }

        case 'ForStatement': {
            const loopScope = new Set<string>();
            scopes.push(loopScope);
            if (node.init) {
                if (node.init.type === 'VariableDeclaration') {
                    const targetScope = node.init.kind === 'var' && fnScope ? fnScope : loopScope;
                    for (const decl of node.init.declarations) {
                        collectPatternBindings(decl.id, targetScope, scopes, edits, ctx);
                        if (decl.init) {
                            walkNode(decl.init, scopes, edits, ctx, fnScope);
                        }
                    }
                } else {
                    walkNode(node.init, scopes, edits, ctx, fnScope);
                }
            }
            walkNode(node.test, scopes, edits, ctx, fnScope);
            walkNode(node.update, scopes, edits, ctx, fnScope);
            walkNode(node.body, scopes, edits, ctx, fnScope);
            scopes.pop();
            return;
        }

        case 'ForInStatement':
        case 'ForOfStatement': {
            const loopScope = new Set<string>();
            scopes.push(loopScope);
            if (node.left.type === 'VariableDeclaration') {
                const targetScope = node.left.kind === 'var' && fnScope ? fnScope : loopScope;
                for (const decl of node.left.declarations) {
                    collectPatternBindings(decl.id, targetScope, scopes, edits, ctx);
                }
            } else {
                walkAssignmentTarget(node.left, scopes, edits, ctx);
            }
            walkNode(node.right, scopes, edits, ctx, fnScope);
            walkNode(node.body, scopes, edits, ctx, fnScope);
            scopes.pop();
            return;
        }

        case 'ClassExpression':
        case 'ClassDeclaration': {
            walkNode(node.superClass, scopes, edits, ctx, fnScope);
            const classScope = new Set<string>();
            if (node.id && node.type === 'ClassExpression') {
                classScope.add(node.id.name);
            }
            scopes.push(classScope);
            for (const elem of node.body.body) {
                if (elem.type === 'StaticBlock') {
                    const staticScope = new Set<string>();
                    hoistDeclarations(elem.body, staticScope, staticScope);
                    scopes.push(staticScope);
                    for (const stmt of elem.body) {
                        walkNode(stmt, scopes, edits, ctx, staticScope);
                    }
                    scopes.pop();
                    continue;
                }
                if (elem.computed) {
                    walkNode(elem.key, scopes, edits, ctx, fnScope);
                }
                walkNode(elem.value, scopes, edits, ctx, fnScope);
            }
            scopes.pop();
            return;
        }

        case 'LabeledStatement': {
            walkNode(node.body, scopes, edits, ctx, fnScope);
            return;
        }

        case 'BreakStatement':
        case 'ContinueStatement':
            return;

        case 'TemplateLiteral': {
            for (const expr of node.expressions) {
                walkNode(expr, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'TaggedTemplateExpression': {
            walkNode(node.tag, scopes, edits, ctx, fnScope);
            walkNode(node.quasi, scopes, edits, ctx, fnScope);
            return;
        }

        case 'CallExpression': {
            walkNode(node.callee, scopes, edits, ctx, fnScope);
            for (const arg of node.arguments) {
                walkNode(arg, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'NewExpression': {
            walkNode(node.callee, scopes, edits, ctx, fnScope, true);
            for (const arg of node.arguments) {
                walkNode(arg, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'ArrayExpression': {
            for (const elem of node.elements) {
                walkNode(elem, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'SequenceExpression': {
            for (const expr of node.expressions) {
                walkNode(expr, scopes, edits, ctx, fnScope);
            }
            return;
        }

        case 'ConditionalExpression': {
            walkNode(node.test, scopes, edits, ctx, fnScope);
            walkNode(node.consequent, scopes, edits, ctx, fnScope);
            walkNode(node.alternate, scopes, edits, ctx, fnScope);
            return;
        }

        case 'BinaryExpression':
        case 'LogicalExpression': {
            walkNode(node.left, scopes, edits, ctx, fnScope);
            walkNode(node.right, scopes, edits, ctx, fnScope);
            return;
        }

        case 'UnaryExpression': {
            if (
                (node.operator === 'typeof' || node.operator === 'delete') &&
                node.argument.type === 'Identifier' &&
                !(node.operator === 'delete' ? isBound : isBoundOrConstant)(scopes, node.argument.name)
            ) {
                assertNotArguments(node.argument.name);
                edits.push({
                    start: node.argument.start,
                    end: node.argument.end,
                    replacement: formatScopeAccess(ctx, node.argument.name, false, SCOPE_PROBE),
                    ref: { name: node.argument.name, mode: SCOPE_PROBE, parens: false, shorthand: false },
                });
                return;
            }
            walkNode(node.argument, scopes, edits, ctx, fnScope);
            return;
        }

        case 'SpreadElement':
        case 'AwaitExpression':
        case 'YieldExpression':
        case 'ReturnStatement':
        case 'ThrowStatement': {
            walkNode(node.argument, scopes, edits, ctx, fnScope);
            return;
        }

        case 'ChainExpression':
        case 'ExpressionStatement': {
            walkNode(node.expression, scopes, edits, ctx, fnScope);
            return;
        }

        case 'IfStatement': {
            walkNode(node.test, scopes, edits, ctx, fnScope);
            walkNode(node.consequent, scopes, edits, ctx, fnScope);
            walkNode(node.alternate, scopes, edits, ctx, fnScope);
            return;
        }

        case 'WhileStatement':
        case 'DoWhileStatement': {
            walkNode(node.test, scopes, edits, ctx, fnScope);
            walkNode(node.body, scopes, edits, ctx, fnScope);
            return;
        }

        case 'SwitchStatement': {
            walkNode(node.discriminant, scopes, edits, ctx, fnScope);
            const switchScope = new Set<string>();
            scopes.push(switchScope);
            for (const cs of node.cases) {
                hoistDeclarations(cs.consequent, switchScope, fnScope || switchScope);
            }
            for (const cs of node.cases) {
                walkNode(cs.test, scopes, edits, ctx, fnScope);
                for (const stmt of cs.consequent) {
                    walkNode(stmt, scopes, edits, ctx, fnScope);
                }
            }
            scopes.pop();
            return;
        }

        case 'TryStatement': {
            walkNode(node.block, scopes, edits, ctx, fnScope);
            walkNode(node.handler, scopes, edits, ctx, fnScope);
            walkNode(node.finalizer, scopes, edits, ctx, fnScope);
            return;
        }

        default: {
            for (const key of Object.keys(node)) {
                if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') {
                    continue;
                }
                const child = node[key];
                if (Array.isArray(child)) {
                    for (const item of child) {
                        if (item && typeof item === 'object' && typeof item.type === 'string') {
                            walkNode(item, scopes, edits, ctx, fnScope);
                        }
                    }
                } else if (child && typeof child === 'object' && typeof child.type === 'string') {
                    walkNode(child, scopes, edits, ctx, fnScope);
                }
            }
        }
    }
}

export interface CompileExprOptions {
    scopeHelper?: string;
}

export interface CompiledForExpression {
    code: string;
    boundNames: string[];
    operator: 'in' | 'of';
}

/**
 * Rewrites a JavaScript expression string so that every free identifier `x`
 * becomes `${scopeHelper}($__civ_this, $__civ_raw, "x").x`, letting native JS
 * handle property reads, writes, method `this`-binding, and `delete` with zero Proxy overhead.
 * Performs ZERO name resolution at compile time.
 */
export function rewriteJsExpression(
    expr: string,
    options: CompileExprOptions = {},
    boundNames: string[] = [],
): string {
    const trimmed = expr.trim();
    if (!trimmed) {
        return trimmed;
    }

    const wrapped = `(${trimmed}\n)`;
    let endsWithLineComment = false;
    const ast = acorn.parse(wrapped, {
        ecmaVersion: 'latest',
        sourceType: 'script',
        onComment: (block, _text, _start, end) => {
            if (!block && end === wrapped.length - 2) {
                endsWithLineComment = true;
            }
        },
    }) as AnyNode;
    if (ast.body.length !== 1 || ast.body[0].type !== 'ExpressionStatement') {
        throw new SyntaxError(`Template expressions must be a single expression: ${trimmed}`);
    }

    const ctx: RewriteContext = {
        scopeHelper: options.scopeHelper || DEFAULT_SCOPE_HELPER,
        thisIdent: THIS_IDENT,
        rawNsIdent: RAW_NS_IDENT,
    };

    const edits: TextEdit[] = [];
    walkNode(ast, boundNames.length ? [new Set(boundNames)] : [], edits, ctx);
    const rewritten = applyEdits(wrapped, edits);
    return rewritten.slice(1, endsWithLineComment ? -1 : -2);
}

/**
 * Compiles a general template expression (`:attr`, `.prop`, `*if`, `*elif`, `@event`, `$ref`, etc.)
 * into a strict-mode JS function source string.
 */
export function compileExpression(expr: string, options: CompileExprOptions = {}): string {
    const code = rewriteJsExpression(stripTrailingSemicolon(expr), options);
    return `function (${RAW_NS_IDENT}) { const ${THIS_IDENT} = this; return (${code}); }`;
}

/**
 * Compiles a text interpolation template (e.g. `"Hello {{ name }}!"`)
 * into a strict-mode JS function returning the array of evaluated chunks.
 */
export function compileInterpolation(tpl: string, options: CompileExprOptions = {}): string {
    const parsed = parseTemplate(tpl);
    const items = parsed.map((chunk) => {
        if (chunk.type === 'expression') {
            return `(${rewriteJsExpression(chunk.value, options)})`;
        }
        return JSON.stringify(chunk.value);
    });
    return `function (${RAW_NS_IDENT}) { const ${THIS_IDENT} = this; return [${items.join(', ')}]; }`;
}

/**
 * Compiles a two-way `*model` expression into a strict-mode JS function supporting
 * both read (`fn(ns)`) and write (`fn(ns, newVal)`).
 */
export function compileModelExpression(expr: string, options: CompileExprOptions = {}): string {
    const target = stripTrailingSemicolon(expr);
    const read = rewriteJsExpression(target, options);
    const write = rewriteJsExpression(`${target} = ${VAL_IDENT}`, options, [VAL_IDENT]);
    return `function (${RAW_NS_IDENT}, ${VAL_IDENT}) { const ${THIS_IDENT} = this; if (arguments.length >= 2) { ${write}; } return ${read}; }`;
}

/**
 * Compiles a `*for` expression (e.g. `item of list`, `[i, x] of arr.entries()`,
 * `{ a, b: c = fallback } of items`, `k in obj`) into a strict-mode JS generator function.
 */
export function compileForExpression(expr: string, options: CompileExprOptions = {}): CompiledForExpression {
    const scopeHelper = options.scopeHelper || DEFAULT_SCOPE_HELPER;
    const trimmed = expr.trim();
    const hasDeclKeyword = /^(?:const|let|var)\s+/.test(trimmed);
    const prefix = hasDeclKeyword ? 'for (' : 'for (const ';
    const wrapped = `${prefix}${trimmed}) {}`;

    const ast = acorn.parse(wrapped, {
        ecmaVersion: 'latest',
        sourceType: 'script',
    }) as AnyNode;

    const stmt = ast.body[0];
    if (!stmt || (stmt.type !== 'ForOfStatement' && stmt.type !== 'ForInStatement')) {
        throw new Error(`Invalid *for expression: ${expr}`);
    }

    const operator: 'in' | 'of' = stmt.type === 'ForOfStatement' ? 'of' : 'in';
    const decl = stmt.left.declarations[0];
    const patternNode = decl.id as AnyNode;
    const rightNode = stmt.right as AnyNode;

    const ctx: RewriteContext = {
        scopeHelper,
        thisIdent: THIS_IDENT,
        rawNsIdent: RAW_NS_IDENT,
    };

    const boundNames: string[] = [];
    const patternScope = new Set<string>();
    const patternEdits: TextEdit[] = [];
    collectPatternBindings(patternNode, patternScope, [patternScope], patternEdits, ctx, boundNames);

    const patternSlice = wrapped.slice(patternNode.start, patternNode.end);
    const relativePatternEdits = patternEdits.map((e) => ({
        start: e.start - patternNode.start,
        end: e.end - patternNode.start,
        replacement: e.replacement,
    }));
    const rewrittenPattern = applyEdits(patternSlice, relativePatternEdits);

    const rightSlice = wrapped.slice(rightNode.start, rightNode.end);
    const rightEdits: TextEdit[] = [];
    walkNode(rightNode, [], rightEdits, ctx);
    const relativeRightEdits = rightEdits.map((e) => ({
        start: e.start - rightNode.start,
        end: e.end - rightNode.start,
        replacement: e.replacement,
    }));
    const rewrittenRight = applyEdits(rightSlice, relativeRightEdits);

    const assignments = boundNames
        .map((name) => `${RAW_NS_IDENT}[${JSON.stringify(name)}] = ${name};`)
        .join(' ');

    const code = `function* (${RAW_NS_IDENT}) { const ${THIS_IDENT} = this; const ${ITER_IDENT} = (${rewrittenRight}); yield ${ITER_IDENT}; for (const ${rewrittenPattern} ${operator} ${ITER_IDENT}) { ${assignments} yield ${RAW_NS_IDENT}; } }`;

    return {
        code,
        boundNames,
        operator,
    };
}

function toScopeReferences(edits: TextEdit[], offset: number): ScopeReference[] {
    const refs: ScopeReference[] = [];
    for (const edit of edits) {
        if (edit.ref) {
            refs.push({ ...edit.ref, start: edit.start - offset, end: edit.end - offset });
        }
    }

    return refs.sort((a, b) => a.start - b.start);
}

function analysisContext(): RewriteContext {
    return { scopeHelper: DEFAULT_SCOPE_HELPER, thisIdent: THIS_IDENT, rawNsIdent: RAW_NS_IDENT };
}

/**
 * Lists the free identifiers of a template expression, the ones `rewriteJsExpression` would
 * turn into scope lookups. Offsets are relative to `expr` itself (no trimming), so tooling can
 * map them back to the template. `boundNames` are treated as already in scope.
 *
 * Throws a `SyntaxError` (with acorn's `pos`, relative to `expr`) when the expression does not parse.
 */
export function collectScopeReferences(expr: string, boundNames: string[] = []): ScopeReference[] {
    const wrapped = `(${expr}\n)`;
    let ast: AnyNode;
    try {
        ast = acorn.parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script' }) as AnyNode;
    } catch (err: any) {
        if (typeof err?.pos === 'number') {
            err.pos = Math.max(0, Math.min(expr.length, err.pos - 1));
        }
        throw err;
    }
    if (ast.body.length !== 1 || ast.body[0].type !== 'ExpressionStatement') {
        throw new SyntaxError(`Template expressions must be a single expression: ${expr.trim()}`);
    }

    const edits: TextEdit[] = [];
    walkNode(ast, boundNames.length ? [new Set(boundNames)] : [], edits, analysisContext());

    return toScopeReferences(edits, 1);
}

export interface SourceRange {
    start: number;
    end: number;
}

export interface ForExpressionAnalysis {
    /** The binding pattern, after any leading `const` / `let` / `var`. */
    pattern: SourceRange;
    operator: 'in' | 'of';
    /** The iterated expression. */
    iterable: SourceRange;
    /** Names the pattern binds, in the order `compileForExpression` reports them. */
    boundNames: string[];
    /** Free identifiers in the pattern (computed keys, defaults) and the iterable. */
    references: ScopeReference[];
}

/**
 * Analyzes a `*for` expression the way `compileForExpression` reads it. Offsets are relative
 * to `expr`. `boundNames` are names already in scope (from enclosing loops).
 */
export function analyzeForExpression(expr: string, boundNames: string[] = []): ForExpressionAnalysis {
    // `for (x of y)` parses with or without a declaration keyword; the AST tells which it was.
    const prefix = 'for (';
    const wrapped = `${prefix}${expr}\n) {}`;
    const offset = prefix.length;

    let ast: AnyNode;
    try {
        ast = acorn.parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script' }) as AnyNode;
    } catch (err: any) {
        if (typeof err?.pos === 'number') {
            err.pos = Math.max(0, Math.min(expr.length, err.pos - offset));
        }
        throw err;
    }
    const stmt = ast.body[0];
    if (ast.body.length !== 1 || !stmt || (stmt.type !== 'ForOfStatement' && stmt.type !== 'ForInStatement')) {
        throw new SyntaxError(`Invalid *for expression: ${expr.trim()}`);
    }

    const ctx = analysisContext();
    const outer = boundNames.length ? [new Set(boundNames)] : [];
    const left = stmt.left as AnyNode;
    const patternNode = (left.type === 'VariableDeclaration' ? left.declarations[0].id : left) as AnyNode;
    const rightNode = stmt.right as AnyNode;
    if (patternNode.type !== 'Identifier' && patternNode.type !== 'ArrayPattern' && patternNode.type !== 'ObjectPattern') {
        throw new SyntaxError(`Invalid *for expression: ${expr.trim()}`);
    }

    const names: string[] = [];
    const patternScope = new Set<string>();
    const edits: TextEdit[] = [];
    collectPatternBindings(patternNode, patternScope, [...outer, patternScope], edits, ctx, names);
    walkNode(rightNode, outer, edits, ctx);

    return {
        pattern: { start: patternNode.start - offset, end: patternNode.end - offset },
        operator: stmt.type === 'ForOfStatement' ? 'of' : 'in',
        iterable: { start: rightNode.start - offset, end: rightNode.end - offset },
        boundNames: names,
        references: toScopeReferences(edits, offset),
    };
}
