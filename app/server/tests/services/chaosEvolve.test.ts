// C.H.A.O.S stage 10 (ENG-646, D442; CH-80 to 87): workflows evolve safely, on synthetic systems.
//
// - A link that now holds is offered to the pipelines it could improve (a join on fields nothing proved) or correct (a
//   join on fields the map rejected), the change written by Silo from the link, the result keeping its columns.
// - Two checks: the link holds; the pipeline is still correct with it (both versions over one reading, compared).
// - Released by Silo only within limits its owner set, read-only, reading nothing more; otherwise it waits for them.
//   A valid link that would count records more than once is blocked.
// - Each update a new version naming the link and the evidence it stood on; its owner told; a link that stops holding
//   tells them, supersedes what would follow it, and a version joined on it is not restored.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { listNotifications } from '../../src/contracts/notify/notification.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { decideRelationship, disputeRelationship, listRelationships, standRoutes, type RouteEnds } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import {
  checkPipelineUpdate, createPipeline, decidePipelineUpdate, getPipeline, listPipelineUpdates, listPipelineVersions, locatePipelineNotice, restorePipelineVersion,
  previewPipeline, runPipeline, setPipelineUpdateLimits, type PipelineDocument,
} from '../../src/contracts/workspace/pipeline.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createFdeOrchestratorService } from '../../src/routes/fde-orchestrator/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { followLink, joinsOf, orientations, type Model } from '../../src/services/workspace/pipelineJoins.service.ts';
import { routeEndsOf } from '../../src/services/planner/routeEnds.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { freePort } from './writeback.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
// Each supplier's site is its record; its code is held once, until a second site is opened under it.
const SUPPLIERS = Array.from({ length: 50 }, (_, i) => ({ site_id: `SITE-${pad(i + 1, 3)}`, supplier_code: `SUP-${pad(i + 1, 3)}`, name: `Supplier ${i + 1}`, region: `Region ${i % 4}` }));
// One order in twenty names its supplier by an old name: a join on names loses it; the proven key does not.
const ORDERS = Array.from({ length: 400 }, (_, i) => {
  const s = SUPPLIERS[i % 50]!;
  return {
    order_no: `PO-${pad(i + 1, 5)}`, supplier_code: s.supplier_code, supplier_name: i % 20 === 0 ? `${s.name} (old name)` : s.name,
    buyer: SUPPLIERS[(i * 3 + 7) % 50]!.supplier_code, amount: 10 + (i % 7) * 5,
  };
});
/** Rows the suppliers system holds besides its own: a second record under a code already held (a site, say). */
const extraSuppliers: { site_id: string; supplier_code: string; name: string; region: string }[] = [];

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
let buy: string;
let supplierLink: string;
let buyerLink: string;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string') => ({ name, type, nullable: false });
const sql = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
  inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(text, values)).rows as T[]);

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
  return connection.id;
}

const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
const prop = (object: string, apiName: string) => typeOf(object).properties.find((p) => p.apiName === apiName)!.identityId;
const model = (d: PipelineDocument): Model => ({
  typeOf: (input) => d.inputs.find((i) => i.id === input)?.objectTypeId,
  type: (id) => manifest.objectTypes.find((t) => t.id === id),
});
/** Orders joined to their suppliers on the two columns given, then each region's total. */
const pipeline = (on: [string, string], extra: { idColumn?: string; kind?: 'inner' | 'left' } = {}): PipelineDocument => ({
  schemaVersion: '1',
  inputs: [
    {
      id: 'orders', objectTypeId: typeOf('orders').id, limit: 1000, ...(extra.idColumn === undefined ? {} : { idColumn: extra.idColumn }),
      propertyIds: ['order_no', 'supplier_code', 'supplier_name', 'buyer', 'amount'].map((a) => prop('orders', a)),
    },
    { id: 'suppliers', objectTypeId: typeOf('suppliers').id, limit: 1000, propertyIds: ['supplier_code', 'name', 'region'].map((a) => prop('suppliers', a)) },
  ],
  steps: [
    { op: 'join', input: 'suppliers', on: [on], kind: extra.kind ?? 'inner' },
    { op: 'aggregate', by: ['suppliers_region'], measures: [{ as: 'total', fn: 'sum', column: 'amount' }] },
  ],
});
const make = async (name: string, d: PipelineDocument) => (await gateway.call(createPipeline, { body: { name, document: d } }, keyed(root))).id;
const updatesOf = async (pipelineId: string) => (await gateway.call(listPipelineUpdates, { params: { pipelineId } }, cell.as(root))).updates;
const check = async (pipelineId: string, updateId: string) => (await gateway.call(checkPipelineUpdate, { params: { pipelineId, updateId } }, cell.as(root))).update;
const kinds = async () => (await gateway.call(listNotifications, { query: { limit: 200 } }, cell.as(root))).notifications.map((n) => n.kind);
const endsOf = (holderField: string): RouteEnds => {
  const link = manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === holderField))!;
  return routeEndsOf(manifest, link, link.routes.find((r) => r.foreignKeyField === holderField)!)!;
};
const prove = async (holderField: string) =>
  (await cell.client('executor').call(standRoutes, { body: { routes: [endsOf(holderField)], validate: true } }, cell.as(root))).routes[0]!;
async function until<T>(check: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const out = await check();
    if (out !== undefined) return out;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const sumAmount = (keep: (i: number) => boolean) => ORDERS.reduce((n, o, i) => n + (keep(i) ? o.amount : 0), 0);

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/buy/suppliers': [...SUPPLIERS, ...extraSuppliers], '/buy/orders': ORDERS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  // Ontology tells workspace which links now hold or stopped, and workspace reads the map: each knows where the other is.
  const workspacePort = await freePort();
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app', { SERVICE_URL_WORKSPACE: `http://127.0.0.1:${workspacePort}` });
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  await cell.start(createNotifyService({ mailer: { async send() {}, close() {} } }), 'notify', 'test_app', {
    SMTP_HOST: '127.0.0.1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'https://app.example',
  });
  await cell.start(createFdeOrchestratorService({ schedule: false }), 'fde-orchestrator', 'test_app');
  await cell.start(createWorkspaceService(), 'workspace', 'test_app', { HTTP_PORT: String(workspacePort) });
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  buy = await connect('buy', [
    { name: 'suppliers', identifier: ['site_id'], source: rest('/suppliers'), fields: [field('site_id'), field('supplier_code'), field('name'), field('region')] },
    { name: 'orders', identifier: ['order_no'], source: rest('/orders'),
      fields: [field('order_no'), field('supplier_code'), field('supplier_name'), field('buyer'), field('amount', 'number')] },
  ]);
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: buy } }, keyed(root))).outcome, 'applied');
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  const found = (await gateway.call(listRelationships, { query: { connectionId: buy, limit: 500 } }, cell.as(root))).patterns;
  supplierLink = found.find((p) => p.holder.object === 'orders' && p.holder.field === 'supplier_code' && p.target.field === 'supplier_code')!.id;
  buyerLink = found.find((p) => p.holder.object === 'orders' && p.holder.field === 'buyer')!.id;
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('a join changed to follow a link (pure)', () => {
  test('the result keeps its columns: the key it no longer keeps given back, then the columns as they were; a left join is inexact', async () => {
    const pattern = (await gateway.call(listRelationships, { query: { connectionId: buy, limit: 500 } }, cell.as(root))).patterns.find((p) => p.id === supplierLink)!;
    const d = pipeline(['supplier_name', 'name']);
    const [j] = joinsOf(d, model(d));
    assert.deepEqual([j!.left.input, j!.right.input], ['orders', 'suppliers']);
    assert.deepEqual(orientations(j!, pattern, model(d)), ['holder_left']);
    const out = followLink(d, 0, pattern, 'holder_left', model(d));
    assert.ok(!('cannot' in out));
    assert.deepEqual(out.document.steps.slice(0, 3), [
      { op: 'join', input: 'suppliers', on: [['supplier_code', 'supplier_code']], kind: 'inner' },
      { op: 'compute', as: 'suppliers_supplier_code', cel: 'supplier_code' },
      { op: 'select', columns: ['order_no', 'supplier_code', 'supplier_name', 'buyer', 'amount', 'suppliers_supplier_code', 'suppliers_region'].map((from) => ({ from })) },
    ]);
    assert.deepEqual([out.readsMore, out.exact], [[], true]);
    assert.equal((out.document.steps[3] as { op: string }).op, 'aggregate', 'the steps after it follow');
    const left = followLink(pipeline(['supplier_name', 'name'], { kind: 'left' }), 0, pattern, 'holder_left', model(d));
    assert.ok(!('cannot' in left) && left.exact === false, 'a left join\'s unmatched rows had no key to give back');
    // A key the input does not read is read by the new version: said, so a person decides.
    const narrow = { ...d, inputs: [{ ...d.inputs[0]!, propertyIds: d.inputs[0]!.propertyIds.filter((p) => p !== prop('orders', 'supplier_code')) }, d.inputs[1]!] };
    const more = followLink(narrow, 0, pattern, 'holder_left', model(narrow));
    assert.ok(!('cannot' in more));
    assert.deepEqual(more.readsMore, ['supplier_code']);
  });
});

describe('a pipeline evolves with what Silo proves (CH-80 to 87)', () => {
  let p1: string;
  let p1Update: string;

  test('a link whose values hold but whose meaning only a person can give is never offered (ENG-648)', async () => {
    const early = await make('Regions by name, before any link stands', pipeline(['supplier_name', 'name']));
    // The buyer's codes are all suppliers' codes: tested, its values hold; named for a role, nothing says it is the supplier.
    const buyer = await prove('buyer');
    assert.deepEqual([buyer.usable, buyer.refusal?.outcome], [false, 'meaning']);
    const seen = (await gateway.call(listRelationships, { query: { connectionId: buy, limit: 500 } }, cell.as(root))).patterns.find((p) => p.id === buyerLink)!;
    assert.deepEqual([seen.state, seen.meaning.established], ['validated', false]);
    assert.deepEqual(await updatesOf(early), [], 'nothing is offered on values alone');
    const queued = await sql<{ n: number }>(`select count(*)::int as n from platform.background_jobs where kind = 'pipeline_updates'`);
    assert.equal(queued[0]!.n, 0, 'and no pipeline is looked at for it');
  });

  test('a link that now holds is offered to the owner of a pipeline joining on unproven fields; checked as them; with no limits it waits', async () => {
    p1 = await make('Regions by supplier name', pipeline(['supplier_name', 'name']));
    // Before the link is proven, nothing is offered.
    assert.deepEqual(await updatesOf(p1), []);
    assert.equal((await prove('supplier_code')).usable, true, 'the link is tested against its records and holds');
    // The person who rejects the buyer link (a role, not the supplier) leaves one link between the two kinds of record.
    await gateway.call(decideRelationship, { params: { patternId: buyerLink }, body: { decision: 'reject', reason: 'the buyer is not the supplier' } }, cell.as(root));
    const [u] = await updatesOf(p1);
    assert.ok(u !== undefined, 'offered to its owner');
    assert.deepEqual([u.status, u.reason, u.fromVersion, u.step, u.link.patternId], ['checking', 'improve', 1, 0, supplierLink]);
    assert.deepEqual(u.change, { from: [['supplier_name', 'name']], to: [['supplier_code', 'supplier_code']] });
    const checked = await check(p1, u.id);
    assert.equal(checked.status, 'waiting');
    assert.match(checked.why!, /you have set no limits/);
    const c = checked.checks!;
    assert.deepEqual([c.link.holds, c.link.state, c.link.validationId !== null], [true, 'validated', true], 'check 1: the link holds, on its evidence');
    assert.deepEqual([c.pipeline.ran, c.pipeline.sameColumns, c.pipeline.readsMore, c.pipeline.complete, c.pipeline.multiplied], [true, true, [], true, false]);
    assert.deepEqual(c.pipeline.join, { into: 400, out: 400 }, 'every order meets one supplier');
    assert.deepEqual(c.pipeline.rows, { before: 4, after: 4 });
    const total = c.pipeline.totals.find((t) => t.column === 'total')!;
    assert.deepEqual([total.before, total.after], [sumAmount((i) => i % 20 !== 0), sumAmount(() => true)], 'the orders a name lost are counted');
    assert.deepEqual([c.readOnly, c.requirements, c.exact, c.ambiguous, c.automatic, c.checkedAs], [true, 0, true, false, false, 'owner']);
    p1Update = u.id;
  });

  test('approved by its owner: a new version naming the update, its join recorded as standing on the link and its evidence', async () => {
    const { update, pipeline: after } = await gateway.call(decidePipelineUpdate, { params: { pipelineId: p1, updateId: p1Update }, body: { decision: 'approve' } }, cell.as(root));
    assert.deepEqual([update.status, update.toVersion, update.decidedBy, after.version], ['approved', 2, root.membershipId, 2]);
    assert.deepEqual((after.document.steps[0] as { on: unknown }).on, [['supplier_code', 'supplier_code']]);
    const { versions } = await gateway.call(listPipelineVersions, { params: { pipelineId: p1 } }, cell.as(root));
    assert.deepEqual(versions.map((v) => [v.version, v.updateId]), [[2, p1Update], [1, null]]);
    const stood = await sql<{ version: number; pattern_id: string; state: string; validation_id: string | null }>(
      'select version, pattern_id, state, validation_id from workspace.pipeline_join_links where pipeline_id = $1 order by version', [p1]);
    const v2 = stood.find((r) => r.version === 2 && r.pattern_id === supplierLink);
    assert.ok(v2 !== undefined && v2.state === 'validated' && v2.validation_id !== null, JSON.stringify(stood));
    // Its notice opens where it is dealt with: its pipeline.
    assert.deepEqual(await gateway.call(locatePipelineNotice, { query: { updateId: p1Update } }, cell.as(root)), { pipelineId: p1 });
    // Decided once.
    await assert.rejects(gateway.call(decidePipelineUpdate, { params: { pipelineId: p1, updateId: p1Update }, body: { decision: 'approve' } }, cell.as(root)),
      { code: 'workspace.pipeline_update_closed' });
  });

  test('a join on fields the map rejected is offered as a correction', async () => {
    const p5 = await make('Regions by buyer', pipeline(['buyer', 'supplier_code']));
    const [u] = await updatesOf(p5);
    assert.deepEqual([u?.reason, u?.change.to], ['correct', [['supplier_code', 'supplier_code']]]);
    const checked = await check(p5, u!.id);
    assert.equal(checked.status, 'waiting', 'no limits set: its owner decides');
    assert.equal(checked.checks!.pipeline.sameColumns, true);
  });

  test('beyond its owner\'s limits it waits, naming what moved too far', async () => {
    const p3 = await make('Regions, tight limits', pipeline(['supplier_name', 'name']));
    await gateway.call(setPipelineUpdateLimits, { params: { pipelineId: p3 }, body: { limits: { rowsPercent: 10, totalsPercent: 2 } } }, cell.as(root));
    const [u] = await updatesOf(p3);
    const checked = await check(p3, u!.id);
    assert.equal(checked.status, 'waiting');
    assert.deepEqual([checked.checks!.withinLimits, checked.checks!.automatic], [false, false]);
    assert.match(checked.why!, /the total of total would move 5\.\d%, beyond your 2%/);
  });

  test('a pipeline whose rows can be staged as Actions waits, whatever its limits', async () => {
    const p4 = await make('Regions for Actions', pipeline(['supplier_name', 'name'], { idColumn: 'order_object' }));
    await gateway.call(setPipelineUpdateLimits, { params: { pipelineId: p4 }, body: { limits: { rowsPercent: 10, totalsPercent: 10 } } }, cell.as(root));
    const [u] = await updatesOf(p4);
    const checked = await check(p4, u!.id);
    assert.deepEqual([checked.status, checked.checks!.readOnly, checked.checks!.withinLimits], ['waiting', false, true]);
    assert.match(checked.why!, /staged as Actions/);
  });

  test('a scheduled pipeline within its owner\'s limits is updated by Silo on its own, in the background, when the link holds again, and its owner told', async () => {
    const p2 = await make('Regions, scheduled', pipeline(['supplier_name', 'name']));
    await gateway.call(setPipelineUpdateLimits, { params: { pipelineId: p2 }, body: { limits: { rowsPercent: 10, totalsPercent: 10 } } }, cell.as(root));
    // Its schedule's principal, bounded by its owner, reads the buying system (as setPipelineSchedule makes it; no output
    // is needed to check it, and it is not due).
    const principal = uuidv7();
    await cell.migrate.query(`insert into iam.service_principals (id, organisation_id, kind, name, owner_membership_id, created_by)
      values ($1, $2, 'automation', 'Pipeline schedule', $3, $3)`, [principal, cell.org, root.membershipId]);
    await cell.migrate.query(`insert into workspace.pipeline_schedules (organisation_id, pipeline_id, service_principal_id, schedule, timezone, status,
      connection_ids, pause_after_failures, next_run_at, created_by) values ($1, $2, $3, '0 3 * * *', 'UTC', 'active', $4, 3, now() + interval '1 day', $5)`,
    [cell.org, p2, principal, [buy], root.membershipId]);
    // The link is disputed (out of date until tested again; a question, not a finding, so nobody is told).
    await gateway.call(disputeRelationship, { params: { patternId: supplierLink }, body: { reason: 'checking it again' } }, cell.as(root));
    // Tested again, it holds: the background check finds the scheduled pipeline and, within its limits, updates it.
    assert.equal((await prove('supplier_code')).usable, true);
    const updated = await until(async () => {
      const p = await gateway.call(getPipeline, { params: { pipelineId: p2 } }, cell.as(root));
      return p.version === 2 ? p : undefined;
    }, 'the scheduled pipeline updated');
    assert.deepEqual((updated.document.steps[0] as { on: unknown }).on, [['supplier_code', 'supplier_code']]);
    const [u] = await updatesOf(p2);
    assert.deepEqual([u!.status, u!.toVersion, u!.decidedBy, u!.checks!.automatic, u!.checks!.checkedAs], ['released', 2, null, true, 'schedule']);
    assert.ok(u!.checks!.limits !== null && u!.checks!.withinLimits);
    await until(async () => ((await kinds()).includes('pipeline_updated') ? true : undefined), 'the owner told');
    // Saved in the owner's name, on their limits, by the schedule's principal: the audit says who did it.
    const saved = await sql<{ saved_by: string; update_id: string }>('select saved_by, update_id from workspace.pipeline_versions where pipeline_id = $1 and version = 2', [p2]);
    assert.deepEqual([saved[0]!.saved_by, saved[0]!.update_id], [root.membershipId, u!.id]);
  });

  test('a valid link that would count records more than once is blocked', async () => {
    const p6 = await make('Regions, sites', pipeline(['supplier_name', 'name']));
    // A second record under a supplier code the link was proven on (another site, under its own name): joined on the
    // code, each of that supplier's orders would meet both.
    extraSuppliers.push({ site_id: 'SITE-051', supplier_code: 'SUP-001', name: 'Supplier 1 (second site)', region: 'Region 0' });
    try {
      const [u] = await updatesOf(p6);
      const checked = await check(p6, u!.id);
      assert.equal(checked.status, 'blocked', JSON.stringify(checked.checks?.pipeline));
      assert.equal(checked.checks!.pipeline.multiplied, true);
      assert.match(checked.why!, /count records more than once: 400 rows into it became 408/);
      await until(async () => ((await kinds()).includes('pipeline_update_blocked') ? true : undefined), 'the owner told it was blocked');
    } finally {
      extraSuppliers.length = 0;
    }
  });

  test('a link that stops holding tells the owner of a pipeline joined on it, supersedes what would follow it, and a version joined on it is not restored', async () => {
    const p7 = await make('Regions, open update', pipeline(['supplier_name', 'name']));
    const [open] = await updatesOf(p7);
    assert.equal(open?.status, 'checking');
    // ENG-662: while the link holds, P1's version in use (joined on it) previews with no caution.
    const cautionsOf = async (pipelineId: string) => (await gateway.call(previewPipeline, { params: { pipelineId }, body: {} }, cell.as(root))).cautions;
    assert.deepEqual(await cautionsOf(p1), []);
    await gateway.call(decideRelationship, { params: { patternId: supplierLink }, body: { decision: 'reject', reason: 'not the supplier after all' } }, cell.as(root));
    const told = await until(async () => (await gateway.call(listNotifications, { query: { limit: 200 } }, cell.as(root))).notifications
      .find((n) => n.kind === 'pipeline_join_devalidated'), 'the owner of the pipeline joined on it told');
    // Each pipeline whose version in use joined on it (this one at version 2, and the scheduled one Silo updated) is told; a
    // notice opens its own pipeline.
    const [named] = await sql<{ pipeline_id: string }>('select pipeline_id from workspace.pipeline_join_links where id = $1', [told.pipelineJoinLinkId]);
    assert.deepEqual(await gateway.call(locatePipelineNotice, { query: { joinLinkId: told.pipelineJoinLinkId! } }, cell.as(root)), { pipelineId: named!.pipeline_id });
    const joinedOn = await sql<{ n: number }>(`select count(*)::int as n from workspace.notifications where kind = 'pipeline_join_devalidated' and recipient_membership_id = $1`, [root.membershipId]);
    assert.equal(joinedOn[0]!.n, 2, 'the two pipelines whose version in use joined on it');
    const after = (await updatesOf(p7)).find((x) => x.id === open!.id)!;
    assert.deepEqual([after.status, after.why], ['superseded', 'the link it would follow stopped holding']);
    // ENG-662: rejected after P1 joined on it, its preview (and a run, from the same reading) says so: which step, which
    // fields, and why; a caution, not a failure. P7 joins on names, not on the link, and says nothing.
    const said = await cautionsOf(p1);
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.deepEqual([said[0]!.step, said[0]!.holder.field, said[0]!.target.field, said[0]!.why], [0, 'supplier_code', 'supplier_code', 'a person rejected the link']);
    assert.deepEqual(await cautionsOf(p7), []);
    // D-55: the scheduled pipeline's version 2 was released by Silo on the link, so it is not run now; its owner is told
    // which version to go back to. P1's version 2 was approved by its owner, so it keeps the caution and is not refused
    // for the link (it has no output to write to, which is what stops it here).
    const [{ pipeline_id: scheduled }] = (await sql<{ pipeline_id: string }>(
      `select pipeline_id from workspace.pipeline_updates where status = 'released' and pattern_id = $1`, [supplierLink])) as [{ pipeline_id: string }];
    await assert.rejects(gateway.call(runPipeline, { params: { pipelineId: scheduled } }, keyed(root)), (error: unknown) => {
      const e = error as { code?: string; message?: string; details?: Record<string, unknown> };
      assert.equal(e.code, 'workspace.pipeline_released_link_broken', JSON.stringify(e));
      assert.deepEqual([e.details?.['version'], e.details?.['previousVersion']], [2, 1]);
      assert.match(e.message ?? '', /Silo released version 2 to join orders\.supplier_code to suppliers\.supplier_code at step 0, and a person rejected the link, so it is not run: go back to version 1/);
      return true;
    });
    await assert.rejects(gateway.call(runPipeline, { params: { pipelineId: p1 } }, keyed(root)), { code: 'workspace.pipeline_no_output' });
    // P1 is at version 2, joined on the link; version 1 joined on names. Back to 1 is allowed; back to 2 is not.
    const v1 = await gateway.call(restorePipelineVersion, { params: { pipelineId: p1, version: 1 }, body: { lockVersion: 2 } }, cell.as(root));
    assert.equal(v1.version, 3);
    await assert.rejects(gateway.call(restorePipelineVersion, { params: { pipelineId: p1, version: 2 }, body: { lockVersion: v1.lockVersion } }, cell.as(root)),
      { code: 'workspace.pipeline_version_link_broken' });
  });
});
