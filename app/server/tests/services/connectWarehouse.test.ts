// Cloud warehouses end to end (spec 14.4, 14.5; D288): Snowflake, Databricks and BigQuery read
// from the cell over their statement APIs, through the real credential service, which places
// each connection's own credentials: a key-pair token it signs for each request (Snowflake), a
// personal access token (Databricks), and a signed assertion it exchanges at the token endpoint
// for an access token it keeps (BigQuery; RFC 7523). A local server stands in for each API and
// checks every signature with the public key; the generated statement's values travel as the
// API's parameters, never in its text; long statements are polled and every page read; dates,
// times and booleans come back as their fields' types.

import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import type { PlanStepInput } from '../../src/contracts/connect/step.contract.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createOAuthService } from '../../src/routes/oauth/index.route.ts';
import { service as evaluatorService } from '../../src/routes/expression-evaluator/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { spkiSha256 } from '../../src/utils/jwt.util.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

let cell: ConnectCell;
let root: Signed;
let server: Server;
let baseUrl = '';
const seen: { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: any }[] = [];
const snowflakeKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'pem' }).toString();
let tokensIssued = 0;

/** A compact JWT's claims, its RS256 signature checked with the public key; undefined when it does not verify. */
function verified(token: string, key: KeyObject): Record<string, any> | undefined {
  const [header, claims, signature] = token.split('.');
  if (!header || !claims || !signature || JSON.parse(Buffer.from(header, 'base64url').toString()).alg !== 'RS256') return undefined;
  return verify('sha256', Buffer.from(`${header}.${claims}`), key, Buffer.from(signature, 'base64url'))
    ? JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, any> : undefined;
}

const bearer = (headers: IncomingHttpHeaders) => (headers.authorization ?? '').replace(/^Bearer /, '');

before(async () => {
  let handles = 0;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const text = Buffer.concat(chunks).toString('utf8');
      const body = req.headers['content-type']?.includes('json') && text !== '' ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
      seen.push({ method: req.method!, path: url.pathname, query: url.searchParams, headers: req.headers, body });
      const send = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };

      // Snowflake's SQL API: a key-pair token, checked as Snowflake checks it.
      if (url.pathname.startsWith('/api/v2/statements')) {
        const claims = verified(bearer(req.headers), createPublicKey(snowflakeKey.privateKey));
        const fingerprint = `SHA256:${spkiSha256(snowflakeKey.privateKey)}`;
        if (claims === undefined || claims['iss'] !== `ACME.SILO_READER.${fingerprint}` || claims['sub'] !== 'ACME.SILO_READER'
          || req.headers['x-snowflake-authorization-token-type'] !== 'KEYPAIR_JWT') {
          return send(401, { code: '390144', message: 'JWT token is invalid.' });
        }
        if (req.method === 'POST') {
          if (String(body.statement).includes('NOWHERE')) return send(422, { code: '002003', sqlState: '42S02', message: 'Object does not exist' });
          return send(202, { code: '333334', statementHandle: `h${++handles}` });
        }
        const rowType = [{ name: 'id', type: 'fixed' }, { name: 'region', type: 'text' }, { name: 'placed', type: 'timestamp_ntz' },
          { name: 'placed_on', type: 'date' }, { name: 'serviceable', type: 'boolean' }];
        if (url.searchParams.get('partition') === '1') return send(200, { data: [['3', 'north', '1764000000.500000000', '20417', 'false']] });
        return send(200, {
          resultSetMetaData: { rowType, partitionInfo: [{ rowCount: 2 }, { rowCount: 1 }] },
          data: [['1', 'north', '1763900000.000000000', '20416', 'true'], ['2', 'north', '1763950000.250000000', '20416', 'true']],
        });
      }

      // Databricks's statement execution API: a personal access token.
      if (url.pathname.startsWith('/api/2.0/sql/statements')) {
        if (req.headers.authorization !== 'Bearer dapi_test') return send(401, { error_code: 'UNAUTHENTICATED', message: 'invalid token' });
        if (req.method === 'POST') return send(200, { statement_id: 's1', status: { state: 'PENDING' } });
        if (url.pathname.endsWith('/result/chunks/1')) return send(200, { data_array: [['12', 'Gearbox seal', 'false', '2026-11-20T09:30:00.000Z']] });
        return send(200, {
          statement_id: 's1', status: { state: 'SUCCEEDED' },
          manifest: { schema: { columns: [{ name: 'id', type_name: 'BIGINT' }, { name: 'part', type_name: 'STRING' }, { name: 'obsolete', type_name: 'BOOLEAN' },
            { name: 'checked', type_name: 'TIMESTAMP' }] }, total_chunk_count: 2 },
          result: { data_array: [['10', 'Hydraulic pump', 'true', '2026-11-19T08:00:00.000Z'], ['11', 'Track link', 'false', null]], next_chunk_index: 1 },
        });
      }

      // Google's token endpoint: a service account's signed assertion, exchanged (RFC 7523).
      if (url.pathname === '/token') {
        const claims = verified(String(body.assertion ?? ''), createPublicKey(googleKey.privateKey));
        if (body.grant_type !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || claims === undefined || claims['iss'] !== 'silo-reader@defence-proj.iam.gserviceaccount.com'
          || claims['aud'] !== `${baseUrl}/token` || claims['scope'] !== 'https://www.googleapis.com/auth/bigquery.readonly') {
          return send(400, { error: 'invalid_grant' });
        }
        tokensIssued += 1;
        return send(200, { access_token: 'ya29.access', token_type: 'Bearer', expires_in: 3600 });
      }

      // BigQuery's jobs.query: the access token the assertion was exchanged for.
      if (url.pathname.startsWith('/bigquery/v2/projects/defence-proj/queries')) {
        if (req.headers.authorization !== 'Bearer ya29.access') return send(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } });
        const schema = { fields: [{ name: 'site', type: 'STRING' }, { name: 'depends_on', type: 'STRING', mode: 'REPEATED' }, { name: 'checked', type: 'TIMESTAMP' }] };
        if (req.method === 'POST') {
          if (String(body.query).includes('nowhere')) return send(404, { error: { code: 404, message: 'Not found: Table', errors: [{ reason: 'notFound' }] } });
          return send(200, { jobComplete: false, jobReference: { projectId: 'defence-proj', jobId: 'j1', location: 'europe-west2' } });
        }
        if (url.searchParams.get('pageToken') === 't2') return send(200, { jobComplete: true, schema, rows: [{ f: [{ v: 'Depot C' }, { v: [] }, { v: null }] }] });
        return send(200, {
          jobComplete: true, schema, pageToken: 't2',
          rows: [{ f: [{ v: 'Depot A' }, { v: [{ v: 'Power' }, { v: 'Water' }] }, { v: '1763913600000000' }] }, { f: [{ v: 'Depot B' }, { v: [{ v: 'Power' }] }, { v: '1763917200000000' }] }],
        });
      }
      return send(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  cell = await createConnectCell();
  // The OAuth engine renews an exchanged token; started first, so connect-runtime knows where it is.
  await cell.start(createOAuthService({ sweepMs: 60_000 }), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'https://cell.example/oauth/callback' });
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(evaluatorService, 'expression-evaluator', 'test_app');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  server?.close();
});

async function connected(document: object, parameters: Record<string, string>, values: Record<string, string>): Promise<string> {
  const gateway = cell.client('gateway');
  const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const connector = await gateway.call(createConnector, { body: { slug: `w-${uuidv7().slice(-12)}`, name: 'Warehouse', provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc(document) } }, keyed());
  let connection = await gateway.call(createConnection, {
    body: { connectorId: connector.id, name: 'Warehouse', owningScopeId: cell.scopes['engineering']!, parameters },
  }, keyed());
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return connection.id;
}

const read = (connectionId: string, step: PlanStepInput) => cell.client('executor').call(readObject, { body: { connectionId, reason: 'query', step } }, cell.as(root));
const last = (prefix: string, method = 'POST') => seen.filter((s) => s.path.startsWith(prefix) && s.method === method).at(-1)!;
const manifest = (dialect: string, auth: object, params: string[], object: object) => ({
  schemaVersion: '1', identity: { name: `${dialect} warehouse`, provider: 'Example', version: '1.0.0' },
  transport: { viaAgent: false, baseUrl }, protocol: { kind: 'sql', dialect },
  params: params.map((name) => ({ name, label: name, required: false })), auth, objects: [object],
});

describe('cloud warehouses over their statement APIs (spec 14.4)', () => {
  test('Snowflake: a key-pair token signed for each request; positional bindings; polled; every partition; dates, times and flags as their types', async () => {
    const id = await connected(manifest('snowflake', {
      strategy: 'jwt_bearer',
      fields: [{ name: 'account', kind: 'public', label: 'Account' }, { name: 'user', kind: 'public', label: 'User', role: 'username' },
        { name: 'private_key', kind: 'secret', label: 'Private key', role: 'private_key' }],
      jwt: { use: 'assertion', claims: { cel: '{"iss": public.account + "." + public.user + ".SHA256:" + key.spki_sha256, "sub": public.account + "." + public.user, "iat": issued, "exp": expires}' } },
    }, ['warehouse', 'database', 'role'], {
      name: 'vehicles', identifier: ['id'], source: { kind: 'sql', schema: 'FLEET', table: 'VEHICLES' },
      fields: [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string' }, { name: 'placed', type: 'date-time' }, { name: 'placed_on', type: 'date' }, { name: 'serviceable', type: 'boolean' }],
      pushdown: { filters: [{ field: 'region', ops: ['eq'] }] },
    }), { warehouse: 'READ_WH', database: 'FLEET_DB' }, { account: 'ACME', user: 'SILO_READER', private_key: pem(snowflakeKey.privateKey) });
    const out = await read(id, { object: 'vehicles', fields: ['id', 'region', 'placed', 'placed_on', 'serviceable'], filters: [{ field: 'region', op: 'eq', value: 'north' }] });
    assert.deepEqual(out.rows, [
      { id: 1, region: 'north', placed: '2025-11-23T12:13:20.000Z', placed_on: '2025-11-24', serviceable: true },
      { id: 2, region: 'north', placed: '2025-11-24T02:06:40.250Z', placed_on: '2025-11-24', serviceable: true },
      { id: 3, region: 'north', placed: '2025-11-24T16:00:00.500Z', placed_on: '2025-11-25', serviceable: false },
    ]);
    const posted = last('/api/v2/statements');
    assert.match(posted.body.statement, /from "FLEET"\."VEHICLES" where "region" = \?/);
    assert.ok(!posted.body.statement.includes('north'), 'the value is bound, never in the text');
    assert.deepEqual(posted.body.bindings['1'], { type: 'TEXT', value: 'north' });
    assert.deepEqual([posted.body.warehouse, posted.body.database, posted.body.role], ['READ_WH', 'FLEET_DB', undefined]);
    assert.ok(posted.query.get('requestId'), 'a retried submission is the same statement');
    assert.ok(seen.some((s) => s.path === '/api/v2/statements/h1' && s.query.get('partition') === '1'), 'the second partition read');

    // A table the warehouse does not have: its SQLSTATE, classified.
    const missing = await connected(manifest('snowflake', {
      strategy: 'jwt_bearer',
      fields: [{ name: 'account', kind: 'public', label: 'Account' }, { name: 'user', kind: 'public', label: 'User', role: 'username' },
        { name: 'private_key', kind: 'secret', label: 'Private key', role: 'private_key' }],
      jwt: { use: 'assertion', claims: { cel: '{"iss": public.account + "." + public.user + ".SHA256:" + key.spki_sha256, "sub": public.account + "." + public.user, "iat": issued, "exp": expires}' } },
    }, [], { name: 'gone', identifier: ['id'], source: { kind: 'sql', schema: 'FLEET', table: 'NOWHERE' }, fields: [{ name: 'id', type: 'integer' }] }),
    {}, { account: 'ACME', user: 'SILO_READER', private_key: pem(snowflakeKey.privateKey) });
    await assert.rejects(read(missing, { object: 'gone', fields: ['id'] }), { code: 'source.not_found' });
  });

  test('Databricks: a personal access token; named parameters; polled; every chunk', async () => {
    const id = await connected(manifest('databricks', {
      strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Token', role: 'token' }],
    }, ['warehouse_id', 'catalog', 'schema'], {
      name: 'parts', identifier: ['id'], source: { kind: 'sql', schema: 'supply', table: 'parts' },
      fields: [{ name: 'id', type: 'integer' }, { name: 'part', type: 'string' }, { name: 'obsolete', type: 'boolean' }, { name: 'checked', type: 'date-time' }],
      pushdown: { filters: [{ field: 'id', ops: ['gte'] }] },
    }), { warehouse_id: 'abc123', catalog: 'main' }, { token: 'dapi_test' });
    const out = await read(id, { object: 'parts', fields: ['id', 'part', 'obsolete', 'checked'], filters: [{ field: 'id', op: 'gte', value: 10 }] });
    assert.deepEqual(out.rows, [
      { id: 10, part: 'Hydraulic pump', obsolete: true, checked: '2026-11-19T08:00:00.000Z' },
      { id: 11, part: 'Track link', obsolete: false, checked: null },
      { id: 12, part: 'Gearbox seal', obsolete: false, checked: '2026-11-20T09:30:00.000Z' },
    ]);
    const posted = last('/api/2.0/sql/statements');
    assert.match(posted.body.statement, /where `id` >= :p1/);
    assert.deepEqual(posted.body.parameters[0], { name: 'p1', type: 'BIGINT', value: '10' });
    assert.deepEqual([posted.body.warehouse_id, posted.body.catalog, posted.body.format, posted.body.disposition], ['abc123', 'main', 'JSON_ARRAY', 'INLINE']);
  });

  test('BigQuery: a service account\'s assertion exchanged once for an access token it keeps; named parameters; polled; every page', async () => {
    const id = await connected(manifest('bigquery', {
      strategy: 'jwt_bearer',
      fields: [{ name: 'client_email', kind: 'public', label: 'Service account' }, { name: 'private_key', kind: 'secret', label: 'Private key', role: 'private_key' }],
      endpoints: { token: `${baseUrl}/token` },
      jwt: {
        use: 'grant',
        claims: { cel: `{"iss": public.client_email, "scope": "https://www.googleapis.com/auth/bigquery.readonly", "aud": "${baseUrl}/token", "iat": issued, "exp": expires}` },
      },
    }, ['project', 'location'], {
      name: 'sites', identifier: ['site'], source: { kind: 'sql', schema: 'estate', table: 'sites' },
      fields: [{ name: 'site', type: 'string' }, { name: 'depends_on', type: 'json' }, { name: 'checked', type: 'date-time' }],
      pushdown: { filters: [{ field: 'site', ops: ['in'] }] },
    }), { project: 'defence-proj', location: 'europe-west2' },
    { client_email: 'silo-reader@defence-proj.iam.gserviceaccount.com', private_key: pem(googleKey.privateKey) });
    const out = await read(id, { object: 'sites', fields: ['site', 'depends_on', 'checked'], filters: [{ field: 'site', op: 'in', value: ['Depot A', 'Depot B', 'Depot C'] }] });
    assert.deepEqual(out.rows, [
      { site: 'Depot A', depends_on: ['Power', 'Water'], checked: '2025-11-23T16:00:00.000Z' },
      { site: 'Depot B', depends_on: ['Power'], checked: '2025-11-23T17:00:00.000Z' },
      { site: 'Depot C', depends_on: [], checked: null },
    ]);
    const posted = last('/bigquery/v2/projects/defence-proj/queries');
    assert.match(posted.body.query, /where `site` in \(@p1, @p2, @p3\)/);
    assert.deepEqual(posted.body.queryParameters[0], { name: 'p1', parameterType: { type: 'STRING' }, parameterValue: { value: 'Depot A' } });
    assert.deepEqual([posted.body.useLegacySql, posted.body.parameterMode, posted.body.location], [false, 'NAMED', 'europe-west2']);
    const before = tokensIssued;
    await read(id, { object: 'sites', fields: ['site'] });
    assert.equal(tokensIssued, before, 'the access token is kept, not fetched for each read');
    assert.ok(before >= 1);
  });
});
