// ENG-688 (Tommy, 22 December 2026, D-1: "Silo reads the topic"): Kafka topics streamed into the organisation's own
// tables in its Data Silo, through the cell's services, on the real engine (npm run datasilo:up), its vault on the stores
// (npm run stores:up) and a real Kafka broker (npm run streams:up); skipped when any is not running. Silo reads the topic
// through the connection (the credential service connects to the broker; the engine never does), keeps the offsets
// itself, and loads each batch as the stream's owner, strict, whole or not at all, under a label the engine takes once.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import {
  createDataSiloDatabase, createDataSiloStream, grantDataSiloAccess, listDataSiloStreams, pauseDataSiloStream, previewDataSiloStream,
  readDataSiloStream, resumeDataSiloStream, stopDataSiloStream, type DataSiloStreamView,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { createWarehouseAccessService } from '../../src/routes/warehouse-access/index.route.ts';
import { createWarehouseProvisionerService } from '../../src/routes/warehouse-provisioner/index.route.ts';
import { createWarehouseReconcileService } from '../../src/routes/warehouse-reconcile/index.route.ts';
import { createWarehouseSchemaService } from '../../src/routes/warehouse-schema/index.route.ts';
import { createWarehouseSyncService } from '../../src/routes/warehouse-sync/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { doc, type Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const VAULT_S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const VAULT_BUCKET = 'silo-data-silo-test';
const BROKER = process.env['KAFKA_TEST_BROKER'] ?? '127.0.0.1:59092';

const open = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const socket = tcp({ host, port }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});
const engineUp = await open(HOST, PORT);
const storesUp = await fetch(`${VAULT_S3}/`, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false);
const kafkaUp = await open(BROKER.split(':')[0]!, Number(BROKER.split(':')[1]));
const skip = !engineUp ? `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` : !storesUp ? 'the stores are not running: npm run stores:up'
  : !kafkaUp ? `no Kafka broker on ${BROKER} (npm run streams:up)` : false;

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: VAULT_BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
  DATA_SILO_HTTP_PORT: process.env['DATA_SILO_TEST_HTTP_PORT'] ?? '58030', DATA_SILO_LOAD_REDIRECT: 'public',
};

// kafkajs is CommonJS: the test produces to the topic as the customer's systems would.
const { Kafka, logLevel } = createRequire(import.meta.url)('kafkajs') as typeof import('kafkajs');
const TOPIC = `silo_readings_${Date.now().toString(36)}`;
const kafka = new Kafka({ clientId: 'silo-test', brokers: [BROKER], logLevel: logLevel.NOTHING });
let producer: ReturnType<typeof kafka.producer>;

let wb: WritebackCell;
let doris: DorisAdapter;
let warehouse: WarehouseView;
let member: Signed;
let plant: { id: string; engineName: string };
let readings: string;

const sql = (text: string, values: unknown[] = []) => inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(text, values));
const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const keyed = (who: Signed = wb.root) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });
const count = async (table: string) => Number((await engine(`select count(*) as n from ${plant.engineName}.${table}`))[0]!['n']);
const read = (id: string, who: Signed = wb.root) => wb.gateway.call(readDataSiloStream, { params: { streamId: id } }, wb.cell.as(who));
let seq = 0;
/** Readings as a plant's systems send them: JSON, keyed by sensor so each sensor keeps to its partition. */
const send = (values: (Record<string, unknown> | string)[]) => producer.send({
  topic: TOPIC,
  messages: values.map((v) => (typeof v === 'string' ? { key: 'bad', value: v } : { key: String(v['sensor']), value: JSON.stringify(v) })),
});
const reading = (sensor: string, celsius: number) => ({ sensor, seq: ++seq, celsius, at: `2026-12-22T10:${String(seq % 60).padStart(2, '0')}:00.123456+01:00` });

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
let seen = -1;
const rowsIn = (table: string, n: number) => until(`${n} rows in ${table}`, async () => {
  seen = await count(table);
  return seen === n ? n : undefined;
}).catch(async (error: Error) => {
  const streams = await wb.cell.migrate.query('select table_name, status, paused_by, failure_code, failure_message, offsets, rows_loaded from siloes.data_silo_streams');
  throw new Error(`${error.message}: ${seen} there; ${JSON.stringify(streams.rows)}`);
});
const streamWhere = (id: string, what: string, test: (s: DataSiloStreamView) => boolean) => until(what, async () => {
  const s = await read(id);
  return test(s) ? s : undefined;
});

async function kafkaConnection(name: string): Promise<string> {
  const gateway = wb.gateway;
  const connector = await gateway.call(createConnector, { body: { slug: `plant-${uuidv7().slice(-12)}`, name, provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'Plant events', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false }, protocol: { kind: 'kafka', brokers: [BROKER], tls: false, sasl: 'none' }, auth: { strategy: 'none' },
    objects: [{
      name: 'readings', label: 'Sensor readings', identifier: ['sensor', 'seq'],
      fields: [{ name: 'sensor', type: 'string' }, { name: 'seq', type: 'integer' }, { name: 'celsius', type: 'number' }, { name: 'at', type: 'date-time' },
        { name: 'part', type: 'integer' }],
      source: {
        kind: 'kafka', topic: TOPIC, payload: 'json', latest: 50,
        decode: { jsonata: '{ "sensor": value.sensor, "seq": value.seq, "celsius": value.celsius, "at": value.at, "part": partition }' },
      },
    }],
  }) } }, keyed());
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name, owningScopeId: wb.cell.scopes['engineering']! } }, keyed());
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await wb.cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, wb.cell.as(wb.root));
  }
  return connection.id;
}

describe('Kafka topics streamed into the organisation\'s own tables (ENG-688, D-1)', { skip }, () => {
  before(async () => {
    await fetch(`${VAULT_S3}/${VAULT_BUCKET}`, { method: 'PUT' });
    doris = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '' });
    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic: TOPIC, numPartitions: 2 }], waitForLeaders: true });
    await admin.disconnect();
    producer = kafka.producer();
    await producer.connect();
    wb = await createWritebackCell({
      early: [{ definition: createActionsService({ sweep: false }), name: 'actions' }],
      start: async (cell) => {
        await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
        await cell.start(resolutionService, 'resolution', 'test_app');
        const schemaPort = await freePort();
        await cell.start(plannerService, 'planner', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
        await cell.start(executorService, 'executor', 'test_app', { SERVICE_URL_WAREHOUSE_SCHEMA: `http://127.0.0.1:${schemaPort}` });
        const env = { WAREHOUSE_BATCH_ROWS: '4', ...DATA_SILO };
        await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app', { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', ...DATA_SILO });
        await cell.start(createWarehouseSchemaService(), 'warehouse-schema', 'test_app', { ...env, HTTP_PORT: String(schemaPort) });
        await cell.start(createWarehouseSyncService({ schedule: false }), 'warehouse-sync', 'test_app', env);
        await cell.start(createWarehouseReconcileService({ schedule: false }), 'warehouse-reconcile', 'test_app', env);
        // A paused stream's owner is told through notify.
        await cell.start(createNotifyService({ sweep: false, mailer: { async send() {}, close() {} } }), 'notify', 'test_app',
          { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/' });
        // The streams' worker runs as in a cell: every few seconds, the streams due a batch.
        await cell.start(createWarehouseAccessService({ schedule: false, store: createMemoryStore(), filesBucket: 'silo-test-files' }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    await sql('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]);
    member = await wb.cell.member('operator@acme.example', 'Member');
    readings = await kafkaConnection('Plant events');
    await wb.gateway.call(createWarehouse, { body: { purpose: 'Plant history', retentionDays: 365, dataSilo: true } }, keyed());
    warehouse = await until('the Warehouse to be ready', async () => {
      const w = await wb.gateway.call(getWarehouse, {}, wb.cell.as(wb.root));
      if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}`);
      return w.status === 'active' ? w : undefined;
    }, 120_000);
    const made = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'plant' } }, keyed());
    plant = { id: made.id, engineName: made.engineName };
    // Before any stream: what one from the topic's first message reads, and one from now on does not.
    await send([reading('t1', 20.5), reading('t2', 21.25), reading('t1', 20.75), reading('t2', 21.5)]);
  });

  after(async () => {
    // Every stream stopped first, so its worker loads nothing more while the cell closes.
    if (wb !== undefined) await wb.cell.migrate.query(`update siloes.data_silo_streams set status = 'stopped', paused_by = null, stopped_at = now() where status <> 'stopped'`).catch(() => undefined);
    // ENG-693: each person's own views of the Warehouse.
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await doris.run({ text: `drop database if exists ${v.engine_name} force`, values: [] }).catch(() => undefined);
    const users = wb === undefined ? [] : (await sql('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    if (plant !== undefined) await engine(`drop database if exists ${plant.engineName} force`).catch(() => undefined);
    if (warehouse !== undefined) {
      await engine(`drop database if exists \`${warehouse.dataset}\` force`).catch(() => undefined);
      await engine(`drop user if exists '${warehouse.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${warehouse.dataset} for default_compute_group`).catch(() => undefined);
      await engine('drop workload group if exists ds_plan_pilot for default_compute_group').catch(() => undefined);
    }
    await producer?.disconnect().catch(() => undefined);
    const admin = kafka.admin();
    await admin.connect().then(() => admin.deleteTopics({ topics: [TOPIC] })).catch(() => undefined);
    await admin.disconnect().catch(() => undefined);
    await doris?.close();
    await wb?.close();
  });

  test('a preview lists the connection\'s topics with their fields as columns, and the chosen one\'s partitions, messages and latest records', async () => {
    const topics = await wb.gateway.call(previewDataSiloStream, { body: { connectionId: readings } }, keyed());
    assert.deepEqual(topics.topics, [{ object: 'readings', label: 'Sensor readings', topic: TOPIC, fields: [
      { name: 'sensor', type: 'string' }, { name: 'seq', type: 'integer' }, { name: 'celsius', type: 'double' }, { name: 'at', type: 'timestamp' }, { name: 'part', type: 'integer' },
    ] }]);
    assert.equal(topics.sample, null);
    const chosen = await wb.gateway.call(previewDataSiloStream, { body: { connectionId: readings, object: 'readings' } }, keyed());
    assert.deepEqual([chosen.sample?.partitions, chosen.sample?.messagesHeld, chosen.sample?.columns], [2, 4, ['sensor', 'seq', 'celsius', 'at', 'part']]);
    assert.deepEqual(chosen.sample!.rows.map((r) => r.slice(0, 3)).sort((a, b) => Number(a[1]) - Number(b[1])),
      [['t1', '1', '20.5'], ['t2', '2', '21.25'], ['t1', '3', '20.75'], ['t2', '4', '21.5']]);
    assert.deepEqual(chosen.sample!.rejected, []);
  });

  test('a stream from the topic\'s first message makes a new table and loads each batch as its owner, exactly; then what arrives', async () => {
    const made = await wb.gateway.call(createDataSiloStream, { body: {
      databaseId: plant.id, connectionId: readings, object: 'readings', table: { kind: 'new', name: 'readings' }, startFrom: 'earliest',
    } }, keyed());
    assert.deepEqual([made.status, made.table, made.newTable, made.mine, made.mapping.map((m) => m.column)], ['running', 'readings', true, true, ['sensor', 'seq', 'celsius', 'at', 'part']]);
    await rowsIn('readings', 4);
    const rows = await engine(`select sensor, seq, celsius, cast(at as string) as at, part from ${plant.engineName}.readings order by seq`);
    // A time sent with its zone is kept in UTC, to the microsecond.
    assert.deepEqual(rows.map((r) => [r['sensor'], Number(r['seq']), Number(r['celsius']), r['at']]), [
      ['t1', 1, 20.5, '2026-12-22 09:01:00.123456'], ['t2', 2, 21.25, '2026-12-22 09:02:00.123456'],
      ['t1', 3, 20.75, '2026-12-22 09:03:00.123456'], ['t2', 4, 21.5, '2026-12-22 09:04:00.123456'],
    ]);
    assert.equal(new Set(rows.map((r) => Number(r['part']))).size, 2, 'both partitions read');
    await send([reading('t1', 22), reading('t3', 19)]);
    await rowsIn('readings', 6);
    const now = await streamWhere(made.id, 'the stream to count six rows', (s) => s.rowsLoaded === 6);
    assert.deepEqual([now.status, now.rowsRejected, now.messagesExpired, now.failureCode], ['running', 0, 0, null]);
    assert.ok(now.batchesLoaded >= 2 && now.batches!.every((b) => b.status === 'loaded' && b.attempts === 1));
    // Each batch's time goes to metering as a load, against the compute allowance (D-16).
    const sent = (await wb.cell.migrate.query(`select payload from platform.outbox where organisation_id = $1 and event = 'data_silo_compute_used'`, [wb.cell.org])).rows
      .map((r) => r.payload as { kind: string; elapsedMs: number });
    assert.ok(sent.length >= 2 && sent.every((p) => p.kind === 'load' && p.elapsedMs > 0));
  });

  test('a stream from now on loads only what arrives after it is made; a table is filled by one stream at a time; a stopped one loads nothing more', async () => {
    await assert.rejects(wb.gateway.call(createDataSiloStream, { body: {
      databaseId: plant.id, connectionId: readings, object: 'readings', table: { kind: 'existing', name: 'readings' }, startFrom: 'latest',
    } }, keyed()), { code: 'data_silo.stream_table_taken' });
    // Into a table that exists, by the columns it has: the rest of the topic's fields are left out.
    await engine(`create table ${plant.engineName}.latest_temps (sensor varchar(20), celsius double) distributed by random buckets auto properties ("replication_num" = "1")`).catch(async () => {
      await engine(`create table ${plant.engineName}.latest_temps (sensor varchar(20), celsius double) distributed by random buckets auto`);
    });
    const fresh = await wb.gateway.call(createDataSiloStream, { body: {
      databaseId: plant.id, connectionId: readings, object: 'readings', table: { kind: 'existing', name: 'LATEST_TEMPS' }, startFrom: 'latest',
    } }, keyed());
    assert.deepEqual([fresh.table, fresh.mapping], ['latest_temps', [{ field: 'sensor', column: 'sensor' }, { field: 'celsius', column: 'celsius' }]]);
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    assert.equal(await count('latest_temps'), 0, 'nothing from before it was made');
    await send([reading('t4', 18.5)]);
    await rowsIn('latest_temps', 1);
    await rowsIn('readings', 7);
    const stopped = await wb.gateway.call(stopDataSiloStream, { params: { streamId: fresh.id } }, wb.cell.as(wb.root));
    assert.equal(stopped.status, 'stopped');
    await send([reading('t4', 18.75)]);
    await rowsIn('readings', 8);
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    assert.equal(await count('latest_temps'), 1, 'a stopped stream loads nothing more');
  });

  test('a message that does not decode pauses the stream, tells its owner and says where it is; resumed allowing a share, or past the batch, the rest lands', async () => {
    const [stream] = (await wb.gateway.call(listDataSiloStreams, { query: {} }, wb.cell.as(wb.root))).streams.filter((s) => s.table === 'readings');
    await send(['this is not JSON', reading('t1', 23)]);
    const paused = await streamWhere(stream!.id, 'the stream to pause', (s) => s.status === 'paused');
    assert.deepEqual([paused.pausedBy, paused.failureCode], ['failure', 'data_silo.stream_rejected']);
    assert.match(paused.failureMessage ?? '', /1 of the batch's 2 messages could not be made rows, more than the 0% allowed: nothing of the batch was loaded/);
    const failed = paused.batches![0]!;
    assert.equal(failed.status, 'failed');
    assert.match(failed.reasons[0]!, /^The message at offset \d+ of partition \d is not JSON\.$/);
    assert.equal(await count('readings'), 8, 'nothing of the batch landed');
    // Its owner is told, once, about this batch.
    await until('its owner to be told', async () => {
      const told = (await wb.cell.migrate.query(`select data_silo_stream_batch_id as batch from workspace.notifications
        where organisation_id = $1 and kind = 'data_silo_stream_paused' and recipient_membership_id = $2`, [wb.cell.org, wb.root.membershipId])).rows;
      return told.length === 1 ? told : undefined;
    }, 15_000);

    // Allowed half the rows rejected, the batch is tried again and the good message lands.
    const resumed = await wb.gateway.call(resumeDataSiloStream, { params: { streamId: stream!.id }, body: { maxRejectedPercent: 50 } }, wb.cell.as(wb.root));
    assert.deepEqual([resumed.status, resumed.maxRejectedPercent, resumed.failureCode], ['running', 50, null]);
    await rowsIn('readings', 9);
    const after = await streamWhere(stream!.id, 'one rejected row counted', (s) => s.rowsRejected === 1);
    assert.equal(after.batches![0]!.status, 'loaded');

    // A batch of nothing but bad messages: resumed past it, its messages are passed over, counted, and the next lands.
    await send(['not JSON either', '{ broken']);
    await streamWhere(stream!.id, 'the stream to pause again', (s) => s.status === 'paused' && s.pausedBy === 'failure');
    await assert.rejects(wb.gateway.call(resumeDataSiloStream, { params: { streamId: stream!.id }, body: {} }, wb.cell.as(member)), { code: 'data_silo.stream_not_found' });
    const past = await wb.gateway.call(resumeDataSiloStream, { params: { streamId: stream!.id }, body: { pastFailedBatch: true } }, wb.cell.as(wb.root));
    assert.deepEqual([past.status, past.messagesSkipped], ['running', 2]);
    await send([reading('t2', 24)]);
    await rowsIn('readings', 10);
  });

  test('a batch whose load reached the engine before the worker could record it is tried again and lands once, under its label', async () => {
    const [stream] = (await wb.gateway.call(listDataSiloStreams, { query: {} }, wb.cell.as(wb.root))).streams.filter((s) => s.table === 'readings');
    await wb.gateway.call(pauseDataSiloStream, { params: { streamId: stream!.id } }, wb.cell.as(wb.root));
    // As if the worker were lost after the engine took the last batch: the batch still loading, the offsets not moved on.
    // Only that batch's partitions move back: the others' offsets stay where they were.
    type Offsets = { partition: number; offset: string }[];
    const last = (await wb.cell.migrate.query(`select id, from_offsets from siloes.data_silo_stream_batches where stream_id = $1 and status = 'loaded'
      order by sequence desc limit 1`, [stream!.id])).rows[0] as { id: string; from_offsets: Offsets };
    const kept = (await wb.cell.migrate.query('select offsets from siloes.data_silo_streams where id = $1', [stream!.id])).rows[0].offsets as Offsets;
    const back = kept.map((o) => last.from_offsets.find((f) => f.partition === o.partition) ?? o);
    await wb.cell.migrate.query(`update siloes.data_silo_stream_batches set status = 'loading', finished_at = null, rows_loaded = null, rows_rejected = null where id = $1`, [last.id]);
    await wb.cell.migrate.query('update siloes.data_silo_streams set offsets = $2::jsonb where id = $1', [stream!.id, JSON.stringify(back)]);
    const before = await count('readings');
    await wb.gateway.call(resumeDataSiloStream, { params: { streamId: stream!.id }, body: {} }, wb.cell.as(wb.root));
    const again = await streamWhere(stream!.id, 'the batch tried again', (s) => s.batches![0]!.status === 'loaded' && s.batches![0]!.attempts === 2);
    assert.equal(again.batches![0]!.rowsLoaded, null, 'the engine had it already, and does not say again how many rows');
    assert.equal(await count('readings'), before, 'no row twice');
    await send([reading('t3', 25)]);
    await rowsIn('readings', before + 1);
  });

  test('once the compute allowance is used the stream pauses by itself, and runs again once there is compute (D-16)', async () => {
    const [stream] = (await wb.gateway.call(listDataSiloStreams, { query: {} }, wb.cell.as(wb.root))).streams.filter((s) => s.table === 'readings');
    await sql(`insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
      values ($1, $2, 'load', $3, $4, 10800000, now() - interval '3 hours', now())`, [uuidv7(), wb.cell.org, uuidv7(), wb.root.membershipId]);
    const held = await streamWhere(stream!.id, 'the stream to pause for compute', (s) => s.pausedBy === 'compute');
    assert.deepEqual([held.status, held.failureCode], ['paused', 'data_silo.compute_used']);
    const before = await count('readings');
    await send([reading('t1', 26)]);
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    assert.equal(await count('readings'), before, 'nothing loads while the allowance is used');
    const operator = uuidv7();
    await wb.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Ops', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    await wb.cell.migrate.query(`insert into billing.compute_allowances (id, organisation_id, allowance_seconds, period, effective_from, contract_reference, reason, set_by)
      values ($1, $2, 360000, 'month', now()::date, 'SILO-CT-0043', 'signed contract', $3)`, [uuidv7(), wb.cell.org, operator]);
    // It looks again every five minutes: brought forward here.
    await wb.cell.migrate.query('update siloes.data_silo_streams set next_run_at = now() where id = $1', [stream!.id]);
    await rowsIn('readings', before + 1);
    assert.equal((await read(stream!.id)).status, 'running');
  });

  test('read access cannot stream; a connection the person cannot read is refused; a stream is its owner\'s, and everyone\'s with data_silo.manage', async () => {
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: plant.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'read' } }, keyed());
    const body = { databaseId: plant.id, connectionId: readings, object: 'readings', table: { kind: 'new' as const, name: 'mine' }, startFrom: 'latest' as const };
    await assert.rejects(wb.gateway.call(createDataSiloStream, { body }, keyed(member)), { code: 'data_silo.load_write_denied' });
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: plant.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'write' } }, keyed());
    await assert.rejects(wb.gateway.call(createDataSiloStream, { body }, keyed(member)), { code: 'data_silo.load_connection' });
    await assert.rejects(wb.gateway.call(previewDataSiloStream, { body: { connectionId: readings } }, keyed(member)), { code: 'data_silo.load_connection' });
    const theirs = await wb.gateway.call(listDataSiloStreams, { query: {} }, wb.cell.as(member));
    assert.deepEqual([theirs.streams.length, theirs.mayManage], [0, false]);
    const all = await wb.gateway.call(listDataSiloStreams, { query: {} }, wb.cell.as(wb.root));
    assert.deepEqual([all.mayManage, all.streams.length, all.streams.every((s) => s.mine)], [true, 2, true]);
    assert.equal(all.streams.at(-1)!.status, 'stopped', 'stopped ones last');
    await assert.rejects(read(all.streams[0]!.id, member), { code: 'data_silo.stream_not_found' });
  });
});
