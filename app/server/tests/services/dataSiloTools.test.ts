// ENG-693 (Tommy, 22 December 2026, D-19 2A): a person's own tools reach the Data Silo through Silo's proxy, speaking
// the MySQL protocol, through the cell's services on the real engine (npm run datasilo:up) with its vault on the stores
// (npm run stores:up); skipped when either is not running. mysql2 is the tool here, as any MySQL driver would be.
//
// A person makes a sign-in for their tool on the page, its password shown once and kept only as its hash. A tool signs
// in over TLS only, with that sign-in; a wrong password, or none of TLS, is refused. Each statement is the person's, run
// as the page runs theirs: they read what they may read, cannot write what they may only read, and cannot see the
// engine's own machinery; one statement at a time; transactions said to be unavailable; recorded with their statements,
// marked as from the tool. What drivers ask as they connect is answered by the proxy. A revoked sign-in ends at the next
// statement and cannot sign in again.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import mysql from 'mysql2/promise';
import {
  createDataSiloDatabase, createDataSiloToolCredential, grantDataSiloAccess, listDataSiloStatements, listDataSiloToolCredentials, readDataSilo,
  readDataSiloStatement, revokeDataSiloToolCredential, runDataSiloStatement,
} from '../../src/contracts/warehouse/dataSilo.contract.ts';
import { createWarehouse, getWarehouse, type WarehouseView } from '../../src/contracts/warehouse/warehouse.contract.ts';
import { createDorisAdapter, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import type { CallOptions } from '../../src/infra/serviceClient.infra.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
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
import type { Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
const VAULT_S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';
const VAULT_BUCKET = 'silo-data-silo-test';

const open = (port: number) => new Promise<boolean>((resolve) => {
  const socket = tcp({ host: HOST, port }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});
const engineUp = await open(PORT);
const storesUp = await fetch(`${VAULT_S3}/`, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false);
const skip = !engineUp ? `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` : !storesUp ? 'the stores are not running: npm run stores:up' : false;

const DATA_SILO = {
  DATA_SILO_HOST: HOST, DATA_SILO_PORT: String(PORT), DATA_SILO_USER: 'root',
  DATA_SILO_VAULT_ENDPOINT: 'http://s3:8333', DATA_SILO_VAULT_BUCKET: VAULT_BUCKET, DATA_SILO_VAULT_PATH_STYLE: 'true',
  DATA_SILO_VAULT_ACCESS_KEY: 'local', DATA_SILO_VAULT_SECRET_KEY: 'local', DATA_SILO_USER_KEY: 'local-only-key-for-the-data-silo-users-0001',
};

let wb: WritebackCell;
let doris: DorisAdapter;
let proxyPort = 0;
const warehouses: WarehouseView[] = [];
let member: Signed;
let sales: { id: string; engineName: string };
/** The member's sign-in for their tool, and its password, as the page gave them. */
let made: { id: string; username: string; password: string };

const engine = async (text: string) => (await doris.run({ text, values: [] })).rows;
const as = (who: Signed = wb.root, extra: Partial<CallOptions> = {}): CallOptions => ({ ...wb.cell.as(who), ...extra });
const keyed = (options: CallOptions) => ({ ...options, idempotencyKey: uuidv7() });
const events = async (event: string) => (await wb.cell.migrate.query(
  `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = $2 order by created_at`, [wb.cell.org, event])).rows;

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
async function run(options: CallOptions, text: string, databaseId?: string) {
  const started = await wb.gateway.call(runDataSiloStatement, { body: { sql: text, ...(databaseId === undefined ? {} : { databaseId }) } }, keyed(options));
  return until(`the statement "${text.slice(0, 40)}"`, async () => {
    const read = await wb.gateway.call(readDataSiloStatement, { params: { statementId: started.id } }, options);
    return FINISHED.has(read.statement.status) ? read : undefined;
  }, 60_000);
}

/** A tool connecting, as mysql2 does: over TLS (the proxy's certificate is this machine's own here, so not checked). */
const connect = (user: string, password: string, extra: mysql.ConnectionOptions = {}) => mysql.createConnection({
  host: HOST, port: proxyPort, user, password, ssl: { rejectUnauthorized: false }, connectTimeout: 10_000, ...extra,
});

async function refusal(work: Promise<unknown>): Promise<{ errno: number; message: string }> {
  try {
    await work;
  } catch (error) {
    const e = error as { errno?: number; message?: string };
    return { errno: e.errno ?? -1, message: e.message ?? '' };
  }
  throw new Error('it was not refused');
}

async function warehouseFor(options: CallOptions): Promise<WarehouseView> {
  await wb.gateway.call(createWarehouse, { body: { purpose: 'Their history', retentionDays: 365, dataSilo: true } }, keyed(options));
  const ready = await until('the Warehouse to be ready', async () => {
    const w = await wb.gateway.call(getWarehouse, {}, options);
    if (w.status === 'failed') throw new Error(`provisioning failed at ${w.failedStep}`);
    return w.status === 'active' || w.status === 'backfilling' ? w : undefined;
  });
  warehouses.push(ready);
  return ready;
}

describe('people\'s own tools in the Data Silo, through Silo\'s proxy (ENG-693, D-19 2A)', { skip }, () => {
  before(async () => {
    await fetch(`${VAULT_S3}/${VAULT_BUCKET}`, { method: 'PUT' });
    doris = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '' });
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
        await cell.start(createWarehouseAccessService({
          schedule: false, streams: false, store: createMemoryStore(), filesBucket: 'silo-test-files',
          toolsProxy: { port: 0, onListening: (port) => { proxyPort = port; } },
        }), 'warehouse-access', 'test_app', env);
        await cell.start(createWarehouseProvisionerService(), 'warehouse-provisioner', 'test_app', env);
      },
    });
    member = await wb.cell.member('analyst@acme.example', 'Member');
    await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [wb.cell.org]));
    await warehouseFor(as());
    await until('the proxy to listen', async () => (proxyPort > 0 ? proxyPort : undefined), 30_000);
    const s = await wb.gateway.call(createDataSiloDatabase, { body: { name: 'sales' } }, keyed(as()));
    sales = { id: s.id, engineName: s.engineName };
    for (const text of [
      'create table orders (id int, region varchar(20), amount decimal(12, 2)) distributed by hash(id) buckets 1',
      'insert into orders values (1, \'North\', 12.50), (2, \'South\', 99.99)',
    ]) assert.equal((await run(as(), text, sales.id)).statement.status, 'succeeded', text);
    await wb.gateway.call(grantDataSiloAccess, { params: { databaseId: sales.id }, body: { grantee: { kind: 'membership', membershipId: member.membershipId }, level: 'read' } }, keyed(as()));
  });

  after(async () => {
    for (const v of (wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_policy_views').catch(() => ({ rows: [] }))).rows) as { engine_name: string }[]) await engine(`drop database if exists ${v.engine_name} force`).catch(() => undefined);
    const users = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_user from siloes.data_silo_engine_users').catch(() => ({ rows: [] }))).rows as { engine_user: string }[];
    for (const u of users) await engine(`drop user if exists '${u.engine_user}'@'%'`).catch(() => undefined);
    const databases = wb === undefined ? [] : (await wb.cell.migrate.query('select engine_name from siloes.data_silo_databases').catch(() => ({ rows: [] }))).rows as { engine_name: string }[];
    for (const d of databases) await engine(`drop database if exists ${d.engine_name} force`).catch(() => undefined);
    for (const w of warehouses) {
      await engine(`drop database if exists \`${w.dataset}\` force`).catch(() => undefined);
      await engine(`drop user if exists '${w.dataset}'@'%'`).catch(() => undefined);
      await engine(`drop workload group if exists ${w.dataset} for default_compute_group`).catch(() => undefined);
    }
    await engine('drop workload group if exists ds_plan_business for default_compute_group').catch(() => undefined);
    await engine('drop workload group if exists ds_plan_pilot for default_compute_group').catch(() => undefined);
    await doris?.close();
    await wb?.close();
  });

  test('a person makes a sign-in for their tool: its password shown once and kept only as its hash, their own only', async () => {
    const overview = await wb.gateway.call(readDataSilo, {}, as(member));
    assert.equal(overview.toolsAddress, `localhost:${proxyPort}`);
    const out = await wb.gateway.call(createDataSiloToolCredential, { body: { label: 'Power BI', days: 90 } }, as(member));
    assert.match(out.password, /^silo_sql_[A-Za-z0-9_-]{43}$/);
    assert.match(out.credential.username, /^acme\.[a-z0-9]{10}$/);
    assert.deepEqual([out.credential.label, out.credential.status, out.address], ['Power BI', 'active', `localhost:${proxyPort}`]);
    const kept = (await wb.cell.migrate.query('select secret_sha256 from siloes.data_silo_tool_credentials where id = $1', [out.credential.id])).rows[0].secret_sha256;
    assert.equal(kept, createHash('sha256').update(out.password).digest('hex'), 'only its hash is kept');
    const listed = await wb.gateway.call(listDataSiloToolCredentials, {}, as(member));
    assert.deepEqual(listed.credentials.map((c) => c.id), [out.credential.id]);
    assert.equal(JSON.stringify(listed).includes(out.password), false, 'never shown again');
    assert.deepEqual((await wb.gateway.call(listDataSiloToolCredentials, {}, as())).credentials, [], 'another person\'s are not theirs to see');
    await assert.rejects(wb.gateway.call(revokeDataSiloToolCredential, { params: { credentialId: out.credential.id } }, as()), { code: 'data_silo.tool_credential_not_found' });
    assert.equal((await events('data_silo_tool_credential_made')).length, 1);
    made = { id: out.credential.id, username: out.credential.username, password: out.password };
  });

  test('a tool signs in over TLS only, with its own sign-in; a wrong password is refused alike', async () => {
    const plain = await refusal(mysql.createConnection({ host: HOST, port: proxyPort, user: made.username, password: made.password, connectTimeout: 10_000 }));
    assert.equal(plain.errno, 3159, plain.message);
    assert.match(plain.message, /must use TLS/);
    const wrong = await refusal(connect(made.username, `silo_sql_${'A'.repeat(43)}`));
    assert.equal(wrong.errno, 1045);
    const unknown = await refusal(connect('acme.zzzzzzzzzz', made.password));
    assert.equal(unknown.errno, 1045);
    assert.equal(wrong.message, unknown.message, 'a wrong name and a wrong password look alike');
    const tool = await connect(made.username, made.password);
    try {
      const [version] = await tool.query('select @@version_comment, database(), 1 as one');
      assert.deepEqual(version, [{ '@@version_comment': 'Silo Data Silo', 'database()': null, one: 1 }]);
      const [vars] = await tool.query('show variables like \'character_set_%\'');
      assert.ok((vars as unknown[]).length >= 5);
      // What drivers send as they connect is answered by the proxy, not run.
      await tool.query('set names utf8mb4');
    } finally {
      await tool.end();
    }
    assert.equal((await events('data_silo_tool_signed_in')).length >= 1, true);
  });

  test('a tool\'s statements are the person\'s: what they may read, never a write they may not make, recorded with theirs', async () => {
    const tool = await connect(made.username, made.password, { database: sales.engineName });
    try {
      const [rows] = await tool.query('select id, region, amount from orders order by id');
      assert.deepEqual(rows, [{ id: 1, region: 'North', amount: '12.50' }, { id: 2, region: 'South', amount: '99.99' }]);
      const [named] = await tool.query(`select count(*) as n from ${sales.engineName}.orders`);
      assert.deepEqual(named, [{ n: 2 }]);
      const write = await refusal(tool.query('insert into orders values (3, \'East\', 1.00)'));
      assert.equal(write.errno, 1227, write.message);
      assert.match(write.message, /cannot change this database/);
      const machinery = await refusal(tool.query('show backends'));
      assert.equal(machinery.errno, 1227, machinery.message);
      const two = await refusal(tool.query('select 1; select 2'));
      assert.equal(two.errno, 1235, two.message);
      const begin = await refusal(tool.query('begin'));
      assert.match(begin.message, /Transactions are not available/);
      const autocommit = await refusal(tool.query('set autocommit = 0'));
      assert.equal(autocommit.errno, 1235);
      await tool.query('commit');
      const elsewhere = await refusal(tool.query('use somebody_else'));
      assert.equal(elsewhere.errno, 1049);
    } finally {
      await tool.end();
    }
    const theirs = (await wb.gateway.call(listDataSiloStatements, { query: {} }, as(member))).statements.filter((s) => s.toolCredentialId === made.id);
    assert.ok(theirs.some((s) => s.sql.startsWith('select id, region') && s.status === 'succeeded' && s.rowsReturned === 2), JSON.stringify(theirs));
    assert.ok(theirs.some((s) => s.sql.startsWith('insert into orders') && s.status === 'failed' && s.failureCode === 'data_silo.sql.write_denied'));
    // Kept for the person's history only: a tool's result goes straight back to it.
    const results = (await wb.cell.migrate.query(
      'select count(*)::int as n from siloes.data_silo_statement_results r join siloes.data_silo_statements s on s.id = r.statement_id where s.tool_credential_id = $1', [made.id])).rows[0].n;
    assert.equal(results, 0);
  });

  test('a tool that prepares on the server (ENG-716): values bound through the same checks, kept out of the history', async () => {
    const tool = await connect(made.username, made.password, { database: sales.engineName });
    try {
      const [rows] = await tool.execute('select id, region, amount from orders where region = ? and amount > ? order by id', ['South', 50]);
      assert.deepEqual(rows, [{ id: 2, region: 'South', amount: '99.99' }]);
      // A value is a value: quotes inside it never reach the statement as text.
      const [none] = await tool.execute('select id from orders where region = ?', ["North' or '1'='1"]);
      assert.deepEqual(none, []);
      const [again] = await tool.execute('select id, region, amount from orders where region = ? and amount > ? order by id', ['North', 1]);
      assert.deepEqual(again, [{ id: 1, region: 'North', amount: '12.50' }]);
      // The same checks as any statement: a write the person may not make is refused.
      const write = await refusal(tool.execute('insert into orders values (?, ?, ?)', [3, 'East', 1]));
      assert.equal(write.errno, 1227, write.message);
    } finally {
      await tool.end();
    }
    const theirs = (await wb.gateway.call(listDataSiloStatements, { query: {} }, as(member))).statements.filter((s) => s.toolCredentialId === made.id);
    const prepared = theirs.filter((s) => s.sql.includes('region = ?'));
    assert.ok(prepared.length >= 3, JSON.stringify(theirs.map((s) => s.sql)));
    assert.ok(prepared.every((s) => !s.sql.includes('South') && !s.sql.includes("or '1'")), 'the history keeps the statement as written, never the values');
  });

  test('a revoked sign-in ends at the next statement, and cannot sign in again', async () => {
    const tool = await connect(made.username, made.password);
    try {
      await tool.query('select 1');
      const revoked = await wb.gateway.call(revokeDataSiloToolCredential, { params: { credentialId: made.id } }, as(member));
      assert.equal(revoked.status, 'revoked');
      const next = await refusal(tool.query(`select count(*) from ${sales.engineName}.orders`));
      assert.equal(next.errno, 1045, next.message);
      assert.match(next.message, /revoked/);
    } finally {
      await tool.end().catch(() => undefined);
    }
    const again = await refusal(connect(made.username, made.password));
    assert.equal(again.errno, 1045);
    assert.equal((await events('data_silo_tool_credential_revoked')).length, 1);
  });
});
