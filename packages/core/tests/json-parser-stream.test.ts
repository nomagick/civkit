import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { once } from 'node:events';

import {
    JSONAccumulation, JSONParserEvent, JSONParserStream, JSONParserStreamOptions
} from '@civkit/core/json-parser-stream';

// Most tests opt into expectAbruptTerminationOfInput so truncated documents can be
// exercised too; it only suppresses the end-of-input error.
const ABRUPT: JSONParserStreamOptions = { expectAbruptTerminationOfInput: true };

function parseValue(input: string, opts: JSONParserStreamOptions = ABRUPT) {
    return JSONAccumulation.parse(JSONParserStream.parse(input, opts));
}

class RecordingParser extends JSONParserStream {
    events: JSONParserEvent[] = [];

    override push(chunk: Partial<JSONParserEvent> | null, enc?: any): boolean {
        if (chunk) {
            this.events.push(chunk as JSONParserEvent);
        }

        return super.push(chunk, enc);
    }
}

// Drives the transform logic chunk by chunk, synchronously.
function feed(chunks: (Buffer | string)[], opts: JSONParserStreamOptions = ABRUPT) {
    const parser = new RecordingParser(opts);
    parser.resume();
    let error: Error | undefined;
    const cb = (err?: Error | null) => {
        error ??= err || undefined;
    };
    for (const c of chunks) {
        parser._transform(typeof c === 'string' ? Buffer.from(c) : c, 'utf8', cb);
    }
    parser._flush(cb);

    return { events: parser.events, error, parser };
}

function structural(events: JSONParserEvent[]) {
    return events.filter((e) => e.event !== 'raw' && e.event !== 'textChunk');
}

const DOCS = [
    '{"a":[1,-2.5e3,true,false,null],"b":{"c":"x\\ny\\"z\\\\"},"d":"héllo 😀 世界"}',
    ' [ [], {}, "", 0, {"k": [ {"n": -0.25} ]} ] ',
];

describe('JSONParserStream (one-shot parse)', () => {
    it('parses scalars', () => {
        assert.equal(parseValue('42'), 42);
        assert.equal(parseValue('-12'), -12);
        assert.equal(parseValue('0'), 0);
        assert.equal(parseValue('-0.5E3'), -500);
        assert.equal(parseValue('1.5e10'), 1.5e10);
        assert.equal(parseValue('"str"'), 'str');
        assert.equal(parseValue('true'), true);
        assert.equal(parseValue('false'), false);
        assert.equal(parseValue('null'), null);
        assert.equal(parseValue(' \n\t 7 \r\n'), 7);
    });

    it('parses nested structures identically to JSON.parse', () => {
        for (const doc of [...DOCS, '{}', '[]', '{"a":{}}', '[[],[[]]]', '{"k":true,"f":false,"n":null}']) {
            assert.deepEqual(parseValue(doc), JSON.parse(doc), doc);
        }
    });

    it('decodes simple escape sequences', () => {
        assert.equal(parseValue('"a\\\\b\\n\\"\\/\\t\\r\\b\\f"'), 'a\\b\n"/\t\r\b\f');
    });

    it('decodes multi-byte UTF-8 and tracks char vs byte offsets', () => {
        assert.equal(parseValue('"héllo 😀 世界"'), 'héllo 😀 世界');

        const events = JSONParserStream.parse('"é"', ABRUPT);
        const text = events.find((e) => e.event === 'text') as any;
        assert.equal(text.data.value, 'é');
        // closing quote: 3rd char, 4th byte
        assert.equal(text.offset, 2);
        assert.equal(text.byteOffset, 3);
    });

    it('emits a well-formed event sequence', () => {
        const events = JSONParserStream.parse('{"a":[1,"x"]}', ABRUPT);
        assert.deepEqual(events.map((e: any) => [e.event, e.data, e.offset]), [
            ['nodeStart', { type: 'object' }, 0],
            ['nodeStart', { type: 'objectEntry' }, 1],
            ['nodeStart', { type: 'objectKey' }, 1],
            ['nodeStart', { type: 'text', variant: 'objectKey' }, 1],
            ['text', { value: 'a' }, 3],
            ['nodeEnd', { type: 'text', value: 'a', variant: 'objectKey' }, 3],
            ['nodeEnd', { type: 'objectKey', value: 'a' }, 4],
            ['nodeStart', { type: 'objectValue' }, 4],
            ['nodeStart', { type: 'array' }, 5],
            ['nodeStart', { type: 'arrayEntry', index: 0 }, 6],
            ['nodeStart', { type: 'number' }, 6],
            ['text', { value: '1' }, 6],
            ['nodeEnd', { type: 'number', value: 1 }, 6],
            ['nodeEnd', { type: 'arrayEntry', value: 1 }, 7],
            ['nodeStart', { type: 'arrayEntry', index: 1 }, 7],
            ['nodeStart', { type: 'text', variant: 'value' }, 8],
            ['text', { value: 'x' }, 10],
            ['nodeEnd', { type: 'text', value: 'x', variant: 'value' }, 10],
            ['nodeEnd', { type: 'arrayEntry', value: 'x' }, 11],
            ['nodeEnd', { type: 'array' }, 11],
            ['nodeEnd', { type: 'objectValue', value: [] }, 12],
            ['nodeEnd', { type: 'objectEntry' }, 12],
            ['nodeEnd', { type: 'object' }, 12],
        ]);
    });

    it('rejects content after the top-level value, like JSON.parse', () => {
        for (const input of ['1 2', '{"a":1}{"b":2}', '"x" y', 'null,']) {
            assert.throws(() => JSONParserStream.parse(input), /Unexpected non-whitespace character after the top-level value/, input);
        }
        assert.deepEqual(parseValue(' {"a":1} \n\t', {}), { a: 1 });
    });

    describe('with expectAbruptTerminationOfInput', () => {
        it('closes lingering structures at end of input', () => {
            assert.deepEqual(parseValue('[1,"he'), [1, 'he']);
            assert.deepEqual(parseValue('{"a":[1,2'), { a: [1, 2] });
            assert.deepEqual(parseValue('{"a":1'), { a: 1 });
            assert.deepEqual(parseValue('[1,0'), [1, 0]);
            assert.equal(parseValue('tr'), true);
            assert.equal(parseValue('fals'), false);
            assert.equal(parseValue('"\\'), '');
            assert.deepEqual(parseValue('{"a":'), { a: undefined });
        });

        it('keeps falsy trailing object values', () => {
            assert.deepEqual(parseValue('{"a":0'), { a: 0 });
            assert.deepEqual(parseValue('{"a":fals'), { a: false });
            assert.deepEqual(parseValue('{"a":""'), { a: '' });
        });
    });

    describe('options', () => {
        it('expectCasingInLiteral accepts upper-case literals', () => {
            assert.throws(() => JSONParserStream.parse('TRUE', ABRUPT), /Unexpected token "T"/);
            const opts = { ...ABRUPT, expectCasingInLiteral: true };
            assert.equal(parseValue('TRUE', opts), true);
            assert.equal(parseValue('FALSE', opts), false);
            assert.equal(parseValue('NULL', opts), null);
        });

        it('expectControlCharacterInString accepts raw control characters', () => {
            assert.throws(() => JSONParserStream.parse('"a\u0001b"', ABRUPT), /Bad control character/);
            assert.equal(parseValue('"a\u0001b"', { ...ABRUPT, expectControlCharacterInString: true }), 'a\u0001b');
        });

        it('expectContaminated extracts JSON embedded in noise', () => {
            assert.deepEqual(parseValue('blah {"a":1} {"b":2}', { expectContaminated: 'object' }), { a: 1 });
            assert.deepEqual(parseValue('blah [1,2] blah', { expectContaminated: 'array' }), [1, 2]);
            assert.equal(parseValue('xyz 42 ', { ...ABRUPT, expectContaminated: true }), 42);
        });

        it('expectContaminated object mode fails on a truncated object', () => {
            assert.throws(() => JSONParserStream.parse('{"a":1', { expectContaminated: 'object' }), SyntaxError);
        });
    });

    describe('malformed input', () => {
        const cases: [string, RegExp][] = [
            ['x', /^Unexpected token "x" in JSON at position 0$/],
            [']', /Unexpected token "\]" in JSON at position 0/],
            ['1}', /^Unexpected non-whitespace character after the top-level value in JSON at position 1$/],
            ['01', /Unexpected number in JSON at position 1/],
            ['[1 2]', /Expected ',' or '\]' after array element in JSON at position 3/],
            ['[1,]', /Unexpected token "\]" in JSON at position 3/],
            ['{"a" 1}', /position 5/],
            ['{,}', /Expected property name or '\}' in JSON at position 1/],
            ['"\u0001"', /Bad control character in string literal/],
            ['"a\\qb"', /Bad escape character in JSON at position 3/],
            ['"\\uZZZZ"', /Bad unicode escape/],
        ];
        for (const [input, re] of cases) {
            it(`rejects ${JSON.stringify(input)}`, () => {
                assert.throws(() => JSONParserStream.parse(input, ABRUPT), (err: any) => {
                    assert.ok(err instanceof SyntaxError);
                    assert.match(err.message, re);

                    return true;
                });
            });
        }

        it('rejects truncated input by default', () => {
            for (const input of ['[1,', 'tru', '{"a"', '-', '1.', '1e']) {
                assert.throws(() => JSONParserStream.parse(input), /Unexpected end/, input);
            }
        });

        it('swallowErrors records the first error instead of throwing', () => {
            const { error, parser, events } = feed(['{"a":nul}', 'more'], { ...ABRUPT, swallowErrors: true });
            assert.equal(error, undefined);
            assert.ok(parser.error instanceof SyntaxError);
            assert.match(parser.error!.message, /Unexpected token "\}" in JSON at position 8/);
            // once errored, subsequent input is only echoed as raw
            const raws = events.filter((e) => e.event === 'raw').map((e: any) => e.data);
            assert.deepEqual(raws, ['{"a":nul}', 'more']);
            assert.equal(events[events.length - 1].event, 'end');
        });

        it('swallowErrors does not stall on unexpected tokens in arrays', () => {
            assert.doesNotThrow(() => JSONParserStream.parse('[1 2]', { ...ABRUPT, swallowErrors: true }));
            assert.doesNotThrow(() => JSONParserStream.parse('[x', { ...ABRUPT, swallowErrors: true }));
        });
    });

    describe('regressions', () => {
        it('accepts complete, valid JSON in default mode', () => {
            assert.deepEqual(parseValue('{"a":1}', {}), { a: 1 });
            assert.equal(parseValue('1', {}), 1);
        });

        it('reports end-of-input errors with the right message', () => {
            assert.throws(() => JSONParserStream.parse(''), /^SyntaxError: .*before encountering any valid JSON/);
            assert.throws(() => JSONParserStream.parse('[1,'), (err: any) => !/before encountering/.test(err.message));
        });

        it('decodes \\uXXXX escapes', () => {
            assert.equal(parseValue('"x\\u00e9y"'), 'xéy');
            assert.equal(parseValue('"\\ud83d\\ude00"'), '😀');
        });

        it('accepts signed exponents', () => {
            assert.equal(parseValue('1e+5'), 1e5);
            assert.equal(parseValue('-0.5E-3'), -0.5e-3);
            assert.equal(parseValue('[2E-1]', {})[0], 0.2);
        });

        it('rejects malformed exponents', () => {
            assert.throws(() => JSONParserStream.parse('[1e+]', ABRUPT), /Exponent part is missing a number/);
            assert.throws(() => JSONParserStream.parse('[1e5e3]', ABRUPT), SyntaxError);
            assert.throws(() => JSONParserStream.parse('1e+'), /Unexpected end/);
        });

        it('keeps a nested value that completed right at end of input', () => {
            assert.deepEqual(parseValue('{"a":{"b":1}'), { a: { b: 1 } });
            assert.deepEqual(parseValue('{"a":"x"'), { a: 'x' });
            assert.deepEqual(parseValue('[[1]'), [[1]]);
            assert.equal(parseValue('"a\\n'), 'a\n');
        });

        it('does not invent keys when input ends before a key starts', () => {
            assert.deepEqual(parseValue('{'), {});
            assert.deepEqual(parseValue('{"a":1,'), { a: 1 });
            assert.deepEqual(parseValue('{"a":1, "'), { a: 1, '': undefined });
        });

        it('swallowErrors stops at the first error regardless of chunking', () => {
            const opts = { ...ABRUPT, swallowErrors: true };
            const whole = feed(['[1,2 3,4]'], opts);
            const split = feed(['[1,2 ', '3,4]'], opts);
            assert.deepEqual(JSONAccumulation.parse(whole.events), [1, 2]);
            assert.deepEqual(JSONAccumulation.parse(split.events), [1, 2]);
            assert.match(whole.parser.error!.message, /position 5/);
        });
    });
});

describe('JSONParserStream (chunked input)', () => {
    for (const doc of DOCS) {
        it(`yields identical events for every byte split of ${JSON.stringify(doc.slice(0, 20))}...`, () => {
            const buf = Buffer.from(doc, 'utf-8');
            const reference = feed([buf]);
            assert.equal(reference.error, undefined);
            const expected = structural(reference.events);
            assert.deepEqual(JSONAccumulation.parse(reference.events), JSON.parse(doc));

            for (let i = 0; i <= buf.length; i++) {
                const r = feed([buf.subarray(0, i), buf.subarray(i)]);
                assert.equal(r.error, undefined, `split at ${i}`);
                assert.deepEqual(structural(r.events), expected, `split at ${i}`);
                assert.deepEqual(JSONAccumulation.parse(r.events), JSON.parse(doc), `split at ${i}`);
            }
        });

        it(`handles one-byte chunks of ${JSON.stringify(doc.slice(0, 20))}...`, () => {
            const buf = Buffer.from(doc, 'utf-8');
            const chunks = Array.from(buf, (b) => Buffer.from([b]));
            const r = feed(chunks);
            assert.equal(r.error, undefined);
            assert.deepEqual(structural(r.events), structural(feed([buf]).events));
            // raw events carry whole characters only, never a split multi-byte sequence
            assert.equal(r.events.filter((e) => e.event === 'raw').map((e: any) => e.data).join(''), doc);
        });
    }

    it('streams partial string content as textChunk events', () => {
        const { events } = feed(['{"a":"he', 'll', 'o"}']);
        const chunks = events.filter((e) => e.event === 'textChunk').map((e: any) => e.data.value);
        assert.deepEqual(chunks, ['he', 'll']);
        assert.deepEqual(JSONAccumulation.parse(events), { a: 'hello' });
    });

    it('splits textChunks only on whole characters', () => {
        const buf = Buffer.from('"é😀x"');
        // cut inside the é and inside the emoji
        const { events } = feed([buf.subarray(0, 2), buf.subarray(2, 5), buf.subarray(5)]);
        const chunks = events.filter((e) => e.event === 'textChunk').map((e: any) => e.data.value);
        assert.deepEqual(chunks, ['é']);
        assert.equal(JSONAccumulation.parse(events), 'é😀x');
    });

    it('echoes raw chunks and ends with an end event', () => {
        const { events } = feed(['[1,', '2]']);
        assert.deepEqual(events.filter((e) => e.event === 'raw').map((e: any) => e.data), ['[1,', '2]']);
        const last = events[events.length - 1] as any;
        assert.equal(last.event, 'end');
        assert.equal(last.offset, 4);
    });

    it('reports a flush-time error through the callback', () => {
        const { error } = feed(['[1,'], {});
        assert.ok(error instanceof SyntaxError);
    });

    it('reports a transform-time syntax error through the callback', () => {
        const { error } = feed(['[1', ' x]']);
        assert.ok(error instanceof SyntaxError);
        assert.match(error!.message, /Expected ',' or '\]'/);
    });

    it('marks the JSON span with n1/n2 and passes trailing data through as raw', () => {
        const parser = new RecordingParser({ expectContaminated: 'object' });
        parser.resume();
        const marks: [string, number][] = [];
        parser.on('n1', (n) => marks.push(['n1', n]));
        parser.on('n2', (n) => marks.push(['n2', n]));
        const noop = () => undefined;
        parser._transform(Buffer.from('xx{"a":1}yy'), 'utf8', noop);
        parser._transform(Buffer.from('zz'), 'utf8', noop);
        parser._flush(noop);

        assert.deepEqual(marks, [['n1', 2], ['n2', 8]]);
        assert.equal(parser.n1, 2);
        assert.equal(parser.n2, 8);
        assert.deepEqual(JSONAccumulation.parse(parser.events), { a: 1 });
        assert.deepEqual(parser.events.filter((e) => e.event === 'raw').map((e: any) => e.data), ['xx{"a":1}yy', 'zz']);
    });

    it('accepts Buffer writes through the Writable API', async () => {
        const parser = new JSONParserStream(ABRUPT);
        const events: JSONParserEvent[] = [];
        parser.on('data', (e) => events.push(e));
        parser.on('error', () => undefined);
        assert.doesNotThrow(() => parser.write(Buffer.from('{"a":1}')));
        parser.end();
        await once(parser, 'end', { signal: AbortSignal.timeout(10_000) });
        assert.deepEqual(JSONAccumulation.parse(events), { a: 1 });
    });

    it('works through pipe() with strings and split multi-byte characters', async () => {
        const doc = '{"s":"héllo 😀","n":[1,2.5e+2]}';
        const buf = Buffer.from(doc, 'utf-8');
        const parser = new JSONParserStream();
        const events: JSONParserEvent[] = [];
        parser.on('data', (e) => events.push(e));
        // split inside the emoji (bytes 13..16), then mix in string and empty chunks
        Readable.from([buf.subarray(0, 15), buf.subarray(15, 17), '', buf.subarray(17).toString('utf-8')], { objectMode: false })
            .pipe(parser);
        await once(parser, 'end', { signal: AbortSignal.timeout(10_000) });
        assert.deepEqual(JSONAccumulation.parse(events), JSON.parse(doc));
        const raws = events.filter((e) => e.event === 'raw').map((e: any) => e.data);
        assert.equal(raws.join(''), doc);
        assert.ok(raws.every((r) => !r.includes('\ufffd')));
    });

    it('emits a stream error for invalid JSON written through the stream API', async () => {
        const parser = new JSONParserStream();
        parser.resume();
        parser.write('{"a":');
        parser.end('}');
        const [err] = await once(parser, 'error', { signal: AbortSignal.timeout(10_000) });
        assert.ok(err instanceof SyntaxError);
    });

    describe('encoding option', () => {
        it('decodes Buffer input in the given encoding', async () => {
            const doc = '{"k":"日本語テキスト"}';
            for (const [encoding, bytes] of [
                ['utf-16le', Buffer.from(doc, 'utf16le')],
                ['shift_jis', Buffer.from('7b226b223a2293fa967b8cea8365834c83588367227d', 'hex')],
            ] as const) {
                const parser = new JSONParserStream({ encoding });
                const events: JSONParserEvent[] = [];
                parser.on('data', (e) => events.push(e));
                // byte-by-byte, so every multi-byte character is split
                Readable.from(Array.from(bytes, (b) => Buffer.from([b]))).pipe(parser);
                await once(parser, 'end', { signal: AbortSignal.timeout(10_000) });
                assert.equal(JSONAccumulation.parse(events).k, '日本語テキスト', encoding);
                assert.equal(events.filter((e) => e.event === 'raw').map((e: any) => e.data).join(''), new TextDecoder(encoding).decode(bytes), encoding);
            }
        });

        it('never decodes string input', async () => {
            const parser = new JSONParserStream({ encoding: 'utf-16le' });
            const events: JSONParserEvent[] = [];
            parser.on('data', (e) => events.push(e));
            parser.end('{"k":"é"}');
            await once(parser, 'end', { signal: AbortSignal.timeout(10_000) });
            assert.deepEqual(JSONAccumulation.parse(events), { k: 'é' });
        });

        it('rejects unknown encodings at construction', () => {
            assert.throws(() => new JSONParserStream({ encoding: 'no-such-charset' }), RangeError);
        });

        it('defaults to utf-8', () => {
            assert.equal(new JSONParserStream().encoding, 'utf-8');
        });
    });
});

describe('JSONAccumulation', () => {
    const input = '{"a":"xy","b":12,"c":[true,{"d":null}],"e":"é"}';

    it('narrows to a focus path given as string or array', () => {
        const events = JSONParserStream.parse(input, ABRUPT);
        assert.deepEqual(JSONAccumulation.parse(events, 'c[1]'), { d: null });
        assert.equal(JSONAccumulation.parse(events, ['c', '0']), true);
        assert.equal(JSONAccumulation.parse(events, 'a'), 'xy');
        assert.equal(JSONAccumulation.parse(events, 'nope.nada'), undefined);
    });

    it('emits focus and blur around the focused node', () => {
        const events = JSONParserStream.parse(input, ABRUPT);
        const acc = new JSONAccumulation('c');
        const seen: string[] = [];
        acc.on('focus', () => seen.push('focus'));
        acc.on('blur', () => seen.push('blur'));
        for (const e of events) {
            acc.evRoutine(e);
        }
        assert.deepEqual(seen, ['focus', 'blur']);
        assert.deepEqual(acc.accumulated, [true, { d: null }]);
    });

    it('records character and byte offsets of containers and strings', () => {
        const events = JSONParserStream.parse(input, ABRUPT);
        const acc = JSONAccumulation.parseWithOffsetMetadata(events);
        assert.deepEqual(acc.accumulated, JSON.parse(input));
        const meta = acc.offsetMetadata!;
        assert.equal(Reflect.getMetadata('json:offset', acc.accumulated), meta);

        const slice = (p: string) => {
            const m = meta.query(p)!;
            assert.ok(m, p);

            return input.slice(m.startOffset, m.endOffset);
        };
        assert.equal(slice('a'), 'xy');
        assert.equal(slice('c'), '[true,{"d":null}]');
        assert.equal(slice('c[1]'), '{"d":null}');
        assert.equal(slice('e'), 'é');
        const e = meta.queryPath('e')!;
        assert.equal(e.endByteOffset - e.startByteOffset, 2);
        assert.equal(meta.query('zz'), undefined);
    });

    it('records offsets of number/boolean/null values', () => {
        const acc = JSONAccumulation.parseWithOffsetMetadata(JSONParserStream.parse(input, ABRUPT));
        const m = acc.offsetMetadata!.query('b');
        assert.ok(m);
        assert.equal(input.slice(m.startOffset, m.endOffset), '12');
    });

    it('works as a stream: snapshots, final value and raw passthrough', async () => {
        const { events } = feed(['{"a":[1,', '2],"b":"x"}']);
        const acc = new JSONAccumulation();
        const pushed: any[] = [];
        const raws: string[] = [];
        let final: any;
        acc.on('data', (v) => pushed.push(structuredClone(v)));
        acc.on('raw', (r) => raws.push(r));
        acc.on('final', (v) => {
            final = v;
        });
        Readable.from(events).pipe(acc);
        await once(acc, 'end', { signal: AbortSignal.timeout(10_000) });

        assert.deepEqual(final, { a: [1, 2], b: 'x' });
        assert.ok(pushed.length >= 1);
        assert.deepEqual(pushed[pushed.length - 1], { a: [1, 2], b: 'x' });
        assert.deepEqual(raws, ['{"a":[1,', '2],"b":"x"}']);
    });

    it('does not emit final when the focus never matches', async () => {
        const acc = new JSONAccumulation('missing');
        let finals = 0;
        acc.on('final', () => finals++);
        acc.resume();
        Readable.from(JSONParserStream.parse('{"a":1}', ABRUPT)).pipe(acc);
        await once(acc, 'end', { signal: AbortSignal.timeout(10_000) });
        assert.equal(finals, 0);
    });
});
