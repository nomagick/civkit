import fs from 'fs';

import _ from '@civkit/core/lodash';

// libmagic flags: MAGIC_SYMLINK | MAGIC_MIME (type + encoding) | MAGIC_NO_CHECK_COMPRESS
const MAGIC_SYMLINK = 0x0000002;
const MAGIC_MIME = 0x0000010 | 0x0000400;
const MAGIC_NO_CHECK_COMPRESS = 0x0001000;

const LIBMAGIC_SIGNATURES = {
    magic_open: { arguments: ['int32'], return: 'pointer' },
    magic_load: { arguments: ['pointer', 'pointer'], return: 'int32' },
    magic_file: { arguments: ['pointer', 'string'], return: 'pointer' },
    magic_buffer: { arguments: ['pointer', 'buffer', 'uint64'], return: 'pointer' },
    magic_error: { arguments: ['pointer'], return: 'pointer' },
} as const;

function libmagicCandidates(suffix: string) {
    const candidates: string[] = [];
    if (process.platform === 'darwin') {
        candidates.push(...['/opt/homebrew/lib/libmagic.dylib', '/usr/local/lib/libmagic.dylib'].filter((x) => fs.existsSync(x)));
    } else if (process.platform === 'linux') {
        candidates.push('libmagic.so.1');
    }
    candidates.push(`libmagic.1.${suffix}`, `libmagic.${suffix}`);

    return candidates;
}

let libmagic: {
    ffi: typeof import('node:ffi');
    handle: bigint;
    fns: import('node:ffi').WrappedFunctionsFromDefinitions<typeof LIBMAGIC_SIGNATURES>;
} | undefined;

function readyLibmagic() {
    if (libmagic) {
        return libmagic;
    }
    // Loaded on first use: node:ffi is experimental and prints a warning when loaded.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ffi: typeof import('node:ffi') = require('node:ffi');

    let lastError: unknown;
    for (const path of libmagicCandidates(ffi.suffix)) {
        let fns;
        try {
            fns = ffi.dlopen(path, LIBMAGIC_SIGNATURES).functions;
        } catch (err) {
            lastError = err;
            continue;
        }
        const handle = fns.magic_open(MAGIC_MIME | MAGIC_SYMLINK | MAGIC_NO_CHECK_COMPRESS);
        if (!handle) {
            throw new Error('libmagic: magic_open failed');
        }
        if (fns.magic_load(handle, 0n) !== 0) {
            throw new Error(`libmagic: ${ffi.toString(fns.magic_error(handle))}`);
        }
        libmagic = { ffi, handle, fns };

        return libmagic;
    }

    throw lastError;
}

function magicResult(ptr: bigint) {
    const { ffi, handle, fns } = libmagic!;
    if (!ptr) {
        throw new Error(`libmagic: ${ffi.toString(fns.magic_error(handle))}`);
    }

    return ffi.toString(ptr);
}

// Extension <-> type tables built from mime-db on first use, the same way the `mime` package builds
// its own: an extension listed by several types goes to the type with the best mime-score (2.x scores).
interface MimeDbEntry {
    source?: string;
    extensions?: string[];
}

const FACET_SCORES: { [k: string]: number; } = { 'prs.': 100, 'x-': 200, 'x.': 300, 'vnd.': 400 };
const SOURCE_SCORES: { [k: string]: number; } = { nginx: 10, apache: 20, iana: 40 };
const TYPE_SCORES: { [k: string]: number; } = { application: 1, font: 2, audio: 2, video: 3 };

function mimeScore(mimeType: string, source?: string) {
    const m = /^([^/]+)\/([^;]+)/.exec(mimeType);
    if (!m) {
        return 0;
    }
    const facet = /^([a-z]+\.|x-)/.exec(m[2])?.[1];

    return (FACET_SCORES[facet!] || 900) + (SOURCE_SCORES[source!] || 30) + (TYPE_SCORES[m[1]] || 0) +
        1 - mimeType.length / 100;
}

let mimeTables: { extToType: Map<string, string>; typeToExts: Map<string, string[]>; } | undefined;

function readyMimeTables() {
    if (mimeTables) {
        return mimeTables;
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const db: { [type: string]: MimeDbEntry; } = require('mime-db');
    const extToType = new Map<string, string>();
    const typeToExts = new Map<string, string[]>();
    const extScore = new Map<string, number>();
    for (const [type, entry] of Object.entries(db)) {
        if (!entry.extensions?.length) {
            continue;
        }
        typeToExts.set(type, entry.extensions);
        const score = mimeScore(type, entry.source);
        for (const ext of entry.extensions) {
            if (!((extScore.get(ext) ?? -1) > score)) {
                extScore.set(ext, score);
                extToType.set(ext, type);
            }
        }
    }
    mimeTables = { extToType, typeToExts };

    return mimeTables;
}

// Extra type -> extensions definitions, consulted before mime-db.
export const CUSTOM_MIME: { [key: string]: string[]; } = {};

function extsOfMime(mimeType: string): string[] | undefined {
    const type = mimeType.toLowerCase();
    for (const [k, v] of Object.entries(CUSTOM_MIME)) {
        if (k.toLowerCase() === type) {
            return v.map((x) => x.toLowerCase());
        }
    }

    return readyMimeTables().typeToExts.get(type);
}

export function mimeTypeCompatible(thisMimeType: string, thatMimeType: string, sharedExt?: string) {
    if (thisMimeType === thatMimeType) {
        return true;
    }
    const thisExts = extsOfMime(thisMimeType) || [];
    const thatExts = extsOfMime(thatMimeType) || [];
    const intersection = _.intersection(thisExts, thatExts);
    if (intersection.length === 0) {
        return false;
    }
    if (sharedExt) {
        if (intersection.indexOf(sharedExt) >= 0) {
            return true;
        } else {
            return false;
        }
    } else {
        return false;
    }
}

/**
 * Type of a file extension; also takes a file name or path. Null when unknown.
 */
export function mimeOfExt(ext: string): string | null {
    const path = String(ext);
    const last = path.replace(/^.*[/\\]/, '').toLowerCase();
    const extension = last.replace(/^.*\./, '');
    const hasPath = last.length < path.length;
    const hasDot = extension.length < last.length - 1;
    if (!hasDot && hasPath) {
        return null;
    }
    for (const [type, exts] of Object.entries(CUSTOM_MIME)) {
        if (exts.some((x) => x.toLowerCase() === extension)) {
            return type.toLowerCase();
        }
    }

    return readyMimeTables().extToType.get(extension) || null;
}

/**
 * Default file extension of a mime type (parameters ignored). Null when unknown.
 */
export function extOfMime(mimeType: string): string | null {
    const type = /^\s*([^;\s]*)/.exec(String(mimeType))?.[1];

    return (type && extsOfMime(type)?.[0]) || null;
}

export async function detectFile(path: string) {
    const { handle, fns } = readyLibmagic();

    return magicResult(fns.magic_file(handle, path));
}

export async function detectBuff(buff: Buffer) {
    const { handle, fns } = readyLibmagic();

    return magicResult(fns.magic_buffer(handle, buff, BigInt(buff.byteLength)));
}

export async function mimeOf(data: string | Buffer) {
    let result;
    if (typeof data === 'string') {
        result = await detectFile(data);
    } else {
        result = await detectBuff(data);
    }
    const vec = parseContentType(result || 'application/octet-stream');
    if (!vec) {
        throw new Error('Unable to detect mime');
    }

    return vec;
}

export interface MIMEVec {
    mediaType: string;
    subType: string;
    suffix?: string;
    attrs?: { [k: string]: string; };
}

function isWordCode(c: number) {
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

/** Non-empty token of [0-9A-Za-z_] (and `-`, only when allowHyphen), not starting or ending with `-` */
function isToken(str: string, allowHyphen: boolean) {
    const n = str.length;
    if (!n) {
        return false;
    }
    for (let i = 0; i < n; i++) {
        const c = str.charCodeAt(i);
        if (isWordCode(c)) {
            continue;
        }
        if (allowHyphen && c === 45 && i > 0 && i < n - 1) {
            continue;
        }
        return false;
    }

    return true;
}

/** Dot separated tokens, e.g. `vnd.api`, `x-www-form-urlencoded` */
function isDottedToken(str: string) {
    for (const seg of str.split('.')) {
        if (!isToken(seg, true)) {
            return false;
        }
    }

    return true;
}

export function restoreContentType(mimeVec: MIMEVec) {
    if (!mimeVec) {
        return '';
    }
    let attrsLiteral = '';
    if (mimeVec.attrs) {
        for (const [k, v] of Object.entries(mimeVec.attrs)) {
            attrsLiteral += `; ${k}=${v}`;
        }
    }

    return (
        `${mimeVec.mediaType || 'application'}/${mimeVec.subType || 'octet-stream'}` +
        `${mimeVec.suffix ? '+' + mimeVec.suffix : ''}` +
        `${attrsLiteral}`
    );
}

export function parseContentType(mimeStr: string): MIMEVec | null {
    // Linear scan with indexOf/slice only, no regexp is ever executed on the untrusted input.
    if (typeof mimeStr !== 'string') {
        return null;
    }
    const slashAt = mimeStr.indexOf('/');
    if (slashAt < 0) {
        return null;
    }
    const mediaType = mimeStr.slice(0, slashAt);
    if (mediaType !== '*' && !isToken(mediaType, false)) {
        return null;
    }

    const semiAt = mimeStr.indexOf(';', slashAt + 1);
    const typeParamText = semiAt < 0 ? '' : mimeStr.slice(semiAt + 1);
    if (semiAt >= 0) {
        for (let i = 0; i < typeParamText.length; i++) {
            const c = typeParamText.charCodeAt(i);
            // Same as `.` in regexp: line terminators are not allowed
            if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) {
                return null;
            }
        }
    }

    const body = mimeStr.slice(slashAt + 1, semiAt < 0 ? undefined : semiAt);
    const plusAt = body.indexOf('+');
    const subType = plusAt < 0 ? body : body.slice(0, plusAt);
    const suffix = plusAt < 0 ? undefined : body.slice(plusAt + 1);
    if (subType !== '*' && !isDottedToken(subType)) {
        return null;
    }
    if (suffix !== undefined && !isDottedToken(suffix)) {
        return null;
    }

    const attrs: { [k: string]: string; } = {};
    for (const vec of typeParamText.split(';')) {
        const [k, _v] = vec.split('=');
        const key = k?.trim();
        const v = _.trim(_v, '" \t\n');
        if (key && v) {
            attrs[key.toLowerCase()] = v;
        }
    }

    return {
        mediaType: mediaType.toLowerCase(),
        subType: subType.toLowerCase(),
        suffix: suffix ? suffix.toLowerCase() : suffix,
        attrs,
    };
}
