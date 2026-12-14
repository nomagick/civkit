import { after, afterEach, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import {
    AbstractObjectStorageService, ObjectStorageCompanion, ObjectStorageOptions, S3Client, S3ClientOptions, S3Error,
} from '@civkit/s3';
import { AbstractTempFileManger, FancyFile } from '@civkit/fs';

function stubLogger() {
    return { error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn() };
}

class ObjectStorage extends AbstractObjectStorageService {
    readonly log = stubLogger();
    protected logger = this.log as any;

    constructor(public options: ObjectStorageOptions) {
        super();
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class TempFiles extends AbstractTempFileManger {
    constructor(public rootDir: string) {
        super();
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

interface Seen {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
}

type Reply = { status?: number; headers?: Record<string, string>; body?: string; };

/** A tiny S3 stand-in: records every request and answers from a queue (default: 200, empty). */
class FakeS3 {
    server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) {
            chunks.push(c);
        }
        this.seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
        const reply = (this.reply && this.reply(this.seen[this.seen.length - 1])) || this.replies.shift() || {};
        res.writeHead(reply.status || 200, reply.headers || {});
        res.end(reply.body);
    });
    seen: Seen[] = [];
    replies: Reply[] = [];
    reply?: (req: Seen) => Reply | undefined;

    async start() {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));

        return (this.server.address() as AddressInfo).port;
    }

    stop() {
        this.server.closeAllConnections();

        return new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
}

const listXml = (keys: string[], opts: { prefixes?: string[]; next?: string; } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
${keys.map((k) => `<Contents><Key>${k}</Key><Size>3</Size><ETag>"e-${k}"</ETag><LastModified>2026-01-02T03:04:05.000Z</LastModified><StorageClass>STANDARD</StorageClass></Contents>`).join('')}
${(opts.prefixes || []).map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join('')}
<IsTruncated>${opts.next ? 'true' : 'false'}</IsTruncated>${opts.next ? `<NextContinuationToken>${opts.next}</NextContinuationToken>` : ''}
</ListBucketResult>`;

const query = (s: Seen) => new URL(s.url, 'http://x').searchParams;
const err = (status: number, code: string, message = code) =>
    ({ status, headers: { 'content-type': 'application/xml' }, body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${message}</Message><RequestId>R1</RequestId><HostId>H1</HostId></Error>` });

describe('@civkit/s3 client against a fake S3', () => {
    let fake: FakeS3;
    let port: number;
    let tmp: string;

    before(async () => {
        fake = new FakeS3();
        port = await fake.start();
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-s3-'));
    });
    after(async () => {
        await fake.stop();
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });
    afterEach(() => {
        fake.seen.length = 0;
        fake.replies.length = 0;
        fake.reply = undefined;
        mock.restoreAll();
    });

    const client = (extra: Partial<S3ClientOptions> = {}) => new S3Client({
        endPoint: '127.0.0.1', port, useSSL: false, accessKey: 'AK', secretKey: 'SK', retries: 0, ...extra,
    });

    describe('requests', () => {
        it('validates options', () => {
            assert.throws(() => new S3Client({ endPoint: '', accessKey: 'a', secretKey: 'b' }), /endPoint is required/);
            assert.throws(() => new S3Client({ endPoint: 'h', accessKey: 'a', secretKey: 'b', partSize: 1024 }), RangeError);
            const c = new S3Client({ endPoint: 'h', accessKey: 'a', secretKey: 'b' });
            assert.equal(c.region, 'us-east-1');
            assert.equal(c.options.useSSL, true);
            assert.equal(new S3Client({ endPoint: 'h', accessKey: 'a', secretKey: 'b', region: undefined, retries: undefined }).options.retries, 3);
            assert.equal(new S3Client({ endPoint: 'h', accessKey: 'a', secretKey: 'b', region: undefined }).region, 'us-east-1');
        });

        it('signs with SigV4, path-style, keys RFC 3986-encoded', async () => {
            await client({ region: 'eu-west-1' }).removeObject('b1', 'dir/a b+c!.txt');
            const [r] = fake.seen;
            assert.equal(r.method, 'DELETE');
            assert.equal(r.url, '/b1/dir/a%20b%2Bc%21.txt');
            assert.equal(r.headers.host, `127.0.0.1:${port}`);
            assert.match(r.headers.authorization!, /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
            assert.equal(r.headers['x-amz-content-sha256'], createHash('sha256').update('').digest('hex'));
        });

        it('sends the session token', async () => {
            await client({ sessionToken: 'TOKEN' }).removeObject('b1', 'k');
            assert.equal(fake.seen[0].headers['x-amz-security-token'], 'TOKEN');
        });

        it('maps XML errors to S3Error, and bodiless ones by status', async () => {
            fake.replies.push(err(404, 'NoSuchBucket', 'The bucket does not exist'), { status: 403 });
            await assert.rejects(client().removeObject('b1', 'k'), (e: any) => {
                assert.ok(e instanceof S3Error);
                assert.deepEqual([e.code, e.message, e.statusCode, e.requestId, e.hostId, e.resource], ['NoSuchBucket', 'The bucket does not exist', 404, 'R1', 'H1', '/b1/k']);

                return true;
            });
            await assert.rejects(client().statObject('b1', 'k'), (e: S3Error) => e.code === 'AccessDenied' && e.statusCode === 403);
        });

        it('retries 5xx and network failures for replayable requests, not streamed bodies', async () => {
            fake.replies.push({ status: 503 }, { status: 500 }, {});
            await client({ retries: 2 }).removeObject('b1', 'k');
            assert.equal(fake.seen.length, 3);

            fake.seen.length = 0;
            fake.replies.push({ status: 503 });
            await assert.rejects(client({ retries: 2 }).putObject('b1', 'k', Readable.from([Buffer.from('x')]), { size: 1 }), (e: S3Error) => e.statusCode === 503);
            assert.equal(fake.seen.length, 1);

            const dead = new S3Client({ endPoint: '127.0.0.1', port: 1, useSSL: false, accessKey: 'a', secretKey: 'b', retries: 1 });
            await assert.rejects(dead.bucketExists('b1'), /ECONNREFUSED/);
        });

        it('aborts on requestTimeout and on a caller signal', async () => {
            fake.reply = () => undefined;
            const slow = http.createServer(() => undefined);
            await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
            const slowPort = (slow.address() as AddressInfo).port;
            try {
                const c = new S3Client({ endPoint: '127.0.0.1', port: slowPort, useSSL: false, accessKey: 'a', secretKey: 'b', retries: 0, requestTimeout: 50 });
                await assert.rejects(c.bucketExists('b1'), (e: any) => e.name === 'TimeoutError' || e.name === 'AbortError');
                const c2 = new S3Client({ endPoint: '127.0.0.1', port: slowPort, useSSL: false, accessKey: 'a', secretKey: 'b', retries: 0 });
                await assert.rejects(c2.statObject('b1', 'k', { signal: AbortSignal.timeout(50) }), (e: any) => e.name === 'TimeoutError' || e.name === 'AbortError');
            } finally {
                slow.closeAllConnections();
                await new Promise((resolve) => slow.close(resolve));
            }
        });

        it('addresses virtual-host style when asked and for Amazon, except dotted buckets over https', () => {
            const at = (o: Partial<S3ClientOptions>, bucket = 'b1') => new URL(new S3Client({ endPoint: 'localhost', accessKey: 'a', secretKey: 'b', ...o }).presignedGetObject(bucket, 'k')).host;
            assert.equal(at({ port: 9000, useSSL: false }), 'localhost:9000');
            assert.equal(at({ pathStyle: false }), 'b1.localhost');
            assert.equal(at({ endPoint: 's3.us-west-2.amazonaws.com' }), 'b1.s3.us-west-2.amazonaws.com');
            assert.equal(at({ endPoint: 's3.amazonaws.com' }, 'a.b'), 's3.amazonaws.com');
            assert.equal(at({ port: 443 }), 'localhost');
        });
    });

    describe('buckets', () => {
        it('listBuckets()', async () => {
            fake.replies.push({ body: '<ListAllMyBucketsResult><Buckets><Bucket><Name>a</Name><CreationDate>2026-01-01T00:00:00.000Z</CreationDate></Bucket><Bucket><Name>b</Name><CreationDate>2026-01-02T00:00:00.000Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>' });
            assert.deepEqual(await client().listBuckets(), [
                { name: 'a', creationDate: new Date('2026-01-01T00:00:00.000Z') },
                { name: 'b', creationDate: new Date('2026-01-02T00:00:00.000Z') },
            ]);
            assert.equal(fake.seen[0].url, '/');
        });

        it('bucketExists(), makeBucket() with and without location constraint, removeBucket()', async () => {
            fake.replies.push({ status: 200 }, { status: 404 });
            assert.equal(await client().bucketExists('b1'), true);
            assert.equal(await client().bucketExists('b1'), false);

            await client().makeBucket('b1');
            assert.equal(fake.seen[2].body.length, 0);
            await client().makeBucket('b2', 'ap-east-1');
            assert.match(fake.seen[3].body.toString(), /<LocationConstraint>ap-east-1<\/LocationConstraint>/);

            await client().removeBucket('b1');
            assert.equal(`${fake.seen[4].method} ${fake.seen[4].url}`, 'DELETE /b1');
        });

        it('getBucketVersioning() / setBucketVersioning()', async () => {
            fake.replies.push(
                { body: '<VersioningConfiguration/>' },
                { body: '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>' },
            );
            assert.equal(await client().getBucketVersioning('b1'), 'Off');
            assert.equal(await client().getBucketVersioning('b1'), 'Enabled');
            await client().setBucketVersioning('b1', 'Suspended');
            const put = fake.seen[2];
            assert.equal(put.url, '/b1?versioning=');
            assert.match(put.body.toString(), /<Status>Suspended<\/Status>/);
        });
    });

    describe('objects', () => {
        it('putObject() sends small bodies in one signed PUT with metadata headers', async () => {
            fake.replies.push({ headers: { etag: '"abc"', 'x-amz-version-id': 'v1' } });
            const r = await client().putObject('b1', 'k', 'hello', {
                metadata: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache', owner: 'me', 'x-amz-acl': 'private' },
            });
            assert.deepEqual(r, { etag: 'abc', versionId: 'v1' });
            const [s] = fake.seen;
            assert.equal(s.body.toString(), 'hello');
            assert.equal(s.headers['x-amz-content-sha256'], createHash('sha256').update('hello').digest('hex'));
            assert.equal(s.headers['content-type'], 'text/plain');
            assert.equal(s.headers['cache-control'], 'no-cache');
            assert.equal(s.headers['x-amz-meta-owner'], 'me');
            assert.equal(s.headers['x-amz-acl'], 'private');
        });

        it('putObject() streams known-size bodies, signed with a given sha256 or unsigned', async () => {
            await client().putObject('b1', 'k', Readable.from([Buffer.from('ab'), Buffer.from('c')]), { size: 3, sha256: 'f'.repeat(64) });
            await client().putObject('b1', 'k', Readable.from([Buffer.from('abc')]), { size: 3 });
            assert.equal(fake.seen[0].headers['content-length'], '3');
            assert.equal(fake.seen[0].headers['x-amz-content-sha256'], 'f'.repeat(64));
            assert.equal(fake.seen[0].headers['content-type'], 'application/octet-stream');
            assert.equal(fake.seen[1].headers['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
        });

        it('putObject() turns small unknown-size streams into one PUT, empty ones too', async () => {
            await client().putObject('b1', 'k', Readable.from([Buffer.from('ab'), Buffer.from('c')]));
            await client().putObject('b1', 'k', Readable.from([]));
            assert.deepEqual(fake.seen.map((x) => [x.method, x.body.toString(), x.headers['content-length']]), [['PUT', 'abc', '3'], ['PUT', '', '0']]);
        });

        const MiB = 1024 * 1024;
        const multipartReplies = (s: Seen): Reply | undefined => {
            const q = query(s);
            if (s.method === 'POST' && q.has('uploads')) {
                return { body: '<InitiateMultipartUploadResult><UploadId>U1</UploadId></InitiateMultipartUploadResult>' };
            }
            if (s.method === 'PUT' && q.has('partNumber')) {
                return { headers: { etag: `"p${q.get('partNumber')}"` } };
            }
            if (s.method === 'POST' && q.get('uploadId')) {
                return { headers: { 'x-amz-version-id': 'v9' }, body: '<CompleteMultipartUploadResult><Location>loc</Location><ETag>"whole-3"</ETag></CompleteMultipartUploadResult>' };
            }

            return undefined;
        };

        it('putObject() goes multipart for large buffers and streams, parts in order', async () => {
            fake.reply = multipartReplies;
            const big = Buffer.alloc(12 * MiB, 1);
            const c = client({ partSize: 5 * MiB });
            assert.deepEqual(await c.putObject('b1', 'big', big, { metadata: { 'Content-Type': 'x/y' } }), { etag: 'whole-3', versionId: 'v9' });
            // Parts go up concurrently, so they may arrive in any order.
            const parts = fake.seen.filter((x) => query(x).has('partNumber')).sort((a, b) => Number(query(a).get('partNumber')) - Number(query(b).get('partNumber')));
            assert.deepEqual(parts.map((x) => x.body.length), [5 * MiB, 5 * MiB, 2 * MiB]);
            assert.equal(fake.seen[0].headers['content-type'], 'x/y');
            const complete = fake.seen[fake.seen.length - 1].body.toString();
            assert.match(complete, /<Part><PartNumber>1<\/PartNumber><ETag>"p1"<\/ETag><\/Part><Part><PartNumber>2<\/PartNumber>.*<PartNumber>3<\/PartNumber>/);

            fake.seen.length = 0;
            const stream = Readable.from((function* () {
                for (let i = 0; i < 12; i++) {
                    yield Buffer.alloc(MiB, i);
                }
            })());
            await c.putObject('b1', 'big', stream);
            assert.deepEqual(fake.seen.filter((x) => query(x).has('partNumber')).map((x) => x.body.length).sort(), [2 * MiB, 5 * MiB, 5 * MiB].sort());
        });

        it('putObject() aborts the multipart upload when a part fails', async () => {
            fake.reply = (s) => (query(s).get('partNumber') === '2' ? err(500, 'InternalError') : multipartReplies(s));
            await assert.rejects(client({ partSize: 5 * 1024 * 1024 }).putObject('b1', 'big', Buffer.alloc(11 * 1024 * 1024)), (e: S3Error) => e.code === 'InternalError');
            const abort = fake.seen.find((x) => x.method === 'DELETE');
            assert.equal(query(abort!).get('uploadId'), 'U1');
        });

        it('completeMultipartUpload() fails on a 200 carrying an <Error>', async () => {
            fake.replies.push({ body: '<Error><Code>InternalError</Code><Message>late failure</Message></Error>' });
            await assert.rejects(client().completeMultipartUpload('b1', 'k', 'U1', [{ partNumber: 1, etag: 'p1' }]), (e: S3Error) => e.message === 'late failure');
        });

        it('listMultipartUploads() and listParts() paginate', async () => {
            fake.replies.push(
                { body: '<ListMultipartUploadsResult><Upload><Key>a</Key><UploadId>U1</UploadId><Initiated>2026-01-01T00:00:00Z</Initiated></Upload><IsTruncated>true</IsTruncated><NextKeyMarker>a</NextKeyMarker><NextUploadIdMarker>U1</NextUploadIdMarker></ListMultipartUploadsResult>' },
                { body: '<ListMultipartUploadsResult><Upload><Key>b</Key><UploadId>U2</UploadId><Initiated>2026-01-01T00:00:00Z</Initiated></Upload><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>' },
                { body: '<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>"p1"</ETag><Size>5</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Part><IsTruncated>false</IsTruncated></ListPartsResult>' },
            );
            const uploads = [];
            for await (const u of client().listMultipartUploads('b1', 'p')) {
                uploads.push(u.uploadId);
            }
            assert.deepEqual(uploads, ['U1', 'U2']);
            assert.equal(query(fake.seen[1]).get('key-marker'), 'a');
            assert.equal(query(fake.seen[1]).get('upload-id-marker'), 'U1');
            const parts = [];
            for await (const p of client().listParts('b1', 'a', 'U1')) {
                parts.push(p);
            }
            assert.deepEqual(parts, [{ partNumber: 1, etag: 'p1', size: 5, lastModified: new Date('2026-01-01T00:00:00Z') }]);
        });

        it('getObject() with range, version and conditions; buffer, text and JSON helpers', async () => {
            fake.replies.push(
                { status: 206, headers: { 'content-range': 'bytes 0-1/10', 'content-length': '2', etag: '"e"', 'last-modified': 'Fri, 02 Jan 2026 03:04:05 GMT' }, body: 'he' },
                { body: 'text' },
                { body: '{"a":1}' },
            );
            const res = await client().getObject('b1', 'k', { range: { start: 0, end: 1 }, versionId: 'v1', headers: { 'If-Match': '"e"' } });
            assert.equal(res.stat.size, 10);
            assert.equal((await new Response(Readable.toWeb(res.body) as any).text()), 'he');
            assert.equal(fake.seen[0].headers.range, 'bytes=0-1');
            assert.equal(fake.seen[0].headers['if-match'], '"e"');
            assert.equal(query(fake.seen[0]).get('versionId'), 'v1');
            assert.equal(await client().getObjectText('b1', 'k'), 'text');
            assert.deepEqual(await client().getObjectJSON('b1', 'k'), { a: 1 });
        });

        it('statObject() and objectExists()', async () => {
            fake.replies.push({
                headers: {
                    'content-length': '42', etag: '"tag"', 'last-modified': 'Fri, 02 Jan 2026 03:04:05 GMT',
                    'content-type': 'text/plain', 'x-amz-meta-owner': 'me', 'x-amz-version-id': 'v2', 'x-other': 'skip',
                },
            }, { status: 404 }, { status: 200 });
            assert.deepEqual(await client().statObject('b1', 'k'), {
                size: 42, etag: 'tag', lastModified: new Date('2026-01-02T03:04:05.000Z'), contentType: 'text/plain',
                metaData: { 'content-type': 'text/plain', owner: 'me', 'x-amz-version-id': 'v2' }, versionId: 'v2',
            });
            assert.equal(await client().objectExists('b1', 'k'), false);
            assert.equal(await client().objectExists('b1', 'k'), true);
        });

        it('copyObject() and moveObject()', async () => {
            const copied = { headers: { 'x-amz-version-id': 'v3' }, body: '<CopyObjectResult><ETag>"c"</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></CopyObjectResult>' };
            fake.replies.push(copied, copied, {});
            const r = await client().copyObject({ bucket: 'src', key: 'a b', versionId: 'v1' }, 'b1', 'k', { metadata: { owner: 'x' } });
            assert.deepEqual(r, { etag: 'c', lastModified: new Date('2026-01-01T00:00:00Z'), versionId: 'v3' });
            assert.equal(fake.seen[0].headers['x-amz-copy-source'], '/src/a%20b?versionId=v1');
            assert.equal(fake.seen[0].headers['x-amz-metadata-directive'], 'REPLACE');
            assert.equal(fake.seen[0].headers['x-amz-meta-owner'], 'x');

            await client().moveObject({ bucket: 'b1', key: 'from' }, 'b1', 'to');
            assert.equal(fake.seen[1].headers['x-amz-metadata-directive'], undefined);
            assert.equal(`${fake.seen[2].method} ${fake.seen[2].url}`, 'DELETE /b1/from');
        });

        it('removeObject() reports delete markers; removeObjects() batches 1000 with versions and returns errors', async () => {
            fake.replies.push({ headers: { 'x-amz-delete-marker': 'true', 'x-amz-version-id': 'dm1' } });
            assert.deepEqual(await client().removeObject('b1', 'k'), { versionId: 'dm1', deleteMarker: true });

            fake.replies.push(
                { body: '<DeleteResult><Error><Key>k5</Key><Code>AccessDenied</Code><Message>no</Message></Error></DeleteResult>' },
                { body: '<DeleteResult/>' },
            );
            const names: Array<string | { name: string; versionId?: string; }> = Array.from({ length: 1001 }, (_, i) => `k${i}`);
            names[0] = { name: 'a&b', versionId: 'v1' };
            assert.deepEqual(await client().removeObjects('b1', names), [{ name: 'k5', versionId: undefined, errorCode: 'AccessDenied', errorMessage: 'no' }]);
            const [, first, second] = fake.seen;
            assert.equal(first.headers['content-md5'], createHash('md5').update(first.body).digest('base64'));
            assert.match(first.body.toString(), /<Key>a&amp;b<\/Key><VersionId>v1<\/VersionId>/);
            assert.equal(first.body.toString().match(/<Object>/g)!.length, 1000);
            assert.equal(second.body.toString().match(/<Object>/g)!.length, 1);
        });

        it('listObjects() pages with continuation tokens; listObjectVersions() with markers', async () => {
            fake.replies.push(
                { body: listXml(['p/a', 'p/b'], { next: 'TOKEN 1' }) },
                { body: listXml(['p/c'], { prefixes: ['p/sub/'] }) },
            );
            const items = [];
            for await (const x of client().listObjects('b1', { prefix: 'p/', delimiter: '/', startAfter: 'p/0', pageSize: 2 })) {
                items.push(x);
            }
            assert.deepEqual(items.map((x) => x.name ?? x.prefix), ['p/a', 'p/b', 'p/c', 'p/sub/']);
            assert.deepEqual(items[0], { name: 'p/a', size: 3, etag: 'e-p/a', lastModified: new Date('2026-01-02T03:04:05.000Z'), storageClass: 'STANDARD' });
            const [q1, q2] = fake.seen.map(query);
            assert.deepEqual([q1.get('list-type'), q1.get('prefix'), q1.get('delimiter'), q1.get('start-after'), q1.get('max-keys')], ['2', 'p/', '/', 'p/0', '2']);
            assert.equal(q2.get('continuation-token'), 'TOKEN 1');
            assert.equal(q2.has('start-after'), false);

            fake.seen.length = 0;
            fake.replies.push(
                { body: '<ListVersionsResult><Version><Key>a</Key><VersionId>v2</VersionId><IsLatest>true</IsLatest><Size>1</Size><ETag>"e"</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Version><IsTruncated>true</IsTruncated><NextKeyMarker>a</NextKeyMarker><NextVersionIdMarker>v2</NextVersionIdMarker></ListVersionsResult>' },
                { body: '<ListVersionsResult><DeleteMarker><Key>a</Key><VersionId>dm</VersionId><IsLatest>false</IsLatest><LastModified>2026-01-01T00:00:00Z</LastModified></DeleteMarker><IsTruncated>false</IsTruncated></ListVersionsResult>' },
            );
            const versions = [];
            for await (const v of client().listObjectVersions('b1', { prefix: 'a' })) {
                versions.push([v.versionId, v.isLatest, v.isDeleteMarker]);
            }
            assert.deepEqual(versions, [['v2', true, false], ['dm', false, true]]);
            assert.equal(query(fake.seen[1]).get('version-id-marker'), 'v2');
        });

        it('presigned GET (response overrides, version) and PUT (signed headers) URLs', () => {
            const c = client({ sessionToken: 'TOKEN' });
            const get = new URL(c.presignedGetObject('b1', 'dir/a b.txt', 600, { 'response-content-type': 'text/plain' }, 'v1'));
            assert.equal(get.pathname, '/b1/dir/a%20b.txt');
            assert.equal(get.searchParams.get('X-Amz-Expires'), '600');
            assert.equal(get.searchParams.get('response-content-type'), 'text/plain');
            assert.equal(get.searchParams.get('versionId'), 'v1');
            assert.equal(get.searchParams.get('X-Amz-Security-Token'), 'TOKEN');
            assert.match(get.searchParams.get('X-Amz-Signature')!, /^[0-9a-f]{64}$/);

            const put = new URL(c.presignedPutObject('b1', 'k', 60, { 'Content-Type': 'text/plain' }));
            assert.equal(put.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');

            assert.throws(() => c.presignedGetObject('b1', 'k', 0), RangeError);
            assert.throws(() => c.presignedGetObject('b1', 'k', 8 * 24 * 3600), RangeError);
        });

        it('fGetObject() leaves nothing behind on failure; fPutObject() streams the file with its size', async () => {
            fake.replies.push(err(404, 'NoSuchKey'));
            await assert.rejects(client().fGetObject('b1', 'gone', path.join(tmp, 'missing.txt')), (e: S3Error) => e.code === 'NoSuchKey');
            assert.deepEqual((await fs.promises.readdir(tmp)).filter((x) => x.startsWith('missing')), []);

            const src = path.join(tmp, 'src.txt');
            await fs.promises.writeFile(src, 'file body');
            await client().fPutObject('b1', 'k', src);
            assert.equal(fake.seen[1].body.toString(), 'file body');
            assert.equal(fake.seen[1].headers['content-length'], '9');
        });
    });

    describe('AbstractObjectStorageService', () => {
        let storage: ObjectStorage;
        const make = async (extra: Partial<ObjectStorageOptions> = {}) => {
            storage = new ObjectStorage({
                endPoint: '127.0.0.1', port, useSSL: false, accessKey: 'AK', secretKey: 'SK', bucket: 'test-bucket', retries: 0, ...extra,
            });
            await storage.serviceReady();

            return storage;
        };

        it('init() requires a bucket and builds the client', async () => {
            const s = new ObjectStorage({ endPoint: 'h', accessKey: 'a', secretKey: 'b' } as any);
            await assert.rejects(s.serviceReady(), /No bucket specified/);
            await make({ region: 'eu-west-1' });
            assert.ok(storage.s3Client instanceof S3Client);
            assert.equal(storage.s3Client.region, 'eu-west-1');
        });

        it('ensureBucket() creates a missing bucket once', async () => {
            await make();
            fake.replies.push({ status: 404 }, {}, {});
            await storage.ensureBucket();
            await storage.ensureBucket();
            assert.deepEqual(fake.seen.map((x) => x.method), ['HEAD', 'PUT', 'HEAD']);
            assert.equal(storage.log.warn.mock.callCount(), 1);
        });

        it('putSingleFile() uploads signed with the file sha256', async () => {
            await make();
            const filePath = path.join(tmp, 'up.txt');
            await fs.promises.writeFile(filePath, 'hello');
            fake.replies.push({ headers: { etag: '"abc"' } });
            const r = await storage.putSingleFile(filePath, 'up/x.txt', { 'Content-Type': 'text/plain', owner: 'me' });
            const sha = createHash('sha256').update('hello').digest('hex');
            assert.deepEqual(r, { etag: 'abc', versionId: null, objectName: 'up/x.txt', bucket: 'test-bucket', region: 'us-east-1', sha256Sum: sha });
            assert.equal(fake.seen[0].headers['x-amz-content-sha256'], sha);
            assert.equal(fake.seen[0].headers['x-amz-meta-owner'], 'me');
        });

        it('removes, lists, purges, downloads, stats and presigns through the client', async () => {
            await make();
            storage.serialOpBatchSize = 2;
            fake.replies.push(
                {},
                { body: listXml(['a'], { prefixes: ['d/'] }) },
                { body: listXml(['a', 'b', 'c']) },
                err(500, 'InternalError'),
                { body: '<DeleteResult/>' },
                { body: 'downloaded' },
                { headers: { 'content-length': '1', etag: '"e"', 'last-modified': 'Fri, 02 Jan 2026 03:04:05 GMT' } },
            );
            await storage.removeSingleFile('x');
            assert.deepEqual((await storage.listByNamePrefix('', false)).map((x) => x.name ?? x.prefix), ['a', 'd/']);
            await storage.purgeByNamePrefix('');
            assert.ok(storage.log.warn.mock.calls.some((c) => /Error while purging/.test(c.arguments[0])));
            const dest = path.join(tmp, 'down.txt');
            await storage.getSingleFile('obj', dest);
            assert.equal(await fs.promises.readFile(dest, 'utf-8'), 'downloaded');
            assert.equal((await storage.getSingleFileStat('obj')).size, 1);
            assert.match(await storage.signDownloadObject('k', 60), /\/test-bucket\/k\?.*X-Amz-Expires=60/);
        });

        it('ObjectStorageCompanion prefixes paths and delegates', async () => {
            await make();
            const temp = new TempFiles(path.join(tmp, 'companion'));
            await temp.serviceReady();
            const companion = new ObjectStorageCompanion(storage, temp, '//base/');

            fake.replies.push({ body: listXml([]) }, { body: 'content' });
            await companion.listDir('d');
            assert.equal(query(fake.seen[0]).get('prefix'), 'base/d/');
            const f = await companion.getFile('d/f.txt');
            assert.equal(fake.seen[1].url, '/test-bucket/base/d/f.txt');
            assert.equal(await fs.promises.readFile(await f.filePath, 'utf-8'), 'content');
            await companion.setFile('d/g.txt', FancyFile.auto(pathToFileURL(await (async () => {
                const g = path.join(tmp, 'g.txt');
                await fs.promises.writeFile(g, 'x');

                return g;
            })())));
            assert.equal(fake.seen[2].url, '/test-bucket/base/d/g.txt');
            assert.match(await companion.signFileDownload('d/h.txt'), /\/test-bucket\/base\/d\/h\.txt\?/);
        });
    });
});
