import 'reflect-metadata';
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { base32Encode } from '@civkit/core/base32';
import { objKeyToCamelCase, objKeyToSnakeCase, toCamelCase, toSnakeCase } from '@civkit/core/change-case';
import { htmlEscape } from '@civkit/core/escape';
import { humanReadableDataSize, formatDateUTC } from '@civkit/core/readability';
import { urlPathToSystemPath, systemPathToUrl } from '@civkit/core/path';
import { defuse, defuseObj, safeAwaitObj, awaitObj } from '@civkit/core/defuse';
import { timeout, delay } from '@civkit/core/timeout';
import { TimeoutError } from '@civkit/core/defer';
import { subEmitter, SUBEMITTER_SYMBOL } from '@civkit/core/sub-emitter';
import { propertyInjectorFactory, DefineProperty, SetOnPrototype } from '@civkit/core/property-injector';
import { which } from '@civkit/core/which';
import { downloadFile } from '@civkit/core/download';
import { randomInt, randomPick, randomMultiPick } from '@civkit/core/random';
import {
    ONE_WEEK_MILLISECONDS, ONE_MONTH_MILLISECONDS, ONE_DECADE_MILLISECONDS, SYSTEM_CPU_COUNT,
} from '@civkit/core/constants';
import {
    parseDockerImageName, getNativeDockerPlatform, DOCKER_SUPPORTED_PLATFORMS, SERVER_NATIVE_DOCKER_PLATFORM,
} from '@civkit/core/docker';

describe('base32Encode', () => {
    it('matches RFC 4648 test vectors', () => {
        const vectors: Array<[string, string]> = [
            ['', ''],
            ['f', 'MY======'],
            ['fo', 'MZXQ===='],
            ['foo', 'MZXW6==='],
            ['foob', 'MZXW6YQ='],
            ['fooba', 'MZXW6YTB'],
            ['foobar', 'MZXW6YTBOI======'],
        ];
        for (const [input, expected] of vectors) {
            assert.equal(base32Encode(Buffer.from(input)), expected, `input ${JSON.stringify(input)}`);
        }
    });

    it('encodes long binary input correctly (no bit overflow)', () => {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        const buf = Buffer.from(Array.from({ length: 257 }, (_, i) => (i * 37 + 11) & 0xff));
        // Reference: bit string based encoding
        const bits = [...buf].map((b) => b.toString(2).padStart(8, '0')).join('');
        let ref = '';
        for (let i = 0; i < bits.length; i += 5) {
            ref += alphabet[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
        }
        while (ref.length % 8) {
            ref += '=';
        }
        assert.equal(base32Encode(buf), ref);
    });
});

describe('change-case', () => {
    it('converts strings', () => {
        assert.equal(toCamelCase('foo_bar-baz qux'), 'fooBarBazQux');
        assert.equal(toSnakeCase('fooBarBaz'), 'foo_bar_baz');
    });

    it('converts object keys shallowly, keeping values', () => {
        const nested = { inner_key: 1 };
        const camel = objKeyToCamelCase({ foo_bar: 1, 'Baz-Qux': nested });
        assert.deepEqual(camel, { fooBar: 1, bazQux: nested });
        assert.equal(camel.bazQux, nested);
        assert.deepEqual(objKeyToSnakeCase({ fooBar: 1, BazQux: 2 }), { foo_bar: 1, baz_qux: 2 });
    });
});

describe('htmlEscape', () => {
    it('escapes interpolated values (and literal parts), skipping undefined', () => {
        const evil = '<script>"x" & \'y\'</script>';
        assert.equal(htmlEscape`hi ${evil}!`, 'hi &lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;!');
        assert.equal(htmlEscape`a${undefined}b${0}c`, 'ab0c');
    });
});

describe('readability', () => {
    it('humanReadableDataSize', () => {
        assert.equal(humanReadableDataSize(undefined), '');
        assert.equal(humanReadableDataSize(null as any), '');
        assert.equal(humanReadableDataSize(0), '0');
        assert.equal(humanReadableDataSize('abc'), 'abc');
        assert.equal(humanReadableDataSize(500), '500.00B');
        assert.equal(humanReadableDataSize(1024), '1.00kB');
        assert.equal(humanReadableDataSize('1536'), '1.50kB');
        assert.equal(humanReadableDataSize(5 * 1024 ** 2), '5.00MB');
        assert.equal(humanReadableDataSize(1024 ** 4), '1.00TB');
    });

    it('humanReadableDataSize handles sizes of 1 PiB and up', () => {
        assert.equal(humanReadableDataSize(1024 ** 5), '1.00PB');
        assert.equal(humanReadableDataSize(3 * 1024 ** 6), '3.00EB');
        assert.equal(humanReadableDataSize(2048 * 1024 ** 8), '2048.00YB');
    });

    it('humanReadableDataSize handles negative sizes', () => {
        assert.equal(humanReadableDataSize(-2048), '-2.00kB');
        assert.equal(humanReadableDataSize(Infinity), 'Infinity');
    });

    it('formatDateUTC formats as YYYYMMDD in UTC', () => {
        assert.equal(formatDateUTC(new Date(Date.UTC(2024, 0, 5, 23, 59))), '20240105');
        assert.equal(formatDateUTC(new Date(Date.UTC(1999, 11, 31))), '19991231');
    });
});

describe('path', { skip: process.platform === 'win32' ? 'posix-only expectations' : false }, () => {
    it('urlPathToSystemPath decodes and normalizes slashes', () => {
        assert.equal(urlPathToSystemPath('/a%20b//c/'), '/a b/c');
        assert.equal(urlPathToSystemPath(''), '/');
    });

    it('systemPathToUrl builds file URLs, including UNC paths', () => {
        assert.equal(systemPathToUrl('/tmp/a b/c.txt'), 'file:///tmp/a%20b/c.txt');
        assert.equal(systemPathToUrl('C:\\Users\\x'), 'file:///C:/Users/x');
        assert.equal(systemPathToUrl('\\\\server\\share\\f.txt'), 'file://server/share/f.txt');
    });
});

describe('defuse', () => {
    it('defuse resolves to value or null', async () => {
        assert.equal(await defuse(Promise.resolve(1)), 1);
        assert.equal(await defuse(Promise.reject(new Error('x'))), null);
    });

    it('defuseObj / safeAwaitObj neutralize rejected promises', async () => {
        const obj = { a: Promise.resolve(1), b: Promise.reject(new Error('x')), c: 'plain' };
        const defused = defuseObj(obj);
        assert.equal(defused.c, 'plain');
        assert.equal(await defused.b, null);
        assert.deepEqual(await safeAwaitObj({ a: Promise.resolve(1), b: Promise.reject(new Error('x')), c: 3 }), {
            a: 1, b: null, c: 3,
        });
    });

    it('awaitObj resolves all values and propagates rejection', async () => {
        assert.deepEqual(await awaitObj({ a: Promise.resolve(1), b: 2 }), { a: 1, b: 2 });
        await assert.rejects(awaitObj({ a: Promise.reject(new RangeError('r')) }), RangeError);
    });
});

describe('timeout / delay', () => {
    it('timeout passes through a settled promise', async () => {
        assert.equal(await timeout(Promise.resolve('v'), 1000), 'v');
        await assert.rejects(timeout(Promise.reject(new RangeError('r')), 1000), RangeError);
    });

    it('timeout rejects with TimeoutError and calls cancel() on the source', async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const never: any = new Promise(() => 0);
        const cancel = mock.fn();
        never.cancel = cancel;
        const p = timeout(never, 50);
        t.mock.timers.tick(49);
        assert.equal(cancel.mock.callCount(), 0);
        t.mock.timers.tick(1);
        await assert.rejects(p, (err: any) => {
            assert.ok(err instanceof TimeoutError);
            assert.match(err.message, /50ms/);

            return true;
        });
        assert.equal(cancel.mock.callCount(), 1);
    });

    it('delay resolves immediately for non-positive ms, otherwise with the ms value', async (t) => {
        assert.equal(await delay(0), undefined);
        assert.equal(await delay(-5), undefined);
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const p = delay(30);
        t.mock.timers.tick(30);
        assert.equal(await p, 30);
    });
});

describe('subEmitter', () => {
    it('mirrors host events to a single cached sub emitter, preserving emit return value', () => {
        const host = new EventEmitter();
        const sub = subEmitter(host);
        assert.equal(subEmitter(host), sub);
        assert.equal((host as any)[SUBEMITTER_SYMBOL], sub);

        const seen: any[] = [];
        sub.on('evt', (...args) => seen.push(args));
        assert.equal(host.emit('evt', 1, 2), false); // no host listener
        host.on('evt', () => 0);
        assert.equal(host.emit('evt', 3), true);
        assert.deepEqual(seen, [[1, 2], [3]]);
    });

    it('does not make sub emitter throw on error events', () => {
        const host = new EventEmitter();
        const sub = subEmitter(host);
        const errs: any[] = [];
        host.on('error', (e) => errs.push(e));
        const err = new Error('e');
        assert.doesNotThrow(() => host.emit('error', err));
        assert.deepEqual(errs, [err]);
        assert.equal(sub.listenerCount('error'), 1);
    });
});

describe('property-injector', () => {
    class Dep {
        tag = 'dep';
    }

    it('propertyInjectorFactory resolves by explicit token or design:type and pins the value on the prototype', () => {
        const resolve = mock.fn((token: any) => (token === Dep ? new Dep() : `resolved:${String(token)}`));
        const Inject = propertyInjectorFactory({ resolve } as any);

        class Host {
            @Inject()
            dep!: Dep;

            @Inject('named-token')
            named!: string;
        }

        assert.equal(resolve.mock.callCount(), 2);
        assert.equal(resolve.mock.calls[0].arguments[0], Dep);
        assert.equal(resolve.mock.calls[1].arguments[0], 'named-token');
        const h = new Host();
        assert.ok(h.dep instanceof Dep);
        assert.equal(h.named, 'resolved:named-token');
        assert.equal(Object.getOwnPropertyDescriptor(Host.prototype, 'dep')!.writable, false);
    });

    it('SetOnPrototype defines a writable enumerable value on the prototype', () => {
        class Host {
            @SetOnPrototype(42)
            answer!: number;
        }
        const desc = Object.getOwnPropertyDescriptor(Host.prototype, 'answer')!;
        assert.deepEqual(desc, { value: 42, enumerable: true, writable: true, configurable: true });
        const h = new Host();
        assert.equal(h.answer, 42);
        h.answer = 1;
        assert.equal(Host.prototype.answer, 42);
    });

    it('DefineProperty refuses to decorate methods/accessors', () => {
        const proto = {};
        assert.throws(
            () => DefineProperty({ value: 1 })(proto, 'm', { value: () => 0 }),
            /cannot be used on a method/
        );
    });
});

describe('which', () => {
    let tmpDir: string;
    let origPath: string | undefined;

    before(async () => {
        tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'civkit-which-'));
        await fsp.mkdir(path.join(tmpDir, 'a'));
        await fsp.mkdir(path.join(tmpDir, 'b'));
        await fsp.writeFile(path.join(tmpDir, 'a', 'tool'), '#!/bin/sh\n', { mode: 0o644 });
        await fsp.writeFile(path.join(tmpDir, 'b', 'tool'), '#!/bin/sh\n', { mode: 0o755 });
        origPath = process.env.PATH;
    });

    after(async () => {
        process.env.PATH = origPath;
        await fsp.rm(tmpDir, { recursive: true, force: true });
    });

    it('returns the first executable match on PATH, skipping non-executables', { skip: process.platform === 'win32' }, async () => {
        process.env.PATH = [path.join(tmpDir, 'a'), path.join(tmpDir, 'b')].join(':');
        assert.equal(await which('tool'), path.join(tmpDir, 'b', 'tool'));
        assert.equal(await which('nonexistent-civkit-tool'), undefined);
    });
});

describe('downloadFile', () => {
    let server: http.Server;
    let base: string;
    let tmpDir: string;

    before(async () => {
        tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'civkit-dl-'));
        server = http.createServer((req, res) => {
            if (req.url === '/file') {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                res.write('hello ');
                res.end('world');

                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
        await fsp.rm(tmpDir, { recursive: true, force: true });
    });

    it('streams the body to the destination file', async () => {
        const dest = path.join(tmpDir, 'out.bin');
        assert.equal(await downloadFile(`${base}/file`, dest), dest);
        assert.equal(fs.readFileSync(dest, 'utf-8'), 'hello world');
    });

    it('throws on non-ok responses without creating the file', async () => {
        const dest = path.join(tmpDir, 'missing.bin');
        await assert.rejects(downloadFile(`${base}/missing`, dest), /Unexpected response Not Found/);
        assert.equal(fs.existsSync(dest), false);
    });
});

describe('random', () => {
    it('randomInt returns integers in [l, h)', (t) => {
        const r = t.mock.method(Math, 'random', () => 0);
        assert.equal(randomInt(3, 7), 3);
        r.mock.mockImplementation(() => 0.9999);
        assert.equal(randomInt(3, 7), 6);
        assert.equal(randomInt(3.7, 7.9), 6);
        r.mock.mockImplementation(() => 0.5);
        assert.equal(randomInt(), 50);
    });

    it('randomInt stays in range for real randomness', () => {
        for (let i = 0; i < 200; i++) {
            const n = randomInt(-2, 2);
            assert.ok(Number.isInteger(n) && n >= -2 && n < 2);
        }
    });

    it('randomPick picks from any iterable', (t) => {
        const r = t.mock.method(Math, 'random', () => 0.99);
        assert.equal(randomPick(new Set(['a', 'b', 'c'])), 'c');
        r.mock.mockImplementation(() => 0);
        assert.equal(randomPick('xyz'), 'x');
        assert.equal(randomPick([]), undefined);
    });

    it('randomMultiPick picks n items (with replacement), negative n is relative to length', (t) => {
        t.mock.method(Math, 'random', () => 0.5);
        assert.deepEqual(randomMultiPick([1, 2, 3, 4], 3), [3, 3, 3]);
        assert.equal(randomMultiPick([1, 2, 3, 4], -1).length, 3);
        assert.deepEqual(randomMultiPick([1, 2], 0), []);
    });
});

describe('constants', () => {
    it('exposes time spans and CPU count', () => {
        assert.equal(ONE_WEEK_MILLISECONDS, 604_800_000);
        assert.equal(ONE_MONTH_MILLISECONDS, 30 * 86_400_000);
        assert.equal(ONE_DECADE_MILLISECONDS, 3650 * 86_400_000);
        assert.equal(SYSTEM_CPU_COUNT, os.cpus().length);
    });
});

describe('docker helpers', () => {
    it('parseDockerImageName handles registry, namespace and tag', () => {
        assert.deepEqual(parseDockerImageName('nginx'), {
            registry: '', repo: 'nginx', tag: 'latest', name: 'nginx:latest', image: '/nginx:latest',
        });
        assert.deepEqual(parseDockerImageName('library/redis:7'), {
            registry: '', repo: 'library/redis', tag: '7', name: 'library/redis:7', image: '/library/redis:7',
        });
        assert.deepEqual(parseDockerImageName('ghcr.io/org/app:v1.2'), {
            registry: 'ghcr.io', repo: 'org/app', tag: 'v1.2', name: 'org/app:v1.2', image: 'ghcr.io/org/app:v1.2',
        });
        assert.equal(parseDockerImageName(''), undefined);
        assert.equal(parseDockerImageName('///'), undefined);
    });

    it('maps process.arch to docker platforms', () => {
        const cases: Array<[string, DOCKER_SUPPORTED_PLATFORMS]> = [
            ['x64', DOCKER_SUPPORTED_PLATFORMS.LINUX_X86_64],
            ['ia32', DOCKER_SUPPORTED_PLATFORMS.LINUX_I386],
            ['arm', DOCKER_SUPPORTED_PLATFORMS.LINUX_ARM_V7],
            ['arm64', DOCKER_SUPPORTED_PLATFORMS.LINUX_ARM64],
            ['s390x', DOCKER_SUPPORTED_PLATFORMS.LINUX_IBMZ],
            ['loong64', DOCKER_SUPPORTED_PLATFORMS.LINUX_X86_64],
        ];
        const desc = Object.getOwnPropertyDescriptor(process, 'arch')!;
        try {
            for (const [arch, expected] of cases) {
                Object.defineProperty(process, 'arch', { value: arch, configurable: true, enumerable: desc.enumerable, writable: true });
                assert.equal(getNativeDockerPlatform(), expected, arch);
            }
        } finally {
            Object.defineProperty(process, 'arch', desc);
        }
        assert.equal(SERVER_NATIVE_DOCKER_PLATFORM, getNativeDockerPlatform());
    });
});
