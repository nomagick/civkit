/**
 * Fixture for threaded.test.ts. Not a test file itself.
 *
 * Loaded in the main thread by the test, and re-loaded by every worker thread
 * (it is the registry's worker entrypoint, captured from the stack of init()).
 */
import 'reflect-metadata';
import { container, singleton } from 'tsyringe';
import { isMainThread, threadId } from 'node:worker_threads';

import { AbstractThreadedServiceRegistry } from '@civkit/rpc/threaded';
import { ResourceNotFoundError } from '@civkit/rpc';
import { AbstractPseudoTransfer } from '@civkit/core/pseudo-transfer';
import { AbstractAsyncContext } from '@civkit/core/async-context';
import { AsyncService } from '@civkit/core/async-service';

const noop = () => undefined;
export const silentLogger: any = {
    error: noop, warn: noop, info: noop, debug: noop, fatal: noop,
    child: () => silentLogger,
};

@singleton()
export class FixturePseudoTransfer extends AbstractPseudoTransfer {
    override init() {
        this.expectPseudoTransferableType(ResourceNotFoundError);
        this.emit('ready');
    }
}

@singleton()
export class FixtureAsyncContext extends AbstractAsyncContext { }

@singleton()
export class FixtureThreadedRegistry extends AbstractThreadedServiceRegistry {
    container = container;
    logger = silentLogger;

    constructor(
        protected pseudoTransfer: FixturePseudoTransfer,
        public asyncContext: FixtureAsyncContext,
    ) {
        super(...arguments);
    }

    override async init() {
        await super.init();
        await this.dependencyReady();
        this.emit('ready');
    }
}

export const registry = container.resolve(FixtureThreadedRegistry);
export const { Threaded } = registry.decorators();
export const MainThread = registry.MainThread.bind(registry);

@singleton()
export class FixtureHost extends AsyncService {
    constructor() {
        super(...arguments);
    }

    override init() {
        this.emit('ready');
    }

    @Threaded()
    async add(a: number, b: number) {
        return { sum: a + b, isMainThread, threadId };
    }

    @Threaded({ name: 'renamedEcho' })
    async echo(input: any) {
        return input;
    }

    @Threaded()
    async notFound(msg: string) {
        throw new ResourceNotFoundError(msg);
    }

    @Threaded()
    async plainFailure() {
        throw new Error('plain failure');
    }

    @Threaded()
    async callBack(fn: (x: number) => Promise<number>) {
        const r = await fn(21);

        return r + 1;
    }

    @Threaded()
    async readContext() {
        return registry.asyncContext.get('traceId');
    }

    @Threaded()
    async sleep(ms: number) {
        await new Promise((resolve) => setTimeout(resolve, ms));

        return threadId;
    }

    @Threaded()
    async *count(n: number) {
        for (let i = 0; i < n; i++) {
            yield i;
        }
    }

    @MainThread()
    async whereAmI() {
        return { isMainThread, threadId };
    }

    @Threaded()
    async callMainThread() {
        return this.whereAmI();
    }
}

export const host = container.resolve(FixtureHost);
