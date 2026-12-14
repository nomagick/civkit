// AWS Signature Version 4, as used by S3 (and STS): header signing and presigned URLs.
import { createHash, createHmac } from 'crypto';

export const ALGORITHM = 'AWS4-HMAC-SHA256';
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
export const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

export interface Credentials {
    accessKey: string;
    secretKey: string;
    sessionToken?: string;
}

/** RFC 3986 percent-encoding, the flavour SigV4 wants. */
export function uriEscape(s: string) {
    return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** RFC 3986 encoding of an object key, keeping `/`. */
export function uriResourceEscape(s: string) {
    return uriEscape(s).replace(/%2F/g, '/');
}

export function sha256Hex(data: string | Buffer) {
    return createHash('sha256').update(data).digest('hex');
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Sorted, encoded query string; undefined values are dropped, empty ones kept as `k=`. */
export function canonicalQuery(query: Record<string, string | undefined> = {}) {
    return Object.entries(query)
        .filter((x): x is [string, string] => x[1] !== undefined)
        .map(([k, v]) => [uriEscape(k), uriEscape(v)])
        .sort(([ak, av], [bk, bv]) => byCodePoint(ak, bk) || byCodePoint(av, bv))
        .map(([k, v]) => `${k}=${v}`)
        .join('&');
}

/** yyyymmddThhmmssZ */
export function amzDate(d: Date = new Date()) {
    return d.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

const signingKeys = new Map<string, Buffer>();

function signingKey(secretKey: string, date: string, region: string, service: string) {
    const id = `${secretKey}\0${date}\0${region}\0${service}`;
    let key = signingKeys.get(id);
    if (!key) {
        const kDate = createHmac('sha256', `AWS4${secretKey}`).update(date).digest();
        const kRegion = createHmac('sha256', kDate).update(region).digest();
        const kService = createHmac('sha256', kRegion).update(service).digest();
        key = createHmac('sha256', kService).update('aws4_request').digest();
        if (signingKeys.size > 64) {
            signingKeys.clear();
        }
        signingKeys.set(id, key);
    }

    return key;
}

// Headers that proxies or the HTTP stack may change, so they stay out of the signature.
const UNSIGNED_HEADERS = new Set(['authorization', 'content-length', 'user-agent', 'connection', 'expect', 'transfer-encoding']);

function canonicalHeaders(headers: Record<string, string>) {
    const entries = Object.entries(headers)
        .map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')] as const)
        .filter(([k]) => !UNSIGNED_HEADERS.has(k))
        .sort(([a], [b]) => byCodePoint(a, b));

    return {
        canonical: entries.map(([k, v]) => `${k}:${v}\n`).join(''),
        signed: entries.map(([k]) => k).join(';'),
    };
}

export interface SignInput {
    method: string;
    host: string;
    /** Already URI-encoded path, without query. */
    path: string;
    query?: Record<string, string | undefined>;
    headers?: Record<string, string>;
    /** Hex sha256 of the body, or UNSIGNED-PAYLOAD. */
    payloadHash?: string;
    region: string;
    service?: string;
    credentials: Credentials;
    date?: Date;
}

/** Signs a request; returns the headers to send (input headers plus host, x-amz-* and authorization). */
export function signRequest(input: SignInput): Record<string, string> {
    const service = input.service || 's3';
    const datetime = amzDate(input.date);
    const date = datetime.slice(0, 8);
    const payloadHash = input.payloadHash || EMPTY_SHA256;
    const headers: Record<string, string> = {
        ...input.headers,
        host: input.host,
        'x-amz-date': datetime,
        'x-amz-content-sha256': payloadHash,
    };
    if (input.credentials.sessionToken) {
        headers['x-amz-security-token'] = input.credentials.sessionToken;
    }
    const { canonical, signed } = canonicalHeaders(headers);
    const canonicalRequest = [input.method, input.path, canonicalQuery(input.query), canonical, signed, payloadHash].join('\n');
    const scope = `${date}/${input.region}/${service}/aws4_request`;
    const stringToSign = [ALGORITHM, datetime, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = createHmac('sha256', signingKey(input.credentials.secretKey, date, input.region, service))
        .update(stringToSign).digest('hex');
    headers.authorization = `${ALGORITHM} Credential=${input.credentials.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;

    return headers;
}

/** Presigns a request; returns the full query string (input query plus X-Amz-*). */
export function presign(input: SignInput & { expires: number; }): string {
    const service = input.service || 's3';
    const datetime = amzDate(input.date);
    const date = datetime.slice(0, 8);
    const scope = `${date}/${input.region}/${service}/aws4_request`;
    const { canonical, signed } = canonicalHeaders({ ...input.headers, host: input.host });
    const query: Record<string, string | undefined> = {
        ...input.query,
        'X-Amz-Algorithm': ALGORITHM,
        'X-Amz-Credential': `${input.credentials.accessKey}/${scope}`,
        'X-Amz-Date': datetime,
        'X-Amz-Expires': String(input.expires),
        'X-Amz-SignedHeaders': signed,
        'X-Amz-Security-Token': input.credentials.sessionToken,
    };
    const canonicalRequest = [input.method, input.path, canonicalQuery(query), canonical, signed, UNSIGNED_PAYLOAD].join('\n');
    const stringToSign = [ALGORITHM, datetime, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = createHmac('sha256', signingKey(input.credentials.secretKey, date, input.region, service))
        .update(stringToSign).digest('hex');

    return `${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
}
