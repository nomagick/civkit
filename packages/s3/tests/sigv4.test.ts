import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { sigv4, xml } from '@civkit/s3';

// The examples from AWS's "Authenticating Requests: Using the Authorization Header / Query Parameters (AWS Signature Version 4)".
const credentials = { accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const date = new Date('2013-05-24T00:00:00Z');
const host = 'examplebucket.s3.amazonaws.com';

describe('sigv4', () => {
    it('signs AWS\'s GET-with-Range example', () => {
        const h = sigv4.signRequest({
            method: 'GET', host, path: '/test.txt', headers: { range: 'bytes=0-9' },
            payloadHash: sigv4.EMPTY_SHA256, region: 'us-east-1', credentials, date,
        });
        assert.equal(h.authorization,
            'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
            'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
            'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
        assert.equal(h['x-amz-date'], '20130524T000000Z');
    });

    it('signs AWS\'s PUT example with a payload hash and extra headers', () => {
        const body = 'Welcome to Amazon S3.';
        const h = sigv4.signRequest({
            method: 'PUT', host, path: '/test%24file.text',
            headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
            payloadHash: sigv4.sha256Hex(body), region: 'us-east-1', credentials, date,
        });
        assert.match(h.authorization, /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
    });

    it('signs AWS\'s GET-with-query example (lifecycle)', () => {
        const h = sigv4.signRequest({
            method: 'GET', host, path: '/', query: { lifecycle: '' },
            payloadHash: sigv4.EMPTY_SHA256, region: 'us-east-1', credentials, date,
        });
        assert.match(h.authorization, /Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/);
    });

    it('presigns AWS\'s query-string example', () => {
        const qs = sigv4.presign({ method: 'GET', host, path: '/test.txt', region: 'us-east-1', credentials, date, expires: 86400 });
        assert.match(qs, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
        assert.match(qs, /X-Amz-SignedHeaders=host/);
    });

    it('adds the session token to signed headers and presigned queries', () => {
        const withToken = { ...credentials, sessionToken: 'TOKEN' };
        const h = sigv4.signRequest({ method: 'GET', host, path: '/', region: 'us-east-1', credentials: withToken, date });
        assert.equal(h['x-amz-security-token'], 'TOKEN');
        assert.match(h.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,/);
        assert.match(sigv4.presign({ method: 'GET', host, path: '/', region: 'us-east-1', credentials: withToken, date, expires: 60 }), /X-Amz-Security-Token=TOKEN/);
    });

    it('encodes keys and queries the RFC 3986 way', () => {
        assert.equal(sigv4.uriResourceEscape('a b/c+d/ü!*\'()'), 'a%20b/c%2Bd/%C3%BC%21%2A%27%28%29');
        assert.equal(sigv4.canonicalQuery({ b: '2', a: '1 2', empty: '', gone: undefined }), 'a=1%202&b=2&empty=');
    });
});

describe('xml', () => {
    const { parseXml, escapeXml, unescapeXml } = xml;

    it('parses elements, text, entities, CDATA and namespaces, skipping the prolog and attributes', () => {
        const el = parseXml(`<?xml version="1.0" encoding="UTF-8"?>
            <!-- comment -->
            <s3:Result xmlns:s3="ns" a="1"><Key>a &amp; b &#x41;&#66;</Key><Empty/><Item><N>1</N></Item><Item><N>2</N></Item><C><![CDATA[<raw>]]></C></s3:Result>`);
        assert.equal(el.name, 'Result');
        assert.equal(el.get('Key'), 'a & b AB');
        assert.equal(el.get('Empty'), '');
        assert.deepEqual(el.all('Item').map((x) => x.get('N')), ['1', '2']);
        assert.equal(el.get('C'), '<raw>');
        assert.equal(el.get('Missing'), undefined);
    });

    it('rejects non-XML and round-trips escaping', () => {
        assert.throws(() => parseXml('not xml'), SyntaxError);
        assert.equal(unescapeXml(escapeXml('<a href="x">&\'</a>')), '<a href="x">&\'</a>');
    });
});
