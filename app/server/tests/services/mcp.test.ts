// The ontology as an API (D425): Silo's MCP server at /api/mcp and the typed SDK, driven over real HTTP as an API client
// with the roles it holds. Each tool is a public route under its own permission; an Action is a proposal; nothing
// is reached as a person. The SDK is generated for the model, typechecks, answers from code, and runs as a local
// MCP server over stdio for an agent.

import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, test } from 'node:test';
import { createRole } from '../../src/contracts/policy/admin.contract.ts';
import { createServicePrincipal, grantConnection, grantPrincipalRole } from '../../src/contracts/policy/governance.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

const run = promisify(execFile);
const SERVER = path.resolve(import.meta.dirname, '../..');

let r: RecognitionCell;
let base = '';
let clientId = '';
let secret = '';
let token = '';
let dir = '';

async function rpc(message: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text) };
}
let next = 1;
async function tool(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; value: any }> {
  const { status, body } = await rpc({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  return { isError: body.result.isError, value: body.result.structuredContent ?? JSON.parse(body.result.content[0].text) };
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  // An API client that may read the model and propose Actions: an agent's roles.
  const role = await r.gateway.call(createRole, { body: { name: 'Agent', permissions: ['ontology.view', 'mutation.propose'] } as never }, r.cell.as(r.root));
  const made = await r.gateway.call(createServicePrincipal, {
    body: { kind: 'api_client', name: 'Supplier agent', expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  }, r.cell.as(r.root));
  clientId = made.id;
  secret = made.secret!;
  await r.gateway.call(grantPrincipalRole, { params: { servicePrincipalId: clientId }, body: { roleId: (role as { id: string }).id } }, r.cell.as(r.root));
  // Connections are default-deny (57.3): an admin grants the agent's client what it may read.
  for (const connectionId of [r.crm, r.erp]) {
    await r.gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'service_principal', id: clientId }, access: 'read' } as never }, r.cell.as(r.root));
  }
  const issued = await fetch(`${base}/api/v1/api-clients/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: r.cell.org, clientId, clientSecret: secret }),
  });
  assert.equal(issued.status, 201, await issued.clone().text());
  token = (await issued.json() as { accessToken: string }).accessToken;
  dir = mkdtempSync(path.join(tmpdir(), 'silo-sdk-'));
});

after(async () => {
  await r?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true });
});

describe('Silo over MCP (D425)', () => {
  test('the protocol: initialised, its tools listed with their schemas; a notification has no reply; what is not spoken is refused', async () => {
    const init = await rpc({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    assert.equal(init.status, 200);
    assert.deepEqual([init.body.result.protocolVersion, init.body.result.serverInfo.name, Object.keys(init.body.result.capabilities)], ['2025-11-25', 'silo', ['tools']]);
    const older = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-01-01', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    assert.equal(older.body.result.protocolVersion, '2025-11-25', 'an unknown version is answered with the newest spoken');
    assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = listed.body.result.tools as { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[];
    assert.deepEqual(tools.map((t) => t.name), ['describe_model', 'query', 'ask', 'get_object', 'object_history', 'search', 'measure_metrics', 'propose_action', 'action_status', 'undo_action']);
    assert.ok(tools.every((t) => t.inputSchema.type === 'object'));
    assert.deepEqual(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name), ['propose_action', 'undo_action']);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 3, method: 'resources/list' })).body.error.code, -32601);
    assert.equal((await rpc([{ jsonrpc: '2.0', id: 4, method: 'ping' }])).body.error.code, -32600, 'no batches');
    assert.equal((await rpc({ jsonrpc: '2.0', id: 5, method: 'ping' }, { 'mcp-protocol-version': '2023-01-01' })).status, 400);
    // Only an API client's bearer: none, a forged one, or a browser are refused.
    const none = await fetch(`${base}/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
    assert.equal(none.status, 401);
    assert.match(none.headers.get('www-authenticate') ?? '', /^Bearer/);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 6, method: 'ping' }, { authorization: `Bearer silo_ses_${'B'.repeat(86)}` })).status, 401);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 7, method: 'ping' }, { 'sec-fetch-site': 'same-origin' })).status, 403);
    assert.equal((await fetch(`${base}/api/mcp`, { headers: { authorization: `Bearer ${token}` } })).status, 405, 'no event stream');
  });

  test('the tools: the model in its names, an exact answer from a plan, one object opened, metrics; an Action it may not propose is a tool error', async () => {
    const model = (await tool('describe_model')).value;
    const supplier = model.objectTypes.find((t: { name: string }) => t.name === 'supplier');
    assert.ok(supplier.properties.some((p: { name: string; type: string }) => p.name === 'rating' && p.type === 'integer'));
    assert.ok(model.links.some((l: { name: string; from: string; to: string }) => l.name === 'supplier_orders' && l.from === 'supplier' && l.to === 'order'));
    assert.deepEqual(model.metrics, []);

    // Exactly: suppliers rated 50 or more (Kilo, 95), with the records an Action would name.
    const answer = await tool('query', { plan: { nodes: [{ objectType: 'supplier', filters: [{ property: 'rating', op: 'gte', value: 50 }] }], select: [{ node: 0, property: 'rating' }] } });
    assert.equal(answer.isError, false, JSON.stringify(answer.value));
    assert.deepEqual([answer.value.kind, answer.value.total, answer.value.objects[0].values.rating], ['objects', 1, 95]);
    assert.ok(answer.value.objects[0].records.length > 0, 'its records, for an Action');
    const counted = await tool('query', { plan: { nodes: [{ objectType: 'supplier' }], aggregate: { groupBy: [{ node: 0, property: 'region' }], measures: [{ fn: 'count', node: 0, as: 'suppliers' }] } } });
    assert.equal(counted.value.kind, 'groups');
    assert.equal(counted.value.groups.reduce((n: number, g: { suppliers: number }) => n + Number(g.suppliers), 0), 12);
    // A name the model does not have is the plan's refusal, told back.
    const unknown = await tool('query', { plan: { nodes: [{ objectType: 'warehouse' }] } });
    assert.equal(unknown.value.outcome, 'refusal');

    const kilo = await tool('get_object', { objectType: 'supplier', id: answer.value.objects[0].id });
    assert.equal(kilo.isError, false, JSON.stringify(kilo.value));
    assert.equal(kilo.value.properties.rating, 95);
    assert.ok(kilo.value.links.some((l: { name: string }) => l.name === 'Orders'));
    // D426: its history across systems, each part said read or not.
    const history = await tool('object_history', { objectType: 'supplier', id: answer.value.objects[0].id });
    assert.equal(history.isError, false, JSON.stringify(history.value));
    assert.equal(history.value.outcome, 'history');
    assert.equal(history.value.sources.dated, true);

    assert.deepEqual((await tool('measure_metrics')).value.metrics, []);
    const refused = await tool('propose_action', { action: 'close_supplier', records: answer.value.objects[0].records });
    assert.deepEqual([refused.isError, refused.value.error], [true, 'mcp.action_unknown']);
    const bad = await tool('get_object', { objectType: 'supplier', id: 'not an id' });
    assert.deepEqual([bad.isError, bad.value.error], [true, 'arguments'], 'its own arguments checked, the mistake told back');
  });

  test('a role it does not hold is not reached: asking in words needs query.compile', async () => {
    const asked = await tool('ask', { question: 'Which suppliers are in the north?' });
    assert.deepEqual([asked.isError, asked.value.error], [true, 'gateway.not_permitted']);
  });
});

describe('the typed SDK (D425)', () => {
  test('generated for the model; it typechecks, answers from code, and serves an agent over stdio', async () => {
    const res = await fetch(`${base}/api/v1/developer/typescript-sdk`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') ?? '', /filename="silo\.ts"/);
    const source = await res.text();
    assert.match(source, /"supplier": \{/);
    assert.match(source, /"rating": number \| null;/);
    assert.match(source, /"supplier_orders": \{ from: "supplier"; to: "order"/);
    const file = path.join(dir, 'silo.ts');
    writeFileSync(file, source);
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    // Strict TypeScript, as a customer's project would check it.
    writeFileSync(path.join(dir, 'use.ts'), [
      'import { Silo } from \'./silo.ts\';',
      'const silo = new Silo({ clientId: \'x\', clientSecret: \'y\' });',
      'const rows = await silo.objects(\'supplier\', { where: [{ property: \'rating\', op: \'gte\', value: 4 }], select: [\'rating\'] });',
      'const rating: number | null | undefined = rows[0]?.values.rating;',
      '// @ts-expect-error: not a property of suppliers',
      'await silo.objects(\'supplier\', { select: [\'weight\'] });',
      'export { rating };',
    ].join('\n'));
    // In a folder of its own, as a customer's project is (not under Silo's own configuration).
    await run(path.join(SERVER, 'node_modules/.bin/tsc'), ['--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext',
      '--allowImportingTsExtensions', '--skipLibCheck', '--lib', 'es2022,dom', '--typeRoots', path.join(SERVER, 'node_modules/@types'), '--types', 'node',
      path.join(dir, 'use.ts')], { cwd: dir });

    // From code, as the client.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { Silo } = await import(file) as { Silo: new (options: object) => any };
    const silo = new Silo({ url: base, organisationId: r.cell.org, clientId, clientSecret: secret });
    const rated = await silo.objects('supplier', { where: [{ property: 'rating', op: 'gte', value: 50 }], select: ['rating'] });
    assert.deepEqual(rated.map((o: { values: { rating?: unknown } }) => o.values.rating), [95]);
    await assert.rejects(silo.propose('close_supplier', [], {}), { name: 'SiloError', code: 'mcp.action_unknown' });

    // As an agent's local MCP server: messages in on stdin, replies out on stdout.
    const child = spawn(process.execPath, [file, 'mcp'], {
      cwd: dir, env: { ...process.env, SILO_URL: base, SILO_ORGANISATION: r.cell.org, SILO_CLIENT_ID: clientId, SILO_CLIENT_SECRET: secret },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const lines: string[] = [];
    let buffered = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
        lines.push(buffered.slice(0, at));
        buffered = buffered.slice(at + 1);
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent', version: '1' } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query', arguments: { plan: { nodes: [{ objectType: 'supplier' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } } } })}\n`);
    const end = Date.now() + 30_000;
    while (lines.length < 2 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    child.kill();
    assert.equal(lines.length, 2, 'one reply each for the two requests, none for the notification');
    const [initReply, queryReply] = lines.map((l) => JSON.parse(l));
    assert.equal(initReply.result.serverInfo.name, 'silo');
    assert.equal(Number(queryReply.result.structuredContent.groups[0].n), 12);
  });
});
