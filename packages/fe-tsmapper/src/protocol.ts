// Types of the TypeScript 7.1 content mapper protocol, after `schemas/contentmapper.schema.json`
// in the `typescript` package. Only what this mapper uses.

export type PositionEncoding = 'utf-8' | 'utf-16';

export const SpanMapKind = {
    /** Length-preserving segment whose interior positions map one-to-one. */
    Verbatim: 0,
    /** Segment mapped as a whole; interior positions clamp to its endpoints. */
    Atom: 1,
} as const;
export type SpanMapKind = typeof SpanMapKind[keyof typeof SpanMapKind];

/** Language-service features a segment takes part in. Diagnostics map regardless. */
export const SpanMapFeature = {
    None: 0,
    Hover: 1 << 0,
    SignatureHelp: 1 << 1,
    Completion: 1 << 2,
    Definition: 1 << 3,
    TypeDefinition: 1 << 4,
    Implementation: 1 << 5,
    References: 1 << 6,
    DocumentHighlights: 1 << 7,
    Rename: 1 << 8,
    CallHierarchy: 1 << 9,
    CodeActions: 1 << 10,
    Formatting: 1 << 11,
    InlayHints: 1 << 12,
    SemanticTokens: 1 << 13,
    FoldingRanges: 1 << 14,
    SelectionRanges: 1 << 15,
    LinkedEditing: 1 << 16,
    AutoInsert: 1 << 17,
    DocumentSymbols: 1 << 18,
    CodeLens: 1 << 19,
    All: (1 << 20) - 1,
} as const;

/** `[virtualStart, virtualLength, originalStart, originalLength, kind, features?]` */
export type SpanMapSegment =
    | [number, number, number, number, SpanMapKind]
    | [number, number, number, number, SpanMapKind, number];

export type VirtualExtension = '.js' | '.jsx' | '.mjs' | '.cjs' | '.ts' | '.tsx' | '.mts' | '.cts' | '.json';

export interface MappedOutput {
    text: string;
    extension: VirtualExtension;
    mappings?: SpanMapSegment[] | null;
}

/** A mapper-authored error, in original-source coordinates. TypeScript treats it as a parse error. */
export interface Diagnostic {
    messageText: string;
    start: number;
    length: number;
    code: number;
}

export interface TransformResult extends MappedOutput {
    diagnostics?: Diagnostic[];
}

export interface InitializeParams {
    locale?: string;
    positionEncodings: PositionEncoding[];
}

export interface InitializeResult {
    positionEncoding: PositionEncoding;
    diagnosticSource: string;
}

export interface OpenProjectParams {
    configFileName: string;
    projectHandle: string;
    options?: unknown;
    compilerOptions: unknown;
}

export interface OptionDiagnosticResult {
    path: (string | number)[];
    messageText: string;
    code: number;
}

export interface OpenProjectResult {
    configIdentity?: string;
    watchedFiles?: string[];
    optionDiagnostics?: OptionDiagnosticResult[];
}

export interface CloseProjectParams {
    projectHandle: string;
}

export interface TransformParams {
    fileName: string;
    content: string;
    projectHandle: string;
}
