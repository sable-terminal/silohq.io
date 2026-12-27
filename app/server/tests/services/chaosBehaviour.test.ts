// ENG-790: links settled by how their records behave, on synthetic systems with history.
//
// People hired over ten years in payroll order, a third leaving in the last three; their system writes dates as SAP does
// (text, YYYYMMDD, 99991231 for no end), typed as text, so Silo finds them from their values (ENG-797). Purchase orders, each approved by
// someone employed on its date. Visits, each with a badge from a stock numbered like payroll numbers and given out in
// date order: every badge is a payroll number, and their numbers follow time as payroll numbers follow hiring, so neither
// values nor a plain comparison of dates tells them apart. Customers, orders naming theirs in customer_no, and despatches
// naming their order in order_no and its customer as consignee (now and then a related account). Every value of every reference is a key, so every link holds; the
// names say nothing. No model is reachable here, so nothing is read by Silo's AI: what is settled, its records settled.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { answerRelationshipQuestion, listRelationshipQuestions, listRelationships, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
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
const r = seeded(790);
const pad = (n: number, w = 5) => String(n).padStart(w, '0');
const DAY = 86_400_000;
const START = Date.UTC(2014, 0, 1);
const date = (d: number) => new Date(START + d * DAY).toISOString().slice(0, 10);
const WINDOW = 3_650 - 1_095;

const PEOPLE = Array.from({ length: 400 }, (_, i) => {
  const from = Math.floor((i / 400) * 3_650);
  const left = r() < 0.35 ? WINDOW + Math.floor(r() * 1_095) : null;
  // ENG-797: the people system writes its dates as SAP does, as text YYYYMMDD, and 99991231 for no end.
  const sap = (d: number) => date(d).replaceAll('-', '');
  return { payroll_no: `S${pad(i + 1)}`, hired_on: sap(from), left_on: left !== null && left > from ? sap(left) : '99991231', from, to: left !== null && left > from ? left : null };
});
const alive = (d: number) => PEOPLE.filter((p) => p.from <= d && (p.to === null || d <= p.to));
const days = (n: number) => Array.from({ length: n }, () => WINDOW + Math.floor(r() * 1_095)).sort((a, b) => a - b);
const ORDERS_P = days(1_500).map((d, i) => { const live = alive(d); return { po_no: `PO${pad(i + 1, 6)}`, raised_on: date(d), approved_by: live[Math.floor(r() * live.length)]!.payroll_no }; });
// ENG-798: a clocking system writes the staff number bare (17 for S00017): a key written differently on the two sides.
// Bare numbers are proposed against codes only where the field is named for what they refer to (D408), so it is staff_no.
const CLOCKINGS = days(1_200).map((d, i) => { const live = alive(d); return { clock_id: `CK${pad(i + 1, 6)}`, clocked_on: date(d), staff_no: String(Number(live[Math.floor(r() * live.length)]!.payroll_no.slice(1))) }; });
const VISIT_DAYS = days(1_500);
const VISITS = VISIT_DAYS.map((d, i) => ({ visit_no: `VS${pad(i + 1, 6)}`, visited_on: date(d), badge: `S${pad(1 + Math.floor((i / VISIT_DAYS.length) * 399))}` }));
const CUSTOMERS = Array.from({ length: 300 }, (_, i) => ({ customer_no: `A${pad(i + 1)}`, name: `Customer ${i + 1}` }));
const SALES = Array.from({ length: 1_200 }, (_, i) => ({ order_no: `SO${pad(i + 1, 6)}`, customer_no: CUSTOMERS[Math.floor(r() * 300)]!.customer_no }));
const DESPATCHES = SALES.map((o, i) => ({ despatch_no: `DN${pad(i + 1, 6)}`, order_no: o.order_no, consignee: r() < 0.98 ? o.customer_no : CUSTOMERS[Math.floor(r() * 300)]!.customer_no }));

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
  `select meaning->'behaviour' as b from ontology.relationship_patterns where id = $1`, [id])).rows[0]?.b)) as { verdict: string; test: string; words: string } | null;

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
    const strip = (rows: Record<string, unknown>[]) => rows.map(({ from: _f, to: _t, ...x }) => x);
    const rows = ({
      '/hr/staff': strip(PEOPLE), '/buying/purchase_orders': ORDERS_P, '/front/visits': VISITS, '/clock/clockings': CLOCKINGS,
      '/crm/customers': CUSTOMERS, '/sales/orders': SALES, '/warehouse/despatches': DESPATCHES,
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
  await connect('hr', [{ name: 'staff', identifier: ['payroll_no'], source: rest('/staff'), fields: [field('payroll_no'), field('hired_on'), field('left_on')] }]);
  await connect('buying', [{ name: 'purchase_orders', identifier: ['po_no'], source: rest('/purchase_orders'), fields: [field('po_no'), field('raised_on', 'date'), field('approved_by')] }]);
  await connect('front', [{ name: 'visits', identifier: ['visit_no'], source: rest('/visits'), fields: [field('visit_no'), field('visited_on', 'date'), field('badge')] }]);
  await connect('clock', [{ name: 'clockings', identifier: ['clock_id'], source: rest('/clockings'), fields: [field('clock_id'), field('clocked_on', 'date'), field('staff_no')] }]);
  await connect('crm', [{ name: 'customers', identifier: ['customer_no'], source: rest('/customers'), fields: [field('customer_no'), field('name')] }]);
  await connect('sales', [{ name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('customer_no')] }]);
  await connect('warehouse', [{ name: 'despatches', identifier: ['despatch_no'], source: rest('/despatches'), fields: [field('despatch_no'), field('order_no'), field('consignee')] }]);
  await settled(['approved_by', 'badge', 'consignee', 'staff_no']);
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('links settled by how their records behave (ENG-790)', () => {
  test('a person named on orders raised while they were employed: used, its authority its records, with why in counts', async () => {
    const p = await patternOf('approved_by');
    assert.equal(p.state, 'validated');
    assert.equal(p.meaning.authority, 'behaviour');
    assert.equal(p.meaning.established, true);
    const b = (await behaviourOf(p.id))!;
    assert.equal(b.verdict, 'supports');
    assert.equal(b.test, 'time');
    assert.match(b.words, /of [\d,]+ purchase order records \(chance [\d.]+%\).*raised_on fell between its hired_on and left_on/);
    for (const value of ['S00001', 'PO000001', '2024-']) assert.ok(!b.words.includes(value), 'counts and names, never a value');
  });

  test('ENG-798: a staff number written bare on one side (17 for S00017) is converted and checked by time as any other', async () => {
    const p = await patternOf('staff_no');
    const rule = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(`select rule from ontology.relationship_patterns where id = $1`, [p.id])).rows[0]!.rule) as { compare?: string };
    assert.equal(rule.compare, 'transform');
    const b = (await behaviourOf(p.id))!;
    assert.deepEqual([b.verdict, b.test], ['supports', 'time'], JSON.stringify(b));
    // ENG-796: its name settles it, and its records, read as for any named link, agree.
    assert.equal(p.meaning.authority, 'names');
  });

  test('badges numbered like staff and given out in date order are not settled: their numbering alone follows time', async () => {
    const p = await patternOf('badge');
    assert.notEqual(p.meaning.authority, 'behaviour');
    assert.equal(p.meaning.established, false, 'it waits for a person');
    assert.notEqual((await behaviourOf(p.id))!.verdict, 'supports');
  });

  test('a despatch\'s consignee is its order\'s customer: a second path of established links reaches the same customer', async () => {
    // A despatch's order_no and an order's customer_no are each named for what they hold, so the path from a despatch to its
    // order's customer is established; the consignee agrees with it 98 times in 100, where chance would agree almost never.
    const p = await patternOf('consignee');
    const b = (await behaviourOf(p.id))!;
    assert.equal(b.verdict, 'supports', JSON.stringify(b));
    assert.equal(b.test, 'agreement');
    assert.match(b.words, /consignee gave the customer reached through its order_no \(order\) and that record's customer_no/);
    assert.equal(p.meaning.authority, 'behaviour');
  });

  test('what its records settled is listed for a person to say right or wrong; wrong, its links stop being used', async () => {
    const { read } = await asked();
    const group = read.find((g) => g.names.some((n) => n.name === 'approved_by'))!;
    const named = group.names.find((n) => n.name === 'approved_by')!;
    assert.equal(named.behaviour?.verdict, 'supports');
    const r = await gateway.call(answerRelationshipQuestion, { body: { target: group.target, name: 'approved_by', answer: 'no', patternIds: named.links.map((l) => l.patternId) } }, keyed(root));
    assert.equal(r.decided, named.links.length);
    const p = await patternOf('approved_by');
    assert.equal(p.state, 'rejected');
    assert.equal(p.meaning.established, false);
  });

  test('each reading is evidence of kind behaviour, and audited in counts', async () => {
    const p = await patternOf('badge');
    const evidence = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select outcome, method from ontology.relationship_evidence where pattern_id = $1 and kind = 'behaviour'`, [p.id])).rows);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]!.outcome, 'insufficient');
    const audited = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select count(*)::int as n from platform.outbox where organisation_id = $1 and event = 'audit_event' and payload->>'event' = 'relationship_behaviour_read'`, [cell.org])).rows[0]!.n as number);
    assert.ok(audited >= 1);
  });
});
