// Time series (D311) end to end: pumps in a plant database reached through a fake Silo Agent,
// each pump's pressure a series in the plant's historian table (readings: tag, at, value), which
// filters, sorts and aggregates by window itself; and each pump's flow a series in a meter API
// (a fake) that pushes nothing down, so Silo reduces what it reads. Real processes: credential,
// policy, auth, connect-registry, ontology, connect-runtime, pushdown-compiler, resolution,
// planner and executor. One step reads at most 1,000 rows.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import { readSeries, type SeriesRead, type SeriesView } from '../../src/contracts/executor/series.contract.ts';
import { putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { DEFAULT_ADMIN_URL, urlFor } from '../../src/db/scripts/bootstrapLocal.script.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { SourceSqlError, type AgentChannel } from '../../src/services/connect-runtime/agent.service.ts';
import { cleanPoints, windowed, type Point } from '../../src/utils/timeSeries.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const ROWS = 1_000;
const T0 = Date.UTC(2026, 10, 26);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (t: number) => new Date(t).toISOString();

let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let editor: Signed;
let viewer: Signed;
let plant: string;
let meters: string;
let manifest: OntologyManifest;
let api: Server;
let customer: pg.Pool;
const customerDb = `plant_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
/** The meter API's flow readings: ten-minute points for P1 over five hours, and another pump's. */
const FLOW = [
  ...Array.from({ length: 30 }, (_, i) => ({ tag: 'P1.FLOW', at: iso(T0 + i * 10 * MIN).replace('.000', ''), value: i })),
  ...Array.from({ length: 5 }, (_, i) => ({ tag: 'P9.FLOW', at: iso(T0 + i * MIN), value: 100 })),
];

const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const pump = () => manifest.objectTypes.find((t) => t.apiName === 'pump')!;
const prop = (apiName: string) => pump().properties.find((p) => p.apiName === apiName)!.identityId;

async function series(reference: string, property: string, from: number, to: number, read: SeriesRead, who = root) {
  return gateway.call(readSeries, {
    body: { objectTypeId: pump().id, object: { connectionId: plant, reference }, propertyId: prop(property), from: iso(from), to: iso(to), read },
  }, cell.as(who));
}
async function seriesOf(...args: Parameters<typeof series>): Promise<SeriesView> {
  const out = await series(...args);
  assert.equal(out.outcome, 'series', JSON.stringify(out).slice(0, 500));
  return (out as { series: SeriesView }).series;
}
const refusalOf = async (...args: Parameters<typeof series>) => {
  const out = await series(...args);
  assert.equal(out.outcome, 'refusal', JSON.stringify(out).slice(0, 500));
  return (out as { refusal: { code: string; reason: string; remedy?: string } }).refusal;
};

/** The historian's points for a tag, straight from its table, as Silo reads them. */
async function historian(tag: string): Promise<Point[]> {
  const { rows } = await customer.query('select at, value from plant.readings where tag = $1', [tag]);
  return cleanPoints(rows.map((r: { at: Date; value: number | null }) => ({ t: r.at.getTime(), v: r.value })));
}
const close = (a: number | null | undefined, b: number | null | undefined) => (a === null || b === null || a === undefined || b === undefined
  ? a === b : Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)));

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    res.end(JSON.stringify({ results: new URL(req.url!, 'http://x').pathname === '/v1/flow' ? FLOW : [] }));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

  const admin = new pg.Client({ connectionString: DEFAULT_ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${customerDb}`);
  await admin.end();
  customer = new pg.Pool({ connectionString: urlFor(DEFAULT_ADMIN_URL, customerDb), max: 4 });
  await customer.query(`
    create schema plant;
    create table plant.pumps (code text primary key, name text, pressure_tag text, flow_tag text);
    insert into plant.pumps values ('P1', 'Feed pump', 'P1.PRESSURE', 'P1.FLOW'), ('P2', 'Return pump', 'P2.PRESSURE', null), ('P3', 'Spare', null, null);
    create table plant.readings (tag text not null, at timestamptz not null, value double precision);
    -- A reading a minute for two days from 26 November, with one spike; one before, a gap, and two in October.
    insert into plant.readings (tag, at, value)
      select 'P1.PRESSURE', timestamptz '2026-11-26 00:00:00+00' + i * interval '1 minute',
             case when i = 1000 then 50 else round((5 + sin(i / 60.0))::numeric, 3) end
      from generate_series(0, 2879) as i;
    insert into plant.readings values ('P1.PRESSURE', '2026-11-25 23:30:00+00', 4), ('P1.PRESSURE', '2026-11-26 00:30:30+00', null),
      ('P1.PRESSURE', '2026-10-15 08:00:00+00', 3), ('P1.PRESSURE', '2026-10-15 09:00:00+00', 4),
      ('P2.PRESSURE', '2026-11-26 00:00:00+00', 1), ('P2.PRESSURE', '2026-11-26 00:10:00+00', 2), ('P2.PRESSURE', '2026-11-26 00:20:00+00', 3);`);

  cell = await createConnectCell();
  const agent: AgentChannel = {
    async query(input) {
      try {
        const result = await customer.query({ text: input.statement.text, values: input.statement.values });
        return { rows: result.rows.slice(0, input.maxRows) };
      } catch (error) {
        throw new SourceSqlError(String((error as { code?: string }).code ?? 'XX000'));
      }
    },
  };
  const bounds = { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: String(ROWS), EXECUTOR_MAX_RESULT_ROWS: String(ROWS) };
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createConnectRuntimeService({ agent }), 'connect-runtime', 'test_app', bounds);
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  // The object view lists the Action types targeting an object (34.5): actions runs before the executor, as in production.
  await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app', bounds);
  await cell.start(executorService, 'executor', 'test_app', bounds);
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  editor = await cell.member('editor@acme.example', 'Super admin');
  viewer = await cell.member('viewer@acme.example', 'Member');

  const activate = async (slug: string, document: object, secrets: Record<string, string>, agentPoolId?: string) => {
    const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc(document) } }, keyed(root));
    let connection = await gateway.call(createConnection, {
      body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']!, ...(agentPoolId ? { agentPoolId } : {}) },
    }, keyed(root));
    if (Object.keys(secrets).length > 0) await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: secrets } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    return connection.id;
  };
  const pool = uuidv7();
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `insert into connect.agent_pools (id, organisation_id, name, created_by) values ($1, $2, 'Plant', $3)`, [pool, cell.org, root.membershipId]));
  plant = await activate('plant', {
    schemaVersion: '1', identity: { name: 'Plant', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: true }, protocol: { kind: 'sql', dialect: 'postgres' },
    auth: { strategy: 'username_password', fields: [{ name: 'username', kind: 'public', label: 'User', role: 'username' }, { name: 'password', kind: 'secret', label: 'Password', role: 'password' }] },
    objects: [{
      name: 'pumps', identifier: ['code'], source: { kind: 'sql', schema: 'plant', table: 'pumps' },
      fields: [{ name: 'code', type: 'string', nullable: false }, { name: 'name', type: 'string' }, { name: 'pressure_tag', type: 'string' }, { name: 'flow_tag', type: 'string' }],
      pushdown: { filters: [{ field: 'code', ops: ['eq', 'in'] }] },
    }, {
      name: 'readings', identifier: ['tag', 'at'], source: { kind: 'sql', schema: 'plant', table: 'readings' },
      fields: [{ name: 'tag', type: 'string', nullable: false }, { name: 'at', type: 'date-time', nullable: false }, { name: 'value', type: 'number' }],
      pushdown: {
        filters: [{ field: 'tag', ops: ['eq', 'in'] }, { field: 'at', ops: ['gte', 'gt', 'lt', 'lte'] }], sort: [{ field: 'at' }],
        aggregates: { functions: ['count', 'sum', 'min', 'max', 'avg'], groupBy: true, windows: true },
      },
    }],
  }, {}, pool);
  meters = await activate('meters', {
    schemaVersion: '1', identity: { name: 'Meters', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl },
    protocol: { kind: 'rest' }, auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'flow', identifier: ['tag', 'at'], source: { kind: 'rest', request: { method: 'GET', path: '/v1/flow', query: {} }, records: { jsonata: 'results' } },
      fields: [{ name: 'tag', type: 'string', nullable: false }, { name: 'at', type: 'date-time', nullable: false }, { name: 'value', type: 'number' }],
    }],
  }, { token: 'tok_valid' });

  const branch = await gateway.call(openBranch, { body: { name: 'plant' } }, keyed(editor));
  const m = (fieldPath: string) => ({ connectionId: plant, sourceObject: 'pumps', fieldPath });
  await gateway.call(putObjectType, {
    params: { branchId: branch.id, apiName: 'pump' },
    body: {
      displayName: 'Pump', pluralName: 'Pumps', contributingObjects: [{ connectionId: plant, sourceObject: 'pumps', identifierFieldPath: 'code' }],
      properties: [
        { apiName: 'code', displayName: 'Code', dataType: 'string', mappings: [m('code')] },
        { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m('name')] },
        { apiName: 'pressure', displayName: 'Pressure', dataType: 'timeseries', mappings: [m('pressure_tag')],
          typeParams: { points: { connectionId: plant, sourceObject: 'readings', seriesField: 'tag', timeField: 'at', valueField: 'value' }, unit: 'bar' } },
        { apiName: 'flow', displayName: 'Flow', dataType: 'timeseries', mappings: [m('flow_tag')],
          typeParams: { points: { connectionId: meters, sourceObject: 'flow', seriesField: 'tag', timeField: 'at', valueField: 'value' } } },
      ],
      primaryKey: 'code', title: 'name',
    } as never,
  }, keyed(editor));
  const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Plant' } }, keyed(editor));
  await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
  await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
});

after(async () => {
  await cell?.close();
  api?.close();
  await customer?.end();
  const admin = new pg.Client({ connectionString: DEFAULT_ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${customerDb} with (force)`);
  await admin.end();
});

describe('a time-series property (D311)', () => {
  test('its value is the series\' name; it says where its points are and checks they are there', async () => {
    const view = await gateway.call(readObjectView, { body: { objectTypeId: pump().id, object: { connectionId: plant, reference: 'P1' } } }, cell.as(root));
    assert.equal(view.outcome, 'object');
    const pressure = (view as { view: { properties: { apiName: string; value: unknown; dataType: string }[] } }).view.properties.find((p) => p.apiName === 'pressure')!;
    assert.deepEqual([pressure.dataType, pressure.value], ['timeseries', 'P1.PRESSURE']);

    const branch = await gateway.call(openBranch, { body: { name: 'wrong' } }, keyed(editor));
    const put = (typeParams: object) => gateway.call(putObjectType, {
      params: { branchId: branch.id, apiName: 'gauge' },
      body: {
        displayName: 'Gauge', pluralName: 'Gauges', contributingObjects: [{ connectionId: plant, sourceObject: 'pumps', identifierFieldPath: 'code' }],
        properties: [{ apiName: 'code', displayName: 'Code', dataType: 'string', mappings: [{ connectionId: plant, sourceObject: 'pumps', fieldPath: 'code' }] },
          { apiName: 'level', displayName: 'Level', dataType: 'timeseries', typeParams, mappings: [{ connectionId: plant, sourceObject: 'pumps', fieldPath: 'pressure_tag' }] }],
        primaryKey: 'code', title: 'code',
      } as never,
    }, keyed(editor));
    await assert.rejects(put({}), { code: 'ontology.series_params' });
    await assert.rejects(put({ points: { connectionId: plant, sourceObject: 'readings', seriesField: 'tag', timeField: 'at', valueField: 'tag' } }), { code: 'ontology.series_value_type' });
    await assert.rejects(put({ points: { connectionId: plant, sourceObject: 'readings', seriesField: 'tag', timeField: 'value', valueField: 'value' } }), { code: 'ontology.series_time_type' });
    await assert.rejects(put({ points: { connectionId: plant, sourceObject: 'readings', seriesField: 'tag', timeField: 'when', valueField: 'value' } }), { code: 'ontology.source_field_unknown' });
  });
});

describe('reading a series where it lives (D311)', () => {
  test('its points in a range, in time order, a value that is not a number a gap', async () => {
    const s = await seriesOf('P1', 'pressure', T0, T0 + HOUR, { kind: 'points' });
    assert.deepEqual([s.name, s.unit, s.computedBy, s.source], ['P1.PRESSURE', 'bar', 'silo', { connectionId: plant, sourceObject: 'readings' }]);
    assert.equal(s.points!.length, 60, 'a minute apart, the gap at 00:30:30 left out');
    assert.deepEqual(s.points!.slice(0, 2).map((p) => p.t), [T0, T0 + MIN]);
    assert.ok(s.points!.every((p, i) => i === 0 || p.t > s.points![i - 1]!.t));
    const expected = (await historian('P1.PRESSURE')).filter((p) => p.t >= T0 && p.t < T0 + HOUR);
    assert.deepEqual(s.points, expected);
  });

  test('by window: the historian computes avg, min, max, sum and count, the same as Silo would; an empty window is a gap', async () => {
    const from = T0 - DAY;
    const to = T0 + DAY;
    const s = await seriesOf('P1', 'pressure', from, to, { kind: 'windows', every: 1, unit: 'hour', functions: ['avg', 'min', 'max', 'sum', 'count'] });
    assert.equal(s.computedBy, 'source');
    assert.equal(s.windows!.length, 48);
    const expected = windowed(await historian('P1.PRESSURE'), { every: 1, unit: 'hour' }, from, to);
    s.windows!.forEach((w, i) => {
      const e = expected[i]!;
      assert.deepEqual([w.start, w.end, w.count], [e.start, e.end, e.count]);
      for (const fn of ['avg', 'min', 'max'] as const) assert.ok(close(w.values[fn], e[fn]), `${fn} at ${iso(w.start)}: ${w.values[fn]} against ${e[fn]}`);
      assert.ok(close(w.values['sum'], e.count > 0 ? e.sum : null));
    });
    assert.deepEqual(s.windows![0]!.values, { avg: null, min: null, max: null, sum: null, count: 0 }, 'midnight on the 25th: no readings, a gap');
    assert.equal(s.windows![23]!.count, 1, 'the one reading at 23:30 on the 25th');
    assert.equal(s.windows![24]!.count, 60, 'the hour from midnight: sixty readings, the empty one at 00:30:30 not counted');
    assert.ok(s.windows!.some((w) => w.values['max'] === 50), 'the spike');
  });

  test('by calendar month: from the historian\'s days, months in UTC', async () => {
    const from = Date.UTC(2026, 9, 1);
    const to = Date.UTC(2027, 0, 1);
    const s = await seriesOf('P1', 'pressure', from, to, { kind: 'windows', every: 1, unit: 'month', functions: ['count', 'min', 'max', 'avg'] });
    assert.equal(s.computedBy, 'source');
    assert.deepEqual(s.windows!.map((w) => [iso(w.start).slice(0, 10), w.count]), [['2026-10-01', 2], ['2026-11-01', 2881], ['2026-12-01', 0]]);
    const expected = windowed(await historian('P1.PRESSURE'), { every: 1, unit: 'month' }, from, to);
    assert.ok(close(s.windows![1]!.values['avg'], expected[1]!.avg));
    assert.deepEqual([s.windows![0]!.values['min'], s.windows![0]!.values['max']], [3, 4]);
  });

  test('first, last and the time weighted average: by Silo over the points, each value held from the last one before the range', async () => {
    const s = await seriesOf('P2', 'pressure', T0 + 5 * MIN, T0 + 25 * MIN, { kind: 'windows', every: 10, unit: 'minute', functions: ['first', 'last', 'twa', 'count'] });
    assert.equal(s.computedBy, 'silo');
    // Windows 00:00, 00:10, 00:20. 1 holds from 00:00 (before the range) to 00:10, 2 to 00:20, 3 after.
    assert.deepEqual(s.windows!.map((w) => [w.values['first'], w.values['last'], w.count]), [[null, null, 0], [2, 2, 1], [3, 3, 1]]);
    assert.deepEqual(s.windows!.map((w) => w.values['twa']), [1, 2, 3]);
  });

  test('as a chart: every point where few; M4 where the points fit a read; past that, each column\'s window from the historian', async () => {
    const few = await seriesOf('P2', 'pressure', T0, T0 + HOUR, { kind: 'chart', width: 100 });
    assert.deepEqual([few.chart!.method, few.points!.map((p) => p.v)], ['points', [1, 2, 3]]);

    const half = await seriesOf('P1', 'pressure', T0 + 12 * HOUR, T0 + DAY, { kind: 'chart', width: 50 });
    assert.equal(half.chart!.method, 'm4');
    assert.ok(half.points!.length <= 200 && half.points!.length > 100, `${half.points!.length} points`);
    const hours = await seriesOf('P1', 'pressure', T0 + 12 * HOUR, T0 + DAY, { kind: 'windows', every: 1, unit: 'day', functions: ['min', 'max'] });
    assert.equal(Math.min(...half.points!.map((p) => p.v)), hours.windows![0]!.values['min'], 'the lowest point drawn');

    const whole = await seriesOf('P1', 'pressure', T0, T0 + 2 * DAY, { kind: 'chart', width: 200 });
    assert.deepEqual([whole.chart!.method, whole.computedBy, whole.points], ['envelope', 'source', null], '2,880 points: more than one read takes');
    const envelope = whole.chart!.envelope!;
    assert.equal(envelope.length, 192, '15-minute columns over two days');
    assert.ok(envelope.some((c) => c.max === 50), 'the spike survives');
    assert.ok(envelope.every((c) => c.min <= c.avg && c.avg <= c.max));
  });

  test('a source that reduces nothing: Silo filters, orders and reduces what it reads, times compared as instants', async () => {
    const points = await seriesOf('P1', 'flow', T0, T0 + HOUR, { kind: 'points' });
    assert.deepEqual(points.points!.map((p) => p.v), [0, 1, 2, 3, 4, 5], 'P1\'s alone, from the API\'s text times');
    const hourly = await seriesOf('P1', 'flow', T0, T0 + 5 * HOUR, { kind: 'windows', every: 1, unit: 'hour', functions: ['avg', 'count'] });
    assert.equal(hourly.computedBy, 'silo');
    assert.deepEqual(hourly.windows!.map((w) => [w.count, w.values['avg']]), [[6, 2.5], [6, 8.5], [6, 14.5], [6, 20.5], [6, 26.5]]);
  });

  test('bounds refuse, saying how to read it instead; nothing is drawn in part', async () => {
    const many = await refusalOf('P1', 'pressure', T0, T0 + 2 * DAY, { kind: 'points' });
    assert.equal(many.code, 'series.too_many_points');
    assert.match(many.remedy!, /by window or as a chart/);
    assert.equal((await refusalOf('P1', 'pressure', T0, T0 + 30 * DAY, { kind: 'windows', every: 1, unit: 'minute', functions: ['avg'] })).code, 'series.too_many_windows');
    assert.equal((await refusalOf('P3', 'pressure', T0, T0 + HOUR, { kind: 'points' })).code, 'series.unnamed', 'a pump with no tag');
    await assert.rejects(gateway.call(readSeries, {
      body: { objectTypeId: pump().id, object: { connectionId: plant, reference: 'P1' }, propertyId: prop('name'), from: iso(T0), to: iso(T0 + HOUR), read: { kind: 'points' } },
    }, cell.as(root)), { code: 'series.not_a_series' });
  });

  test('a reader sees a series only where they may read its points; each read is recorded without a point', async () => {
    const body = { objectTypeId: pump().id, object: { connectionId: plant, reference: 'P1' }, from: iso(T0), to: iso(T0 + HOUR), read: { kind: 'points' as const } };
    await gateway.call(grantConnection, { body: { connectionId: plant, grantee: { kind: 'membership', id: viewer.membershipId }, access: 'read' } }, cell.as(root));
    const pressure = await gateway.call(readSeries, { body: { ...body, propertyId: prop('pressure') } }, cell.as(viewer));
    assert.equal(pressure.outcome, 'series');
    assert.deepEqual(await gateway.call(readSeries, { body: { ...body, propertyId: prop('flow') } }, cell.as(viewer)), { outcome: 'not_found' },
      'the meters connection is not theirs');
    const view = await gateway.call(readObjectView, { body: { objectTypeId: pump().id, object: { connectionId: plant, reference: 'P1' } } }, cell.as(viewer));
    assert.deepEqual((view as { view: { withheld: { apiName: string }[] } }).view.withheld.map((p) => p.apiName), ['flow']);

    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload from platform.outbox where organisation_id = $1 and event = 'audit_event' and payload->>'event' = 'series_read'`, [cell.org]));
    assert.ok(rows.length >= 8);
    const detail = rows.at(-1).payload.detail;
    assert.deepEqual(Object.keys(detail).sort(), ['computed_by', 'object_id', 'object_type_id', 'property_id', 'read']);
  });
});
