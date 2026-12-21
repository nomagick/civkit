// Types of the TypeScript 7.1 content mapper protocol, after `schemas/contentmapper.schema.json`
// in the `typescript` package. Only what this mapper uses.

export type PositionEncoding = 'utf-8' | 'utf-16';

export const SpanMapKind = {
    /** Length-preserving segment whose interior positions map one-to-one. */
    Verbatim: 0,
    /** Segment mapped as a whole; interior positions clamp to its endpoints. */
    Atom: 1,
    /** Atom geometry whose virtual and original texts name the same logical entity. */
    Alias: 2,
} as const;
export type SpanMapKind = typeof SpanMapKind[keyof typeof SpanMapKind];

/** Language-service features a segment takes part in. Diagnostics map regardless. */
export const SpanMapFeature = {
    None: 0,
    All: 1048575,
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
    supplemental?: MappedOutput[];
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
