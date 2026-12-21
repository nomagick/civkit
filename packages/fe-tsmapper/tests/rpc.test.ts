import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { CivTemplateMapper, JsonRpcConnection, SpanMapKind } from '@civkit/fe-tsmapper';

function frame(message: object): Buffer {
    const body = Buffer.from(JSON.stringify(message), 'utf8');

    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

function connect() {
    const input = new PassThrough();
    const output = new PassThrough();
    const responses: any[] = [];
    let buffer = Buffer.alloc(0);
    output.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (; ;) {
            const headerEnd = buffer.indexOf('\r\n\r\n');
            if (headerEnd < 0) {
                return;
            }
            const length = Number(buffer.subarray(0, headerEnd).toString('ascii').split(':')[1]);
            if (buffer.length < headerEnd + 4 + length) {
                return;
            }
            responses.push(JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8')));
            buffer = buffer.subarray(headerEnd + 4 + length);
        }
    });
    const connection = new JsonRpcConnection(input, output);

    return { input, responses, connection };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('JsonRpcConnection', () => {
    it('answers framed requests, even split across chunks', async () => {
        const { input, responses, connection } = connect();
        connection.onRequest('echo', (params) => params).listen();
        const bytes = Buffer.concat([frame({ jsonrpc: '2.0', id: 1, method: 'echo', params: { s: 'é' } }), frame({ jsonrpc: '2.0', id: 2, method: 'echo', params: 2 })]);
        for (let i = 0; i < bytes.length; i += 7) {
            input.write(bytes.subarray(i, i + 7));
        }
        await tick();
        assert.deepEqual(responses, [
            { jsonrpc: '2.0', id: 1, result: { s: 'é' } },
            { jsonrpc: '2.0', id: 2, result: 2 },
        ]);
    });

    it('reports unknown methods and failing handlers, and ignores notifications', async () => {
        const { input, responses, connection } = connect();
        connection.onRequest('fail', () => {
            throw new Error('nope');
        }).listen();
        const stderrWrite = process.stderr.write;
        process.stderr.write = () => true;
        try {
            input.write(frame({ jsonrpc: '2.0', method: 'fail' }));
            input.write(frame({ jsonrpc: '2.0', id: 3, method: 'missing' }));
            input.write(frame({ jsonrpc: '2.0', id: 4, method: 'fail' }));
            await tick();
        } finally {
            process.stderr.write = stderrWrite;
        }
        assert.equal(responses.length, 2);
        assert.equal(responses[0].error.code, -32601);
        assert.deepEqual(responses[1], { jsonrpc: '2.0', id: 4, error: { code: -32603, message: 'nope' } });
    });
});

describe('CivTemplateMapper', () => {
    it('prefers UTF-16 positions', () => {
        const mapper = new CivTemplateMapper();
        assert.equal(mapper.initialize({ positionEncodings: ['utf-8', 'utf-16'] }).positionEncoding, 'utf-16');
    });

    it('converts positions to UTF-8 when that is all the host accepts', () => {
        const mapper = new CivTemplateMapper();
        assert.equal(mapper.initialize({ positionEncodings: ['utf-8'] }).positionEncoding, 'utf-8');
        mapper.openProject({ configFileName: '', projectHandle: 'p', compilerOptions: {} });
        const content = '<p title="é😀">{{ name }}</p>';
        const result = mapper.transform({ fileName: '/x/a.html', content, projectHandle: 'p' });
        const bytes = Buffer.from(content, 'utf8');
        const verbatim = result.mappings!.filter((m) => m[4] === SpanMapKind.Verbatim);
        assert.ok(verbatim.some(([, , oStart, oLength]) => bytes.subarray(oStart, oStart + oLength).toString('utf8') === 'name'));
    });

    it('rejects invalid options', () => {
        const mapper = new CivTemplateMapper();
        const result = mapper.openProject({ configFileName: '', projectHandle: 'p', compilerOptions: {}, options: { tags: 'html' } });
        assert.deepEqual(result.optionDiagnostics?.map((d) => d.path), [['tags']]);
    });
});
