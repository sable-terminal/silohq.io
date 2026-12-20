// The Warehouse as a clone of the business (ENG-680; Tommy, 20 December 2026: C.H.A.O.S always on, the Warehouse
// optional, and a system connected later granted to it in the name of the person who connected it).
//
// The rules, pure; then three systems, as a manufacturer might hold them (a product system's parts, a manufacturing
// system's batches holding part references, a quality system's inspections holding batch references), with no key
// declared between them: every link is one C.H.A.O.S inferred from the values. A Warehouse made with no types named
// keeps the two systems connected so far, whole. The quality system, connected afterwards by a person, is granted to the
// Warehouse in that person's name, and the Warehouse follows the map into its types. A link that holds is written; once
// the quality system re-keys its inspections and someone disputes the link, it is tested again and fails, and it is no
// longer written or read as fact while the batches it starts from carry on syncing. BigQuery is the stand-in (warehouse.helper.ts); everything else runs as real
// processes. Synthetic data.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { disputeRelationship } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { warehouseCoverage } from '../../src/contracts/warehouse/read.contract.ts';
import { createWarehouse, getWarehouse, syncWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { createWarehouseProvisionerService } from '../../src/routes/warehouse-provisioner/index.route.ts';
import { createWarehouseSchemaService } from '../../src/routes/warehouse-schema/index.route.ts';
import { createWarehouseSyncService } from '../../src/routes/warehouse-sync/index.route.ts';
import { followPlan, mapTypes } from '../../src/services/warehouse-provisioner/follow.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { createFakeBigQuery, type FakeBigQuery } from './warehouse.helper.ts';

// ----------------------------------------------------------------------------- the rules (pure)

const C1 = uuidv7();
const C2 = uuidv7();
const typeOfTest = (id: string, status: string, properties: [string, string][], connections: string[]) => ({
  id, status, properties: properties.map(([apiName, s]) => ({ apiName, status: s })), contributingObjects: connections.map((connectionId) => ({ connectionId })),
});
const manifestOf = (types: ReturnType<typeof typeOfTest>[]) => ({ objectTypes: types, linkTypes: [], version: { id: uuidv7() } }) as unknown as OntologyManifest;

describe('what the map gives a Warehouse (pure)', () => {
  test('every active type with an active property, on systems it may read, with all its active properties', () => {
    const [a, b, c, d, e] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const manifest = manifestOf([
      typeOfTest(a, 'active', [['name', 'active'], ['old', 'retired'], ['rating', 'active']], [C1]),
      typeOfTest(b, 'active', [['ref', 'active']], [C1, C2]),
      typeOfTest(c, 'retired', [['x', 'active']], [C1]),
      typeOfTest(d, 'active', [['gone', 'retired']], [C1]),
      typeOfTest(e, 'active', [['y', 'active']], []),
    ]);
    assert.deepEqual(mapTypes(manifest, new Set([C1])), [{ objectTypeId: a, properties: ['name', 'rating'] }],
      'b is read partly through a system it may not read; c is retired; d has no active property; e has no system');
    assert.deepEqual(mapTypes(manifest, new Set([C1, C2])).map((t) => t.objectTypeId), [a, b]);
  });

  test('a pass adds what is new, restores each type to all its properties, and stops keeping a retired type', () => {
    const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()];
    const manifest = manifestOf([
      typeOfTest(a, 'active', [['name', 'active'], ['rating', 'active']], [C1]),
      typeOfTest(b, 'active', [['ref', 'active']], [C1]),
      typeOfTest(c, 'retired', [['x', 'active']], [C1]),
    ]);
    const live = [{ id: 'n-a', objectTypeId: a, nominatedProperties: ['name'] }, { id: 'n-c', objectTypeId: c, nominatedProperties: ['x'] }];
    const plan = followPlan(manifest, live, new Set([C1]));
    assert.deepEqual(plan.add, [{ objectTypeId: b, properties: ['ref'] }]);
    assert.deepEqual(plan.change, [{ id: 'n-a', objectTypeId: a, properties: ['name', 'rating'] }]);
    assert.deepEqual(plan.remove, [{ id: 'n-c', objectTypeId: c }]);
    const settled = followPlan(manifest, [{ id: 'n-a', objectTypeId: a, nominatedProperties: ['rating', 'name'] }, { id: 'n-b', objectTypeId: b, nominatedProperties: ['ref'] }], new Set([C1]));
    assert.deepEqual(settled, { add: [], change: [], remove: [] }, 'nothing to do once it matches, in any order');
  });
});

// ----------------------------------------------------------------------------- on a cell

const PARTS = Array.from({ length: 60 }, (_, i) => ({ part_number: `PN-${String(i + 1).padStart(4, '0')}`, name: `Bracket ${i + 1}` }));
const BATCHES = Array.from({ length: 80 }, (_, i) => ({ batch_id: `B-${1001 + i}`, part_ref: PARTS[i % 60]!.part_number, quantity: String(10 + (i % 7)) }));
let INSPECTIONS = Array.from({ length: 50 }, (_, i) => ({ inspection_id: `INS-${i + 1}`, batch_ref: BATCHES[i]!.batch_id, result: ['pass', 'hold'][i % 2]! }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let bq: FakeBigQuery;
let warehouse: WarehouseView;
let manifest: OntologyManifest;
const connections: Record<string, string> = {};
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });
const SYSTEMS = {
  plm: [{ name: 'parts', identifier: ['part_number'], source: rest('/parts'), fields: [field('part_number'), field('name')] }],
  mes: [{ name: 'batches', identifier: ['batch_id'], source: rest('/batches'), fields: [field('batch_id'), field('part_ref'), field('quantity')] }],
  qms: [{ name: 'inspections', identifier: ['inspection_id'], source: rest('/inspections'), fields: [field('inspection_id'), field('batch_ref'), field('result')] }],
} as const;

/** A system connected by root, as a person connects one; its objects mapped into the ontology. */
async function connect(slug: keyof typeof SYSTEMS): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects: [...SYSTEMS[slug]],
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied', slug);
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  connections[slug] = connection.id;
  return connection.id;
}

const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
const linkInto = (holder: string) => manifest.linkTypes.find((l) => l.routes.some((r) => r.sourceObject === holder && r.origin === 'inferred'))!;
const current = () => gateway.call(getWarehouse, {}, cell.as(root));
const query = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(sql, params))).rows as T[];

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const found = await check();
      if (found !== undefined) return found;
    } catch (error) { last = error; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last === undefined ? '' : `: ${String(last)}`}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
const linkTable = (w: WarehouseView, holder: string) => w.tables.find((t) => t.kind === 'link' && t.linkTypeId === linkInto(holder).id);

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/plm/parts': PARTS, '/mes/batches': BATCHES, '/qms/inspections': INSPECTIONS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  // Fixed ports, as in a cell: connect-registry, started first, reaches the Warehouse when a system is connected.
  cell = await createConnectCell({ portBase: 52_100 + (process.pid % 40) * 100 });
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [cell.org]));
  bq = createFakeBigQuery();
  const env = { BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', WAREHOUSE_FOLLOW_INTERVAL_SECONDS: '1' };
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  await cell.start(createWarehouseSchemaService({ bigQuery: bq }), 'warehouse-schema', 'test_app', env);
  await cell.start(createWarehouseSyncService({ bigQuery: bq, schedule: false }), 'warehouse-sync', 'test_app', env);
  await cell.start(createWarehouseProvisionerService({ bigQuery: bq }), 'warehouse-provisioner', 'test_app', env);
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  await connect('plm');
  await connect('mes');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('a Warehouse follows the C.H.A.O.S map (ENG-680)', () => {
  test('made with no types named, it keeps the whole business as the map has it, on the systems its creator granted', async () => {
    const made = await gateway.call(createWarehouse, { body: { purpose: 'The business, kept whole', retentionDays: 365 } }, keyed(root));
    assert.deepEqual(made.nominations.map((n) => [n.objectTypeId, [...n.properties].sort(), n.origin]).sort(), [
      [typeOf('parts').id, typeOf('parts').properties.filter((p) => p.status === 'active').map((p) => p.apiName).sort(), 'map'],
      [typeOf('batches').id, typeOf('batches').properties.filter((p) => p.status === 'active').map((p) => p.apiName).sort(), 'map'],
    ].sort());
    const kept = await query<{ connection_id: string; granted_by: string }>('select connection_id, granted_by from siloes.warehouse_connections order by granted_at');
    assert.deepEqual(kept.map((k) => k.connection_id).sort(), [connections['plm'], connections['mes']].sort());
    assert.ok(kept.every((k) => k.granted_by === root.membershipId), 'granted in the creator\'s authority');
    warehouse = await until('the Warehouse to be active, its link written', async () => {
      const w = await current();
      return w.status === 'active' && linkTable(w, 'batches')?.linkStanding === 'stands' ? w : undefined;
    });
    // The parts link is inferred: the sync's read tested it against the records before writing it.
    assert.equal(linkTable(warehouse, 'batches')!.rowCount, 80, 'every batch linked to its part');
    const pattern = await query<{ state: string }>('select state from ontology.relationship_patterns where route_id = $1', [linkInto('batches').routes[0]!.id]);
    assert.equal(pattern[0]!.state, 'validated', 'validated on use, never applied as fact before');
  });

  test('a system connected later is granted to the Warehouse in the name of the person who connected it, and the map is followed into its types', async () => {
    const qms = await connect('qms');
    const kept = await query<{ granted_by: string }>('select granted_by from siloes.warehouse_connections where connection_id = $1', [qms]);
    assert.deepEqual(kept.map((k) => k.granted_by), [root.membershipId]);
    const events = await query<{ n: number }>(`select count(*)::int as n from platform.outbox where payload->>'event' = 'warehouse_connection_kept'`);
    assert.equal(events[0]!.n, 1);
    const grants = await query<{ n: number }>(`select count(*)::int as n from iam.connection_grants g join siloes.warehouse_projects p on p.service_principal_id = g.grantee_service_principal_id
      where g.connection_id = $1 and g.revoked_at is null`, [qms]);
    assert.equal(grants[0]!.n, 1, 'the Warehouse\'s principal may read it');
    const followed = await until('the Warehouse to follow the map into inspections, and write its link', async () => {
      const w = await current();
      const kept = w.nominations.find((n) => n.objectTypeId === typeOf('inspections').id);
      return kept?.origin === 'map' && linkTable(w, 'inspections')?.linkStanding === 'stands' ? w : undefined;
    });
    assert.equal(linkTable(followed, 'inspections')!.rowCount, 50);
    const passes = await query<{ d: Record<string, unknown> }>(`select payload->'detail' as d from platform.outbox where payload->>'event' = 'warehouse_map_followed'`);
    assert.ok(passes.some((p) => p.d['types_added'] === 1), 'the pass is recorded with what it took');
    warehouse = followed;
  });

  test('a link that stops holding is not written: its rows are kept, its table says why, and it is not read as fact; the type it starts from still syncs', async () => {
    // The quality system re-keys its inspections: most batch references are now its own job numbers. A validated link is
    // used as it stands until the map has a reason to test it again: here a person who knows disputes it (relationshipMap
    // tests the other reasons), and the next read crosses it only after testing it.
    INSPECTIONS = INSPECTIONS.map((x, i) => (i < 40 ? { ...x, batch_ref: `JOB-${7000 + i}` } : x));
    const [pattern] = await query<{ id: string }>('select id from ontology.relationship_patterns where route_id = $1', [linkInto('inspections').routes[0]!.id]);
    await gateway.call(disputeRelationship, { params: { patternId: pattern!.id }, body: { reason: 'the quality system now keys inspections by job number' } }, cell.as(root));
    const [project] = await query<{ id: string; service_principal_id: string }>('select id, service_principal_id from siloes.warehouse_projects');
    const asWarehouse = { request: { organisationId: cell.org, servicePrincipalId: project!.service_principal_id }, correlationId: uuidv7() };
    const before = (await query<{ n: number }>(`select count(*)::int as n from siloes.warehouse_sync_runs r join siloes.warehouse_tables t on t.id = r.warehouse_table_id
      where t.object_type_id = $1 and r.status = 'completed'`, [typeOf('batches').id]))[0]!.n;
    await cell.client('warehouse-provisioner').call(syncWarehouse, { params: { warehouseId: project!.id }, body: { mode: 'scheduled', objectTypeIds: [typeOf('batches').id] } }, asWarehouse);
    // Tested again on the batches' sync, it does not hold: a validated link that fails a later test is stale (not yet
    // rejected, which waits for the evidence to settle), so it may not be followed, and the Warehouse records it unproven.
    const failed = await until('the inspections link to be recorded as no longer proven', async () => {
      const w = await current();
      return linkTable(w, 'inspections')?.linkStanding === 'unproven' ? w : undefined;
    }, 30_000).catch(async (error: unknown) => {
      const why = {
        pattern: await query('select state, stale, stale_cause from ontology.relationship_patterns where id = $1', [pattern!.id]),
        runs: await query(`select t.table_name, r.mode, r.status, r.error from siloes.warehouse_sync_runs r join siloes.warehouse_tables t on t.id = r.warehouse_table_id order by r.started_at`),
        links: (await current()).tables.filter((t) => t.kind === 'link').map((t) => [t.tableName, t.linkStanding, t.rowCount, t.lastSyncedAt]),
      };
      throw new Error(`${String(error)}: ${JSON.stringify(why)}`);
    });
    assert.equal(linkTable(failed, 'inspections')!.rowCount, 50, 'its rows are kept as they were');
    assert.equal(linkTable(failed, 'batches')!.linkStanding, 'stands', 'the parts link still holds and is still written');
    const runs = await until('the batches sync to complete', async () => {
      const n = (await query<{ n: number }>(`select count(*)::int as n from siloes.warehouse_sync_runs r join siloes.warehouse_tables t on t.id = r.warehouse_table_id
        where t.object_type_id = $1 and r.status = 'completed'`, [typeOf('batches').id]))[0]!.n;
      return n > before ? n : undefined;
    });
    assert.ok(runs > before, 'the type\'s sync completed, not failed');
    const [stale] = await query<{ stale: boolean; stale_cause: string }>('select stale, stale_cause from ontology.relationship_patterns where id = $1', [pattern!.id]);
    assert.equal(stale!.stale, true);
    assert.match(stale!.stale_cause, /only 10 of the 50 values in inspections\.batch_ref are batches\.batch_id keys/, 'the map says what was found');
    const changes = await query<{ d: Record<string, unknown> }>(`select payload->'detail' as d from platform.outbox where payload->>'event' = 'warehouse_link_standing_changed'
      and payload->'detail'->>'standing' = 'unproven'`);
    assert.deepEqual(changes.map((c) => [c.d['link_type_id'], c.d['was']]), [[linkInto('inspections').id, 'stands']], 'it says so');
    const coverage = await cell.client('executor').call(warehouseCoverage, {
      body: { objectTypeIds: [typeOf('batches').id], linkTypeIds: [linkInto('inspections').id, linkInto('batches').id] },
    }, cell.as(root));
    assert.deepEqual((coverage.links ?? []).map((l) => l.linkTypeId), [linkInto('batches').id], 'a link that does not stand is not answered from the Warehouse');
  });

  test('each type keeps all its active properties: a narrowed list is restored by the next pass', async () => {
    const parts = typeOf('parts');
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `update siloes.silo_object_types set nominated_properties = array['name'] where object_type_id = $1 and removed_at is null`, [parts.id]));
    const all = parts.properties.filter((p) => p.status === 'active').map((p) => p.apiName).sort();
    await until('the parts properties to be restored', async () => {
      const w = await current();
      const n = w.nominations.find((x) => x.objectTypeId === parts.id);
      return n !== undefined && JSON.stringify([...n.properties].sort()) === JSON.stringify(all) ? true : undefined;
    });
  });
});
