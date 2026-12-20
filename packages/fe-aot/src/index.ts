export {
    DEFAULT_SCOPE_HELPER,
    rewriteJsExpression,
    compileExpression,
    compileInterpolation,
    compileModelExpression,
    compileForExpression,
    type CompileExprOptions,
    type CompiledForExpression,
} from './expr.ts';

export {
    compileDocument,
    compileComponent,
    TemplateCompileError,
    type CompileDocumentOptions,
    type CompiledDocumentOutput,
    type ComponentStyleSheetInfo,
    type CompiledComponentOutput,
} from './template.ts';

export {
    ExpressionCollector,
    isComponentClass,
    type ExpressionBundleInput,
    type AddComponentOptions,
    type EmitExpressionsModuleOptions,
} from './registry.ts';

export {
    expandFilePatterns,
    setupDomEnvironment,
    compileComponentFiles,
    type CompileFilesOptions,
    type CompileFilesResult,
} from './compile-files.ts';
