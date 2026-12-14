// chardetng (Firefox's character encoding detector) compiled to WebAssembly from ../wasm/chardetng; rebuild with ../wasm/build.sh.
import fs from 'fs';
import path from 'path';

// The build uses no DOM lib, and @types/node does not declare the WebAssembly global.
const { Module, Instance } = (globalThis as any).WebAssembly as {
    Module: new (bytes: Uint8Array) => object;
    Instance: new (module: object) => { exports: unknown; };
};

interface ChardetngExports {
    memory: { buffer: ArrayBuffer; };
    alloc(len: number): number;
    dealloc(ptr: number, len: number): void;
    detector_new(): number;
    detector_free(detector: number): void;
    detector_feed(detector: number, ptr: number, len: number, last: number): number;
    detector_guess(detector: number, allowUTF8: number): bigint;
}

export interface ChardetngGuess {
    /** WHATWG encoding name, usable with TextDecoder. */
    encoding: string;
    /** False when chardetng considers the guess likely wrong. */
    likelyCorrect: boolean;
    nonASCII: boolean;
}

const CHUNK_SIZE = 64 * 1024;

let wasm: ChardetngExports | undefined;

function load() {
    wasm ??= new Instance(
        new Module(fs.readFileSync(path.join(__dirname, '..', 'wasm', 'chardetng.wasm')))
    ).exports as ChardetngExports;

    return wasm;
}

export function chardetng(buf: Uint8Array, allowUTF8: boolean = true): ChardetngGuess {
    const w = load();
    const detector = w.detector_new();
    const ptr = w.alloc(CHUNK_SIZE);
    try {
        let nonASCII = false;
        let offset = 0;
        do {
            const part = buf.subarray(offset, offset + CHUNK_SIZE);
            offset += part.length;
            new Uint8Array(w.memory.buffer, ptr, part.length).set(part);
            nonASCII = w.detector_feed(detector, ptr, part.length, offset >= buf.length ? 1 : 0) === 1 || nonASCII;
        } while (offset < buf.length);

        const packed = w.detector_guess(detector, allowUTF8 ? 1 : 0);
        const name = new Uint8Array(w.memory.buffer, Number(packed >> 32n), Number((packed >> 1n) & 0x7fffffffn));

        return { encoding: Buffer.from(name).toString('latin1'), likelyCorrect: (packed & 1n) === 1n, nonASCII };
    } finally {
        w.dealloc(ptr, CHUNK_SIZE);
        w.detector_free(detector);
    }
}
