import { CivTemplateMapper } from './mapper.ts';
import { JsonRpcConnection } from './rpc.ts';

// Started by TypeScript (`typescript.contentMapper.exec` in package.json) with stdio as the channel.
const mapper = new CivTemplateMapper();
new JsonRpcConnection(process.stdin, process.stdout)
    .onRequest('initialize', (params) => mapper.initialize(params))
    .onRequest('openProject', (params) => mapper.openProject(params))
    .onRequest('transform', (params) => mapper.transform(params))
    .onRequest('closeProject', (params) => mapper.closeProject(params))
    .listen();

process.stdin.on('end', () => {
    mapper.close();
    process.exit(0);
});
