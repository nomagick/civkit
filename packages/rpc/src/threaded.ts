import 'reflect-metadata';
import _ from '@civkit/core/lodash';

import { cpus } from 'node:os';
import { isMainThread, Worker, parentPort, workerData, MessageChannel, threadId } from 'node:worker_threads';

import { AbstractPseudoTransfer } from '@civkit/core/pseudo-transfer';
import type { AbstractAsyncContext } from '@civkit/core/async-context';
import { RPC_REFLECT } from './base';
import { AbstractRPCRegistry, RPCOptions } from './registry';
import { LoggerInterface } from '@civkit/core/logger';
import { perNextTick } from '@civkit/core/decorators';
import { marshalErrorLike } from '@civkit/core/lang';
import { AsyncService } from '@civkit/core/async-service';
import { Defer } from '@civkit/core/defer';

export enum RUN_IN_THREAD {
    THIS_THREAD,
    CHILD_THREAD
}

export interface WorkerStatusReport {
    channel: string;
    event: 'reportOngoingTasks';
    ongoingTasks: number;
    openPorts: number;
}

export abstract class AbstractThreadedServiceRegistry extends AbstractRPCRegistry {

    protected abstract pseudoTransfer: AbstractPseudoTransfer;
    protected abstract asyncContext: AbstractAsyncContext;
    protected abstract logger: LoggerInterface;

    filesToLoad: Set<string> = new Set();
    workers = new Map<Worker, {
        ongoingTasks: number;
        openPorts: number;
    }>();
    protected lifeCycleTrack = new WeakMap();

    workerEntrypoint = __filename;

    maxWorkers = cpus().length;

    ongoingTasks = 0;

    runInThread = (isMainThread || !(typeof workerData === 'object' && workerData?.type === this.constructor.name)) ?
        RUN_IN_THREAD.CHILD_THREAD : RUN_IN_THREAD.THIS_THREAD;

    constructor(..._args: any[]) {
        super(...arguments);

        if (this.runInThread === RUN_IN_THREAD.THIS_THREAD) {
            process.nextTick(() => {
                if (this.__status === 'init') {
                    this.serviceReady();
                }
            });
        }
    }

    override async init() {
        const o = { stack: '' };
        Error.captureStackTrace(o, AbstractThreadedServiceRegistry.prototype.init);
        const l = o.stack.split('\n')[1];
        const m = l.match(/at .+ \((.+)\:\d+\:\d+\)/);
        const f = m?.[1]?.trim();

        this.workerEntrypoint = f ?? this.workerEntrypoint;

        this.initWorker();
    }

    loadInWorker(file: string) {
        this.filesToLoad.add(file);
    }

    get workerOptions(): ConstructorParameters<typeof Worker>[1] {
        return {
            workerData: {
                type: this.constructor.name,
                filesToLoad: [...this.filesToLoad],
            }
        };
    }

    createWorker() {
        this.logger.debug(`Starting new worker thread with ${this.filesToLoad.size} files to load ...`);
        const worker = new Worker(this.workerEntrypoint, this.workerOptions);

        this.workers.set(worker, {
            ongoingTasks: 0,
            openPorts: 0,
        });

        const handler = async (msg: WorkerStatusReport | any) => {
            if (msg?.channel !== this.constructor.name) {
                return;
            }
            if (msg?.event === 'reportOngoingTasks') {
                this.workers.set(worker, {
                    ongoingTasks: msg.ongoingTasks,
                    openPorts: msg.openPorts,
                });
                return;
            }
            if (msg?.event === 'exec') {
                await this.serviceReady();
                // const m = this.pseudoTransfer.mangleTransferred(msg.port, msg.data, msg.dataProfiles);
                // Delay parameter mangling due to potential change of pseudoTransfer, in the init phase of method dependencies
                try {
                    const m = msg.data;
                    const abortController = new AbortController();
                    msg.port.on('message', (msg: any) => {
                        if (typeof msg === 'object' && msg.event === 'abort') {
                            abortController.abort(msg.reason);
                        }
                    });
                    if (!this.asyncContext.available()) {
                        this.asyncContext.setup();
                    }
                    // execHere(): this.exec() on the main thread would hand the call back to a worker.
                    const r = await this.execHere(m.name, m.input, m.env, abortController.signal, msg);
                    this.pseudoTransfer.transferOverTheWire(msg.port, {
                        kind: 'return',
                        data: r,
                    });
                } catch (err: any) {
                    this.pseudoTransfer.transferOverTheWire(msg.port, {
                        kind: 'throw',
                        data: err,
                    });
                }
            }
        };
        worker.on('message', handler);
        worker.on('error', (err: any) => {
            this.logger.error(`Worker thread ${worker.threadId} error: \n${err?.stack}`, { err: marshalErrorLike(err) });
            worker.terminate().catch(() => undefined);
            worker.off('message', handler);
            this.workers.delete(worker);
        });
        worker.once('exit', () => {
            worker.off('message', handler);
            this.workers.delete(worker);
        });

        return worker;
    }

    clearIdleWorkers() {
        for (const [worker, { ongoingTasks, openPorts }] of this.workers) {
            if (ongoingTasks === 0 && openPorts === 0) {
                worker.terminate();
            }
        }
    }

    getWorker() {
        const allWorkers = Array.from(this.workers.entries());
        const workerWithMinTasks = _.minBy(allWorkers, ([, { ongoingTasks }]) => ongoingTasks);

        if (workerWithMinTasks?.[1].ongoingTasks) {
            if (this.workers.size < this.maxWorkers) {
                return this.createWorker();
            }

            return workerWithMinTasks[0];
        }

        return workerWithMinTasks?.[0] ?? this.createWorker();
    }

    @perNextTick()
    notifyOngoingTasks() {
        if (this.runInThread !== RUN_IN_THREAD.THIS_THREAD) {
            return;
        }
        parentPort?.postMessage({
            channel: this.constructor.name,
            event: 'reportOngoingTasks',
            ongoingTasks: this.ongoingTasks,
            openPorts: this.pseudoTransfer.openPorts.size,
        } as WorkerStatusReport);
    }

    Threaded(opts?: Partial<RPCOptions>) {
        const o = { stack: '' };
        Error.captureStackTrace(o, this.Threaded);
        const l = o.stack.split('\n')[1];
        const m = l.match(/at .+ \((.+)\:\d+\:\d+\)/);
        const f = m?.[1]?.trim();
        if (f) {
            this.loadInWorker(f);
        }

        const upstreamDecorator = this.Method(opts) as (tgt: typeof AsyncService.prototype, methodName: string, desc: PropertyDescriptor) => unknown;

        return (tgt: typeof AsyncService.prototype, methodName: string, desc: PropertyDescriptor) => {
            const afterDesc: PropertyDescriptor = upstreamDecorator(tgt, methodName, desc) ?? desc;

            if (typeof afterDesc.value !== 'function') {
                throw new Error('Threaded decorator can only be applied to methods');
            }

            const originalMethod = afterDesc.value;
            const funcName = Array.isArray(opts?.name) ? opts!.name[0] : (opts?.name || methodName);
            // eslint-disable-next-line @typescript-eslint/no-this-alias
            const self = this;
            function wrappedMethod(this: AsyncService, ...args: any[]) {
                if (self.runInThread === RUN_IN_THREAD.CHILD_THREAD) {
                    return self.exec(funcName, args);
                }

                return originalMethod.apply(this, args);
            }

            Object.defineProperty(wrappedMethod, 'name', { value: `threadedWrapped${funcName[0].toUpperCase()}${funcName.slice(1)}` });

            afterDesc.value = wrappedMethod;

            return afterDesc;
        };
    }

    MainThread(opts?: Partial<RPCOptions>) {
        const o = { stack: '' };
        Error.captureStackTrace(o, this.MainThread);
        const l = o.stack.split('\n')[1];
        const m = l.match(/at .+ \((.+)\:\d+\:\d+\)/);
        const f = m?.[1]?.trim();
        if (f) {
            this.loadInWorker(f);
        }

        const upstreamDecorator = this.Method(opts) as (tgt: typeof AsyncService.prototype, methodName: string, desc: PropertyDescriptor) => unknown;

        return (tgt: typeof AsyncService.prototype, methodName: string, desc: PropertyDescriptor) => {
            const afterDesc: PropertyDescriptor = upstreamDecorator(tgt, methodName, desc) ?? desc;

            if (typeof afterDesc.value !== 'function') {
                throw new Error('MainThread decorator can only be applied to methods');
            }

            const originalMethod = afterDesc.value;
            const funcName = Array.isArray(opts?.name) ? opts!.name[0] : (opts?.name || methodName);
            // eslint-disable-next-line @typescript-eslint/no-this-alias
            const self = this;
            function wrappedMethod(this: AsyncService, ...args: any[]) {
                if (isMainThread || self.runInThread === RUN_IN_THREAD.CHILD_THREAD) {
                    return originalMethod.apply(this, args);
                }

                return self.parentExec(funcName, args);
            }

            Object.defineProperty(wrappedMethod, 'name', { value: `mainThreadWrapped${funcName[0].toUpperCase()}${funcName.slice(1)}` });

            afterDesc.value = wrappedMethod;

            return afterDesc;
        };
    }

    async parentExec(name: string, input: object, env?: any, signal?: AbortSignal, lateMangleMsg?: any) {
        await this.serviceReady();
        if (parentPort) {
            const deferred = Defer<any>();
            const { port1, port2 } = new MessageChannel();
            let asyncContext: any;
            try {
                asyncContext = this.asyncContext.ctx;
            } catch (err) {
                // context not available
            }
            if (asyncContext && typeof asyncContext === 'object') {
                // Make sure the async context does not go out of scope too early
                this.lifeCycleTrack.set(port1, asyncContext);
            }
            const mangledAsyncContext = this.mangleAsyncContext(asyncContext);
            const m = {
                name,
                input,
                env: {
                    ...env,
                    asyncContext: mangledAsyncContext,
                },
            };
            const { data, profiles, transferList, oidObjMap } = this.pseudoTransfer.composeTransferable(m);
            if (signal) {
                signal.throwIfAborted();
                signal.addEventListener('abort', (_evt) => {
                    port1.postMessage({
                        event: 'abort',
                        reason: signal.reason,
                    });
                });
            }

            parentPort.postMessage({
                channel: this.constructor.name,
                event: 'exec',
                data: data,
                dataProfiles: profiles,
                port: port2,
            }, [port2, ...transferList]);
            const workerCrashHandler = (err: any) => {
                deferred.reject(err);
            };
            parentPort.once('error', workerCrashHandler);
            port1.on('message', (msg) => {
                if (msg?.type === 'remoteObjectReference') {
                    const obj = oidObjMap.get(msg.oid);
                    const port = msg.port;
                    if (!(obj && port)) {
                        return;
                    }
                    this.pseudoTransfer.handleRemoteAction(msg.port, obj);
                    return;
                }
                parentPort!.off('error', workerCrashHandler);
                switch (msg?.kind) {
                    case 'return': {
                        deferred.resolve(this.pseudoTransfer.mangleTransferred(port1, msg.data, msg.dataProfiles));
                        port1.close();
                        break;
                    }
                    case 'throw': {
                        deferred.reject(this.pseudoTransfer.mangleTransferred(port1, msg.data, msg.dataProfiles));
                        port1.close();
                        break;
                    }
                    default: {
                        deferred.reject(new Error('Protocol error: unknown message kind'));
                        break;
                    }
                }
            });

            return deferred.promise;
        }

        this.ongoingTasks += 1;
        this.notifyOngoingTasks();

        try {
            const codeHostClass = this.host(name);
            const hostIsAsyncService = codeHostClass instanceof AsyncService;
            if (hostIsAsyncService && codeHostClass.serviceStatus !== 'ready') {
                await codeHostClass.serviceReady();
            }
            if (lateMangleMsg) {
                const m = this.pseudoTransfer.mangleTransferred(lateMangleMsg.port, lateMangleMsg.data, lateMangleMsg.dataProfiles);

                if (m.env?.asyncContext) {
                    this.asyncContext.setup();
                    Object.assign(this.asyncContext.ctx, m.env.asyncContext);
                }
                return super.exec(name, m.input, m.env, signal);
            }

            if (env?.asyncContext) {
                this.asyncContext.setup();
                Object.assign(this.asyncContext.ctx, env.asyncContext);
            }

            return super.exec(name, input, env, signal);
        } finally {
            this.ongoingTasks -= 1;
            this.notifyOngoingTasks();
        }
    }

    mangleAsyncContext(ctx?: unknown) {
        return ctx;
    }

    override exec(name: string, input: object, env?: any, signal?: AbortSignal, lateMangleMsg?: any): Promise<any> {
        if (!this.asyncContext.available()) {
            this.asyncContext.setup();
        }
        const promise = this._exec(name, input, env, signal, lateMangleMsg);

        Object.defineProperty(promise, Symbol.asyncIterator, {
            value: async function* () {
                const r = await promise;
                yield* r;
            },
            writable: false,
            configurable: false,
        });

        return promise;
    }

    private async _exec(name: string, input: object, env?: any, signal?: AbortSignal, lateMangleMsg?: any) {
        await this.serviceReady();
        if (this.runInThread === RUN_IN_THREAD.CHILD_THREAD) {
            const worker = this.getWorker();
            const deferred = Defer<any>();
            const { port1, port2 } = new MessageChannel();
            let asyncContext: any;
            try {
                asyncContext = this.asyncContext.ctx;
            } catch (err) {
                // context not available
            }
            if (asyncContext && typeof asyncContext === 'object') {
                // Make sure the async context does not go out of scope too early
                this.lifeCycleTrack.set(port1, asyncContext);
            }
            const mangledAsyncContext = this.mangleAsyncContext(asyncContext);
            const m = {
                name,
                input,
                env: {
                    ...env,
                    asyncContext: mangledAsyncContext,
                },
            };
            const { data, profiles, transferList, oidObjMap } = this.pseudoTransfer.composeTransferable(m);
            if (signal) {
                signal.throwIfAborted();
                signal.addEventListener('abort', (_evt) => {
                    port1.postMessage({
                        event: 'abort',
                        reason: signal.reason,
                    });
                });
            }

            worker.postMessage({
                channel: this.constructor.name,
                event: 'exec',
                data: data,
                dataProfiles: profiles,
                port: port2,
            }, [port2, ...transferList]);
            const p = this.workers.get(worker);
            if (p?.ongoingTasks !== undefined) {
                p.ongoingTasks += 1;
            }
            const workerCrashHandler = (err: any) => {
                deferred.reject(err);
            };
            worker.once('error', workerCrashHandler);
            port1.on('message', (msg) => {
                if (msg?.type === 'remoteObjectReference') {
                    const obj = oidObjMap.get(msg.oid);
                    const port = msg.port;
                    if (!(obj && port)) {
                        return;
                    }
                    this.pseudoTransfer.handleRemoteAction(msg.port, obj);
                    return;
                }
                worker.off('error', workerCrashHandler);
                switch (msg?.kind) {
                    case 'return': {
                        deferred.resolve(this.pseudoTransfer.mangleTransferred(port1, msg.data, msg.dataProfiles));
                        port1.close();
                        break;
                    }
                    case 'throw': {
                        deferred.reject(this.pseudoTransfer.mangleTransferred(port1, msg.data, msg.dataProfiles));
                        port1.close();
                        break;
                    }
                    default: {
                        deferred.reject(new Error('Protocol error: unknown message kind'));
                        break;
                    }
                }
            });

            return deferred.promise;
        }

        return this.execHere(name, input, env, signal, lateMangleMsg);
    }

    // Runs the method in this thread, whatever runInThread says.
    protected async execHere(name: string, input: object, env?: any, signal?: AbortSignal, lateMangleMsg?: any) {
        this.ongoingTasks += 1;
        this.notifyOngoingTasks();

        try {
            const codeHostClass = this.host(name);
            const hostIsAsyncService = codeHostClass instanceof AsyncService;
            if (hostIsAsyncService && codeHostClass.serviceStatus !== 'ready') {
                await codeHostClass.serviceReady();
            }
            if (lateMangleMsg) {
                const m = this.pseudoTransfer.mangleTransferred(lateMangleMsg.port, lateMangleMsg.data, lateMangleMsg.dataProfiles);

                if (m.env?.asyncContext) {
                    if (this.asyncContext.available()) {
                        Object.assign(this.asyncContext.ctx, m.env.asyncContext);
                    }
                }
                return super.exec(name, m.input, m.env, signal);
            }

            if (env?.asyncContext) {
                if (this.asyncContext.available()) {
                    Object.assign(this.asyncContext.ctx, env.asyncContext);
                }
            }

            return super.exec(name, input, env, signal);
        } finally {
            this.ongoingTasks -= 1;
            this.notifyOngoingTasks();
        }
    }

    override fitInputToArgs(name: string, input: object) {
        const reflect = Reflect.get(input, RPC_REFLECT);

        if (Array.isArray(reflect.input)) {
            return reflect.input;
        }

        return super.fitInputToArgs(name, input);
    }

    initWorker() {
        if (this.runInThread !== RUN_IN_THREAD.THIS_THREAD) {
            return;
        }
        if (isMainThread || workerData?.type !== this.constructor.name) {
            return;
        }

        process.on('error', (err: any) => {
            this.logger.error(`Uncaught error in thread ${threadId}`, { err: marshalErrorLike(err) });
            process.exit();
        });

        for (const x of workerData.filesToLoad) {
            this.filesToLoad.add(x);
        }

        for (const f of this.filesToLoad) {
            require(f);
        }

        this.once('ready', () => {
            this.notifyOngoingTasks();
            setInterval(() => this.notifyOngoingTasks(), 1000).unref();
        });

        parentPort!.on('message', async (msg) => {
            if (msg?.channel === this.constructor.name && msg.event === 'exec') {
                await this.serviceReady();
                this.asyncContext.setup();
                this.asyncContext.bridge(this.asyncContext.ctx, async () => {
                    // const m = this.pseudoTransfer.mangleTransferred(msg.port, msg.data, msg.dataProfiles);
                    // Delay parameter mangling due to potential change of pseudoTransfer, in the init phase of method dependencies
                    try {
                        const m = msg.data;
                        const abortController = new AbortController();
                        msg.port.on('message', (msg: any) => {
                            if (typeof msg === 'object' && msg.event === 'abort') {
                                abortController.abort(msg.reason);
                            }
                        });
                        const r = await this.exec(m.name, m.input, m.env, abortController.signal, msg);
                        this.pseudoTransfer.transferOverTheWire(msg.port, {
                            kind: 'return',
                            data: r,
                        });
                    } catch (err: any) {
                        this.pseudoTransfer.transferOverTheWire(msg.port, {
                            kind: 'throw',
                            data: err,
                        });
                    }
                });
            }
        });
        parentPort!.once('error', (err) => {
            console.error(err);
            process.exit(1);
        });

        this.logger.debug(`Worker thread(${threadId}) up with ${workerData.filesToLoad?.length || 0} files loaded`, { tid: threadId, filesLoaded: this.filesToLoad.size });

    }

    markForTransfer(...things: object[]) {
        this.pseudoTransfer.markForTransfer(...things);
    }

    clearTransferMark(...things: object[]) {
        this.pseudoTransfer.clearTransferMark(...things);
    }

    override decorators(): ReturnType<AbstractRPCRegistry['decorators']> & {
        Threaded: AbstractThreadedServiceRegistry['Threaded'];
    } {
        return {
            ...super.decorators(),
            Threaded: this.Threaded.bind(this),
        };
    }
}
