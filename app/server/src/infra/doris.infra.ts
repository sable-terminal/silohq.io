// The Data Silo's engine (Apache Doris; docs/siloDataSilo.doc.md, ENG-672): a platform adapter
// like the BigQuery one beside it. It may name the engine, and it is the only file that holds the
// MySQL-protocol client the engine speaks (tests/architecture/sql.test.ts).
//
// It writes no SQL. Statements reach it rendered by the warehouse generator
// (services/warehouse-schema/generator/doris.generator.ts, through utils/sqlBuilder.util.ts):
// constant text with ? placeholders and every value bound. A statement carrying values runs as a
// server-side prepared statement, so a value never enters statement text, and the engine leaves
// prepared statements out of its audit log unless told otherwise (enable_prepared_stmt_audit_log,
// false by default; checked on 4.2.0, 20 December 2026). A statement with no values (a table's
// definition, a change to it, SHOW) runs as text: it has nothing to splice, and the engine's answer
// to preparing one is a packet the client cannot read (found on 4.2.0, 20 December 2026).
//
// What it enforces for every caller:
// - Point in time: the engine accepts FOR TIME AS OF and FOR VERSION AS OF on its own tables and
//   answers with the present, with no error (found on 4.2.0, 20 December 2026). A statement
//   carrying either is refused here, before it is sent (decision 5, 20 December 2026). Silo's own
//   as-of reads answer from the Warehouse's history and never use the clause.
// - Bounds: a statement's time, and the rows it may return.
// - Retries only where the statement was never sent (the connection was refused).
// - Errors: an engine message never leaves this file (it can quote a value), only a code.
// - Text: the engine labels its text columns MySQL's three-byte utf8 (charset 33), which the client
//   reads as CESU-8 and so turns any character outside the Basic Multilingual Plane (an emoji) into
//   four replacement characters; the bytes are UTF-8 and are read as such (ENG-683, 20 December 2026).
//
// Bulk loads (ENG-679) use the engine's Stream Load over HTTP instead of statements: rows as lines of
// JSON, one transaction per load, under a label the engine remembers, so a load retried after an
// uncertain failure lands once. The frontend refuses a load without Expect: 100-continue, which fetch
// cannot send, and answers it with a redirect to a backend before any row is sent; the redirect
// carries the user's password in its address, which is dropped and never logged (the credentials go
// as a header). Strict mode and no filtered rows: a value the engine cannot read as its column's type
// fails the whole load, never becomes a null.
//
// A person's own statement (ENG-687): the text a person wrote on the Data Silo's SQL page, sent unchanged on one
// connection of its own as that person's own engine user, which holds only the roles their access gives them. It is
// never given values, never runs as the administrator or an organisation's user, and is the only statement on its
// connection after the session's limits and the connection's id, which the generator renders. The service sends it
// only when it holds exactly one statement and no hint that sets the session (the engine runs every statement a
// request holds). Its values come back as text, exactly as the engine gave them; its rows are read as a stream that
// stops at the row cap and a size; and an engine failure comes back as an outcome, with the engine's words for the
// person's own record, never thrown, so it is never logged.

import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import mysql, { type Pool, type PoolOptions, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { AppError, isAppError } from '../utils/errors.util.ts';
import { retry } from '../utils/retry.util.ts';

// ----------------------------------------------------------------------------- interface

/** A statement as the generator renders it: ? placeholders in text, values in order. */
export interface DorisStatement {
  text: string;
  values: unknown[];
}

export interface DorisOutcome {
  rows: Record<string, unknown>[];
  /** Rows a write changed, as the engine reports them (a delete on an append-only table reports 0). */
  affectedRows: number;
}

export interface DorisRunOptions {
  /** Rows the statement may return; more is refused, not truncated. */
  maxRows?: number;
}

/** A bulk load (ENG-679): rows as lines of JSON, into one table. */
export interface DorisLoad {
  database: string;
  table: string;
  /** The columns each line names, in the table's own names. */
  columns: readonly string[];
  /** One JSON object per line, as the warehouse generator renders them (loadLines). */
  lines: string;
  /** How many lines: the engine must report every one loaded. */
  rows: number;
}

export interface DorisAdapter {
  run(statement: DorisStatement, options?: DorisRunOptions): Promise<DorisOutcome>;
  /** A bulk load, in one transaction; absent where the frontend's HTTP port is not configured. */
  load?(request: DorisLoad): Promise<void>;
  close(): Promise<void>;
}

export interface DorisAdapterOptions {
  host: string;
  /** The frontend's MySQL-protocol port. */
  port: number;
  user: string;
  password: string;
  connections?: number;
  statementTimeoutMs?: number;
  /** Connect over TLS (decision 2, 20 December 2026: TLS between Silo and the engine). */
  tls?: { ca: string } | undefined;
  /** The frontend's HTTP port (HTTPS with tls), for bulk loads; without it the adapter offers none. */
  httpPort?: number | undefined;
  /**
   * Which of a backend's addresses the frontend redirects a load to: its public endpoint, its private
   * one, or (absent) the engine's default, the address the backend registered with.
   */
  loadRedirect?: 'public' | 'private' | undefined;
}

/** A person's own statement, as their own engine user (ENG-687). */
export interface AuthoredRequest {
  user: string;
  password: string;
  /** The database names in it resolve to by default. */
  database?: string | undefined;
  /** The session's limits, rendered by the generator: sent first, on the same connection. */
  session: readonly DorisStatement[];
  /** The connection's id, rendered by the generator, so the statement can be stopped while it runs. */
  connectionId: DorisStatement;
  onConnection?: ((id: number) => Promise<void>) | undefined;
  /** The person's own text, sent unchanged. */
  text: string;
  /** Rows kept; one more is read, to know there were more. */
  maxRows: number;
  /** The kept rows' size as JSON, at most. */
  maxBytes: number;
}

/** A query's rows read in batches as a given engine user, for an export (ENG-703): it may be larger than memory. */
export interface DorisReadRequest {
  user: string;
  password: string;
  database?: string | undefined;
  /** The session's settings, rendered by the generator: sent first, on the same connection. */
  session: readonly DorisStatement[];
  /** The query, rendered by the generator with its names quoted and no values. */
  query: DorisStatement;
  /** Rows handed over at once. */
  batchRows: number;
  /** Each batch, values as text exactly as the engine sent them; reading waits while it runs. */
  onBatch(columns: readonly { name: string; type: string }[], rows: (string | null)[][]): Promise<void>;
}

export type AuthoredOutcome =
  | { ok: true; columns: { name: string; type: string }[]; rows: (string | null)[][]; affectedRows: number | null; truncated: boolean }
  | { ok: false; reason: 'failed' | 'cancelled' | 'timeout'; engineMessage: string | null };

export const DORIS_MAX_ROWS = 100_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const RETRY = { attempts: 3, baseDelayMs: 300, maxDelayMs: 3_000 };
/** A load's time on the engine, in seconds: long enough for the largest piece the store sends. */
const LOAD_TIMEOUT_S = 600;

/** Text columns, read as UTF-8 whatever character set the engine labels them with (ENG-683). */
const TEXT_TYPES = new Set(['VAR_STRING', 'STRING', 'VARCHAR', 'BLOB', 'TINY_BLOB', 'MEDIUM_BLOB', 'LONG_BLOB']);
const utf8Text: NonNullable<PoolOptions['typeCast']> = (field, next) => (TEXT_TYPES.has(field.type) ? field.string('utf8') : next());

/** A point-in-time clause, in any case and spacing. */
const POINT_IN_TIME = /\bfor\s+(?:system_)?(?:time|version)\s+as\s+of\b/i;

/** Refuses a statement asking for a table as it was: the engine would answer with the present. */
export function refusePointInTime(statement: DorisStatement): void {
  if (POINT_IN_TIME.test(statement.text)) {
    throw new AppError('validation', 'a Data Silo table cannot be read as it was at an earlier point: ask the Warehouse history instead', {
      code: 'data_silo.point_in_time_unsupported',
    });
  }
}

/** An engine failure as Silo reports it: a category and a code, never the engine's message. */
export function dorisError(error: unknown, operation: string): AppError {
  if (isAppError(error)) return error;
  const e = error as { code?: string; errno?: number; message?: string };
  const details = { operation, ...(e.errno !== undefined ? { errno: e.errno } : {}), ...(e.code !== undefined ? { reason: e.code } : {}) };
  const message = e.message ?? '';
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'EHOSTUNREACH') {
    return new AppError('unavailable', `the Data Silo engine is unreachable (${operation})`, { code: 'data_silo.unreachable', details, retryAfterSeconds: 5 });
  }
  if (e.code === 'PROTOCOL_CONNECTION_LOST' || e.code === 'ECONNRESET' || e.code === 'ETIMEDOUT' || e.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
    return new AppError('unavailable', `the Data Silo engine dropped the connection (${operation})`, { code: 'data_silo.connection_lost', details });
  }
  // The engine's own words are read to classify, and never passed on.
  if (e.errno === 1045 || /\baccess denied\b|\bpermission denied\b|\busage denied\b/i.test(message)) {
    return new AppError('forbidden', `the Data Silo engine denied ${operation}`, { code: 'data_silo.denied', details });
  }
  if (/\bdoes not exist\b|\bunknown (?:table|database|column)\b/i.test(message)) {
    return new AppError('not_found', `the Data Silo has no such table or column (${operation})`, { code: 'data_silo.not_found', details });
  }
  // The engine says "already exists", and for a SQL block rule "already create".
  if (/\balready (?:exists|create)\b/i.test(message)) return new AppError('conflict', `the Data Silo already has it (${operation})`, { code: 'data_silo.exists', details });
  if (/\bmismatched input\b|\bsyntax\b|\bcannot cast\b|\binvalid\b/i.test(message)) {
    return new AppError('validation', `the Data Silo engine refused ${operation} as invalid`, { code: 'data_silo.invalid', details });
  }
  return new AppError('upstream', `the Data Silo engine failed ${operation}`, { code: 'data_silo.failed', details });
}

// ----------------------------------------------------------------------------- the real adapter

export function createDorisAdapter(options: DorisAdapterOptions): DorisAdapter {
  const pool: Pool = mysql.createPool({
    host: options.host, port: options.port, user: options.user, password: options.password,
    connectionLimit: options.connections ?? 8,
    // Values come back as text where JavaScript would lose them: decimals, large integers, times.
    dateStrings: true, decimalNumbers: false, supportBigNumbers: true, bigNumberStrings: true,
    // One statement per call: a value can never end one statement and start another.
    multipleStatements: false,
    typeCast: utf8Text,
    ...(options.tls === undefined ? {} : { ssl: { ca: options.tls.ca, rejectUnauthorized: true } }),
  });
  const timeout = options.statementTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async run(statement, runOptions = {}) {
      refusePointInTime(statement);
      const maxRows = runOptions.maxRows ?? DORIS_MAX_ROWS;
      const operation = statement.text.trimStart().split(/\s+/, 1)[0]?.toLowerCase() ?? 'statement';
      try {
        const send = statement.values.length === 0
          ? () => pool.query({ sql: statement.text, timeout })
          : () => pool.execute({ sql: statement.text, timeout }, statement.values as never[]);
        const [result] = await retry(send, { ...RETRY, retryable: (error) => (error as { code?: string }).code === 'ECONNREFUSED' });
        if (Array.isArray(result)) {
          const rows = result as RowDataPacket[];
          if (rows.length > maxRows) {
            throw new AppError('bounds', 'the Data Silo returned more rows than the read allows', { code: 'data_silo.rows_bound', details: { limit: maxRows } });
          }
          return { rows: rows.map((r) => ({ ...r })), affectedRows: 0 };
        }
        return { rows: [], affectedRows: (result as ResultSetHeader).affectedRows ?? 0 };
      } catch (error) {
        throw dorisError(error, operation);
      }
    },
    ...(options.httpPort === undefined ? {} : { load: (request: DorisLoad) => streamLoad(options, request) }),
    async close() {
      await pool.end();
    },
  };
}

// ----------------------------------------------------------------------------- a person's own statement (ENG-687)

/** The engine's own words for a failure: what follows its "detailMessage =". */
export function engineWords(error: unknown): string | null {
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string' || message === '') return null;
  const at = message.indexOf('detailMessage = ');
  return (at < 0 ? message : message.slice(at + 'detailMessage = '.length)).trim().slice(0, 2000);
}

const TYPE_NAMES = new Map(Object.entries(mysql.Types as unknown as Record<string, number>).map(([name, code]) => [code, name]));

/** Every value as text, or null: decimals, large integers, times and JSON exactly as the engine sent them. */
const asText: NonNullable<PoolOptions['typeCast']> = (field) => field.string('utf8');

/** The rows of a statement as they arrive, from the client's own connection: read until the cap, then let go. */
interface RowStream {
  on(event: 'fields', listener: (fields: { name: string; columnType?: number; type?: number }[] | undefined) => void): RowStream;
  on(event: 'result', listener: (row: unknown) => void): RowStream;
  on(event: 'error', listener: (error: unknown) => void): RowStream;
  on(event: 'end', listener: () => void): RowStream;
}

/** How the engine ended a statement it did not finish: stopped by Silo, over its time, or refused. */
function authoredFailure(error: unknown): AuthoredOutcome {
  const words = engineWords(error);
  if (words !== null && /cancel query|cancelled|canceled/i.test(words)) return { ok: false, reason: 'cancelled', engineMessage: null };
  if (words !== null && /timeout|timed out|time out/i.test(words)) return { ok: false, reason: 'timeout', engineMessage: null };
  if ((error as { errno?: unknown }).errno !== undefined) return { ok: false, reason: 'failed', engineMessage: words };
  throw dorisError(error, 'statement');
}

async function runAuthored(connection: Omit<DorisAdapterOptions, 'user' | 'password'>, request: AuthoredRequest): Promise<AuthoredOutcome> {
  let client: mysql.Connection;
  try {
    client = await mysql.createConnection({
      host: connection.host, port: connection.port, user: request.user, password: request.password,
      ...(request.database === undefined ? {} : { database: request.database }),
      dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false, typeCast: asText,
      ...(connection.tls === undefined ? {} : { ssl: { ca: connection.tls.ca, rejectUnauthorized: true } }),
    });
  } catch (error) {
    // A database the person may not use is refused as they connect: an outcome like any other refusal.
    return authoredFailure(error);
  }
  let letGo = false;
  try {
    for (const s of request.session) await client.query({ sql: s.text });
    const [ids] = await client.query({ sql: request.connectionId.text, rowsAsArray: true });
    const id = Number((ids as unknown as unknown[][])[0]?.[0]);
    if (request.onConnection !== undefined && Number.isFinite(id)) await request.onConnection(id);
    const core = (client as unknown as { connection: { query(options: { sql: string; rowsAsArray: boolean }): RowStream } }).connection;
    return await new Promise<AuthoredOutcome>((resolve, reject) => {
      let columns: { name: string; type: string }[] = [];
      const rows: (string | null)[][] = [];
      let bytes = 2;
      let affectedRows: number | null = null;
      let done = false;
      const finish = (outcome: AuthoredOutcome) => {
        if (done) return;
        done = true;
        resolve(outcome);
      };
      /** A listener's own mistake ends the statement as a failure, never leaves it waiting. */
      const guarded = <A extends unknown[]>(listener: (...args: A) => void) => (...args: A) => {
        try {
          listener(...args);
        } catch (error) {
          if (done) return;
          done = true;
          reject(error);
        }
      };
      core.query({ sql: request.text, rowsAsArray: true })
        .on('fields', guarded((fields) => {
          // A statement that changes rather than reads has no columns.
          columns = (fields ?? []).map((f) => ({ name: f.name, type: TYPE_NAMES.get(f.columnType ?? f.type ?? -1) ?? 'UNKNOWN' }));
        }))
        .on('result', guarded((row) => {
          if (done) return;
          if (!Array.isArray(row)) {
            // A statement that changes rather than reads: its summary, then the end.
            affectedRows = (row as ResultSetHeader).affectedRows ?? 0;
            return;
          }
          const size = JSON.stringify(row).length + 1;
          if (rows.length === request.maxRows || bytes + size > request.maxBytes) {
            // More than is kept: the rest is never read, and the connection goes with it.
            letGo = true;
            client.destroy();
            finish({ ok: true, columns, rows, affectedRows: null, truncated: true });
            return;
          }
          bytes += size;
          rows.push(row as (string | null)[]);
        }))
        .on('error', (error) => {
          if (done) return;
          try {
            finish(authoredFailure(error));
          } catch (thrown) {
            done = true;
            reject(thrown);
          }
        })
        .on('end', () => finish(columns.length === 0 && rows.length === 0
          ? { ok: true, columns: [], rows: [], affectedRows: affectedRows ?? 0, truncated: false }
          : { ok: true, columns, rows, affectedRows: null, truncated: false }));
    });
  } catch (error) {
    return authoredFailure(error);
  } finally {
    if (!letGo) await client.end().catch(() => client.destroy());
  }
}

/**
 * A query's rows in batches as a given engine user, on one connection of its own (ENG-703). The connection stops reading
 * while each batch is handed over, so a table larger than memory passes through a batch at a time. A failure is thrown,
 * with the engine's words left out.
 */
async function readAs(connection: Omit<DorisAdapterOptions, 'user' | 'password'>, request: DorisReadRequest)
  : Promise<{ columns: { name: string; type: string }[]; rows: number }> {
  if (request.query.values.length > 0) throw new AppError('validation', 'an export reads with its names quoted and no values', { code: 'data_silo.read_values' });
  let client: mysql.Connection;
  try {
    client = await mysql.createConnection({
      host: connection.host, port: connection.port, user: request.user, password: request.password,
      ...(request.database === undefined ? {} : { database: request.database }),
      dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false, typeCast: asText,
      ...(connection.tls === undefined ? {} : { ssl: { ca: connection.tls.ca, rejectUnauthorized: true } }),
    });
  } catch (error) {
    throw dorisError(error, 'export');
  }
  try {
    for (const s of request.session) await client.query({ sql: s.text });
    const core = (client as unknown as { connection: { query(options: { sql: string; rowsAsArray: boolean }): RowStream; pause(): void; resume(): void } }).connection;
    return await new Promise((resolve, reject) => {
      let columns: { name: string; type: string }[] = [];
      let batch: (string | null)[][] = [];
      let total = 0;
      let stopped = false;
      let handing: Promise<void> = Promise.resolve();
      const stop = (error: unknown) => {
        if (stopped) return;
        stopped = true;
        client.destroy();
        reject(isAppError(error) ? error : dorisError(error, 'export'));
      };
      const handOver = () => {
        const rows = batch;
        batch = [];
        core.pause();
        handing = handing.then(() => request.onBatch(columns, rows)).then(() => { if (!stopped) core.resume(); }, stop);
      };
      core.query({ sql: request.query.text, rowsAsArray: true })
        .on('fields', (fields) => {
          columns = (fields ?? []).map((f) => ({ name: f.name, type: TYPE_NAMES.get(f.columnType ?? f.type ?? -1) ?? 'UNKNOWN' }));
        })
        .on('result', (row) => {
          if (stopped || !Array.isArray(row)) return;
          batch.push(row as (string | null)[]);
          total += 1;
          if (batch.length >= request.batchRows) handOver();
        })
        .on('error', stop)
        .on('end', () => {
          if (stopped) return;
          if (batch.length > 0) handOver();
          void handing.then(() => { if (!stopped) resolve({ columns, rows: total }); });
        });
    });
  } finally {
    await client.end().catch(() => client.destroy());
  }
}

/** Statements the generator rendered, as a given engine user, on one connection of their own: what that user may see. */
async function runAs(connection: Omit<DorisAdapterOptions, 'user' | 'password'>, who: { user: string; password: string },
  statements: readonly DorisStatement[]): Promise<DorisOutcome[]> {
  const adapter = createDorisAdapter({ ...connection, user: who.user, password: who.password, connections: 1 });
  try {
    const out: DorisOutcome[] = [];
    for (const s of statements) out.push(await adapter.run(s));
    return out;
  } finally {
    await adapter.close();
  }
}

// ----------------------------------------------------------------------------- bulk loads

/** The names a load's address and its columns header carry: no character that could end either. */
const LOAD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

interface HttpAnswer {
  status: number;
  location: string | undefined;
  text: string;
}

/**
 * One PUT with Expect: 100-continue. The body goes only when the server asks for it; a server that
 * answers first (the frontend's redirect, a refusal) never receives it.
 */
/** A load's body: whole, or its bytes in order from a source that can be read again for a retry, with their length. */
type LoadBody = Buffer | { bytes: number; read: () => AsyncIterable<Buffer> };

function putLoad(url: URL, headers: Record<string, string>, body: LoadBody, ca: string | undefined): Promise<HttpAnswer> {
  const length = Buffer.isBuffer(body) ? body.length : body.bytes;
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    // The frontend's redirect names the user and password in the address: never used, never kept.
    target.username = '';
    target.password = '';
    const send = target.protocol === 'https:' ? https.request : http.request;
    const request = send(target, {
      method: 'PUT',
      headers: { ...headers, expect: '100-continue', 'content-length': String(length) },
      ...(ca === undefined ? {} : { ca, rejectUnauthorized: true }),
      timeout: (LOAD_TIMEOUT_S + 60) * 1000,
    });
    let sent = false;
    let settled = false;
    request.on('continue', () => {
      sent = true;
      if (Buffer.isBuffer(body)) {
        request.end(body);
        return;
      }
      // Streamed (ENG-688): read only once the engine has asked for it, written as it may take it.
      void (async () => {
        for await (const chunk of body.read()) {
          if (!request.write(chunk)) await new Promise<void>((drained) => request.once('drain', drained));
        }
        request.end();
      })().catch((error: unknown) => request.destroy(error as Error));
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        settled = true;
        if (!sent) request.destroy();
        resolve({ status: response.statusCode ?? 0, location: response.headers.location, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error('load timed out'), { code: 'ETIMEDOUT' })));
    request.on('error', (error) => {
      if (!settled) reject(Object.assign(error, { bodySent: sent }));
    });
  });
}

/** The engine's answer to a load, read for its outcome only: its message can quote a value. */
interface LoadAnswer {
  Status?: string;
  ExistingJobStatus?: string;
  NumberLoadedRows?: number;
  NumberFilteredRows?: number;
  NumberUnselectedRows?: number;
  Message?: string;
  status?: string;
  msg?: string;
}

export function loadFailure(answer: LoadAnswer, httpStatus: number): AppError {
  const message = answer.Message ?? answer.msg ?? '';
  const details = { operation: 'load', httpStatus, ...(answer.Status === undefined ? {} : { status: answer.Status }) };
  if (httpStatus === 401 || httpStatus === 403 || /\baccess denied\b|\bpermission denied\b|\bno privilege\b/i.test(message)) {
    return new AppError('forbidden', 'the Data Silo engine denied the load', { code: 'data_silo.denied', details });
  }
  if (/DATA_QUALITY_ERROR|too many filtered rows|cannot be converted/i.test(message)) {
    return new AppError('validation', 'the Data Silo engine refused a value in the load as invalid for its column', { code: 'data_silo.invalid', details });
  }
  if (/\bunknown (?:table|database)\b|\bdoes not exist\b/i.test(message)) {
    return new AppError('not_found', 'the Data Silo has no such table (load)', { code: 'data_silo.not_found', details });
  }
  return new AppError('upstream', 'the Data Silo engine failed the load', { code: 'data_silo.failed', details });
}

/**
 * A Stream Load: to the frontend, which redirects to a backend; the body goes to the backend only. The
 * label is made once and kept across retries, so a retry after an uncertain failure is answered
 * "Label Already Exists" for a load that landed, and that is success. Retried only where nothing landed
 * for certain or the label guards it.
 */
export async function streamLoad(options: DorisAdapterOptions, request: DorisLoad): Promise<void> {
  if (!LOAD_NAME.test(request.database) || !LOAD_NAME.test(request.table) || request.columns.some((c) => !LOAD_NAME.test(c))) {
    throw new AppError('validation', 'a Data Silo load names a table or column the load cannot carry', { code: 'data_silo.load_name' });
  }
  if (request.rows === 0) return;
  const tls = options.tls !== undefined;
  const scheme = tls ? 'https' : 'http';
  const frontend = new URL(`${scheme}://${options.host}:${options.httpPort}/api/${request.database}/${request.table}/_stream_load`);
  const label = `silo_${randomBytes(16).toString('hex')}`;
  const headers: Record<string, string> = {
    authorization: `Basic ${Buffer.from(`${options.user}:${options.password}`).toString('base64')}`,
    label,
    format: 'json',
    read_json_by_line: 'true',
    strict_mode: 'true',
    max_filter_ratio: '0',
    timeout: String(LOAD_TIMEOUT_S),
    columns: request.columns.join(','),
    ...(options.loadRedirect === undefined ? {} : { 'redirect-policy': options.loadRedirect }),
  };
  const body = Buffer.from(request.lines, 'utf8');
  const ca = options.tls?.ca;

  const attempt = async (): Promise<void> => {
    let answer = await putLoad(frontend, headers, body, ca);
    if (answer.status >= 300 && answer.status < 400) {
      if (answer.location === undefined) throw new AppError('upstream', 'the Data Silo engine redirected a load nowhere', { code: 'data_silo.failed', details: { operation: 'load' } });
      const backend = new URL(answer.location);
      // Decision 2, 20 December 2026: no plaintext fallback.
      if (tls && backend.protocol !== 'https:') {
        throw new AppError('configuration', 'the Data Silo engine redirected a load to a backend without TLS', { code: 'data_silo.load_insecure' });
      }
      answer = await putLoad(backend, headers, body, ca);
    }
    let parsed: LoadAnswer;
    try {
      parsed = JSON.parse(answer.text) as LoadAnswer;
    } catch {
      throw new AppError('upstream', 'the Data Silo engine answered a load unreadably', { code: 'data_silo.failed', details: { operation: 'load', httpStatus: answer.status } });
    }
    const status = parsed.Status;
    if (status === 'Label Already Exists') {
      // An earlier attempt of this load landed, or is still landing.
      if (parsed.ExistingJobStatus === 'FINISHED' || parsed.ExistingJobStatus === 'VISIBLE') return;
      throw new AppError('unavailable', 'the Data Silo engine is still finishing this load', { code: 'data_silo.load_in_progress', retryAfterSeconds: 5, details: { operation: 'load' } });
    }
    // Publish Timeout: committed, and visible shortly; the store checks what a merge reads.
    if (status === 'Success' || status === 'Publish Timeout') {
      const loaded = Number(parsed.NumberLoadedRows ?? -1);
      if (loaded !== request.rows || Number(parsed.NumberFilteredRows ?? 0) !== 0 || Number(parsed.NumberUnselectedRows ?? 0) !== 0) {
        throw new AppError('integrity', 'the Data Silo engine loaded a different number of rows than it was sent', {
          code: 'data_silo.load_count', details: { sent: request.rows, loaded },
        });
      }
      return;
    }
    throw loadFailure(parsed, answer.status);
  };

  try {
    await retry(attempt, {
      ...RETRY,
      // Refused before anything was sent, or dropped with the label guarding a repeat.
      retryable: (error) => {
        const code = (error as { code?: string }).code;
        return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE' || code === 'data_silo.load_in_progress';
      },
    });
  } catch (error) {
    throw dorisError(error, 'load');
  }
}

// ----------------------------------------------------------------------------- a file loaded (ENG-688)

/** A file loaded into a table (ENG-688): as its person's own engine user, strict, with the share of rows it may reject. */
export interface DorisFileLoad {
  database: string;
  table: string;
  format: 'csv' | 'json' | 'parquet';
  /** CSV: the separator, and whether its first line names its columns. Quoted as RFC 4180 has it. */
  csv?: { separator: ',' | '\t' | ';' | '|'; header: boolean } | undefined;
  /** JSON: one object a line, or one array of objects. */
  json?: { layout: 'lines' | 'array' } | undefined;
  /**
   * The columns the load fills, as the engine reads them straight into the table's columns of the same names (no
   * expression, so strict mode holds for every one: found on 4.2.0, 22 December 2026, a column filled through an
   * expression is not checked): CSV's in the file's order, a column left out named so (skip_<n>); JSON's in the order of
   * jsonPaths; Parquet's by the file's own column names.
   */
  columns: readonly string[];
  /** JSON only: the key each column is read from, in the columns' order. */
  jsonPaths?: readonly string[] | undefined;
  /** The share of rows that may be rejected: 0 (none) to 0.5. */
  maxRejectedShare: number;
  /**
   * The load's label, where the caller keeps one (a stream's batch, ENG-688): the engine takes a label once, so the same
   * load sent again after a failure lands at most once. Otherwise one is made for the load.
   */
  label?: string | undefined;
  body: LoadBody;
}

export interface DorisFileLoadOutcome {
  /** Whether it landed: within its share of rejected rows. */
  ok: boolean;
  rows: number;
  loaded: number;
  rejected: number;
  /** The engine's reasons for rejected rows, at most 20, each quoting its line: values from the person's own file. */
  reasons: string[];
  /** The engine's own words where it refused the load for another reason. */
  engineMessage: string | null;
}

const LOAD_SEPARATOR: Record<NonNullable<DorisFileLoad['csv']>['separator'], string> = { ',': ',', '\t': '\\x09', ';': ';', '|': '|' };
/** A column the load reads by name: what the engine's columns header can carry. */
const SOURCE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** The engine's reasons for rejected rows, from its error log at the backend the load reached: the first 20. */
async function rejectedReasons(errorUrl: string, backend: URL, auth: string, ca: string | undefined): Promise<string[]> {
  const url = new URL(errorUrl);
  // The log is named at the backend's own address, which the cell may not reach: read at the one the load reached.
  url.protocol = backend.protocol;
  url.host = backend.host;
  return new Promise((resolve) => {
    const get = url.protocol === 'https:' ? https.get : http.get;
    const request = get(url, { headers: { authorization: auth }, timeout: 30_000, ...(ca === undefined ? {} : { ca, rejectUnauthorized: true }) }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        if (size < 65_536) chunks.push(chunk);
        size += chunk.length;
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').split('\n').map((l) => l.trim()).filter((l) => l !== '').slice(0, 20).map((l) => l.slice(0, 500))));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve([]));
  });
}

/**
 * A file loaded into a table (ENG-688): a Stream Load as the given engine user, in one transaction, strict (a value
 * the engine cannot read as its column's type rejects the row), refused whole beyond its share of rejected rows. The
 * engine's reasons are read back for the person. A data-quality refusal is an outcome; anything else is thrown.
 */
export async function fileLoad(options: DorisAdapterOptions, request: DorisFileLoad): Promise<DorisFileLoadOutcome> {
  if (!LOAD_NAME.test(request.database) || !LOAD_NAME.test(request.table) || request.columns.some((c) => !SOURCE_NAME.test(c))
    || (request.label !== undefined && !/^silo_[A-Za-z0-9_]{1,100}$/.test(request.label))
    || request.jsonPaths?.some((p) => !SOURCE_NAME.test(p)) === true) {
    throw new AppError('validation', 'a Data Silo load names a table or column the load cannot carry', { code: 'data_silo.load_name' });
  }
  if (request.format === 'json' && request.jsonPaths?.length !== request.columns.length) {
    throw new AppError('validation', 'a JSON load reads one key for each column', { code: 'data_silo.load_name' });
  }
  const share = Math.max(0, Math.min(0.5, request.maxRejectedShare));
  const tls = options.tls !== undefined;
  const scheme = tls ? 'https' : 'http';
  const frontend = new URL(`${scheme}://${options.host}:${options.httpPort}/api/${request.database}/${request.table}/_stream_load`);
  const auth = `Basic ${Buffer.from(`${options.user}:${options.password}`).toString('base64')}`;
  const headers: Record<string, string> = {
    authorization: auth,
    label: request.label ?? `silo_${randomBytes(16).toString('hex')}`,
    strict_mode: 'true',
    max_filter_ratio: String(share),
    timeout: String(LOAD_TIMEOUT_S),
    columns: request.columns.join(','),
    ...(options.loadRedirect === undefined ? {} : { 'redirect-policy': options.loadRedirect }),
  };
  if (request.format === 'csv') {
    headers['format'] = request.csv?.header === false ? 'csv' : 'csv_with_names';
    headers['column_separator'] = LOAD_SEPARATOR[request.csv?.separator ?? ','];
    headers['enclose'] = '"';
    headers['escape'] = '"';
  } else if (request.format === 'json') {
    headers['format'] = 'json';
    if ((request.json?.layout ?? 'lines') === 'lines') headers['read_json_by_line'] = 'true';
    else headers['strip_outer_array'] = 'true';
    headers['jsonpaths'] = JSON.stringify(request.jsonPaths!.map((key) => `$.${key}`));
  } else {
    headers['format'] = 'parquet';
  }
  const ca = options.tls?.ca;
  const attempt = async (): Promise<DorisFileLoadOutcome> => {
    let backend = frontend;
    let answer = await putLoad(frontend, headers, request.body, ca);
    if (answer.status >= 300 && answer.status < 400) {
      if (answer.location === undefined) throw new AppError('upstream', 'the Data Silo engine redirected a load nowhere', { code: 'data_silo.failed', details: { operation: 'load' } });
      backend = new URL(answer.location);
      if (tls && backend.protocol !== 'https:') {
        throw new AppError('configuration', 'the Data Silo engine redirected a load to a backend without TLS', { code: 'data_silo.load_insecure' });
      }
      answer = await putLoad(backend, headers, request.body, ca);
    }
    let parsed: LoadAnswer & { NumberTotalRows?: number; ErrorURL?: string };
    try {
      parsed = JSON.parse(answer.text) as typeof parsed;
    } catch {
      throw new AppError('upstream', 'the Data Silo engine answered a load unreadably', { code: 'data_silo.failed', details: { operation: 'load', httpStatus: answer.status } });
    }
    if (parsed.Status === 'Label Already Exists') {
      if (parsed.ExistingJobStatus === 'FINISHED' || parsed.ExistingJobStatus === 'VISIBLE') {
        return { ok: true, rows: -1, loaded: -1, rejected: 0, reasons: [], engineMessage: null };
      }
      throw new AppError('unavailable', 'the Data Silo engine is still finishing this load', { code: 'data_silo.load_in_progress', retryAfterSeconds: 5, details: { operation: 'load' } });
    }
    const counts = { rows: Number(parsed.NumberTotalRows ?? 0), loaded: Number(parsed.NumberLoadedRows ?? 0), rejected: Number(parsed.NumberFilteredRows ?? 0) };
    const reasons = parsed.ErrorURL === undefined ? [] : await rejectedReasons(parsed.ErrorURL, backend, auth, ca);
    if (parsed.Status === 'Success' || parsed.Status === 'Publish Timeout') return { ok: true, ...counts, reasons, engineMessage: null };
    const message = parsed.Message ?? parsed.msg ?? '';
    if (/DATA_QUALITY_ERROR|too many filtered rows/i.test(message)) return { ok: false, ...counts, reasons, engineMessage: null };
    if (answer.status === 401 || answer.status === 403 || /access denied|permission denied|no privilege/i.test(message)) throw loadFailure(parsed, answer.status);
    // Another refusal of the file itself (a malformed file, a type the format cannot hold): the engine's words.
    if (parsed.Status === 'Fail') return { ok: false, ...counts, reasons, engineMessage: message.replace(/^\[[A-Z_]+\]/, '').trim().slice(0, 2000) };
    throw loadFailure(parsed, answer.status);
  };
  try {
    return await retry(attempt, {
      ...RETRY,
      retryable: (error) => {
        const code = (error as { code?: string }).code;
        return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE' || code === 'data_silo.load_in_progress';
      },
    });
  } catch (error) {
    throw dorisError(error, 'load');
  }
}

// ----------------------------------------------------------------------------- the engine, per organisation

/**
 * The cell's Data Silo engine (ENG-676): its administrator, which only provisions (the engine's guards,
 * vaults, databases, users, purge), and each organisation's own user, which every Warehouse operation
 * for that organisation runs as. The engine itself then keeps one organisation out of another's
 * database and vault, whatever Silo sends.
 *
 * An organisation's password is derived from the cell's secret and the user's name, never stored, so
 * the provisioner and every Warehouse service arrive at the same one. It reaches the engine only when
 * the user is made, as a literal the engine masks in its logs (checked on 4.2.0, 20 December 2026).
 */
/**
 * Where organisations run in the engine (ENG-676; Tommy, 22 December 2026, D-20). Each workload group costs every backend
 * at least 30 threads and about 1.7 MB (84 threads, ~5 MB as the engine makes it), so a shared cell does not give each
 * organisation its own: they share one per plan, unless staff give one its own.
 */
export interface DataSiloPlacement {
  /** A shared (commercial) cell: organisations share their plan's workload group. Otherwise each has its own. */
  shared: boolean;
  /** The most workload groups the engine holds, its own included; Silo raises the engine's limit to this when it is lower. */
  maxGroups: number;
  /** Each group's share of the compute group. */
  limits: { cpuPercent: number; memoryPercent: number };
}

export interface DataSiloEngine {
  readonly admin: DorisAdapter;
  /** Where organisations run in it (D-20). */
  readonly placement: DataSiloPlacement;
  /** The compute group the cell's Data Silos run on. */
  readonly computeGroup: string;
  /** From how many rows a Warehouse write is a bulk load (ENG-679); the store's default when absent. */
  readonly bulkRows: number | undefined;
  /** The organisation's own connection, as its user (named as its database). */
  forOrganisation(user: string): DorisAdapter;
  /** The password the organisation's user is made with. */
  passwordOf(user: string): string;
  /** A person's own statement, as their own engine user (ENG-687). */
  runAuthored(request: AuthoredRequest): Promise<AuthoredOutcome>;
  /** A query's rows in batches, as a given engine user, for an export (ENG-703). */
  readAs(request: DorisReadRequest): Promise<{ columns: { name: string; type: string }[]; rows: number }>;
  /** Statements the generator rendered, as a person's own engine user: what they may see. */
  runAs(who: { user: string; password: string }, statements: readonly DorisStatement[]): Promise<DorisOutcome[]>;
  /** A file loaded into a table as a person's own engine user (ENG-688); absent where the frontend's HTTP port is not configured. */
  loadFileAs?(who: { user: string; password: string }, request: DorisFileLoad): Promise<DorisFileLoadOutcome>;
  close(): Promise<void>;
}

export interface DataSiloEngineOptions extends Omit<DorisAdapterOptions, 'connections'> {
  /** The cell's secret the organisations' passwords are derived from. */
  userKey: string;
  /** Where organisations run (D-20); by default each in its own group, as in a dedicated cell. */
  placement?: Partial<DataSiloPlacement> | undefined;
  computeGroup: string;
  bulkRows?: number | undefined;
  /** Organisations whose connections are kept open at once; the least recently used closes past it. */
  openOrganisations?: number;
}

/** An organisation user's password: 32 characters of base64url, from the cell's secret. */
export function derivedPassword(userKey: string, user: string): string {
  return createHmac('sha256', userKey).update(`data-silo-user:${user}`).digest('base64url').slice(0, 32);
}

export function createDataSiloEngine(options: DataSiloEngineOptions): DataSiloEngine {
  const { userKey, computeGroup, bulkRows, openOrganisations = 64, placement: placed, ...connection } = options;
  const placement: DataSiloPlacement = {
    shared: placed?.shared ?? false, maxGroups: placed?.maxGroups ?? 24, limits: placed?.limits ?? { cpuPercent: 50, memoryPercent: 50 },
  };
  const admin = createDorisAdapter({ ...connection, connections: 4 });
  const open = new Map<string, DorisAdapter>();
  return {
    admin,
    placement,
    computeGroup,
    bulkRows,
    forOrganisation(user) {
      const had = open.get(user);
      if (had !== undefined) {
        // Most recently used last.
        open.delete(user);
        open.set(user, had);
        return had;
      }
      const made = createDorisAdapter({ ...connection, user, password: derivedPassword(userKey, user), connections: 4 });
      open.set(user, made);
      if (open.size > openOrganisations) {
        const [oldest, adapter] = open.entries().next().value as [string, DorisAdapter];
        open.delete(oldest);
        void adapter.close();
      }
      return made;
    },
    passwordOf: (user) => derivedPassword(userKey, user),
    runAuthored: (request) => runAuthored(connection, request),
    readAs: (request) => readAs(connection, request),
    runAs: (who, statements) => runAs(connection, who, statements),
    ...(connection.httpPort === undefined ? {} : { loadFileAs: (who: { user: string; password: string }, request: DorisFileLoad) => fileLoad({ ...connection, ...who }, request) }),
    async close() {
      await Promise.all([admin.close(), ...[...open.values()].map((a) => a.close())]);
      open.clear();
    },
  };
}
