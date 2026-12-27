// Links across systems (D408): the pure rules, then derivation with two systems. An ERP knows suppliers and deliveries
// (each delivery's lot unique); a quality system's inspections hold a supplier code and a lot number, a status code
// and a free-text note, and declare no key into the ERP, as no system can. Deriving the quality system after the ERP
// proposes the inspection's links to the supplier and the delivery, from the values, marked inferred, and applies them
// automatically where they are confident; the status and the note are no links. Deriving the ERP first and the quality
// system second, or the other way round, finds the same links (both directions are read).

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { namesKey } from '../../src/utils/linkMeaning.util.ts';
import { affinity, judgeAcross, judgeRows, keysOf, ownCodes, AFFINITY_CONFIDENCE, SMALL_SET_CONFIDENCE } from '../../src/services/ontology/linksAcross.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

describe('the rules (pure)', () => {
  test('affinity: the same name, the same name less _code/_no/_id, or the other object named in it', () => {
    assert.ok(affinity('supplier_code', 'suppliers', 'supplier_code'));
    assert.ok(affinity('VEND_NO', 'vendor', 'vend_no'));
    assert.ok(affinity('supplier_id', 'suppliers', 'code'));
    assert.ok(affinity('lot', 'deliveries', 'lot_number'));
    assert.ok(!affinity('quantity', 'bom_lines', 'bom_line_id'));
    assert.ok(!affinity('inspector', 'suppliers', 'supplier_code'));
  });

  test('ENG-801: the other object named in a field counts only where no detail of it follows (a duration, a name, a date)', () => {
    assert.ok(affinity('billing_customer', 'customers', 'customer_no'));
    assert.ok(affinity('part_fitted', 'parts', 'part_code'));
    assert.ok(affinity('manager_staff_id', 'staff', 'staff_id'));
    assert.ok(!affinity('rental_duration', 'rental', 'rental_id'));
    assert.ok(!affinity('customer_name', 'customers', 'id'));
    assert.ok(!affinity('order_date', 'orders', 'order_key'));
    assert.ok(namesKey('installed_part', 'part_number'));
    assert.ok(!namesKey('rental_duration', 'rental_id'));
    assert.ok(!namesKey('part_description', 'part_code'));
  });

  test('many values: nearly all keys, credibly; a few strays allowed, a coincidence not', () => {
    const keys = new Set(Array.from({ length: 200 }, (_, i) => `LOT-${i}`));
    const lots = Array.from({ length: 60 }, (_, i) => `LOT-${i}`);
    assert.ok(judgeAcross(lots, keys, true)!.confidence >= 0.9);
    assert.ok(judgeAcross(lots, keys, false)!.confidence >= 0.85, 'unnamed, still credible from the values');
    const half = [...lots.slice(0, 30), ...Array.from({ length: 30 }, (_, i) => `X-${i}`)];
    assert.equal(judgeAcross(half, keys, true), undefined, 'half the values are no keys: no link');
  });

  test('a handful of codes: all keys and distinctive; named for it, applied; unnamed, left for a person', () => {
    const suppliers = new Set(['SUP-01', 'SUP-02', 'SUP-03', 'SUP-04', 'SUP-05', 'SUP-06', 'SUP-07', 'SUP-08']);
    assert.equal(judgeAcross(['SUP-01', 'SUP-05', 'SUP-07'], suppliers, true)!.confidence, AFFINITY_CONFIDENCE);
    assert.equal(judgeAcross(['SUP-01', 'SUP-05', 'SUP-07'], suppliers, false)!.confidence, SMALL_SET_CONFIDENCE);
    assert.equal(judgeAcross(['SUP-01', 'SUP-99'], suppliers, true), undefined, 'one is no supplier');
    assert.equal(judgeAcross(['A', 'C', 'R'], new Set(['A', 'B', 'C', 'R']), false), undefined, 'short codes coincide too easily');
  });

  test('D-54: a few records each naming a record that does not exist: short over distinct values, a link over records', () => {
    // Forty sites; a field holding them in 1,980 records, and ten other codes, each a different missing site, in 20.
    const sites = new Set(Array.from({ length: 40 }, (_, i) => `ST-${String(i).padStart(3, '0')}`));
    const real = [...sites];
    const missing = Array.from({ length: 10 }, (_, i) => `ST-9${String(i).padStart(2, '0')}`);
    const values = [...real, ...missing];
    const rows = new Map<string, number>([...real.map((v) => [v, 49.5] as const), ...missing.map((v) => [v, 2] as const)].map(([v, n]) => [v, Math.round(n)]));
    assert.equal(judgeAcross(values, sites, true), undefined, 'a fifth of the distinct values name nothing: short of D408');
    const judged = judgeRows(values, rows, sites, true)!;
    assert.ok(judged !== undefined && judged.confidence >= 0.9, JSON.stringify(judged));
    assert.deepEqual([judged.contained, judged.distinct, judged.rows.total - judged.rows.contained], [40, 50, 20]);
    // Half the records naming nothing is no link; whole numbers unnamed are none either; under ten keys proves nothing.
    assert.equal(judgeRows(values, new Map([...real.map((v) => [v, 1] as const), ...missing.map((v) => [v, 4] as const)]), sites, true), undefined);
    const numbers = Array.from({ length: 30 }, (_, i) => String(i + 1));
    assert.equal(judgeRows(numbers, new Map(numbers.map((v) => [v, 10])), new Set(numbers), false), undefined);
    assert.equal(judgeRows(real.slice(0, 9), new Map(real.map((v) => [v, 100])), sites, true), undefined, 'nine keys: too few');
  });

  test('ENG-792: a field may name records of its own object only where its values are codes with letters and digits', () => {
    assert.equal(ownCodes(Array.from({ length: 12 }, (_, i) => `SC-${String(i + 1).padStart(3, '0')}`)), true);
    assert.equal(ownCodes(Array.from({ length: 12 }, (_, i) => String(i + 1))), false, 'bare numbers fall in any run of record numbers');
    assert.equal(ownCodes(['SC-001']), false, 'one value says nothing');
    assert.equal(ownCodes(Array.from({ length: 12 }, (_, i) => ['north', 'south'][i % 2]!)), false, 'words are no codes');
  });

  test('whole numbers only where the name says what they refer to', () => {
    const ids = new Set(Array.from({ length: 40 }, (_, i) => String(i + 1)));
    const quantities = Array.from({ length: 12 }, (_, i) => String(i + 1));
    assert.equal(judgeAcross(quantities, ids, false), undefined, 'a quantity is no record number');
    assert.ok(judgeAcross(quantities, ids, true) !== undefined);
  });

  test('keys: the identifier, declared unique fields, and fields profiled with every value different', () => {
    const profile = (rowCount: number, distinctCount: number) => ({
      sourceObject: 'deliveries', fieldPath: '', rowCount, distinctCount, nullCount: 0, emptyCount: 0, minLength: 1, maxLength: 9, typeConformanceCount: rowCount,
      profiledAt: '', connectorVersion: '1',
    });
    const o = {
      name: 'deliveries', label: undefined, identifier: ['id'], uniqueKeys: [['grn']], relationships: [],
      fields: [{ name: 'id', type: 'string' as const, nullable: false }, { name: 'grn', type: 'string' as const, nullable: false },
        { name: 'lot', type: 'string' as const, nullable: false }, { name: 'supplier', type: 'string' as const, nullable: false }],
    };
    const keys = keysOf(o, new Map([['lot', profile(50, 50)], ['supplier', profile(50, 8)]]));
    assert.deepEqual(keys, [{ field: 'id', kind: 'identifier' }, { field: 'grn', kind: 'unique' }, { field: 'lot', kind: 'distinct' }]);
  });
});

const SUPPLIERS = Array.from({ length: 8 }, (_, i) => ({ supplier_code: `SUP-0${i + 1}`, name: `Supplier ${i + 1}` }));
const DELIVERIES = Array.from({ length: 40 }, (_, i) => ({ delivery_id: `GRN-${9001 + i}`, supplier_code: `SUP-0${(i % 8) + 1}`, lot_number: `LT-26${String(i).padStart(2, '0')}` }));
const RETURNS = DELIVERIES.slice(0, 12).map((d, i) => ({ return_id: `RMA-${i + 1}`, delivery_id: d.delivery_id, reason: ['damaged', 'wrong part'][i % 2] }));
// ENG-792: sites, each in a parent site (the first four are regions), on a floor numbered like the sites' own numbers.
const SITES = Array.from({ length: 40 }, (_, i) => ({
  site_code: `SC-${String(i + 1).padStart(3, '0')}`, parent_site: i < 4 ? null : `SC-${String((i % 4) + 1).padStart(3, '0')}`, site_no: String(i + 1), floor: String((i % 12) + 1),
}));
const INSPECTIONS = DELIVERIES.map((d, i) => ({
  inspection_id: `INS-${i + 1}`, supplier_code: d.supplier_code, lot_number: d.lot_number, result: ['A', 'C', 'R'][i % 3], note: `checked ${i % 5}`,
}));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });

/** Connected and tested; live unless `live` is false (as a system is when its types are confirmed while connecting it). */
async function connect(slug: string, objects: unknown[], live = true): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of live ? ['probe', 'confirm', 'activate'] as const : ['probe', 'confirm'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return connection.id;
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const body: Record<string, unknown> = { '/erp/suppliers': SUPPLIERS, '/erp/deliveries': DELIVERIES, '/qms/inspections': INSPECTIONS, '/wms/returns': RETURNS, '/estates/sites': SITES };
    const rows = body[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(ontologyService, 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('deriving two systems', () => {
  test('the quality system\'s inspections are linked to the ERP\'s suppliers and deliveries, from the values', async () => {
    const erp = await connect('erp', [
      { name: 'suppliers', identifier: ['supplier_code'], source: rest('/suppliers'), fields: [field('supplier_code'), field('name')] },
      { name: 'deliveries', identifier: ['delivery_id'], uniqueKeys: [['lot_number']], source: rest('/deliveries'),
        fields: [field('delivery_id'), field('supplier_code'), field('lot_number')], relationships: [{ field: 'supplier_code', targetObject: 'suppliers', targetField: 'supplier_code', kind: 'foreign_key' }] },
    ]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: erp } }, keyed(root))).outcome, 'applied');
    const qms = await connect('qms', [
      { name: 'inspections', identifier: ['inspection_id'], source: rest('/inspections'),
        fields: [field('inspection_id'), field('supplier_code'), field('lot_number'), field('result'), field('note')] },
    ]);
    const out = await gateway.call(deriveAndApply, { body: { connectionId: qms } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    if (out.outcome !== 'applied') return;
    const across = out.proposal.decisions.filter((d) => d.kind === 'link_type');
    const routes = across.map((d) => (d.definition as { routes: { sourceObject: string; foreignKeyField: string; referencedObject?: string; referencedField: string; origin: string }[] }).routes[0]!)
      .map((r) => [r.sourceObject, r.foreignKeyField, r.referencedObject, r.referencedField, r.origin]).sort();
    assert.deepEqual(routes, [
      ['inspections', 'lot_number', 'deliveries', 'lot_number', 'inferred'],
      ['inspections', 'supplier_code', 'suppliers', 'supplier_code', 'inferred'],
    ], 'the result code and the note are no links');
    assert.ok(across.every((d) => d.status === 'accepted'), 'confident, and named for what they refer to: applied');
    assert.match(across.find((d) => /supplier_code/.test(d.evidence[0]!.detail))!.evidence[0]!.detail, /8 of 8 distinct inspections\.supplier_code values in qms are suppliers identifiers in erp/);

    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const inspection = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === 'inspections'))!;
    assert.equal(manifest.objectTypes.filter((t) => t.contributingObjects.some((c) => c.sourceObject === 'inspections')).length, 1, 'inspections are their own type, never joined to suppliers');
    const links = manifest.linkTypes.filter((l) => l.toTypeId === inspection.id);
    assert.equal(links.length, 2);
    assert.ok(links.every((l) => l.routes[0]!.referencedConnectionId === erp && l.routes[0]!.connectionId === qms));
  });

  test('a system whose types are made before it goes live still has its links found (walkthrough, 6 Dec 2026)', async () => {
    // As connecting from documentation does it: tested and confirmed, its types made, then live.
    const wms = await connect('wms', [
      { name: 'returns', identifier: ['return_id'], source: rest('/returns'), fields: [field('return_id'), field('delivery_id'), field('reason')] },
    ], false);
    const out = await gateway.call(deriveAndApply, { body: { connectionId: wms } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    if (out.outcome !== 'applied') return;
    const links = out.proposal.decisions.filter((d) => d.kind === 'link_type');
    assert.deepEqual(links.map((d) => (d.definition as { routes: { foreignKeyField: string; referencedObject?: string }[] }).routes[0]!).map((r) => [r.foreignKeyField, r.referencedObject]),
      [['delivery_id', 'deliveries']], 'read as it is being built, its returns are linked to the ERP\'s deliveries');
    assert.equal(links[0]!.status, 'accepted');
  });
});

describe('a link from a kind of record to itself (ENG-792)', () => {
  test('a site\'s parent site is found from the values; a floor numbered like the sites\' own numbers is not', async () => {
    const estates = await connect('estates', [
      { name: 'sites', identifier: ['site_code'], uniqueKeys: [['site_no']], source: rest('/sites'),
        fields: [field('site_code'), { ...field('parent_site'), nullable: true }, field('site_no'), field('floor')] },
    ]);
    const out = await gateway.call(deriveAndApply, { body: { connectionId: estates } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    if (out.outcome !== 'applied') return;
    const routes = out.proposal.decisions.filter((d) => d.kind === 'link_type')
      .map((d) => (d.definition as { routes: { sourceObject: string; foreignKeyField: string; referencedObject?: string; referencedField: string }[] }).routes[0]!)
      .map((r) => [r.sourceObject, r.foreignKeyField, r.referencedObject ?? r.sourceObject, r.referencedField]);
    assert.deepEqual(routes, [['sites', 'parent_site', 'sites', 'site_code']], 'the parent site, never the floor against the sites\' numbers');
  });
});
