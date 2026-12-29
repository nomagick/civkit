import 'reflect-metadata';
import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { container } from 'tsyringe';

import {
    makeRPCKit, RPCHost, OpenAPIManager, IntegrityEnvelope, RPCEnvelope,
    Coercible, Prop, Also, ResourceNotFoundError, TPM, RawString,
} from '@civkit/rpc';

const Kit = makeRPCKit(container.createChildContainer());
const registry = new Kit();
const { Method, Param } = registry.decorators();

enum Color {
    RED = 'red',
    BLUE = 'blue',
}

class Item extends Coercible {
    @Prop({ required: true, desc: 'The id' })
    id!: string;

    @Prop({ type: Color, default: Color.RED })
    color!: Color;

    @Prop({ arrayOf: Number })
    sizes?: number[];

    @Prop({ openapi: { omitted: true } })
    secret?: string;

    @Prop({ deprecated: true })
    legacy?: string;
}

@Also({ desc: 'Query dto' })
class Query extends Coercible {
    @Prop({ path: 'q', required: true })
    query!: string;

    @Prop({ default: 10, validate: (x: number) => x > 0 })
    limit!: number;
}

@TPM({ code: 201, headers: { 'x-created': 'yes' } })
class Created extends Coercible {
    @Prop()
    id?: string;
}

class Host extends RPCHost {
    @Method({
        name: 'item.get', desc: 'Get item', tags: ['items'],
        returnType: Item, throws: ResourceNotFoundError,
    })
    getItem(@Param('id', { required: true }) id: string, @Param('verbose') verbose: boolean) {
        return { id, verbose };
    }

    @Method({ name: 'item.search', returnArrayOf: Item })
    search(query: Query) {
        return [query];
    }

    @Method({ name: 'item.create', returnType: Created, deprecated: true })
    create(@Param('name') name: string) {
        return { name };
    }

    @Method({ name: 'item.text', returnType: [String, Item] })
    text() {
        return 'x';
    }

    @Method({ name: 'item.raw', returnType: RawString })
    raw() {
        return new RawString('x');
    }

    @Method({ name: 'item.upload', openapi: { requestBodyContentType: 'application/octet-stream' } })
    upload(@Param('name') name: string) {
        return name;
    }

    @Method({ name: 'item.multiUpload', openapi: { requestBodyContentType: ['text/plain', 'application/xml'] } })
    multiUpload(@Param('name') name: string) {
        return name;
    }

    @Method({
        name: 'item.read',
        openapi: {
            transformOperation: (op, ctx) => {
                op.parameters = op.parameters.filter((x) => x.in !== 'query');
                op['x-hooked'] = `${ctx.method} ${ctx.path} ${ctx.rpcOptions.name}`;
            },
        },
    })
    read(@Param('id') id: string, @Param('verbose') verbose: boolean) {
        return { id, verbose };
    }
}

function findSchema(doc: any, prefix: string) {
    const schemas = doc.components.schemas;
    const key = Object.keys(schemas).find((k) => k === prefix || k.startsWith(`${prefix}@`));
    assert.ok(key, `schema ${prefix} not found in ${Object.keys(schemas)}`);

    return schemas[key!];
}

function conf(name: string) {
    const c = registry.conf.get(name);
    assert.ok(c);

    return c!;
}

before(async () => {
    assert.ok(Host);
    await registry.serviceReady();
});

describe('OpenAPIManager.constructorToOpenAPISchema', () => {
    const m = new OpenAPIManager();

    it('maps primitives', () => {
        assert.deepEqual(m.constructorToOpenAPISchema(String), { type: 'string' });
        assert.deepEqual(m.constructorToOpenAPISchema(Number), { type: 'number' });
        assert.deepEqual(m.constructorToOpenAPISchema(Boolean), { type: 'boolean' });
        assert.deepEqual(m.constructorToOpenAPISchema(Date), { type: 'string', format: 'date-time' });
        assert.deepEqual(m.constructorToOpenAPISchema(Buffer), { type: 'string', format: 'binary' });
        assert.equal(m.constructorToOpenAPISchema(Object).nullable, true);
        assert.equal(m.constructorToOpenAPISchema(Array).type, 'array');
    });

    it('maps streams and buffer subclasses to binary', () => {
        class MyStream extends Readable { }
        class MyBuf extends Buffer { }
        assert.deepEqual(m.constructorToOpenAPISchema(MyStream), {
            type: 'string', format: 'binary', description: 'Binary data (stream)',
        });
        assert.equal(m.constructorToOpenAPISchema(MyBuf).description, 'Binary data (buffed)');
    });

    it('maps enum sets by member type', () => {
        const strEnum = m.constructorToOpenAPISchema(new Set(['a', 'b']));
        assert.equal(strEnum.type, 'string');
        assert.deepEqual(strEnum.enum, ['a', 'b']);
        assert.match(strEnum.description, /^Enum</);
        assert.equal(m.constructorToOpenAPISchema(new Set([1, 2])).type, 'integer');
        assert.equal(m.constructorToOpenAPISchema(new Set([1.5])).type, 'string');
    });

    it('maps unknown classes to a formatted string and memoizes them as primitives', () => {
        class Ulid { }
        assert.deepEqual(m.constructorToOpenAPISchema(Ulid), { type: 'string', format: 'Ulid' });
        assert.ok(m.primitiveSchemaMap.has(Ulid));
    });

    it('describes Coercible classes as objects with required list and omits omitted props', () => {
        const s = m.constructorToOpenAPISchema(Item, 'output');
        assert.equal(s.title, 'Item');
        assert.equal(s.type, 'object');
        assert.deepEqual(s.required, ['id']);
        assert.deepEqual(Object.keys(s.properties), ['id', 'color', 'sizes', 'legacy']);
        assert.deepEqual(s.properties.sizes.items, { type: 'number' });
        assert.equal(s.properties.color.default, 'red');
        assert.match(s.properties.id.description, /^\[REQUIRED\]\n\nThe id/);
        assert.match(s.properties.legacy.description, /^\[DEPRECATED\]/);
        assert.equal(s.properties.legacy.deprecated, true);
    });

    it('uses input paths for the input direction', () => {
        const input = m.constructorToOpenAPISchema(Query, 'input');
        const output = m.constructorToOpenAPISchema(Query, 'output');
        assert.deepEqual(Object.keys(input.properties), ['q', 'limit']);
        assert.deepEqual(Object.keys(output.properties), ['query', 'limit']);
        assert.equal(input.description, 'Query dto');
        assert.match(input.properties.limit.description, /Some validators will be applied/);
    });

    it('describes dictOf Coercibles with additionalProperties', () => {
        const s = m.constructorToOpenAPISchema(ResourceNotFoundError, 'output');
        assert.equal(s.type, 'object');
        assert.ok(s.additionalProperties);
        assert.ok(!('stack' in s.properties), 'omitted');
        assert.ok(!('cause' in s.properties), 'omitted');
        assert.equal(s.properties.code.default, 404);
        assert.equal(s.properties.status.default, 40401);
    });

    it('describes arrayOf Coercibles as arrays', () => {
        @Also({ arrayOf: Number, desc: 'numbers' })
        class Nums extends Coercible { }
        const s = m.constructorToOpenAPISchema(Nums);
        assert.equal(s.type, 'array');
        assert.deepEqual(s.items, { type: 'number' });
    });

    it('honours enrichDescriptions = false', () => {
        const plain = new OpenAPIManager();
        plain.enrichDescriptions = false;
        const s = plain.constructorToOpenAPISchema(Item, 'output');
        assert.equal(s.properties.id.description, 'The id');
        assert.equal(s.properties.sizes.description, undefined);
    });
});

describe('OpenAPIManager.propOptionsLikeToOpenAPISchema', () => {
    const m = new OpenAPIManager();

    it('handles arrayOf / dictOf / type / unions', () => {
        assert.deepEqual(m.propOptionsLikeToOpenAPISchema({ arrayOf: String }), { type: 'array', items: { type: 'string' } });
        assert.deepEqual(m.propOptionsLikeToOpenAPISchema({ dictOf: Number }), {
            type: 'object', additionalProperties: { type: 'number' }, properties: {},
        });
        assert.deepEqual(m.propOptionsLikeToOpenAPISchema({ type: [String, Number] }), {
            anyOf: [{ type: 'string' }, { type: 'number' }],
        });
        assert.deepEqual(m.propOptionsLikeToOpenAPISchema({}), {});
    });

    it('references Coercible classes via components', () => {
        const s = m.propOptionsLikeToOpenAPISchema({ type: Item });
        assert.match(s.allOf[0].$ref, /^#\/components\/schemas\/Item/);
        const inline = m.propOptionsLikeToOpenAPISchema({ type: Item }, 'output', false);
        assert.equal(inline.title, 'Item');
    });
});

describe('OpenAPIManager.createOpenAPIObject', () => {
    const origName = process.env.npm_package_name;
    afterEach(() => {
        if (origName === undefined) {
            delete process.env.npm_package_name;
        } else {
            process.env.npm_package_name = origName;
        }
    });

    function makeDoc(envelope: typeof RPCEnvelope = IntegrityEnvelope, query?: any) {
        const m = new OpenAPIManager();
        m.document('/item/{id}', 'GET', conf('item.get'), { style: 'http', tags: ['Items'] });
        m.document('/rpc/item.get', ['POST'], conf('item.get'), { style: 'rpc', tags: ['Items'] });
        m.document('/rpc/item.search', ['POST'], conf('item.search'), { style: 'rpc', tags: ['search'] });
        m.document('/rpc/item.create', 'POST', conf('item.create'), { style: 'rpc' });
        m.document('/rpc/item.text', 'POST', conf('item.text'), { style: 'rpc' });
        m.document('/rpc/item.raw', 'POST', conf('item.raw'), { style: 'rpc' });
        m.document('/rpc/item.upload', 'POST', conf('item.upload'), { style: 'rpc' });

        return { m, doc: m.createOpenAPIObject('http://127.0.0.1/api', { info: { 'x-extra': 1 } }, envelope, query) };
    }

    it('produces the document skeleton and merges additional config', () => {
        delete process.env.npm_package_name;
        const { doc } = makeDoc();
        assert.equal(doc.openapi, '3.0.0');
        assert.equal(doc.info.title, 'OpenAPIManager OpenAPI');
        assert.equal(doc.info['x-extra'], 1);
        assert.deepEqual(doc.servers, [{ url: 'http://127.0.0.1/api' }]);
        assert.deepEqual(Object.keys(doc.paths).sort(), [
            '/item/{id}', '/rpc/item.create', '/rpc/item.get', '/rpc/item.raw',
            '/rpc/item.search', '/rpc/item.text', '/rpc/item.upload',
        ]);
    });

    it('document() records lower-cased methods and tags', () => {
        const { m } = makeDoc();
        const entry = m.pathToRPCOptionsMap.get('get /item/{id}')!;
        assert.equal(entry[0], 'get');
        assert.deepEqual(entry[3].tags, ['items']);
        assert.equal(entry[3].method, 'GET');
    });

    it('describes path and query parameters, and drops the body for GET', () => {
        const { doc } = makeDoc();
        const op = doc.paths['/item/{id}'].get;
        assert.equal(op.summary, 'item.get');
        assert.equal(op.description, 'Get item');
        assert.deepEqual(op.tags, ['items']);
        assert.equal(op.requestBody, undefined);
        const id = op.parameters.find((x: any) => x.name === 'id');
        assert.equal(id.in, 'path');
        assert.equal(id.required, true);
        assert.equal(id.schema.type, 'string');
        const verbose = op.parameters.find((x: any) => x.name === 'verbose');
        assert.equal(verbose.in, 'query');
        assert.equal(verbose.schema.type, 'boolean');
        assert.match(verbose.schema.description, /Endpoint parameter of \*item\.get\*/);
    });

    it('describes request bodies for POST in json, multipart and urlencoded', () => {
        const { doc } = makeDoc();
        const body = doc.paths['/rpc/item.get'].post.requestBody;
        assert.deepEqual(Object.keys(body.content), ['application/json', 'multipart/form-data', 'application/x-www-form-urlencoded']);
        const objSchema = body.content['application/json'].schema.allOf[0];
        assert.equal(objSchema.type, 'object');
        assert.deepEqual(Object.keys(objSchema.properties), ['id', 'verbose']);
        assert.deepEqual(objSchema.required, ['id']);
        assert.deepEqual(Object.keys(body.content['application/x-www-form-urlencoded'].schema.properties), ['id', 'verbose']);

        const search = doc.paths['/rpc/item.search'].post.requestBody;
        assert.match(search.content['application/json'].schema.allOf[0].$ref, /^#\/components\/schemas\/Dto<Query/);
        assert.deepEqual(Object.keys(search.content['application/x-www-form-urlencoded'].schema.properties), ['q', 'limit']);
    });

    it('lets operationHook adjust each final operation object', () => {
        const m = new OpenAPIManager();
        m.document('/item/{id}', ['GET', 'POST'], conf('item.read'), { style: 'http' });
        const doc = m.createOpenAPIObject('http://127.0.0.1/api', {}, IntegrityEnvelope);
        for (const [method, op] of Object.entries<any>(doc.paths['/item/{id}'])) {
            assert.equal(op['x-hooked'], `${method} /item/{id} item.read`);
            assert.deepEqual(op.parameters.map((x: any) => [x.name, x.in]), [['id', 'path']]);
            assert.equal(op.parameters[0].schema.type, 'string');
            assert.equal(op.transformOperation, undefined);
        }
        const body = doc.paths['/item/{id}'].post.requestBody;
        assert.deepEqual(Object.keys(body.content['application/x-www-form-urlencoded'].schema.properties), ['id', 'verbose']);
    });

    it('takes the operation object returned by operationHook', () => {
        const m = new OpenAPIManager();
        const replacement = { tags: ['replaced'], parameters: [], responses: { 204: { description: 'No Content' } } };
        m.document('/rpc/item.upload', 'POST', { ...conf('item.upload'), openapi: { transformOperation: () => replacement } }, { style: 'rpc' });
        const doc = m.createOpenAPIObject('http://127.0.0.1/api', {}, IntegrityEnvelope);
        assert.deepEqual(doc.paths['/rpc/item.upload'].post, replacement);
    });

    it('supports a custom request body content type', () => {
        const { doc } = makeDoc();
        const body = doc.paths['/rpc/item.upload'].post.requestBody;
        assert.deepEqual(Object.keys(body.content), ['application/octet-stream']);
    });

    it('supports several custom request body content types', () => {
        const m = new OpenAPIManager();
        const body = m.createRequestBodyObject(conf('item.multiUpload'));
        assert.deepEqual(Object.keys(body.content), ['text/plain', 'application/xml']);
    });

    it('wraps responses with the envelope and lists thrown errors by code', () => {
        const { doc } = makeDoc();
        const responses = doc.paths['/item/{id}'].get.responses;
        assert.deepEqual(Object.keys(responses).sort(), ['200', '404']);
        const ok = responses['200'].content['application/json'].schema;
        assert.equal(ok.title, 'IntegrityEnvelopeWrappedItem');
        assert.deepEqual(Object.keys(ok.properties), ['code', 'status', 'data', 'meta']);
        assert.match(ok.properties.data.allOf[0].$ref, /Item/);
        assert.equal(responses['404'].description, 'Not Found');
        assert.match(responses['404'].content['application/json'].schema.allOf[0].$ref, /ResourceNotFoundError/);

        const list = doc.paths['/rpc/item.search'].post.responses['200'].content['application/json'].schema;
        assert.equal(list.properties.data.type, 'array');
    });

    it('without an envelope wrapper the return type is referenced directly', () => {
        const { doc } = makeDoc(RPCEnvelope);
        const ok = doc.paths['/item/{id}'].get.responses['200'].content['application/json'].schema;
        assert.match(ok.allOf[0].$ref, /Item/);
        const list = doc.paths['/rpc/item.search'].post.responses['200'].content['application/json'].schema;
        assert.equal(list.type, 'array');
    });

    it('uses TPM code and headers of the return type', () => {
        const { doc } = makeDoc(RPCEnvelope);
        const op = doc.paths['/rpc/item.create'].post;
        assert.deepEqual(Object.keys(op.responses), ['201']);
        assert.equal(op.responses['201'].description, 'Created');
        assert.ok(op.responses['201'].headers['x-created']);
        assert.equal(op.responses['201'].headers['x-created'].schema.default, 'yes');
        assert.equal(op.deprecated, true);
        assert.match(op.description, /\[DEPRECATED\]/);
    });

    it('groups multiple return types by content type', () => {
        const { doc } = makeDoc(RPCEnvelope);
        const content = doc.paths['/rpc/item.text'].post.responses['200'].content;
        assert.deepEqual(Object.keys(content).sort(), ['application/json', 'text/plain; charset=utf-8']);
        assert.deepEqual(content['text/plain; charset=utf-8'].schema, { type: 'string' });
    });

    it('envelope-less return types are not wrapped by IntegrityEnvelope', () => {
        const { doc } = makeDoc(IntegrityEnvelope);
        const content = doc.paths['/rpc/item.raw'].post.responses['200'].content;
        assert.deepEqual(Object.keys(content), ['text/plain; charset=utf-8']);
        assert.deepEqual(content['text/plain; charset=utf-8'].schema, { type: 'string' });
    });

    it('collects referenced classes into components', () => {
        const { doc } = makeDoc();
        const item = findSchema(doc, 'Item');
        assert.deepEqual(item.required, ['id']);
        assert.ok(!('incompatibles' in item.properties.id));
        const query = findSchema(doc, 'Dto<Query');
        assert.deepEqual(Object.keys(query.properties), ['q', 'limit']);
        const enumSchema = Object.values<any>(doc.components.schemas).find((x) => Array.isArray(x.enum));
        assert.deepEqual(enumSchema.enum, ['red', 'blue']);
        assert.equal(enumSchema.description, 'Enum<"red" | "blue">');
    });

    it('filters operations by query against document() meta', () => {
        const { doc: rpcOnly } = makeDoc(IntegrityEnvelope, { style: 'rpc' });
        assert.ok(!('/item/{id}' in rpcOnly.paths));
        assert.ok('/rpc/item.get' in rpcOnly.paths);

        const { doc: tagged } = makeDoc(IntegrityEnvelope, { tags: 'search' });
        assert.deepEqual(Object.keys(tagged.paths), ['/rpc/item.search']);

        const { doc: anyTag } = makeDoc(IntegrityEnvelope, { tags: ['search', 'items'] });
        assert.deepEqual(Object.keys(anyTag.paths).sort(), ['/item/{id}', '/rpc/item.get', '/rpc/item.search']);

        const { doc: missingKey } = makeDoc(IntegrityEnvelope, { nope: 'x' });
        assert.deepEqual(Object.keys(missingKey.paths), []);
    });

    it('applies every query key when filtering', () => {
        const { doc } = makeDoc(IntegrityEnvelope, { tags: 'items', style: 'rpc' });
        assert.deepEqual(Object.keys(doc.paths), ['/rpc/item.get']);
    });
});

describe('OpenAPIManager.createRPCParametersSchemaObject', () => {
    it('builds an inline object schema for picked params', () => {
        const m = new OpenAPIManager();
        const s = m.createRPCParametersSchemaObject(conf('item.get'));
        assert.equal(s.type, 'object');
        assert.deepEqual(Object.keys(s.properties), ['id', 'verbose']);
        assert.deepEqual(s.required, ['id']);
        assert.equal(s.properties.id.type, 'string');
        assert.ok(!('incompatibles' in s.properties.id));
    });

    it('inlines Coercible params', () => {
        const m = new OpenAPIManager();
        const s = m.createRPCParametersSchemaObject(conf('item.search'));
        assert.equal(s.title, 'Query');
        assert.deepEqual(Object.keys(s.properties), ['q', 'limit']);
    });
});
