// The SQL protocol engine (spec 14.4, 14.5): customer databases, through the Silo Agent. One
// generated statement per step, the native part computed by the database. The agent holds
// the login and runs the statement; the engine sends it, reads rows keyed by field, and
// classifies a failure by its SQLSTATE, after the manifest's own rules. A manifest whose
// transport names a Silo store (66.5) is read the same way, the statement run in the cell's
// own store instead of through an agent; a cloud warehouse's (Snowflake, Databricks, BigQuery),
// from the cell over its statement API (statementApi.protocol.ts).

import type { ErrorMeaning, FieldType } from '../../../../contracts/connect/manifest.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { SourceSqlError } from '../../agent.service.ts';
import { checkDeadline, classify, coerce, rowsBound, SourceError, withRetries, type ErrorInput, type ProtocolEngine, type ReadContext, type Row } from '../../engine.service.ts';
import { isDialect, isStatementApiDialect } from './checks.protocol.ts';
import { selectStatement } from './query.protocol.ts';
import { statementRows } from './statementApi.protocol.ts';
import { lakeRows } from './lake.protocol.ts';

/** SQLSTATE classes (ISO 9075 and the common extensions) as meanings. */
export function sqlStandard(input: ErrorInput): ErrorMeaning | undefined {
  const state = input.sqlstate;
  if (state === '') return undefined;
  if (state.startsWith('28') || state === '42501') return 'auth';
  if (state === '42P01' || state === '42S02' || state === '42704') return 'not_found';
  if (state.startsWith('23') || state.startsWith('40')) return state === '40001' || state === '40P01' ? 'upstream' : 'conflict';
  if (state.startsWith('22') || state.startsWith('42')) return 'validation';
  if (state === '54000' || state === '54001') return 'bounds';
  return 'upstream';
}

/**
 * D326: the customer's connection a Silo is kept in, as its own context. It speaks the Silo
 * source's grammar, and is reached through an agent or a statement API: anything else is refused.
 */
async function keptStore(ctx: ReadContext, connectionId: string, dialect: string): Promise<ReadContext> {
  if (ctx.keptIn === undefined) throw new AppError('integrity', 'this read cannot reach the store the Silo is kept in', { code: 'silo_store.unreachable' });
  const kept = await ctx.keptIn(connectionId);
  if (kept.manifest.protocol.kind !== 'sql' || kept.manifest.protocol.dialect !== dialect) {
    throw new AppError('integrity', 'the Silo\'s source and the store it is kept in speak different grammars', { code: 'silo_store.dialect_differs' });
  }
  if (!isStatementApiDialect(dialect) && kept.connection.agentPoolId === null) {
    throw new AppError('integrity', 'the store a Silo is kept in is reached through its agent, and names none', { code: 'connection.agent_pool_missing' });
  }
  return kept;
}

export const sqlEngine: ProtocolEngine = {
  async read(ctx, object, native, fields) {
    if (ctx.manifest.protocol.kind !== 'sql' || !isDialect(ctx.manifest.protocol.dialect)) {
      throw new AppError('integrity', 'the manifest names no grammar of the SQL engine', { code: 'manifest.dialect_unknown' });
    }
    const store = ctx.manifest.transport.store;
    if (store === undefined && ctx.manifest.transport.viaAgent && ctx.connection.agentPoolId === null) {
      throw new AppError('integrity', 'an agent connection has no agent pool', { code: 'connection.agent_pool_missing' });
    }
    const dialect = ctx.manifest.protocol.dialect;
    const fetch = native.limit ?? ctx.maxRows + 1;
    const statement = selectStatement(dialect, object, native, fields, fetch);
    // D326: a Silo kept in one of the customer's databases or warehouses is read there, as that connection;
    // one kept in their lake (stage 3) is read from its Parquet files, its plan computed here.
    const kept = store?.connectionId === undefined ? undefined : await keptStore(ctx, store.connectionId, dialect);
    const { rows } = store?.lake === true ? { rows: await lakeRows(ctx, store.siloId, object, native) } : await withRetries(ctx, async () => {
      checkDeadline(ctx);
      if (kept !== undefined) {
        if (isStatementApiDialect(dialect)) return statementRows(kept, dialect, statement, fetch);
        try {
          return await kept.agent.query({
            organisationId: kept.connection.organisationId, connectionId: kept.connection.id, agentPoolId: kept.connection.agentPoolId!,
            dialect, statement, maxRows: fetch, timeoutMs: Math.max(1, Math.floor(ctx.deadline - performance.now())), signal: ctx.signal,
          });
        } catch (error) {
          if (!(error instanceof SourceSqlError)) throw error;
          const meaning = await classify(kept.manifest, { status: 0, headers: {}, body: null, sqlstate: error.sqlstate }, sqlStandard, ctx.now);
          throw new SourceError(meaning?.meaning ?? 'upstream', { sqlstate: error.sqlstate }, meaning?.retryAfterMs);
        }
      }
      if (store !== undefined) {
        const dataset = object.source.kind === 'sql' ? object.source.schema : undefined;
        if (dataset === undefined) throw new AppError('integrity', 'a Silo object names its dataset', { code: 'manifest.silo_dataset_missing' });
        return ctx.siloStore.query({
          organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, siloId: store.siloId, dataset, statement, maxRows: fetch,
          signal: ctx.signal,
        });
      }
      // A cloud warehouse: its statement API, from the cell, with the connection's own credentials.
      if (!ctx.manifest.transport.viaAgent) return statementRows(ctx, dialect, statement, fetch);
      try {
        return await ctx.agent.query({
          organisationId: ctx.connection.organisationId, connectionId: ctx.connection.id, agentPoolId: ctx.connection.agentPoolId!,
          dialect, statement, maxRows: fetch, timeoutMs: Math.max(1, Math.floor(ctx.deadline - performance.now())), signal: ctx.signal,
        });
      } catch (error) {
        if (!(error instanceof SourceSqlError)) throw error;
        const meaning = await classify(ctx.manifest, { status: 0, headers: {}, body: null, sqlstate: error.sqlstate }, sqlStandard, ctx.now);
        throw new SourceError(meaning?.meaning ?? 'upstream', { sqlstate: error.sqlstate }, meaning?.retryAfterMs);
      }
    });
    ctx.stats.pages += 1;
    ctx.stats.sourceRows += rows.length;
    if (native.limit === null && rows.length > ctx.maxRows) throw rowsBound(ctx);

    const types = new Map(object.fields.map((f) => [f.name, f.type]));
    const window = native.aggregate?.window;
    const columns = native.aggregate === null ? fields.map((f) => f.name)
      : [...(window === undefined ? [] : [window.as]), ...native.aggregate.groupBy, ...native.aggregate.measures.map((m) => m.as)];
    // count is an integer, sum and avg numbers, min and max the type of their field; a window's start (D311) a number of milliseconds.
    const measures = new Map<string, FieldType | 'json'>((native.aggregate?.measures ?? []).map((m) => [m.as,
      m.fn === 'count' ? 'integer' as const : m.fn === 'sum' || m.fn === 'avg' ? 'number' as const : types.get(m.field!) ?? 'json']));
    if (window !== undefined) measures.set(window.as, 'number');
    const keyed = fields.filter((f) => f.key !== undefined);
    return rows.map((source): Row => {
      const row: Row = {};
      for (const name of columns) {
        const value = source[name];
        // A database may return a count or sum as text (a numeric beyond a double); coerce reads it.
        row[name] = coerce(value, measures.get(name) ?? types.get(name) ?? 'json', ctx.stats);
      }
      // ENG-783: a key of several columns, its columns' values joined; none where any of them is empty.
      if (native.aggregate === null) {
        for (const f of keyed) {
          const parts = f.key!.map((k) => source[k]);
          row[f.name] = parts.some((x) => x === null || x === undefined) ? null
            : parts.reduce<string>((key, x, i) => `${i === 0 ? '' : `${key}|`}${x instanceof Date ? x.toISOString() : String(x)}`, '');
        }
      }
      return row;
    });
  },
};
