import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { Writable } from 'node:stream';

import { AbstractLogger } from '@civkit/core/logger';
import { defaultAsyncContext } from '@civkit/core/async-context';

class Logger extends AbstractLogger {
    override _targetStream!: Writable;
}

function sink() {
    const records: any[] = [];
    const stream = new Writable({
        objectMode: true,
        write(chunk, _enc, cb) {
            records.push(chunk);
            cb();
        },
    });

    return { stream, records };
}

function setup() {
    const { stream, records } = sink();
    const logger = new Logger();
    logger.init(stream);

    return { logger, records };
}

describe('AbstractLogger', () => {
    it('init() defaults the target stream to process.stderr', () => {
        const l = new Logger();
        l.init();
        assert.equal(l._targetStream, process.stderr);
    });

    it('log() joins string parts into message and merges bindings and objects', () => {
        const { logger, records } = setup();
        logger.log('hello', { a: 1 }, 'world', null, undefined, '', { b: 2 });
        assert.equal(records.length, 1);
        const r = records[0];
        assert.equal(r.message, 'hello world');
        assert.ok(r.date instanceof Date);
        assert.equal(r.pid, process.pid);
        assert.equal(r.host, hostname() || 'unknown');
        assert.equal(r.a, 1);
        assert.equal(r.b, 2);
        assert.equal('traceId' in r, false);
    });

    it('later objects override earlier keys, including bindings', () => {
        const { logger, records } = setup();
        logger.log({ k: 1, pid: 'x' }, { k: 2 });
        assert.equal(records[0].k, 2);
        assert.equal(records[0].pid, 'x');
    });

    it('errors are attached under err, err1, ...', () => {
        const { logger, records } = setup();
        const e1 = new Error('one');
        const e2 = new TypeError('two');
        logger.log('failed', e1, e2);
        assert.equal(records[0].err, e1);
        assert.equal(records[0].err1, e2);
        assert.equal(records[0].message, 'failed');
    });

    it('level methods tag the record with level', () => {
        const { logger, records } = setup();
        for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const) {
            logger[level](`at ${level}`);
        }
        assert.deepEqual(records.map((r) => [r.level, r.message]), [
            ['fatal', 'at fatal'], ['error', 'at error'], ['warn', 'at warn'],
            ['info', 'at info'], ['debug', 'at debug'], ['trace', 'at trace'],
        ]);
    });

    it('child() extends bindings without affecting the parent and shares the stream', () => {
        const { logger, records } = setup();
        const child = logger.child({ service: 'svc' });
        const grandChild = child.child({ req: 7 });
        grandChild.info('from grandchild');
        logger.info('from parent');
        assert.equal(records[0].service, 'svc');
        assert.equal(records[0].req, 7);
        assert.equal(records[1].service, undefined);
        assert.equal(records[1].req, undefined);
        assert.equal(Object.getPrototypeOf(child), logger);
    });

    it('adds traceId and traceDt when a trace context is active', () => {
        const { logger, records } = setup();
        defaultAsyncContext.run(() => {
            logger.info('traced');
        }, { traceId: 't-1', traceT0: new Date(Date.now() - 1000) });
        defaultAsyncContext.run(() => {
            logger.info('no t0');
        }, { traceId: 't-2' });
        assert.equal(records[0].traceId, 't-1');
        assert.ok(records[0].traceDt >= 1000 && records[0].traceDt < 5000, `traceDt=${records[0].traceDt}`);
        assert.equal(records[1].traceId, 't-2');
        assert.equal(records[1].traceDt, undefined);
    });

    it('returns the stream write() result', () => {
        const { logger } = setup();
        assert.equal(typeof logger.log('x'), 'boolean');
    });
});
