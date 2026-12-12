import { describe, it, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { MongoClient, MongoClientOptions } from 'mongodb';
import { AbstractMongoDB } from '@civkit/mongo';

function makeLogger() {
    const logger: any = {
        error: mock.fn(), warn: mock.fn(), info: mock.fn(), debug: mock.fn(),
        fatal: mock.fn(), trace: mock.fn(), log: mock.fn(),
    };
    logger.child = () => logger;

    return logger;
}

class TestMongo extends AbstractMongoDB {
    url = 'mongodb://127.0.0.1:1/civkit_test_db';
    options?: MongoClientOptions = { serverSelectionTimeoutMS: 200, appName: 'civkit-test' };
    logger = makeLogger();

    override async init() {
        await super.init();
        this.emit('ready');
    }
}

afterEach(() => {
    mock.restoreAll();
});

describe('AbstractMongoDB', () => {
    it('raises the max listener count', () => {
        const m = new TestMongo();
        assert.equal(m.getMaxListeners(), 1000);
    });

    it('createClient() builds an unconnected MongoClient from url and options', () => {
        const m = new TestMongo();
        const client = (m as any).createClient() as MongoClient;
        assert.ok(client instanceof MongoClient);
        assert.equal(client.options.dbName, 'civkit_test_db');
        assert.equal(client.options.serverSelectionTimeoutMS, 200);
        assert.equal(client.options.appName, 'civkit-test');
    });

    it('resetClient() installs a fresh client and its default db', () => {
        const m = new TestMongo();
        const c1 = (m as any).resetClient();
        assert.equal(m.client, c1);
        assert.equal(m.db.databaseName, 'civkit_test_db');
        const c2 = (m as any).resetClient();
        assert.notEqual(c1, c2);
        assert.equal(m.client, c2);
    });

    it('init() creates a client, connects it and lets the subclass declare ready', async () => {
        const connect = mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) {
            return this;
        });
        const m = new TestMongo();
        assert.equal((m as any).client, undefined);
        await m.serviceReady();
        assert.equal(m.serviceStatus, 'ready');
        assert.ok(m.client instanceof MongoClient);
        assert.equal(m.db.databaseName, 'civkit_test_db');
        assert.equal(connect.mock.callCount(), 1);
        assert.equal(connect.mock.calls[0].this, m.client);
    });

    it('init() reuses an existing client on re-init', async () => {
        const connect = mock.method(MongoClient.prototype, 'connect', async function (this: MongoClient) {
            return this;
        });
        const m = new TestMongo();
        await m.serviceReady();
        const client = m.client;
        m.emit('crippled');
        // crippled via event (not via 'error'), client is kept
        assert.equal(m.serviceStatus, 'crippled');
        await m.serviceReady();
        assert.equal(m.client, client);
        assert.equal(connect.mock.callCount(), 2);
    });

    it('init() logs and rejects when connect fails', async () => {
        const err = new Error('connect boom');
        mock.method(MongoClient.prototype, 'connect', async () => {
            throw err;
        });
        const m = new TestMongo();
        const crippled = mock.fn();
        m.on('crippled', crippled);
        await assert.rejects(m.serviceReady(), err);
        assert.equal(m.logger.error.mock.callCount(), 1);
        assert.equal(m.logger.error.mock.calls[0].arguments[0], 'Mongo connection failed');
        assert.equal(m.logger.error.mock.calls[0].arguments[1].err, err);
        // The 'error' event handler resets the client and cripples the service.
        assert.equal(crippled.mock.callCount(), 1);
        assert.equal(m.serviceStatus, 'crippled');
    });

    it('init() against an unreachable server rejects after server selection timeout', async () => {
        const m = new TestMongo();
        await assert.rejects(m.serviceReady());
        assert.equal(m.logger.error.mock.calls[0].arguments[0], 'Mongo connection failed');
        await m.client.close();
    });

    it('an "error" event resets the client and emits "crippled" with the error', () => {
        const m = new TestMongo();
        const before = (m as any).resetClient();
        const crippled = mock.fn();
        m.on('crippled', crippled);
        const err = new Error('lost');
        m.emit('error', err);
        assert.notEqual(m.client, before);
        assert.equal(crippled.mock.callCount(), 1);
        assert.equal(crippled.mock.calls[0].arguments[0], err);
        assert.equal(m.serviceStatus, 'crippled');
    });

    it('an "error" from the driver client is forwarded, and the broken client is closed', async () => {
        const m = new TestMongo();
        const client: MongoClient = (m as any).resetClient();
        const close = mock.method(client, 'close', async () => undefined);
        const crippled = once(m, 'crippled');
        const err = new Error('driver error');
        client.emit('error', err as any);
        const [received] = await crippled;
        assert.equal(received, err);
        assert.notEqual(m.client, client);
        await new Promise((r) => setImmediate(r));
        assert.equal(close.mock.callCount(), 1);
    });

    it('logs when closing a broken client fails', async () => {
        const m = new TestMongo();
        const client: MongoClient = (m as any).resetClient();
        mock.method(client, 'close', async () => {
            throw new Error('close failed');
        });
        client.emit('error', new Error('driver error') as any);
        await new Promise((r) => setImmediate(r));
        const call = m.logger.error.mock.calls.find((c: any) => String(c.arguments[0]).includes('close failed'));
        assert.ok(call);
        assert.equal(call.arguments[1].err.message, 'close failed');
    });

    it('createSession() delegates to client.startSession', () => {
        const m = new TestMongo();
        const client: MongoClient = (m as any).resetClient();
        const fakeSession = { id: 'session' };
        const startSession = mock.method(client, 'startSession', () => fakeSession as any);
        const opts = { causalConsistency: true };
        assert.equal(m.createSession(opts), fakeSession);
        assert.equal(startSession.mock.calls[0].arguments[0], opts);
    });

    it('connects to a real MongoDB server', { skip: 'needs a running MongoDB' }, async () => {
        // Intentionally left as a placeholder for environments with MongoDB.
    });
});
