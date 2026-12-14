import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { MessageChannel, MessagePort, Worker, threadId } from 'node:worker_threads';

import {
    AbstractPseudoTransfer, SYM_PSEUDO_TRANSFERABLE, SYM_REMOTE_OBJECT,
    deepVectorizeForTransfer, detectSpecialTraits,
} from '@civkit/core/pseudo-transfer';

/** Fails a wait that would otherwise hang; for waits once() cannot express. */
function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
    return Promise.race([wait, new Promise<never>((_resolve, reject) => {
        AbortSignal.timeout(ms).addEventListener('abort', () => reject(new Error(`timed out waiting for ${what}`)));
    })]);
}

class PT extends AbstractPseudoTransfer { }

const SYM_DISPOSE: symbol = (Symbol as any).dispose;
const dispose = (x: any) => x?.[SYM_DISPOSE]?.();

const openPorts: MessagePort[] = [];
afterEach(() => {
    for (const p of openPorts.splice(0)) {
        p.close();
    }
});

/**
 * Sends `data` from `sender` over a fresh MessageChannel and expands it on the `receiver` side,
 * mirroring how @civkit/rpc's threaded module uses the protocol.
 */
async function roundTrip(data: any, sender = new PT(), receiver = new PT()): Promise<any> {
    const { port1, port2 } = new MessageChannel();
    openPorts.push(port1, port2);
    const received = within(new Promise<any>((resolve) => {
        port2.once('message', (event) => {
            // Wrapped in a box so a top-level thenable is not flattened by the Promise machinery.
            resolve({ event, value: receiver.mangleTransferred(port2, event.data, event.dataProfiles) });
        });
    }), 'a message');
    sender.transferOverTheWire(port1, { kind: 'return', data });

    const { value } = await received;

    return value;
}

describe('detectSpecialTraits', () => {
    it('returns no traits for primitives and plain values', () => {
        for (const v of [null, undefined, 1, 'x', true, {}, [], new Date()]) {
            assert.deepEqual(detectSpecialTraits(v), []);
        }
    });

    it('detects thenables, event emitters and async iterables', () => {
        assert.deepEqual(detectSpecialTraits(Promise.resolve()), ['Promise']);
        assert.deepEqual(detectSpecialTraits({ then() { } }), ['Promise']);
        assert.deepEqual(detectSpecialTraits(new EventEmitter()), ['EventEmitter']);
        assert.deepEqual(detectSpecialTraits((async function* () { })()), ['AsyncIterator']);
        assert.deepEqual(detectSpecialTraits(Readable.from([])), ['EventEmitter', 'AsyncIterator']);
    });
});

describe('deepVectorizeForTransfer', () => {
    it('yields nothing for plain data made of enumerable primitives', () => {
        assert.deepEqual([...deepVectorizeForTransfer({ a: 1, b: { c: 'x', d: null } })], []);
        assert.deepEqual([...deepVectorizeForTransfer(null)], []);
        // Arrays only surface their non-enumerable `length`.
        assert.deepEqual([...deepVectorizeForTransfer({ d: [1, 2] })].map(([p, v]) => [p.join('.'), v]), [['d.length', 2]]);
    });

    it('yields functions, non-plain objects and non-enumerable primitives with descriptor modes', () => {
        const fn = () => 1;
        const date = new Date(0);
        const obj: any = { fn, nested: { date } };
        Object.defineProperty(obj, 'hidden', { value: 5, enumerable: false, writable: true, configurable: false });
        const out = [...deepVectorizeForTransfer(obj)].map(([path, val, mode, traits]) => ({ path: path.join('.'), val, mode, traits }));
        assert.deepEqual(out, [
            { path: 'fn', val: fn, mode: 7, traits: [] },
            { path: 'nested.date', val: date, mode: 7, traits: [] },
            { path: 'hidden', val: 5, mode: 2, traits: [] },
        ]);
    });

    it('marks circular and duplicate references with null traits instead of recursing', () => {
        const shared = { s: 1, fn() { } };
        const circ: any = { a: shared, b: shared };
        circ.self = circ;
        const out = [...deepVectorizeForTransfer(circ)];
        const dupes = out.filter(([, , , traits]) => traits === null).map(([path]) => path.join('.'));
        assert.ok(dupes.includes('b'));
        assert.ok(dupes.some((p) => p.endsWith('self')));
        // Terminates and only visits the shared function once.
        assert.equal(out.filter(([, v]) => v === shared.fn).length, 1);
    });

    it('adds the thisArg trait to the parent when it owns functions', () => {
        const traits: any[] = [];
        [...deepVectorizeForTransfer({ m() { } }, undefined, undefined, traits)];
        assert.deepEqual(traits, ['thisArg']);
    });

    it('honours copyOwnProperty / ignoreOwnProperty of PseudoTransferable objects', () => {
        const mk = (opts: any) => ({
            a: new Date(1), b: new Date(2), c: new Date(3),
            [SYM_PSEUDO_TRANSFERABLE]: () => opts,
        });
        const paths = (opts: any) => [...deepVectorizeForTransfer(mk(opts))].map(([p]) => p.join('.'));
        assert.deepEqual(paths({ copyOwnProperty: 'all' }), ['a', 'b', 'c']);
        assert.deepEqual(paths({ copyOwnProperty: 'none' }), []);
        assert.deepEqual(paths({ copyOwnProperty: ['a', 'c'] }), ['a', 'c']);
        assert.deepEqual(paths({ copyOwnProperty: 'all', ignoreOwnProperty: ['b'] }), ['a', 'c']);
    });
});

describe('AbstractPseudoTransfer bookkeeping', () => {
    it('track() assigns stable, unique, thread-scoped ids to objects', () => {
        const pt = new PT();
        const a = {};
        const b = () => 1;
        const idA = pt.track(a);
        assert.equal(pt.track(a), idA);
        assert.notEqual(pt.track(b), idA);
        assert.match(idA, new RegExp(`^${threadId}__\\d+$`));
        assert.deepEqual(pt.idToSerial(idA), { remote: threadId, serial: pt.serial - 1n });
        assert.equal(pt.serialToId(7n), `${threadId}__7`);
    });

    it('track() reuses remote ids and rejects primitives', () => {
        const pt = new PT();
        const remote = { [SYM_REMOTE_OBJECT]: '99__1' };
        assert.equal(pt.track(remote), '99__1');
        assert.throws(() => pt.track(1 as any), /Only objects/);
        assert.throws(() => pt.track(null as any), /Only objects/);
    });

    it('expectPseudoTransferableType() rejects a different class with the same name', () => {
        const pt = new PT();
        const A1 = class Dup { };
        const A2 = class Dup { };
        pt.expectPseudoTransferableType(A1);
        pt.expectPseudoTransferableType(A1);
        assert.throws(() => pt.expectPseudoTransferableType(A2), /Duplicated type name: Dup/);
    });

    it('isNativelyTransferable() classifies values', () => {
        const pt = new PT();
        const { port1, port2 } = new MessageChannel();
        openPorts.push(port1, port2);
        assert.equal(pt.isNativelyTransferable(() => 1), false);
        assert.equal(pt.isNativelyTransferable(Promise.resolve()), false);
        assert.equal(pt.isNativelyTransferable(new ArrayBuffer(1)), true);
        assert.equal(pt.isNativelyTransferable(new Uint16Array(1)), true);
        assert.equal(pt.isNativelyTransferable(port1), true);
        assert.equal(pt.isNativelyTransferable(new ReadableStream()), true);
        assert.equal(pt.isNativelyTransferable({ [SYM_PSEUDO_TRANSFERABLE]: () => ({}) }), false);
        assert.equal(pt.isNativelyTransferable({ a: 1 }), undefined);
    });

    it('composeTransferable() strips functions from data and records oids for them', () => {
        const pt = new PT();
        const fn = () => 1;
        const input = { a: 1, fn, n: { d: new Date(0) } };
        const { data, profiles, oidObjMap, transferList } = pt.composeTransferable(input);
        assert.equal(typeof data.fn, 'object');
        assert.notEqual(data, input);
        assert.deepEqual(data.n.d, new Date(0));
        assert.deepEqual(transferList, []);
        const fnProfile = profiles.find((p) => p.path.join('.') === 'fn')!;
        assert.equal(fnProfile.constructorName, 'Function');
        assert.equal(oidObjMap.get(fnProfile.oid!), fn);
        assert.doesNotThrow(() => structuredClone(data));
    });

    it('composeTransferable() handles circular input (regression c771ad5)', () => {
        const pt = new PT();
        const circ: any = { name: 'c', list: [1] };
        circ.self = circ;
        circ.list.push(circ);
        const { data } = pt.composeTransferable(circ);
        assert.equal(data.self, data);
        assert.equal(data.list[1], data);
        assert.notEqual(data, circ);
    });

    it('transferOverTheWire() reports non-cloneable payloads as a marshalled throw', async () => {
        const pt = new PT();
        const { port1, port2 } = new MessageChannel();
        openPorts.push(port1, port2);
        const got = within(new Promise<any>((resolve) => port2.once('message', resolve)), 'a message');
        pt.transferOverTheWire(port1, { kind: 'return', data: { sym: Symbol('x') } });
        const msg = await got;
        assert.equal(msg.kind, 'throw');
        assert.equal(msg.data.name, 'DataCloneError');
    });
});

describe('pseudo-transfer round trips over MessageChannel', () => {
    it('round-trips builtin value types', async () => {
        const input = {
            str: 's', num: 1.5, bool: false, nil: null, big: 10n,
            date: new Date(5), re: /x/gi, map: new Map<any, any>([[1, { q: 1 }]]), set: new Set(['a']),
            u8: new Uint8Array([1, 2]), buf: Buffer.from('hi'), arr: [1, [2, { three: 3 }]],
            err: new RangeError('bad'),
        };
        const out = await roundTrip(input);
        assert.equal(out.str, 's');
        assert.equal(out.num, 1.5);
        assert.equal(out.bool, false);
        assert.equal(out.nil, null);
        assert.equal(out.big, 10n);
        assert.ok(out.date instanceof Date);
        assert.equal(out.date.getTime(), 5);
        assert.ok(out.re instanceof RegExp);
        assert.equal(out.re.source, 'x');
        assert.equal(out.re.flags, 'gi');
        assert.deepEqual([...out.map.entries()], [[1, { q: 1 }]]);
        assert.deepEqual([...out.set], ['a']);
        assert.deepEqual([...out.u8], [1, 2]);
        // Buffers arrive as plain Uint8Array (structured clone semantics).
        assert.deepEqual(Buffer.from(out.buf).toString(), 'hi');
        assert.deepEqual(out.arr, [1, [2, { three: 3 }]]);
        assert.ok(out.err instanceof RangeError);
        assert.equal(out.err.message, 'bad');
        // Every expanded object gets a (noop) disposer.
        assert.equal(typeof out[SYM_DISPOSE], 'function');
    });

    it('preserves circular references and shared plain objects (regression c771ad5)', async () => {
        const shared = { s: 1 };
        const circ: any = { name: 'c', list: [1, 2], x: shared, y: shared };
        circ.self = circ;
        circ.list.push(circ);
        const out = await roundTrip({ circ });
        assert.equal(out.circ.self, out.circ);
        assert.equal(out.circ.list[2], out.circ);
        assert.equal(out.circ.x, out.circ.y);
        assert.deepEqual(out.circ.x, { s: 1 });
    });

    it('preserves circular references alongside remote functions', async () => {
        const o: any = { fn: (x: number) => x + 1 };
        o.self = o;
        const out = await roundTrip(o);
        assert.equal(out.self, out);
        assert.equal(await out.fn(1), 2);
        dispose(out.fn);
    });

    it('revives a function referenced from two paths', async () => {
        const f = (x: number) => x + 1;
        const out = await roundTrip({ f, g: f, nested: { h: f } });
        assert.equal(typeof out.g, 'function');
        assert.equal(out.f, out.g);
        assert.equal(out.nested.h, out.f);
        assert.equal(await out.g(1), 2);
        dispose(out.f);
    });

    it('preserves non-enumerable property descriptors of plain objects', async () => {
        const q: any = { v: 1 };
        Object.defineProperty(q, 'hid', { value: 2, enumerable: false, writable: true, configurable: true });
        const out = await roundTrip({ q });
        assert.deepEqual(Object.keys(out.q), ['v']);
        assert.equal(out.q.hid, 2);
        assert.equal(Object.getOwnPropertyDescriptor(out.q, 'hid')!.enumerable, false);
    });

    it('turns functions into async remote calls, including thrown errors', async () => {
        const input = {
            double: (x: number) => x * 2,
            nested: { thrower() { throw new TypeError('nope'); } },
        };
        const out = await roundTrip(input);
        assert.equal(typeof out.double, 'function');
        assert.equal(out.double.name, 'double');
        assert.equal(typeof out.double[SYM_REMOTE_OBJECT], 'string');
        assert.equal(await out.double(21), 42);
        await assert.rejects(out.nested.thrower(), (err: any) => {
            assert.ok(err instanceof TypeError);
            assert.equal(err.message, 'nope');

            return true;
        });
        for (const f of [out.double, out.nested.thrower]) {
            dispose(f);
        }
    });

    it('turns async functions into remote calls too', async () => {
        const out = await roundTrip({ async later(x: number) { return { got: x }; } });
        try {
            assert.equal(typeof out.later, 'function');
            assert.equal((await out.later(3)).got, 3);
        } finally {
            dispose(out.later);
        }
    });

    it('remote functions receive multiple data arguments', async () => {
        const out = await roundTrip({ sum: (...xs: number[]) => xs.reduce((a, b) => a + b, 0) });
        assert.equal(await out.sum(1, 2, 3), 6);
        dispose(out.sum);
    });

    it('mirrors promise resolution and rejection', async () => {
        const rejecting = Promise.reject(new Error('rej'));
        rejecting.catch(() => undefined);
        let resolveLater!: (v: any) => void;
        const later = new Promise((r) => { resolveLater = r; });
        const out = await roundTrip({ ok: Promise.resolve({ v: 1 }), bad: rejecting, later });
        // Attach the rejection handler right away, as with any promise.
        const badChecked = assert.rejects(out.bad, /rej/);
        assert.ok(out.ok instanceof Promise);
        // Expanded values carry a Symbol.dispose hook, so compare fields.
        assert.equal((await out.ok).v, 1);
        await badChecked;
        resolveLater('done');
        assert.equal(await out.later, 'done');
    });

    it('rejects a pending remote promise when it is disposed', async () => {
        const out = await roundTrip({ pending: new Promise(() => undefined) });
        dispose(out.pending);
        await assert.rejects(out.pending, /unexpectedly disconnected/);
    });

    it('relays EventEmitter events', async () => {
        const ee = new EventEmitter();
        const out = await roundTrip({ ee });
        assert.ok(out.ee instanceof EventEmitter);
        const got = within(new Promise<any[]>((resolve) => out.ee.once('ping', (...args: any[]) => resolve(args))), 'ping');
        // Wait until the sender side has hooked emit() before firing.
        while (ee.emit === EventEmitter.prototype.emit) {
            await new Promise((r) => setImmediate(r));
        }
        ee.emit('ping', 1, { a: 2 });
        assert.deepEqual(await got, [1, { a: 2 }]);
        dispose(out.ee);
    });

    it('proxies async iterators to completion', async () => {
        async function* gen() {
            yield 1;
            yield { two: 2 };

            return 'end';
        }
        const out = await roundTrip({ it: gen() });
        const values: any[] = [];
        for await (const x of out.it) {
            values.push(x);
        }
        assert.deepEqual(values, [1, { two: 2 }]);
        dispose(out.it);
    });

    it('propagates early return of async iterators to the source', async () => {
        let finalized = false;
        async function* gen() {
            try {
                yield 1;
                yield 2;
            } finally {
                finalized = true;
            }
        }
        const out = await roundTrip({ it: gen() });
        for await (const x of out.it) {
            assert.equal(x, 1);
            break;
        }
        assert.equal(finalized, true);
        dispose(out.it);
    });

    it('rejects iteration when the source iterator throws', async () => {
        async function* gen() {
            yield 1;
            throw new Error('iter broke');
        }
        const out = await roundTrip({ it: gen() });
        const it = out.it[Symbol.asyncIterator]();
        const first = await it.next();
        assert.equal(first.value, 1);
        assert.equal(first.done, false);
        await assert.rejects(it.next(), /iter broke/);
        dispose(out.it);
    });

    it('restores the prototype of registered PseudoTransferable classes', async () => {
        class Point {
            constructor(public x: number, public y: number) { }
            get sum() { return this.x + this.y; }
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: 'all' as const }; }
        }
        const receiver = new PT();
        receiver.expectPseudoTransferableType(Point);
        const out = await roundTrip({ p: new Point(1, 2) }, new PT(), receiver);
        assert.ok(out.p instanceof Point);
        assert.equal(out.p.sum, 3);

        // Unregistered receivers just get the data.
        const plain = await roundTrip({ p: new Point(1, 2) });
        assert.ok(!(plain.p instanceof Point));
        assert.deepEqual({ x: plain.p.x, y: plain.p.y }, { x: 1, y: 2 });
    });

    it('uses marshall / unMarshall hooks of registered classes', async () => {
        class Secret {
            constructor(public value: string) { }
            [SYM_PSEUDO_TRANSFERABLE]() {
                return {
                    copyOwnProperty: 'none' as const,
                    marshall: (o: Secret) => ({ packed: o.value.split('').reverse().join('') }),
                    unMarshall: (o: { packed: string; }) => new Secret(o.packed.split('').reverse().join('')),
                };
            }
        }
        const receiver = new PT();
        receiver.expectPseudoTransferableType(Secret);
        const sender = new PT();
        const composed = sender.composeTransferable({ s: new Secret('abc') });
        assert.deepEqual(composed.data.s, { packed: 'cba' });
        const out = await roundTrip({ s: new Secret('abc') }, sender, receiver);
        assert.ok(out.s instanceof Secret);
        assert.equal(out.s.value, 'abc');
    });

    it('drops non-enumerable own properties of PseudoTransferable instances with copyOwnProperty "all"', async () => {
        class Hidden {
            a = 1;
            constructor() { Object.defineProperty(this, 'ne', { value: 4, enumerable: false }); }
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: 'all' as const }; }
        }
        const out = await roundTrip({ h: new Hidden() });
        assert.equal(out.h.ne, 4);
    });

    it('does not send own properties excluded by ignoreOwnProperty', async () => {
        class WithSecret {
            pub = 1;
            secret = 'shh';
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: 'all' as const, ignoreOwnProperty: ['secret'] }; }
        }
        const out = await roundTrip({ w: new WithSecret() });
        assert.equal(out.w.pub, 1);
        assert.equal('secret' in out.w, false);
    });

    it('sends only the own properties listed in copyOwnProperty', async () => {
        class Picky {
            keep = 1;
            drop = 2;
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: ['keep'] }; }
        }
        const out = await roundTrip({ p: new Picky() });
        assert.deepEqual(Object.keys(out.p), ['keep']);
        assert.equal(out.p.keep, 1);
    });

    it('sends no own properties with copyOwnProperty "none" and no marshall', async () => {
        class Opaque {
            x = 1;
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: 'none' as const }; }
        }
        const out = await roundTrip({ o: new Opaque() });
        assert.deepEqual(Object.keys(out.o), []);
    });

    it('imitates selected methods as remote calls bound to the original instance', async () => {
        class Counter {
            n = 5;
            add(x: number) { this.n += x; return this.n; }
            [SYM_PSEUDO_TRANSFERABLE]() { return { copyOwnProperty: 'enumerable' as const, imitateMethods: ['add'] }; }
        }
        const original = new Counter();
        const out = await roundTrip({ c: original });
        assert.equal(out.c.n, 5);
        assert.equal(await out.c.add(2), 7);
        assert.equal(original.n, 7);
        // The local copy is a snapshot; state lives on the sender.
        assert.equal(out.c.n, 5);
        dispose(out.c);
    });

    it('moves buffers marked for transfer instead of copying them', async () => {
        const sender = new PT();
        const u8 = new Uint8Array([1, 2, 3]);
        sender.markForTransfer(u8);
        const out = await roundTrip({ u8 }, sender);
        assert.deepEqual([...out.u8], [1, 2, 3]);
        assert.equal(u8.byteLength, 0);

        const kept = new Uint8Array([4]);
        sender.markForTransfer(kept);
        sender.clearTransferMark(kept);
        await roundTrip({ kept }, sender);
        assert.equal(kept.byteLength, 1);
    });
});

describe('pseudo-transfer across a real worker thread', () => {
    it('expands data and remote functions produced inside a worker', async () => {
        const modulePath = require.resolve('@civkit/core/pseudo-transfer');
        const worker = new Worker(`
            const { parentPort, threadId, workerData } = require('node:worker_threads');
            const { AbstractPseudoTransfer } = require(workerData.modulePath);
            class PT extends AbstractPseudoTransfer {}
            const pt = new PT();
            const circ = { name: 'loop' };
            circ.self = circ;
            pt.transferOverTheWire(parentPort, {
                kind: 'return',
                data: {
                    threadId,
                    circ,
                    when: new Date(1000),
                    bytes: new Uint8Array([9, 8]),
                    whoAmI: (greeting) => greeting + ' from ' + threadId,
                    fail: () => { throw new RangeError('worker side'); },
                },
            });
        `, { eval: true, workerData: { modulePath } });

        try {
            const receiver = new PT();
            const out = await within(new Promise<any>((resolve, reject) => {
                worker.once('error', reject);
                worker.once('message', (event) => resolve({ v: receiver.mangleTransferred(worker, event.data, event.dataProfiles) }));
            }), 'the worker reply').then((x) => x.v);

            assert.notEqual(out.threadId, threadId);
            assert.equal(out.circ.self, out.circ);
            assert.equal(out.when.getTime(), 1000);
            assert.deepEqual([...out.bytes], [9, 8]);
            assert.equal(out.whoAmI[SYM_REMOTE_OBJECT].split('__')[0], String(out.threadId));
            assert.equal(await out.whoAmI('hello'), `hello from ${out.threadId}`);
            await assert.rejects(out.fail(), (err: any) => {
                assert.ok(err instanceof RangeError);
                assert.equal(err.message, 'worker side');

                return true;
            });
            dispose(out.whoAmI);
            dispose(out.fail);
        } finally {
            await worker.terminate();
        }
    });
});
