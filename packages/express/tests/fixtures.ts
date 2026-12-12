import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';
import type { LoggerInterface } from '@civkit/core';
import { GlobalAsyncContext } from '@civkit/core/async-context';
import { AbstractTempFileManger } from '@civkit/fs';

export interface LogRecord {
    level: 'error' | 'warn' | 'info' | 'debug' | 'fatal';
    message: string;
    args: unknown[];
}

/** Logger that keeps everything in memory so tests can assert on it and the output stays quiet. */
export class MemoryLogger implements LoggerInterface {
    records: LogRecord[] = [];

    protected push(level: LogRecord['level'], args: unknown[]) {
        const message = typeof args[0] === 'string' ? args[0] : (typeof args[1] === 'string' ? args[1] : '');
        this.records.push({ level, message, args });
    }

    error(...args: any[]) { this.push('error', args); }
    warn(...args: any[]) { this.push('warn', args); }
    info(...args: any[]) { this.push('info', args); }
    debug(...args: any[]) { this.push('debug', args); }
    fatal(...args: any[]) { this.push('fatal', args); }

    trace(...args: any[]) { this.push('debug', args); }
    log(...args: any[]) { this.push('info', args); }

    child(_binding?: object) {
        return this;
    }

    messages(level?: LogRecord['level']) {
        return this.records.filter((x) => !level || x.level === level).map((x) => x.message);
    }

    clear() {
        this.records.length = 0;
    }
}

export class TestTempFileManager extends AbstractTempFileManger {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'civkit-express-test-'));

    cleanup() {
        fs.rmSync(this.rootDir, { recursive: true, force: true });
    }
}

export class TestAsyncContext extends GlobalAsyncContext { }

export interface RunningServer {
    server: http.Server;
    origin: string;
    close(): Promise<void>;
}

export async function listenOnLoopback(server: http.Server): Promise<RunningServer> {
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    const { port } = server.address() as AddressInfo;

    return {
        server,
        origin: `http://127.0.0.1:${port}`,
        close: () => closeServer(server),
    };
}

export function closeServer(server: http.Server) {
    return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
    });
}

export function startExpress(...handlers: express.RequestHandler[]) {
    const app = express();
    for (const x of handlers) {
        app.use(x);
    }

    return listenOnLoopback(http.createServer(app));
}

/** Polls (on short intervals) until `cond` holds or `timeoutMs` elapses. */
export async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await cond()) {
            return true;
        }
        await new Promise((r) => setTimeout(r, 5));
    }

    return false;
}

export interface MultipartPart {
    name: string;
    value: string | Buffer;
    filename?: string;
    contentType?: string;
}

/** Hand-rolled multipart body so per-part content types can be controlled. */
export function buildMultipart(parts: MultipartPart[], boundary = '----civkit-test-boundary') {
    const chunks: Buffer[] = [];
    for (const part of parts) {
        let disposition = `form-data; name="${part.name}"`;
        if (part.filename !== undefined) {
            disposition += `; filename="${part.filename}"`;
        }
        let head = `--${boundary}\r\nContent-Disposition: ${disposition}\r\n`;
        if (part.contentType) {
            head += `Content-Type: ${part.contentType}\r\n`;
        }
        head += '\r\n';
        chunks.push(Buffer.from(head), Buffer.isBuffer(part.value) ? part.value : Buffer.from(part.value), Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));

    return {
        body: Buffer.concat(chunks),
        contentType: `multipart/form-data; boundary=${boundary}`,
    };
}

// Smallest valid PNG header bytes, enough for libmagic to sniff image/png.
export const PNG_BYTES = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
    'hex'
);
