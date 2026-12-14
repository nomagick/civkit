// Round trips against a real MongoDB. Skipped unless CIVKIT_TEST_MONGO_URL is set, e.g.:
//   docker run -d --name civkit-mongo -p 127.0.0.1:27018:27017 mongo:8 --replSet rs0
//   docker exec civkit-mongo mongosh --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:27017'}]})"
//   CIVKIT_TEST_MONGO_URL='mongodb://127.0.0.1:27018/civkit_test?directConnection=true' npm test
// Change streams need a replica set, hence --replSet.
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { ObjectId, MongoClientOptions } from 'mongodb';
import { AbstractMongoDB, AbstractMongoCollection, AbstractMongoCappedCollection } from '@civkit/mongo';

const MONGO_URL = process.env.CIVKIT_TEST_MONGO_URL;
const skip = MONGO_URL ? false : 'set CIVKIT_TEST_MONGO_URL to run against a real MongoDB';

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = () => logger;

    return logger;
}

interface Thing {
    _id: ObjectId;
    name?: string;
    n?: number;
    nested?: { a?: number; b?: number; };
    createdAt?: Date;
    updatedAt?: Date;
}

class LiveMongo extends AbstractMongoDB {
    url = MONGO_URL!;
    options?: MongoClientOptions = { serverSelectionTimeoutMS: 5000 };
    logger = makeLogger();

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

const suffix = `${Date.now()}_${process.pid}`;

class ThingCollection extends AbstractMongoCollection<Thing> {
    collectionName = `things_${suffix}`;
    logger = makeLogger();
    override indexes: AbstractMongoCollection<Thing>['indexes'] = [['by_name', { name: 1 }]];

    constructor(public mongo: LiveMongo) {
        super(mongo);
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

class CappedThingCollection extends AbstractMongoCappedCollection<Thing> {
    collectionName = `capped_${suffix}`;
    collectionSize = 65536;
    logger = makeLogger();

    constructor(public mongo: LiveMongo) {
        super(mongo);
    }

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

describe('@civkit/mongo against a real server', { skip }, () => {
    let mongo: LiveMongo;
    let things: ThingCollection;
    let capped: CappedThingCollection;

    before(async () => {
        mongo = new LiveMongo();
        things = new ThingCollection(mongo);
        capped = new CappedThingCollection(mongo);
        await Promise.all([mongo.serviceReady(), things.serviceReady(), capped.serviceReady()]);
    });

    after(async () => {
        await things?.collection.drop().catch(() => undefined);
        await capped?.collection.drop().catch(() => undefined);
        await mongo?.client.close();
    });

    it('connects and pings', async () => {
        const r = await mongo.db.command({ ping: 1 });
        assert.equal(r.ok, 1);
    });

    it('creates, reads, updates and deletes documents', async () => {
        const created = await things.create({ name: 'a', n: 1, nested: { a: 1, b: 2 } });
        assert.ok(created._id instanceof ObjectId);
        assert.ok(created.createdAt instanceof Date);

        assert.equal((await things.get(created._id))?.name, 'a');
        assert.equal((await things.findOne({ name: 'a' }))?.n, 1);

        // set() vectorizes: nested.a changes, nested.b survives.
        const afterSet = await things.set(created._id, { nested: { a: 9 } });
        assert.deepEqual(afterSet.nested, { a: 9, b: 2 });

        const afterUpdate = await things.updateOne({ _id: created._id }, { $inc: { n: 1 } });
        assert.equal(afterUpdate?.n, 2);
        assert.equal(await things.updateOne({ name: 'missing' }, { $inc: { n: 1 } }), undefined);

        const upserted = await things.upsertOne({ name: 'b' }, { $set: { n: 5 } });
        assert.equal(upserted?.n, 5);

        await things.insertMany([{ name: 'c' } as Thing, { name: 'd' } as Thing]);
        assert.equal(await things.count({}), 4);
        assert.deepEqual((await things.simpleFind({}, { sort: { name: 1 } })).map((x) => x.name), ['a', 'b', 'c', 'd']);

        const removed = await things.findOneAndDelete({ name: 'c' });
        assert.equal(removed?.name, 'c');
        assert.equal(await things.findOneAndDelete({ name: 'c' }), undefined);

        const r = await things.deleteMany({ name: { $in: ['a', 'b', 'd'] } });
        assert.equal(r.deletedCount, 3);
    });

    it('createIndexes() creates the declared index once', async () => {
        await things.createIndexes();
        await things.createIndexes();
        const names = (await things.collection.indexes()).map((x) => x.name);
        assert.ok(names.includes('by_name'));
    });

    it('subscribe() delivers change stream events for the chosen operations', async () => {
        const stream = things.subscribe('insert');
        try {
            const next = once(stream, 'change', { signal: AbortSignal.timeout(10_000) });
            // The stream opens asynchronously once listened to; keep writing until an event comes through.
            let got = false;
            next.then(() => { got = true; }, () => undefined);
            while (!got) {
                await things.create({ name: 'watched' });
                await Promise.race([next, new Promise((r) => setTimeout(r, 100))]);
            }
            const [event] = await next;
            assert.equal(event.operationType, 'insert');
            assert.equal(event.fullDocument.name, 'watched');
        } finally {
            await stream.close();
        }
    });

    it('ensureCollection() creates a capped collection and simpleTail() follows it', async () => {
        await capped.ensureCollection();
        const info = await mongo.db.listCollections({ name: capped.collectionName }).toArray();
        assert.equal((info[0] as any).options.capped, true);

        await capped.create({ name: 'first' });
        const tail = await capped.simpleTail({});
        try {
            const seen: string[] = [];
            const done = new Promise<void>((resolve) => {
                tail.on('data', (doc: Thing) => {
                    seen.push(doc.name!);
                    if (seen.length === 2) {
                        resolve();
                    }
                });
            });
            await capped.create({ name: 'second' });
            await done;
            assert.deepEqual(seen, ['first', 'second']);
        } finally {
            tail.destroy();
        }
    });
});
