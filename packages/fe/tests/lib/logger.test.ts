import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { AbstractLogger, ConsoleLogSink, ConsoleLogger, logger } from '@civkit/fe';

class Logger extends AbstractLogger { }

function setup() {
    const records: any[] = [];
    const logger = new Logger();
    logger.init({ write: (r) => records.push(r) > 0 });

    return { logger, records };
}

describe('AbstractLogger (browser)', () => {
    it('init() defaults the sink to the pretty console sink', () => {
        const l = new Logger();
        l.init();
        assert.ok(l._targetStream instanceof ConsoleLogSink);
    });

    it('log() joins string parts into message and merges bindings and objects', () => {
        const { logger, records } = setup();
        logger.log('hello', { a: 1 }, 'world', null, undefined, '', { b: 2 });
        assert.equal(records.length, 1);
        const r = records[0];
        assert.equal(r.message, 'hello world');
        assert.ok(r.date instanceof Date);
        assert.equal(r.a, 1);
        assert.equal(r.b, 2);
        assert.equal('pid' in r, false);
    });

    it('later objects override earlier keys, including bindings', () => {
        const { logger, records } = setup();
        logger.child({ k: 0 }).log({ k: 1 }, { k: 2 });
        assert.equal(records[0].k, 2);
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

    it('child() extends bindings without affecting the parent and shares the sink', () => {
        const { logger, records } = setup();
        const child = logger.child({ service: 'svc' });
        const grandChild = child.child({ req: 7 });
        grandChild.info('from grandchild');
        logger.info('from parent');
        assert.equal(records[0].service, 'svc');
        assert.equal(records[0].req, 7);
        assert.equal(records[1].service, undefined);
        assert.equal(Object.getPrototypeOf(child), logger);
    });

    it('returns the sink write() result', () => {
        const { logger } = setup();
        assert.equal(logger.log('x'), true);
    });
});

describe('ConsoleLogSink', () => {
    function capture(method: 'error' | 'warn' | 'info' | 'debug' | 'log') {
        return mock.method(console, method, () => undefined);
    }

    it('maps levels onto console methods with a pretty, colored prefix', () => {
        const sink = new ConsoleLogSink('trace');
        const expected = { fatal: 'error', error: 'error', warn: 'warn', info: 'info', debug: 'debug', trace: 'debug' } as const;
        for (const [level, method] of Object.entries(expected)) {
            const spy = capture(method);
            sink.write({ level, message: `m-${level}`, date: new Date(2026, 0, 2, 3, 4, 5, 6) });
            const [fmt, ...rest] = spy.mock.calls[0].arguments as string[];
            assert.equal(fmt, `%c03:04:05.006 %c${level.toUpperCase()}%c m-${level}`);
            assert.equal(rest.length, 3);
            spy.mock.restore();
        }
    });

    it('passes the remaining fields as an inspectable object, omitting level/message/date', () => {
        const spy = capture('error');
        const err = new Error('boom');
        new ConsoleLogSink().write({ level: 'error', message: 'failed', date: new Date(), err, req: 7 });
        const args = spy.mock.calls[0].arguments;
        assert.deepEqual(args[args.length - 1], { err, req: 7 });
        spy.mock.restore();
    });

    it('drops records below minLevel (info by default) and reports it', () => {
        const spy = capture('debug');
        const sink = new ConsoleLogSink();
        assert.equal(sink.write({ level: 'debug', message: 'hidden' }), false);
        assert.equal(spy.mock.callCount(), 0);
        sink.minLevel = 'debug';
        assert.equal(sink.write({ level: 'debug', message: 'shown' }), true);
        assert.equal(spy.mock.callCount(), 1);
        spy.mock.restore();
    });

    it('records without a level print through console.log and count as info', () => {
        const spy = capture('log');
        assert.equal(new ConsoleLogSink().write({ message: 'plain' }), true);
        assert.equal(spy.mock.callCount(), 1);
        spy.mock.restore();
    });
});

describe('ConsoleLogger / logger (out of the box)', () => {
    it('is ready immediately and logs without any setup', () => {
        const spy = mock.method(console, 'info', () => undefined);
        assert.equal(logger.serviceStatus, 'ready');
        logger.info('hello', { a: 1 });
        const args = spy.mock.calls[0].arguments;
        assert.match(args[0], /INFO%c hello$/);
        assert.deepEqual(args[args.length - 1], { a: 1 });
        spy.mock.restore();
    });

    it('child loggers carry their bindings to the console', () => {
        const spy = mock.method(console, 'warn', () => undefined);
        new ConsoleLogger().child({ service: 'svc' }).warn('careful');
        const args = spy.mock.calls[0].arguments;
        assert.deepEqual(args[args.length - 1], { service: 'svc' });
        spy.mock.restore();
    });
});
