// Series Siloes (D311): copies of series held by Silo as Parquet files by series and day, with
// hourly and daily roll-ups, answering as a source from creation; a time-series property reads
// its points from one, its windows composed from the roll-ups and raw edges, exact; kept to the
// Silo's retention; purged whole. On the recognition cell (one step reads at most 50 rows), with
// siloes-import and siloes-capture over an in-memory object store.

import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { readSeries, summariseSeries, type SeriesView } from '../../src/contracts/executor/series.contract.ts';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { appendSeriesPoints, createSeriesSilo, readSeriesSiloTotals } from '../../src/contracts/siloes/series.contract.ts';
import { getPurge, requestPurge, runRetentionSweep, setSiloesEnabled } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSeriesStore } from '../../src/services/connect-runtime/seriesStore.service.ts';
import { cleanPoints, windowed, type Point } from '../../src/utils/timeSeries.util.ts';
import { DAY_MS, dayStart } from '../../src/utils/seriesStore.util.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { until } from './scheduler.helper.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const store = createMemoryStore();
/** Three days ending yesterday, so every point is within the Silo's window and none is ahead. */
const D0 = dayStart(Date.now()) - 3 * DAY_MS;
const iso = (t: number) => new Date(t).toISOString();

let r: RecognitionCell;
/** Made once every service is up: a client knows the addresses of those started before it. */
let gateway: RecognitionCell['gateway'];
let siloId = '';
let connectionId = '';
let manifest: OntologyManifest;
/** The north series as appended, for the answers Silo should give. */
let north: Point[] = [];

const site = () => manifest.objectTypes.find((t) => t.apiName === 'site')!;
const prop = (apiName: string) => site().properties.find((p) => p.apiName === apiName)!.identityId;
async function seriesOf(from: number, to: number, read: object): Promise<SeriesView> {
  const out = await gateway.call(readSeries, {
    body: { objectTypeId: site().id, object: { connectionId: r.crm, reference: 's01' }, propertyId: prop('load'), from: iso(from), to: iso(to), read: read as never },
  }, r.cell.as(r.root));
  assert.equal(out.outcome, 'series', JSON.stringify(out).slice(0, 400));
  return (out as { series: SeriesView }).series;
}
const close = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? a === b : Math.abs(a - b) < 1e-9);

before(async () => {
  const importPort = await new Promise<number>((resolve) => {
    const probe = createNetServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
  r = await startRecognitionCell([], { seriesStore: createSeriesStore(store), executorEnv: { SERVICE_URL_SILOES_IMPORT: `http://127.0.0.1:${importPort}` } });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1',
    SILOES_RETENTION_SWEEP_SECONDS: '604800', BIGQUERY_METERING_INTERVAL_SECONDS: '86400', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await r.cell.start(approvalsService, 'approvals', 'test_app');
  // Capture's sweep runs two days ahead, so a three-day window leaves the last day alone.
  await r.cell.start(createSiloesCaptureService({ store, now: () => Date.now() + 2 * DAY_MS }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_SILOES_IMPORT: `http://127.0.0.1:${importPort}` });
  await r.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, HTTP_PORT: String(importPort) });
  gateway = r.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, r.cell.as(r.root));
});

after(async () => {
  await r?.close();
});

describe('a series Silo (D311)', () => {
  test('made for a purpose and a retention, it answers as a source at once: one object, points', async () => {
    const silo = await gateway.call(createSeriesSilo, { body: { name: 'Site load', purpose: 'Keep each site\'s load longer than the meters do', retentionDays: 3 } }, r.keyed(r.root));
    assert.deepEqual([silo.kind, silo.status], ['series', 'active']);
    assert.match(silo.disclosure, /object storage/);
    siloId = silo.id;
    const totals = await gateway.call(readSeriesSiloTotals, { params: { siloId } }, r.cell.as(r.root));
    assert.deepEqual([totals.series, totals.points], [0, 0]);
    connectionId = totals.connectionId!;
    assert.ok(connectionId);
  });

  test('points appended by series, a held time replaced; refused whole where any point is out of its window', async () => {
    north = Array.from({ length: 3 * 1440 }, (_, i) => ({ t: D0 + i * MIN, v: Math.round((50 + 20 * Math.sin(i / 90) + (i === 2000 ? 400 : 0)) * 100) / 100 }));
    const out = await gateway.call(appendSeriesPoints, {
      params: { siloId }, body: { series: [{ name: 'north', points: north.map((p) => ({ t: iso(p.t), v: p.v })) }, { name: 'south', points: [{ t: D0 + HOUR, v: 7 }] }] },
    }, r.keyed(r.root));
    assert.deepEqual(out, { series: 2, points: 4321, days: 4 });
    // The first hour again, its values doubled: replaced, not added.
    north = north.map((p, i) => (i < 60 ? { ...p, v: p.v * 2 } : p));
    await gateway.call(appendSeriesPoints, { params: { siloId }, body: { series: [{ name: 'north', points: north.slice(0, 60) }] } }, r.keyed(r.root));
    const totals = await gateway.call(readSeriesSiloTotals, { params: { siloId } }, r.cell.as(r.root));
    assert.deepEqual([totals.series, totals.points], [2, 4321]);
    assert.ok(store.keys('siloes').every((k) => !k.includes('north')), 'no name in a path');
    await assert.rejects(gateway.call(appendSeriesPoints, {
      params: { siloId }, body: { series: [{ name: 'north', points: [{ t: D0, v: 1 }, { t: D0 - 10 * DAY_MS, v: 1 }] }] },
    }, r.keyed(r.root)), { code: 'series.points_refused' });
  });

  test('read through its connection: points by series and range; a read naming no series is refused', async () => {
    const out = await r.cell.client('executor').call(readObject, {
      body: { connectionId, reason: 'query', step: { object: 'points', filters: [{ field: 'series', op: 'eq', value: 'north' }, { field: 'at', op: 'gte', value: iso(D0 + 10 * MIN) }, { field: 'at', op: 'lt', value: iso(D0 + 20 * MIN) }] } },
    }, r.cell.as(r.root));
    assert.deepEqual(out.rows.map((x) => x['value']), north.slice(10, 20).map((p) => p.v));
    assert.equal(out.pushdown.native.filters.length, 3);
    await assert.rejects(r.cell.client('executor').call(readObject, { body: { connectionId, reason: 'query', step: { object: 'points' } } }, r.cell.as(r.root)),
      { code: 'series.needs_series' });
  });

  test('a time-series property over it: windows composed from its roll-ups and raw edges, the same as the points give', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'sites' } }, r.keyed(r.editor));
    await gateway.call(putObjectType, {
      params: { branchId: branch.id, apiName: 'site' },
      body: {
        displayName: 'Site', pluralName: 'Sites', contributingObjects: [{ connectionId: r.crm, sourceObject: 'suppliers', identifierFieldPath: 'id' }],
        properties: [
          { apiName: 'site_id', displayName: 'Id', dataType: 'string', mappings: [{ connectionId: r.crm, sourceObject: 'suppliers', fieldPath: 'id' }] },
          { apiName: 'load', displayName: 'Load', dataType: 'timeseries', mappings: [{ connectionId: r.crm, sourceObject: 'suppliers', fieldPath: 'region' }],
            typeParams: { points: { connectionId, sourceObject: 'points', seriesField: 'series', timeField: 'at', valueField: 'value' }, unit: 'kW' } },
        ],
        primaryKey: 'site_id', title: 'site_id',
      } as never,
    }, r.keyed(r.editor));
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Sites' } }, r.keyed(r.editor));
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
    manifest = await gateway.call(getManifest, { query: {} }, r.cell.as(r.root));

    // s01 is in the north. From 10:07 on the first day for two days: hourly windows, the first and last partial.
    const from = D0 + 10 * HOUR + 7 * MIN;
    const to = from + 40 * HOUR;
    const hourly = await seriesOf(from, to, { kind: 'windows', every: 1, unit: 'hour', functions: ['count', 'avg', 'min', 'max', 'sum'] });
    assert.equal(hourly.computedBy, 'source');
    const expected = windowed(cleanPoints(north), { every: 1, unit: 'hour' }, from, to);
    assert.equal(hourly.windows!.length, expected.length);
    hourly.windows!.forEach((w, i) => {
      const e = expected[i]!;
      assert.equal(w.count, e.count, `count at ${iso(w.start)}`);
      for (const fn of ['avg', 'min', 'max'] as const) assert.ok(close(w.values[fn], e[fn]), `${fn} at ${iso(w.start)}`);
    });
    assert.equal(hourly.windows![0]!.count, 53, 'the first window from 10:07');

    const daily = await seriesOf(D0, D0 + 3 * DAY_MS, { kind: 'windows', every: 1, unit: 'day', functions: ['count', 'max'] });
    assert.deepEqual(daily.windows!.map((w) => w.count), [1440, 1440, 1440]);
    assert.equal(daily.windows![1]!.values['max'], north[2000]!.v, 'the spike on the second day');

    // Too many points for a read of 50: the chart is each column's window from the roll-ups.
    const chart = await seriesOf(D0, D0 + 2 * DAY_MS, { kind: 'chart', width: 16 });
    assert.deepEqual([chart.chart!.method, chart.computedBy], ['envelope', 'source']);
    assert.equal(chart.chart!.envelope!.length, 16);
    assert.ok(chart.chart!.envelope!.some((c) => c.max === north[2000]!.v));
  });

  test('summaries for a Cron, by series at the source', async () => {
    const out = await r.cell.client('scheduler').call(summariseSeries, {
      body: { objectTypeId: site().id, propertyId: prop('load'), names: ['north', 'south', 'east'], from: iso(D0), to: iso(D0 + DAY_MS), functions: ['count', 'max'] },
    }, r.cell.as(r.root));
    assert.equal(out.outcome, 'summaries');
    const s = out as Extract<typeof out, { outcome: 'summaries' }>;
    assert.equal(s.computedBy, 'source');
    assert.deepEqual(s.summaries.map((x) => [x.name, x.count]), [['north', 1440], ['south', 1], ['east', 0]]);
  });

  test('kept to its window: whole days before it go, with their roll-up rows', async () => {
    const before = store.keys('siloes').filter((k) => k.includes('/raw/')).length;
    const swept = await r.cell.client('admin-portal').call(runRetentionSweep, {}, r.cell.as(r.root));
    const mine = swept.siloes.find((x) => x.siloId === siloId)!;
    assert.ok((mine.counts['files'] ?? 0) > 0, JSON.stringify(mine));
    const raws = store.keys('siloes').filter((k) => k.includes('/raw/'));
    assert.ok(raws.length < before);
    // Two days ahead with a three-day window: the first two days are gone.
    assert.ok(raws.every((k) => !k.endsWith(`${iso(D0).slice(0, 10)}.parquet`) && !k.endsWith(`${iso(D0 + DAY_MS).slice(0, 10)}.parquet`)));
    const totals = await gateway.call(readSeriesSiloTotals, { params: { siloId } }, r.cell.as(r.root));
    assert.equal(totals.points, 1440, 'the third day of north is left');
  });

  test('purged whole: every file, and what it held', async () => {
    const asked = await gateway.call(requestPurge, { params: { siloId }, body: { scope: 'silo' } }, r.cell.as(r.root));
    const done = await until('the purge to finish', async () => {
      const p = await gateway.call(getPurge, { params: { siloId, purgeId: asked.id } }, r.cell.as(r.root));
      return p.status === 'completed' || p.status === 'failed' ? p : undefined;
    });
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(store.keys('siloes').filter((k) => k.includes(siloId)).length, 0);
    assert.equal((done.receipt!.removed['gcs'] as Record<string, number>)['series'], 2);
  });
});
