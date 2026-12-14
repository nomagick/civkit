import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { detectEncoding, decode, decodeWithHintEncoding } from '@civkit/misc/encoding';
import * as root from '@civkit/misc';

const zhText = '这是一段比较长的中文文本，用于测试编码检测是否正确工作。我们需要足够多的字符来让检测器有信心。';
// zhText encoded as GBK (node can decode GBK but not encode it)
const zhGbk = Buffer.from(
    'd5e2cac7d2bbb6ceb1c8bdcfb3a4b5c4d6d0cec4cec4b1bea3acd3c3d3dab2e2cad4b1e0c2ebbcecb2e2cac7b7f1d5fdc8b7b9a4d7f7a1a3' +
    'ced2c3c7d0e8d2aad7e3b9bbb6e0b5c4d7d6b7fbc0b4c8c3bcecb2e2c6f7d3d0d0c5d0c4a1a3',
    'hex'
);

describe('package root', () => {
    it('re-exports encoding and bfswalk', () => {
        assert.equal(root.detectEncoding, detectEncoding);
        assert.equal(root.decode, decode);
        assert.equal(root.decodeWithHintEncoding, decodeWithHintEncoding);
        assert.equal(typeof root.BFsWalk, 'function');
    });
});

describe('detectEncoding', () => {
    it('detects plain ASCII', () => {
        assert.equal(detectEncoding(Buffer.from('hello world')), 'ascii');
    });

    it('detects UTF-8 for multi-byte text', () => {
        assert.equal(detectEncoding(Buffer.from(zhText)), 'UTF-8');
    });

    it('detects a GB family encoding for GBK bytes', () => {
        assert.match(String(detectEncoding(zhGbk)), /^GB/i);
    });

    it('returns undefined only when there is nothing to detect', () => {
        assert.equal(detectEncoding(Buffer.alloc(0)), undefined);
    });

    it('always guesses for non-ASCII input, even very short', () => {
        assert.equal(detectEncoding(Buffer.from([0xe9, 0x41])), 'windows-1252');
    });
});

describe('decode', () => {
    it('decodes with an explicit encoding', () => {
        assert.equal(decode(Buffer.from([0xe9]), 'latin1'), 'é');
        assert.equal(decode(Buffer.from('héllo'), 'utf-8'), 'héllo');
    });

    it('throws a descriptive error for unsupported encodings', () => {
        assert.throws(() => decode(Buffer.from('x'), 'no-such-encoding'), {
            message: 'Unsupported encoding: no-such-encoding',
        });
    });

    it('auto-detects the encoding when none is given', () => {
        assert.equal(decode(zhGbk), zhText);
        assert.equal(decode(Buffer.from(zhText)), zhText);
    });

    it('decodes empty input, and detects even short UTF-8', () => {
        assert.equal(decode(Buffer.alloc(0)), '');
        assert.equal(decode(Buffer.from('ü')), 'ü');
    });

    it('ignores non-string encodings and auto-detects instead', () => {
        assert.equal(decode(zhGbk, true as any), zhText);
    });
});

describe('decodeWithHintEncoding', () => {
    it('uses the hint only when there is nothing to detect', () => {
        assert.equal(decodeWithHintEncoding(Buffer.alloc(0), 'latin1'), '');
        assert.equal(decodeWithHintEncoding(Buffer.from([0xe9, 0x41]), 'utf-16le'), 'éA');
    });

    it('prefers a confident detection over the hint', () => {
        assert.equal(decodeWithHintEncoding(zhGbk, 'latin1'), zhText);
        assert.equal(decodeWithHintEncoding(Buffer.from('plain'), 'utf-16le'), 'plain');
    });

    it('throws for an unsupported hint when detection fails', () => {
        assert.throws(() => decodeWithHintEncoding(Buffer.alloc(0), 'auto'), /Unsupported encoding: auto/);
    });
});
