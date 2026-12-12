import { describe, it, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DependencyContainer } from 'tsyringe';

import { AbstractFinalizerService } from '@civkit/core/finalizer';
import type { LoggerInterface } from '@civkit/core/logger';

type LogEntry = [string, ...unknown[]];

function makeLogger() {
    const entries: LogEntry[] = [];
    const logger: any = {};
    for (const level of ['error', 'warn', 'info', 'debug', 'fatal', 'trace', 'log']) {
        logger[level] = (...args: unknown[]) => entries.push([level, ...args]);
    }
    logger.child = () => logger;

    return { logger: logger as LoggerInterface, entries };
}

class Finalizer extends AbstractFinalizerService {
    logger: LoggerInterface;
    container: DependencyContainer;
    entries: LogEntry[];
    exitCodes: unknown[] = [];

    constructor(container: Partial<DependencyContainer> = {}) {
        super();
        const { logger, entries } = makeLogger();
        this.logger = logger;
        this.entries = entries;
        this.container = container as DependencyContainer;
    }

    override quitProcess(...args: Parameters<typeof process.exit>): never {
        this.exitCodes.push(args[0]);

        return undefined as never;
    }
}

describe('AbstractFinalizerService', () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it('teardown() runs finalizers in reverse registration order with thisArg and args, tolerating failures', async () => {
        const f = new Finalizer();
        const calls: unknown[][] = [];
        const owner = new (class Owner { })();
        f.registerProcessFinalizer(function first(this: unknown, ...args: unknown[]) {
            calls.push(['first', this, ...args]);
        }, undefined, 1, 2);
        f.registerProcessFinalizer(async function second(this: unknown) {
            await new Promise((r) => setTimeout(r, 2));
            calls.push(['second', this]);
            throw new Error('second failed');
        }, owner);
        f.registerProcessFinalizer(function third() {
            calls.push(['third']);
        });

        await f.teardown();
        assert.deepEqual(calls, [['third'], ['second', owner], ['first', undefined, 1, 2]]);

        const infos = f.entries.filter((e) => e[0] === 'info').map((e) => e[1]);
        assert.ok(infos.includes('Running finalizer: Owner::second 2/3'));
        assert.ok(infos.some((m) => /Finalizer Owner::second#2 thrown up/.test(m as string)));
        assert.ok(infos.some((m) => /Finalizer first#3 completed\. 0 to go\./.test(m as string)));
    });

    it('teardown() runs only once', async () => {
        const f = new Finalizer();
        let n = 0;
        f.registerProcessFinalizer(() => n++);
        const p1 = f.teardown();
        const p2 = f.teardown();
        assert.equal(p1, p2);
        await p1;
        await f.teardown();
        assert.equal(n, 1);
    });

    it('terminate() tears down then quits with 0; runs only once', async () => {
        const f = new Finalizer();
        const order: string[] = [];
        f.registerProcessFinalizer(() => order.push('finalizer'));
        await f.terminate();
        await f.terminate();
        assert.deepEqual(f.exitCodes, [0]);
        assert.deepEqual(order, ['finalizer']);
        assert.ok(f.entries.some((e) => e[0] === 'warn' && e[1] === 'Process terminating'));
        assert.ok(f.entries.some((e) => e[0] === 'info' && e[1] === 'All done. Process exit.'));
    });

    it('terminate(err) logs the error and quits with 1', async () => {
        const f = new Finalizer();
        const err = new Error('fatal');
        await f.terminate(err);
        assert.deepEqual(f.exitCodes, [1]);
        const logged = f.entries.find((e) => e[0] === 'error');
        assert.deepEqual(logged, ['error', 'Process terminating because of error', { err }]);
    });

    it('quitProcess() delegates to process.exit', () => {
        const exit = mock.method(process, 'exit', (() => undefined) as any);
        class Plain extends Finalizer { }
        const f = new Plain();
        AbstractFinalizerService.prototype.quitProcess.call(f, 3);
        assert.equal(exit.mock.callCount(), 1);
        assert.deepEqual(exit.mock.calls[0].arguments, [3]);
    });

    it('init() installs process handlers and becomes ready; signals trigger terminate()', async () => {
        const handlers = new Map<string, Function>();
        mock.method(process, 'on', (ev: string, fn: Function) => {
            handlers.set(ev, fn);

            return process;
        });
        const f = new Finalizer();
        const terminate = mock.method(f, 'terminate', async () => undefined);

        await f.serviceReady();
        assert.equal(f.serviceStatus, 'ready');
        assert.deepEqual([...handlers.keys()].sort(), ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']);

        handlers.get('SIGTERM')!();
        handlers.get('SIGINT')!();
        assert.equal(terminate.mock.callCount(), 2);
        assert.deepEqual(terminate.mock.calls[0].arguments, []);
        const warns = f.entries.filter((e) => e[0] === 'warn').map((e) => e[1]);
        assert.deepEqual(warns, ['Received SIGTERM', 'Received SIGINT']);

        const err = new Error('uncaught');
        handlers.get('uncaughtException')!(err, 'uncaughtException');
        assert.deepEqual(terminate.mock.calls[2].arguments, [err]);

        handlers.get('unhandledRejection')!('plain reason', Promise.resolve());
        assert.deepEqual(terminate.mock.calls[3].arguments, ['plain reason']);
    });

    it('onUncaughtException() / onUnhandledRejection() log details including stack when present', () => {
        const f = new Finalizer();
        const terminate = mock.method(f, 'terminate', async () => undefined);
        const err = new Error('kaboom');
        f.onUncaughtException(err, 'uncaughtException');
        f.onUnhandledRejection(42, Promise.resolve());
        assert.equal(terminate.mock.callCount(), 2);
        const errors = f.entries.filter((e) => e[0] === 'error');
        assert.match(errors[0][1] as string, new RegExp(`pid ${process.pid}`));
        assert.deepEqual(errors[0][2], { pid: process.pid, err });
        assert.match(errors[1][1] as string, /Stacktrace: \n.*kaboom/);
        // non-Error rejection: no stacktrace line
        assert.equal(errors.length, 3);
        assert.deepEqual(errors[2][2], { pid: process.pid, err: 42 });
    });

    it('registerIoCProcessFinalizer() resolves thisArg from the container', async () => {
        class Owner {
            closed = 0;
            close() {
                this.closed++;
            }
        }
        const instance = new Owner();
        const resolve = mock.fn((_ctor: unknown) => instance);
        const f = new Finalizer({ resolve } as any);
        f.registerIoCProcessFinalizer(Owner.prototype, 'close');
        assert.deepEqual(resolve.mock.calls[0].arguments, [Owner]);
        await f.teardown();
        assert.equal(instance.closed, 1);
    });

    it('the Finalizer() decorator registers on next tick through the container', async () => {
        const holder: { instance?: unknown } = {};
        const f = new Finalizer({ resolve: (() => holder.instance) as any });
        const { Finalizer: FinalizerDecorator } = f.decorators();

        class Owner {
            closed = 0;
            @FinalizerDecorator()
            close() {
                this.closed++;
            }
        }
        holder.instance = new Owner();
        assert.equal(f.processFinalizers.length, 0);
        await new Promise((r) => process.nextTick(r));
        assert.equal(f.processFinalizers.length, 1);
        await f.teardown();
        assert.equal((holder.instance as Owner).closed, 1);
    });
});
