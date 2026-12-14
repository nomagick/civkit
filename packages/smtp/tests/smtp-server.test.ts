import { describe, it, mock, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { KeyObject, webcrypto } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net, { AddressInfo } from 'node:net';

import nodemailer, { type Transporter } from 'nodemailer';
import type { SMTPServer, SMTPServerOptions, SMTPServerSession } from 'smtp-server';
import { AbstractSMTPServerService, AbstractSMTPSenderService, Mail, SMTPConfig } from '@civkit/smtp';
import { AbstractX509Manager, CertificateFile, x509 } from '@civkit/x509';
import { AbstractTempFileManger } from '@civkit/fs/temp';

const EC_ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = mock.fn(() => logger);

    return logger;
}

async function makeCA() {
    const keys = await webcrypto.subtle.generateKey(EC_ALG, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: '01', name: 'CN=SMTP Test CA', keys, signingAlgorithm: EC_ALG,
        notBefore: new Date(Date.now() - 86400000), notAfter: new Date(Date.now() + 86400000),
        extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
    });

    return { cert, keys };
}

async function makeLeaf(ca: Awaited<ReturnType<typeof makeCA>>, dnsName: string) {
    const keys = await webcrypto.subtle.generateKey(EC_ALG, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
    const cert = await x509.X509CertificateGenerator.create({
        serialNumber: '02', subject: `CN=${dnsName}`, issuer: ca.cert.subject,
        publicKey: keys.publicKey, signingKey: ca.keys.privateKey, signingAlgorithm: EC_ALG,
        notBefore: new Date(Date.now() - 86400000), notAfter: new Date(Date.now() + 86400000),
        extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: dnsName }])],
    });

    return {
        certPem: cert.toString('pem'),
        keyPem: KeyObject.from(keys.privateKey).export({ type: 'pkcs8', format: 'pem' }) as string,
    };
}

class X509 extends AbstractX509Manager {
    logger = makeLogger();
    constructor(public certificateInput: CertificateFile[]) {
        super();
    }
    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class TmpFiles extends AbstractTempFileManger {
    constructor(public rootDir: string) {
        super();
    }
    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class SMTPReceiver extends AbstractSMTPServerService {
    logger = makeLogger();
    blockedRcpt = new Set<string>();
    fromError?: Error;

    constructor(public x509: X509, public tmpFileManager: TmpFiles, public config: SMTPConfig) {
        super(x509, tmpFileManager);
    }

    override async validateFrom(address: string, session: SMTPServerSession, args: { [k: string]: string; }) {
        if (this.fromError) {
            throw this.fromError;
        }

        return super.validateFrom(address, session, args);
    }

    override async validateRCPTTo(address: string, session: SMTPServerSession, args: { [k: string]: string; }) {
        if (this.blockedRcpt.has(address)) {
            return false;
        }

        return super.validateRCPTTo(address, session, args);
    }
}

let tmpRoot: string;
let caPem: string;
let x509Mgr: X509;
let tmpFiles: TmpFiles;
const transports: Transporter[] = [];

function portOf(server: SMTPServer) {
    return ((server as any).server.address() as AddressInfo).port;
}

function client(port: number, extra: Record<string, any> = {}) {
    const t = nodemailer.createTransport({
        host: '127.0.0.1', port, secure: false, ignoreTLS: true, name: 'client.example',
        connectionTimeout: 2000, greetingTimeout: 2000, socketTimeout: 2000,
        ...extra,
    } as any);
    transports.push(t);

    return t;
}

async function makeReceiver(config: SMTPConfig = {}) {
    const svc = new SMTPReceiver(x509Mgr, tmpFiles, config);
    await svc.serviceReady();

    return svc;
}

before(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'civkit-smtp-server-test-'));
    const ca = await makeCA();
    caPem = ca.cert.toString('pem');
    const leaf = await makeLeaf(ca, 'localhost');
    x509Mgr = new X509([{ name: 'localhost', cert: leaf.certPem, key: leaf.keyPem }]);
    tmpFiles = new TmpFiles(path.join(tmpRoot, 'tmp'));
});

afterEach(() => {
    for (const t of transports.splice(0)) {
        t.close();
    }
});

after(async () => {
    await tmpFiles.standDown();
    await fsp.rm(tmpRoot, { recursive: true, force: true });
});

describe('AbstractSMTPServerService', () => {
    it('becomes ready after its dependencies', async () => {
        const svc = await makeReceiver();
        assert.equal(svc.serviceStatus, 'ready');
        assert.equal(x509Mgr.serviceStatus, 'ready');
        assert.equal(tmpFiles.serviceStatus, 'ready');
    });

    it('receives a mail and emits it with envelope, session and body file', async () => {
        const svc = await makeReceiver();
        const server = await svc.createServer(0);
        try {
            assert.equal(svc.servers.get(0), server);
            const port = portOf(server);
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            const info = await client(port).sendMail({
                from: 'sender@example.com',
                to: ['a@example.org', 'b@example.net'],
                subject: 'Hello there',
                text: 'Body text 12345',
            });
            assert.deepEqual(info.accepted, ['a@example.org', 'b@example.net']);

            const [mail] = await mailEvent as [Mail];
            assert.equal(mail.from, 'sender@example.com');
            assert.deepEqual(mail.to, ['a@example.org', 'b@example.net']);
            assert.equal(mail.context.hostNameAppearsAs, 'client.example');
            assert.equal(mail.context.envelope.mailFrom && mail.context.envelope.mailFrom.address, 'sender@example.com');
            const filePath = await mail.body.filePath;
            assert.ok(filePath.startsWith(tmpFiles.rootDir));
            const raw = await fsp.readFile(filePath, 'utf-8');
            assert.match(raw, /Subject: Hello there/);
            assert.match(raw, /Body text 12345/);
        } finally {
            await svc.closeServer(0);
        }
        assert.equal(svc.servers.size, 0, 'closed server is unregistered');
    });

    it('does not offer a usable STARTTLS when no certificate matches the hostname', async () => {
        const svc = await makeReceiver({ hostname: 'nomatch.example.com' });
        const server = await svc.createServer(0);
        const onMail = mock.fn();
        svc.on('mail', onMail);
        try {
            const port = portOf(server);
            // The EHLO response does not advertise STARTTLS
            const ehlo = await new Promise<string>((resolve, reject) => {
                const sock = net.connect(port, '127.0.0.1');
                let buf = '';
                sock.setEncoding('utf-8');
                sock.on('data', (d) => {
                    buf += d;
                    if (/^220 /m.test(buf) && !buf.includes('EHLO-SENT')) {
                        buf += 'EHLO-SENT';
                        sock.write('EHLO tester\r\n');
                    } else if (/^250 /m.test(buf)) {
                        sock.end('QUIT\r\n');
                        resolve(buf);
                    }
                });
                sock.on('error', reject);
                sock.on('close', () => reject(new Error(`connection closed before EHLO completed: ${buf}`)));
                sock.setTimeout(10_000, () => sock.destroy(new Error('EHLO timed out')));
            });
            assert.match(ehlo, /250-/);
            assert.ok(!/STARTTLS/.test(ehlo), ehlo);
            await assert.rejects(client(port, { ignoreTLS: false, requireTLS: true, tls: { ca: caPem } }).sendMail({
                from: 'a@example.com', to: 'b@example.com', text: 'x',
            }));
            assert.equal(onMail.mock.callCount(), 0);
        } finally {
            await svc.closeServer(0);
        }
    });

    it('offers STARTTLS with the certificate matching config.hostname', async () => {
        const svc = await makeReceiver({ hostname: 'localhost' });
        const server = await svc.createServer(0);
        try {
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            const info = await client(portOf(server), {
                ignoreTLS: false, requireTLS: true, tls: { ca: caPem, servername: 'localhost' },
            }).sendMail({ from: 'a@example.com', to: 'b@example.com', text: 'secure' });
            assert.deepEqual(info.accepted, ['b@example.com']);
            const [mail] = await mailEvent as [Mail];
            assert.equal(mail.context.secure, true);
        } finally {
            await svc.closeServer(0);
        }
    });

    it('rejects recipients refused by validateRCPTTo()', async () => {
        const svc = await makeReceiver();
        svc.blockedRcpt.add('blocked@example.com');
        const server = await svc.createServer(0);
        try {
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            const info = await client(portOf(server)).sendMail({
                from: 'a@example.com', to: ['ok@example.com', 'blocked@example.com'], text: 'x',
            });
            assert.deepEqual(info.accepted, ['ok@example.com']);
            assert.deepEqual(info.rejected, ['blocked@example.com']);
            const [mail] = await mailEvent as [Mail];
            assert.deepEqual(mail.to, ['ok@example.com']);
            await mail.body.filePath;

            await assert.rejects(client(portOf(server)).sendMail({
                from: 'a@example.com', to: 'blocked@example.com', text: 'x',
            }), (err: any) => err.responseCode >= 500 && /Rejected/.test(err.message));
        } finally {
            await svc.closeServer(0);
        }
    });

    it('rejects the sender when validateFrom() throws', async () => {
        const svc = await makeReceiver();
        svc.fromError = new Error('Sender not welcome');
        const server = await svc.createServer(0);
        const onMail = mock.fn();
        svc.on('mail', onMail);
        try {
            await assert.rejects(client(portOf(server)).sendMail({
                from: 'spam@example.com', to: 'b@example.com', text: 'x',
            }), /Sender not welcome/);
            assert.equal(onMail.mock.callCount(), 0);
        } finally {
            await svc.closeServer(0);
        }
    });

    it('accepts any credentials, using the client hostname as user', async () => {
        const svc = await makeReceiver();
        const server = await svc.createServer(0);
        try {
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            await client(portOf(server), { auth: { user: 'someone', pass: 'wrong' } }).sendMail({
                from: 'a@example.com', to: 'b@example.com', text: 'x',
            });
            const [mail] = await mailEvent as [Mail];
            assert.equal(mail.context.user, 'client.example');
            await mail.body.filePath;
        } finally {
            await svc.closeServer(0);
        }
    });

    it('lets createServer() options override the defaults', async () => {
        const svc = await makeReceiver();
        const server = await svc.createServer(0, { authOptional: false } as SMTPServerOptions);
        try {
            await assert.rejects(client(portOf(server)).sendMail({
                from: 'a@example.com', to: 'b@example.com', text: 'x',
            }), (err: any) => err.responseCode === 530);
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            await client(portOf(server), { auth: { user: 'u', pass: 'p' } }).sendMail({
                from: 'a@example.com', to: 'b@example.com', text: 'x',
            });
            const [mail] = await mailEvent as [Mail];
            await mail.body.filePath;
        } finally {
            await svc.closeServer(0);
        }
    });

    it('uses a child logger in debug mode', async () => {
        const svc = await makeReceiver({ debug: true });
        await svc.createServer(0);
        try {
            assert.equal(svc.logger.child.mock.callCount(), 1);
            assert.deepEqual(svc.logger.child.mock.calls[0].arguments[0], { service: 'SMTPReceiver smtp-srv:0' });
        } finally {
            await svc.closeServer(0);
        }
    });

    it('closeServer() on an unknown port is a no-op; closeAll() closes everything', async () => {
        const svc = await makeReceiver();
        assert.equal(svc.closeServer(12345), undefined);
        const s1 = await svc.createServer(0);
        const closed = once(s1, 'close', { signal: AbortSignal.timeout(10_000) });
        await svc.closeAll();
        await closed;
        assert.equal(svc.servers.size, 0);
    });

    it('delivers mail sent by AbstractSMTPSenderService through it (end to end)', async () => {
        const svc = await makeReceiver({ hostname: 'localhost' });
        const server = await svc.createServer(0);
        class Sender extends AbstractSMTPSenderService {
            logger = makeLogger();
            config: SMTPConfig = {
                from: 'Robot <robot@example.com>',
                mta: { host: '127.0.0.1', port: portOf(server), startTls: true, tls: { ca: caPem, servername: 'localhost' } },
            };
        }
        const sender = new Sender();
        try {
            await sender.serviceReady();
            await sender.useTA(sender.config.mta);
            const mailEvent = once(svc, 'mail', { signal: AbortSignal.timeout(10_000) });
            const info: any = await sender.sendMail({ to: 'user@example.org', subject: 'E2E', text: 'end to end' });
            assert.deepEqual(info.accepted, ['user@example.org']);
            const [mail] = await mailEvent as [Mail];
            assert.equal(mail.from, 'robot@example.com');
            assert.equal(mail.context.secure, true);
            const raw = await fsp.readFile(await mail.body.filePath, 'utf-8');
            assert.match(raw, /Subject: E2E/);
        } finally {
            sender.TATransport?.close();
            await svc.closeServer(0);
        }
    });
});
