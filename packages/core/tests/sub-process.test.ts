import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SubProcessRoutine } from '@civkit/core/sub-process';
import { AbstractSubProcess, AppSpawnOptions } from '@civkit/core/abstract/sub-process';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

const NODE = process.execPath;

function nodeArgs(code: string) {
    return ['-e', code];
}

describe('SubProcessRoutine', () => {
    it('exposes nothing before start', () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('0'));
        assert.equal(r.currentState, 'init');
        assert.equal(r.pid, undefined);
        assert.equal(r.stdout, undefined);
        assert.equal(r.stderr, undefined);
        assert.equal(r.stdin, undefined);
        assert.equal(r.ttl, undefined);
        // spawn options are cloned, never the caller object
        const opts = { env: { A: '1' } };
        const r2 = new SubProcessRoutine(NODE, [], opts);
        assert.notEqual(r2.spawnOptions, opts);
        assert.deepEqual(r2.spawnOptions, opts);
    });

    it('resolves with 0 and emits start/done on success', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('process.stdout.write("hi")'));
        const events: Array<[string, any]> = [];
        r.on('start', (info) => events.push(['start', info]));
        r.on('done', (info) => events.push(['done', info]));
        r.start();
        assert.equal(r.currentState, 'pending');
        assert.equal(typeof r.pid, 'number');
        assert.ok(r.stdout);
        assert.throws(() => r.start(), /Overlapping process start/);

        let out = '';
        r.stdout!.on('data', (c) => {
            out += c;
        });
        assert.equal(await within(r.promise, 'the process to finish'), 0);
        assert.equal(r.currentState, 'done');
        assert.equal(r.returnValue, 0);
        assert.equal(out, 'hi');
        assert.deepEqual(events.map(([n]) => n), ['start', 'done']);
        assert.equal(events[0][1].pid, r.pid);
        assert.equal(events[1][1].code, 0);
    });

    it('rejects with details on non-zero exit and emits error with source "exit"', async () => {
        class MyErr extends Error { }
        class Routine extends SubProcessRoutine {
            static override Error = MyErr;
        }
        const r = new Routine(NODE, nodeArgs('process.exit(3)'));
        type Detailed = MyErr & { code: number; signal: string | null; pid: number; cmd: string; };
        const errors: any[] = [];
        r.on('error', (err: any, source?: string) => errors.push([err, source]));
        r.start();
        await assert.rejects(r.promise, (e: any) => {
            assert.ok(e instanceof MyErr);
            const err = e as Detailed;
            assert.match(err.message, /exited on non-zero code: 3$/);
            assert.equal(err.code, 3);
            assert.equal(err.signal, null);
            assert.equal(err.pid, r.pid);
            assert.equal(err.cmd, NODE);

            return true;
        });
        assert.equal(r.currentState, 'error');
        assert.equal(r.returnValue, 3);
        assert.equal(errors.length, 1);
        assert.equal(errors[0][1], 'exit');
    });

    it('kills the child after the configured timeout', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('setTimeout(() => 0, 10000)'), { timeout: 100 });
        r.start();
        assert.equal(r.timeout, 100);
        assert.equal(typeof r.ttl, 'number');
        await assert.rejects(r.promise, (err: any) => {
            assert.match(err.message, /exited on signal: SIG(TERM|KILL)$/);
            assert.ok(['SIGTERM', 'SIGKILL'].includes(err.signal));

            return true;
        });
        assert.equal(r.currentState, 'error');
        assert.ok(r.returnValue instanceof Error);
        assert.match((r.returnValue as Error).message, /^SIG(TERM|KILL)$/);
    });

    it('uses SIGKILL as the default timeout kill signal', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('setTimeout(() => 0, 10000)'), { timeout: 100 });
        r.start();
        await assert.rejects(r.promise, (err: any) => err.signal === 'SIGKILL');
    });

    it('honours a custom killSignal on timeout', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('setTimeout(() => 0, 10000)'), { timeout: 100, killSignal: 'SIGTERM' });
        r.start();
        await assert.rejects(r.promise, (err: any) => err.signal === 'SIGTERM');
    });

    it('terminate() sends a signal to a running child and is a no-op once exited', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('setTimeout(() => 0, 10000)'));
        r.start();
        r.terminate();
        await assert.rejects(r.promise, (err: any) => err.signal === 'SIGTERM');
        assert.doesNotThrow(() => r.terminate());
    });

    it('rejects with the spawn error for a missing executable', async () => {
        const r = new SubProcessRoutine('/nonexistent/civkit-no-such-binary', []);
        const errors: any[] = [];
        r.on('error', (e: any) => errors.push(e));
        r.start();
        await assert.rejects(r.promise, (err: any) => {
            assert.equal(err.code, 'ENOENT');
            assert.equal(err.cmd, '/nonexistent/civkit-no-such-binary');

            return true;
        });
        assert.equal(r.currentState, 'error');
        assert.equal(r.returnValue, errors[0]);
    });

    it('can be restarted after completion', async () => {
        const r = new SubProcessRoutine(NODE, nodeArgs('0'));
        r.start();
        await within(r.promise, 'the process to finish');
        assert.doesNotThrow(() => r.start());
        await once(r.childProcess!, 'close', { signal: AbortSignal.timeout(10_000) });
    });
});

function makeLogger() {
    return {
        debug: mock.fn(),
        info: mock.fn(),
        warn: mock.fn(),
        error: mock.fn(),
        fatal: mock.fn(),
    };
}

class TestSubProcess extends AbstractSubProcess {
    protected logger: any;

    constructor(cmd: string, args: any[], options?: AppSpawnOptions & { encoding: BufferEncoding | null; }, logger = makeLogger()) {
        super(cmd, args, options);
        this.logger = logger;
    }

    get log() {
        return this.logger as ReturnType<typeof makeLogger>;
    }
}

function collectLines(p: AbstractSubProcess) {
    const lines: Array<[string, string]> = [];
    p.on('line', (l: string, src: string) => lines.push([src, l]));

    return lines;
}

function waitEnd(p: AbstractSubProcess) {
    return once(p, 'end', { signal: AbortSignal.timeout(10_000) }).then(() => undefined);
}

describe('AbstractSubProcess', () => {
    it('splits text output into lines per stream, across chunk boundaries', async () => {
        const p = new TestSubProcess(NODE, nodeArgs(
            'process.stdout.write("par"); setTimeout(() => { process.stdout.write("tial\\r\\nnext\\n"); process.stderr.write("e1\\ne2\\n"); }, 30)'
        ));
        const lines = collectLines(p);
        const texts: string[] = [];
        p.on('text', (t: string, src: string) => {
            if (src === 'stdout') {
                texts.push(t);
            }
        });
        const ended = waitEnd(p);
        p.start();
        assert.equal(await within(p.promise, 'the process to finish'), 0);
        await ended;
        assert.deepEqual(lines.filter(([s]) => s === 'stdout').map(([, l]) => l), ['partial', 'next']);
        assert.deepEqual(lines.filter(([s]) => s === 'stderr').map(([, l]) => l), ['e1', 'e2']);
        assert.equal(texts.join(''), 'partial\r\nnext\n');
        assert.ok(p.log.debug.mock.calls.some((c) => /started with pid/.test(c.arguments[0])));
        assert.ok(p.log.debug.mock.calls.some((c) => /successfully ended/.test(c.arguments[0])));
    });

    it('emits a final unterminated line exactly once', async () => {
        const p = new TestSubProcess(NODE, nodeArgs('process.stdout.write("a\\nb")'));
        const lines = collectLines(p);
        const ended = waitEnd(p);
        p.start();
        await within(p.promise, 'the process to finish');
        await ended;
        assert.deepEqual(lines, [['stdout', 'a'], ['stdout', 'b']]);
    });

    it('emits a final unterminated stderr line exactly once, also when the process fails', async () => {
        const p = new TestSubProcess(NODE, nodeArgs('process.stderr.write("x\\ny"); process.exitCode = 3'));
        const lines = collectLines(p);
        const ended = waitEnd(p);
        p.start();
        await assert.rejects(p.promise);
        await ended;
        assert.deepEqual(lines, [['stderr', 'x'], ['stderr', 'y']]);
    });

    it('with encoding null emits Buffer chunks and no lines', async () => {
        const p = new TestSubProcess(NODE, nodeArgs('process.stdout.write("raw\\n")'), { encoding: null });
        const lines = collectLines(p);
        const chunks: Buffer[] = [];
        const data: any[] = [];
        p.on('chunk', (c: Buffer) => chunks.push(c));
        p.on('data', (d: any, src: string) => data.push([src, d]));
        p.start();
        await within(p.promise, 'the process to finish');
        assert.equal(p.stdoutTextChunks, undefined);
        assert.deepEqual(lines, []);
        assert.ok(chunks.every((c) => Buffer.isBuffer(c)));
        assert.equal(Buffer.concat(chunks).toString(), 'raw\n');
        assert.ok(data.length >= 1 && data.every(([src]) => src === 'stdout'));
    });

    it('debug mode logs each line through the logger', async () => {
        const p = new TestSubProcess(NODE, nodeArgs('console.log("dbg-line")'), { debug: true, encoding: null });
        assert.equal(p.encoding, 'utf-8');
        const ended = waitEnd(p);
        p.start();
        await within(p.promise, 'the process to finish');
        await ended;
        const msgs = p.log.debug.mock.calls.map((c) => String(c.arguments[0]));
        assert.ok(msgs.some((m) => m === `stdout#${p.pid}> dbg-line`), msgs.join('\n'));
        assert.ok(msgs.some((m) => m.startsWith('Commandline: ')));
    });

    it('pipes stdout/stderr to files', async () => {
        const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'civkit-subproc-'));
        try {
            const outFile = path.join(dir, 'out.log');
            const errFile = path.join(dir, 'err.log');
            const p = new TestSubProcess(NODE, nodeArgs('process.stdout.write("to-out\\n"); process.stderr.write("to-err\\n")'), {
                encoding: 'utf-8', pipeStdoutToFile: outFile, pipeStderrToFile: errFile,
            });
            p.start();
            await within(p.promise, 'the process to finish');
            const deadline = Date.now() + 2000;
            while (Date.now() < deadline) {
                if (fs.existsSync(outFile) && fs.existsSync(errFile) &&
                    fs.readFileSync(outFile, 'utf-8') === 'to-out\n' && fs.readFileSync(errFile, 'utf-8') === 'to-err\n') {
                    break;
                }
                await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(fs.readFileSync(outFile, 'utf-8'), 'to-out\n');
            assert.equal(fs.readFileSync(errFile, 'utf-8'), 'to-err\n');
        } finally {
            await fsp.rm(dir, { recursive: true, force: true });
        }
    });

    it('logs warnings for non-zero exits and signals, errors for spawn failures, and still ends', async () => {
        const exitP = new TestSubProcess(NODE, nodeArgs('process.exit(4)'));
        let ended = waitEnd(exitP);
        exitP.start();
        await assert.rejects(exitP.promise);
        await ended;
        assert.match(String(exitP.log.warn.mock.calls[0].arguments[0]), /quit with code: 4/);

        const sigP = new TestSubProcess(NODE, nodeArgs('setTimeout(() => 0, 10000)'), { encoding: 'utf-8', timeout: 50 });
        ended = waitEnd(sigP);
        sigP.start();
        await assert.rejects(sigP.promise);
        await ended;
        assert.match(String(sigP.log.warn.mock.calls[0].arguments[0]), /killed with signal: SIG(TERM|KILL)/);

        const badP = new TestSubProcess('/nonexistent/civkit-no-such-binary', []);
        ended = waitEnd(badP);
        badP.start();
        await assert.rejects(badP.promise, { code: 'ENOENT' });
        await ended;
        assert.equal(badP.log.error.mock.calls[0].arguments[0], 'Process error');
    });
});
