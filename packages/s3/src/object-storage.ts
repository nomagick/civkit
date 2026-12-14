// Object storage on S3-compatible services (AWS S3, MinIO, R2, ...) with civkit's own S3 client (./client):
// no dependencies, no SDK. The service API mirrors @civkit/minio, so switching between the two is a change of
// import; the full client is `s3Client`, as `minioClient` is there.
import { pathToFileURL } from 'url';
import { AsyncService } from '@civkit/core/async-service';
import { LoggerInterface } from '@civkit/core/logger';
import { AbstractTempFileManger, FancyFile } from '@civkit/fs';
import { BucketItem, ObjectMetadata, ObjectStat, RemoveObjectsError, S3Client, S3ClientOptions, UploadedObjectInfo } from './client';

export * from './client';
export * as sigv4 from './sigv4';
export * as xml from './xml';

export interface ObjectStorageOptions extends S3ClientOptions {
    bucket: string;
}

/** Metadata to store with an object: standard headers (Content-Type, Cache-Control, ...) and x-amz-* go as is, anything else as x-amz-meta-*. */
export type ItemBucketMetadata = ObjectMetadata;

export abstract class AbstractObjectStorageService extends AsyncService {
    protected abstract logger: LoggerInterface;

    abstract options: ObjectStorageOptions;

    s3Client!: S3Client;

    serialOpBatchSize: number = 10;

    override async init() {
        if (!this.options.bucket) {
            throw new Error('No bucket specified');
        }
        this.options.region ||= 'us-east-1';
        this.options.useSSL ??= true;

        this.s3Client = new S3Client(this.options);
    }

    get bucket() {
        return this.options.bucket;
    }

    get region() {
        return this.options.region!;
    }

    bucketExists() {
        return this.s3Client.bucketExists(this.bucket);
    }

    makeBucket() {
        return this.s3Client.makeBucket(this.bucket, this.region);
    }

    async ensureBucket() {
        await this.serviceReady();
        if (!await this.bucketExists()) {
            this.logger.warn(
                'Object storage bucket did not exist, creating...',
                { bucket: this.bucket, region: this.region }
            );
            await this.makeBucket();
            this.logger.info(
                'Object storage bucket successfully created.',
                { bucket: this.bucket, region: this.region }
            );
        }
    }

    /** Uploads a file: one PUT signed with the file's sha256, or multipart above the client's partSize. */
    async putSingleFile(inputFileHandle: string | FancyFile, objectName: string, meta: ItemBucketMetadata = {}) {
        const file = typeof inputFileHandle === 'string' ? FancyFile.auto(pathToFileURL(inputFileHandle)) : inputFileHandle;
        const sha256Sum = await file.sha256Sum;

        const r: UploadedObjectInfo = await this.s3Client.putObject(this.bucket, objectName, await file.createReadStream(), {
            size: await file.size, metadata: meta, sha256: sha256Sum,
        });

        return { ...r, objectName, bucket: this.bucket, region: this.region, sha256Sum };
    }

    async removeSingleFile(objectName: string) {
        this.logger.debug('Removing single file', {
            bucket: this.bucket, objectName, region: this.region,
        });

        try {
            await this.s3Client.removeObject(this.bucket, objectName);
        } catch (err) {
            this.logger.warn('Error removing single file from object storage', {
                bucket: this.bucket, objectName, region: this.region, err,
            });

            throw err;
        }
    }

    /** Deletes the objects, 1000 per request; resolves to the objects the service failed to delete. */
    async removeMultipleFiles(objectNames: string[]): Promise<RemoveObjectsError[]> {
        this.logger.debug('Removing multiple files', {
            bucket: this.bucket, objectNames, region: this.region,
        });

        try {
            return await this.s3Client.removeObjects(this.bucket, objectNames);
        } catch (err) {
            this.logger.warn('Error removing multiple files from object storage', {
                bucket: this.bucket, objectNames, region: this.region, err,
            });

            throw err;
        }
    }

    /** Lists objects (and, when not recursive, common prefixes) page by page. */
    iterateByNamePrefix(objectNamePrefix: string, recursive: boolean = true, startAfter?: string): AsyncGenerator<BucketItem> {
        return this.s3Client.listObjects(this.bucket, { prefix: objectNamePrefix, delimiter: recursive ? undefined : '/', startAfter });
    }

    async listByNamePrefix(objectNamePrefix: string, recursive: boolean = true, startAfter?: string) {
        const items: BucketItem[] = [];
        for await (const x of this.iterateByNamePrefix(objectNamePrefix, recursive, startAfter)) {
            items.push(x);
        }

        return items;
    }

    async purgeByNamePrefix(objectNamePrefix: string, recursive: boolean = true, startAfter?: string) {
        let batchCounter = 0;
        let totalCounter = 0;
        const batchRemove = async (objectNames: string[]) => {
            const safeObjectNames = objectNames.filter(Boolean);
            if (!safeObjectNames.length) {
                return;
            }

            batchCounter += 1;
            this.logger.info('Purging name prefix from object storage...', {
                batch: batchCounter,
                batchSize: safeObjectNames.length,
                total: totalCounter,
                bucket: this.bucket,
                region: this.region,
                objectNames: safeObjectNames
            });
            try {
                await this.removeMultipleFiles(safeObjectNames);
            } catch (err) {
                this.logger.warn('Error while purging files by prefix in batch', {
                    bucket: this.bucket, objectNames: safeObjectNames, region: this.region, err,
                });
            }
        };

        let buff: string[] = [];
        for await (const x of this.iterateByNamePrefix(objectNamePrefix, recursive, startAfter)) {
            buff.push(x.name!);
            totalCounter += 1;
            if (buff.length >= this.serialOpBatchSize) {
                await batchRemove(buff);
                buff = [];
            }
        }
        await batchRemove(buff);

        this.logger.info('Batch purge completed', {
            batch: batchCounter,
            total: totalCounter,
            bucket: this.bucket,
            region: this.region,
            prefix: objectNamePrefix
        });
    }

    /** Downloads an object to destPath; the file only appears once the download is complete. */
    async getSingleFile(objName: string, destPath: string) {
        await this.s3Client.fGetObject(this.bucket, objName, destPath);
    }

    getSingleFileStat(objPath: string): Promise<ObjectStat> {
        return this.s3Client.statObject(this.bucket, objPath);
    }

    /** A presigned GET URL; respHeaders are response-* overrides such as `response-content-disposition`. */
    async signDownloadObject(
        objName: string,
        expirySeconds: number = 1200,
        respHeaders: { [k: string]: string; } = {}
    ) {
        return this.s3Client.presignedGetObject(this.bucket, objName, expirySeconds, respHeaders);
    }
}

export class ObjectStorageCompanion {
    constructor(
        protected storageService: AbstractObjectStorageService,
        protected tempService: AbstractTempFileManger,
        protected dirPrefix: string = ''
    ) {
        this.dirPrefix = dirPrefix.replace(/^\/+/, '');
    }

    protected objectName(...parts: string[]) {
        return [this.dirPrefix, ...parts].join('/').replaceAll(/\/+/g, '/').replace(/^\//, '');
    }

    listDir(dirName: string, recursive = false) {
        return this.storageService.listByNamePrefix(this.objectName(dirName, ''), recursive);
    }

    async getFile(pathName: string) {
        const localPath = this.tempService.alloc();
        await this.storageService.getSingleFile(this.objectName(pathName), localPath);

        const r = FancyFile.auto(pathToFileURL(localPath));

        return this.tempService.bindPathTo(r, localPath);
    }

    setFile(pathName: string, fancyFile: FancyFile | string) {
        return this.storageService.putSingleFile(fancyFile, this.objectName(pathName));
    }

    signFileDownload(
        pathName: string,
        expirySeconds: number = 1200,
        respHeaders: { [k: string]: string; } = {}
    ) {
        return this.storageService.signDownloadObject(this.objectName(pathName), expirySeconds, respHeaders);
    }
}
