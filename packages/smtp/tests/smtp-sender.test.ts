import { describe, it, mock, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { KeyObject, webcrypto } from 'node:crypto';
import net, { AddressInfo } from 'node:net';
import dnsp from 'node:dns/promises';

import nodemailer, { type SendMailOptions } from 'nodemailer';
import { SMTPServer, SMTPServerOptions } from 'smtp-server';
import { which } from '@civkit/core';
import { AbstractSMTPSenderService, SMTPConfig } from '@civkit/smtp';
import { x509 } from '@civkit/x509';

const EC_ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = mock.fn(() => logger);

    return logger;
}

class Sender extends AbstractSMTPSenderService {
    logger = makeLogger();
    constructor(public config: SMTPConfig = {}) {
        super();
    }
    // expose protected helpers
    categorizePublic(opts: SendMailOptions) {
        return this.categorize(opts);
    }
    countPublic(opts: SendMailOptions) {
        return this.countRecipients(opts);
    }
}

let caPem: string;
let leafCertPem: string;
let leafKeyPem: string;
let untrustedCertPem: string;
let untrustedKeyPem: string;

async function genKeys() {
    return webcrypto.subtle.generateKey(EC_ALG, true, ['sign', 'verify']) as Promise<webcrypto.CryptoKeyPair>;
}
function pemKey(k: webcrypto.CryptoKey) {
    return KeyObject.from(k).export({ type: 'pkcs8', format: 'pem' }) as string;
}

before(async () => {
    const validity = { notBefore: new Date(Date.now() - 86400000), notAfter: new Date(Date.now() + 86400000) };
    const caKeys = await genKeys();
    const ca = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: '01', name: 'CN=Sender Test CA', keys: caKeys, signingAlgorithm: EC_ALG, ...validity,
        extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
    });
    caPem = ca.toString('pem');
    const leafKeys = await genKeys();
    const leaf = await x509.X509CertificateGenerator.create({
        serialNumber: '02', subject: 'CN=localhost', issuer: ca.subject,
        publicKey: leafKeys.publicKey, signingKey: caKeys.privateKey, signingAlgorithm: EC_ALG, ...validity,
        // Only a DNS name: connecting to 127.0.0.1 needs servername 'localhost' to pass hostname checks.
        extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'localhost' }])],
    });
    leafCertPem = leaf.toString('pem');
    leafKeyPem = pemKey(leafKeys.privateKey);

    const otherKeys = await genKeys();
    const other = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: '03', name: 'CN=localhost', keys: otherKeys, signingAlgorithm: EC_ALG, ...validity,
        extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'localhost' }])],
    });
    untrustedCertPem = other.toString('pem');
    untrustedKeyPem = pemKey(otherKeys.privateKey);
});

interface Received {
    from?: string;
    to: string[];
    raw: string;
    user?: string;
    secure: boolean;
}

/** A plain smtp-server based MTA recording what it receives. */
async function startMTA(opts: Partial<SMTPServerOptions> = {}) {
    const received: Received[] = [];
    const auths: Array<{ username?: string; password?: string; }> = [];
    const server = new SMTPServer({
        authOptional: true,
        disableReverseLookup: true,
        hideSTARTTLS: true,
        closeTimeout: 100,
        logger: false,
        onAuth(auth, _session, cb) {
            auths.push({ username: auth.username, password: auth.password ?? undefined });
            cb(null, { user: auth.username });
        },
        onData(stream, session, cb) {
            const chunks: Buffer[] = [];
            stream.on('data', (c) => chunks.push(c));
            stream.on('end', () => {
                received.push({
                    from: session.envelope.mailFrom ? session.envelope.mailFrom.address : undefined,
                    to: session.envelope.rcptTo.map((x) => x.address),
                    raw: Buffer.concat(chunks).toString('utf-8'),
                    user: session.user,
                    secure: session.secure,
                });
                cb(null);
            });
        },
        ...opts,
    } as SMTPServerOptions);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = ((server as any).server.address() as AddressInfo).port;

    return {
        server, port, received, auths,
        close: () => {
            // Pooled client connections would otherwise keep the server open until closeTimeout.
            for (const x of senders) {
                x.TATransport?.close();
            }

            return new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

async function closedPort() {
    const srv = net.createServer();
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as AddressInfo).port;
    await new Promise((resolve) => srv.close(resolve));

    return port;
}

const senders: Sender[] = [];
function sender(config: SMTPConfig = {}) {
    const s = new Sender(config);
    senders.push(s);

    return s;
}

afterEach(() => {
    mock.restoreAll();
    for (const s of senders.splice(0)) {
        s.TATransport?.close();
        for (const p of s.transportCache.values()) {
            p.then((t) => t.close(), () => undefined);
        }
    }
});

describe('AbstractSMTPSenderService: parsing helpers', () => {
    const s = new Sender();

    it('parseEmail() parses plain addresses and objects', () => {
        assert.deepEqual(s.parseEmail('user@example.com'), { name: undefined, email: 'user@example.com', domain: 'example.com' });
        assert.deepEqual(s.parseEmail({ name: 'User', address: 'user@Example.com' }), { name: 'User', email: 'user@Example.com', domain: 'Example.com' });
        assert.deepEqual(s.parseEmail('User<user@example.com>'), { name: 'User', email: 'user@example.com', domain: 'example.com' });
    });

    it('parseEmail() returns undefined without a domain', () => {
        assert.equal(s.parseEmail('not-an-address'), undefined);
        assert.equal(s.parseEmail({ address: 'nobody' }), undefined);
    });

    it('parseEmail() trims the display name', () => {
            assert.equal(s.parseEmail('Some Name <user@example.com>')?.name, 'Some Name');
            assert.deepEqual(s.parseEmail('<user@example.com>'), { name: undefined, email: 'user@example.com', domain: 'example.com' });
        });

    it('countRecipients() counts to/cc/bcc entries', () => {
        assert.equal(s.countPublic({ to: 'a@x.com' }), 1);
        assert.equal(s.countPublic({ to: ['a@x.com', 'b@y.com'], cc: 'c@z.com', bcc: [{ name: 'D', address: 'd@x.com' }] }), 4);
        assert.equal(s.countPublic({}), 0);
    });

    it('categorize() groups recipients per domain, keeping the rest of the options', () => {
        const groups = s.categorizePublic({
            from: 'me@home.com',
            subject: 'S',
            to: ['a@x.com', 'b@y.com'],
            cc: 'c@x.com',
            bcc: [{ name: 'D', address: 'd@y.com' }, 'invalid'],
        });
        assert.deepEqual(Object.keys(groups).sort(), ['x.com', 'y.com']);
        assert.deepEqual(groups['x.com'], {
            from: 'me@home.com', subject: 'S', to: ['a@x.com'], cc: ['c@x.com'], bcc: undefined,
        });
        assert.deepEqual(groups['y.com'], {
            from: 'me@home.com', subject: 'S', to: ['b@y.com'], cc: undefined, bcc: [{ name: 'D', address: 'd@y.com' }],
        });
    });

    it('categorize() and countRecipients() flatten nested arrays and expand address groups', () => {
        const opts = {
            to: [['a@x.com', ['b@y.com']], { name: 'Team', group: [{ address: 'c@x.com' }, 'd@y.com'] }],
            cc: { name: 'No address' },
        } as SendMailOptions;
        assert.equal(s.countPublic(opts), 5);
        const groups = s.categorizePublic(opts);
        assert.deepEqual(groups['x.com'].to, ['a@x.com', { address: 'c@x.com' }]);
        assert.deepEqual(groups['y.com'].to, ['b@y.com', 'd@y.com']);
        assert.equal(groups['x.com'].cc, undefined);
    });

    it('parseEmail() returns undefined for an address object without an address', () => {
        assert.equal(s.parseEmail({ name: 'Nobody' }), undefined);
    });

    it('categorize() throws without valid recipients', () => {
        assert.throws(() => s.categorizePublic({ to: 'nobody' }), /No valid recipient found/);
        assert.throws(() => s.categorizePublic({}), /No valid recipient found/);
    });
});

describe('AbstractSMTPSenderService: transfer agent', () => {
    it('init() without an MTA becomes ready with no transport', async () => {
        const s = sender({});
        await s.serviceReady();
        assert.equal(s.TATransport, undefined);
    });

    it('init() sets up the configured MTA', async () => {
        const s = sender({ mta: 'json' });
        await s.serviceReady();
        assert.ok(s.TATransport);
    });

    it('init() fails when the configured MTA cannot be verified', async () => {
            const port = await closedPort();
            const s = sender({ mta: { host: '127.0.0.1', port } });
            const unhandled: unknown[] = [];
            const listener = (err: unknown) => unhandled.push(err);
            process.on('unhandledRejection', listener);
            try {
                let rejected = false;
                await s.serviceReady().catch(() => rejected = true);
                await new Promise((r) => setTimeout(r, 50));
                assert.equal(unhandled.length, 0);
                assert.ok(rejected);
            } finally {
                process.removeListener('unhandledRejection', listener);
            }
        });

    it('useTA("json") and useTA("stream") create local transports', async () => {
        const s = sender({ from: 'me@example.com' });
        await s.useTA('json');
        const info: any = await s.sendMail({ to: 'a@example.com', subject: 'J', text: 'json body' });
        const parsed = JSON.parse(info.message);
        assert.equal(parsed.subject, 'J');
        assert.equal(parsed.from.address, 'me@example.com');

        await s.useTA('stream');
        const info2: any = await s.sendMail({ to: 'a@example.com', subject: 'S', text: 'stream body' });
        const chunks: Buffer[] = [];
        for await (const c of info2.message) {
            chunks.push(c);
        }
        const raw = Buffer.concat(chunks).toString();
        assert.match(raw, /Subject: S/);
        assert.ok(!raw.includes('\r\n'), 'unix newlines');
    });

    it('useTA() closes the previous transport; useTA(null) and "none" leave no transport', async () => {
        const s = sender();
        const t1 = await s.useTA('json');
        const close = mock.method(t1!, 'close');
        const t2 = await s.useTA('stream');
        assert.notEqual(t1, t2);
        assert.equal(close.mock.callCount(), 1);
        assert.equal(await s.useTA(null), undefined);
        assert.equal(s.TATransport, undefined);
        assert.equal(await s.useTA('none'), undefined);
    });

    it('useTA("sendmail") uses the sendmail binary when present', async () => {
        const s = sender();
        const sendmailPath = await which('sendmail');
        const create = mock.method(nodemailer, 'createTransport');
        if (sendmailPath) {
            const t = await s.useTA('sendmail');
            assert.ok(t);
            const opts: any = create.mock.calls[0].arguments[0];
            assert.equal(opts.sendmail, true);
            assert.equal(opts.path, sendmailPath);
            assert.equal(opts.newline, 'unix');
        } else {
            await assert.rejects(s.useTA('sendmail'), /sendmail not found in system/);
        }
    });

    it('useTA(object) builds a pooled SMTP transport and verifies it', async () => {
        const mta = await startMTA();
        try {
            const s = sender({ hostname: 'me.example.com', from: 'me@example.com' });
            const create = mock.method(nodemailer, 'createTransport');
            const t = await s.useTA({ host: '127.0.0.1', port: mta.port, user: 'bob', pass: 'secret' });
            assert.equal(t, s.TATransport);
            const opts: any = create.mock.calls[0].arguments[0];
            assert.equal(opts.host, '127.0.0.1');
            assert.equal(opts.port, mta.port);
            assert.equal(opts.pool, true);
            assert.equal(opts.name, 'me.example.com');
            assert.equal(opts.disableUrlAccess, true);
            assert.equal(opts.tls.rejectUnauthorized, true);
            assert.deepEqual(opts.auth, { user: 'bob', pass: 'secret' });

            const info: any = await s.sendMail({ to: ['x@a.com', 'y@b.com'], subject: 'Via MTA', text: 'hi' });
            assert.deepEqual(info.accepted, ['x@a.com', 'y@b.com']);
            assert.equal(mta.received.length, 1);
            assert.equal(mta.received[0].from, 'me@example.com');
            assert.deepEqual(mta.received[0].to, ['x@a.com', 'y@b.com']);
            assert.equal(mta.received[0].user, 'bob');
            // verify() and the pooled delivery connection each authenticate
            assert.ok(mta.auths.length >= 1);
            for (const a of mta.auths) {
                assert.deepEqual(a, { username: 'bob', password: 'secret' });
            }
        } finally {
            await mta.close();
        }
    });

    it('useTA(object) rejects when the MTA is unreachable', async () => {
        const port = await closedPort();
        const s = sender();
        await assert.rejects(s.useTA({ host: '127.0.0.1', port }), { code: 'ESOCKET' });
    });

    it('useTA(object) with startTls verifies the server certificate (tls options)', async () => {
        const mta = await startMTA({ hideSTARTTLS: false, key: leafKeyPem, cert: leafCertPem });
        try {
            const s = sender({ from: 'me@example.com' });
            await s.useTA({ host: '127.0.0.1', port: mta.port, startTls: true, tls: { ca: caPem, servername: 'localhost' } });
            await s.sendMail({ to: 'x@a.com', text: 'tls' });
            assert.equal(mta.received[0].secure, true);
        } finally {
            await mta.close();
        }
    });

    it('useTA(object) refuses an untrusted certificate by default', async () => {
        const mta = await startMTA({ hideSTARTTLS: false, key: untrustedKeyPem, cert: untrustedCertPem });
        try {
            const s = sender();
            await assert.rejects(
                s.useTA({ host: '127.0.0.1', port: mta.port, startTls: true, tls: { ca: caPem, servername: 'localhost' } })
            );
        } finally {
            await mta.close();
        }
    });

    it('useTA(object) with ssl talks implicit TLS', async () => {
        const mta = await startMTA({ secure: true, key: leafKeyPem, cert: leafCertPem });
        try {
            const s = sender({ from: 'me@example.com' });
            await s.useTA({ host: '127.0.0.1', port: mta.port, ssl: true, tls: { ca: caPem, servername: 'localhost' } });
            await s.sendMail({ to: 'x@a.com', text: 'ssl' });
            assert.equal(mta.received[0].secure, true);
        } finally {
            await mta.close();
        }
    });

    it('useTA(object) with ca keeps the other tls options', async () => {
            const mta = await startMTA({ hideSTARTTLS: false, key: leafKeyPem, cert: leafCertPem });
            try {
                const s = sender();
                await s.useTA({ host: '127.0.0.1', port: mta.port, startTls: true, ca: caPem, tls: { servername: 'localhost' } });
            } finally {
                await mta.close();
            }
        });

    it('useTA(object) uses a child logger in debug mode', async () => {
        const mta = await startMTA();
        try {
            const s = sender({ debug: true });
            await s.useTA({ host: '127.0.0.1', port: mta.port });
            assert.deepEqual(s.logger.child.mock.calls[0].arguments[0], { service: 'Sender MTA:127.0.0.1' });
        } finally {
            await mta.close();
        }
    });
});

describe('AbstractSMTPSenderService: sendMail()', () => {
    it('requires a from address', async () => {
        const s = sender();
        await s.useTA('json');
        await assert.rejects(s.sendMail({ to: 'a@b.com' }), /No from address specified/);
    });

    it('prefers the explicit from over config.from', async () => {
        const s = sender({ from: 'default@example.com' });
        await s.useTA('json');
        const info: any = await s.sendMail({ from: 'explicit@example.com', to: 'a@b.com' });
        assert.equal(JSON.parse(info.message).from.address, 'explicit@example.com');
    });

    it('without a TA, delivers per recipient domain and skips domains without transport', async () => {
        const s = sender({ from: 'me@example.com' });
        const sent: Record<string, any> = {};
        const getTransport = mock.method(s, 'getTransport', async (domain: string) => {
            if (domain === 'broken.com') {
                throw new Error('no MX');
            }

            return {
                sendMail: async (opts: any) => {
                    sent[domain] = opts;

                    return { domain };
                },
            } as any;
        });
        const r: any = await s.sendMail({ to: ['a@x.com', 'b@broken.com'], cc: 'c@y.com', text: 'hi' }, 'helo.example.com');
        assert.deepEqual(r, { 'x.com': { domain: 'x.com' }, 'y.com': { domain: 'y.com' } });
        assert.deepEqual(getTransport.mock.calls.map((c) => c.arguments), [
            ['x.com', 'helo.example.com'], ['broken.com', 'helo.example.com'], ['y.com', 'helo.example.com'],
        ]);
        assert.deepEqual(sent['x.com'].to, ['a@x.com']);
        assert.equal(sent['x.com'].from, 'me@example.com');
        assert.deepEqual(sent['y.com'].cc, ['c@y.com']);
        assert.equal(sent['y.com'].to, undefined);
        assert.match(s.logger.warn.mock.calls[0].arguments[0], /Failed to get transport for broken.com/);
    });

    it('without a TA, throws for no valid recipients', async () => {
        const s = sender({ from: 'me@example.com' });
        await assert.rejects(s.sendMail({ to: 'invalid' }), /No valid recipient found/);
    });
});

describe('AbstractSMTPSenderService: getTransport()', () => {
    type Fake = EventEmitter & { options: any; verify: any; close: any; };

    /**
     * Replaces nodemailer.createTransport with fakes. `works(host, port)` returns the verify delay in ms,
     * or undefined to fail verification.
     */
    function fakeTransports(works: (host: string, port: number) => number | undefined) {
        const created: Fake[] = [];
        mock.method(nodemailer, 'createTransport', (options: any) => {
            const t = new EventEmitter() as Fake;
            t.options = options;
            t.verify = mock.fn(async () => {
                const delay = works(options.host, options.port);
                if (delay === undefined) {
                    throw new Error(`refused ${options.host}:${options.port}`);
                }
                await new Promise((r) => setTimeout(r, delay));

                return true;
            });
            t.close = mock.fn();
            created.push(t);

            return t;
        });

        return created;
    }

    async function flush() {
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setImmediate(r));
        }
    }

    /** Runs fn while capturing unhandled rejections (see the todo test below). */
    async function capturingUnhandled<T>(fn: () => Promise<T>) {
        const captured: unknown[] = [];
        const saved = process.listeners('unhandledRejection');
        process.removeAllListeners('unhandledRejection');
        const listener = (err: unknown) => captured.push(err);
        process.on('unhandledRejection', listener);
        try {
            const r = await fn();
            await flush();

            return { r, captured };
        } finally {
            process.removeListener('unhandledRejection', listener);
            for (const l of saved) {
                process.on('unhandledRejection', l as any);
            }
        }
    }

    it('resolves MX records by priority and uses the first verifying port', async () => {
        const resolve = mock.method(dnsp, 'resolve', async () => [
            { exchange: 'mx2.example.com', priority: 20 },
            { exchange: 'mx1.example.com', priority: 10 },
        ] as any);
        const created = fakeTransports((host, port) => {
            if (host !== 'mx1.example.com') {
                return 0;
            }
            if (port === 2525) {
                return 1;
            }
            if (port === 587) {
                return 20;
            }

            return undefined;
        });
        const s = sender({ hostname: 'config.example.com' });
        const t = await s.getTransport('Example.COM', 'helo.example.com') as any as Fake;
        assert.deepEqual(resolve.mock.calls[0].arguments, ['example.com', 'MX']);
        assert.equal(t.options.host, 'mx1.example.com');
        assert.equal(t.options.port, 2525);
        assert.equal(t.options.name, 'helo.example.com');
        assert.equal(t.options.pool, true);

        // Only the first MX was tried
        await new Promise((r) => setTimeout(r, 40));
        await flush();
        assert.deepEqual(created.map((x) => x.options.host), Array(4).fill('mx1.example.com'));
        assert.deepEqual(created.map((x) => x.options.port), [25, 2525, 465, 587]);
        assert.equal(created.find((x) => x.options.port === 465)!.options.secure, true);
        assert.equal(created.find((x) => x.options.port === 587)!.options.requireTLS, true);
        // Losers are closed, the winner is not
        for (const x of created) {
            assert.equal(x.close.mock.callCount(), x === t ? 0 : 1, `port ${x.options.port}`);
        }
    });

    it('caches the transport per lower-cased domain', async () => {
        mock.method(dnsp, 'resolve', async () => [{ exchange: 'mx.example.com', priority: 1 }] as any);
        fakeTransports(() => 0);
        const s = sender({ hostname: 'config.example.com' });
        const p1 = s.getTransport('example.com');
        const p2 = s.getTransport('EXAMPLE.com');
        assert.deepEqual([...s.transportCache.keys()], ['example.com']);
        const t: any = await p1;
        assert.equal(await p2, t);
        assert.equal(t.options.name, 'config.example.com', 'falls back to config.hostname');
        assert.equal(await s.getTransport('example.com'), t);
    });

    it('falls back to the next MX when all ports of the first fail', async () => {
        mock.method(dnsp, 'resolve', async () => [
            { exchange: 'bad.example.com', priority: 1 },
            { exchange: 'good.example.com', priority: 2 },
        ] as any);
        fakeTransports((host, port) => (host === 'good.example.com' && port === 25 ? 0 : undefined));
        const s = sender();
        const t: any = await s.getTransport('example.com');
        assert.equal(t.options.host, 'good.example.com');
        assert.equal(t.options.port, 25);
    });

    it('closes and forgets the transport when it becomes idle', async () => {
        mock.method(dnsp, 'resolve', async () => [{ exchange: 'mx.example.com', priority: 1 }] as any);
        fakeTransports((_h, port) => (port === 25 ? 0 : undefined));
        const s = sender();
        const t: any = await s.getTransport('example.com');
        await flush();
        t.emit('idle');
        await flush();
        assert.equal(t.close.mock.callCount(), 1);
        assert.equal(s.transportCache.has('example.com'), false);
        assert.match(s.logger.warn.mock.calls[0].arguments[0], /Closing transport due to idle/);
    });

    it('rejects with all collected errors when nothing works', async () => {
        mock.method(dnsp, 'resolve', async () => [{ exchange: 'mx.example.com', priority: 1 }] as any);
        const created = fakeTransports(() => undefined);
        const s = sender();
        const { r } = await capturingUnhandled(async () => s.getTransport('example.com').then(
            () => assert.fail('should reject'), (err) => err,
        ));
        assert.match(r.message, /Cannot create transport for example.com: Error: refused/);
        assert.equal(r.errors.length, 4);
        assert.equal(r.cause, r.errors[3]);
        for (const x of created) {
            assert.equal(x.close.mock.callCount(), 1);
        }
    });

    it('rejects when the MX lookup fails', async () => {
        mock.method(dnsp, 'resolve', async () => {
            throw Object.assign(new Error('queryMx ENOTFOUND nowhere.invalid'), { code: 'ENOTFOUND' });
        });
        const s = sender();
        const { r } = await capturingUnhandled(async () => s.getTransport('nowhere.invalid').then(
            () => assert.fail('should reject'), (err) => err,
        ));
        assert.match(r.message, /ENOTFOUND/);
        assert.equal(r.cause.code, 'ENOTFOUND');
    });

    it('does not cause an unhandled rejection when no transport can be created', async () => {
            mock.method(dnsp, 'resolve', async () => {
                throw new Error('ENOTFOUND');
            });
            const s = sender();
            const { captured } = await capturingUnhandled(async () => s.getTransport('nowhere.invalid').catch(() => undefined));
            assert.equal(captured.length, 0);
        });

    it('retries a domain after a failed lookup', async () => {
            let fail = true;
            mock.method(dnsp, 'resolve', async () => {
                if (fail) {
                    throw new Error('temporary failure');
                }

                return [{ exchange: 'mx.example.com', priority: 1 }] as any;
            });
            fakeTransports(() => 0);
            const s = sender();
            await capturingUnhandled(async () => s.getTransport('example.com').catch(() => undefined));
            fail = false;
            const { r } = await capturingUnhandled(async () => s.getTransport('example.com').catch((err) => err));
            assert.ok(!(r instanceof Error), 'second attempt should succeed');
        });
});

after(() => {
    mock.restoreAll();
});
