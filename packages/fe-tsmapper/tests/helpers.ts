import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpanMapKind, type TransformResult } from '@civkit/fe-tsmapper';

const thisDir = path.dirname(fileURLToPath(import.meta.url));

/** The package root (tests run from `.test-build`, one level below it). */
export const packageRoot = path.resolve(thisDir, '..');
export const fixturesDir = path.join(packageRoot, 'fixtures');

/** The TypeScript 7 compiler this package is developed against. */
export const tscBin = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');

/**
 * Checks a transform result against the protocol's rules: segments ordered and disjoint in
 * virtual space, disjoint in the original, inside both texts, and verbatim segments identical to
 * their original.
 */
export function assertValidMappings(result: TransformResult, original: string) {
    const byOriginal = [...result.mappings ?? []].sort((a, b) => a[2] - b[2]);
    for (let i = 1; i < byOriginal.length; i++) {
        const [, , prevStart, prevLength] = byOriginal[i - 1];
        const [, , start, length] = byOriginal[i];
        if (prevLength && length) {
            assert.ok(start >= prevStart + prevLength, `original ranges at ${prevStart} and ${start} overlap`);
        }
    }
    let lastVirtualEnd = 0;
    for (const [vStart, vLength, oStart, oLength, kind] of result.mappings ?? []) {
        assert.ok(vStart >= lastVirtualEnd, `segment at ${vStart} overlaps the previous one`);
        assert.ok(vStart + vLength <= result.text.length, `segment at ${vStart} runs past the virtual text`);
        assert.ok(oStart >= 0 && oStart + oLength <= original.length, `segment at ${vStart} runs past the original text`);
        if (kind === SpanMapKind.Verbatim) {
            assert.equal(vLength, oLength);
            assert.equal(result.text.slice(vStart, vStart + vLength), original.slice(oStart, oStart + oLength));
        }
        lastVirtualEnd = vStart + vLength;
    }
}

/** Where `needle` (the `nth` occurrence) sits in `text`, as an offset. */
export function offsetOf(text: string, needle: string, nth: number = 0): number {
    let at = -1;
    for (let i = 0; i <= nth; i++) {
        at = text.indexOf(needle, at + 1);
        assert.ok(at >= 0, `${JSON.stringify(needle)} #${nth} not found`);
    }

    return at;
}

/** The original offset that a virtual offset maps to, through a verbatim segment. */
export function originalOffsetOf(result: TransformResult, virtualOffset: number): number | undefined {
    for (const [vStart, vLength, oStart, , kind] of result.mappings ?? []) {
        if (kind === SpanMapKind.Verbatim && virtualOffset >= vStart && virtualOffset < vStart + vLength) {
            return oStart + (virtualOffset - vStart);
        }
    }

    return undefined;
}

/**
 * Installs this package into a fixture's node_modules, as a dependency would be. The language
 * server loads content mappers only from inside the open workspace, and in this monorepo the
 * package otherwise resolves through the root node_modules. (`node_modules` is git-ignored.)
 */
export function linkMapperInto(project: string) {
    const link = path.join(project, 'node_modules', '@civkit', 'fe-tsmapper');
    if (!fs.existsSync(link)) {
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(packageRoot, link, 'dir');
    }
}
