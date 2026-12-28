// ENG-802: whole numbers named as a reference but for no kind of record they match (support_rep_id, reports_to,
// ship_via), found where Silo's AI reads which kind of record the name refers to, and asked about.
//
// People numbered 1 to 40, each reporting to one of the first five; customers numbered 1 to 200, each looked after by a
// support rep among people 3 to 5; shippers numbered 1 to 3; genres numbered 1 to 25; orders naming their customer in
// customer_id, the shipper in ship_via, and a quantity of 1 to 10. Every whole number falls within several kinds of
// record's numbers (support_rep_id's within people, customers, genres and shippers), so the values cannot say which:
// only the names can. A stand-in model reads the names as a careful reader would. Nothing in the records can check
// these (no dates on either side to speak of), so each link waits for a person, asked about; the quantity, a measure,
// is never offered.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { listRelationshipQuestions, listRelationships, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { namedAsReference } from '../../src/services/ontology/linksAcross.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { asSchemaSays } from './modelReply.helper.ts';

const PEOPLE = Array.from({ length: 40 }, (_, i) => ({ person_id: i + 1, full_name: `Person ${i + 1}`, reports_to: i < 5 ? null : 1 + (i % 5) }));
const CUSTOMERS = Array.from({ length: 200 }, (_, i) => ({ customer_id: i + 1, customer_name: `Customer ${i + 1}`, support_rep_id: 3 + (i % 3) }));
const SHIPPERS = Array.from({ length: 3 }, (_, i) => ({ shipper_id: i + 1, company: `Shipper ${i + 1}` }));
const GENRES = Array.from({ length: 25 }, (_, i) => ({ genre_id: i + 1, genre: `Genre ${i + 1}` }));
const ORDERS = Array.from({ length: 300 }, (_, i) => ({ order_id: 1_000 + i, customer_id: 1 + ((i * 7) % 200), ship_via: 1 + (i % 3), quantity: 1 + (i % 10) }));

/** What the stand-in reads each name to refer to, by the kind of record's name; anything else, none. */
const REFERS: Record<string, string> = { support_rep_id: 'people', reports_to: 'people', ship_via: 'shipper' };

let api: Server;
let modelServer: Server;
let dir: string;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const roleRequests: string[] = [];
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string', nullable = false) => ({ name, type, nullable });

async function connect(slug: string, objects: unknown[]): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
  return connection.id;
}

const patterns = async (): Promise<PatternView[]> => (await gateway.call(listRelationships, { query: { limit: 500 } }, cell.as(root))).patterns;
const from = async (holderField: string) => (await patterns()).filter((p) => p.holder.field === holderField);
const asked = async () => gateway.call(listRelationshipQuestions, {}, cell.as(root));

/** Waits until the background tests have tested every link the AI chose. */
async function tested(names: readonly string[]): Promise<void> {
  const until = Date.now() + 90_000;
  for (;;) {
    const ps = await patterns();
    if (names.every((n) => ps.some((p) => p.holder.field === n && p.state !== 'discovered' && p.state !== 'inferred'))) return;
    if (Date.now() > until) assert.fail(`not tested: ${JSON.stringify(ps.map((p) => [p.holder.field, p.target.object, p.state]))}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/hr/people': PEOPLE, '/crm/customers': CUSTOMERS, '/freight/shippers': SHIPPERS, '/music/genres': GENRES, '/sales/orders': ORDERS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  // The stand-in model: which kind of record each whole-number field's name refers to (by its number in the field's
  // list), and, asked what a link's name means, that it names that record, surely.
  modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const sent = JSON.parse(text).messages.map((m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n') as string;
      let reply: unknown;
      if (sent.includes('holding whole numbers:')) {
        roleRequests.push(sent);
        reply = {
          judgements: [...sent.matchAll(/(\d+)\. a field named \\?"([a-z_]+)\\?" in [^\n]*?holding whole numbers: ([^\n]*)/g)].map((m) => {
            const offered = m[3]!.split(/; /).map((o) => /^(\d+)\) ([a-z ]+) \(/.exec(o)).filter((x) => x !== null).map((x) => ({ k: Number(x![1]), noun: x![2]!.trim() }));
            const wanted = REFERS[m[2]!];
            return { index: Number(m[1]), refersTo: offered.find((o) => o.noun === wanted)?.k ?? null, reasons: 'Read from the field\'s name.' };
          }),
        };
      } else {
        reply = { judgements: [...sent.matchAll(/(\d+)\. a field named \\?"([a-z_]+)\\?"/g)].map((m) => ({ index: Number(m[1]), names: true, sure: true, role: m[2]!.replace(/_/g, ' '), reasons: 'Read from the field\'s name.' })) };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(asSchemaSays(reply)) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 40 },
      }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  dir = mkdtempSync(path.join(tmpdir(), 'silo-role-numbers-'));
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, 'model-token\n');
  const routesFile = path.join(dir, 'routes.json');
  writeFileSync(routesFile, JSON.stringify([{
    role: 'compile_advanced', provider: 'self_hosted', endpoint: `http://127.0.0.1:${(modelServer.address() as AddressInfo).port}`, model: 'open-weights-test',
    region: 'uk-lon-1', zeroRetention: true, auth: { kind: 'bearer_file', file: tokenFile }, maxOutputTokens: 4096,
  }]));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as never, { MODEL_ROUTES_FILE: routesFile });
  await cell.start(createOntologyService(), 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  await connect('hr', [{ name: 'people', identifier: ['person_id'], source: rest('/people'), fields: [field('person_id', 'integer'), field('full_name'), field('reports_to', 'integer', true)] }]);
  await connect('music', [{ name: 'genres', identifier: ['genre_id'], source: rest('/genres'), fields: [field('genre_id', 'integer'), field('genre')] }]);
  await connect('freight', [{ name: 'shippers', identifier: ['shipper_id'], source: rest('/shippers'), fields: [field('shipper_id', 'integer'), field('company')] }]);
  await connect('crm', [{ name: 'customers', identifier: ['customer_id'], source: rest('/customers'), fields: [field('customer_id', 'integer'), field('customer_name'), field('support_rep_id', 'integer')] }]);
  await connect('sales', [{ name: 'orders', identifier: ['order_id'], source: rest('/orders'),
    fields: [field('order_id', 'integer'), field('customer_id', 'integer'), field('ship_via', 'integer'), field('quantity', 'integer')] }]);
  await tested(['support_rep_id', 'reports_to', 'ship_via']);
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
  await new Promise<void>((resolve) => modelServer?.close(() => resolve()));
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

describe('ENG-802: whole numbers named for a role', () => {
  test('named as a reference: a key\'s word or a relation\'s ends the name; a measure\'s does not', () => {
    for (const name of ['SupportRepId', 'ReportsTo', 'ShipVia', 'owner_id', 'created_by', 'parent_no', 'supportrepid', 'reportsto', 'shipvia']) assert.ok(namedAsReference(name), name);
    for (const name of ['Quantity', 'Milliseconds', 'rental_duration', 'id', 'UnitPrice', 'quantity', 'milliseconds', 'unitprice']) assert.ok(!namedAsReference(name), name);
  });

  test('a customer\'s support_rep_id, a person\'s reports_to and an order\'s ship_via are each found, to the kind their name says and no other', async () => {
    const want: Record<string, string> = { support_rep_id: 'people', reports_to: 'people', ship_via: 'shippers' };
    for (const [name, object] of Object.entries(want)) {
      const found = await from(name);
      assert.deepEqual(found.map((p) => p.target.object), [object], `${name}: ${JSON.stringify(found.map((p) => p.target.object))}`);
      assert.equal(found[0]!.state, 'validated', `${name}: its values hold`);
      assert.match(found[0]!.statement ?? '', /./);
    }
    // Only names reached the model: never a value.
    for (const sent of roleRequests) assert.ok(!/Customer \d|Person \d|Shipper \d/.test(sent), 'never a record value');
    assert.ok(roleRequests.some((x) => x.includes('support_rep_id') && x.includes('genre')), 'offered every kind of record its values fit');
  });

  test('read by the AI alone, with nothing in the records to check it, each waits for a person, asked about', async () => {
    const { questions } = await asked();
    const names = questions.flatMap((q) => q.names.map((n) => n.name));
    for (const name of ['support_rep_id', 'reports_to', 'ship_via']) {
      const [p] = await from(name);
      assert.equal(p!.meaning.established, false, `${name} is not used on the AI's word alone`);
      assert.ok(names.includes(name), `${name} is asked about`);
    }
  });

  test('a quantity, a measure, is never offered or linked', async () => {
    assert.deepEqual(await from('quantity'), []);
    assert.ok(roleRequests.every((x) => !x.includes('"quantity"')));
  });
});
