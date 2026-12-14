import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import type pino from 'pino';

import { AbstractPinoLogger, isDevelopmentEnv } from '@civkit/pino';
import { AbstractLogger } from '@civkit/core/logger';
import { defaultAsyncContext } from '@civkit/core/async-context';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

class Logger extends AbstractPinoLogger {
    loggerOptions: pino.LoggerOptions = { level: 'trace' };
}

class InfoLogger extends AbstractPinoLogger {
    loggerOptions: pino.LoggerOptions = { level: 'info', base: { svc: 'test' } };
}

function setup<T extends AbstractPinoLogger>(Cls: new () => T = Logger as any) {
    const lines: any[] = [];
    const raw: string[] = [];
    const dest = { write(s: string) { raw.push(s); lines.push(JSON.parse(s)); } };
    const logger = new Cls();
    logger.init(dest);

    return { logger, lines, raw };
}

const PINO_LEVELS: Record<string, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

describe('AbstractPinoLogger', () => {
    it('is an AbstractLogger backed by a pino instance and an object-mode target stream', () => {
        const { logger } = setup();
        assert.ok(logger instanceof AbstractLogger);
        assert.equal(typeof logger.logger.info, 'function');
        assert.ok(logger._targetStream instanceof Writable);
        assert.equal(logger._targetStream.writableObjectMode, true);
        assert.equal(logger.logger.level, 'trace');
    });

    for (const level of Object.keys(PINO_LEVELS)) {
        it(`routes ${level}() to the pino ${level} level`, () => {
            const { logger, lines, raw } = setup();
            (logger as any)[level]('hello', 'world', { a: 1 });
            assert.ok(raw[0].startsWith(`{"level":${PINO_LEVELS[level]},`), raw[0]);
            assert.equal(lines.length, 1);
            const r = lines[0];
            assert.equal(r.msg, 'hello world');
            assert.equal(r.message, 'hello world');
            assert.equal(r.a, 1);
            assert.equal(r.pid, process.pid);
            assert.equal(r.host, hostname() || 'unknown');
            assert.equal(typeof r.time, 'number');
            assert.ok(r.date);
        });
    }

    it('log() without a level falls back to debug', () => {
        const { logger, lines, raw } = setup();
        logger.log('plain');
        assert.equal(lines.length, 1);
        assert.ok(raw[0].startsWith('{"level":20,'), raw[0]);
        assert.equal(lines[0].msg, 'plain');
    });

    it('log() without a level is filtered out by a stricter pino level', () => {
        const { logger, lines } = setup(InfoLogger);
        logger.log('plain');
        logger.debug('dbg');
        logger.trace('trc');
        assert.equal(lines.length, 0);
        logger.info('shown');
        assert.equal(lines.length, 1);
        assert.equal(lines[0].msg, 'shown');
        assert.equal(lines[0].svc, 'test');
    });

    it('emits a single numeric pino level per line', () => {
        const { logger, lines, raw } = setup();
        logger.warn('dup');
        assert.equal(lines[0].level, 40);
        assert.equal(raw[0].match(/"level":/g)!.length, 1);
    });

    it('serializes errors under err', () => {
        const { logger, lines } = setup();
        logger.error('failed', new Error('boom'));
        assert.equal(lines.length, 1);
        assert.equal(lines[0].msg, 'failed');
        assert.equal(lines[0].err.message, 'boom');
        assert.equal(lines[0].err.type, 'Error');
        assert.match(lines[0].err.stack, /boom/);
    });

    it('child() carries extra bindings and shares the pino output', () => {
        const { logger, lines } = setup();
        const child = logger.child({ component: 'c1' });
        child.info('from child');
        logger.info('from parent');
        assert.equal(lines.length, 2);
        assert.equal(lines[0].component, 'c1');
        assert.equal(lines[0].msg, 'from child');
        assert.equal(lines[1].component, undefined);
    });

    it('includes the trace id from the async context', () => {
        const { logger, lines } = setup();
        defaultAsyncContext.run(() => {
            logger.info('traced');
        }, { traceId: 'trace-xyz' });
        assert.equal(lines[0].traceId, 'trace-xyz');
    });

    it('init() without a destination still creates a pino logger', () => {
        const logger = new Logger();
        logger.init();
        assert.equal(typeof logger.logger.info, 'function');
        assert.ok(logger._targetStream instanceof Writable);
    });
});

describe('AbstractPinoLogger default destination', () => {
    const withEnv = <T>(env: string | undefined, fn: () => T): T => {
        const saved = process.env['NODE_ENV'];
        if (env === undefined) {
            delete process.env['NODE_ENV'];
        } else {
            process.env['NODE_ENV'] = env;
        }
        try {
            return fn();
        } finally {
            if (saved === undefined) {
                delete process.env['NODE_ENV'];
            } else {
                process.env['NODE_ENV'] = saved;
            }
        }
    };

    it('isDevelopmentEnv(): unset, dev* and test* are development', () => {
        for (const env of [undefined, '', 'development', 'dev', 'test', 'testing']) {
            assert.equal(isDevelopmentEnv(env), true, String(env));
        }
        for (const env of ['production', 'staging', 'prod']) {
            assert.equal(isDevelopmentEnv(env), false, env);
        }
    });

    it('writes JSON to stdout outside development', () => {
        const logger = new Logger();
        assert.equal(withEnv('production', () => (logger as any).defaultStream()), process.stdout);
    });

    it('pretty-prints single lines as [service] message in development, without a thread id on the main thread', async () => {
        const out: string[] = [];
        const logger = new Logger();
        logger.prettyOptions = {
            ...logger.prettyOptions,
            colorize: false,
            destination: new Writable({ write(c, _e, cb) { out.push(String(c)); cb(); } }),
        };
        withEnv('development', () => logger.init());
        logger.logger.info({ service: 'svc' }, 'hello');
        logger.logger.info('plain');
        await new Promise((r) => setImmediate(r));
        assert.equal(out.length, 2);
        assert.match(out[0], /INFO.*: \[svc\] hello/);
        assert.doesNotMatch(out[0], /\n./, 'single line');
        assert.match(out[1], /: \[ROOT\] plain/);
    });

    it('loads pino-pretty only when it is used', () => {
        // In a fresh process: this one may have loaded pino-pretty already.
        const script = `
            require('reflect-metadata');
            const { AbstractPinoLogger } = require(${JSON.stringify(require.resolve('@civkit/pino'))});
            class L extends AbstractPinoLogger { loggerOptions = {}; }
            const loaded = () => Object.keys(require.cache).some((k) => k.includes('/pino-pretty/'));
            const r = [loaded()];
            new L().init({ write() {} });
            r.push(loaded());
            process.env.NODE_ENV = 'production';
            new L().init();
            r.push(loaded());
            process.env.NODE_ENV = 'development';
            new L().init();
            r.push(loaded());
            console.log(JSON.stringify(r));
        `;
        const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf-8', timeout: 30_000 });
        assert.equal(child.status, 0, child.stderr);
        assert.deepEqual(JSON.parse(child.stdout.trim().split('\n').pop()!), [false, false, false, true]);
    });

    it('prefixes the thread id in worker threads', () => {
        // threadId is only non-zero in a worker.
        const { Worker } = require('node:worker_threads') as typeof import('node:worker_threads');
        const script = `
            const { parentPort, threadId } = require('node:worker_threads');
            require('reflect-metadata');
            const { AbstractPinoLogger } = require(${JSON.stringify(require.resolve('@civkit/pino'))});
            class L extends AbstractPinoLogger { loggerOptions = {}; }
            parentPort.postMessage([threadId, new L().prettyOptions.messageFormat({ service: 'svc', msg: 'm' }, 'msg')]);
        `;

        return within(new Promise<void>((resolve, reject) => {
            const w = new Worker(script, { eval: true });
            w.once('message', ([id, line]) => {
                try {
                    assert.ok(id > 0);
                    assert.equal(line, `[${id}][svc] m`);
                    resolve();
                } catch (err) {
                    reject(err);
                }
            });
            w.once('error', reject);
        }), 'the worker');
    });

    it('leaves the destination to a configured transport', () => {
        class TransportLogger extends AbstractPinoLogger {
            loggerOptions: pino.LoggerOptions = { transport: { target: 'pino/file', options: { destination: 1 } } };
        }
        const logger = new TransportLogger();
        let called = false;
        (logger as any).defaultStream = () => {
            called = true;

            return process.stdout;
        };
        logger.init();
        assert.equal(called, false);
        assert.equal(typeof logger.logger.info, 'function');
    });
});
