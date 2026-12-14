import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { PROGRESS_TYPE, ProgressEvent, ProgressStream } from '@civkit/core/progress-stream';

function collect(s: ProgressStream) {
    const out: ProgressEvent[] = [];
    s.on('data', (e) => out.push(e));

    return out;
}

describe('ProgressStream', () => {
    it('passes written events through to the readable side', async () => {
        const s = new ProgressStream();
        const out = collect(s);
        s.write({ type: PROGRESS_TYPE.INIT, payload: 1 });
        s.write({ type: PROGRESS_TYPE.KEEPALIVE });
        s.end();
        await once(s, 'end', { signal: AbortSignal.timeout(10_000) });
        assert.deepEqual(out, [
            { type: 'init', payload: 1 },
            { type: 'keepalive' },
        ]);
    });

    it('companion emits typed, subject-tagged events', async () => {
        const s = new ProgressStream();
        const out = collect(s);
        const c = s.getProgressCompanion('job');
        c.start({ a: 1 });
        c.console('hi');
        c.console('oops', 'stderr', { line: 3 });
        c.progress(50, { x: 1 });
        c.warning('w');
        c.done('ok');
        s.end();
        await once(s, 'end', { signal: AbortSignal.timeout(10_000) });

        assert.deepEqual(out, [
            { type: 'start', subject: 'job', payload: { a: 1 } },
            { type: 'console', subject: 'job', payload: 'hi', source: 'stdout' },
            { type: 'console', subject: 'job', payload: 'oops', source: 'stderr', line: 3 },
            { type: 'progress', subject: 'job', payload: 50, x: 1 },
            { type: 'warning', subject: 'job', payload: 'w' },
            { type: 'done', subject: 'job', payload: 'ok' },
        ]);
    });

    it('companion marshals errors, wrapping strings in Error', async () => {
        const s = new ProgressStream();
        const out = collect(s);
        const c = s.getProgressCompanion('job');
        c.error('bad');
        const err = new TypeError('worse');
        c.error(err, { code: 7 });
        s.end();
        await once(s, 'end', { signal: AbortSignal.timeout(10_000) });

        assert.equal(out.length, 2);
        assert.equal(out[0].type, PROGRESS_TYPE.ERROR);
        assert.deepEqual(out[0].payload, { name: 'Error', message: 'bad' });
        assert.deepEqual(out[1].payload, { name: 'TypeError', message: 'worse' });
        assert.equal(out[1].code, 7);
        // payload is a plain object, not the Error itself
        assert.ok(!(out[1].payload instanceof Error));
    });

    it('assertMayContinue throws once the writable side has ended', async () => {
        const s = new ProgressStream();
        s.resume();
        assert.equal(s.assertMayContinue(), true);
        s.end();
        await once(s, 'end', { signal: AbortSignal.timeout(10_000) });
        assert.throws(() => s.assertMayContinue(), /Should not continue: this stream has ended/);
        assert.throws(() => s.getProgressCompanion('x'), /Should not continue/);
    });

    it('abort emits abort, errors with AbortError and closes', async () => {
        const s = new ProgressStream();
        const errors: Error[] = [];
        let aborted = 0;
        s.on('error', (e) => errors.push(e));
        s.on('abort', () => aborted++);
        // Not once(): the abort emits 'error', which would reject it.
        const closed = new Promise((resolve, reject) => {
            s.once('close', resolve);
            AbortSignal.timeout(10_000).addEventListener('abort', () => reject(new Error('timed out waiting for close')));
        });
        s.abort();
        await closed;

        assert.equal(aborted, 1);
        assert.equal(errors.length, 1);
        assert.equal(errors[0].name, 'AbortError');
        assert.ok(s.abortController.signal.aborted);
        assert.throws(() => s.assertMayContinue(), (e: any) => e === errors[0]);
    });

    it('emits finish and close after end()', async () => {
        const s = new ProgressStream();
        s.resume();
        let finished = false;
        s.on('finish', () => {
            finished = true;
        });
        s.end();
        await once(s, 'end', { signal: AbortSignal.timeout(10_000) });
        await new Promise((r) => setImmediate(r));
        assert.equal(finished, true);
    });
});
