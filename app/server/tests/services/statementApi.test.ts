// Cloud warehouses' statement APIs at their edges (protocols/sql/statementApi.protocol.ts; D288): a
// statement still running at the read's wall time is cancelled and the read refused, never
// returned in part; a warehouse's refusal names its meaning; and the manifest rules: a cloud
// warehouse is reached from the cell with a token, read and (D349) written, and a customer's
// database only through the agent. Writes (D349): each record by one guarded statement, its
// values typed as their fields, required to change exactly the row it names.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PreparedRequest } from '../../src/contracts/credential/connectionCredential.contract.ts';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import type { ReadContext } from '../../src/services/connect-runtime/engine.service.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';
import { statementRows } from '../../src/services/connect-runtime/protocols/sql/statementApi.protocol.ts';
import { warehouseWrite } from '../../src/services/connect-runtime/write.service.ts';

const base = {
  schemaVersion: '1', identity: { name: 'w', provider: 'Example', version: '1.0.0' },
  objects: [{ name: 'parts', identifier: ['id'], source: { kind: 'sql', schema: 's', table: 't' }, fields: [{ name: 'id', type: 'integer' }] }],
};
const bearerAuth = { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Token', role: 'token' }] };
const loginAuth = { strategy: 'username_password', fields: [{ name: 'u', kind: 'public', label: 'U', role: 'username' }, { name: 'p', kind: 'secret', label: 'P', role: 'password' }] };

function context(send: (r: PreparedRequest) => { status: number; body: unknown }, ms: number, params: Record<string, string> = {}) {
  const sent: PreparedRequest[] = [];
  const ctx = {
    manifest: manifestSchema.parse({ ...base, transport: { viaAgent: false, baseUrl: 'https://w.example' }, protocol: { kind: 'sql', dialect: 'snowflake' }, auth: bearerAuth }),
    connection: { id: 'c', organisationId: 'o', agentPoolId: null }, params, now: new Date(), deadline: performance.now() + ms,
    signal: new AbortController().signal, maxRows: 100,
    async send(r: PreparedRequest) {
      sent.push(r);
      const out = send(r);
      return { status: out.status, headers: {}, body: JSON.stringify(out.body) };
    },
    async refresh() {}, stats: { pages: 0, sourceRows: 0, typeMismatches: 0, retries: 0 },
  } as unknown as ReadContext;
  return { ctx, sent };
}

describe('a statement API at its edges', () => {
  test('still running at the wall time: cancelled, and refused rather than returned in part', async () => {
    const { ctx, sent } = context(() => ({ status: 202, body: { statementHandle: 'h9' } }), 600);
    await assert.rejects(statementRows(ctx, 'snowflake', { text: 'select 1', values: [] }, 10), { code: 'connect.wall_time' });
    assert.ok(sent.some((r) => r.method === 'POST' && r.path === '/api/v2/statements/h9/cancel'), 'the warehouse is told to stop');
    assert.equal(sent[0]!.headers['x-snowflake-authorization-token-type'], 'PROGRAMMATIC_ACCESS_TOKEN', 'a bearer token is a programmatic access token');
  });

  test('a refusal names its meaning: a missing table, a refused credential, a missing parameter', async () => {
    const missing = context(() => ({ status: 200, body: { statement_id: 's', status: { state: 'FAILED', error: { message: '[TABLE_OR_VIEW_NOT_FOUND] [SQLSTATE: 42P01]' } } } }), 5_000, { warehouse_id: 'w' });
    await assert.rejects(statementRows(missing.ctx, 'databricks', { text: 'select 1', values: [] }, 10), { code: 'source.not_found' });
    const refused = context(() => ({ status: 403, body: { error: { code: 403, errors: [{ reason: 'accessDenied' }] } } }), 5_000, { project: 'p' });
    await assert.rejects(statementRows(refused.ctx, 'bigquery', { text: 'select 1', values: [] }, 10), { code: 'source.auth' });
    await assert.rejects(statementRows(context(() => ({ status: 200, body: {} }), 5_000).ctx, 'databricks', { text: 'select 1', values: [] }, 10),
      { code: 'connection.parameter_missing' });
  });
});

describe('where a SQL connection runs', () => {
  const issues = (transport: object, dialect: string, auth: object, writes = false) => {
    const m = manifestSchema.parse({ ...base, transport, protocol: { kind: 'sql', dialect }, auth,
      objects: writes ? [{ ...base.objects[0], writes: { update: {}, bounds: { maxRows: 10 } } }] : base.objects });
    return protocolIssues(m).map((i) => i.code);
  };
  test('a cloud warehouse from the cell with a token; a database through the agent with its login', () => {
    assert.deepEqual(issues({ viaAgent: false, baseUrl: 'https://acme.example' }, 'snowflake', bearerAuth), []);
    assert.deepEqual(issues({ viaAgent: false, baseUrl: 'https://acme.example' }, 'bigquery', bearerAuth, true), [], 'a warehouse may be written (D349)');
    assert.deepEqual(issues({ viaAgent: true }, 'postgres', loginAuth), []);
    assert.deepEqual(issues({ viaAgent: false, baseUrl: 'https://db.example' }, 'postgres', bearerAuth), ['manifest.sql_via_agent', 'manifest.strategy_unsupported']);
    assert.deepEqual(issues({ viaAgent: true }, 'bigquery', loginAuth), ['manifest.sql_statement_api', 'manifest.strategy_unsupported']);
    assert.deepEqual(issues({ viaAgent: false, baseUrl: 'https://acme.example' }, 'databricks', loginAuth), ['manifest.strategy_unsupported']);
  });
  test('a signed token states how it is used, and a key-pair needs its private key', () => {
    const jwt = (extra: object) => manifestSchema.safeParse({ ...base, transport: { viaAgent: false, baseUrl: 'https://acme.example' }, protocol: { kind: 'sql', dialect: 'snowflake' },
      auth: { strategy: 'jwt_bearer', fields: [{ name: 'k', kind: 'secret', label: 'K', role: 'private_key' }], ...extra } }).success;
    assert.ok(jwt({ jwt: { use: 'assertion', claims: { cel: '{"iss": "a"}' } } }));
    assert.ok(!jwt({}), 'jwt settings with the strategy');
    assert.ok(!jwt({ jwt: { use: 'grant', claims: { cel: '{"iss": "a"}' } } }), 'a grant needs its token endpoint');
    assert.ok(jwt({ jwt: { use: 'grant', claims: { cel: '{"iss": "a"}' } }, endpoints: { token: 'https://oauth.example/token' } }));
  });
});

describe('a cloud warehouse written (D349)', () => {
  const object = {
    name: 'parts', identifier: ['id'], source: { kind: 'sql', schema: 's', table: 't' },
    fields: [{ name: 'id', type: 'integer' }, { name: 'qty', type: 'integer' }, { name: 'due', type: 'date' }, { name: 'notes', type: 'json' }],
    writes: { create: {}, update: {}, delete: {}, bounds: { maxRows: 10 } },
  };
  const writeContext = (dialect: string, answer: (r: PreparedRequest) => { status: number; body: unknown }, params: Record<string, string>) => {
    const made = context(answer, 5_000, params);
    (made.ctx as { manifest: unknown }).manifest = manifestSchema.parse({
      ...base, objects: [object], transport: { viaAgent: false, baseUrl: 'https://w.example' }, protocol: { kind: 'sql', dialect }, auth: bearerAuth,
    });
    return made;
  };
  const parsedObject = () => manifestSchema.parse({ ...base, objects: [object], transport: { viaAgent: false, baseUrl: 'https://w.example' }, protocol: { kind: 'sql', dialect: 'snowflake' }, auth: bearerAuth }).objects[0]!;
  const update = { key: 'u', operation: 'update_partial' as const, identifier: '7', values: { qty: 4, due: '2026-12-01' }, prior: { qty: 3, due: '2026-11-30' } };

  test('Snowflake: one guarded statement, positional bindings typed as their fields, the rows it changed from its stats', async () => {
    const { ctx, sent } = writeContext('snowflake', () => ({ status: 200, body: { stats: { numRowsUpdated: 1 }, resultSetMetaData: { rowType: [] }, data: [] } }), {});
    const [result] = await warehouseWrite(ctx, parsedObject(), 'id', 'snowflake', [update]);
    assert.deepEqual([result!.outcome, result!.identifier], ['applied', '7']);
    const body = sent[0]!.body as { statement: string; bindings: Record<string, { type: string; value: string | null }> };
    assert.equal(body.statement, 'update "s"."t" set "qty" = ?, "due" = ? where "id" = ? and "qty" is not distinct from ? and "due" is not distinct from ?');
    assert.deepEqual(Object.values(body.bindings).map((b) => [b.type, b.value]), [['FIXED', '4'], ['TEXT', '2026-12-01'], ['FIXED', '7'], ['FIXED', '3'], ['TEXT', '2026-11-30']]);
  });

  test('a record changed since it was read matches nothing: a conflict, and the next record is still written', async () => {
    let n = 0;
    const { ctx } = writeContext('snowflake', () => ({ status: 200, body: { stats: { numRowsUpdated: n++ === 0 ? 0 : 1 } } }), {});
    const results = await warehouseWrite(ctx, parsedObject(), 'id', 'snowflake', [update, { ...update, key: 'v', identifier: '8' }]);
    assert.deepEqual(results.map((r) => [r.outcome, r.error?.code ?? null]), [['failed', 'write.prior_changed'], ['applied', null]]);
  });

  test('Databricks: named parameters typed DATE and BIGINT; num_affected_rows', async () => {
    const { ctx, sent } = writeContext('databricks', () => ({ status: 200, body: {
      statement_id: 's', status: { state: 'SUCCEEDED' }, manifest: { schema: { columns: [{ name: 'num_affected_rows', type_name: 'BIGINT' }] } },
      result: { data_array: [['1']] },
    } }), { warehouse_id: 'w1' });
    const [result] = await warehouseWrite(ctx, parsedObject(), 'id', 'databricks', [update]);
    assert.equal(result!.outcome, 'applied');
    const body = sent[0]!.body as { statement: string; parameters: { name: string; type: string; value?: string }[] };
    assert.match(body.statement, /^update `s`\.`t` set `qty` = :p1, `due` = :p2 where `id` = :p3 and `qty` is not distinct from :p4/);
    assert.deepEqual(body.parameters.map((p) => p.type), ['BIGINT', 'DATE', 'BIGINT', 'BIGINT', 'DATE']);
  });

  test('BigQuery: named parameters typed INT64 and DATE; numDmlAffectedRows; a create names its identifier', async () => {
    const { ctx, sent } = writeContext('bigquery', () => ({ status: 200, body: { jobComplete: true, jobReference: { jobId: 'j' }, numDmlAffectedRows: '1' } }), { project: 'p' });
    const [result] = await warehouseWrite(ctx, parsedObject(), 'id', 'bigquery', [update]);
    assert.equal(result!.outcome, 'applied');
    const body = sent[0]!.body as { query: string; queryParameters: { parameterType: { type: string } }[] };
    assert.match(body.query, /^update `s`\.`t` set `qty` = @p1, `due` = @p2 where `id` = @p3/);
    assert.deepEqual(body.queryParameters.map((p) => p.parameterType.type), ['INT64', 'DATE', 'INT64', 'INT64', 'DATE']);
    const created = await warehouseWrite(ctx, parsedObject(), 'id', 'bigquery', [{ key: 'c', operation: 'create', values: { id: 9, qty: 1 }, prior: null }]);
    assert.deepEqual([created[0]!.outcome, created[0]!.identifier], ['applied', '9']);
  });

  test('refused, record by record, without a word sent: a JSON field, a create with no identifier', async () => {
    const { ctx, sent } = writeContext('bigquery', () => ({ status: 200, body: { jobComplete: true, numDmlAffectedRows: '1' } }), { project: 'p' });
    const results = await warehouseWrite(ctx, parsedObject(), 'id', 'bigquery', [
      { key: 'j', operation: 'update_partial', identifier: '7', values: { notes: { a: 1 } }, prior: null },
      { key: 'c', operation: 'create', values: { qty: 1 }, prior: null },
    ]);
    assert.deepEqual(results.map((r) => r.error?.code), ['write.warehouse_type_unsupported', 'write.identifier_required']);
    assert.equal(sent.length, 0);
  });
});
