import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { chardetng } from '@civkit/misc/chardetng';

const zhText = '这是一段比较长的中文文本，用于测试编码检测是否正确工作。我们需要足够多的字符来让检测器有信心。';

describe('chardetng (wasm)', () => {
    it('detects UTF-8, and a legacy guess when UTF-8 is not allowed', () => {
        assert.deepEqual(chardetng(Buffer.from(zhText)), { encoding: 'UTF-8', likelyCorrect: true, nonASCII: true });
        assert.notEqual(chardetng(Buffer.from(zhText), false).encoding, 'UTF-8');
    });

    it('reports pure ASCII and empty input as non-ASCII-free', () => {
        assert.equal(chardetng(Buffer.from('hello')).nonASCII, false);
        assert.equal(chardetng(Buffer.alloc(0)).nonASCII, false);
    });

    it('streams inputs larger than one 64 KiB chunk', () => {
        const big = Buffer.from(zhText.repeat(2000));
        assert.ok(big.length > 3 * 64 * 1024);
        assert.equal(chardetng(big).encoding, 'UTF-8');
        // Non-ASCII only in the last chunk is still seen.
        const tail = Buffer.concat([Buffer.alloc(200 * 1024, 0x61), Buffer.from(zhText)]);
        assert.deepEqual(chardetng(tail), { encoding: 'UTF-8', likelyCorrect: true, nonASCII: true });
    });

    it('does not grow wasm memory across many detections', () => {
        chardetng(Buffer.from(zhText));
        const before = process.memoryUsage().arrayBuffers;
        for (let i = 0; i < 2000; i++) {
            chardetng(Buffer.from(zhText));
        }
        assert.ok(process.memoryUsage().arrayBuffers - before < 4 * 1024 * 1024);
    });
});
