// A customer's own database, connected from the app (ENG-768, from the new-engineer walk of 27 Dec 2026). The
// organisation is on a self-serve plan, which builds no connectors of its own (D76) and connects only listed ones: a
// database is still connected, its connector made from what the database declares, through the Silo Agent (played here
// over mutual TLS by a fake agent that answers the information_schema reads). The login is kept by the cell and sealed
// to the agent with the host, port and database. Read again, the tables make another version; a table with no primary
// key is left out and said; the route opens no other door.

import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createAgentPool, issueAgentEnrolmentToken } from '../../src/contracts/connect-registry/agent.contract.ts';
import { getConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion, getConnector, getConnectorSetup, getManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { connectDatabase, readDatabaseTables } from '../../src/contracts/connector-builder/database.contract.ts';
import { AGENT_CREDENTIAL_INFO } from '../../src/contracts/credential/connectionCredential.contract.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createConnectorBuilderService } from '../../src/routes/connector-builder/index.route.ts';
import { service as evaluatorService } from '../../src/routes/expression-evaluator/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as inferenceService } from '../../src/routes/schema-inference/index.route.ts';
import { nextRelease, tablesOf } from '../../src/services/connector-builder/database.service.ts';
import { canonicalJsonBytes } from '../../src/utils/canonicalJson.util.ts';
import { hpkeOpen } from '../../src/utils/hpke.util.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { startFakeAgent, testAgentCa, testAgentKey, testEndpointTls, type FakeAgent, type FakeWork } from './agent.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const HOSTNAME = `agent.${CELL_ID}.silohq.io`;

let cell: ConnectCell;
let root: Signed;
let dir: string;
let port = 0;
let serverCert = '';
let pool: string;
let fake: FakeAgent;
let sealing: KeyObject;
let agentId: string;
const works: FakeWork[] = [];

/** The database's own catalogue, as the agent would read it: two tables with keys and a link, and one with no key. */
const CATALOGUE: Record<string, Record<string, unknown>[]> = {
  columns: [
    { table_schema: 'sales', table_name: 'customers', column_name: 'id', ordinal_position: 1, is_nullable: 'NO', data_type: 'integer' },
    { table_schema: 'sales', table_name: 'customers', column_name: 'name', ordinal_position: 2, is_nullable: 'YES', data_type: 'text' },
    { table_schema: 'sales', table_name: 'orders', column_name: 'id', ordinal_position: 1, is_nullable: 'NO', data_type: 'integer' },
    { table_schema: 'sales', table_name: 'orders', column_name: 'customer_id', ordinal_position: 2, is_nullable: 'NO', data_type: 'integer' },
    { table_schema: 'sales', table_name: 'orders', column_name: 'placed_on', ordinal_position: 3, is_nullable: 'YES', data_type: 'date' },
    { table_schema: 'sales', table_name: 'audit_log', column_name: 'happened', ordinal_position: 1, is_nullable: 'YES', data_type: 'timestamp' },
  ],
  table_constraints: [
    { constraint_schema: 'sales', constraint_name: 'customers_pkey', table_schema: 'sales', table_name: 'customers', constraint_type: 'PRIMARY KEY' },
    { constraint_schema: 'sales', constraint_name: 'orders_pkey', table_schema: 'sales', table_name: 'orders', constraint_type: 'PRIMARY KEY' },
    { constraint_schema: 'sales', constraint_name: 'orders_customer_fkey', table_schema: 'sales', table_name: 'orders', constraint_type: 'FOREIGN KEY' },
  ],
  key_column_usage: [
    { constraint_schema: 'sales', constraint_name: 'customers_pkey', table_schema: 'sales', table_name: 'customers', column_name: 'id', ordinal_position: 1 },
    { constraint_schema: 'sales', constraint_name: 'orders_pkey', table_schema: 'sales', table_name: 'orders', column_name: 'id', ordinal_position: 1 },
    { constraint_schema: 'sales', constraint_name: 'orders_customer_fkey', table_schema: 'sales', table_name: 'orders', column_name: 'customer_id', ordinal_position: 1 },
  ],
  referential_constraints: [
    { constraint_schema: 'sales', constraint_name: 'orders_customer_fkey', unique_constraint_schema: 'sales', unique_constraint_name: 'customers_pkey' },
  ],
};

async function enrol(poolId: string): Promise<{ agentId: string; cert: string; key: string; sealing: KeyObject }> {
  const { token } = await cell.client('gateway').call(issueAgentEnrolmentToken, { params: { poolId } }, cell.as(root));
  const key = await testAgentKey();
  const pair = generateKeyPairSync('x25519');
  const text = JSON.stringify({
    token, csr: key.csr, name: 'db-host', hostname: 'db-host.local', platform: 'linux_x86_64', version: '1.0.0',
    sealingKey: Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'),
  });
  const res = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: '/v1/enrol', method: 'POST', servername: HOSTNAME, ca: serverCert, minVersion: 'TLSv1.3',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
    }, (r) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> }));
    });
    req.on('error', reject);
    req.end(text);
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { agentId: res.body['agentId'] as string, cert: res.body['certificate'] as string, key: key.keyPem, sealing: pair.privateKey };
}

const gateway = () => cell.client('gateway');
const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
const body = { name: 'Orders database', engine: 'postgres' as const, host: 'db.corp.example', port: 5432, database: 'erp', sslmode: 'require' as const };

before(async () => {
  cell = await createConnectCell();
  root = await cell.signIn('root@acme.example');
  dir = await mkdtemp(path.join(tmpdir(), 'silo-database-connect-'));
  const ca = await testAgentCa();
  const tls = await testEndpointTls(HOSTNAME);
  serverCert = tls.cert;
  await writeFile(path.join(dir, 'ca.pem'), ca.certificatePem);
  await writeFile(path.join(dir, 'endpoint.pem'), tls.cert);
  await cell.start(createConnectRuntimeService({ onAgentEndpoint: (p) => { port = p; }, agentHeartbeatMs: 150 }), 'connect-runtime', 'test_app', {
    AGENT_ENDPOINT_PORT: '0', AGENT_ENDPOINT_TLS_CERT_FILE: path.join(dir, 'endpoint.pem'), AGENT_ENDPOINT_TLS_KEY: tls.key,
    AGENT_CA_CERT_FILE: path.join(dir, 'ca.pem'), AGENT_CA_KEY: ca.keyPem,
  });
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(evaluatorService, 'expression-evaluator', 'test_app');
  await cell.start(inferenceService, 'schema-inference', 'test_app');
  await cell.start(createConnectorBuilderService(), 'connector-builder', 'test_app');
  // A self-serve plan: no connector builder of its own, and only listed connectors (D76).
  await cell.migrate.query('update billing.entitlements set effective_to = now() where organisation_id = $1 and effective_to is null', [cell.org]);
  await inTx(cell.app, { orgId: cell.org }, async () => {
    const subscription = uuidv7();
    await cell.app.query(
      `insert into billing.subscriptions (id, organisation_id, plan, seat_count, term, stripe_customer_id, stripe_subscription_id,
         current_period_start, current_period_end, status)
       values ($1, $2, 'business', 10, 'annual', 'cus_d', $3, now() - interval '1 day', now() + interval '29 days', 'active')`,
      [subscription, cell.org, `sub_${uuidv7().slice(-12)}`]);
    await cell.app.query(
      `insert into billing.entitlements (id, organisation_id, seats, tokens_per_seat_period, simulations_per_seat_period, daily_token_limit,
         storage_included_bytes, capabilities, source, subscription_id, effective_from)
       values ($1, $2, 10, 1000, 5, 40, 0, '{sso}', 'subscription', $3, now())`, [uuidv7(), cell.org, subscription]);
  });
  pool = (await gateway().call(createAgentPool, { body: { name: 'Plant', environment: 'production' } }, cell.as(root))).id;
  const enrolled = await enrol(pool);
  agentId = enrolled.agentId;
  sealing = enrolled.sealing;
  fake = startFakeAgent({ port, serverCert, servername: HOSTNAME, beatMs: 150, identity: enrolled, version: '1.0.0', activeCalls: 0 });
  fake.answer = (work) => {
    if (work.kind === 'ping') return [{ type: 'pong', version: '1.0.0' }];
    if (work.kind !== 'sql.read') return undefined;
    works.push(work);
    const text = String((work.payload['statement'] as { text: string }).text);
    const view = Object.keys(CATALOGUE).find((v) => text.includes(`"${v}"`));
    const rows = view === undefined ? [] : CATALOGUE[view]!;
    return [{ type: 'rows', rows }, { type: 'done', rowCount: rows.length, truncated: false }];
  };
  await new Promise((resolve) => setTimeout(resolve, 400));
});

after(async () => {
  fake?.close();
  await cell?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('a database, connected from its own tables (ENG-768)', () => {
  let connectionId: string;
  let connectorId: string;

  test('on a self-serve plan, which builds no connector of its own: a connection through the agent, holding where the database is', async () => {
    await assert.rejects(gateway().call(createConnector, { body: { slug: `v-${uuidv7().slice(-10)}`, name: 'By hand', provider: 'X', sourceRoute: 'visual' } }, keyed()),
      { code: 'plan.builder_not_included' }, 'the build routes stay Enterprise (D76)');
    await assert.rejects(gateway().call(connectDatabase, { body: { ...body, engine: 'bigquery', agentPoolId: pool } }, keyed()), { code: 'build.database_engine_unknown' },
      'a warehouse is not connected through the agent');
    const key = uuidv7();
    const made = await gateway().call(connectDatabase, { body: { ...body, agentPoolId: pool } }, { ...cell.as(root), idempotencyKey: key });
    ({ connectionId, connectorId } = made);
    assert.deepEqual(await gateway().call(connectDatabase, { body: { ...body, agentPoolId: pool } }, { ...cell.as(root), idempotencyKey: key }), made, 'a retry answers with what it made');
    const connector = await gateway().call(getConnector, { params: { connectorId } }, cell.as(root));
    assert.deepEqual([connector.sourceRoute, connector.trustTier, connector.provider], ['database', 'private', 'PostgreSQL']);
    const connection = await gateway().call(getConnection, { params: { connectionId } }, cell.as(root));
    assert.deepEqual([connection.status, connection.agentPoolId, connection.credentialCustody], ['draft', pool, 'cell']);
    assert.deepEqual(connection.parameters, { host: 'db.corp.example', port: '5432', database: 'erp', sslmode: 'require' });
    const setup = await gateway().call(getConnectorSetup, { params: { connectorId }, query: { manifestId: connection.manifestId } }, cell.as(root));
    assert.deepEqual([setup.sourceRoute, setup.version, setup.protocol, setup.viaAgent], ['database', '0.1.0', 'sql', true]);
    assert.deepEqual(setup.params.map((p) => p.name), ['host', 'port', 'database', 'sslmode'], 'the settings the agent opens it with, shown though no expression reads them');
    assert.ok(setup.objects.some((o) => o.name === 'catalogue_columns'), 'its first version reads the database\'s own catalogue');
  });

  test('its tables are read as the login given, sealed to the agent with the host, port and database; one with no key is left out and said', async () => {
    await assert.rejects(gateway().call(readDatabaseTables, { params: { connectionId }, body: {} }, cell.as(root)),
      (e: { code?: string; details?: { reason?: string } }) => e.code === 'build.database_unread', 'no login yet');
    await gateway().call(setConnectionSecrets, { params: { connectionId }, body: { values: { username: 'silo_reader', password: 'read-only' } } }, cell.as(root));
    works.length = 0;
    const read = await gateway().call(readDatabaseTables, { params: { connectionId }, body: {} }, cell.as(root));
    assert.deepEqual([read.tables, read.links, read.schemas, read.version], [2, 1, ['sales'], '1.0.0']);
    assert.deepEqual(read.leftOut, [{ table: 'sales.audit_log', why: 'no_key' }]);
    assert.equal(works.length, 4, 'the four catalogue views, through the agent');
    const work = works[0]!;
    const credential = work.payload['credential'] as { sealed: string };
    const info = Buffer.concat([Buffer.from(`${AGENT_CREDENTIAL_INFO}\u0000`), canonicalJsonBytes({ agentId, connectionId, organisationId: cell.org, workId: work.id })]);
    const opened = JSON.parse(hpkeOpen(sealing, info, Buffer.from(credential.sealed, 'base64')).toString()) as Record<string, unknown>;
    assert.deepEqual([opened['username'], opened['password'], opened['params']], ['silo_reader', 'read-only', { host: 'db.corp.example', port: '5432', database: 'erp', sslmode: 'require' }]);

    const connection = await gateway().call(getConnection, { params: { connectionId } }, cell.as(root));
    assert.equal(connection.manifestId, read.manifestId, 'the connection moved to the version made from its tables');
    const version = await gateway().call(getManifestVersion, { params: { connectorId, versionId: read.manifestId } }, cell.as(root));
    const objects = (version.document as { objects: { name: string; identifier: string[]; source: unknown; relationships: unknown[]; fields: { name: string; column?: string }[] }[] }).objects;
    assert.deepEqual(objects.map((o) => [o.name, o.identifier, o.source]), [
      ['customers', ['id'], { kind: 'sql', schema: 'sales', table: 'customers' }], ['orders', ['id'], { kind: 'sql', schema: 'sales', table: 'orders' }],
    ]);
    assert.deepEqual(objects[1]!.relationships, [{ field: 'customer_id', targetObject: 'customers', targetField: 'id', kind: 'foreign_key' }]);
    assert.deepEqual(objects[1]!.fields.map((f) => [f.name, f.column]), [['id', 'id'], ['customer_id', 'customer_id'], ['placed_on', 'placed_on']]);
  });

  test('read again while it is set up: another version; its route opens no other door', async () => {
    const again = await gateway().call(readDatabaseTables, { params: { connectionId }, body: {} }, cell.as(root));
    assert.match(again.version, /^1\.[1-9]\d*\.0$/);
    assert.equal((await gateway().call(getConnection, { params: { connectionId } }, cell.as(root))).manifestId, again.manifestId, 'moved to it');
    await assert.rejects(gateway().call(createManifestVersion, { params: { connectorId }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'Not a database', provider: 'X', version: '9.0.0' }, transport: { viaAgent: false, baseUrl: 'https://api.example.com' },
      protocol: { kind: 'rest' }, params: [], auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [{ name: 'things', identifier: ['id'], fields: [{ name: 'id', type: 'string', nullable: false }],
        source: { kind: 'rest', request: { method: 'GET', path: '/things', query: {} }, records: { jsonata: 'results' } } }],
    }) } }, keyed()), { code: 'connector.database_sql_only' });
  });
});

describe('the connector from what the database declares (ENG-768, pure)', () => {
  test('releases, never drafts: 0.1.0, then 1.0.0, then 1.1.0', () => {
    assert.equal(nextRelease([]), '0.1.0');
    assert.equal(nextRelease(['0.1.0']), '1.0.0');
    assert.equal(nextRelease(['0.1.0', '1.0.0', '1.1.0']), '1.2.0');
  });

  test('a link only to a table kept; a table with no columns or no key left out', () => {
    const field = (name: string) => ({ name, path: name, type: 'string' as const, nullable: true, format: null, confidence: 1, evidence: { sampled: 0, present: 0, nulls: 0, distinct: 0, types: {} } });
    const out = tablesOf([
      { name: 'orders', object: 'catalogue_columns', recordsPath: null, table: { schema: 'sales', table: 'orders' }, sampled: 0, paging: [], declared: [], typeMismatches: 0,
        identifier: { fields: ['id'], confidence: 1, evidence: { unique: 0, nonNull: 0 } }, fields: [field('id'), field('note_id')],
        relationships: [{ field: 'note_id', targetObject: 'notes', targetField: 'id', kind: 'foreign_key', confidence: 1, evidence: { declared: true, checked: 0, matched: 0 } }] },
      { name: 'notes', object: 'catalogue_columns', recordsPath: null, table: { schema: 'sales', table: 'notes' }, sampled: 0, paging: [], declared: [], typeMismatches: 0,
        identifier: null, fields: [field('id')], relationships: [] },
    ] as never);
    assert.deepEqual(out.leftOut, [{ table: 'sales.notes', why: 'no_key' }]);
    assert.deepEqual(out.objects.map((o) => o['relationships']), [[]], 'no link to a table left out');
  });

  test('a table keyed by several columns is identified by all of them, never its first alone (ENG-783)', () => {
    const field = (name: string) => ({ name, path: name, type: 'string' as const, nullable: false, format: null, confidence: 1, evidence: { sampled: 0, present: 0, nulls: 0, distinct: 0, types: {} } });
    const out = tablesOf([{ name: 'visit_part', object: 'catalogue_columns', recordsPath: null, table: { schema: 'fieldops', table: 'visit_part' }, sampled: 0, paging: [], declared: [],
      typeMismatches: 0, identifier: { fields: ['visit_ref', 'part_no'], confidence: 1, evidence: { unique: 0, nonNull: 0 } }, fields: [field('visit_ref'), field('part_no'), field('row_key')], relationships: [] }] as never);
    const o = out.objects[0]!;
    assert.deepEqual(o['identifier'], ['row_key_2'], 'named apart from a column of that name');
    assert.deepEqual((o['fields'] as { name: string; key?: string[] }[]).find((f) => f.name === 'row_key_2')?.key, ['visit_ref', 'part_no']);
  });

  test('the database\'s own catalogue is neither kept nor said as left out (ENG-783)', () => {
    const field = (name: string) => ({ name, path: name, type: 'string' as const, nullable: true, format: null, confidence: 1, evidence: { sampled: 0, present: 0, nulls: 0, distinct: 0, types: {} } });
    const table = (schema: string, name: string, keyed: boolean) => ({ name: `${schema}_${name}`, object: 'catalogue_columns', recordsPath: null, table: { schema, table: name }, sampled: 0, paging: [],
      declared: [], typeMismatches: 0, identifier: keyed ? { fields: ['id'], confidence: 1, evidence: { unique: 0, nonNull: 0 } } : null, fields: [field('id')], relationships: [] });
    const out = tablesOf([table('public', 'orders', true), table('pg_catalog', 'pg_class', false), table('INFORMATION_SCHEMA', 'tables', false)] as never,
      ['pg_catalog', 'information_schema']);
    assert.deepEqual(out.objects.map((o) => o['label']), ['orders']);
    assert.deepEqual(out.leftOut, []);
    assert.deepEqual(out.schemas, ['public']);
  });
});
