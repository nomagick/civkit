import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';

import { makeCustomDNSResolveFunc } from '@civkit/core/dns';

// Minimal authoritative fake DNS server on 127.0.0.1 so no real DNS is ever used.
const RECORDS: Record<string, { A?: string[]; AAAA?: string[]; }> = {
    'v4only.test': { A: ['10.0.0.1', '10.0.0.2'] },
    'v6only.test': { AAAA: ['fd00::1'] },
    'both.test': { A: ['10.0.0.3'], AAAA: ['fd00::3'] },
};
const queries: Array<{ name: string; type: number; }> = [];

function ipv6Bytes(ip: string) {
    const [head, tail] = ip.split('::');
    const hp = head ? head.split(':') : [];
    const tp = tail ? tail.split(':') : [];
    const parts = [...hp, ...Array(8 - hp.length - tp.length).fill('0'), ...tp];
    const b = Buffer.alloc(16);
    parts.forEach((p, i) => b.writeUInt16BE(parseInt(p, 16), i * 2));

    return b;
}

function answer(msg: Buffer) {
    let off = 12;
    const labels: string[] = [];
    while (msg[off]) {
        labels.push(msg.subarray(off + 1, off + 1 + msg[off]).toString());
        off += msg[off] + 1;
    }
    off += 1;
    const qtype = msg.readUInt16BE(off);
    off += 4;
    const name = labels.join('.').toLowerCase();
    queries.push({ name, type: qtype });
    const rec = RECORDS[name];
    const list = rec ? (qtype === 1 ? rec.A : qtype === 28 ? rec.AAAA : undefined) ?? [] : [];

    const hdr = Buffer.alloc(12);
    msg.copy(hdr, 0, 0, 2);
    hdr.writeUInt16BE(rec ? 0x8180 : 0x8183, 2); // NOERROR / NXDOMAIN
    hdr.writeUInt16BE(1, 4);
    hdr.writeUInt16BE(list.length, 6);
    const answers = list.map((ip) => {
        const rdata = qtype === 1 ? Buffer.from(ip.split('.').map(Number)) : ipv6Bytes(ip);
        const a = Buffer.alloc(12);
        a.writeUInt16BE(0xc00c, 0);
        a.writeUInt16BE(qtype, 2);
        a.writeUInt16BE(1, 4);
        a.writeUInt32BE(30, 6);
        a.writeUInt16BE(rdata.length, 10);

        return Buffer.concat([a, rdata]);
    });

    return Buffer.concat([hdr, msg.subarray(12, off), ...answers]);
}

let dnsServer: dgram.Socket;
let servers: string[];

before(async () => {
    dnsServer = dgram.createSocket('udp4');
    dnsServer.on('message', (msg, rinfo) => {
        dnsServer.send(answer(msg), rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => dnsServer.bind(0, '127.0.0.1', r));
    servers = [`127.0.0.1:${dnsServer.address().port}`];
});

after(() => {
    dnsServer.close();
});

type LookupResult = { err: any; address: any; family: any; };

function lookupP(fn: ReturnType<typeof makeCustomDNSResolveFunc>, host: string, options?: any) {
    return new Promise<LookupResult>((resolve) => {
        const cb = (err: any, address?: any, family?: any) => resolve({ err, address, family });
        if (options === undefined) {
            (fn as any)(host, cb);
        } else {
            fn(host, options, cb);
        }
    });
}

describe('makeCustomDNSResolveFunc with a hosts table', () => {
    const make = () => makeCustomDNSResolveFunc({
        servers,
        timeout: 500,
        hosts: {
            'one.v4': '1.2.3.4',
            'one.v6': '::1',
            'many.v4': ['1.1.1.1', '2.2.2.2'],
            'ignored': 'not-an-ip',
        },
    });

    it('answers family 4 lookups from the table', async () => {
        const fn = make();
        assert.deepEqual(await lookupP(fn, 'one.v4', { family: 4 }), { err: null, address: '1.2.3.4', family: 4 });
        assert.deepEqual(await lookupP(fn, 'many.v4', { family: 4, all: true }), {
            err: null,
            address: [{ address: '1.1.1.1', family: 4 }, { address: '2.2.2.2', family: 4 }],
            family: undefined,
        });
    });

    it('answers family 6 lookups from the table', async () => {
        const fn = make();
        assert.deepEqual(await lookupP(fn, 'one.v6', { family: 6 }), { err: null, address: '::1', family: 6 });
        assert.deepEqual((await lookupP(fn, 'one.v6', { family: 6, all: true })).address, [{ address: '::1', family: 6 }]);
    });

    it('answers unspecified-family lookups, also when options is omitted', async () => {
        const fn = make();
        assert.deepEqual(await lookupP(fn, 'one.v6', {}), { err: null, address: '::1', family: 6 });
        assert.deepEqual(await lookupP(fn, 'many.v4'), { err: null, address: '1.1.1.1', family: 4 });
        assert.deepEqual((await lookupP(fn, 'many.v4', { family: 0, all: true })).address, [
            { address: '1.1.1.1', family: 4 }, { address: '2.2.2.2', family: 4 },
        ]);
        assert.equal(queries.length, 0, 'no DNS queries for table hits');
    });

    it('keeps IPv6 entries of a mixed array out of the IPv4 list', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, hosts: { mixed: ['1.2.3.4', '::1'] } });
        assert.deepEqual((await lookupP(fn, 'mixed', { family: 4, all: true })).address, [{ address: '1.2.3.4', family: 4 }]);
    });

    it('keeps all IPv6 entries of an array', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, hosts: { multi6: ['fd00::1', 'fd00::2'] } });
        assert.deepEqual((await lookupP(fn, 'multi6', { family: 6, all: true })).address, [
            { address: 'fd00::1', family: 6 }, { address: 'fd00::2', family: 6 },
        ]);
    });
});

describe('makeCustomDNSResolveFunc against a local fake DNS server', () => {
    it('resolves family 4 and caches the answer', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const before = queries.filter((q) => q.name === 'v4only.test').length;
        assert.deepEqual(await lookupP(fn, 'v4only.test', { family: 4 }), { err: null, address: '10.0.0.1', family: 4 });
        assert.deepEqual((await lookupP(fn, 'v4only.test', { family: 4, all: true })).address, [
            { address: '10.0.0.1', family: 4 }, { address: '10.0.0.2', family: 4 },
        ]);
        assert.equal(queries.filter((q) => q.name === 'v4only.test').length - before, 1);
    });

    it('resolves family 6', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        assert.deepEqual(await lookupP(fn, 'v6only.test', { family: 6 }), { err: null, address: 'fd00::1', family: 6 });
        assert.deepEqual((await lookupP(fn, 'v6only.test', { family: 6, all: true })).address, [{ address: 'fd00::1', family: 6 }]);
    });

    it('reports resolver errors through the callback', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const r = await lookupP(fn, 'nx.test', { family: 4 });
        assert.equal(r.err?.code, 'ENOTFOUND');
        assert.equal(r.address, undefined);
    });

    it('unspecified family returns plain string addresses', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const r = await lookupP(fn, 'both.test', { all: true });
        assert.equal(r.err, null);
        assert.deepEqual(r.address, [{ address: '10.0.0.3', family: 4 }, { address: 'fd00::3', family: 6 }]);
    });

    it('unspecified family works for IPv4-only hosts', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const r = await lookupP(fn, 'v4only.test', {});
        assert.equal(r.err, null);
        assert.equal(r.address, '10.0.0.1');
        assert.equal(r.family, 4);
    });

    it('unspecified family works for IPv6-only hosts', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const r = await lookupP(fn, 'v6only.test', {});
        assert.equal(r.err, null);
        assert.equal(r.address, 'fd00::1');
        assert.equal(r.family, 6);
    });

    it('unspecified family lists IPv4 before IPv6 regardless of reply order', async () => {
        for (let i = 0; i < 5; i++) {
            const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
            const r = await lookupP(fn, 'both.test', {});
            assert.equal(r.address, '10.0.0.3');
            assert.equal(r.family, 4);
        }
    });

    it('unspecified family fails with an error when neither query resolves', async () => {
        const fn = makeCustomDNSResolveFunc({ servers, timeout: 500 });
        const r = await lookupP(fn, 'nowhere.test', {});
        assert.ok(r.err instanceof Error);
        assert.ok((r.err as NodeJS.ErrnoException).code);
        assert.equal(r.address, undefined);
    });
});
