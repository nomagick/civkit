import { describe, it, mock, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto, { KeyObject, webcrypto } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

import {
    AbstractX509Manager, AbstractX509CertificateAuthority, CertificateFile, Certificate,
    parsePEM, recoverPEM, x509,
} from '@civkit/x509';

const subtle = webcrypto.subtle;
const EC_ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const DAY = 24 * 3600 * 1000;

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = () => logger;

    return logger;
}

interface Issued {
    cert: x509.X509Certificate;
    keys: webcrypto.CryptoKeyPair;
    certPem: string;
    keyPem: string;
}

function keyToPem(key: webcrypto.CryptoKey) {
    return KeyObject.from(key).export({ type: 'pkcs8', format: 'pem' }) as string;
}

let serial = 1;
async function issue(opts: {
    subject: string;
    issuer?: Issued;
    ca?: boolean;
    sans?: Array<{ type: 'dns' | 'ip'; value: string; }>;
    eku?: string[];
    notBefore?: Date;
    notAfter?: Date;
}): Promise<Issued> {
    const keys = await subtle.generateKey(EC_ALG, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
    const extensions: x509.Extension[] = [
        new x509.BasicConstraintsExtension(Boolean(opts.ca), undefined, true),
    ];
    if (opts.sans) {
        extensions.push(new x509.SubjectAlternativeNameExtension(opts.sans));
    }
    if (opts.eku) {
        extensions.push(new x509.ExtendedKeyUsageExtension(opts.eku));
    }
    const notBefore = opts.notBefore || new Date(Date.now() - DAY);
    const notAfter = opts.notAfter || new Date(Date.now() + 30 * DAY);
    let cert: x509.X509Certificate;
    if (opts.issuer) {
        cert = await x509.X509CertificateGenerator.create({
            serialNumber: (serial++).toString(16).padStart(2, '0'),
            subject: opts.subject,
            issuer: opts.issuer.cert.subject,
            notBefore, notAfter,
            publicKey: keys.publicKey,
            signingKey: opts.issuer.keys.privateKey,
            signingAlgorithm: EC_ALG,
            extensions,
        });
    } else {
        cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: (serial++).toString(16).padStart(2, '0'),
            name: opts.subject,
            notBefore, notAfter,
            keys,
            signingAlgorithm: EC_ALG,
            extensions,
        });
    }

    return { cert, keys, certPem: cert.toString('pem'), keyPem: keyToPem(keys.privateKey) };
}

class Manager extends AbstractX509Manager {
    logger = makeLogger();
    certificateInput: CertificateFile[] = [];

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class CA extends AbstractX509CertificateAuthority {
    logger = makeLogger();
    certificateInput: CertificateFile[] = [];

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

async function load<T extends Manager | CA>(m: T, input: CertificateFile[]) {
    m.certificateInput = input;
    await m.serviceReady();

    return m;
}

let tmpRoot: string;
let rootCA: Issued;
let site: Issued;
let wildcard: Issued;
let ipCert: Issued;
let expired: Issued;
let future: Issued;

before(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'civkit-x509-test-'));
    rootCA = await issue({ subject: 'CN=Test Root CA, O=civkit', ca: true });
    site = await issue({
        subject: 'CN=site.example.com', issuer: rootCA,
        sans: [{ type: 'dns', value: 'site.example.com' }, { type: 'dns', value: 'alt.example.com' }],
        eku: ['1.3.6.1.5.5.7.3.1'],
    });
    wildcard = await issue({ subject: 'CN=*.wild.example.com', issuer: rootCA, sans: [{ type: 'dns', value: '*.wild.example.com' }] });
    ipCert = await issue({ subject: 'CN=ip-cert', sans: [{ type: 'ip', value: '127.0.0.1' }] });
    expired = await issue({
        subject: 'CN=expired.example.com',
        notBefore: new Date(Date.now() - 10 * DAY), notAfter: new Date(Date.now() - DAY),
    });
    future = await issue({
        subject: 'CN=future.example.com',
        notBefore: new Date(Date.now() + DAY), notAfter: new Date(Date.now() + 10 * DAY),
    });
});

after(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
});

afterEach(() => {
    mock.timers.reset();
});

describe('parsePEM / recoverPEM', () => {
    it('parses every PEM section in a text', () => {
        const text = `junk before\n${site.certPem}\nmiddle\n${site.keyPem}\n${rootCA.certPem}`;
        const sections = parsePEM(text);
        assert.deepEqual(sections.map((x) => x.section), ['CERTIFICATE', 'PRIVATE KEY', 'CERTIFICATE']);
        assert.ok(!sections[0].content.includes('-----'));
    });

    it('returns an empty list when there is no PEM content', () => {
        assert.deepEqual(parsePEM('nothing to see'), []);
        assert.deepEqual(parsePEM(''), []);
    });

    it('does not match mismatched BEGIN/END sections', () => {
        assert.deepEqual(parsePEM('-----BEGIN CERTIFICATE-----\nAAAA\n-----END PRIVATE KEY-----'), []);
    });

    it('recoverPEM() rebuilds a section (upper-casing its name) that parses back the same', () => {
        const [s] = parsePEM(site.certPem);
        const rebuilt = recoverPEM('certificate', s.content);
        assert.ok(rebuilt.startsWith('-----BEGIN CERTIFICATE-----\n'));
        assert.ok(rebuilt.endsWith('\n-----END CERTIFICATE-----'));
        assert.equal(new crypto.X509Certificate(rebuilt).fingerprint256, new crypto.X509Certificate(site.certPem).fingerprint256);
        const reparsed = parsePEM(rebuilt);
        assert.equal(reparsed.length, 1);
        assert.equal(reparsed[0].section, 'CERTIFICATE');
        assert.equal(reparsed[0].content, s.content);
    });

    it('re-exports @peculiar/x509 as x509', () => {
        assert.equal(typeof x509.X509Certificate, 'function');
        assert.equal(typeof x509.X509CertificateGenerator.create, 'function');
    });
});

describe('AbstractX509Manager: loading', () => {
    it('init() requires certificateInput', async () => {
        const m = new Manager();
        (m as any).certificateInput = undefined;
        await assert.rejects(m.serviceReady(), /certificateInput is required/);
    });

    it('loads certificates and keys from PEM strings', async () => {
        const m = await load(new Manager(), [{ cert: site.certPem, key: site.keyPem }]);
        assert.equal(m.certificates.length, 1);
        const c = m.certificates[0];
        assert.equal(c.name, 'CN=site.example.com', 'name defaults to the subject');
        assert.ok(c.cert instanceof crypto.X509Certificate);
        assert.equal(c.certRaw, site.certPem);
        assert.equal(c.keyRaw, site.keyPem);
        assert.ok(c.key instanceof KeyObject);
        assert.equal(c.key!.type, 'private');
        assert.equal(c.x5t, crypto.createHash('sha1').update(c.cert.raw).digest('base64url'));
        assert.equal(c['x5t#S256'], crypto.createHash('sha256').update(c.cert.raw).digest('base64url'));
    });

    it('honours an explicit name', async () => {
        const m = await load(new Manager(), [{ name: 'my-site', cert: site.certPem, key: site.keyPem }]);
        assert.equal(m.certificates[0].name, 'my-site');
    });

    it('loads certificates and keys from .pem/.crt/.key file paths, naming them after the cert file', async () => {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'files-'));
        await fsp.writeFile(path.join(dir, 'site.crt'), site.certPem);
        await fsp.writeFile(path.join(dir, 'site.key'), site.keyPem);
        await fsp.writeFile(path.join(dir, 'ca.pem'), rootCA.certPem);
        const m = await load(new Manager(), [
            { cert: path.join(dir, 'site.crt'), key: path.join(dir, 'site.key') },
            { cert: path.join(dir, 'ca.pem'), key: '' },
        ]);
        assert.deepEqual(m.certificates.map((x) => x.name), ['site.crt', 'ca.pem']);
        assert.ok(Buffer.isBuffer(m.certificates[0].certRaw));
        assert.ok(m.certificates[0].key);
        assert.equal(m.certificates[1].key, undefined);
    });

    it('loads an encrypted key with its passphrase', async () => {
        const encrypted = KeyObject.from(site.keys.privateKey).export({
            type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'secret',
        }) as string;
        const m = await load(new Manager(), [{ cert: site.certPem, key: encrypted, passphrase: 'secret' }]);
        assert.ok(m.certificates[0].key);
    });

    it('drops a key that does not match its certificate, logging an error', async () => {
        const m = await load(new Manager(), [{ name: 'bad', cert: site.certPem, key: rootCA.keyPem }]);
        assert.equal(m.certificates.length, 1);
        assert.equal(m.certificates[0].key, undefined);
        assert.equal(m.certificates[0].keyRaw, undefined);
        assert.equal(m.logger.error.mock.calls[0].arguments[0], 'Invalid key for certificate bad');
    });

    it('warns about a certificate without a key', async () => {
        const m = await load(new Manager(), [{ cert: rootCA.certPem, key: '' }]);
        assert.equal(m.certificates[0].key, undefined);
        assert.match(m.logger.warn.mock.calls[0].arguments[0], /No key for certificate CN=Test Root CA/);
    });

    it('skips (and logs) entries that fail to load', async () => {
        const m = await load(new Manager(), [
            { name: 'garbage', cert: 'not a certificate', key: '' },
            { cert: site.certPem, key: 'not a key' },
            { cert: rootCA.certPem, key: rootCA.keyPem },
        ]);
        assert.equal(m.certificates.length, 1);
        assert.equal(m.certificates[0].name, 'CN=Test Root CA\nO=civkit');
        const logged = m.logger.error.mock.calls.map((c: any) => c.arguments[0]);
        assert.ok(logged.includes('Failed to load certificate(garbage)'));
        assert.ok(logged.includes('Failed to load certificate(CN=site.example.com)'));
    });

    it('rejects when a referenced file does not exist', async () => {
        const m = new Manager();
        m.certificateInput = [{ cert: path.join(tmpRoot, 'missing.pem'), key: '' }];
        await assert.rejects(m.serviceReady(), { code: 'ENOENT' });
    });
});

describe('AbstractX509Manager: lookups', () => {
    let m: Manager;
    before(async () => {
        m = await load(new Manager(), [
            { name: 'site', cert: site.certPem, key: site.keyPem },
            { name: 'ca', cert: rootCA.certPem, key: '' },
            { name: 'wild', cert: wildcard.certPem, key: wildcard.keyPem },
            { name: 'ip', cert: ipCert.certPem, key: ipCert.keyPem },
            { name: 'expired', cert: expired.certPem, key: expired.keyPem },
            { name: 'future', cert: future.certPem, key: future.keyPem },
        ]);
    });

    it('filterValidCertificates() excludes expired and not-yet-valid certificates', () => {
        assert.deepEqual(m.filterValidCertificates().map((x) => x.name), ['site', 'ca', 'wild', 'ip']);
    });

    it('getCertificateForDataSigning() returns the first valid certificate with a key', () => {
        assert.equal(m.getCertificateForDataSigning()?.name, 'site');
    });

    it('getCertificateByName() requires a key by default', () => {
        assert.equal(m.getCertificateByName('site')?.name, 'site');
        assert.equal(m.getCertificateByName('ca'), undefined);
        assert.equal(m.getCertificateByName('ca', false)?.name, 'ca');
        assert.equal(m.getCertificateByName('expired'), undefined);
        assert.equal(m.getCertificateByName('nope', false), undefined);
    });

    it('getCertificates() matches subject, SAN and extended key usage claims', () => {
        assert.equal(m.getCertificates().length, 4);
        assert.deepEqual(m.getCertificates('CN=site.example.com').map((x) => x.name), ['site']);
        assert.deepEqual(m.getCertificates('O=civkit').map((x) => x.name), ['ca']);
        assert.deepEqual(m.getCertificates('DNS:alt.example.com').map((x) => x.name), ['site']);
        assert.deepEqual(m.getCertificates('1.3.6.1.5.5.7.3.1').map((x) => x.name), ['site']);
        assert.deepEqual(m.getCertificates('DNS:nope', 'CN=ip-cert').map((x) => x.name), ['ip']);
        assert.deepEqual(m.getCertificates('CN=expired.example.com'), []);
    });

    it('getCertificatesByHostname() matches exact, wildcard and IP hostnames', () => {
        assert.deepEqual(m.getCertificatesByHostname('site.example.com').map((x) => x.name), ['site']);
        assert.deepEqual(m.getCertificatesByHostname('alt.example.com').map((x) => x.name), ['site']);
        assert.deepEqual(m.getCertificatesByHostname('foo.wild.example.com').map((x) => x.name), ['wild']);
        assert.deepEqual(m.getCertificatesByHostname('a.b.wild.example.com'), []);
        assert.deepEqual(m.getCertificatesByHostname('127.0.0.1').map((x) => x.name), ['ip']);
        assert.deepEqual(m.getCertificatesByHostname('unknown.example.com'), []);
    });

    it('getCertificatesByHostname() can return certificates without key', async () => {
        const noKey = await load(new Manager(), [{ name: 'site', cert: site.certPem, key: '' }]);
        assert.deepEqual(noKey.getCertificatesByHostname('site.example.com'), []);
        assert.deepEqual(noKey.getCertificatesByHostname('site.example.com', false).map((x) => x.name), ['site']);
    });

    it('dumpBundle() concatenates unique PEM certificates matching the claims', async () => {
        const bundleMgr = await load(new Manager(), [
            { name: 'a', cert: `${site.certPem}\n${rootCA.certPem}`, key: site.keyPem },
            { name: 'b', cert: rootCA.certPem, key: '' },
        ]);
        const bundle = bundleMgr.dumpBundle();
        const sections = parsePEM(bundle);
        assert.equal(sections.length, 2, 'root CA is deduplicated');
        const fps = sections.map((x) => new crypto.X509Certificate(recoverPEM(x.section, x.content)).fingerprint256);
        assert.deepEqual(fps, [
            new crypto.X509Certificate(site.certPem).fingerprint256,
            new crypto.X509Certificate(rootCA.certPem).fingerprint256,
        ]);
        assert.equal(parsePEM(bundleMgr.dumpBundle('O=civkit')).length, 1);
        assert.equal(bundleMgr.dumpBundle('CN=nothing'), '');
    });

    it('dumpBundle() includes certificates loaded from files', async () => {
            const dir = await fsp.mkdtemp(path.join(tmpRoot, 'bundle-'));
            await fsp.writeFile(path.join(dir, 'site.pem'), site.certPem);
            const fileMgr = await load(new Manager(), [{ cert: path.join(dir, 'site.pem'), key: '' }]);
            assert.equal(parsePEM(fileMgr.dumpBundle()).length, 1);
        });

    it('dumpBundle() includes DER certificates loaded from files', async () => {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'bundle-der-'));
        const der = new crypto.X509Certificate(site.certPem).raw;
        await fsp.writeFile(path.join(dir, 'site.crt'), der);
        const fileMgr = await load(new Manager(), [{ cert: path.join(dir, 'site.crt'), key: '' }]);
        const sections = parsePEM(fileMgr.dumpBundle());
        assert.equal(sections.length, 1);
        assert.equal(new crypto.X509Certificate(recoverPEM(sections[0].section, sections[0].content)).fingerprint256,
            new crypto.X509Certificate(site.certPem).fingerprint256);
    });
});

describe('AbstractX509Manager: discovery', () => {
    let discoverRoot: string;
    before(async () => {
        discoverRoot = await fsp.mkdtemp(path.join(tmpRoot, 'discover-'));
        const siteDir = path.join(discoverRoot, 'site');
        await fsp.mkdir(siteDir);
        await fsp.writeFile(path.join(siteDir, 'fullchain.pem'), `${site.certPem}\n${rootCA.certPem}\n`);
        await fsp.writeFile(path.join(siteDir, 'privkey.pem'), site.keyPem);
        await fsp.writeFile(path.join(siteDir, 'README.txt'), 'ignored');

        const multiDir = path.join(discoverRoot, 'multi');
        await fsp.mkdir(multiDir);
        await fsp.writeFile(path.join(multiDir, 'a.crt'), wildcard.certPem);
        await fsp.writeFile(path.join(multiDir, 'b.cert'), ipCert.certPem);
        await fsp.writeFile(path.join(multiDir, 'keys.key'), `${wildcard.keyPem}\n${ipCert.keyPem}`);
        await fsp.writeFile(path.join(multiDir, 'root.ca'), rootCA.certPem);

        // A symlinked directory is followed
        await fsp.symlink(siteDir, path.join(discoverRoot, 'linked'));
        // Root dir itself is searched too
        await fsp.writeFile(path.join(discoverRoot, 'top.pem'), `${expired.certPem}\n${expired.keyPem}`);
    });

    it('discovers leaf certificates with their chain and matching key, per directory', async () => {
        const m = new Manager();
        const discovery = mock.fn();
        m.on('discovery', discovery);
        const found = await m.discoverCertificates(discoverRoot);
        const byName = new Map(found.map((x) => [x.name!, x] as const));

        const rootName = path.basename(discoverRoot);
        const names = [...byName.keys()];
        assert.equal(found.length, 5, names.join(','));
        assert.ok(byName.has('site'));
        assert.ok(byName.has('linked'));
        assert.ok(byName.has(rootName));
        assert.equal(names.filter((x) => x.startsWith('multi-')).length, 2, 'multiple leaves get fingerprint suffixes');

        const siteEntry = byName.get('site')!;
        const chain = parsePEM(siteEntry.cert);
        assert.equal(chain.length, 2, 'leaf + issuer');
        assert.equal(new crypto.X509Certificate(recoverPEM('CERTIFICATE', chain[0].content)).subject, 'CN=site.example.com');
        assert.equal(new crypto.X509Certificate(recoverPEM('CERTIFICATE', chain[1].content)).subject, 'CN=Test Root CA\nO=civkit');
        assert.ok(new crypto.X509Certificate(siteEntry.cert).checkPrivateKey(crypto.createPrivateKey(siteEntry.key)));
        assert.equal(siteEntry.fingerprint, new crypto.X509Certificate(site.certPem).fingerprint);

        for (const x of found.filter((x) => x.name!.startsWith('multi-'))) {
            assert.ok(x.name!.endsWith(x.fingerprint!.slice(-5)));
            assert.ok(new crypto.X509Certificate(x.cert).checkPrivateKey(crypto.createPrivateKey(x.key)));
        }

        assert.equal(discovery.mock.callCount(), 1);
        assert.equal(discovery.mock.calls[0].arguments[0], found);

        // The discovered entries can be loaded by the manager
        const loaded = await load(new Manager(), found.filter((x) => x.name === 'site'));
        assert.equal(loaded.getCertificatesByHostname('site.example.com').length, 1);
    });

    it('leaves the key undefined when no key matches', async () => {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'nokey-'));
        await fsp.mkdir(path.join(dir, 'x'));
        await fsp.writeFile(path.join(dir, 'x', 'cert.pem'), site.certPem);
        await fsp.writeFile(path.join(dir, 'x', 'key.pem'), rootCA.keyPem);
        const found = await new Manager().discoverCertificates(dir);
        assert.equal(found.length, 1);
        assert.equal(found[0].key, undefined);
    });

    it('supports "withCA" and "onlyCA" modes', async () => {
        const m = new Manager();
        const withCA = await m.discoverCertificates(path.join(discoverRoot, 'site'), 'withCA');
        // the directory itself has no subdirectories; it is searched as root
        assert.equal(withCA.length, 2);
        const onlyCA = await m.discoverCertificates(path.join(discoverRoot, 'site'), 'onlyCA');
        assert.equal(onlyCA.length, 1);
        assert.equal(new crypto.X509Certificate(onlyCA[0].cert).subject, 'CN=Test Root CA\nO=civkit');
        assert.equal(onlyCA[0].key, undefined);
    });

    it('returns [] for an empty path or a missing directory (with a warning)', async () => {
        const m = new Manager();
        assert.deepEqual(await m.discoverCertificates(''), []);
        assert.deepEqual(await m.discoverCertificates(path.join(tmpRoot, 'does-not-exist')), []);
        assert.match(m.logger.warn.mock.calls[0].arguments[0], /Failed to discover from directory/);
    });
});

describe('AbstractX509Manager: watching', () => {
    // Waits without timers (setTimeout is mocked in some of these tests).
    function settle(ms: number) {
        return new Promise<void>((resolve) => {
            const end = performance.now() + ms;
            const loop = () => (performance.now() >= end ? resolve() : setImmediate(loop));
            loop();
        });
    }

    /**
     * Repeats `poke` until `done()`, failing after `ms` (measured without timers, which some tests mock).
     * fs.watch can miss changes made right after it starts, or under load, so one attempt is not enough.
     */
    async function until(done: () => boolean, poke: () => Promise<unknown>, what: string, ms = 10_000) {
        const end = performance.now() + ms;
        while (!done()) {
            if (performance.now() > end) {
                assert.fail(`timed out waiting for ${what}`);
            }
            await poke();
            const next = performance.now() + 200;
            await new Promise<void>((resolve) => {
                const loop = () => (done() || performance.now() >= next ? resolve() : setImmediate(loop));
                loop();
            });
        }
    }

    async function makeWatchRoot() {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'watch-'));
        await fsp.mkdir(path.join(dir, 'existing'));

        return dir;
    }

    it('rejects for a missing directory and ignores an empty path', async () => {
        const m = new Manager();
        assert.equal(await m.watchForCertificates(''), undefined);
        await assert.rejects(m.watchForCertificates(path.join(tmpRoot, 'nope')), { code: 'ENOENT' });
        assert.match(m.logger.warn.mock.calls[0].arguments[0], /Failed to watch directory/);
    });

    it('watches the root and each subdirectory once; stopWatching() closes them all', async () => {
        const dir = await makeWatchRoot();
        const m = new Manager();
        await m.watchForCertificates(dir);
        assert.deepEqual([...m.dirWatchers.keys()].sort(), [dir, path.join(dir, 'existing')].sort());
        const watchers = [...m.dirWatchers.values()];

        await m.watchForCertificates(dir);
        assert.equal(m.dirWatchers.size, 2, 'second call is a no-op');

        const clear = mock.fn();
        m.on('clear-watchers', clear);
        const closes = watchers.map((w) => once(w, 'close', { signal: AbortSignal.timeout(10_000) }));
        m.stopWatching();
        await Promise.all(closes);
        assert.equal(m.dirWatchers.size, 0);
        assert.equal(clear.mock.callCount(), 1);
    });

    it('emits "update" when a directory with certificates appears in the watched root', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        const dir = await makeWatchRoot();
        const m = new Manager();
        await m.watchForCertificates(dir);
        try {
            let got: [CertificateFile[], string] | undefined;
            m.on('update', (certs: CertificateFile[], where: string) => {
                got ??= [certs, where];
            });
            let n = 0;
            await until(() => !!got, async () => {
                const staging = await fsp.mkdtemp(path.join(tmpRoot, 'staging-'));
                await fsp.writeFile(path.join(staging, 'cert.pem'), site.certPem);
                await fsp.writeFile(path.join(staging, 'key.pem'), site.keyPem);
                await fsp.rename(staging, path.join(dir, `newsite-${n++}`));
            }, '"update"');
            const [certs, where] = got!;
            assert.equal(path.dirname(where), dir);
            assert.equal(certs.length, 1);
            assert.equal(certs[0].name, path.basename(where));
            assert.ok(certs[0].key);
            assert.ok(m.dirWatchers.has(where), 'new directory is watched too');
        } finally {
            m.stopWatching();
        }
    });

    it('re-discovers a watched directory 1s (debounced) after its content changes', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'single-'));
        const m = new Manager();
        const watcher = (m as any).watchSingleDirectory(dir, 'withoutCA') as import('node:fs').FSWatcher;
        assert.equal((m as any).watchSingleDirectory(dir, 'withoutCA'), watcher, 'same watcher is reused');
        try {
            let changed = false;
            watcher.on('change', () => {
                changed = true;
            });
            await until(() => changed, () => fsp.writeFile(path.join(dir, 'cert.pem'), `${site.certPem}\n${site.keyPem}`), 'a change event');
            // fs.watch may report one write as several events; each one restarts the debounce.
            await settle(60);

            const update = mock.fn();
            const discovery = mock.fn();
            m.on('update', update);
            m.on('discovery', discovery);
            mock.timers.tick(999);
            await new Promise((r) => setImmediate(r));
            assert.equal(update.mock.callCount(), 0);

            const updated = once(m, 'update', { signal: AbortSignal.timeout(10_000) });
            mock.timers.tick(1);
            const [certs, where] = await updated;
            assert.equal(where, dir);
            assert.equal(certs.length, 1);
            assert.equal(certs[0].name, path.basename(dir));
            assert.ok(certs[0].key);
            assert.equal(discovery.mock.callCount(), 1);
            assert.equal(discovery.mock.calls[0].arguments[0], certs);
        } finally {
            m.stopWatching();
        }
    });

    it('does not run discovery after stopWatching()', async () => {
            mock.timers.enable({ apis: ['setTimeout'] });
            const dir = await fsp.mkdtemp(path.join(tmpRoot, 'single-'));
            const m = new Manager();
            const watcher = (m as any).watchSingleDirectory(dir, 'withoutCA') as import('node:fs').FSWatcher;
            let changed = false;
            watcher.on('change', () => {
                changed = true;
            });
            await until(() => changed, () => fsp.writeFile(path.join(dir, 'cert.pem'), site.certPem), 'a change event');
            await settle(60);
            m.stopWatching();
            const update = mock.fn();
            m.on('update', update);
            mock.timers.tick(1000);
            await settle(80);
            assert.equal(update.mock.callCount(), 0);
        });
});

describe('AbstractX509CertificateAuthority', () => {
    it('has rsa-2048 and ec-256 key generation profiles', () => {
        const ca = new CA();
        assert.equal(ca.keyGenProfiles['rsa-2048'].name, 'RSASSA-PKCS1-v1_5');
        assert.equal((ca.keyGenProfiles['rsa-2048'] as any).modulusLength, 2048);
        assert.equal(ca.keyGenProfiles['ec-256'].name, 'ECDSA');
        assert.equal((ca.keyGenProfiles['ec-256'] as any).namedCurve, 'P-256');
    });

    it('createSelfSignedCACertificate() creates an RSA CA by default', async () => {
        const ca = new CA();
        const { certificate, keyPair } = await ca.createSelfSignedCACertificate({ name: 'CN=Generated RSA CA' });
        assert.equal(certificate.subject, 'CN=Generated RSA CA');
        assert.equal(certificate.issuer, 'CN=Generated RSA CA');
        assert.equal((keyPair.privateKey.algorithm as any).name, 'RSASSA-PKCS1-v1_5');
        assert.equal(certificate.getExtension(x509.BasicConstraintsExtension)?.ca, true);
        assert.equal(certificate.getExtension(x509.KeyUsagesExtension)?.usages,
            x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign);
        assert.ok(certificate.getExtension(x509.SubjectKeyIdentifierExtension));
        assert.ok(await certificate.verify({ signatureOnly: true }));
        const native = new crypto.X509Certificate(certificate.toString('pem'));
        assert.equal(native.ca, true);
        const lifetime = certificate.notAfter.getTime() - certificate.notBefore.getTime();
        assert.ok(Math.abs(lifetime - 365 * DAY) < 2000, `lifetime ${lifetime}`);
    });

    it('createSelfSignedCACertificate() supports the ec-256 profile and overriding extensions', async () => {
        const ca = new CA();
        const { certificate, keyPair } = await ca.createSelfSignedCACertificate({
            name: 'CN=Generated EC CA',
            extensions: [new x509.BasicConstraintsExtension(true, 0, true)],
        }, 'ec-256');
        assert.equal((keyPair.privateKey.algorithm as any).name, 'ECDSA');
        assert.equal(certificate.getExtension(x509.BasicConstraintsExtension)?.pathLength, 0);
        assert.equal(certificate.extensions.filter((x) => x.type === x509.BasicConstraintsExtension.NAME || x.type === '2.5.29.19').length, 1);
        assert.ok(certificate.getExtension(x509.KeyUsagesExtension));
    });

    it('selectAlgorithm() picks the profile from the key type', async () => {
        const ca = new CA();
        const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey;
        const p256 = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
        const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey;
        const ed = crypto.generateKeyPairSync('ed25519').privateKey;
        assert.equal(ca.selectAlgorithm(rsa), ca.keyGenProfiles['rsa-2048']);
        assert.equal(ca.selectAlgorithm(p256), ca.keyGenProfiles['ec-256']);
        assert.throws(() => ca.selectAlgorithm(p384), /Unsupported key algorithm ec secp384r1/);
        assert.throws(() => ca.selectAlgorithm(ed), /Unsupported key algorithm ed25519/);
    });

    describe('createCertificate()', () => {
        let ca: CA;
        before(async () => {
            const generator = new CA();
            const created = await generator.createSelfSignedCACertificate({ name: 'CN=Issuing CA, O=civkit' }, 'ec-256');
            ca = await load(new CA(), [
                { name: 'issuer', cert: created.certificate.toString('pem'), key: keyToPem(created.keyPair.privateKey) },
                { name: 'leaf', cert: site.certPem, key: site.keyPem },
            ]);
        });

        it('getCACertificateForSigning() finds a CA certificate that has a key', () => {
            assert.equal(ca.getCACertificateForSigning()?.name, 'issuer');
            assert.equal(ca.getCACertificateForSigning('O=civkit')?.name, 'issuer');
            assert.equal(ca.getCACertificateForSigning('CN=site.example.com'), undefined);
        });

        it('issues a certificate signed by the matched CA, with chain', async () => {
            const r = await ca.createCertificate({
                subject: 'CN=issued.example.com',
                extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'issued.example.com' }])],
            }, ['O=civkit']);
            const caCert = new x509.X509Certificate(ca.getCertificateByName('issuer')!.certRaw);
            assert.equal(r.certificate.subject, 'CN=issued.example.com');
            assert.equal(r.certificate.issuer, caCert.subject);
            assert.ok(await r.certificate.verify({ publicKey: caCert.publicKey, signatureOnly: true }));
            assert.equal(r.certificate.getExtension(x509.BasicConstraintsExtension)?.ca, false);
            assert.equal(r.certificate.getExtension(x509.KeyUsagesExtension)?.usages,
                x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation);
            assert.ok(r.certificate.getExtension(x509.SubjectAlternativeNameExtension));
            assert.equal((r.keyPair.privateKey.algorithm as any).name, 'ECDSA', 'algorithm follows the CA key');
            assert.deepEqual(Array.from(r.chain, (x) => x.subject), ['CN=issued.example.com', caCert.subject]);
        });

        it('accepts a Certificate object as CA and an explicit profile', async () => {
            const issuer = ca.getCertificateByName('issuer') as Certificate;
            const r = await ca.createCertificate({ subject: 'CN=explicit' }, issuer, 'ec-256');
            assert.equal(r.certificate.issuer, new x509.X509Certificate(issuer.certRaw).subject);
        });

        it('throws when no CA matches', async () => {
            await assert.rejects(ca.createCertificate({ subject: 'CN=x' }, ['CN=Nobody']), /No CA certificate matched/);
            const empty = await load(new CA(), []);
            await assert.rejects(empty.createCertificate({ subject: 'CN=x' }), /No CA certificate matched/);
        });

        it('dumpCertificate() produces a loadable CertificateFile', async () => {
            const r = await ca.createCertificate({
                subject: 'CN=dumped.example.com',
                extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'dumped.example.com' }])],
            });
            const file = ca.dumpCertificate(r);
            assert.equal(parsePEM(file.cert).length, 2);
            assert.match(file.key, /-----BEGIN PRIVATE KEY-----/);
            const m = await load(new Manager(), [file]);
            const found = m.getCertificatesByHostname('dumped.example.com');
            assert.equal(found.length, 1);
            assert.ok(found[0].key);
        });

        it('issues with an RSA CA as well', async () => {
            const generator = new CA();
            const created = await generator.createSelfSignedCACertificate({ name: 'CN=RSA Issuer' });
            const rsaCA = await load(new CA(), [
                { cert: created.certificate.toString('pem'), key: keyToPem(created.keyPair.privateKey) },
            ]);
            const r = await rsaCA.createCertificate({ subject: 'CN=rsa-leaf' });
            assert.equal((r.keyPair.privateKey.algorithm as any).name, 'RSASSA-PKCS1-v1_5');
            assert.ok(await r.certificate.verify({ publicKey: created.certificate.publicKey, signatureOnly: true }));
        });
    });

    it('discoverCertificates() only returns CA certificates', async () => {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'ca-discover-'));
        await fsp.writeFile(path.join(dir, 'bundle.pem'), `${site.certPem}\n${rootCA.certPem}\n${rootCA.keyPem}`);
        const found = await new CA().discoverCertificates(dir);
        assert.equal(found.length, 1);
        assert.equal(new crypto.X509Certificate(found[0].cert).subject, 'CN=Test Root CA\nO=civkit');
        assert.ok(found[0].key);
    });

    it('watchForCertificates() watches with the onlyCA mode', async () => {
        const dir = await fsp.mkdtemp(path.join(tmpRoot, 'ca-watch-'));
        const ca = new CA();
        const spy = mock.method(AbstractX509Manager.prototype, 'watchForCertificates');
        await ca.watchForCertificates(dir);
        try {
            assert.deepEqual(spy.mock.calls[0].arguments, [dir, 'onlyCA']);
            assert.ok(ca.dirWatchers.has(dir));
        } finally {
            ca.stopWatching();
            spy.mock.restore();
        }
    });
});
