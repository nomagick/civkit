// Round trips against a real S3-compatible service. Skipped unless CIVKIT_TEST_S3_URL is set, e.g.:
//   docker run -d --name civkit-s3 -p 127.0.0.1:19000:9000 -e MINIO_ROOT_USER=civkitadmin \
//     -e MINIO_ROOT_PASSWORD=civkitsecret123 minio/minio server /data
//   CIVKIT_TEST_S3_URL='http://civkitadmin:civkitsecret123@127.0.0.1:19000/civkit-test' npm test
// Set CIVKIT_TEST_S3_STS=1 as well when the service offers STS AssumeRole (MinIO does).
import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { AbstractObjectStorageService, ObjectStorageOptions, S3Client, S3Error, sigv4, xml } from '@civkit/s3';

const S3_URL = process.env.CIVKIT_TEST_S3_URL;

class ObjectStorage extends AbstractObjectStorageService {
    protected logger = { error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn() } as any;

    constructor(public options: ObjectStorageOptions) {
        super();
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

function optionsFromUrl(): ObjectStorageOptions {
    const u = new URL(S3_URL!);

    return {
        endPoint: u.hostname,
        port: u.port ? Number(u.port) : undefined,
        useSSL: u.protocol === 'https:',
        accessKey: decodeURIComponent(u.username),
        secretKey: decodeURIComponent(u.password),
        bucket: u.pathname.slice(1) || 'civkit-test',
        region: u.searchParams.get('region') || undefined,
        partSize: 5 * 1024 * 1024,
    };
}

async function collect<T>(it: AsyncIterable<T>) {
    const r: T[] = [];
    for await (const x of it) {
        r.push(x);
    }

    return r;
}

describe('@civkit/s3 against a real service', { skip: S3_URL ? false : 'set CIVKIT_TEST_S3_URL to run against a real S3 service' }, () => {
    let storage: ObjectStorage;
    let client: S3Client;
    let bucket: string;
    let tmp: string;
    const prefix = `civkit-${Date.now()}/`;
    const MiB = 1024 * 1024;

    before(async () => {
        storage = new ObjectStorage(optionsFromUrl());
        await storage.ensureBucket();
        client = storage.s3Client;
        bucket = storage.bucket;
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-s3-live-'));
    });

    after(async () => {
        await storage?.purgeByNamePrefix(prefix);
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    it('service: uploads, stats, lists, downloads, presigns and deletes, with awkward key names', async () => {
        const src = path.join(tmp, 'src.txt');
        await fs.promises.writeFile(src, 'round trip ✓');
        const keys = [`${prefix}plain.txt`, `${prefix}dir/space and+plus.txt`, `${prefix}dir/ünïcødé (1)!*'~.txt`];
        for (const key of keys) {
            assert.ok((await storage.putSingleFile(src, key, { 'Content-Type': 'text/plain; charset=utf-8', owner: 'civkit' })).etag);
        }

        const stat = await storage.getSingleFileStat(keys[2]);
        assert.equal(stat.size, Buffer.byteLength('round trip ✓'));
        assert.equal(stat.contentType, 'text/plain; charset=utf-8');
        assert.equal(stat.metaData.owner, 'civkit');

        assert.deepEqual((await storage.listByNamePrefix(prefix)).map((x) => x.name).sort(), [...keys].sort());
        const shallow = await storage.listByNamePrefix(prefix, false);
        assert.deepEqual(shallow.map((x) => x.name ?? x.prefix).sort(), [`${prefix}dir/`, keys[0]].sort());

        const dest = path.join(tmp, 'dest.txt');
        await storage.getSingleFile(keys[1], dest);
        assert.equal(await fs.promises.readFile(dest, 'utf-8'), 'round trip ✓');

        const signed = await storage.signDownloadObject(keys[2], 60, { 'response-content-disposition': 'attachment; filename="x.txt"' });
        const res = await fetch(signed, { signal: AbortSignal.timeout(10_000) });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-disposition'), 'attachment; filename="x.txt"');
        assert.equal(await res.text(), 'round trip ✓');

        await assert.rejects(storage.getSingleFileStat(`${prefix}missing`), (err: S3Error) => err.statusCode === 404);

        await storage.removeSingleFile(keys[0]);
        assert.deepEqual(await storage.removeMultipleFiles(keys.slice(1)), []);
        assert.deepEqual(await storage.listByNamePrefix(prefix), []);
    });

    it('client: buckets, versioning, versions and delete markers', async () => {
        assert.ok((await client.listBuckets()).some((x) => x.name === bucket));

        const vb = `civkit-v-${Date.now()}`;
        await client.makeBucket(vb);
        try {
            assert.equal(await client.bucketExists(vb), true);
            assert.equal(await client.getBucketVersioning(vb), 'Off');
            await client.setBucketVersioning(vb, 'Enabled');
            assert.equal(await client.getBucketVersioning(vb), 'Enabled');

            const v1 = await client.putObject(vb, 'doc', 'one');
            const v2 = await client.putObject(vb, 'doc', 'two');
            assert.ok(v1.versionId && v2.versionId && v1.versionId !== v2.versionId);
            assert.equal(await client.getObjectText(vb, 'doc', { versionId: v1.versionId! }), 'one');
            assert.equal(await client.getObjectText(vb, 'doc'), 'two');
            assert.equal((await client.statObject(vb, 'doc', { versionId: v1.versionId! })).size, 3);

            const removed = await client.removeObject(vb, 'doc');
            assert.equal(removed.deleteMarker, true);
            assert.equal(await client.objectExists(vb, 'doc'), false);
            const versions = await collect(client.listObjectVersions(vb, { prefix: 'doc' }));
            assert.equal(versions.filter((x) => x.isDeleteMarker).length, 1);
            assert.equal(versions.filter((x) => !x.isDeleteMarker).length, 2);
            assert.deepEqual(await client.removeObjects(vb, versions.map((x) => ({ name: x.name, versionId: x.versionId }))), []);
            assert.deepEqual(await collect(client.listObjectVersions(vb)), []);
        } finally {
            await client.removeBucket(vb);
        }
        assert.equal(await client.bucketExists(vb), false);
    });

    it('client: multipart uploads (auto, streamed, manual, listed, aborted) with integrity', async () => {
        const big = Buffer.alloc(12 * MiB);
        for (let i = 0; i < big.length; i += 4096) {
            big.writeUInt32LE(i, i);
        }
        const r = await client.putObject(bucket, `${prefix}big.bin`, big, { metadata: { 'Content-Type': 'application/x-test', owner: 'mp' } });
        assert.match(r.etag, /-3$/);
        assert.ok((await client.getObjectBuffer(bucket, `${prefix}big.bin`)).equals(big));
        const stat = await client.statObject(bucket, `${prefix}big.bin`);
        assert.equal(stat.contentType, 'application/x-test');
        assert.equal(stat.metaData.owner, 'mp');

        // A stream of unknown size, larger than a part.
        const streamed = await client.putObject(bucket, `${prefix}streamed.bin`, Readable.from((function* () {
            for (let i = 0; i < big.length; i += MiB) {
                yield big.subarray(i, i + MiB);
            }
        })()));
        assert.match(streamed.etag, /-3$/);
        assert.equal(createHash('sha256').update(await client.getObjectBuffer(bucket, `${prefix}streamed.bin`)).digest('hex'),
            createHash('sha256').update(big).digest('hex'));

        // Manual multipart, visible while in progress, then completed; another one aborted.
        const key = `${prefix}manual.bin`;
        const uploadId = await client.initiateMultipartUpload(bucket, key);
        const p1 = await client.uploadPart(bucket, key, uploadId, 1, big.subarray(0, 5 * MiB));
        const p2 = await client.uploadPart(bucket, key, uploadId, 2, big.subarray(5 * MiB, 6 * MiB));
        assert.ok((await collect(client.listMultipartUploads(bucket, key))).some((x) => x.uploadId === uploadId));
        assert.deepEqual((await collect(client.listParts(bucket, key, uploadId))).map((x) => [x.partNumber, x.size]), [[1, 5 * MiB], [2, MiB]]);
        await client.completeMultipartUpload(bucket, key, uploadId, [p2, p1]);
        assert.equal((await client.statObject(bucket, key)).size, 6 * MiB);

        const abortedId = await client.initiateMultipartUpload(bucket, `${prefix}aborted.bin`);
        await client.abortMultipartUpload(bucket, `${prefix}aborted.bin`, abortedId);
        assert.ok(!(await collect(client.listMultipartUploads(bucket, `${prefix}aborted.bin`))).some((x) => x.uploadId === abortedId));
    });

    it('client: ranges, conditions, copy, move, presigned PUT, JSON and file transfers', async () => {
        const key = `${prefix}obj.json`;
        const put = await client.putObject(bucket, key, JSON.stringify({ hello: 'world' }), { metadata: { 'Content-Type': 'application/json', tag: 'a' } });
        assert.deepEqual(await client.getObjectJSON(bucket, key), { hello: 'world' });

        const ranged = await client.getObject(bucket, key, { range: { start: 2, end: 6 } });
        assert.equal(ranged.statusCode, 206);
        assert.equal(ranged.stat.size, 17);
        assert.equal((await collect(ranged.body)).join(''), 'hello');

        await assert.rejects(client.getObject(bucket, key, { headers: { 'If-None-Match': `"${put.etag}"` } }), (e: S3Error) => e.statusCode === 304);
        await assert.rejects(client.getObject(bucket, key, { headers: { 'If-Match': '"nope"' } }), (e: S3Error) => e.statusCode === 412);

        const copied = await client.copyObject({ bucket, key }, bucket, `${prefix}copy.json`);
        assert.equal(copied.etag, put.etag);
        assert.equal((await client.statObject(bucket, `${prefix}copy.json`)).metaData.tag, 'a');
        await client.copyObject({ bucket, key }, bucket, `${prefix}copy2.json`, { metadata: { 'Content-Type': 'text/plain', tag: 'b' } });
        const replaced = await client.statObject(bucket, `${prefix}copy2.json`);
        assert.equal(replaced.metaData.tag, 'b');
        assert.equal(replaced.contentType, 'text/plain');

        await client.moveObject({ bucket, key: `${prefix}copy2.json` }, bucket, `${prefix}moved.json`);
        assert.equal(await client.objectExists(bucket, `${prefix}copy2.json`), false);
        assert.equal(await client.objectExists(bucket, `${prefix}moved.json`), true);

        const url = client.presignedPutObject(bucket, `${prefix}via-url.txt`, 60, { 'Content-Type': 'text/plain' });
        const res = await fetch(url, { method: 'PUT', body: 'via url', headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10_000) });
        assert.equal(res.status, 200);
        assert.equal(await client.getObjectText(bucket, `${prefix}via-url.txt`), 'via url');

        const src = path.join(tmp, 'f.bin');
        await fs.promises.writeFile(src, Buffer.alloc(1000, 7));
        await client.fPutObject(bucket, `${prefix}f.bin`, src);
        const out = path.join(tmp, 'f.out');
        assert.equal((await client.fGetObject(bucket, `${prefix}f.bin`, out)).size, 1000);
        assert.ok((await fs.promises.readFile(out)).equals(Buffer.alloc(1000, 7)));
    });

    it('service: paginates listings and purges by prefix', async () => {
        const many = Array.from({ length: 1005 }, (_, i) => `${prefix}many/${String(i).padStart(4, '0')}`);
        for (let i = 0; i < many.length; i += 50) {
            await Promise.all(many.slice(i, i + 50).map((k) => client.putObject(bucket, k, 'x')));
        }
        assert.equal((await storage.listByNamePrefix(`${prefix}many/`)).length, many.length);

        storage.serialOpBatchSize = 500;
        await storage.purgeByNamePrefix(`${prefix}many/`);
        assert.deepEqual(await storage.listByNamePrefix(`${prefix}many/`), []);
    });

    it('client: STS session tokens', { skip: process.env.CIVKIT_TEST_S3_STS ? false : 'set CIVKIT_TEST_S3_STS=1 when the service offers STS' }, async () => {
        const o = optionsFromUrl();
        const host = `${o.endPoint}${o.port ? `:${o.port}` : ''}`;
        const body = 'Action=AssumeRole&Version=2011-06-15&DurationSeconds=900';
        const headers = sigv4.signRequest({
            method: 'POST', host, path: '/', service: 'sts', region: o.region || 'us-east-1',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            payloadHash: sigv4.sha256Hex(body), credentials: { accessKey: o.accessKey, secretKey: o.secretKey },
        });
        const res = await fetch(`${o.useSSL ? 'https' : 'http'}://${host}/`, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
        assert.equal(res.status, 200);
        const creds = xml.parseXml(await res.text()).child('AssumeRoleResult')!.child('Credentials')!;

        const temp = new S3Client({ ...o, accessKey: creds.get('AccessKeyId')!, secretKey: creds.get('SecretAccessKey')!, sessionToken: creds.get('SessionToken')! });
        await temp.putObject(bucket, `${prefix}sts.txt`, 'sts ok');
        assert.equal(await temp.getObjectText(bucket, `${prefix}sts.txt`), 'sts ok');
        assert.equal(await (await fetch(temp.presignedGetObject(bucket, `${prefix}sts.txt`, 60))).text(), 'sts ok');

        const noToken = new S3Client({ ...o, accessKey: creds.get('AccessKeyId')!, secretKey: creds.get('SecretAccessKey')! });
        await assert.rejects(noToken.statObject(bucket, `${prefix}sts.txt`), (e: S3Error) => e.statusCode === 403);
    });
});
