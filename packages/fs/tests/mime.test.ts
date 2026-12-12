import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    CUSTOM_MIME, detectBuff, detectFile, extOfMime, mimeOf, mimeOfExt, mimeTypeCompatible,
    parseContentType, restoreContentType,
} from '@civkit/fs/mime';

describe('parseContentType', () => {
    it('parses a plain type', () => {
        assert.deepEqual(parseContentType('text/plain'), {
            mediaType: 'text', subType: 'plain', suffix: undefined, attrs: {},
        });
    });

    it('lower-cases type, subtype, suffix and parameter names but keeps parameter values', () => {
        assert.deepEqual(parseContentType('Text/HTML; Charset="UTF-8"'), {
            mediaType: 'text', subType: 'html', suffix: undefined, attrs: { charset: 'UTF-8' },
        });
    });

    it('splits a structured suffix off the subtype', () => {
        const vec = parseContentType('application/vnd.api+JSON');
        assert.equal(vec?.subType, 'vnd.api');
        assert.equal(vec?.suffix, 'json');
    });

    it('parses several parameters and drops empty ones', () => {
        const vec = parseContentType('multipart/form-data; boundary=abc;; foo = "bar" ; novalue');
        assert.deepEqual(vec?.attrs, { boundary: 'abc', foo: 'bar' });
    });

    it('accepts wildcards', () => {
        const vec = parseContentType('*/*');
        assert.equal(vec?.mediaType, '*');
        assert.equal(vec?.subType, '*');
    });

    it('returns null for strings that are not content types', () => {
        assert.equal(parseContentType(''), null);
        assert.equal(parseContentType('text'), null);
        assert.equal(parseContentType('not a type/at all'), null);
    });
});

describe('restoreContentType', () => {
    it('is the inverse of parseContentType', () => {
        const vec = parseContentType('application/ld+json; charset=utf-8; profile=x')!;
        assert.equal(restoreContentType(vec), 'application/ld+json; charset=utf-8; profile=x');
    });

    it('fills in application/octet-stream for missing parts', () => {
        assert.equal(restoreContentType({} as any), 'application/octet-stream');
        assert.equal(restoreContentType({ mediaType: 'image' } as any), 'image/octet-stream');
    });

    it('returns an empty string for a missing vector', () => {
        assert.equal(restoreContentType(null as any), '');
    });
});

describe('mimeOfExt', () => {
    it('looks up a bare extension, a file name or a path, case-insensitively', () => {
        assert.equal(mimeOfExt('png'), 'image/png');
        assert.equal(mimeOfExt('photo.JPG'), 'image/jpeg');
        assert.equal(mimeOfExt('/some/dir/data.json'), 'application/json');
        assert.equal(mimeOfExt('C:\\dir\\page.html'), 'text/html');
    });

    it('picks the best-scored type when an extension is shared', () => {
        // "js" is listed by both application/javascript (apache) and text/javascript (iana)
        assert.equal(mimeOfExt('js'), 'text/javascript');
    });

    it('returns null for unknown extensions and for paths without an extension', () => {
        assert.equal(mimeOfExt('definitely-not-an-ext'), null);
        assert.equal(mimeOfExt('/some/dir/png'), null);
    });
});

describe('extOfMime', () => {
    it('returns the first extension of a type, ignoring parameters and case', () => {
        assert.equal(extOfMime('image/jpeg'), 'jpg');
        assert.equal(extOfMime('Text/Plain; charset=utf-8'), 'txt');
    });

    it('returns null for unknown or empty types', () => {
        assert.equal(extOfMime('application/x-made-up-type'), null);
        assert.equal(extOfMime(''), null);
    });
});

describe('CUSTOM_MIME and mimeTypeCompatible', () => {
    before(() => {
        CUSTOM_MIME['X-Test/Alpha'] = ['ALPHA', 'shared'];
        CUSTOM_MIME['x-test/beta'] = ['beta', 'shared'];
        CUSTOM_MIME['x-test/png-override'] = ['png'];
    });
    after(() => {
        delete CUSTOM_MIME['X-Test/Alpha'];
        delete CUSTOM_MIME['x-test/beta'];
        delete CUSTOM_MIME['x-test/png-override'];
    });

    it('custom definitions are consulted before mime-db, case-insensitively', () => {
        assert.equal(mimeOfExt('file.alpha'), 'x-test/alpha');
        assert.equal(mimeOfExt('png'), 'x-test/png-override');
        assert.equal(extOfMime('x-test/ALPHA'), 'alpha');
    });

    it('identical types are always compatible', () => {
        assert.equal(mimeTypeCompatible('foo/bar', 'foo/bar'), true);
    });

    it('types without common extensions are not compatible', () => {
        assert.equal(mimeTypeCompatible('image/png', 'image/jpeg', 'png'), false);
        assert.equal(mimeTypeCompatible('x/unknown', 'y/unknown', 'x'), false);
    });

    it('types sharing extensions are compatible only through a shared extension that is named', () => {
        assert.equal(mimeTypeCompatible('x-test/alpha', 'x-test/beta', 'shared'), true);
        assert.equal(mimeTypeCompatible('x-test/alpha', 'x-test/beta', 'alpha'), false);
        assert.equal(mimeTypeCompatible('x-test/alpha', 'x-test/beta'), false);
        assert.equal(mimeTypeCompatible('application/javascript', 'text/javascript', 'js'), true);
    });
});

describe('libmagic detection', () => {
    let tmp: string;
    before(async () => {
        tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'civkit-fs-mime-'));
    });
    after(async () => {
        await fs.promises.rm(tmp, { recursive: true, force: true });
    });

    it('detectBuff returns the raw libmagic mime string', async () => {
        assert.match(String(await detectBuff(Buffer.from('hello world\n'))), /^text\/plain; charset=us-ascii$/);
    });

    it('detectFile reads a path', async () => {
        const f = path.join(tmp, 'doc.pdf');
        await fs.promises.writeFile(f, '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
        assert.match(String(await detectFile(f)), /^application\/pdf/);
    });

    it('mimeOf parses the detection of a buffer or a path into a MIMEVec', async () => {
        const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
        const vec = await mimeOf(png);
        assert.equal(vec.mediaType, 'image');
        assert.equal(vec.subType, 'png');

        const f = path.join(tmp, 'note');
        await fs.promises.writeFile(f, '{"a": 1}');
        const vec2 = await mimeOf(f);
        assert.equal(vec2.mediaType, 'application');
        assert.equal(vec2.subType, 'json');
    });

    it('treats an empty buffer as empty data rather than failing', async () => {
        const vec = await mimeOf(Buffer.alloc(0));
        assert.equal(vec.mediaType, 'application');
        assert.equal(vec.subType, 'x-empty');
    });

    it('mimeOf rejects for a file that cannot be read', async () => {
        // libmagic answers unreadable paths with a "cannot open ..." text, which is not a content type
        assert.match(String(await detectFile(path.join(tmp, 'missing'))), /^cannot open/);
        await assert.rejects(mimeOf(path.join(tmp, 'missing')), /Unable to detect mime/);
    });
});
