// D326: a kept Silo's statements run on the customer's database or warehouse, and the check before
// one is chosen (contracts/connect-runtime/siloStore.contract.ts). The store is reached as its own
// reads and writes are: through the Silo Agent, every call's statements in one transaction on an
// execution grant signed for exactly them (10.4), which the caller obtains; or over the statement
// API of Snowflake, Databricks or BigQuery, one statement after another, as their writes are (D349).
//
// A failure is said by what the system said (its SQLSTATE, or the meaning the engine gave it),
// never by what was sent.

import type { SignedExecutionGrant } from '../../../../contracts/actions/grant.contract.ts';
import type { StoreCheckStep, StoreColumn, StoreOperation, StoreRead } from '../../../../contracts/connect-runtime/siloStore.contract.ts';
import { AppError, isAppError } from '../../../../utils/errors.util.ts';
import type { Dialect, RenderedSql } from '../../../../utils/sqlBuilder.util.ts';
import { SourceSqlError } from '../../agent.service.ts';
import { SourceError, type ReadContext } from '../../engine.service.ts';
import { isDialect, isStatementApiDialect } from './checks.protocol.ts';
import { statementExecute, statementRows } from './statementApi.protocol.ts';
import { checkReadBack, STORE_DIALECTS, storeReadStatement, storeStatements, storeValueFrom } from './store.protocol.ts';

/** The grant for exactly these statements, as the agent receives them: the caller asks actions and checks it. */
export type Authorise = (sent: { text: string; values: unknown[] }[]) => Promise<SignedExecutionGrant>;

/** Statements one call may run: a grant covers at most this many (contracts/actions/grant.contract.ts). */
const MAX_STATEMENTS = 1_000;

/**
 * The connection's grammar, where it is one a Silo's rows may be kept in and the connection reaches
 * it: a database through its agent, a warehouse over its statement API.
 */
export function storeDialectOf(ctx: ReadContext): Dialect {
  const manifest = ctx.manifest;
  if (manifest.transport.store !== undefined) {
    throw new AppError('validation', 'a Silo is kept in one of your own systems, never in another Silo', { code: 'silo_store.store_is_silo' });
  }
  const dialect = manifest.protocol.kind === 'sql' ? manifest.protocol.dialect : undefined;
  if (dialect === undefined || !isDialect(dialect) || !STORE_DIALECTS.includes(dialect)) {
    throw new AppError('validation', 'rows are kept in a database or warehouse connection (Postgres, MySQL, SQL Server, Oracle, Snowflake, Databricks or BigQuery)', {
      code: 'silo_store.not_a_database',
    });
  }
  if (!isStatementApiDialect(dialect) && (!manifest.transport.viaAgent || ctx.connection.agentPoolId === null)) {
    throw new AppError('validation', 'a database is reached through its Silo Agent, and this connection names none', { code: 'silo_store.no_agent' });
  }
  return dialect;
}

/** What the system said, in words for the person, never a value. */
export function problemOf(error: unknown): { problem: string; code: string } {
  if (error instanceof SourceSqlError) {
    const state = error.sqlstate;
    if (state === '3F000' || state === '3D000') return { problem: 'there is no such schema in that database', code: `sqlstate.${state}` };
    if (state === '42501' || state.startsWith('28')) return { problem: 'Silo\'s login may not do this in that schema', code: `sqlstate.${state}` };
    if (state === '42P07' || state === '42S01') return { problem: 'a table of that name is already there', code: `sqlstate.${state}` };
    return { problem: `the database refused it (SQLSTATE ${state})`, code: `sqlstate.${state}` };
  }
  if (error instanceof SourceError) {
    const said: Record<string, string> = {
      auth: 'the system refused Silo\'s login, or the login may not do this there',
      not_found: 'the schema or table was not found',
      validation: 'the system refused the statement',
      conflict: 'the system refused it as a conflict',
      bounds: 'the system refused it as too large',
      upstream: 'the system did not answer',
    };
    return { problem: said[error.meaning] ?? 'the system refused it', code: error.code };
  }
  if (isAppError(error)) return { problem: error.message, code: error.code };
  return { problem: 'something went wrong', code: 'silo_store.failed' };
}

/** The statements, run: in one transaction through the agent on their grant, or one after another over a statement API. */
async function run(ctx: ReadContext, dialect: Dialect, statements: RenderedSql[], authorise: Authorise): Promise<{ counts: (number | null)[]; transactional: boolean }> {
  if (statements.length > MAX_STATEMENTS) {
    throw new AppError('bounds', 'more statements than one call runs', { code: 'silo_store.too_many_statements', details: { limit: MAX_STATEMENTS } });
  }
  if (isStatementApiDialect(dialect)) {
    const counts: (number | null)[] = [];
    for (const statement of statements) counts.push((await statementExecute(ctx, dialect, statement)).affected);
    return { counts, transactional: false };
  }
  if (ctx.agent.transaction === undefined) throw new AppError('source_unreachable', 'no Silo Agent of the connection\'s pool takes writes', { code: 'agent.unavailable' });
  const sent = statements.map((s) => ({ text: s.text, values: s.values }));
  const grant = await authorise(sent);
  const out = await ctx.agent.transaction({
    organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId!, dialect,
    statements: sent, timeoutMs: Math.max(1, Math.floor(ctx.deadline - performance.now())), signal: ctx.signal, grant,
  });
  return { counts: out.rowCounts, transactional: true };
}

/** Silo's operations on its tables in the schema, in one call; what each changed, where the system says. */
export async function runOperations(ctx: ReadContext, schema: string, operations: StoreOperation[], authorise: Authorise)
  : Promise<{ results: { affected: number | null }[]; transactional: boolean }> {
  const dialect = storeDialectOf(ctx);
  const perOperation = operations.map((op) => storeStatements(dialect, schema, op));
  const ran = await run(ctx, dialect, perOperation.flat(), authorise);
  let at = 0;
  const results = perOperation.map((statements) => {
    let affected: number | null = 0;
    for (let i = 0; i < statements.length; i += 1) {
      const count = ran.counts[at++];
      affected = affected === null || count === null || count === undefined ? null : affected + count;
    }
    return { affected };
  });
  return { results, transactional: ran.transactional };
}

/** A statement's rows: through the agent as one query, or over the statement API; at most maxRows. */
async function rowsOf(ctx: ReadContext, dialect: Dialect, statement: RenderedSql, maxRows: number): Promise<Record<string, unknown>[]> {
  if (isStatementApiDialect(dialect)) return (await statementRows(ctx, dialect, statement, maxRows)).rows;
  return (await ctx.agent.query({
    organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId!, dialect,
    statement, maxRows, timeoutMs: Math.max(1, Math.floor(ctx.deadline - performance.now())), signal: ctx.signal,
  })).rows;
}

/** A column of a row as the system named it: Silo's names are quoted, but some systems give them back in capitals. */
const cell = (row: Record<string, unknown>, name: string): unknown => (name in row ? row[name] : row[name.toUpperCase()]);

/** One of Silo's reads of its tables in the schema: each value as its column type gives it (store.protocol.ts storeValueFrom). */
export async function readOperation(ctx: ReadContext, schema: string, read: StoreRead): Promise<{ rows: Record<string, unknown>[]; count: number | null }> {
  const dialect = storeDialectOf(ctx);
  const statement = storeReadStatement(dialect, schema, read);
  if (read.op === 'count_rows') {
    const rows = await rowsOf(ctx, dialect, statement, 1);
    const n = Number(rows[0] === undefined ? Number.NaN : cell(rows[0], 'n'));
    if (!Number.isInteger(n) || n < 0) throw new AppError('integrity', 'the count read back is not a count', { code: 'silo_store.read_type', details: { column: 'n', type: 'integer' } });
    return { rows: [], count: n };
  }
  const raw = await rowsOf(ctx, dialect, statement, read.limit);
  const rows = raw.map((row) => Object.fromEntries(read.columns.map((c) => [c.name, storeValueFrom(c, cell(row, c.name))])));
  return { rows, count: null };
}

type CheckStep = { step: StoreCheckStep; ok: boolean; problem: string | null; code: string | null };

const CHECK_COLUMNS: StoreColumn[] = [
  { name: '_row_ref', type: 'string', required: true },
  { name: '_file_id', type: 'string', required: true },
  { name: '_received_at', type: 'timestamp', required: true },
  { name: 'value', type: 'string', required: false },
];
const CHECK_VALUE = 'Silo store check';

/**
 * After the connection: a scratch table made in the schema, a row written, read back and removed,
 * and the table dropped. A step that fails stops the check, and the scratch table is dropped
 * where it was made, so nothing is left behind.
 */
export async function checkStore(ctx: ReadContext, schema: string, scratch: { table: string; rowRef: string; fileId: string }, authorise: Authorise)
  : Promise<{ ok: boolean; steps: CheckStep[] }> {
  const dialect = storeDialectOf(ctx);
  const steps: CheckStep[] = [];
  const receivedAt = new Date().toISOString();
  const once = (op: StoreOperation) => run(ctx, dialect, storeStatements(dialect, schema, op), authorise);
  let made = false;
  const attempt = async (step: StoreCheckStep, work: () => Promise<void>): Promise<boolean> => {
    try {
      await work();
      steps.push({ step, ok: true, problem: null, code: null });
      return true;
    } catch (error) {
      steps.push({ step, ok: false, ...problemOf(error) });
      return false;
    }
  };
  const ok = await attempt('create_table', async () => {
    await once({ op: 'create_table', table: scratch.table, columns: CHECK_COLUMNS });
    made = true;
  })
    && await attempt('write_row', async () => {
      await once({ op: 'insert_rows', table: scratch.table, columns: CHECK_COLUMNS, rows: [[scratch.rowRef, scratch.fileId, receivedAt, CHECK_VALUE]] });
    })
    && await attempt('read_back', async () => {
      const rows = await rowsOf(ctx, dialect, checkReadBack(dialect, schema, scratch.table, scratch.rowRef), 2);
      const row = rows.length === 1 ? rows[0]! : undefined;
      const read = (name: string): unknown => (row === undefined ? undefined : cell(row, name));
      if (read('row_ref') !== scratch.rowRef || read('value') !== CHECK_VALUE) {
        throw new AppError('integrity', 'the row read back is not the row written', { code: 'silo_store.read_back_differs' });
      }
    })
    && await attempt('remove_row', async () => {
      const out = await once({ op: 'delete_file_rows', table: scratch.table, fileId: scratch.fileId, receivedAt });
      if (out.counts[0] !== null && out.counts[0] !== undefined && out.counts[0] !== 1) {
        throw new AppError('integrity', 'removing the row did not remove exactly the row written', { code: 'silo_store.remove_differs' });
      }
    })
    && await attempt('drop_table', async () => {
      await once({ op: 'drop_table', table: scratch.table });
      made = false;
    });
  if (made) await once({ op: 'drop_table', table: scratch.table }).catch(() => undefined);
  return { ok, steps };
}
