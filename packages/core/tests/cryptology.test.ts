import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';

import { simpleAES256Decrypt, simpleAES256Encrypt } from '@civkit/core/cryptology';

describe('simpleAES256Encrypt / simpleAES256Decrypt', () => {
    it('round-trips arbitrary binary data', () => {
        const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7) & 0xff));
        const enc = simpleAES256Encrypt(data, 'password');
        assert.notDeepEqual(enc, data);
        assert.deepEqual(simpleAES256Decrypt(enc, 'password'), data);
    });

    it('uses AES-256-CBC with key = sha256(password) and iv = key[0..16]', () => {
        const data = Buffer.from('hello world');
        const key = createHash('sha256').update('pw').digest();
        const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
        const expected = Buffer.concat([cipher.update(data), cipher.final()]);
        assert.deepEqual(simpleAES256Encrypt(data, 'pw'), expected);
    });

    it('is deterministic for the same password and differs across passwords', () => {
        const data = Buffer.from('same input');
        assert.deepEqual(simpleAES256Encrypt(data, 'a'), simpleAES256Encrypt(data, 'a'));
        assert.notDeepEqual(simpleAES256Encrypt(data, 'a'), simpleAES256Encrypt(data, 'b'));
    });

    it('pads to the AES block size (PKCS#7), including empty input', () => {
        assert.equal(simpleAES256Encrypt(Buffer.alloc(0), 'k').length, 16);
        assert.equal(simpleAES256Encrypt(Buffer.alloc(15), 'k').length, 16);
        assert.equal(simpleAES256Encrypt(Buffer.alloc(16), 'k').length, 32);
        assert.deepEqual(simpleAES256Decrypt(simpleAES256Encrypt(Buffer.alloc(0), 'k'), 'k'), Buffer.alloc(0));
    });

    it('accepts Buffer passwords equivalently to their string form', () => {
        const data = Buffer.from('buffer pw');
        const enc = simpleAES256Encrypt(data, Buffer.from('secret'));
        assert.deepEqual(enc, simpleAES256Encrypt(data, 'secret'));
        assert.deepEqual(simpleAES256Decrypt(enc, Buffer.from('secret')), data);
    });

    it('fails to decrypt with the wrong password or corrupted input', () => {
        const enc = simpleAES256Encrypt(Buffer.from('top secret message'), 'right');
        assert.throws(() => simpleAES256Decrypt(enc, 'wrong'));
        assert.throws(() => simpleAES256Decrypt(enc.subarray(0, enc.length - 1), 'right'));
    });
});
