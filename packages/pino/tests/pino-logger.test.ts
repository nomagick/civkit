import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { hostname } from 'node:os';
import type pino from 'pino';

import { AbstractPinoLogger } from '@civkit/pino';
import { AbstractLogger } from '@civkit/core/logger';
import { defaultAsyncContext } from '@civkit/core/async-context';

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
