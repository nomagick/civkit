import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';

import { ObjectId, Decimal128, MongoClientOptions } from 'mongodb';
import { AbstractMongoDB, AbstractMongoCollection, AbstractMongoCappedCollection } from '@civkit/mongo';

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = () => logger;

    return logger;
}

/**
 * A mongo service that never really connects: it installs an (unconnected) driver client and declares ready.
 * Driver Db/Collection objects can be created without a server; their network methods get mocked per test.
 */
class OfflineMongo extends AbstractMongoDB {
    url = 'mongodb://127.0.0.1:1/civkit_test_db';
    options?: MongoClientOptions = {};
    logger = makeLogger();

    override async init() {
        this.resetClient();
        this.emit('ready');
    }
}

interface Thing {
    _id: ObjectId;
    name?: string;
    nested?: any;
    createdAt?: Date;
    updatedAt?: Date;
    [k: string]: any;
}

class ThingCollection extends AbstractMongoCollection<Thing> {
    collectionName = 'things';
    logger = makeLogger();

    constructor(public mongo: OfflineMongo) {
        super(mongo);
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class CappedThingCollection extends AbstractMongoCappedCollection<Thing> {
    collectionName = 'capped_things';
    collectionSize = 4096;
    logger = makeLogger();

    constructor(public mongo: OfflineMongo) {
        super(mongo);
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

function okResult(value: any) {
    return { ok: 1, value, lastErrorObject: { n: value ? 1 : 0 } };
}

let mongo: OfflineMongo;
let things: ThingCollection;

beforeEach(async () => {
    mongo = new OfflineMongo();
    things = new ThingCollection(mongo);
    await things.serviceReady();
});

afterEach(() => {
    mock.restoreAll();
});

describe('AbstractMongoCollection: lifecycle', () => {
    it('depends on the mongo service and binds the named collection on init', () => {
        assert.equal(mongo.serviceStatus, 'ready');
        assert.equal(things.serviceStatus, 'ready');
        assert.equal(things.collection.collectionName, 'things');
        assert.equal(things.collection.dbName, 'civkit_test_db');
    });

    it('picks up a mongo instance living on the prototype as dependency', async () => {
        const m = new OfflineMongo();
        class ProtoCollection extends AbstractMongoCollection<Thing> {
            collectionName = 'proto';
            declare mongo: OfflineMongo;
            logger = makeLogger();
            override async init() {
                await super.init();
                this.emit('ready');
            }
        }
        (ProtoCollection.prototype as any).mongo = m;
        const c = new ProtoCollection();
        assert.equal(m.serviceStatus, 'init');
        await c.serviceReady();
        assert.equal(m.serviceStatus, 'ready');
        assert.equal(c.collection.collectionName, 'proto');
    });

    it('becomes crippled when mongo is crippled (once per init)', async () => {
        const crippled = mock.fn();
        things.on('crippled', crippled);
        mongo.emit('crippled');
        assert.equal(crippled.mock.callCount(), 1);
        assert.equal(things.serviceStatus, 'crippled');
        mongo.emit('crippled');
        assert.equal(crippled.mock.callCount(), 1, 'listener is registered with once()');
    });
});

describe('AbstractMongoCollection: indexes and collection setup', () => {
    it('createIndexes() warns and does nothing without indexes', async () => {
        const createIndex = mock.method(things.collection, 'createIndex', async () => 'x');
        await things.createIndexes();
        assert.equal(createIndex.mock.callCount(), 0);
        assert.equal(things.logger.warn.mock.callCount(), 1);
        assert.match(things.logger.warn.mock.calls[0].arguments[0], /No indexes defined for ThingCollection\(things\)/);
    });

    it('createIndexes() skips existing indexes and creates the rest with merged options', async () => {
        things.indexes = [
            ['by_name', { name: 1 }],
            ['by_date', { createdAt: -1 }, { expireAfterSeconds: 60, name: 'ignored' } as any],
        ];
        const exists = mock.method(things.collection, 'indexExists', async (name: string) => name === 'by_name');
        const createIndex = mock.method(things.collection, 'createIndex', async (_spec: any, opts: any) => opts.name);

        await things.createIndexes({ background: true, expireAfterSeconds: 1 });

        assert.deepEqual(exists.mock.calls.map((c) => c.arguments[0]), ['by_name', 'by_date']);
        assert.equal(createIndex.mock.callCount(), 1);
        assert.deepEqual(createIndex.mock.calls[0].arguments[0], { createdAt: -1 });
        assert.deepEqual(createIndex.mock.calls[0].arguments[1], { background: true, expireAfterSeconds: 60, name: 'by_date' });
        const infos = things.logger.info.mock.calls.map((c: any) => c.arguments[0]);
        assert.ok(infos.some((x: string) => /by_name .* already exists/.test(x)));
        assert.ok(infos.includes('Created 1 indexes for ThingCollection(things)'));
    });

    it('ensureCollection() does nothing when the collection exists', async () => {
        const list = mock.method(mongo.db, 'listCollections', () => ({ toArray: async () => [{ name: 'things' }] }) as any);
        const create = mock.method(mongo.db, 'createCollection', async () => undefined as any);
        const session = {} as any;
        await things.ensureCollection({ session });
        assert.deepEqual(list.mock.calls[0].arguments[0], { name: 'things' });
        assert.deepEqual(list.mock.calls[0].arguments[1], { nameOnly: true, session });
        assert.equal(create.mock.callCount(), 0);
    });

    it('ensureCollection() creates a missing collection with the given options', async () => {
        mock.method(mongo.db, 'listCollections', () => ({ toArray: async () => [] }) as any);
        const create = mock.method(mongo.db, 'createCollection', async () => undefined as any);
        const opts = { validationLevel: 'off' as const };
        await things.ensureCollection(opts);
        assert.equal(create.mock.callCount(), 1);
        assert.deepEqual(create.mock.calls[0].arguments, ['things', opts]);
    });
});

describe('AbstractMongoCappedCollection', () => {
    let capped: CappedThingCollection;
    beforeEach(async () => {
        capped = new CappedThingCollection(mongo);
        await capped.serviceReady();
    });

    it('ensureCollection() creates a capped collection with the configured size', async () => {
        mock.method(mongo.db, 'listCollections', () => ({ toArray: async () => [] }) as any);
        const create = mock.method(mongo.db, 'createCollection', async () => undefined as any);
        await capped.ensureCollection();
        assert.deepEqual(create.mock.calls[0].arguments, ['capped_things', { capped: true, size: 4096 }]);
    });

    it('ensureCollection() accepts an existing capped collection of the right size', async () => {
        mock.method(mongo.db, 'listCollections', () => ({
            toArray: async () => [{ name: 'capped_things', options: { capped: true, size: 4096 } }]
        }) as any);
        const create = mock.method(mongo.db, 'createCollection', async () => undefined as any);
        await capped.ensureCollection();
        assert.equal(create.mock.callCount(), 0);
    });

    it('ensureCollection() rejects an existing non-capped collection', async () => {
        mock.method(mongo.db, 'listCollections', () => ({
            toArray: async () => [{ name: 'capped_things', options: {} }]
        }) as any);
        await assert.rejects(capped.ensureCollection(), /supposed to be a capped collection/);
    });

    it('ensureCollection() rejects a capped collection with a different size', async () => {
        mock.method(mongo.db, 'listCollections', () => ({
            toArray: async () => [{ name: 'capped_things', options: { capped: true, size: 1 } }]
        }) as any);
        await assert.rejects(capped.ensureCollection(), /supposed to have size 4096 however it has size 1/);
    });

    describe('simpleTail()', () => {
        function setupCursors() {
            const cursors: PassThrough[] = [];
            const find = mock.method(capped.collection, 'find', () => {
                const s = new PassThrough({ objectMode: true });
                cursors.push(s);

                return { stream: () => s } as any;
            });

            return { cursors, find };
        }

        async function next(stream: Readable) {
            const [data] = await once(stream, 'data');

            return data;
        }

        it('pipes a tailable cursor and resumes after the last seen _id when the cursor closes', async () => {
            const { cursors, find } = setupCursors();
            const tail = await capped.simpleTail({ kind: 'a' }, { batchSize: 7, tailable: false } as any);
            tail.pause();

            assert.equal(find.mock.callCount(), 1);
            assert.deepEqual(find.mock.calls[0].arguments[0], { kind: 'a' });
            assert.deepEqual(find.mock.calls[0].arguments[1], {
                sort: { $natural: 1 }, batchSize: 7, tailable: true, awaitData: true, noCursorTimeout: true,
            });

            const id1 = new ObjectId();
            const p1 = next(tail);
            tail.resume();
            cursors[0].write({ _id: id1, kind: 'a' });
            assert.equal((await p1)._id, id1);

            cursors[0].destroy();
            await once(cursors[0], 'close');
            assert.equal(find.mock.callCount(), 2);
            assert.deepEqual(find.mock.calls[1].arguments[0], { kind: 'a', _id: { $gt: id1 } });

            const id2 = new ObjectId();
            const p2 = next(tail);
            cursors[1].write({ _id: id2, kind: 'a' });
            assert.equal((await p2)._id, id2);

            tail.destroy();
            await once(cursors[1], 'close');
            await new Promise((r) => setImmediate(r));
            assert.equal(find.mock.callCount(), 2, 'no more rotation after the tail is closed');
        });

        it('does not override an explicit _id condition and allows overriding sort', async () => {
            const { cursors, find } = setupCursors();
            const tail = await capped.simpleTail({ _id: { $gte: 1 } } as any, { sort: { _id: 1 } } as any);
            assert.deepEqual((find.mock.calls[0]!.arguments as any[])[1].sort, { _id: 1 });
            const p = next(tail);
            cursors[0].write({ _id: 5 });
            await p;
            cursors[0].destroy();
            await once(cursors[0], 'close');
            assert.deepEqual(find.mock.calls[1]!.arguments[0], { _id: { $gte: 1 } });
            tail.destroy();
            await once(tail, 'close');
        });
    });
});

describe('AbstractMongoCollection: reads', () => {
    it('get() queries by _id and maps null to undefined', async () => {
        const id = new ObjectId();
        const findOne = mock.method(things.collection, 'findOne', async () => null);
        assert.equal(await things.get(id), undefined);
        assert.deepEqual(findOne.mock.calls[0].arguments[0], { _id: id });

        findOne.mock.mockImplementation(async () => ({ _id: id, name: 'x' }) as any);
        assert.deepEqual(await things.get(id), { _id: id, name: 'x' });
    });

    it('getForModification() returns a deepCreate copy that does not mutate the fetched doc', async () => {
        const id = new ObjectId();
        const doc = { _id: id, name: 'x', nested: { a: 1, ref: new ObjectId() } };
        mock.method(things.collection, 'findOne', async () => doc as any);
        const r = await things.getForModification(id);
        assert.ok(r);
        assert.equal(r._id, id);
        assert.equal(r.nested.ref, doc.nested.ref);
        r.nested.a = 2;
        r.name = 'y';
        assert.equal(doc.nested.a, 1);
        assert.equal(doc.name, 'x');
    });

    it('getForModification() passes through a missing doc', async () => {
        mock.method(things.collection, 'findOne', async () => null);
        assert.equal(await things.getForModification(new ObjectId()), undefined);
    });

    it('findOne() passes query and options and maps null to undefined', async () => {
        const findOne = mock.method(things.collection, 'findOne', async () => null);
        const opts = { projection: { name: 1 } };
        assert.equal(await things.findOne({ name: 'x' }, opts), undefined);
        assert.deepEqual(findOne.mock.calls[0].arguments, [{ name: 'x' }, opts]);
    });

    it('count() delegates to countDocuments', async () => {
        const count = mock.method(things.collection, 'countDocuments', async () => 3);
        assert.equal(await things.count({ name: 'x' }, { limit: 5 }), 3);
        assert.deepEqual(count.mock.calls[0].arguments, [{ name: 'x' }, { limit: 5 }]);
    });

    it('simpleFind() and simpleAggregate() return arrays', async () => {
        const find = mock.method(things.collection, 'find', () => ({ toArray: async () => [{ a: 1 }] }) as any);
        const agg = mock.method(things.collection, 'aggregate', () => ({ toArray: async () => [{ n: 2 }] }) as any);
        assert.deepEqual(await things.simpleFind({ a: 1 }, { limit: 1 }), [{ a: 1 }]);
        assert.deepEqual(find.mock.calls[0].arguments, [{ a: 1 }, { limit: 1 }]);
        const pipeline = [{ $match: {} }];
        assert.deepEqual(await things.simpleAggregate(pipeline, { allowDiskUse: true }), [{ n: 2 }]);
        assert.deepEqual(agg.mock.calls[0].arguments, [pipeline, { allowDiskUse: true }]);
    });
});

describe('AbstractMongoCollection: writes', () => {
    it('findOneAndDelete() forces includeResultMetadata and unwraps the value', async () => {
        const del = mock.method(things.collection, 'findOneAndDelete', async () => okResult({ _id: 1 }) as any);
        assert.deepEqual(await things.findOneAndDelete({ name: 'x' }, { includeResultMetadata: false } as any), { _id: 1 });
        assert.deepEqual((del.mock.calls[0].arguments as any[])[1], { includeResultMetadata: true });

        del.mock.mockImplementation(async () => okResult(null) as any);
        assert.equal(await things.findOneAndDelete({ name: 'x' }), undefined);
    });

    it('updateOne() defaults to returnDocument "after", allows override and unwraps the value', async () => {
        const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({ _id: 1, n: 2 }) as any);
        const r = await things.updateOne({ _id: 1 } as any, { $set: { n: 2 } });
        assert.deepEqual(r, { _id: 1, n: 2 });
        assert.deepEqual(upd.mock.calls[0].arguments, [
            { _id: 1 }, { $set: { n: 2 } }, { returnDocument: 'after', includeResultMetadata: true },
        ]);

        await things.updateOne({ _id: 1 } as any, { $set: { n: 3 } }, { returnDocument: 'before', upsert: true });
        assert.deepEqual((upd.mock.calls[1].arguments as any[])[2], { returnDocument: 'before', upsert: true, includeResultMetadata: true });

        upd.mock.mockImplementation(async () => okResult(null) as any);
        assert.equal(await things.updateOne({}, { $set: { n: 1 } }), undefined);
    });

    it('updateOne()/upsertOne()/replaceOne()/set()/simpleSet()/save() throw lastErrorObject when not ok', async () => {
        const lastErrorObject = { code: 11000, errmsg: 'dup' };
        mock.method(things.collection, 'findOneAndUpdate', async () => ({ ok: 0, value: null, lastErrorObject }) as any);
        mock.method(things.collection, 'findOneAndReplace', async () => ({ ok: 0, value: null, lastErrorObject }) as any);
        const id = new ObjectId();
        for (const p of [
            things.updateOne({}, { $set: { a: 1 } }),
            things.upsertOne({}, { $set: { a: 1 } }),
            things.replaceOne({}, { name: 'x' } as any),
            things.set(id, { name: 'x' }),
            things.simpleSet(id, { name: 'x' }),
            things.save({ _id: id, name: 'x' }),
        ]) {
            await assert.rejects(p, (err) => err === lastErrorObject);
        }
    });

    it('upsertOne() and replaceOne() upsert by default', async () => {
        const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({ _id: 1 }) as any);
        const rep = mock.method(things.collection, 'findOneAndReplace', async () => okResult({ _id: 2 }) as any);
        assert.deepEqual(await things.upsertOne({ name: 'a' }, { $set: { b: 1 } }), { _id: 1 });
        assert.deepEqual((upd.mock.calls[0].arguments as any[])[2], { upsert: true, returnDocument: 'after', includeResultMetadata: true });
        assert.deepEqual(await things.replaceOne({ name: 'a' }, { name: 'b' } as any, { upsert: false }), { _id: 2 });
        assert.deepEqual(rep.mock.calls[0].arguments, [
            { name: 'a' }, { name: 'b' }, { upsert: false, returnDocument: 'after', includeResultMetadata: true },
        ]);
    });

    it('updateMany() delegates', async () => {
        const res = { matchedCount: 2 };
        const upd = mock.method(things.collection, 'updateMany', async () => res as any);
        assert.equal(await things.updateMany({ a: 1 }, { $set: { b: 2 } }, { upsert: false }), res);
        assert.deepEqual(upd.mock.calls[0].arguments, [{ a: 1 }, { $set: { b: 2 } }, { upsert: false }]);
    });

    it('insertOne() assigns the inserted _id back to the doc', async () => {
        const id = new ObjectId();
        mock.method(things.collection, 'insertOne', async () => ({ acknowledged: true, insertedId: id }) as any);
        const doc: any = { name: 'x' };
        const r = await things.insertOne(doc);
        assert.equal(r, doc);
        assert.equal(doc._id, id);
    });

    it('insertMany() assigns inserted ids by index', async () => {
        const ids = [new ObjectId(), new ObjectId()];
        mock.method(things.collection, 'insertMany', async () => ({ insertedIds: { 0: ids[0], 1: ids[1] } }) as any);
        const docs: any[] = [{ name: 'a' }, { name: 'b' }];
        const r = await things.insertMany(docs);
        assert.equal(r, docs);
        assert.equal(docs[0]._id, ids[0]);
        assert.equal(docs[1]._id, ids[1]);
    });

    it('create() stamps createdAt and updatedAt with the same date', async () => {
        const ins = mock.method(things.collection, 'insertOne', async () => ({ insertedId: new ObjectId() }) as any);
        const r = await things.create({ name: 'x' }, { comment: 'c' });
        const sent: any = ins.mock.calls[0].arguments[0];
        assert.equal(sent.name, 'x');
        assert.ok(sent.createdAt instanceof Date);
        assert.equal(sent.createdAt, sent.updatedAt);
        assert.deepEqual(ins.mock.calls[0].arguments[1], { comment: 'c' });
        assert.ok(r._id instanceof ObjectId);
    });

    describe('set()', () => {
        it('upserts by _id with a vectorized $set, updatedAt and $setOnInsert createdAt', async () => {
            const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({ _id: 1 }) as any);
            const id = new ObjectId();
            const r = await things.set(id, { name: 'x', nested: { a: 1, b: { c: 2 } } });
            assert.deepEqual(r, { _id: 1 });
            const [filter, update, options] = upd.mock.calls[0].arguments as any[];
            assert.deepEqual(filter, { _id: id });
            assert.deepEqual(Object.keys(update.$set).sort(), ['name', 'nested.a', 'nested.b.c', 'updatedAt']);
            assert.equal(update.$set['nested.b.c'], 2);
            assert.ok(update.$set.updatedAt instanceof Date);
            assert.equal(update.$setOnInsert.createdAt, update.$set.updatedAt);
            assert.deepEqual(options, { upsert: true, returnDocument: 'after', includeResultMetadata: true });
        });

        it('keeps BSON values nested two levels deep intact in $set', async () => {
            const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({}) as any);
            const ref = new ObjectId();
            const amount = Decimal128.fromString('9.99');
            await things.set(new ObjectId(), { nested: { level1: { ref, amount } } });
            const update: any = upd.mock.calls[0].arguments[1];
            assert.equal(update.$set['nested.level1.ref'], ref);
            assert.ok(update.$set['nested.level1.ref'] instanceof ObjectId);
            assert.equal(update.$set['nested.level1.amount'], amount);
        });

        it('passes caller options but keeps includeResultMetadata', async () => {
            const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({}) as any);
            await things.set(new ObjectId(), { name: 'x' }, { upsert: false, returnDocument: 'before', includeResultMetadata: false });
            assert.deepEqual((upd.mock.calls[0].arguments as any[])[2], { upsert: false, returnDocument: 'before', includeResultMetadata: true });
        });

        it('on a getForModification() copy, only sends what was modified', async () => {
            const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({}) as any);
            const id = new ObjectId();
            mock.method(things.collection, 'findOne', async () => ({ _id: id, nested: { a: 1, b: 2 } }) as any);
            const doc = await things.getForModification(id);
            doc!.nested.a = 5;
            await things.set(id, { nested: doc!.nested });
            const update: any = upd.mock.calls[0].arguments[1];
            assert.equal(update.$set['nested.a'], 5);
            assert.ok(!('nested.b' in update.$set), 'untouched inherited leaves are not re-sent');
        });
    });

    it('simpleSet() sets top-level fields as-is and omits _id', async () => {
        const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({ ok: true }) as any);
        const id = new ObjectId();
        await things.simpleSet(id, { _id: new ObjectId(), name: 'x', nested: { a: 1 } });
        const [filter, update, options] = upd.mock.calls[0].arguments as any[];
        assert.deepEqual(filter, { _id: id });
        assert.deepEqual(Object.keys(update.$set).sort(), ['name', 'nested', 'updatedAt']);
        assert.deepEqual(update.$set.nested, { a: 1 });
        assert.equal(update.$setOnInsert.createdAt, update.$set.updatedAt);
        assert.deepEqual(options, { upsert: true, returnDocument: 'after', includeResultMetadata: true });
    });

    it('save() upserts by _id with $set of everything else', async () => {
        const upd = mock.method(things.collection, 'findOneAndUpdate', async () => okResult({ saved: 1 }) as any);
        const id = new ObjectId();
        assert.deepEqual(await things.save({ _id: id, name: 'x', nested: { a: 1 } }), { saved: 1 });
        assert.deepEqual(upd.mock.calls[0].arguments, [
            { _id: id }, { $set: { name: 'x', nested: { a: 1 } } },
            { upsert: true, returnDocument: 'after', includeResultMetadata: true },
        ]);
    });

    it('clear(), del(), deleteOne() and deleteMany() delegate', async () => {
        const res = { deletedCount: 1 };
        const delOne = mock.method(things.collection, 'deleteOne', async () => res as any);
        const delMany = mock.method(things.collection, 'deleteMany', async () => res as any);
        const id = new ObjectId();
        assert.equal(await things.clear(id), res);
        assert.equal(await things.del(id), res);
        assert.equal(await things.deleteOne({ name: 'x' }, { comment: 'c' }), res);
        assert.equal(await things.deleteMany({ name: 'y' }, { comment: 'd' }), res);
        assert.deepEqual(delOne.mock.calls.map((c) => c.arguments), [
            [{ _id: id }], [{ _id: id }], [{ name: 'x' }, { comment: 'c' }],
        ]);
        assert.deepEqual(delMany.mock.calls[0].arguments, [{ name: 'y' }, { comment: 'd' }]);
    });
});

describe('AbstractMongoCollection: withTransaction()', () => {
    /**
     * Fake session. Like the real driver, `withTransaction` keeps calling the callback while it throws
     * (up to `driverRetries` times), and resolves when the callback resolves.
     */
    function fakeSession(driverRetries = 1000) {
        const session: any = {
            hasEnded: false,
            withTransaction: mock.fn(async (fn: (s: any) => Promise<any>) => {
                let attempts = 0;
                for (; ;) {
                    attempts++;
                    try {
                        await fn(session);

                        return;
                    } catch (err) {
                        if (attempts >= driverRetries) {
                            throw err;
                        }
                    }
                }
            }),
            abortTransaction: mock.fn(async () => undefined),
            endSession: mock.fn(async () => {
                session.hasEnded = true;
            }),
        };

        return session;
    }

    it('returns the callback result and ends the session', async () => {
        const session = fakeSession();
        const create = mock.method(mongo, 'createSession', () => session);
        const opts = { maxTries: 3, defaultTransactionOptions: { readPreference: 'primary' as any } };
        const fn = mock.fn(async (s: any) => {
            assert.equal(s, session);

            return 42;
        });
        assert.equal(await things.withTransaction(fn, opts), 42);
        assert.equal(create.mock.calls[0].arguments[0], opts);
        assert.equal(session.withTransaction.mock.calls[0].arguments[1], opts.defaultTransactionOptions);
        assert.equal(fn.mock.callCount(), 1);
        assert.equal(session.abortTransaction.mock.callCount(), 0);
        assert.deepEqual(session.endSession.mock.calls[0].arguments, [{ force: true, forceClear: true }]);
    });

    it('stops a retrying driver after maxTries and rethrows the last error annotated', async () => {
        const session = fakeSession();
        mock.method(mongo, 'createSession', () => session);
        let i = 0;
        const fn = mock.fn(async () => {
            throw new Error(`fail ${++i}`);
        });
        await assert.rejects(things.withTransaction(fn, { maxTries: 3 }), { message: 'fail 3 (after 3 tries)' });
        assert.equal(fn.mock.callCount(), 3);
        assert.equal(session.abortTransaction.mock.callCount(), 1);
        assert.equal(session.endSession.mock.callCount(), 1);
    });

    it('defaults to 30 tries', async () => {
        const session = fakeSession();
        mock.method(mongo, 'createSession', () => session);
        const fn = mock.fn(async () => {
            throw new Error('nope');
        });
        await assert.rejects(things.withTransaction(fn), { message: 'nope (after 30 tries)' });
        assert.equal(fn.mock.callCount(), 30);
    });

    it('succeeds when a retry succeeds', async () => {
        const session = fakeSession();
        mock.method(mongo, 'createSession', () => session);
        let i = 0;
        const r = await things.withTransaction(async () => {
            if (++i < 3) {
                throw new Error('transient');
            }

            return 'ok';
        }, { maxTries: 5 });
        assert.equal(r, 'ok');
        assert.equal(i, 3);
        assert.equal(session.abortTransaction.mock.callCount(), 0);
    });

    it('with maxTries 0, fails without calling the callback', async () => {
        const session = fakeSession();
        mock.method(mongo, 'createSession', () => session);
        const fn = mock.fn(async () => 1);
        await assert.rejects(things.withTransaction(fn, { maxTries: 0 }), { message: 'Transaction failed after 0 tries' });
        assert.equal(fn.mock.callCount(), 0);
    });

    it('propagates the error when the driver gives up, aborting the transaction', async () => {
        const session = fakeSession(1);
        mock.method(mongo, 'createSession', () => session);
        const err = new Error('fatal');
        await assert.rejects(things.withTransaction(async () => {
            throw err;
        }), err);
        assert.equal(session.abortTransaction.mock.callCount(), 1);
        assert.equal(session.endSession.mock.callCount(), 1);
    });

    it('swallows abort and endSession failures', async () => {
        const session = fakeSession(1);
        session.abortTransaction = mock.fn(async () => {
            throw new Error('abort failed');
        });
        session.endSession = mock.fn(async () => {
            throw new Error('end failed');
        });
        mock.method(mongo, 'createSession', () => session);
        const err = new Error('original');
        await assert.rejects(things.withTransaction(async () => {
            throw err;
        }), err);
        assert.equal(session.endSession.mock.callCount(), 1);

        const okSession = fakeSession();
        okSession.endSession = mock.fn(async () => {
            throw new Error('end failed');
        });
        mock.method(mongo, 'createSession', () => okSession);
        assert.equal(await things.withTransaction(async () => 'fine'), 'fine');
    });

    it('does not end an already ended session', async () => {
        const session = fakeSession();
        session.hasEnded = true;
        mock.method(mongo, 'createSession', () => session);
        await things.withTransaction(async () => 1);
        assert.equal(session.endSession.mock.callCount(), 0);
    });

    it('waits retryDelayMs between tries (not before the first)', async () => {
        const session = fakeSession();
        mock.method(mongo, 'createSession', () => session);
        const stamps: number[] = [];
        await assert.rejects(things.withTransaction(async () => {
            stamps.push(performance.now());
            throw new Error('x');
        }, { maxTries: 3, retryDelayMs: 25 }));
        assert.equal(stamps.length, 3);
        assert.ok(stamps[1] - stamps[0] >= 20, `gap ${stamps[1] - stamps[0]}`);
        assert.ok(stamps[2] - stamps[1] >= 20, `gap ${stamps[2] - stamps[1]}`);
    });
});

describe('AbstractMongoCollection: subscribe()', () => {
    function fakeStream() {
        return { closed: false, close: mock.fn(async () => undefined) };
    }

    it('with no arguments watches everything with fullDocument "updateLookup"', () => {
        const stream = fakeStream();
        const watch = mock.method(things.collection, 'watch', () => stream as any);
        assert.equal(things.subscribe(), stream);
        assert.deepEqual(watch.mock.calls[0].arguments, [[{ $match: {} }], { fullDocument: 'updateLookup' }]);
    });

    it('with an options object uses its query as $match and passes the options on', () => {
        const watch = mock.method(things.collection, 'watch', () => fakeStream() as any);
        things.subscribe({ query: { 'fullDocument.name': 'x' } as any, batchSize: 5, fullDocument: 'whenAvailable' });
        const [pipeline, opts] = watch.mock.calls[0].arguments as any[];
        assert.deepEqual(pipeline, [{ $match: { 'fullDocument.name': 'x' } }]);
        assert.equal(opts.batchSize, 5);
        assert.equal(opts.fullDocument, 'whenAvailable');
    });

    it('with a single operation type filters by operationType', () => {
        const watch = mock.method(things.collection, 'watch', () => fakeStream() as any);
        things.subscribe('insert', { query: { 'fullDocument.a': 1 } as any });
        assert.deepEqual(watch.mock.calls[0].arguments[0], [
            { $match: { 'fullDocument.a': 1, operationType: { $in: ['insert'] } } },
        ]);
    });

    it('with an array of operation types filters by them and keeps options', () => {
            const watch = mock.method(things.collection, 'watch', () => fakeStream() as any);
            things.subscribe(['insert', 'update'], { query: { 'fullDocument.a': 1 } as any, batchSize: 3 });
            const [pipeline, opts] = watch.mock.calls[0].arguments as any[];
            assert.deepEqual(pipeline, [
                { $match: { 'fullDocument.a': 1, operationType: { $in: ['insert', 'update'] } } },
            ]);
            assert.equal(opts.batchSize, 3);
        });

    it('does not close an already closed change stream when crippled', () => {
        const stream = fakeStream();
        stream.closed = true;
        mock.method(things.collection, 'watch', () => stream as any);
        things.subscribe();
        things.emit('crippled');
        assert.equal(stream.close.mock.callCount(), 0);
    });

    it('closes an open change stream when the collection gets crippled', () => {
            const stream = fakeStream();
            mock.method(things.collection, 'watch', () => stream as any);
            things.subscribe();
            things.emit('crippled');
            assert.equal(stream.close.mock.callCount(), 1);
        });
});

describe('AbstractMongoCollection: server round trips', () => {
    it('inserts, reads back and updates a document', { skip: 'needs a running MongoDB' }, () => undefined);
    it('watches a change stream', { skip: 'needs a running MongoDB (replica set)' }, () => undefined);
});
