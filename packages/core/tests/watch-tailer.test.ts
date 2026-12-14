import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

import { FileTailer } from '@civkit/core/watch-tailer';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

// fs.watch may not be armed yet when a write lands right after 'fd', so when a
// tailer is given, poke its (public) drainFd() every 100ms as a fallback -- the
// same thing the watcher's 'change' handler does.
function waitFor(cond: () => boolean, tailer?: FileTailer, timeoutMs = 3000) {
    return new Promise<void>((resolve, reject) => {
        const started = Date.now();
        let lastNudge = started;
        const tick = () => {
            if (cond()) {
                return resolve();
            }
            const now = Date.now();
            if (now - started > timeoutMs) {
                return reject(new Error('waitFor timed out'));
            }
            if (tailer && now - lastNudge >= 100) {
                lastNudge = now;
                tailer.drainFd().catch(() => 0);
            }
            setTimeout(tick, 10);
        };
        tick();
    });
}

function collectLines(t: FileTailer) {
    const lines: string[] = [];
    t.on('line', (l: string) => lines.push(l));

    return lines;
}

describe('FileTailer', () => {
    let tmp: string;
    let n = 0;
    const newFile = async (content: string | Buffer) => {
        const f = path.join(tmp, `f${n++}.log`);
        await fs.promises.writeFile(f, content);

        return f;
    };

    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-tailer-'));
    });

    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    it('fromStart: emits existing lines, then appended ones (CRLF aware)', async () => {
        const f = await newFile('one\r\ntwo\nthr');
        const t = new FileTailer(f, { fromStart: true });
        const lines = collectLines(t);
        try {
            await once(t, 'fd', { signal: AbortSignal.timeout(10_000) });
            await waitFor(() => lines.length === 2);
            assert.deepEqual(lines, ['one', 'two']);

            await fs.promises.appendFile(f, 'ee\nfour\n');
            await waitFor(() => lines.length === 4, t);
            assert.deepEqual(lines, ['one', 'two', 'three', 'four']);
        } finally {
            await t.close();
        }
    });

    it('tail mode (default) skips existing content', async () => {
        const f = await newFile('old line\n');
        const t = new FileTailer(f);
        const lines = collectLines(t);
        try {
            await once(t, 'fd', { signal: AbortSignal.timeout(10_000) });
            assert.equal(t.offset, 'old line\n'.length);
            await fs.promises.appendFile(f, 'new line\n');
            await waitFor(() => lines.length >= 1, t);
            assert.deepEqual(lines, ['new line']);
        } finally {
            await t.close();
        }
    });

    it('decodes multi-byte characters split across read buffers', async () => {
        // the tailer reads in 4 KiB blocks; place "é" across the boundary
        const prefix = 'a'.repeat(4095);
        const f = await newFile(`${prefix}é\nnext\n`);
        const t = new FileTailer(f, { fromStart: true });
        const lines = collectLines(t);
        try {
            await waitFor(() => lines.length === 2);
            assert.equal(lines[0], `${prefix}é`);
            assert.equal(lines[1], 'next');
        } finally {
            await t.close();
        }
    });

    it('close() flushes a trailing partial line and emits end', async () => {
        const f = await newFile('done\npartial');
        const t = new FileTailer(f, { fromStart: true });
        const lines = collectLines(t);
        await waitFor(() => lines.length === 1);
        let ended = 0;
        t.on('end', () => ended++);
        await t.close();
        assert.deepEqual(lines, ['done', 'partial']);
        assert.equal(ended, 1);
        assert.equal(t.fd, undefined);
        assert.equal(t._shutdown, true);
    });

    it('emits error for a missing file', async () => {
        const t = new FileTailer(path.join(tmp, 'missing.log'));
        const ended = within(new Promise((resolve) => t.once('end', resolve)), 'end');
        const [err] = await once(t, 'error', { signal: AbortSignal.timeout(10_000) });
        assert.equal(err.code, 'ENOENT');
        // an error shuts the tailer down
        await ended;
    });

    it('emits error when the path is not a regular file', async () => {
        const t = new FileTailer(tmp);
        const ended = within(new Promise((resolve) => t.once('end', resolve)), 'end');
        const [err] = await once(t, 'error', { signal: AbortSignal.timeout(10_000) });
        assert.equal(err.message, 'File required');
        await ended;
    });

    it('restarts from the beginning after truncation', async () => {
        const f = await newFile('first\n');
        const t = new FileTailer(f, { fromStart: true });
        const lines = collectLines(t);
        try {
            await waitFor(() => lines.length === 1);
            await fs.promises.truncate(f, 0);
            await fs.promises.appendFile(f, 'x\n');
            await waitFor(() => lines.length === 2, t);
            assert.deepEqual(lines, ['first', 'x']);
        } finally {
            await t.close();
        }
    });
});
