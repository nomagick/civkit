import { EventEmitter } from 'events';
import * as pathModule from 'path';
import { promises as fsp, Stats } from 'fs';
import { decodeWithHintEncoding } from './encoding';
import { PromiseThrottle } from '@civkit/core/throttle';
import _ from '@civkit/core/lodash';
import type { WalkEntity, WalkOptions, WalkOutEntity } from '@civkit/core/fswalk';
export type { WalkEntity, WalkOptions, WalkOutEntity } from '@civkit/core/fswalk';

const bSep = Buffer.from(pathModule.sep);

export interface BWalkOptions extends WalkOptions {
    autoDecode?: string | boolean;
}

const presumedFsEncoding = process.platform === 'win32' ? 'cp936' : 'utf-8';

export class BFsWalk extends EventEmitter {

    static walk(fpath: string, options?: BWalkOptions) {
        const ins = new this(fpath, options);
        ins.bwalk().catch((err) => {
            ins.emit('error', err);
        });

        return ins;
    }

    static walkOut(fpath: string, options?: BWalkOptions): Promise<WalkOutEntity[]> {
        return new Promise((resolve, reject) => {
            const entries: any[] = [];
            const ins = new this(fpath, options);
            ins.on('end', () => {
                resolve(entries);
            });
            ins.on('error', (err: Error) => {
                reject(err);
            });
            ins.on('file', (file: any) => {
                entries.push(Object.assign({ type: 'file' }, file));
            });
            ins.on('dir', (dir: any) => {
                entries.push(Object.assign({ type: 'dir' }, dir));
            });
            ins.bwalk().catch((err) => {
                reject(err);
            });
        });
    }

    origPath: Buffer;
    followSymink: boolean;
    autoDecode: boolean | string;
    symlinkDepth: number;
    _kInstances: number = 0;
    throttle: PromiseThrottle;
    depthFirst: boolean;
    rootPrefix: Buffer;
    constructor(fpath: string | Buffer, _options: BWalkOptions = {}) {
        super();
        const options: any = _.defaults(_options, {
            throttle: 10,
            symlinkDepth: 30,
            followSymlink: false,
            autoDecode: 'utf-8',
            depthFirst: true,
            rootPrefix: ''
        });
        this.rootPrefix = Buffer.from(options.rootPrefix);
        this.origPath = Buffer.from(<any>fpath);
        this.followSymink = Boolean(options.followSymlink);
        this.autoDecode = options.autoDecode ? options.autoDecode : false;
        this.throttle = new PromiseThrottle(parseInt(options.throttle));
        this.symlinkDepth = parseInt(options.symlinkDepth);
        this.depthFirst = Boolean(options.depthFirst);
    }

    protected encodingHint() {
        return (typeof this.autoDecode === 'string' && this.autoDecode !== 'auto') ? this.autoDecode : presumedFsEncoding;
    }

    protected describe(absPath: Buffer, relativePathStack: Buffer[], stats: Stats) {
        const parts = relativePathStack.filter((x) => x.length);
        if (!this.autoDecode) {
            return {
                stats,
                path: absPath,
                relativePath: Buffer.concat(parts.flatMap((x, i) => i ? [bSep, x] : [x])),
            };
        }
        const encoding = this.encodingHint();
        const rPathVecs = _.compact(parts.map((x) => decodeWithHintEncoding(x, encoding)));

        return {
            stats,
            path: decodeWithHintEncoding(absPath, encoding),
            relativePath: rPathVecs.length ? pathModule.join(...rPathVecs) : '',
        };
    }

    protected async linkTarget(absPath: Buffer): Promise<Buffer> {
        const linkContent: Buffer = await fsp.readlink(absPath, 'buffer') as any;
        if (pathModule.isAbsolute(decodeWithHintEncoding(linkContent, this.encodingHint()))) {
            return linkContent;
        }
        // Relative targets are relative to the directory holding the link.
        const linkDir = absPath.subarray(0, absPath.lastIndexOf(bSep));

        return await fsp.realpath(Buffer.concat([linkDir, bSep, linkContent]), 'buffer') as any;
    }

    async bwalk(thePath: string | Buffer = this.origPath, relativePathStack: Buffer[] = [this.rootPrefix], symlinkDepth = this.symlinkDepth) {
        this._kInstances += 1;
        let acquiredResource: any = await this.throttle.acquire();

        const absPath: Buffer = thePath === this.origPath ? await fsp.realpath(thePath, 'buffer') as any : thePath as Buffer;
        const curStat: Stats = await fsp.lstat(absPath);


        const result: any = this.describe(absPath, relativePathStack, curStat);

        if (curStat.isFile()) {
            this.emit('file', result);

        } else if (curStat.isDirectory()) {
            this.emit('dir', result);
            const fList: Buffer[] = await fsp.readdir(absPath, 'buffer') as any;
            if (this.depthFirst && acquiredResource) {
                acquiredResource.release();
                acquiredResource = null;
            }
            for (const fName of fList) {
                const p = this.bwalk(Buffer.concat([absPath, bSep, fName]), [...relativePathStack, fName], symlinkDepth);
                if (this.depthFirst) {
                    await p;
                } else {
                    p.catch((err) => {
                        this.emit('error', err);
                    });
                }
            }
        } else if (curStat.isSymbolicLink()) {
            this.emit('symlink', result);
            if (this.followSymink && symlinkDepth > 0) {
                const theOtherEnd = await this.linkTarget(absPath);
                if (this.depthFirst && acquiredResource) {
                    acquiredResource.release();
                    acquiredResource = null;
                }
                const p = this.bwalk(theOtherEnd, relativePathStack, symlinkDepth - 1);
                if (this.depthFirst) {
                    await p;
                } else {
                    p.catch((err) => {
                        this.emit('error', err);
                    });
                }
            }
        } else {
            this.emit('other', result);
        }
        this._kInstances -= 1;
        if (acquiredResource) {
            acquiredResource.release();
        }
        if (this._kInstances === 0) {
            this.emit('end');
        }

        return;
    }

    async *iterBWalk(thePath: string | Buffer = this.origPath, relativePathStack: Buffer[] = [this.rootPrefix], symlinkDepth = this.symlinkDepth): AsyncGenerator<{
        type: 'dir' | 'file' | 'symlink' | 'other',
        result: WalkEntity
    }> {
        const absPath: Buffer = thePath === this.origPath ? await fsp.realpath(thePath, 'buffer') as any : thePath as Buffer;
        const curStat: Stats = await fsp.lstat(absPath);

        const result: any = this.describe(absPath, relativePathStack, curStat);

        const downStreams = [];

        if (curStat.isFile()) {
            yield { type: 'file', result };
        } else if (curStat.isDirectory()) {
            yield { type: 'dir', result };
            const fList: Buffer[] = await fsp.readdir(absPath, 'buffer') as any;
            for (const fName of fList) {
                const downStream = this.iterBWalk(Buffer.concat([absPath, bSep, fName]), [...relativePathStack, fName], symlinkDepth);
                if (this.depthFirst) {
                    yield* downStream;
                } else {
                    downStreams.push(downStream);
                }
            }
        } else if (curStat.isSymbolicLink()) {
            yield { type: 'symlink', result };
            if (this.followSymink && symlinkDepth > 0) {
                const theOtherEnd = await this.linkTarget(absPath);
                const downStream = this.iterBWalk(theOtherEnd, relativePathStack, symlinkDepth - 1);
                if (this.depthFirst) {
                    yield* downStream;
                } else {
                    downStreams.push(downStream);
                }
            }
        } else {
            yield { type: 'other', result };
        }

        if (downStreams.length) {
            for (const downStream of downStreams) {
                yield* downStream;
            }
        }

        return;
    }
}

export interface BFsWalk extends EventEmitter {
    on(event: 'file', listener: (entry: WalkEntity) => void): this;
    on(event: 'symlink', listener: (entry: WalkEntity) => void): this;
    on(event: 'dir', listener: (entry: WalkEntity) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
}
