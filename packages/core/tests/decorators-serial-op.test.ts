import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { serialOperation, globalSerialOperation } from '@civkit/core/decorators';

const tick = () => new Promise((r) => setImmediate(r));
const LANE = Symbol('lane');
const GLOBAL_LANE = Symbol('global lane');

class S {
    log: string[] = [];

    async step(name: string, ms: number, fail = false) {
        this.log.push(`start ${name}`);
        await new Promise((r) => setTimeout(r, ms));
        this.log.push(`end ${name}`);
        if (fail) {
            throw new Error(`fail ${name}`);
        }

        return name;
    }

    @serialOperation()
    a(name: string, ms: number, fail = false) {
        return this.step(name, ms, fail);
    }

    @serialOperation(LANE)
    b(name: string, ms: number) {
        return this.step(name, ms);
    }

    @serialOperation(LANE)
    c(name: string, ms: number) {
        return this.step(name, ms);
    }

    @globalSerialOperation(GLOBAL_LANE)
    g(name: string, ms: number) {
        return this.step(name, ms);
    }
}

describe('@serialOperation', () => {
    it('serializes calls on one instance in call order', async () => {
        const s = new S();
        const results = await Promise.all([s.a('1', 15), s.a('2', 1), s.a('3', 5)]);
        assert.deepEqual(results, ['1', '2', '3']);
        assert.deepEqual(s.log, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
    });

    it('a failure rejects only its own call and does not block the lane', async () => {
        const s = new S();
        const p1 = s.a('1', 2, true);
        const p2 = s.a('2', 1);
        await assert.rejects(p1, /fail 1/);
        assert.equal(await p2, '2');
        assert.deepEqual(s.log, ['start 1', 'end 1', 'start 2', 'end 2']);
    });

    it('methods sharing a symbol share a lane', async () => {
        const s = new S();
        await Promise.all([s.b('b', 10), s.c('c', 1)]);
        assert.deepEqual(s.log, ['start b', 'end b', 'start c', 'end c']);
    });

    it('different instances run concurrently', async () => {
        const s1 = new S();
        const s2 = new S();
        const p1 = s1.a('x', 10);
        const p2 = s2.a('y', 10);
        await tick();
        assert.deepEqual(s1.log, ['start x']);
        assert.deepEqual(s2.log, ['start y']);
        await Promise.all([p1, p2]);
    });

    it('renames and validates', () => {
        assert.equal(S.prototype.a.name, 'serialOperationDecoratedA');
        assert.throws(() => serialOperation()({}, 'x', { value: 1 }), /Invalid use of serial operation/);
        assert.throws(() => serialOperation('nope' as any)({}, 'x', { value: () => 0 }), /Invalid use/);
    });
});

describe('@globalSerialOperation', () => {
    it('serializes across instances', async () => {
        const s1 = new S();
        const s2 = new S();
        const order: string[] = [];
        const p1 = s1.g('1', 10).then((x) => order.push(x));
        const p2 = s2.g('2', 1).then((x) => order.push(x));
        await tick();
        assert.deepEqual(s1.log, ['start 1']);
        assert.deepEqual(s2.log, []);
        await Promise.all([p1, p2]);
        assert.deepEqual(order, ['1', '2']);
    });

    it('renames and validates', () => {
        assert.equal(S.prototype.g.name, 'globalSerialOperationDecoratedG');
        assert.throws(() => globalSerialOperation()({}, 'x', { value: 1 }), /Invalid use of global serial operation/);
    });
});
