// Cloud warehouses over their statement APIs (spec 14.4, 14.5): the SQL engine's generated
// statement, run from the cell over HTTPS with the connection's own credentials, placed by the
// credential service (it never reaches this module), not through an agent. One API per dialect:
//
// - Snowflake's SQL API (v2): POST /api/v2/statements with positional bindings ("1", "2", ...),
//   the connection's warehouse, role, database and schema; 202 while it runs (polled by its
//   handle), then each partition read; DATE as days and TIMESTAMP as seconds since the epoch.
//   The token's kind (key-pair, OAuth, programmatic access token) goes in its header.
// - Databricks's statement execution API (2.0): POST /api/2.0/sql/statements with named
//   parameters (:p1), the connection's warehouse_id, catalog and schema; PENDING or RUNNING polled
//   by its id, then each chunk read; JSON_ARRAY values as text.
// - BigQuery's jobs.query: POST /bigquery/v2/projects/{project}/queries with named parameters
//   (@p1), the connection's project and location; incomplete jobs polled, then each page read;
//   TIMESTAMP as microseconds since the epoch, repeated and record fields as JSON.
//
// Values come back keyed by the statement's aliases (the manifest's field names), dates and times
// as ISO text, booleans as booleans and numbers as their digits for the engine to read as their
// fields' types. A failure is classified as the engine's are: the manifest's rules, then SQLSTATE
// where the API gives one, then the HTTP status. A statement still running at the read's wall
// time is cancelled, best effort, and the read refused. An expired token is refreshed once.

import { randomUUID } from 'node:crypto';
import type { EgressResponse, PreparedRequest } from '../../../../contracts/credential/connectionCredential.contract.ts';
import type { ErrorMeaning } from '../../../../contracts/connect/manifest.contract.ts';
import { AppError, isAppError } from '../../../../utils/errors.util.ts';
import type { Dialect, RenderedSql } from '../../../../utils/sqlBuilder.util.ts';
import { checkDeadline, classify, SourceError, type ErrorInput, type ReadContext } from '../../engine.service.ts';
import { httpStandard } from '../rest/rest.protocol.ts';
import { sqlStandard } from './sql.protocol.ts';
import { TypedValue } from './write.protocol.ts';

type Rows = Record<string, unknown>[];
type Json = Record<string, unknown>;

/** Seconds left before the read's wall time, for an API's own statement timeout. */
const secondsLeft = (ctx: ReadContext): number => Math.max(1, Math.floor((ctx.deadline - performance.now()) / 1000));

const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    resolve();
  }, { once: true });
});

/** A failure as the engine classifies one: the manifest's rules, then SQLSTATE, then the status. */
async function failure(ctx: ReadContext, response: { status: number; headers: Record<string, string> }, body: unknown, sqlstate: string): Promise<never> {
  const input: ErrorInput = { status: response.status, headers: response.headers, body, sqlstate };
  const standard = (i: ErrorInput): ErrorMeaning | undefined => (i.sqlstate !== '' ? sqlStandard(i) : httpStandard(i)) ?? 'upstream';
  const meaning = await classify(ctx.manifest, input, standard, ctx.now);
  const retryAfter = Number(response.headers['retry-after']);
  const retryAfterMs = meaning?.retryAfterMs ?? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined);
  throw new SourceError(meaning?.meaning ?? 'upstream', { status: response.status, ...(sqlstate !== '' ? { sqlstate } : {}) }, retryAfterMs);
}

/** A request through the credential service; an expired token refreshed once. The body as JSON, or null. */
async function call(ctx: ReadContext, request: PreparedRequest): Promise<{ response: EgressResponse; body: unknown }> {
  let refreshed = false;
  for (;;) {
    checkDeadline(ctx);
    let response: EgressResponse;
    try {
      response = await ctx.send(request);
    } catch (error) {
      if (isAppError(error) && error.code === 'credential.token_expired' && !refreshed) {
        refreshed = true;
        await ctx.refresh();
        continue;
      }
      throw error;
    }
    let body: unknown = null;
    if (response.body.trim() !== '') {
      try {
        body = JSON.parse(response.body);
      } catch {
        body = null;
      }
    }
    return { response, body };
  }
}

/** A statement's rows, and the rows a DML statement changed where the API reports it. */
interface Ran { rows: Rows; affected: number | null }

const json = (body: unknown): Json => (typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Json : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

type Kind = 'text' | 'integer' | 'real' | 'boolean' | 'date' | 'timestamp';
/** A written field's declared type as a bound value's kind (D349). */
const KIND_OF: Readonly<Record<string, Kind>> = { string: 'text', integer: 'integer', number: 'real', boolean: 'boolean', date: 'date', 'date-time': 'timestamp' };

/** A bound value's type and text: text, a whole number, a real, a boolean, or (written, typed) a date or an instant. */
function bound(value: unknown): { kind: Kind; text: string | null } {
  if (value instanceof TypedValue) {
    const kind = KIND_OF[value.type] ?? 'text';
    const inner = value.value;
    if (inner === null || inner === undefined) return { kind, text: null };
    if (kind === 'timestamp') return { kind, text: inner instanceof Date ? inner.toISOString() : String(inner) };
    return { kind, text: typeof inner === 'object' ? JSON.stringify(inner) : String(inner) };
  }
  if (value === null || value === undefined) return { kind: 'text', text: null };
  if (typeof value === 'boolean') return { kind: 'boolean', text: String(value) };
  if (typeof value === 'number') return { kind: Number.isInteger(value) ? 'integer' : 'real', text: String(value) };
  if (typeof value === 'bigint') return { kind: 'integer', text: value.toString() };
  if (value instanceof Date) return { kind: 'text', text: value.toISOString() };
  return { kind: 'text', text: String(value) };
}

/** Seconds since the epoch (with a fraction) as an ISO instant. */
function fromEpochSeconds(seconds: string): string | null {
  const [whole, fraction = ''] = seconds.split('.');
  const ms = Number(whole) * 1000 + Number(`${fraction}000`.slice(0, 3));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A warehouse's wall-clock date and time, which has no zone, as an ISO instant read as UTC. */
function wallClock(value: string): string | null {
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const parsed = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

// ----------------------------------------------------------------------------- Snowflake's SQL API

/** The token's kind, which Snowflake reads from its own header. */
function snowflakeTokenType(strategy: string): string | undefined {
  if (strategy === 'jwt_bearer') return 'KEYPAIR_JWT';
  if (strategy.startsWith('oauth2')) return 'OAUTH';
  if (strategy === 'bearer') return 'PROGRAMMATIC_ACCESS_TOKEN';
  return undefined;
}

function snowflakeValue(value: unknown, type: { type?: unknown; scale?: unknown }): unknown {
  if (value === null || value === undefined) return null;
  const v = String(value);
  switch (String(type.type ?? '').toLowerCase()) {
    case 'boolean': return v === 'true' || v === '1';
    case 'date': {
      const days = Number(v);
      return Number.isFinite(days) ? new Date(days * 86_400_000).toISOString().slice(0, 10) : v;
    }
    case 'timestamp_ntz': case 'timestamp_ltz': case 'timestamp_tz':
      // TIMESTAMP_TZ adds its offset after a space; the seconds are UTC either way.
      return fromEpochSeconds(v.split(' ')[0]!) ?? v;
    case 'time': {
      const s = Number(v);
      return Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(11, 23) : v;
    }
    case 'variant': case 'object': case 'array': return parseJson(v);
    default: return v;
  }
}

async function snowflake(ctx: ReadContext, statement: RenderedSql, maxRows: number): Promise<Ran> {
  const tokenType = snowflakeTokenType(ctx.manifest.auth.strategy);
  const headers: Record<string, string> = { accept: 'application/json', ...(tokenType === undefined ? {} : { 'x-snowflake-authorization-token-type': tokenType }) };
  const context = Object.fromEntries(['database', 'schema', 'warehouse', 'role'].flatMap((k) => (ctx.params[k] ? [[k, ctx.params[k]!]] : [])));
  const bindings = Object.fromEntries(statement.values.map((v, i) => {
    const b = bound(v);
    return [String(i + 1), { type: { text: 'TEXT', integer: 'FIXED', real: 'REAL', boolean: 'BOOLEAN', date: 'TEXT', timestamp: 'TEXT' }[b.kind], value: b.text }];
  }));
  // A request id makes a retried submission the same statement, not a second one.
  let { response, body } = await call(ctx, {
    method: 'POST', path: '/api/v2/statements', query: { requestId: randomUUID(), retry: 'true' }, headers,
    body: { statement: statement.text, timeout: secondsLeft(ctx), ...context, bindings, parameters: { TIMEZONE: 'UTC' } } as never,
  });
  const handle = text(json(body)['statementHandle']);
  for (let wait = 250; response.status === 202; wait = Math.min(wait * 2, 2_000)) {
    if (performance.now() + wait > ctx.deadline || ctx.signal.aborted) {
      if (handle !== '') await call(ctx, { method: 'POST', path: `/api/v2/statements/${encodeURIComponent(handle)}/cancel`, query: {}, headers }).catch(() => undefined);
      checkDeadline(ctx);
    }
    await pause(wait, ctx.signal);
    ({ response, body } = await call(ctx, { method: 'GET', path: `/api/v2/statements/${encodeURIComponent(handle)}`, query: {}, headers }));
  }
  if (response.status !== 200) return failure(ctx, response, body, text(json(body)['sqlState']));
  // A DML statement's counts (D349): the result's stats, rows inserted, updated and deleted.
  const stats = json(json(body)['stats']);
  const counted = ['numRowsInserted', 'numRowsUpdated', 'numRowsDeleted'].map((k) => Number(stats[k] ?? Number.NaN)).filter(Number.isFinite);
  const meta = json(json(body)['resultSetMetaData']);
  const rowType = (Array.isArray(meta['rowType']) ? meta['rowType'] : []) as { name?: unknown; type?: unknown; scale?: unknown }[];
  const partitions = Array.isArray(meta['partitionInfo']) ? meta['partitionInfo'].length : 1;
  const rows: Rows = [];
  const take = (data: unknown) => {
    for (const record of (Array.isArray(data) ? data : []) as unknown[][]) {
      if (rows.length >= maxRows) return;
      rows.push(Object.fromEntries(rowType.map((t, i) => [String(t.name), snowflakeValue(record[i], t)])));
    }
  };
  take(json(body)['data']);
  for (let p = 1; p < partitions && rows.length < maxRows; p += 1) {
    const page = await call(ctx, { method: 'GET', path: `/api/v2/statements/${encodeURIComponent(handle)}`, query: { partition: String(p) }, headers });
    if (page.response.status !== 200) return failure(ctx, page.response, page.body, text(json(page.body)['sqlState']));
    take(json(page.body)['data']);
  }
  return { rows, affected: counted.length === 0 ? null : counted.reduce((a, b) => a + b, 0) };
}

// ----------------------------------------------------------------------------- Databricks's statement execution API

function databricksValue(value: unknown, typeName: string): unknown {
  if (value === null || value === undefined) return null;
  const v = String(value);
  switch (typeName.toUpperCase()) {
    case 'BOOLEAN': return v === 'true';
    case 'TIMESTAMP': case 'TIMESTAMP_NTZ': return wallClock(v) ?? v;
    case 'ARRAY': case 'MAP': case 'STRUCT': case 'VARIANT': return parseJson(v);
    default: return v;
  }
}

/** A failed statement's SQLSTATE, where Databricks names it in its message ("[SQLSTATE: 42P01]"). */
const databricksSqlState = (error: Json): string => text(error['sql_state']) || (/SQLSTATE:\s*([0-9A-Z]{5})/.exec(text(error['message']))?.[1] ?? '');

async function databricks(ctx: ReadContext, statement: RenderedSql, maxRows: number): Promise<Ran> {
  const warehouse = ctx.params['warehouse_id'];
  if (!warehouse) throw new AppError('validation', 'the connection names no SQL warehouse (its warehouse_id parameter)', { code: 'connection.parameter_missing', details: { parameter: 'warehouse_id' } });
  const headers = { accept: 'application/json' };
  const parameters = statement.values.map((v, i) => {
    const b = bound(v);
    return { name: `p${i + 1}`, type: { text: 'STRING', integer: 'BIGINT', real: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP' }[b.kind], ...(b.text === null ? {} : { value: b.text }) };
  });
  let { response, body } = await call(ctx, {
    method: 'POST', path: '/api/2.0/sql/statements', query: {}, headers,
    body: {
      statement: statement.text, warehouse_id: warehouse, ...(ctx.params['catalog'] ? { catalog: ctx.params['catalog'] } : {}),
      ...(ctx.params['schema'] ? { schema: ctx.params['schema'] } : {}), parameters, wait_timeout: `${Math.min(50, Math.max(5, secondsLeft(ctx)))}s`,
      on_wait_timeout: 'CONTINUE', format: 'JSON_ARRAY', disposition: 'INLINE', row_limit: maxRows,
    } as never,
  });
  if (response.status !== 200) return failure(ctx, response, body, '');
  const id = text(json(body)['statement_id']);
  const state = () => text(json(json(body)['status'])['state']);
  for (let wait = 250; state() === 'PENDING' || state() === 'RUNNING'; wait = Math.min(wait * 2, 2_000)) {
    if (performance.now() + wait > ctx.deadline || ctx.signal.aborted) {
      await call(ctx, { method: 'POST', path: `/api/2.0/sql/statements/${encodeURIComponent(id)}/cancel`, query: {}, headers }).catch(() => undefined);
      checkDeadline(ctx);
    }
    await pause(wait, ctx.signal);
    ({ response, body } = await call(ctx, { method: 'GET', path: `/api/2.0/sql/statements/${encodeURIComponent(id)}`, query: {}, headers }));
    if (response.status !== 200) return failure(ctx, response, body, '');
  }
  if (state() !== 'SUCCEEDED') {
    const error = json(json(json(body)['status'])['error']);
    return failure(ctx, { status: 400, headers: response.headers }, body, databricksSqlState(error));
  }
  const columns = (json(json(json(body)['manifest'])['schema'])['columns'] ?? []) as { name?: unknown; type_name?: unknown }[];
  const rows: Rows = [];
  let result = json(json(body)['result']);
  // A DML statement answers one row of counts (D349): num_affected_rows.
  const done = (): Ran => {
    const affected = Number(rows[0]?.['num_affected_rows'] ?? Number.NaN);
    return { rows, affected: Number.isFinite(affected) ? affected : null };
  };
  for (;;) {
    for (const record of (Array.isArray(result['data_array']) ? result['data_array'] : []) as unknown[][]) {
      if (rows.length >= maxRows) return done();
      rows.push(Object.fromEntries(columns.map((c, i) => [String(c.name), databricksValue(record[i], String(c.type_name ?? ''))])));
    }
    const next = result['next_chunk_index'];
    if (typeof next !== 'number' || rows.length >= maxRows) return done();
    const page = await call(ctx, { method: 'GET', path: `/api/2.0/sql/statements/${encodeURIComponent(id)}/result/chunks/${next}`, query: {}, headers });
    if (page.response.status !== 200) return failure(ctx, page.response, page.body, '');
    result = json(page.body);
  }
}

// ----------------------------------------------------------------------------- BigQuery's jobs.query

interface BigQueryField { name?: unknown; type?: unknown; mode?: unknown; fields?: BigQueryField[] }

function bigQueryValue(cell: unknown, field: BigQueryField): unknown {
  const v = json(cell)['v'];
  if (v === null || v === undefined) return null;
  if (field.mode === 'REPEATED') return (Array.isArray(v) ? v : []).map((item) => bigQueryValue(item, { ...field, mode: 'NULLABLE' }));
  switch (String(field.type ?? '').toUpperCase()) {
    case 'RECORD': case 'STRUCT': {
      const cells = Array.isArray(json(v)['f']) ? json(v)['f'] as unknown[] : [];
      return Object.fromEntries((field.fields ?? []).map((f, i) => [String(f.name), bigQueryValue(cells[i], f)]));
    }
    case 'BOOL': case 'BOOLEAN': return v === 'true';
    case 'TIMESTAMP': {
      // Microseconds since the epoch (formatOptions.useInt64Timestamp).
      const micros = Number(v);
      return Number.isFinite(micros) ? new Date(Math.floor(micros / 1000)).toISOString() : String(v);
    }
    case 'DATETIME': return wallClock(String(v)) ?? String(v);
    case 'JSON': return parseJson(String(v));
    default: return String(v);
  }
}

/** A BigQuery failure's meaning from its reason, where the HTTP status alone does not say. */
const BIGQUERY_REASONS: Readonly<Record<string, string>> = { notFound: '42S02', accessDenied: '42501', invalidQuery: '42000', invalid: '22000' };

async function bigquery(ctx: ReadContext, statement: RenderedSql, maxRows: number): Promise<Ran> {
  const project = ctx.params['project'];
  if (!project) throw new AppError('validation', 'the connection names no Google Cloud project (its project parameter)', { code: 'connection.parameter_missing', details: { parameter: 'project' } });
  const headers = { accept: 'application/json' };
  const location = ctx.params['location'];
  const queryParameters = statement.values.map((v, i) => {
    const b = bound(v);
    return {
      name: `p${i + 1}`, parameterType: { type: { text: 'STRING', integer: 'INT64', real: 'FLOAT64', boolean: 'BOOL', date: 'DATE', timestamp: 'TIMESTAMP' }[b.kind] },
      parameterValue: b.text === null ? {} : { value: b.text },
    };
  });
  const fail = (r: { response: EgressResponse; body: unknown }) => {
    const reason = text(json((json(json(r.body)['error'])['errors'] as unknown[] | undefined)?.[0])['reason']);
    return failure(ctx, r.response, r.body, BIGQUERY_REASONS[reason] ?? '');
  };
  const base = `/bigquery/v2/projects/${encodeURIComponent(project)}/queries`;
  let r = await call(ctx, {
    method: 'POST', path: base, query: {}, headers,
    body: {
      query: statement.text, useLegacySql: false, parameterMode: 'NAMED', queryParameters, maxResults: Math.min(maxRows, 10_000),
      timeoutMs: Math.min(30_000, secondsLeft(ctx) * 1000), requestId: randomUUID(), formatOptions: { useInt64Timestamp: true },
      ...(location ? { location } : {}),
    } as never,
  });
  if (r.response.status !== 200) return fail(r);
  const job = json(json(r.body)['jobReference']);
  const jobId = text(job['jobId']);
  const jobLocation = text(job['location']) || location || '';
  const page = (pageToken?: string) => call(ctx, {
    method: 'GET', path: `${base}/${encodeURIComponent(jobId)}`, headers,
    query: {
      timeoutMs: String(Math.min(30_000, secondsLeft(ctx) * 1000)), maxResults: String(Math.min(maxRows, 10_000)), 'formatOptions.useInt64Timestamp': 'true',
      ...(jobLocation ? { location: jobLocation } : {}), ...(pageToken ? { pageToken } : {}),
    },
  });
  while (json(r.body)['jobComplete'] !== true) {
    if (performance.now() > ctx.deadline || ctx.signal.aborted) {
      await call(ctx, {
        method: 'POST', path: `/bigquery/v2/projects/${encodeURIComponent(project)}/jobs/${encodeURIComponent(jobId)}/cancel`,
        query: jobLocation ? { location: jobLocation } : {}, headers,
      }).catch(() => undefined);
      checkDeadline(ctx);
    }
    r = await page();
    if (r.response.status !== 200) return fail(r);
  }
  const fields = (json(json(r.body)['schema'])['fields'] ?? []) as BigQueryField[];
  // A DML statement's count (D349): numDmlAffectedRows, on the completed job.
  const dml = Number(json(r.body)['numDmlAffectedRows'] ?? Number.NaN);
  const rows: Rows = [];
  const done = (): Ran => ({ rows, affected: Number.isFinite(dml) ? dml : null });
  for (;;) {
    for (const row of (Array.isArray(json(r.body)['rows']) ? json(r.body)['rows'] : []) as unknown[]) {
      if (rows.length >= maxRows) return done();
      const cells = Array.isArray(json(row)['f']) ? json(row)['f'] as unknown[] : [];
      rows.push(Object.fromEntries(fields.map((f, i) => [String(f.name), bigQueryValue(cells[i], f)])));
    }
    const token = text(json(r.body)['pageToken']);
    if (token === '' || rows.length >= maxRows) return done();
    r = await page(token);
    if (r.response.status !== 200) return fail(r);
  }
}

function run(ctx: ReadContext, dialect: Dialect, statement: RenderedSql, maxRows: number): Promise<Ran> {
  switch (dialect) {
    case 'snowflake': return snowflake(ctx, statement, maxRows);
    case 'databricks': return databricks(ctx, statement, maxRows);
    case 'bigquery': return bigquery(ctx, statement, maxRows);
    default:
      throw new AppError('integrity', 'this dialect is reached through the Silo Agent, not a statement API', { code: 'manifest.dialect_transport' });
  }
}

/** The statement's rows from a cloud warehouse, by its dialect's API. */
export async function statementRows(ctx: ReadContext, dialect: Dialect, statement: RenderedSql, maxRows: number): Promise<{ rows: Rows }> {
  return { rows: (await run(ctx, dialect, statement, maxRows)).rows };
}

/** A write statement run in a cloud warehouse (D349): the rows it changed, where the API says. */
export async function statementExecute(ctx: ReadContext, dialect: Dialect, statement: RenderedSql): Promise<{ affected: number | null }> {
  return { affected: (await run(ctx, dialect, statement, 1)).affected };
}
