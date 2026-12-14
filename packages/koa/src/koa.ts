
import _ from '@civkit/core/lodash';
import busboy from 'busboy';

import os from 'os';
import { randomBytes } from 'crypto';

import { Readable } from 'stream';
import type { Context, Middleware } from 'koa';
import Koa from 'koa';
import compose from 'koa-compose';

import { bodyParser } from '@koa/bodyparser';
import {
    AbstractTempFileManger,
    mimeOf,
    parseContentType,
    restoreContentType,
    UploadedFile,
} from '@civkit/fs';
import {
    AsyncService,
    Defer,
    LoggerInterface,
    TimeoutError,
} from '@civkit/core';
import { NDJsonStream } from '@civkit/rpc/nd-json';
import {
    RPCHost,
    RPC_CALL_ENVIRONMENT,
    rpcExport,
    ApplicationError,
    DataStreamBrokenError,
    extractTransferProtocolMeta,
    TransferProtocolMetadata,
    AbstractRPCRegistry,
    OpenAPIManager,
    cleanParams,
    normalizeRPCOutput,
} from '@civkit/rpc';
import { runOnce } from '@civkit/core/decorators';
import { humanReadableDataSize } from '@civkit/core/readability';
import { marshalErrorLike } from '@civkit/core/lang';
import { AbstractAsyncContext, parseTraceparent00, setupTraceCtx } from '@civkit/core/async-context';
import { TrieRouter } from '@civkit/core/trie-router';
import http, { IncomingHttpHeaders, METHODS } from 'http';
import type http2 from 'http2';
export { UploadedFile } from '@civkit/fs';


export type ParsedContext = Context & {
    request: { body: { [key: string]: any; }; };
    files: UploadedFile[];
};

interface RPCRouteEntry {
    httpMethods: string[];
    rpcMethod: string;
}
interface NativeRouteEntry {
    httpMethods: string[];
    handler: Middleware<any, any, any>;
}

type RouteEntry = RPCRouteEntry | NativeRouteEntry;

export abstract class KoaRPCRegistry extends AbstractRPCRegistry {
    protected abstract logger: LoggerInterface;
    protected abstract tempFileManager: AbstractTempFileManger;
    protected abstract ctxMgr: AbstractAsyncContext;
    abstract title: string;

    router = new TrieRouter<RouteEntry>();

    openAPIManager = new OpenAPIManager();

    routerPrefix = '';
    rpcPrefix = '/rpc';
    openapiJsonPath = '/openapi.json';


    _RECEIVE_TIMEOUT = 60 * 60 * 1000;
    _MULTIPART_LIMITS: busboy.Limits = {
        fieldNameSize: 1024,
        fieldSize: 1024 * 1024 * 2,
    };
    _BODY_PARSER_LIMIT = '50mb';

    _RESPONSE_STREAM_MODE: 'direct' | 'koa' = 'koa';

    koaMiddlewares: Middleware[] = [
        this.__basicErrorHandler.bind(this),
        this.__CORSAllowAllMiddleware,
        this.__bodyParser.bind(this),
        this.__multiParse.bind(this)
    ];

    protected __bodyParserInstance?: ReturnType<typeof bodyParser>;
    // Built on first use, so that subclass overrides of _BODY_PARSER_LIMIT apply.
    protected __bodyParser(ctx: Context, next: () => Promise<any>) {
        this.__bodyParserInstance ??= bodyParser({
            enableTypes: ['json', 'form', 'text'],
            extendTypes: {
                text: ['application/xml', 'text/xml']
            },
            textLimit: this._BODY_PARSER_LIMIT,
            jsonLimit: this._BODY_PARSER_LIMIT,
            xmlLimit: this._BODY_PARSER_LIMIT,
            // Parse bodies of every method (the default is only POST/PUT/PATCH): routes may use any method.
            parsedMethods: METHODS,
        });

        return this.__bodyParserInstance(ctx, next);
    }

    resetRouter() {
        this.router = new TrieRouter<RouteEntry>();
        for (const [methodName, , methodConfig] of this.dump()) {
            const httpConfig: {
                action?: string | string[];
                path?: string;
            } | undefined = methodConfig.proto?.http || methodConfig.ext?.http;

            const tags = [...(methodConfig.tags || []), ...methodName.split('.').filter(Boolean)];

            let methods = ['POST'];
            if (httpConfig?.action) {
                if (typeof httpConfig.action === 'string') {
                    methods.length = 0;
                    methods.push(httpConfig.action);
                } else if (Array.isArray(httpConfig.action)) {
                    methods.length = 0;
                    methods.push(...httpConfig.action);
                }
            }
            methods = _(methods).compact().map((x) => x.toUpperCase()).uniq().value();

            const httpRegistered = new WeakSet();
            if (httpConfig?.path && !httpRegistered.has(methodConfig)) {
                httpRegistered.add(methodConfig);
                const regUrl = `/${httpConfig.path}`.replace(/^\/+/, '/');
                this.router.register(
                    regUrl,
                    {
                        rpcMethod: methodName,
                        httpMethods: methods,
                    },

                );
                this.openAPIManager.document(
                    regUrl.split('/').map((x) => x.startsWith(':') ? `{${x.replace(/^:+/, '')}}` : x).join('/'),
                    methods,
                    methodConfig,
                    {
                        style: 'http',
                        tags
                    }
                );

                if (process.env.DEBUG) {
                    this.logger.debug(
                        `HTTP Route: ${methods} /${httpConfig.path.replace(/^\/+/, '')} => rpc(${methodName})`,
                        { httpConfig }
                    );
                }
            } else {
                const apiPath = `/${methodName.split('.').join('/')}`;
                this.router.register(
                    apiPath,
                    {
                        rpcMethod: methodName,
                        httpMethods: methods,
                    }
                );

                this.openAPIManager.document(
                    apiPath.split('/').map((x) => x.startsWith(':') ? `{${x.substring(1)}}` : x).join('/'),
                    methods,
                    methodConfig,
                    {
                        style: 'http',
                        tags
                    }
                );

                if (process.env.DEBUG) {
                    this.logger.debug(
                        `HTTP Route: ${methods} ${apiPath} => rpc(${methodName})`,
                        { httpConfig }
                    );
                }
            }



            const rpcPath = `${this.rpcPrefix}/${methodName}`;
            this.router.register(
                rpcPath,
                {
                    rpcMethod: methodName,
                    httpMethods: methods,
                }
            );
            this.openAPIManager.document(
                rpcPath.split('/').map((x) => x.startsWith(':') ? `{${x.substring(1)}}` : x).join('/'),
                methods,
                methodConfig,
                {
                    style: 'rpc',
                    tags
                }
            );

            if (process.env.DEBUG) {
                this.logger.debug(
                    `HTTP Route: ${methods} ${rpcPath} => rpc(${methodName})`,
                    { httpConfig }
                );
            }
        }

        this.router.register(this.openapiJsonPath,
            {
                httpMethods: ['GET'],
                handler: compose([
                    this.__CORSAllowAllMiddleware,
                    (ctx) => {
                        const baseURL = new URL(ctx.URL.toString());
                        baseURL.pathname = baseURL.pathname.replace(this.openapiJsonPath, '').replace(/\/+$/g, '');
                        baseURL.search = '';
                        ctx.body = this.openAPIManager.createOpenAPIObject(
                            baseURL.toString(),
                            this.mergeToOpenAPI(),
                            (this.constructor as typeof AbstractRPCRegistry).envelope,
                            { style: 'http', ...ctx.request.query }
                        );
                    }
                ])
            }
        );
    }

    protected getOpenAPIInfo(): { [k: string]: any } {
        return {
            title: this.title,
            description: `${this.title} openapi document`,
            'x-logo': {
                url: `/favicon.ico`,
            }
        };
    }

    protected mergeToOpenAPI(): object {
        return {
            info: this.getOpenAPIInfo()
        };
    }

    protected applyTransferProtocolMeta(ctx: Context, protocolMeta?: TransferProtocolMetadata) {
        if (protocolMeta) {
            if (Number.isInteger(protocolMeta.code)) {
                ctx.status = protocolMeta.code!;
            }
            if (protocolMeta.contentType) {
                ctx.set('Content-Type', protocolMeta.contentType);
            }
            if (protocolMeta.headers) {
                for (const [key, value] of Object.entries(protocolMeta.headers)) {
                    if (value === undefined) {
                        continue;
                    }
                    ctx.set(key, value);
                }
            }
        }
    }

    makeShimController() {
        this.resetRouter();

        const shimController = async (ctx: Context, next: (err?: Error) => Promise<unknown>) => {
            const path = ctx.path;
            if (!path.startsWith(this.routerPrefix)) {
                return next();
            }
            const matchPath = path.slice(this.routerPrefix.length);
            const allMatched = this.router.match(matchPath);
            if (!allMatched.length) {
                ctx.status = 404;

                return next();
            }
            const uMethod = ctx.method.toUpperCase();
            if (uMethod === 'OPTIONS') {
                ctx.status = 200;

                return next();
            }
            let finalMatch;
            const allowedMethods = new Set<string>();
            for (const matched of allMatched) {
                const [matchedEntry] = matched;
                if (!matchedEntry.httpMethods.includes(uMethod)) {
                    matchedEntry.httpMethods.forEach((x) => allowedMethods.add(x));
                    continue;
                }
                finalMatch = matched;
                break;
            }
            if (!finalMatch) {
                ctx.status = 405;
                ctx.set('Allow', Array.from(allowedMethods).join(', '));

                return next();
            }
            const [matchedEntry, params] = finalMatch;

            if ((matchedEntry as NativeRouteEntry).handler) {
                return (matchedEntry as NativeRouteEntry).handler(ctx, next);
            }

            const methodName = (matchedEntry as RPCRouteEntry).rpcMethod;

            ctx.params = params;
            const jointInput = {
                ...ctx.query,
                ...(_.isPlainObject(ctx.request.body) ? ctx.request.body : {} as any),
                ...cleanParams(ctx.params),
            };


            ctx.status = 404;
            const keepAliveTimer = setTimeout(() => {
                ctx.socket.setKeepAlive?.(true, 2 * 1000);
            }, 2 * 1000);
            let done = false;
            try {
                await this.serviceReady();
                const rpcHost = this.host(methodName) as RPCHost;
                const hostIsAsyncService = rpcHost instanceof AsyncService;

                if (hostIsAsyncService && rpcHost.serviceStatus !== 'ready') {
                    // RPC host may be crippled, if this is the case, assert its back up again.
                    this.logger.info(`${rpcHost.constructor.name} is not ready upon a request, trying to bring it up...`);
                    await rpcHost.serviceReady();
                    this.logger.info(`${rpcHost.constructor.name} recovered successfully`);
                }

                const abortController = new AbortController();
                ctx.res.once('close', () => {
                    if (!done) {
                        abortController.abort('Connection closed by the other end.');
                    }
                });

                const result = await this.ctxMgr.run(() => {
                    const asyncCtx = this.ctxMgr.ctx;
                    Object.setPrototypeOf(asyncCtx, ctx);
                    return this.call(methodName, jointInput, { env: ctx, signal: abortController.signal });
                });
                const output = normalizeRPCOutput(result.output);
                clearTimeout(keepAliveTimer);

                // eslint-disable-next-line @typescript-eslint/no-magic-numbers
                if (ctx.status === 404) {
                    ctx.status = 200;
                }

                if (output instanceof Readable || (typeof output?.pipe) === 'function') {
                    ctx.socket.setKeepAlive?.(true, 1000);
                    let resStream = output;

                    this.applyTransferProtocolMeta(ctx, result.tpm);
                    if (output.readableObjectMode) {
                        const transformStream = new NDJsonStream();
                        this.applyTransferProtocolMeta(ctx, extractTransferProtocolMeta(transformStream));
                        output.pipe(transformStream, { end: true });
                        resStream = transformStream;
                    }
                    output.once('end', () => done = true);
                    ctx.res.once('close', () => {
                        if (!output.readableEnded) {
                            this.logger.warn(`Response stream closed before readable ended, probably downstream socket closed.`);
                            output.once('error', (err: any) => {
                                this.logger.warn(`Error occurred in response stream: ${err}`, {
                                    err
                                });
                            });
                            output.destroy(new Error('Downstream socket closed'));
                        }
                    });
                    if (this._RESPONSE_STREAM_MODE === 'direct') {
                        ctx.respond = false;
                        resStream.pipe(ctx.res, { end: true });
                    } else {
                        ctx.body = resStream;
                    }
                } else if (Buffer.isBuffer(output)) {
                    if (!(result.tpm?.contentType)) {
                        const contentType = restoreContentType(await mimeOf(output));
                        ctx.set('Content-Type', contentType);
                    }
                    this.applyTransferProtocolMeta(ctx, result.tpm);
                    ctx.body = output;
                    done = true;
                } else if (output instanceof Blob) {
                    if (output.type) {
                        ctx.set('Content-Type', output.type);
                    }
                    if (output.size) {
                        ctx.set('Content-Length', `${output.size}`);
                    }
                    const fname = (output as any).name;
                    if (fname) {
                        ctx.set('Content-Disposition', `attachment; filename="${fname}"; filename*=UTF-8''${encodeURIComponent(fname)}`);
                    }
                    ctx.socket?.setKeepAlive(true, 1000);
                    this.applyTransferProtocolMeta(ctx, result.tpm);

                    const nodeStream = Readable.fromWeb(output.stream());
                    nodeStream.once('end', () => done = true);
                    if (this._RESPONSE_STREAM_MODE === 'direct') {
                        ctx.respond = false;
                        nodeStream.pipe(ctx.res, { end: true });
                    } else {
                        ctx.body = nodeStream;
                    }
                    ctx.res.once('close', () => {
                        if (!nodeStream.readableEnded) {
                            this.logger.warn(`Response stream closed before readable ended, probably downstream socket closed.`);
                            nodeStream.once('error', (err: any) => {
                                this.logger.warn(`Error occurred in response stream: ${err}`, {
                                    err
                                });
                            });
                            nodeStream.destroy(new Error('Downstream socket closed'));
                        }
                    });
                } else if (typeof output === 'string') {
                    ctx.set('Content-Type', 'text/plain; charset=utf-8');
                    this.applyTransferProtocolMeta(ctx, result.tpm);
                    ctx.body = output;
                    done = true;
                } else {
                    ctx.set('Content-Type', 'application/json; charset=utf-8');
                    this.applyTransferProtocolMeta(ctx, result.tpm);
                    ctx.body = output;
                    done = true;
                }

                if (!result.succ) {
                    this.logger.warn(`Error serving incoming request`, { brief: this.briefKoaRequest(ctx), err: marshalErrorLike(result.err) });
                    if (result.err?.stack) {
                        this.logger.warn(`Stacktrace: \n`, result.err?.stack);
                    }
                }
            } catch (err: any) {
                // Note that the shim controller doesn't suppose to throw any error.
                clearTimeout(keepAliveTimer);
                this.logger.warn(`Error serving incoming request`, { brief: this.briefKoaRequest(ctx), err: marshalErrorLike(err) });
                if (err?.stack) {
                    this.logger.warn(`Stacktrace: \n`, err?.stack);
                }
                done = true;
                // koa-compose's next() takes no error: rethrow for __basicErrorHandler to answer.
                throw err;
            }

            return next();
        };

        return compose([...this.koaMiddlewares, shimController]);
    }

    briefHeaders(headers: IncomingHttpHeaders) {
        const result: Record<string, string> = {};
        for (const [key, value] of Object.entries(headers)) {
            if (typeof value === 'string') {
                result[key] = value;
            } else if (Array.isArray(value)) {
                result[key] = value.join(',');
            } else {
                result[key] = `${value}`;
            }
        }

        if (result.authorization) {
            // eslint-disable-next-line @typescript-eslint/no-magic-numbers
            result.authorization = `[REDACTED ${result.authorization.length} characters ends with ${result.authorization.slice(-4)}]`;
        }

        if (result.cookie) {
            // eslint-disable-next-line @typescript-eslint/no-magic-numbers
            result.cookie = `[REDACTED ${result.cookie.length} characters]`;
        }

        return result;
    }

    briefKoaRequest(ctx: Context) {
        return {
            code: ctx.response.status,
            resp: this.briefBody(ctx.body),

            ip: ctx.ip,
            ips: ctx.ips,
            host: ctx.host,
            method: ctx.method,
            url: ctx.request.originalUrl,
            headers: this.briefHeaders(ctx.request.headers),
            traceId: this.ctxMgr.get('traceId'),
            traceT0: this.ctxMgr.get('traceT0'),
        };
    }

    briefBody(body: unknown) {
        if (Buffer.isBuffer(body)) {
            return `[Buffer(${body.byteLength})]`;
        }

        if (body instanceof Blob) {
            return `[Blob(${body.size})]`;
        }

        if (typeof (body as Readable)?.pipe === 'function') {
            return `[Stream]`;
        }

        if ((body as string)?.length > 1024) {
            return `[LargeTextAlike(${(body as string).length})]`;
        }

        return body;
    }

    override async exec(name: string, input: object, env?: object, signal?: AbortSignal) {
        this.emit('run', name, input, env);
        const startTime = Date.now();
        try {
            const result = await super.exec(name, input, env, signal);

            this.emit('ran', name, input, result, startTime, env);

            return result;
        } catch (err) {

            this.emit('fail', err, name, input, startTime, env);

            throw err;
        }

    }

    protected async __multiParse(ctx: Context, next: () => Promise<void>) {
        if (
            !ctx.request.header['content-type'] ||
            !(ctx.request.header['content-type'].indexOf('multipart/form-data') >= 0)
        ) {
            return next();
        }

        const boy = busboy({
            headers: ctx.headers,
            limits: this._MULTIPART_LIMITS,
        });

        const allFiles: UploadedFile[] = [];
        if (!ctx.request.body) {
            ctx.request.body = {
                __files: allFiles,
            };
        }

        const reqBody = ctx.request.body as Record<string, any>;

        ctx.files = allFiles;

        boy.on('field', (
            fieldName,
            val,
            info
        ) => {
            const decodedFieldName = decodeURIComponent(fieldName);
            let parsedVal = val;
            if (info.mimeType.startsWith('application/json')) {
                try {
                    parsedVal = JSON.parse(val);
                } catch (_err) {
                    // swallow for now
                    // logger.warn({ err: err, fieldName, val }, 'Failed to parse JSON');
                }
            }

            if (decodedFieldName.endsWith('[]')) {
                const realFieldName = decodedFieldName.slice(0, decodedFieldName.length - 2);
                if (Array.isArray(reqBody[realFieldName])) {
                    reqBody[realFieldName].push(parsedVal);
                } else {
                    reqBody[realFieldName] = [parsedVal];
                }
            } else {
                reqBody[decodedFieldName] = parsedVal;
            }
        });

        boy.on('file', (fieldName, fileStream, info) => {
            const file: UploadedFile = this.tempFileManager.cacheReadable(fileStream as any, info.filename);
            const decodedFieldName = decodeURIComponent(fieldName);
            file.field = decodedFieldName;
            file.claimedName = info.filename;
            file.claimedMime = info.mimeType;
            file.claimedContentType = parseContentType(info.mimeType);

            if (decodedFieldName.endsWith('[]')) {
                const realFieldName = decodedFieldName.slice(0, decodedFieldName.length - 2);
                if (Array.isArray(reqBody[realFieldName])) {
                    reqBody[realFieldName].push(file);
                } else {
                    reqBody[realFieldName] = [file];
                }
            } else {
                reqBody[decodedFieldName] = file;
            }
            allFiles.push(file);
        });

        const deferred = Defer();
        const deletionOfFiles = () => {
            return Promise.all(allFiles.map((x) => x.unlink())).catch(() => undefined);
        };
        boy.once('finish', () => {
            deferred.resolve(allFiles);
        });

        boy.on('error', (err: Error) => {
            deletionOfFiles();
            deferred.reject(new DataStreamBrokenError({
                message: `${err.message || err}`,
                cause: err,
            }));
        });

        ctx.req.pipe(boy);

        await deferred.promise;

        try {
            return await next();
        } finally {
            if (ctx.res.writable) {
                ctx.res.once('close', () => {
                    deletionOfFiles();
                });
            } else {
                deletionOfFiles();
            }
        }
    }

    protected async __binaryParse(ctx: Context, next: () => Promise<void>) {
        if (!_.isEmpty(ctx.request.body)) {
            return next();
        }

        let useTimeout = false;
        if (!ctx.request.header['content-length']) {
            useTimeout = true;
        }
        const mimeVec = parseContentType(ctx.request.header['content-type'] || 'application/octet-stream');
        const cachedFile = this.tempFileManager.cacheReadable(ctx.req) as UploadedFile;
        if (useTimeout) {
            const timer = setTimeout(() => {
                ctx.req.destroy(new TimeoutError(`Unbounded request timedout after ${this._RECEIVE_TIMEOUT} ms`));
            }, this._RECEIVE_TIMEOUT);

            ctx.req.once('end', () => clearTimeout(timer));
        }

        if (mimeVec) {
            cachedFile.claimedContentType = mimeVec;
        }

        ctx.request.body = {
            __files: [cachedFile],
            file: cachedFile,
        };

        const reqBody = ctx.request.body as Record<string, any>;

        ctx.files = reqBody.__files;

        try {
            await cachedFile.ready;

            return await next();
        } finally {
            if (ctx.res.writable) {
                ctx.res.once('close', () => {
                    cachedFile.unlink().catch(this.logger.warn);
                });
            }
            else {
                cachedFile.unlink().catch(this.logger.warn);
            }
        }
    }

    protected __CORSAllowOnceMiddleware(ctx: Context, next: () => Promise<any>) {
        if (ctx.method.toUpperCase() !== 'OPTIONS') {
            return next();
        }
        const requestOrigin = ctx.request.header.origin;
        if (!requestOrigin) {
            return next();
        }
        ctx.response.set('Access-Control-Allow-Origin', requestOrigin);

        const customMethod = ctx.request.header['Access-Control-Request-Method'.toLowerCase()];
        const customHeaders = ctx.request.header['Access-Control-Request-Headers'.toLowerCase()];
        if (customMethod) {
            ctx.response.set('Access-Control-Allow-Methods', customMethod);
        }
        if (customHeaders) {
            ctx.response.set('Access-Control-Allow-Headers', customHeaders);
        }
        ctx.response.set('Access-Control-Allow-Credentials', 'true');

        ctx.status = 200;

        return;
    }

    protected __CORSAllowAllMiddleware(ctx: Context, next: () => Promise<any>) {
        const requestOrigin = ctx.request.header.origin;
        if (!requestOrigin) {
            return next();
        }
        ctx.response.set('Access-Control-Allow-Origin', requestOrigin);
        ctx.response.set('Access-Control-Max-Age', '25200');
        ctx.response.set('Access-Control-Allow-Credentials', 'true');
        if (ctx.method.toUpperCase() !== 'OPTIONS') {
            return next();
        }
        ctx.status = 200;
        const customMethod = ctx.request.header['Access-Control-Request-Method'.toLowerCase()];
        const customHeaders = ctx.request.header['Access-Control-Request-Headers'.toLowerCase()];
        if (customMethod) {
            ctx.response.set('Access-Control-Allow-Methods',
                ['GET', 'POST', 'OPTIONS', 'HEAD', 'PUT', 'DELETE', 'PATCH', 'TRACE'].join(',')
            );
        }
        if (customHeaders) {
            ctx.response.set('Access-Control-Allow-Headers', customHeaders);
        }

        return next();
    }

    protected async __basicErrorHandler(ctx: Context, next: () => Promise<any>) {
        try {
            await next();
        } catch (err: any) {
            this.logger.warn(`HTTP framework stack error: ${err?.message || err}`, { brief: this.briefKoaRequest(ctx), err });

            ctx.status = 500;
            ctx.body = 'internal server error';
            if (err instanceof ApplicationError) {
                const tpm = extractTransferProtocolMeta(err);
                if (tpm?.code) {
                    ctx.status = tpm.code;
                }
                if (tpm?.contentType) {
                    ctx.set('Content-Type', tpm.contentType);
                }
                if (tpm?.headers) {
                    for (const [key, value] of Object.entries(tpm.headers)) {
                        if (value === undefined) {
                            continue;
                        }
                        ctx.set(key, value);
                    }
                }
                ctx.body = await rpcExport(err);
            }
        }
    }

    protected __noop(ctx: Context, next: () => Promise<any>) {
        ctx.status = 200;
        ctx.body = '';

        return next();
    }

    async registerParticularRoute(
        rpcMethod: string,
        qPath: string,
    ) {
        const methodConfig = this.conf.get(rpcMethod);
        if (!methodConfig) {
            throw new Error(`No such rpc method: ${rpcMethod}`);
        }
        const httpConfig: {
            action?: string | string[];
            path?: string;
        } | undefined = methodConfig.proto?.http || methodConfig.ext?.http;

        let methods = ['POST'];
        if (httpConfig?.action) {
            if (typeof httpConfig.action === 'string') {
                methods.length = 0;
                methods.push(httpConfig.action);
            } else if (Array.isArray(httpConfig.action)) {
                methods.length = 0;
                methods.push(...httpConfig.action);
            }
        }
        methods = _(methods).compact().map((x) => x.toUpperCase()).uniq().value();

        this.router.register(
            qPath,
            {
                rpcMethod,
                httpMethods: methods,
            }
        );

        if (process.env.DEBUG) {
            this.logger.debug(
                `HTTP Route: ${methods} ${qPath} => rpc(${rpcMethod})`,
                { httpConfig }
            );
        }
    }
}

export interface KoaRPCRegistry {
    on(event: 'run', listener: (name: string, input: {
        [RPC_CALL_ENVIRONMENT]: any;
        [k: string]: any;
    }) => void): this;
    on(event: 'ran', listener: (name: string, input: {
        [RPC_CALL_ENVIRONMENT]: any;
        [k: string]: any;
    }, result: unknown) => void, startTimeTs: number): this;
    on(event: 'fail', listener: (err: Error, name: string, input: {
        [RPC_CALL_ENVIRONMENT]: any;
        [k: string]: any;
    }) => void, startTimeTs: number): this;

    on(event: 'ready', listener: () => void): this;
    on(event: 'crippled', listener: (err?: Error | any) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
}

export abstract class KoaServer extends AsyncService {
    protected abstract logger: LoggerInterface;

    title = this.constructor.name;

    healthCheckEndpoint = '/ping';
    docsEndpoint = '/docs';

    koaApp: Koa = new Koa();

    httpServer!: http.Server | http2.Http2Server;

    listening = false;

    shutdownGraceTimeout = 33_000;

    constructor(..._args: any[]) {
        super(...arguments);
        this.koaApp.proxy = true;
        this.init()
            .catch((err) => {
                this.logger.error(`Server start failed: ${err.toString()}`, err);
                if (err.stack) {
                    this.logger.error(`Stacktrace: \n${err?.stack}`);
                }
                process.nextTick(() => this.emit('error', err));
            });
    }

    override async init() {
        await this._init();
    }

    async _init() {
        await this.dependencyReady();
        // init() runs again when a crippled server revives: set up routes and the server only once.
        if (!this.httpServer) {
            this.logger.info(`Server starting at ${os.hostname()}(${process.pid}) ${os.platform()}_${os.release()}_${os.arch()} ${process.title}_${process.version}`);

            this.featureSelect();

            this.logger.info('Server dependency ready');

            this.httpServer = this.getServer(this.koaApp.callback());
        }

        this.emit('ready');
    }

    getServer(koaRequestHandler: ReturnType<Koa['callback']>): typeof this['httpServer'] {
        return http.createServer(koaRequestHandler);
    }

    protected featureSelect() {
        this.insertAsyncHookMiddleware();
        this.insertHealthCheckMiddleware(this.healthCheckEndpoint);
        this.insertLogRequestsMiddleware();
        this.registerOpenAPIDocsRoutes();

        this.registerRoutes();
    }

    @runOnce()
    async listen(port: number = 3000) {
        await this.serviceReady();
        // eslint-disable-next-line @typescript-eslint/no-magic-numbers
        this.httpServer.listen(port, () => {

            this.listening = true;
            this.logger.info(`${this.httpServer.constructor.name} listening on port ${port}`);
        });
    }

    abstract registerRoutes(): void;

    @runOnce()
    registerOpenAPIDocsRoutes(openapiUrl: string = '/openapi.json') {
        if (!this.docsEndpoint) {
            return;
        }
        this.koaApp.use(async (ctx: Context, next: CallableFunction) => {
            if (ctx.path !== this.docsEndpoint) {
                return next();
            }
            ctx.body = `<!DOCTYPE html>
<html>
  <head>
    <title>${this.title || 'ReDoc'}</title>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link href="https://fonts.googleapis.com/css?family=Montserrat:300,400,700|Roboto:300,400,700" rel="stylesheet">
    <style>
      body {
        margin: 0;
        padding: 0;
      }
    </style>
  </head>
  <body>
    <div id="redoc-container"></div>
    <script src="https://cdn.jsdelivr.net/npm/redoc@2/bundles/redoc.standalone.js"> </script>
    <script>
      document.addEventListener('DOMContentLoaded', function() {
            Redoc.init('${openapiUrl}?${ctx.querystring}',
            {},
            document.getElementById('redoc-container'),
            ()=> {
                const apiTitle = document.querySelector('.api-info>h1').innerText;
                if (apiTitle) {
                    document.title = apiTitle;
                }
            });
      });
    </script>
  </body>
</html>
`;

        });
    }

    @runOnce()
    insertAsyncHookMiddleware() {
        const asyncHookMiddleware = async (ctx: Context, next: () => Promise<void>) => {
            const parsedTraceparent = parseTraceparent00(ctx.get('traceparent') || '');
            const googleTraceId = ctx.get('x-cloud-trace-context')?.split('/')?.[0];
            setupTraceCtx({
                traceId: parsedTraceparent?.traceId || googleTraceId || randomBytes(16).toString('hex'),
                spanId: randomBytes(8).toString('hex'),
                parentSpanId: parsedTraceparent?.spanId,
                traceDt: new Date()
            });

            return next();
        };

        this.koaApp.use(asyncHookMiddleware);
    }

    @runOnce()
    insertLogRequestsMiddleware() {

        const loggingMiddleware = async (ctx: Context, next: () => Promise<void>) => {
            const startedAt = Date.now();
            const url = ctx.request.originalUrl.replace(/secret=\w+/, 'secret=***');
            if (['GET', 'DELETE', 'HEAD', 'OPTIONS'].includes(ctx.method.toUpperCase())) {
                this.logger.info(`Incoming request: ${ctx.request.method.toUpperCase()} ${url} ${ctx.ip}`);
            } else {
                this.logger.info(`Incoming request: ${ctx.request.method.toUpperCase()} ${url} ${ctx.request.type || 'unspecified-type'} ${humanReadableDataSize(ctx.request.get('content-length') || ctx.request.socket.bytesRead) || 'N/A'} ${ctx.ip}`);
            }
            let downstreamReturned = false;
            let respCounter = 0;
            ctx.res.once('close', () => {
                const duration = Date.now() - startedAt;
                if (downstreamReturned) {
                    this.logger.info(`Request completed: ${ctx.status} ${ctx.request.method.toUpperCase()} ${url} ${ctx.response.type || 'unspecified-type'} ${humanReadableDataSize(respCounter || ctx.response.get('content-length')) || 'N/A'} ${duration}ms`);
                    return;
                }


                this.logger.info(`Request cancelled: ??? ${ctx.request.method.toUpperCase()} ${url} ${ctx.response.type || 'unspecified-type'} ${humanReadableDataSize(respCounter || ctx.response.get('content-length')) || 'N/A'} ${duration}ms`);
            });

            const pn = next();
            pn.finally(() => {
                downstreamReturned = true;
                respCounter = ctx.response.length || 0;
                if (!respCounter && (ctx.body as Readable)?.readable) {
                    (ctx.body as Readable).on('data', (chunk) => {
                        const byteSize = Buffer.byteLength(chunk);
                        respCounter += byteSize;
                        ctx.loggerObservedResponseSize = respCounter;
                    });
                }
            });

            return pn;
        };

        this.koaApp.use(loggingMiddleware);
    }

    @runOnce()
    insertHealthCheckMiddleware(path: string = '/ping') {
        const healthCheck = async (ctx: Context, next: () => Promise<void>) => {
            if (ctx.path !== path) {
                return next();
            }

            // No next() from here, so it returns directly without waking up any downstream logic.
            if (this.serviceStatus === 'ready') {
                ctx.status = 200;
                ctx.body = 'pone';

                return;
            }

            try {
                await this.serviceReady();

                ctx.status = 200;
                ctx.body = 'pone';

            } catch (err: any) {
                ctx.status = 503;
                ctx.body = err.toString();

                this.logger.error('Service not ready upon health check', { err });
            }
        };

        this.koaApp.use(healthCheck);
    }

    override async standDown() {
        if (this.listening) {
            this.logger.info('Server closing...');
            if (this.httpServer instanceof http.Server) {
                this.httpServer.closeIdleConnections();
            }
            this.logger.info(`${this.httpServer.constructor.name} closing...`);
            await new Promise<void>((resolve, reject) => {
                const timer = setInterval(async () => {
                    if (this.httpServer instanceof http.Server) {
                        this.httpServer.closeIdleConnections();
                    }
                    const connsLeft = await new Promise((resolve) => this.httpServer.getConnections((err, c) => {
                        if (err) { return resolve(undefined); }
                        return resolve(c);
                    }));
                    this.logger.warn(`Waiting for ${connsLeft} remaining connections`);
                }, 1000).unref();
                const timer2 = setTimeout(async () => {
                    this.logger.warn(`Timed out waiting for connections to gracefully close. Skipping...`);
                    reject(new TimeoutError('Timed out waiting for connections to gracefully close.'));
                }, this.shutdownGraceTimeout).unref();

                this.httpServer.close((err) => {
                    if (err) {
                        return reject(err);
                    }
                    clearInterval(timer);
                    clearTimeout(timer2);
                    resolve();
                });

            });

            this.listening = false;
        }
        super.standDown();
    }
}
