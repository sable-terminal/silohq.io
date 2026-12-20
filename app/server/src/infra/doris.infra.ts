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

import { createHmac } from 'node:crypto';
import mysql, { type Pool, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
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

export interface DorisAdapter {
  run(statement: DorisStatement, options?: DorisRunOptions): Promise<DorisOutcome>;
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
}

export const DORIS_MAX_ROWS = 100_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const RETRY = { attempts: 3, baseDelayMs: 300, maxDelayMs: 3_000 };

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
    async close() {
      await pool.end();
    },
  };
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
export interface DataSiloEngine {
  readonly admin: DorisAdapter;
  /** The compute group the cell's Data Silos run on. */
  readonly computeGroup: string;
  /** The organisation's own connection, as its user (named as its database). */
  forOrganisation(user: string): DorisAdapter;
  /** The password the organisation's user is made with. */
  passwordOf(user: string): string;
  close(): Promise<void>;
}

export interface DataSiloEngineOptions extends Omit<DorisAdapterOptions, 'connections'> {
  /** The cell's secret the organisations' passwords are derived from. */
  userKey: string;
  computeGroup: string;
  /** Organisations whose connections are kept open at once; the least recently used closes past it. */
  openOrganisations?: number;
}

/** An organisation user's password: 32 characters of base64url, from the cell's secret. */
export function derivedPassword(userKey: string, user: string): string {
  return createHmac('sha256', userKey).update(`data-silo-user:${user}`).digest('base64url').slice(0, 32);
}

export function createDataSiloEngine(options: DataSiloEngineOptions): DataSiloEngine {
  const { userKey, computeGroup, openOrganisations = 64, ...connection } = options;
  const admin = createDorisAdapter({ ...connection, connections: 4 });
  const open = new Map<string, DorisAdapter>();
  return {
    admin,
    computeGroup,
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
    async close() {
      await Promise.all([admin.close(), ...[...open.values()].map((a) => a.close())]);
      open.clear();
    },
  };
}
