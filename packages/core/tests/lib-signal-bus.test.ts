import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { AbstractSignalBus } from '@civkit/core/signal-bus';

class Bus extends AbstractSignalBus { }

const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

describe('AbstractSignalBus', () => {
    it('becomes ready via serviceReady()', async () => {
        const b = new Bus();
        assert.equal(await b.serviceReady(), b);
        assert.equal(b.serviceStatus, 'ready');
    });

    it('dispatch() emits sig-<event>, calls all handlers with args and undefined this, and collects [err, result] tuples', async () => {
        const b = new Bus();
        const emitted: unknown[][] = [];
        b.on('sig-ping', (...args) => emitted.push(args));
        const thisSeen: unknown[] = [];
        const err = new Error('h2');
        b.handle('ping', function (this: unknown, a: number, c: number) {
            thisSeen.push(this);

            return a + c;
        });
        b.handle('ping', async () => {
            throw err;
        });

        const r = await b.dispatch('ping', 1, 2);
        assert.deepEqual(emitted, [[1, 2]]);
        assert.deepEqual(thisSeen, [undefined]);
        assert.deepEqual(r, [
            { status: 'fulfilled', value: [null, 3] },
            { status: 'fulfilled', value: [err, null] },
        ]);
    });

    it('dispatch() starts handlers concurrently', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', async () => {
            log.push('a start');
            await tick(5);
            log.push('a end');
        });
        b.handle('e', async () => {
            log.push('b start');
        });
        await b.dispatch('e');
        assert.deepEqual(log, ['a start', 'b start', 'a end']);
    });

    it('dispatch() with no handlers resolves to []', async () => {
        assert.deepEqual(await new Bus().dispatch('nothing'), []);
    });

    it('dispatchSerial() runs handlers one after another in registration order', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', async (x: string) => {
            log.push('a start');
            await tick(5);
            log.push('a end');

            return `a${x}`;
        });
        b.handle('e', () => {
            log.push('b');
            throw new Error('b fail');
        });
        const r = await b.dispatchSerial('e', '!');
        assert.deepEqual(log, ['a start', 'a end', 'b']);
        assert.deepEqual(r[0], [null, 'a!']);
        assert.match((r[1][0] as Error).message, /b fail/);
        assert.equal(r[1][1], null);
    });

    it('dispatchReverse() starts handlers in reverse registration order', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', () => log.push('first'));
        b.handle('e', () => log.push('second'));
        await b.dispatchReverse('e');
        assert.deepEqual(log, ['second', 'first']);
    });

    it('dispatchReverseSerial() runs handlers serially in reverse order', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', () => {
            log.push('first');

            return 1;
        });
        b.handle('e', async () => {
            await tick(5);
            log.push('second');

            return 'two';
        });
        const r = await b.dispatchReverseSerial('e');
        assert.deepEqual(log, ['second', 'first']);
        assert.deepEqual(r, [[null, 'two'], [null, 1]]);
    });

    it('reverse dispatch does not alter the registration order', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', () => log.push('first'));
        b.handle('e', () => log.push('second'));
        await b.dispatchReverse('e');
        log.length = 0;
        await b.dispatchSerial('e');
        assert.deepEqual(log, ['first', 'second']);
    });

    it('reverse serial dispatch does not alter the registration order either', async () => {
        const b = new Bus();
        const log: string[] = [];
        b.handle('e', () => log.push('first'));
        b.handle('e', () => log.push('second'));
        await b.dispatchReverseSerial('e');
        assert.deepEqual(log, ['second', 'first']);
        log.length = 0;
        await b.dispatchReverseSerial('e');
        assert.deepEqual(log, ['second', 'first']);
    });

    it('serial dispatch runs the handlers registered when it started, even if a handler dismisses itself or adds another', async () => {
        const b = new Bus();
        const log: string[] = [];
        const late = () => { log.push('late'); };
        const once = () => { log.push('once'); b.dismiss('e', once); b.handle('e', late); };
        b.handle('e', once);
        b.handle('e', () => { log.push('second'); });
        await b.dispatchSerial('e');
        assert.deepEqual(log, ['once', 'second']);
        log.length = 0;
        await b.dispatchSerial('e');
        assert.deepEqual(log, ['second', 'late']);
    });

    it('dismiss() removes a handler; dismissing an unknown handler is a no-op', async () => {
        const b = new Bus();
        let calls = 0;
        const h = () => calls++;
        b.handle('e', h);
        b.dismiss('e', () => undefined);
        await b.dispatch('e');
        b.dismiss('e', h);
        await b.dispatch('e');
        assert.equal(calls, 1);
        b.dismiss('never-registered', h);
    });

    it('init() waits for dependencies', async () => {
        const dep = new Bus();
        const b = new (class extends Bus {
            constructor() {
                super(dep);
            }
        })();
        await b.serviceReady();
        assert.equal(dep.serviceStatus, 'ready');
    });
});
