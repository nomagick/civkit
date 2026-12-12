import { after, afterEach, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import * as minio from 'minio';
import { AbstractObjectStorageService, ObjectStorageCompanion, ObjectStorageOptions } from '@civkit/minio';
import { AbstractTempFileManger, FancyFile } from '@civkit/fs';

function stubLogger() {
    return {
        error: mock.fn(),
        warn: mock.fn(),
        info: mock.fn(),
        debug: mock.fn(),
    };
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

const baseOptions = () => ({
    endPoint: '127.0.0.1',
    // Nothing should ever connect; port 1 makes an accidental request fail fast instead of reaching a real service.
    port: 1,
    useSSL: false,
    accessKey: 'test-access-key',
    secretKey: 'test-secret-key',
    bucket: 'test-bucket',
}) as ObjectStorageOptions;

async function readAll(stream: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of stream) {
        chunks.push(c);
    }

    return Buffer.concat(chunks).toString();
}

function listing(names: Array<string | undefined>) {
    return Readable.from(names.map((name) => ({ name, size: 1 })));
}

describe('AbstractObjectStorageService', () => {
    let tmp: string;
    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-minio-'));
    });
    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });
    afterEach(() => {
        mock.restoreAll();
    });

    async function ready(options: Partial<ObjectStorageOptions> = {}) {
        const s = new ObjectStorage({ ...baseOptions(), ...options });
        await s.serviceReady();

        return s;
    }

    describe('init', () => {
        it('creates a MinIO client and defaults the region to us-east-1', async () => {
            const s = await ready();
            assert.ok(s.minioClient instanceof minio.Client);
            assert.equal(s.region, 'us-east-1');
            assert.equal(s.options.region, 'us-east-1');
            assert.equal(s.bucket, 'test-bucket');
            assert.equal((s.minioClient as any).region, 'us-east-1');
            assert.equal((s.minioClient as any).host, '127.0.0.1');
            assert.equal((s.minioClient as any).port, 1);
        });

        it('keeps a configured region', async () => {
            const s = await ready({ region: 'eu-west-1' });
            assert.equal(s.region, 'eu-west-1');
            assert.equal((s.minioClient as any).region, 'eu-west-1');
        });

        it('fails without a bucket', async () => {
            const s = new ObjectStorage({ ...baseOptions(), bucket: '' });
            await assert.rejects(s.serviceReady(), /No bucket specified/);
        });

        it('fails when the client rejects the options', async () => {
            const s = new ObjectStorage({ ...baseOptions(), endPoint: 'not a host!' });
            await assert.rejects(s.serviceReady(), /endPoint/i);
        });
    });

    describe('ensureBucket', () => {
        it('does nothing when the bucket exists', async () => {
            const s = await ready();
            const exists = mock.method(s.minioClient, 'bucketExists', async () => true);
            const make = mock.method(s.minioClient, 'makeBucket', async () => undefined);
            await s.ensureBucket();
            assert.deepEqual(exists.mock.calls[0].arguments, ['test-bucket']);
            assert.equal(make.mock.callCount(), 0);
            assert.equal(s.log.warn.mock.callCount(), 0);
        });

        it('creates a missing bucket in the configured region and logs it', async () => {
            const s = await ready({ region: 'ap-east-1' });
            mock.method(s.minioClient, 'bucketExists', async () => false);
            const make = mock.method(s.minioClient, 'makeBucket', async () => undefined);
            await s.ensureBucket();
            assert.deepEqual(make.mock.calls[0].arguments, ['test-bucket', 'ap-east-1']);
            assert.equal(s.log.warn.mock.callCount(), 1);
            assert.equal(s.log.info.mock.callCount(), 1);
        });

        it('waits for the service to be ready', async () => {
            const s = new ObjectStorage(baseOptions());
            let exists: any;
            // 'ready' listeners run synchronously on emit, before ensureBucket() resumes
            s.once('ready', () => {
                exists = mock.method(s.minioClient, 'bucketExists', async () => true);
            });
            await s.ensureBucket();
            assert.equal(exists.mock.callCount(), 1);
            assert.equal(s.serviceStatus, 'ready');
        });

        it('propagates client errors', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'bucketExists', async () => {
                throw new Error('connection refused');
            });
            await assert.rejects(s.ensureBucket(), /connection refused/);
        });
    });

    describe('putSingleFile', () => {
        it('uploads a FancyFile with its size and metadata, and reports its sha256', async () => {
            const s = await ready();
            let uploaded: any;
            const put = mock.method(s.minioClient, 'putObject', async (bucket: string, name: string, stream: Readable, size: number, meta: any) => {
                uploaded = { bucket, name, body: await readAll(stream), size, meta };

                return { etag: 'etag-1', versionId: null };
            });
            const file = FancyFile.auto(Buffer.from('object body'), path.join(tmp, 'body'));
            const r = await s.putSingleFile(file, 'dir/object.txt', { 'Content-Type': 'text/plain' });

            assert.equal(put.mock.callCount(), 1);
            assert.deepEqual(uploaded, {
                bucket: 'test-bucket', name: 'dir/object.txt', body: 'object body', size: 11, meta: { 'Content-Type': 'text/plain' },
            });
            assert.deepEqual(r, {
                etag: 'etag-1', versionId: null, objectName: 'dir/object.txt', bucket: 'test-bucket', region: 'us-east-1',
                sha256Sum: createHash('sha256').update('object body').digest('hex'),
            });
        });

        it('accepts a local path and defaults metadata to {}', async () => {
            const s = await ready();
            const local = path.join(tmp, 'local.bin');
            fs.writeFileSync(local, 'local file');
            const put = mock.method(s.minioClient, 'putObject', async (_b: string, _n: string, stream: Readable) => {
                await readAll(stream);

                return { etag: 'e', versionId: null };
            });
            const r = await s.putSingleFile(local, 'local.bin');
            assert.equal(put.mock.calls[0].arguments[3], 10);
            assert.deepEqual(put.mock.calls[0].arguments[4], {});
            assert.ok(fs.existsSync(local), 'the local file is left alone');
            assert.equal(r.objectName, 'local.bin');
        });

        it('rejects when the local path is missing or the upload fails', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'putObject', async () => {
                throw new Error('upload failed');
            });
            await assert.rejects(s.putSingleFile(path.join(tmp, 'missing'), 'x'), { code: 'ENOENT' });
            const local = path.join(tmp, 'present');
            fs.writeFileSync(local, 'x');
            await assert.rejects(s.putSingleFile(local, 'x'), /upload failed/);
        });
    });

    describe('removing', () => {
        it('removeSingleFile() removes one object', async () => {
            const s = await ready();
            const rm = mock.method(s.minioClient, 'removeObject', async () => undefined);
            await s.removeSingleFile('a/b');
            assert.deepEqual(rm.mock.calls[0].arguments, ['test-bucket', 'a/b']);
            assert.equal(s.log.debug.mock.callCount(), 1);
        });

        it('removeSingleFile() logs and rethrows failures', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'removeObject', async () => {
                throw new Error('denied');
            });
            await assert.rejects(s.removeSingleFile('a/b'), /denied/);
            assert.equal(s.log.warn.mock.callCount(), 1);
            assert.equal(s.log.warn.mock.calls[0].arguments[1].objectName, 'a/b');
        });

        it('removeMultipleFiles() removes a list and returns the client result', async () => {
            const s = await ready();
            const rm = mock.method(s.minioClient, 'removeObjects', async () => [{ Key: 'x' }]);
            assert.deepEqual(await s.removeMultipleFiles(['x', 'y']), [{ Key: 'x' }]);
            assert.deepEqual(rm.mock.calls[0].arguments, ['test-bucket', ['x', 'y']]);
        });

        it('removeMultipleFiles() logs and rethrows failures', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'removeObjects', async () => {
                throw new Error('denied');
            });
            await assert.rejects(s.removeMultipleFiles(['x']), /denied/);
            assert.deepEqual(s.log.warn.mock.calls[0].arguments[1].objectNames, ['x']);
        });
    });

    describe('purgeByNamePrefix', () => {
        it('lists by prefix and removes in batches of serialOpBatchSize', async () => {
            const s = await ready();
            const names = Array.from({ length: 25 }, (_, i) => `p/${i}`);
            const list = mock.method(s.minioClient, 'listObjectsV2', () => listing(names));
            const batches: string[][] = [];
            mock.method(s.minioClient, 'removeObjects', async (_b: string, objectNames: string[]) => {
                batches.push([...objectNames]);
                await new Promise((r) => setImmediate(r));

                return [];
            });
            await s.purgeByNamePrefix('p/', false, 'p/0');
            assert.deepEqual(list.mock.calls[0].arguments, ['test-bucket', 'p/', false, 'p/0']);
            assert.deepEqual(batches.map((x) => x.length), [10, 10, 5]);
            assert.deepEqual(batches.flat(), names);
            const done = s.log.info.mock.calls.find((c) => c.arguments[0] === 'Batch purge completed');
            assert.ok(done);
            assert.equal(done.arguments[1].batch, 3);
            assert.equal(done.arguments[1].total, 25);
        });

        it('honours a custom batch size and an exact multiple of it', async () => {
            const s = await ready();
            s.serialOpBatchSize = 2;
            mock.method(s.minioClient, 'listObjectsV2', () => listing(['a', 'b', 'c', 'd']));
            const rm = mock.method(s.minioClient, 'removeObjects', async () => []);
            await s.purgeByNamePrefix('');
            assert.deepEqual(rm.mock.calls.map((c) => c.arguments[1]), [['a', 'b'], ['c', 'd']]);
        });

        it('skips entries without a name and does nothing for an empty listing', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'listObjectsV2', () => listing(['a', undefined, '']));
            const rm = mock.method(s.minioClient, 'removeObjects', async () => []);
            await s.purgeByNamePrefix('x');
            assert.deepEqual(rm.mock.calls.map((c) => c.arguments[1]), [['a']]);

            mock.method(s.minioClient, 'listObjectsV2', () => listing([]));
            await s.purgeByNamePrefix('y');
            assert.equal(rm.mock.callCount(), 1);
        });

        it('keeps going when a batch fails, logging a warning', async () => {
            const s = await ready();
            s.serialOpBatchSize = 1;
            mock.method(s.minioClient, 'listObjectsV2', () => listing(['a', 'b']));
            const rm = mock.method(s.minioClient, 'removeObjects', async (_b: string, names: string[]) => {
                if (names[0] === 'a') {
                    throw new Error('batch failed');
                }

                return [];
            });
            await s.purgeByNamePrefix('');
            assert.equal(rm.mock.callCount(), 2);
            assert.ok(s.log.warn.mock.calls.some((c) => c.arguments[0] === 'Error while purging files by prefix in batch'));
        });

        it('rejects when listing fails', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'listObjectsV2', () => new Readable({
                objectMode: true,
                read() {
                    this.destroy(new Error('list failed'));
                },
            }));
            await assert.rejects(s.purgeByNamePrefix('x'), /list failed/);
        });
    });

    describe('reading', () => {
        it('listByNamePrefix() collects the listing', async () => {
            const s = await ready();
            const list = mock.method(s.minioClient, 'listObjectsV2', () => listing(['a', 'b']));
            assert.deepEqual(await s.listByNamePrefix('pre/'), [{ name: 'a', size: 1 }, { name: 'b', size: 1 }]);
            assert.deepEqual(list.mock.calls[0].arguments, ['test-bucket', 'pre/', true, undefined]);
        });

        it('listByNamePrefix() rejects when listing fails', async () => {
            const s = await ready();
            mock.method(s.minioClient, 'listObjectsV2', () => new Readable({
                objectMode: true,
                read() {
                    this.destroy(new Error('list failed'));
                },
            }));
            await assert.rejects(s.listByNamePrefix('x'), /list failed/);
        });

        it('getSingleFile() and getSingleFileStat() delegate to the client', async () => {
            const s = await ready();
            const get = mock.method(s.minioClient, 'fGetObject', async () => undefined);
            const stat = mock.method(s.minioClient, 'statObject', async () => ({ size: 3, etag: 'e' }));
            await s.getSingleFile('obj', '/tmp/dest');
            assert.deepEqual(get.mock.calls[0].arguments, ['test-bucket', 'obj', '/tmp/dest']);
            assert.deepEqual(await s.getSingleFileStat('obj'), { size: 3, etag: 'e' });
            assert.deepEqual(stat.mock.calls[0].arguments, ['test-bucket', 'obj']);
        });

        it('signDownloadObject() presigns a GET URL locally', async () => {
            const s = await ready();
            const url = new URL(await s.signDownloadObject('dir/file.txt', undefined, { 'response-content-type': 'text/plain' }));
            assert.equal(url.origin, 'http://127.0.0.1:1');
            assert.equal(url.pathname, '/test-bucket/dir/file.txt');
            assert.equal(url.searchParams.get('X-Amz-Expires'), '1200');
            assert.equal(url.searchParams.get('response-content-type'), 'text/plain');
            assert.match(url.searchParams.get('X-Amz-Credential')!, /^test-access-key\/\d{8}\/us-east-1\/s3\/aws4_request$/);
            assert.match(url.searchParams.get('X-Amz-Signature')!, /^[0-9a-f]{64}$/);

            const short = new URL(await s.signDownloadObject('x', 60));
            assert.equal(short.searchParams.get('X-Amz-Expires'), '60');
        });
    });

    describe('against a MinIO server', () => {
        it('ensureBucket / putSingleFile / getSingleFile / purgeByNamePrefix round trip', { skip: 'needs a running MinIO server' }, () => {
            // Exercised above against a stubbed client only.
        });
    });
});

describe('ObjectStorageCompanion', () => {
    let base: string;
    let temp: TempFiles;
    let storage: ObjectStorage;

    before(async () => {
        base = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-minio-companion-'));
        temp = new TempFiles(path.join(base, 'tmp'));
        storage = new ObjectStorage(baseOptions());
        await Promise.all([temp.serviceReady(), storage.serviceReady()]);
    });
    after(async () => {
        await temp.standDown();
        await fs.promises.rm(base, { recursive: true, force: true });
    });
    afterEach(() => {
        mock.restoreAll();
    });

    it('listDir() lists under the prefix, collapsing slashes', async () => {
        const list = mock.method(storage, 'listByNamePrefix', async () => []);
        const c = new ObjectStorageCompanion(storage, temp, '//assets/');
        await c.listDir('/images/');
        await c.listDir('docs', true);
        assert.deepEqual(list.mock.calls.map((x) => x.arguments), [['assets/images/', false], ['assets/docs/', true]]);
    });

    it('getFile() downloads into a temp file and wraps it', async () => {
        const get = mock.method(storage, 'getSingleFile', async (_name: string, dest: string) => {
            fs.writeFileSync(dest, 'downloaded');
        });
        const c = new ObjectStorageCompanion(storage, temp, 'assets');
        const f = await c.getFile('/a//b.txt');
        assert.ok(f instanceof FancyFile);
        const [name, dest] = get.mock.calls[0].arguments;
        assert.equal(name, 'assets/a/b.txt');
        assert.equal(path.dirname(dest), temp.rootDir);
        assert.equal(await f.filePath, dest);
        assert.equal(await f.size, 10);
    });

    it('getFile() propagates download failures', async () => {
        mock.method(storage, 'getSingleFile', async () => {
            throw new Error('NoSuchKey');
        });
        await assert.rejects(new ObjectStorageCompanion(storage, temp, 'x').getFile('y'), /NoSuchKey/);
    });

    it('setFile() uploads under the prefix', async () => {
        const put = mock.method(storage, 'putSingleFile', async () => ({}) as any);
        const c = new ObjectStorageCompanion(storage, temp, 'assets/');
        await c.setFile('/x.txt', '/some/local/path');
        assert.deepEqual(put.mock.calls[0].arguments, ['/some/local/path', 'assets/x.txt']);
    });

    it('signFileDownload() signs under the prefix', async () => {
        const sign = mock.method(storage, 'signDownloadObject', async () => 'https://signed');
        const c = new ObjectStorageCompanion(storage, temp, 'assets');
        assert.equal(await c.signFileDownload('x.txt', 30, { a: 'b' }), 'https://signed');
        assert.deepEqual(sign.mock.calls[0].arguments, ['assets/x.txt', 30, { a: 'b' }]);
        await c.signFileDownload('y.txt');
        assert.deepEqual(sign.mock.calls[1].arguments, ['assets/y.txt', 1200, {}]);
    });

    it('does not prefix object names with "/" when there is no dir prefix', async () => {
        const put = mock.method(storage, 'putSingleFile', async () => ({}) as any);
        await new ObjectStorageCompanion(storage, temp).setFile('x.txt', '/local');
        assert.equal(put.mock.calls[0].arguments[1], 'x.txt');
    });
});
