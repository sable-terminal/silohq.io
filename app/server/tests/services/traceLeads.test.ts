// The filtered side leads a chain (D412). A factory's builds, the parts each used and the lots they came from: asking
// which builds used a quarantined lot, with nothing to narrow the builds themselves, used to follow every build to its
// parts (more keys than a hop may carry, so refused: the benchmark's bolt lot, 3,453 builds). Now the lot is read first,
// then the parts by lot, then the builds by serial: the same answer, every hop carrying only the keys that reach it.
// A filter on the builds themselves keeps the old order (the root leads); where that way carries more keys than a hop
// may (a filter that keeps every build), the lot leads instead, with the same answer.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan, type QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import type { QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const BUILDS = Array.from({ length: 200 }, (_, i) => ({ serial_number: `S-${1000 + i}`, customer: `Customer ${i % 7}` }));
const PARTS = Array.from({ length: 400 }, (_, i) => ({ trace_id: `T-${i}`, serial_number: `S-${1000 + (i % 200)}`, lot_number: `L-${i % 40}` }));
const LOTS = Array.from({ length: 40 }, (_, i) => ({ lot_number: `L-${i}`, status: i === 7 ? 'quarantined' : 'released' }));
/** Fewer keys than there are builds: following every build is refused. */
const FAN_OUT = 50;

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });
const type = (sourceObject: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === sourceObject))!;
const prop = (sourceObject: string, apiName: string) => type(sourceObject).properties.find((p) => p.apiName === apiName)!.identityId;
const linkBetween = (a: string, b: string) => manifest.linkTypes.find((l) => [l.fromTypeId, l.toTypeId].sort().join() === [type(a).id, type(b).id].sort().join())!;

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/builds': BUILDS, '/build_parts': PARTS, '/lots': LOTS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  const bounds = { EXECUTOR_FAN_OUT_PER_HOP: String(FAN_OUT) };
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app', bounds);
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app', bounds);
  await cell.start(executorService, 'executor', 'test_app', bounds);
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  const connector = await gateway.call(createConnector, { body: { slug: 'mes', name: 'mes', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'MES', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [
      { name: 'builds', identifier: ['serial_number'], source: rest('/builds'), fields: [field('serial_number'), field('customer')] },
      { name: 'build_parts', identifier: ['trace_id'], source: rest('/build_parts'), fields: [field('trace_id'), field('serial_number'), field('lot_number')],
        relationships: [{ field: 'serial_number', targetObject: 'builds', targetField: 'serial_number', kind: 'foreign_key' },
          { field: 'lot_number', targetObject: 'lots', targetField: 'lot_number', kind: 'foreign_key' }] },
      { name: 'lots', identifier: ['lot_number'], source: rest('/lots'), fields: [field('lot_number'), field('status')] },
    ],
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'mes', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

function chain(buildFilter?: 'eq' | 'ne'): QueryPlanInput {
  const parts = linkBetween('builds', 'build_parts');
  const lots = linkBetween('build_parts', 'lots');
  return {
    schemaVersion: '1', ontologyVersionId: manifest.version.id,
    nodes: [
      { objectTypeId: type('builds').id, ...(buildFilter === undefined ? {} : { filters: [{ property: prop('builds', 'customer'), op: buildFilter, value: { param: 'p2' } }] }) },
      { objectTypeId: type('build_parts').id },
      { objectTypeId: type('lots').id, filters: [{ property: prop('lots', 'status'), op: 'eq', value: { param: 'p1' } }] },
    ],
    hops: [
      { from: 0, to: 1, linkTypeId: parts.id, routeId: parts.routes[0]!.id },
      { from: 1, to: 2, linkTypeId: lots.id, routeId: lots.routes[0]!.id },
    ],
    select: [{ node: 0, property: prop('builds', 'serial_number') }, { node: 0, property: prop('builds', 'customer') }],
    sort: [{ property: prop('builds', 'serial_number'), direction: 'asc' }],
  } as QueryPlanInput;
}

const run = async (plan: QueryPlanInput, parameters: Record<string, unknown>) =>
  (await cell.client('workspace').call(runPlan, { body: { plan, parameters: parameters as never } }, cell.as(root))) as unknown as { outcome: string; result?: QueryResult; refusal?: { code: string } };

describe('the filtered side leads a chain (D412)', () => {
  test('the builds that used a quarantined lot: the lot read first, every hop within its bound', async () => {
    const out = await run(chain(), { p1: 'quarantined' });
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
    const serials = out.result!.page.objects.map((o) => o.values['serial_number']);
    const expected = [...new Set(PARTS.filter((p) => p.lot_number === 'L-7').map((p) => p.serial_number))].sort();
    assert.deepEqual(serials, expected);
    assert.ok(expected.length < FAN_OUT && BUILDS.length > FAN_OUT, 'following every build would have been refused');
  });

  test('a filter on the builds themselves: the root leads, as before, and the answer agrees', async () => {
    const out = await run(chain('eq'), { p1: 'quarantined', p2: 'Customer 3' });
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
    const serials = out.result!.page.objects.map((o) => o.values['serial_number']);
    const reached = new Set(PARTS.filter((p) => p.lot_number === 'L-7').map((p) => p.serial_number));
    assert.deepEqual(serials, BUILDS.filter((b) => b.customer === 'Customer 3' && reached.has(b.serial_number)).map((b) => b.serial_number).sort());
  });

  test('a filter on the builds that keeps them all: the root\'s way carries too many keys, so the lot leads instead', async () => {
    const out = await run(chain('ne'), { p1: 'quarantined', p2: 'Nobody' });
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
    const serials = out.result!.page.objects.map((o) => o.values['serial_number']);
    assert.deepEqual(serials, [...new Set(PARTS.filter((p) => p.lot_number === 'L-7').map((p) => p.serial_number))].sort());
  });

  test('two filtered branches: where the first carries too many keys, the next leads (D412)', async () => {
    const builds = linkBetween('builds', 'build_parts');
    const lots = linkBetween('build_parts', 'lots');
    const plan = {
      schemaVersion: '1', ontologyVersionId: manifest.version.id,
      nodes: [
        { objectTypeId: type('build_parts').id },
        { objectTypeId: type('lots').id, filters: [{ property: prop('lots', 'status'), op: 'eq', value: { param: 'p1' } }] },
        { objectTypeId: type('builds').id, filters: [{ property: prop('builds', 'customer'), op: 'eq', value: { param: 'p2' } }] },
      ],
      hops: [
        { from: 0, to: 1, linkTypeId: lots.id, routeId: lots.routes[0]!.id },
        { from: 0, to: 2, linkTypeId: builds.id, routeId: builds.routes[0]!.id },
      ],
      select: [{ node: 0, property: prop('build_parts', 'trace_id') }],
      sort: [{ property: prop('build_parts', 'trace_id'), direction: 'asc' }],
    } as QueryPlanInput;
    const out = await run(plan, { p1: 'released', p2: 'Customer 3' });
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 500));
    const customer3 = new Set(BUILDS.filter((b) => b.customer === 'Customer 3').map((b) => b.serial_number));
    const expected = PARTS.filter((p) => p.lot_number !== 'L-7' && customer3.has(p.serial_number)).map((p) => p.trace_id).sort();
    assert.deepEqual(out.result!.page.objects.map((o) => o.values['trace_id']), expected);
  });
});
