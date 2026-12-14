// A full S3 client on node:http(s), with no dependencies: buckets (incl. versioning), objects (get with ranges and
// conditions, put with automatic multipart, copy, move, stat, delete), listings (objects, versions, multipart
// uploads, parts), manual multipart, presigned URLs, SSE-C (pass its headers) and STS session tokens.
// Feature coverage follows s3mini (MIT, https://github.com/good-lly/s3mini); the code is our own.
import http from 'http';
import https from 'https';
import fs from 'fs';
import { createHash } from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import {
    Credentials, EMPTY_SHA256, UNSIGNED_PAYLOAD, presign, sha256Hex, signRequest, uriEscape, uriResourceEscape,
} from './sigv4';
import { XmlNode, escapeXml, parseXml } from './xml';

export interface S3ClientOptions {
    /** Host name or IP of the service, without protocol, e.g. `s3.us-west-2.amazonaws.com` or `127.0.0.1`. */
    endPoint: string;
    port?: number;
    /** Defaults to true. */
    useSSL?: boolean;
    accessKey: string;
    secretKey: string;
    sessionToken?: string;
    /** Defaults to `us-east-1`. */
    region?: string;
    /**
     * Address buckets as `host/bucket` (true, the default) or as `bucket.host` (false).
     * Amazon endpoints always use `bucket.host`, except for dotted bucket names over https.
     */
    pathStyle?: boolean;
    /** Uploads larger than this go multipart, in parts of this size. Default 16 MiB, at least 5 MiB. */
    partSize?: number;
    /** Parts uploaded at the same time. Default 4. */
    uploadConcurrency?: number;
    /** Abort each request (not its body transfer) after this many milliseconds. */
    requestTimeout?: number;
    /** Retries for requests whose body can be replayed, on network errors and 5xx. Default 3. */
    retries?: number;
    agent?: http.Agent;
}

/** Headers for an object: standard ones (Content-Type, Cache-Control, ...) and x-amz-* go as is, anything else as x-amz-meta-*. */
export type ObjectMetadata = Record<string, string | number>;

export type ObjectBody = Buffer | Uint8Array | string | Readable;

/** Extra headers for a request, e.g. SSE-C (`x-amz-server-side-encryption-customer-*`) or conditions (`If-Match`). */
export type ExtraHeaders = Record<string, string>;

export interface RequestOptions {
    headers?: ExtraHeaders;
    signal?: AbortSignal;
}

export interface BucketInfo {
    name: string;
    creationDate: Date;
}

export interface BucketItem {
    /** Object key; absent on common prefixes. */
    name?: string;
    /** Set on common prefixes (listings with a delimiter). */
    prefix?: string;
    size: number;
    etag?: string;
    lastModified?: Date;
    storageClass?: string;
}

export interface ObjectVersionItem {
    name: string;
    versionId: string;
    isLatest: boolean;
    isDeleteMarker: boolean;
    size: number;
    etag?: string;
    lastModified: Date;
}

export interface ObjectStat {
    size: number;
    etag: string;
    lastModified: Date;
    contentType?: string;
    /** Standard and x-amz-* headers of the object; x-amz-meta-* keys lose their prefix. */
    metaData: Record<string, string>;
    versionId: string | null;
}

export interface UploadedObjectInfo {
    etag: string;
    versionId: string | null;
}

export interface UploadedPart {
    partNumber: number;
    etag: string;
}

export interface CopyObjectResult {
    etag: string;
    lastModified: Date;
    versionId: string | null;
}

export interface RemoveObjectsError {
    name: string;
    versionId?: string;
    errorCode?: string;
    errorMessage?: string;
}

export type ObjectTarget = string | { name: string; versionId?: string; };

export class S3Error extends Error {
    override name = 'S3Error';
    constructor(
        message: string,
        public code: string,
        public statusCode: number,
        public requestId?: string,
        public resource?: string,
        public hostId?: string,
    ) {
        super(message);
    }
}

interface S3Request {
    method: string;
    bucket?: string;
    key?: string;
    query?: Record<string, string | undefined>;
    headers?: Record<string, string | number | undefined>;
    body?: Buffer | Readable;
    /** Hex sha256 of a streamed body; streams are sent unsigned otherwise. */
    payloadSha256?: string;
    signal?: AbortSignal;
    /** Statuses to hand back instead of throwing. */
    tolerate?: number[];
}

export interface S3Response {
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    body: http.IncomingMessage;
}

const MIN_PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_PART_SIZE = 16 * 1024 * 1024;
const MAX_PRESIGN_SECONDS = 7 * 24 * 3600;
const DELETE_BATCH_SIZE = 1000;
const META_PREFIX = 'x-amz-meta-';
const STANDARD_HEADERS = new Set([
    'content-type', 'cache-control', 'content-encoding', 'content-disposition', 'content-language', 'expires',
    'x-amz-website-redirect-location', 'if-none-match', 'if-match', 'x-amz-storage-class', 'x-amz-tagging',
]);
const RETRY_STATUSES = new Set([500, 502, 503, 504]);

export function isAmzHeader(key: string) {
    const k = key.toLowerCase();

    return k.startsWith('x-amz-');
}

/** Maps metadata to request headers. */
export function metadataHeaders(meta: ObjectMetadata = {}) {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta)) {
        headers[isAmzHeader(k) || STANDARD_HEADERS.has(k.toLowerCase()) ? k : `${META_PREFIX}${k}`] = String(v);
    }

    return headers;
}

export function stripQuotes(s?: string | null) {
    return (s || '').replace(/^("|&quot;|&#34;)|("|&quot;|&#34;)$/g, '');
}

function header(headers: http.IncomingHttpHeaders, name: string) {
    const v = headers[name];

    return Array.isArray(v) ? v.join(',') : v;
}

function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks);
}

/** Cuts a stream into partSize buffers (the last one shorter). */
async function* chunked(stream: Readable, partSize: number): AsyncGenerator<Buffer> {
    let pending: Buffer[] = [];
    let pendingSize = 0;
    for await (const c of stream) {
        let chunk: Buffer = Buffer.isBuffer(c) ? c : Buffer.from(c);
        while (chunk.length) {
            const take = Math.min(chunk.length, partSize - pendingSize);
            pending.push(chunk.subarray(0, take));
            pendingSize += take;
            chunk = chunk.subarray(take);
            if (pendingSize === partSize) {
                yield Buffer.concat(pending);
                pending = [];
                pendingSize = 0;
            }
        }
    }
    if (pendingSize) {
        yield Buffer.concat(pending);
    }
}

export class S3Client {
    readonly options: Required<Pick<S3ClientOptions, 'region' | 'useSSL' | 'partSize' | 'uploadConcurrency' | 'retries'>> & S3ClientOptions;

    constructor(options: S3ClientOptions) {
        if (!options.endPoint) {
            throw new TypeError('endPoint is required');
        }
        this.options = {
            ...options,
            region: options.region || 'us-east-1',
            useSSL: options.useSSL ?? true,
            partSize: options.partSize ?? DEFAULT_PART_SIZE,
            uploadConcurrency: options.uploadConcurrency ?? 4,
            retries: options.retries ?? 3,
        };
        if (this.options.partSize < MIN_PART_SIZE) {
            throw new RangeError(`partSize must be at least ${MIN_PART_SIZE}`);
        }
    }

    get region() {
        return this.options.region;
    }

    protected get credentials(): Credentials {
        return { accessKey: this.options.accessKey, secretKey: this.options.secretKey, sessionToken: this.options.sessionToken };
    }

    protected isVirtualHost(bucket?: string) {
        if (!bucket) {
            return false;
        }
        const { endPoint, useSSL, pathStyle } = this.options;
        if (useSSL && bucket.includes('.')) {
            return false;
        }

        return /(^|\.)amazonaws\.com(\.cn)?$/i.test(endPoint) || pathStyle === false;
    }

    /** Host (with non-default port) and encoded path of a bucket / object. */
    protected address(bucket?: string, key?: string) {
        const { endPoint, port, useSSL } = this.options;
        const hostPort = port && port !== (useSSL ? 443 : 80) ? `${endPoint}:${port}` : endPoint;
        const keyPath = key ? `/${uriResourceEscape(key)}` : '';
        if (this.isVirtualHost(bucket)) {
            return { hostname: `${bucket}.${endPoint}`, host: `${bucket}.${hostPort}`, path: keyPath || '/' };
        }

        return { hostname: endPoint, host: hostPort, path: bucket ? `/${uriEscape(bucket)}${keyPath}` : '/' };
    }

    /** Sends one signed request, without retries or error mapping. */
    protected send(req: S3Request): Promise<S3Response> {
        const { hostname, host, path } = this.address(req.bucket, req.key);
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers || {})) {
            if (v !== undefined) {
                headers[k.toLowerCase()] = String(v);
            }
        }
        const body = req.body;
        let payloadHash: string;
        if (Buffer.isBuffer(body)) {
            payloadHash = sha256Hex(body);
            headers['content-length'] = String(body.length);
        } else if (body) {
            payloadHash = req.payloadSha256 || UNSIGNED_PAYLOAD;
        } else {
            payloadHash = EMPTY_SHA256;
            if (['PUT', 'POST'].includes(req.method)) {
                headers['content-length'] = '0';
            }
        }
        const signed = signRequest({
            method: req.method, host, path, query: req.query, headers, payloadHash,
            region: this.region, credentials: this.credentials,
        });
        const search = Object.entries(req.query || {}).filter(([, v]) => v !== undefined).length ?
            `?${Object.entries(req.query!).filter(([, v]) => v !== undefined).map(([k, v]) => `${uriEscape(k)}=${uriEscape(v!)}`).join('&')}` : '';
        const signals = [req.signal, this.options.requestTimeout ? AbortSignal.timeout(this.options.requestTimeout) : undefined]
            .filter((x): x is AbortSignal => !!x);

        return new Promise<S3Response>((resolve, reject) => {
            const outgoing = (this.options.useSSL ? https : http).request({
                hostname,
                port: this.options.port,
                method: req.method,
                path: `${path}${search}`,
                headers: signed,
                agent: this.options.agent,
                signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
            }, (res) => resolve({ statusCode: res.statusCode || 0, headers: res.headers, body: res }));
            outgoing.once('error', reject);
            if (body instanceof Readable) {
                body.once('error', (err) => outgoing.destroy(err));
                body.pipe(outgoing);
            } else {
                outgoing.end(body);
            }
        });
    }

    protected async toError(res: S3Response, req: S3Request): Promise<S3Error> {
        const text = (await readAll(res.body)).toString('utf-8');
        const resource = req.bucket ? `/${req.bucket}${req.key ? `/${req.key}` : ''}` : '/';
        const requestId = header(res.headers, 'x-amz-request-id');
        if (text.includes('<Error')) {
            try {
                return this.xmlError(parseXml(text), res.statusCode, resource);
            } catch {
                // Not XML after all: fall through.
            }
        }
        const code = ({ 301: 'PermanentRedirect', 304: 'NotModified', 400: 'BadRequest', 403: 'AccessDenied', 404: 'NotFound', 412: 'PreconditionFailed' } as Record<number, string>)[res.statusCode] ||
            `HTTP${res.statusCode}`;

        return new S3Error(`S3 request failed with ${res.statusCode}`, code, res.statusCode, requestId, resource);
    }

    protected xmlError(el: XmlNode, statusCode: number, resource?: string) {
        return new S3Error(
            el.get('Message') || `S3 request failed with ${statusCode}`,
            el.get('Code') || `HTTP${statusCode}`,
            statusCode,
            el.get('RequestId'),
            el.get('Resource') || resource,
            el.get('HostId'),
        );
    }

    /**
     * Sends a request, retrying network errors and 5xx when the body can be replayed, and throws S3Error
     * on any other non-2xx status (unless tolerated). The caller consumes the response body.
     */
    async request(req: S3Request): Promise<S3Response> {
        const attempts = req.body instanceof Readable ? 1 : 1 + this.options.retries;
        for (let attempt = 1; ; attempt++) {
            let res: S3Response;
            try {
                res = await this.send(req);
            } catch (err: any) {
                if (attempt < attempts && !req.signal?.aborted && err?.name !== 'AbortError') {
                    await delay(100 * 2 ** attempt);
                    continue;
                }
                throw err;
            }
            if ((res.statusCode >= 200 && res.statusCode < 300) || req.tolerate?.includes(res.statusCode)) {
                return res;
            }
            if (RETRY_STATUSES.has(res.statusCode) && attempt < attempts) {
                res.body.resume();
                await delay(100 * 2 ** attempt);
                continue;
            }
            throw await this.toError(res, req);
        }
    }

    protected async requestXml(req: S3Request) {
        const res = await this.request(req);
        const text = (await readAll(res.body)).toString('utf-8');
        const el = parseXml(text);
        // CompleteMultipartUpload and CopyObject can fail with a 200 carrying an <Error>.
        if (el.name === 'Error') {
            throw this.xmlError(el, res.statusCode);
        }

        return { res, el };
    }

    protected async requestVoid(req: S3Request) {
        const res = await this.request(req);
        res.body.resume();

        return res;
    }

    // ---------------------------------------------------------------- buckets

    async listBuckets(): Promise<BucketInfo[]> {
        const { el } = await this.requestXml({ method: 'GET' });

        return (el.child('Buckets')?.all('Bucket') || []).map((x) => ({
            name: x.get('Name')!,
            creationDate: new Date(x.get('CreationDate')!),
        }));
    }

    async bucketExists(bucket: string) {
        const res = await this.request({ method: 'HEAD', bucket, tolerate: [404] });
        res.body.resume();

        return res.statusCode !== 404;
    }

    /** Creates a bucket; no LocationConstraint is sent for us-east-1, which S3 rejects. */
    async makeBucket(bucket: string, region: string = this.region) {
        const body = region === 'us-east-1' ? undefined : Buffer.from(
            '<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
            `<LocationConstraint>${escapeXml(region)}</LocationConstraint></CreateBucketConfiguration>`
        );
        await this.requestVoid({ method: 'PUT', bucket, body });
    }

    /** Removes an (empty) bucket. */
    async removeBucket(bucket: string) {
        await this.requestVoid({ method: 'DELETE', bucket });
    }

    async getBucketVersioning(bucket: string): Promise<'Enabled' | 'Suspended' | 'Off'> {
        const { el } = await this.requestXml({ method: 'GET', bucket, query: { versioning: '' } });

        return (el.get('Status') as 'Enabled' | 'Suspended' | undefined) || 'Off';
    }

    async setBucketVersioning(bucket: string, status: 'Enabled' | 'Suspended') {
        await this.requestVoid({
            method: 'PUT', bucket, query: { versioning: '' },
            headers: { 'Content-Type': 'application/xml' },
            body: Buffer.from(`<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>${status}</Status></VersioningConfiguration>`),
        });
    }

    // ---------------------------------------------------------------- reading objects

    protected toStat(headers: http.IncomingHttpHeaders): ObjectStat {
        const metaData: Record<string, string> = {};
        for (const k of Object.keys(headers)) {
            if (isAmzHeader(k) || STANDARD_HEADERS.has(k)) {
                metaData[k.startsWith(META_PREFIX) ? k.slice(META_PREFIX.length) : k] = header(headers, k)!;
            }
        }
        const range = header(headers, 'content-range')?.match(/\/(\d+)$/);

        return {
            size: range ? Number(range[1]) : Number(header(headers, 'content-length') || 0),
            etag: stripQuotes(header(headers, 'etag')),
            lastModified: new Date(header(headers, 'last-modified')!),
            contentType: header(headers, 'content-type'),
            metaData,
            versionId: header(headers, 'x-amz-version-id') || null,
        };
    }

    /** HEAD of an object; throws S3Error `NotFound` when it does not exist. */
    async statObject(bucket: string, key: string, options: RequestOptions & { versionId?: string; } = {}): Promise<ObjectStat> {
        const res = await this.requestVoid({
            method: 'HEAD', bucket, key, query: { versionId: options.versionId }, headers: options.headers, signal: options.signal,
        });

        return this.toStat(res.headers);
    }

    async objectExists(bucket: string, key: string, options: RequestOptions & { versionId?: string; } = {}) {
        const res = await this.request({
            method: 'HEAD', bucket, key, query: { versionId: options.versionId }, headers: options.headers, signal: options.signal, tolerate: [404],
        });
        res.body.resume();

        return res.statusCode !== 404;
    }

    /**
     * GET an object (or a byte range of it: `range: { start, end }`, end inclusive). The response body is the
     * stream; stat() of the same response is `toStat(res.headers)`. Conditions go in `headers` (If-Match, ...).
     */
    async getObject(
        bucket: string, key: string,
        options: RequestOptions & { versionId?: string; range?: { start: number; end?: number; }; } = {},
    ): Promise<S3Response & { stat: ObjectStat; }> {
        const headers: ExtraHeaders = { ...options.headers };
        if (options.range) {
            headers.Range = `bytes=${options.range.start}-${options.range.end ?? ''}`;
        }
        const res = await this.request({
            method: 'GET', bucket, key, query: { versionId: options.versionId }, headers, signal: options.signal,
        });

        return { ...res, stat: this.toStat(res.headers) };
    }

    async getObjectBuffer(bucket: string, key: string, options?: Parameters<S3Client['getObject']>[2]) {
        return readAll((await this.getObject(bucket, key, options)).body);
    }

    async getObjectText(bucket: string, key: string, options?: Parameters<S3Client['getObject']>[2]) {
        return (await this.getObjectBuffer(bucket, key, options)).toString('utf-8');
    }

    async getObjectJSON<T = unknown>(bucket: string, key: string, options?: Parameters<S3Client['getObject']>[2]): Promise<T> {
        return JSON.parse(await this.getObjectText(bucket, key, options));
    }

    /** Downloads an object to a file; the file only appears once the download is complete. */
    async fGetObject(bucket: string, key: string, filePath: string, options?: Parameters<S3Client['getObject']>[2]) {
        const res = await this.getObject(bucket, key, options);
        const partPath = `${filePath}.${process.pid}.${Date.now()}.part`;
        try {
            await pipeline(res.body, fs.createWriteStream(partPath));
            await fs.promises.rename(partPath, filePath);
        } catch (err) {
            await fs.promises.rm(partPath, { force: true });
            throw err;
        }

        return res.stat;
    }

    // ---------------------------------------------------------------- writing objects

    /**
     * Uploads an object. Buffers up to partSize, and streams of known `size` up to partSize, go in one PUT;
     * anything larger, or a stream of unknown size that turns out larger, goes multipart.
     * `sha256` (hex) signs a streamed single PUT; otherwise streams go unsigned.
     */
    async putObject(
        bucket: string, key: string, body: ObjectBody,
        options: RequestOptions & { size?: number; metadata?: ObjectMetadata; sha256?: string; } = {},
    ): Promise<UploadedObjectInfo> {
        const headers = { ...metadataHeaders(options.metadata), ...options.headers };
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/octet-stream';
        }
        const partSize = this.options.partSize;
        const data = typeof body === 'string' ? Buffer.from(body) :
            body instanceof Uint8Array && !Buffer.isBuffer(body) ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : body;

        if (Buffer.isBuffer(data)) {
            if (data.length <= partSize) {
                return this.putSingle(bucket, key, data, headers, options.signal);
            }

            return this.multipartUpload(bucket, key, (function* () {
                for (let i = 0; i < data.length; i += partSize) {
                    yield data.subarray(i, i + partSize);
                }
            })(), headers, options.signal);
        }

        if (options.size !== undefined && options.size <= partSize) {
            const res = await this.requestVoid({
                method: 'PUT', bucket, key, body: data, payloadSha256: options.sha256, signal: options.signal,
                headers: { ...headers, 'Content-Length': options.size },
            });

            return { etag: stripQuotes(header(res.headers, 'etag')), versionId: header(res.headers, 'x-amz-version-id') || null };
        }

        // Unknown or large size: look at the first two parts to choose between a single PUT and multipart.
        const parts = chunked(data, partSize);
        const first = await parts.next();
        if (first.done) {
            return this.putSingle(bucket, key, Buffer.alloc(0), headers, options.signal);
        }
        const second = await parts.next();
        if (second.done) {
            return this.putSingle(bucket, key, first.value, headers, options.signal);
        }

        return this.multipartUpload(bucket, key, (async function* () {
            yield first.value;
            yield second.value;
            yield* parts;
        })(), headers, options.signal);
    }

    protected async putSingle(bucket: string, key: string, body: Buffer, headers: ExtraHeaders, signal?: AbortSignal) {
        const res = await this.requestVoid({ method: 'PUT', bucket, key, body, headers, signal });

        return { etag: stripQuotes(header(res.headers, 'etag')), versionId: header(res.headers, 'x-amz-version-id') || null };
    }

    async fPutObject(bucket: string, key: string, filePath: string, options: RequestOptions & { metadata?: ObjectMetadata; sha256?: string; } = {}) {
        const { size } = await fs.promises.stat(filePath);

        return this.putObject(bucket, key, fs.createReadStream(filePath), { ...options, size });
    }

    /** Uploads parts with `uploadConcurrency` in flight; aborts the upload on failure. */
    protected async multipartUpload(
        bucket: string, key: string, parts: Iterable<Buffer> | AsyncIterable<Buffer>, headers: ExtraHeaders, signal?: AbortSignal,
    ): Promise<UploadedObjectInfo> {
        const uploadId = await this.initiateMultipartUpload(bucket, key, { headers, signal });
        // SSE-C headers must accompany every part too.
        const partHeaders = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase().startsWith('x-amz-server-side-encryption-customer-')));
        try {
            const done: UploadedPart[] = [];
            const inflight = new Set<Promise<void>>();
            let partNumber = 0;
            for await (const part of parts) {
                partNumber += 1;
                const p = this.uploadPart(bucket, key, uploadId, partNumber, part, { headers: partHeaders, signal })
                    .then((r) => {
                        done.push(r);
                    });
                p.catch(() => undefined);
                inflight.add(p);
                p.finally(() => inflight.delete(p)).catch(() => undefined);
                if (inflight.size >= this.options.uploadConcurrency) {
                    await Promise.race(inflight);
                }
            }
            await Promise.all(inflight);

            const r = await this.completeMultipartUpload(bucket, key, uploadId, done, { signal });

            return { etag: r.etag, versionId: r.versionId };
        } catch (err) {
            await this.abortMultipartUpload(bucket, key, uploadId).catch(() => undefined);
            throw err;
        }
    }

    async initiateMultipartUpload(bucket: string, key: string, options: RequestOptions & { metadata?: ObjectMetadata; } = {}) {
        const headers = { ...metadataHeaders(options.metadata), ...options.headers };
        const { el } = await this.requestXml({ method: 'POST', bucket, key, query: { uploads: '' }, headers, signal: options.signal });
        const uploadId = el.get('UploadId');
        if (!uploadId) {
            throw new S3Error('No UploadId in InitiateMultipartUpload response', 'InvalidResponse', 200);
        }

        return uploadId;
    }

    async uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, data: Buffer, options: RequestOptions = {}): Promise<UploadedPart> {
        const res = await this.requestVoid({
            method: 'PUT', bucket, key, query: { partNumber: String(partNumber), uploadId }, body: data,
            headers: options.headers, signal: options.signal,
        });

        return { partNumber, etag: stripQuotes(header(res.headers, 'etag')) };
    }

    async completeMultipartUpload(bucket: string, key: string, uploadId: string, parts: UploadedPart[], options: RequestOptions = {}) {
        const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
        const body = Buffer.from(
            '<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
            sorted.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${escapeXml(p.etag)}"</ETag></Part>`).join('') +
            '</CompleteMultipartUpload>'
        );
        const { res, el } = await this.requestXml({
            method: 'POST', bucket, key, query: { uploadId }, body,
            headers: { 'Content-Type': 'application/xml', ...options.headers }, signal: options.signal,
        });

        return {
            etag: stripQuotes(el.get('ETag')),
            location: el.get('Location'),
            versionId: header(res.headers, 'x-amz-version-id') || null,
        };
    }

    async abortMultipartUpload(bucket: string, key: string, uploadId: string, options: RequestOptions = {}) {
        await this.requestVoid({ method: 'DELETE', bucket, key, query: { uploadId }, headers: options.headers, signal: options.signal });
    }

    /** In-progress multipart uploads under a key prefix (MinIO only matches an exact object key). */
    async *listMultipartUploads(bucket: string, prefix?: string): AsyncGenerator<{ key: string; uploadId: string; initiated: Date; }> {
        let keyMarker: string | undefined;
        let uploadIdMarker: string | undefined;
        do {
            const { el } = await this.requestXml({
                method: 'GET', bucket,
                query: { uploads: '', prefix, 'key-marker': keyMarker, 'upload-id-marker': uploadIdMarker },
            });
            for (const u of el.all('Upload')) {
                yield { key: u.get('Key')!, uploadId: u.get('UploadId')!, initiated: new Date(u.get('Initiated')!) };
            }
            const truncated = el.get('IsTruncated') === 'true';
            keyMarker = truncated ? el.get('NextKeyMarker') : undefined;
            uploadIdMarker = truncated ? el.get('NextUploadIdMarker') : undefined;
        } while (keyMarker);
    }

    async *listParts(bucket: string, key: string, uploadId: string): AsyncGenerator<UploadedPart & { size: number; lastModified: Date; }> {
        let marker: string | undefined;
        do {
            const { el } = await this.requestXml({
                method: 'GET', bucket, key, query: { uploadId, 'part-number-marker': marker },
            });
            for (const p of el.all('Part')) {
                yield {
                    partNumber: Number(p.get('PartNumber')),
                    etag: stripQuotes(p.get('ETag')),
                    size: Number(p.get('Size') || 0),
                    lastModified: new Date(p.get('LastModified')!),
                };
            }
            marker = el.get('IsTruncated') === 'true' ? el.get('NextPartNumberMarker') : undefined;
        } while (marker);
    }

    /**
     * Server-side copy. Metadata is copied unless `metadata` is given (then it replaces it).
     * Source SSE-C goes in headers as `x-amz-copy-source-server-side-encryption-customer-*`.
     */
    async copyObject(
        source: { bucket: string; key: string; versionId?: string; },
        bucket: string, key: string,
        options: RequestOptions & { metadata?: ObjectMetadata; } = {},
    ): Promise<CopyObjectResult> {
        const copySource = `/${uriEscape(source.bucket)}/${uriResourceEscape(source.key)}${source.versionId ? `?versionId=${uriEscape(source.versionId)}` : ''}`;
        const headers: ExtraHeaders = {
            'x-amz-copy-source': copySource,
            ...(options.metadata ? { 'x-amz-metadata-directive': 'REPLACE', ...metadataHeaders(options.metadata) } : {}),
            ...options.headers,
        };
        const { res, el } = await this.requestXml({ method: 'PUT', bucket, key, headers, signal: options.signal });

        return {
            etag: stripQuotes(el.get('ETag')),
            lastModified: new Date(el.get('LastModified')!),
            versionId: header(res.headers, 'x-amz-version-id') || null,
        };
    }

    /** Copy, then delete the source. */
    async moveObject(
        source: { bucket: string; key: string; versionId?: string; },
        bucket: string, key: string,
        options: RequestOptions & { metadata?: ObjectMetadata; } = {},
    ) {
        const r = await this.copyObject(source, bucket, key, options);
        await this.removeObject(source.bucket, source.key, { versionId: source.versionId, signal: options.signal });

        return r;
    }

    // ---------------------------------------------------------------- deleting objects

    async removeObject(bucket: string, key: string, options: RequestOptions & { versionId?: string; } = {}) {
        const res = await this.requestVoid({
            method: 'DELETE', bucket, key, query: { versionId: options.versionId }, headers: options.headers, signal: options.signal,
        });

        return {
            versionId: header(res.headers, 'x-amz-version-id') || null,
            deleteMarker: header(res.headers, 'x-amz-delete-marker') === 'true',
        };
    }

    /** Deletes objects, 1000 per request; resolves to the objects the service failed to delete. */
    async removeObjects(bucket: string, targets: ObjectTarget[], options: RequestOptions = {}): Promise<RemoveObjectsError[]> {
        const errors: RemoveObjectsError[] = [];
        const normalized = targets.map((t) => (typeof t === 'string' ? { name: t } : t));
        for (let i = 0; i < normalized.length; i += DELETE_BATCH_SIZE) {
            const body = Buffer.from(
                '<Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Quiet>true</Quiet>' +
                normalized.slice(i, i + DELETE_BATCH_SIZE).map((t) => `<Object><Key>${escapeXml(t.name)}</Key>${t.versionId ? `<VersionId>${escapeXml(t.versionId)}</VersionId>` : ''}</Object>`).join('') +
                '</Delete>'
            );
            const { el } = await this.requestXml({
                method: 'POST', bucket, query: { delete: '' }, body, signal: options.signal,
                headers: { 'Content-MD5': createHash('md5').update(body).digest('base64'), 'Content-Type': 'application/xml', ...options.headers },
            });
            for (const e of el.all('Error')) {
                errors.push({ name: e.get('Key')!, versionId: e.get('VersionId'), errorCode: e.get('Code'), errorMessage: e.get('Message') });
            }
        }

        return errors;
    }

    // ---------------------------------------------------------------- listings

    /** One ListObjectsV2 page. */
    async listObjectsPage(bucket: string, options: {
        prefix?: string; delimiter?: string; startAfter?: string; continuationToken?: string; maxKeys?: number; signal?: AbortSignal;
    } = {}) {
        const { el } = await this.requestXml({
            method: 'GET', bucket, signal: options.signal,
            query: {
                'list-type': '2',
                prefix: options.prefix,
                delimiter: options.delimiter,
                'start-after': options.continuationToken ? undefined : options.startAfter,
                'continuation-token': options.continuationToken,
                'max-keys': options.maxKeys === undefined ? undefined : String(options.maxKeys),
            },
        });
        const items: BucketItem[] = el.all('Contents').map((x) => ({
            name: x.get('Key')!,
            size: Number(x.get('Size') || 0),
            etag: stripQuotes(x.get('ETag')),
            lastModified: new Date(x.get('LastModified')!),
            storageClass: x.get('StorageClass'),
        }));
        const prefixes: BucketItem[] = el.all('CommonPrefixes').map((x) => ({ prefix: x.get('Prefix')!, size: 0 }));
        const isTruncated = el.get('IsTruncated') === 'true';

        return { items, prefixes, isTruncated, nextContinuationToken: isTruncated ? el.get('NextContinuationToken') : undefined };
    }

    /** All objects (and common prefixes, with a delimiter) under a prefix, page by page. */
    async *listObjects(bucket: string, options: { prefix?: string; delimiter?: string; startAfter?: string; pageSize?: number; signal?: AbortSignal; } = {}): AsyncGenerator<BucketItem> {
        let continuationToken: string | undefined;
        do {
            const page = await this.listObjectsPage(bucket, { ...options, maxKeys: options.pageSize, continuationToken });
            yield* page.items;
            yield* page.prefixes;
            continuationToken = page.nextContinuationToken;
        } while (continuationToken);
    }

    /** All versions and delete markers under a prefix. */
    async *listObjectVersions(bucket: string, options: { prefix?: string; signal?: AbortSignal; } = {}): AsyncGenerator<ObjectVersionItem> {
        let keyMarker: string | undefined;
        let versionIdMarker: string | undefined;
        do {
            const { el } = await this.requestXml({
                method: 'GET', bucket, signal: options.signal,
                query: { versions: '', prefix: options.prefix, 'key-marker': keyMarker, 'version-id-marker': versionIdMarker },
            });
            const entries = el.children.filter((x) => x.name === 'Version' || x.name === 'DeleteMarker');
            for (const x of entries) {
                yield {
                    name: x.get('Key')!,
                    versionId: x.get('VersionId')!,
                    isLatest: x.get('IsLatest') === 'true',
                    isDeleteMarker: x.name === 'DeleteMarker',
                    size: Number(x.get('Size') || 0),
                    etag: x.get('ETag') ? stripQuotes(x.get('ETag')) : undefined,
                    lastModified: new Date(x.get('LastModified')!),
                };
            }
            const truncated = el.get('IsTruncated') === 'true';
            keyMarker = truncated ? el.get('NextKeyMarker') : undefined;
            versionIdMarker = truncated ? el.get('NextVersionIdMarker') : undefined;
        } while (keyMarker);
    }

    // ---------------------------------------------------------------- presigned URLs

    /**
     * A presigned URL. `query` is signed into it (e.g. response-* overrides for GET); `headers` are signed
     * too, and whoever uses the URL must send them with the same values.
     */
    presignedUrl(
        method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', bucket: string, key: string, expirySeconds: number = 3600,
        options: { query?: Record<string, string>; headers?: Record<string, string>; } = {},
    ) {
        if (!(expirySeconds >= 1 && expirySeconds <= MAX_PRESIGN_SECONDS)) {
            throw new RangeError(`expirySeconds must be between 1 and ${MAX_PRESIGN_SECONDS}`);
        }
        const { host, path } = this.address(bucket, key);
        const qs = presign({
            method, host, path, query: options.query, headers: options.headers,
            region: this.region, credentials: this.credentials, expires: Math.floor(expirySeconds),
        });

        return `${this.options.useSSL ? 'https' : 'http'}://${host}${path}?${qs}`;
    }

    /** respHeaders are response-* overrides such as `response-content-disposition`. */
    presignedGetObject(bucket: string, key: string, expirySeconds?: number, respHeaders: Record<string, string> = {}, versionId?: string) {
        return this.presignedUrl('GET', bucket, key, expirySeconds, { query: { ...respHeaders, ...(versionId ? { versionId } : {}) } });
    }

    presignedPutObject(bucket: string, key: string, expirySeconds?: number, headers?: Record<string, string>) {
        return this.presignedUrl('PUT', bucket, key, expirySeconds, { headers });
    }
}
