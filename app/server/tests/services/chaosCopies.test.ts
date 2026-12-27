// ENG-801: the checks a person building a pipeline makes, from the records alone, on registers that keep no dates.
//
// Customers, with no dates, each in one of forty towns; invoices naming theirs in bill_to (a role: its name does not say
// customer) and carrying the customer's town as billing_town, now and then another. Helpdesk tickets naming accounts in
// account, written like customer numbers but another party's, each ticket with a town of its own. Stops, with no dates;
// advertising panels each at a stop, naming it in stop, and carrying an advertiser's own reference written like stop codes
// in stop_ref. Every value of every reference is a key, so every link holds. No model is reachable here, so nothing is
// read by Silo's AI: what is settled, its records settled.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { listRelationshipQuestions, listRelationships, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

/** mulberry32: the same records every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r = seeded(801);
const pad = (n: number, w = 5) => String(n).padStart(w, '0');
const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;

const TOWNS = Array.from({ length: 40 }, (_, i) => `Town ${i + 1}`);
const CUSTOMERS = Array.from({ length: 300 }, (_, i) => ({ customer_no: `A${pad(i + 1)}`, name: `Customer ${i + 1}`, address: `${i + 1} High Street`, town: pick(TOWNS) }));
const INVOICES = Array.from({ length: 1_200 }, (_, i) => {
  const c = pick(CUSTOMERS);
  return { invoice_no: `IN${pad(i + 1, 6)}`, bill_to: c.customer_no, sent_to: c.address, billing_town: r() < 0.96 ? c.town : pick(TOWNS), amount: Math.round(r() * 100_000) / 100 };
});
const TICKETS = Array.from({ length: 900 }, (_, i) => ({ ticket_no: `TK${pad(i + 1, 6)}`, account: `A${pad(1 + Math.floor(r() * 300))}`, town: pick(TOWNS) }));
const STOPS = Array.from({ length: 900 }, (_, i) => ({ stop_code: `ST${pad(i + 1)}`, stop_name: `Stop ${i + 1}` }));
const PANELS = Array.from({ length: 700 }, (_, i) => ({ panel_id: `AP${pad(i + 1)}`, stop: pick(STOPS).stop_code, stop_ref: `ST${pad(1 + Math.floor(r() * 900))}`, size: pick(['6 sheet', '48 sheet']) }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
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
const patternOf = async (holderField: string) => (await patterns()).find((p) => p.holder.field === holderField)!;
const asked = async () => gateway.call(listRelationshipQuestions, {}, cell.as(root));
const behaviourOf = async (id: string) => (await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
  `select meaning->'behaviour' as b from ontology.relationship_patterns where id = $1`, [id])).rows[0]?.b)) as { verdict: string; test: string; words: string; checked: boolean } | null;

/** Waits until the records of every reference have been read (or a minute and a half has passed). */
async function settled(names: readonly string[]): Promise<void> {
  const until = Date.now() + 90_000;
  for (;;) {
    const ps = await patterns();
    const read = await Promise.all(names.map(async (n) => { const p = ps.find((x) => x.holder.field === n); return p === undefined ? null : behaviourOf(p.id); }));
    if (read.every((b) => b !== null)) return;
    if (Date.now() > until) assert.fail(`not read: ${names.filter((_, i) => read[i] === null).join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({
      '/crm/customers': CUSTOMERS, '/billing/invoices': INVOICES, '/helpdesk/tickets': TICKETS, '/network/stops': STOPS, '/advertising/panels': PANELS,
    } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService(), 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  await connect('crm', [{ name: 'customers', identifier: ['customer_no'], source: rest('/customers'), fields: [field('customer_no'), field('name'), field('address'), field('town')] }]);
  await connect('billing', [{ name: 'invoices', identifier: ['invoice_no'], source: rest('/invoices'), fields: [field('invoice_no'), field('bill_to'), field('sent_to'), field('billing_town'), field('amount', 'number')] }]);
  await connect('helpdesk', [{ name: 'tickets', identifier: ['ticket_no'], source: rest('/tickets'), fields: [field('ticket_no'), field('account'), field('town')] }]);
  await connect('network', [{ name: 'stops', identifier: ['stop_code'], source: rest('/stops'), fields: [field('stop_code'), field('stop_name')] }]);
  await connect('advertising', [{ name: 'panels', identifier: ['panel_id'], source: rest('/panels'), fields: [field('panel_id'), field('stop'), field('stop_ref'), field('size')] }]);
  await settled(['bill_to', 'account', 'stop', 'stop_ref', 'sent_to']);
  // Each of a panel's two fields is read again once the other is linked; wait until both have been read with the other.
  const until = Date.now() + 90_000;
  for (;;) {
    const read = await Promise.all(['stop', 'stop_ref'].map(async (n) => behaviourOf((await patternOf(n)).id)));
    if (read.every((b) => b?.test === 'siblings')) break;
    if (Date.now() > until) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('ENG-801: the checks a person building a pipeline makes, from the records alone', () => {
  test('invoices carrying their customer\'s address and town: bill_to is used, on its records\' copied details, with why in counts', async () => {
    const p = await patternOf('bill_to');
    assert.equal(p.target.object, 'customers');
    assert.equal(p.meaning.authority, 'behaviour');
    assert.equal(p.meaning.established, true);
    const b = (await behaviourOf(p.id))!;
    assert.equal(b.test, 'echo');
    // The strongest copy is said: the address it copies (every one different), or the town.
    assert.match(b.words, /(sent_to was the address|billing_town was the town) of the customer its bill_to names/);
    assert.ok(!/Customer \d|Town \d|A\d{5}/.test(b.words), 'counts and names, never a value');
  });

  test('an invoice\'s address matching its customer\'s (each different) is that detail copied: the other copies never vouch for it', async () => {
    const p = (await patterns()).find((x) => x.holder.field === 'sent_to');
    assert.ok(p !== undefined, 'found: every value is one customer\'s address');
    assert.equal(p.target.field, 'address');
    assert.equal(p.meaning.established, false);
    assert.notEqual((await behaviourOf(p.id))?.test, 'echo');
  });

  test('tickets naming another party\'s accounts, with towns of their own: nothing settles them, so they wait', async () => {
    const p = await patternOf('account');
    assert.equal(p.state, 'validated');
    assert.equal(p.meaning.established, false);
    assert.notEqual((await behaviourOf(p.id))?.verdict, 'supports');
  });

  test('a panel\'s stop and stop_ref name different stops: neither stands on its name, both wait for a person, said why', async () => {
    for (const name of ['stop', 'stop_ref']) {
      const p = await patternOf(name);
      assert.equal(p.target.object, 'stops');
      assert.equal(p.meaning.says, 'target', `${name} is named for the stop`);
      const b = (await behaviourOf(p.id))!;
      assert.equal(b.verdict, 'contradicts', `${name}: ${b.words}`);
      assert.equal(b.test, 'siblings');
      assert.match(b.words, /stop and stop_ref are both named for the stop|stop_ref and stop are both named for the stop/);
      assert.equal(p.meaning.established, false, `${name} is not used on its name`);
    }
    const { questions } = await asked();
    const names = questions.filter((q) => q.target.object === 'stops').flatMap((q) => q.names.map((n) => n.name.toLowerCase()));
    assert.ok(names.includes('stop') && names.includes('stop_ref'), `both asked about: ${names.join(', ')}`);
  });
});
