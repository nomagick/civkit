import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { EventStream } from '@civkit/core/event-stream';

async function render(items: any[]) {
    const s = new EventStream();
    const bufs: Buffer[] = [];
    s.on('data', (b: Buffer) => bufs.push(b));
    const ended = new Promise((resolve, reject) => {
        s.once('end', resolve);
        s.once('error', reject);
    });
    for (const x of items) {
        s.write(x);
    }
    s.end();
    await ended;

    return { text: Buffer.concat(bufs).toString('utf-8'), bufs };
}

describe('EventStream', () => {
    it('renders {event, data} objects as named SSE events', async () => {
        const { text } = await render([{ event: 'ping', data: { a: 1 } }]);
        assert.equal(text, 'event: ping\ndata: {"a":1}\n\n');
    });

    it('renders other values as unnamed data events (JSON encoded)', async () => {
        const { text } = await render([{ a: 'b' }, 'str', 42, [1, 2], true]);
        assert.equal(text, [
            'data: {"a":"b"}\n\n',
            'data: "str"\n\n',
            'data: 42\n\n',
            'data: [1,2]\n\n',
            'data: true\n\n',
        ].join(''));
    });

    it('treats objects with extra keys besides event/data as plain data', async () => {
        const { text } = await render([{ event: 'x', data: 1, id: 3 }, { event: 'only' }]);
        assert.equal(text, 'data: {"event":"x","data":1,"id":3}\n\ndata: {"event":"only"}\n\n');
    });

    it('escapes newlines in data so each event stays on one data line', async () => {
        const { text } = await render([{ event: 'e', data: 'a\nb' }]);
        assert.equal(text, 'event: e\ndata: "a\\nb"\n\n');
    });

    it('emits Buffers on the readable side', async () => {
        const { bufs } = await render([1]);
        assert.ok(bufs.length > 0);
        assert.ok(bufs.every((b) => Buffer.isBuffer(b)));
    });
});
