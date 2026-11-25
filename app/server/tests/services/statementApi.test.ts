// Cloud warehouses' statement APIs at their edges (protocols/sql/statementApi.protocol.ts; D288): a
// statement still running at the read's wall time is cancelled and the read refused, never
// returned in part; a warehouse's refusal names its meaning; and the manifest rules: a cloud
// warehouse is reached from the cell with a token, read and never written, and a customer's
// database only through the agent.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PreparedRequest } from '../../src/contracts/credential/connectionCredential.contract.ts';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import type { ReadContext } from '../../src/services/connect-runtime/engine.service.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';
import { statementRows } from '../../src/services/connect-runtime/protocols/sql/statementApi.protocol.ts';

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
      objects: writes ? [{ ...base.objects[0], writes: { update: { mode: 'patch' } } }] : base.objects });
    return protocolIssues(m).map((i) => i.code);
  };
  test('a cloud warehouse from the cell with a token; a database through the agent with its login', () => {
    assert.deepEqual(issues({ viaAgent: false, baseUrl: 'https://acme.example' }, 'snowflake', bearerAuth), []);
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
