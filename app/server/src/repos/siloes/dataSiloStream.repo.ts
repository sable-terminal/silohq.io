// Data access for siloes.data_silo_streams, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloStreamTable,
  type DataSiloStream,
  type DataSiloStreamChanges,
  type NewDataSiloStream,
} from '../../models/siloes/dataSiloStream.model.ts';

/** A batch's outcome on its stream: counts added, offsets moved on, and when it looks again. */
export interface StreamProgress {
  offsets: { partition: number; offset: string }[];
  rowsLoaded: number;
  rowsRejected: number;
  messagesExpired: number;
  batchLoaded: boolean;
  nextRunAt: string;
}

export const dataSiloStreamRepo = {
  insert(db: Queryable, row: NewDataSiloStream): Promise<DataSiloStream> {
    return insertRow(db, dataSiloStreamTable, row);
  },

  findById(db: Queryable, id: DataSiloStream['id']): Promise<DataSiloStream | undefined> {
    return findRow(db, dataSiloStreamTable, { id });
  },

  update(
    db: Queryable,
    id: DataSiloStream['id'],
    changes: DataSiloStreamChanges,
  ): Promise<DataSiloStream | undefined> {
    return updateRow(db, dataSiloStreamTable, { id }, changes);
  },

  /** The organisation's streams, or one member's, newest first; stopped ones after the rest. */
  async list(db: Queryable, membershipId: string | null, limit: number): Promise<DataSiloStream[]> {
    const { rows } = await db.query(
      `select ${dataSiloStreamTable.select} from siloes.data_silo_streams
       where ($1::uuid is null or membership_id = $1)
       order by (status = 'stopped'), created_at desc, id desc limit $2`,
      [membershipId, Math.max(1, Math.min(limit, 200))]);
    return rows as DataSiloStream[];
  },

  /** Whether a stream not stopped already fills the table. */
  async fillsTable(db: Queryable, databaseId: string, tableName: string): Promise<boolean> {
    const { rows } = await db.query(
      `select 1 from siloes.data_silo_streams where database_id = $1 and lower(table_name) = lower($2) and status <> 'stopped' limit 1`,
      [databaseId, tableName]);
    return rows.length > 0;
  },

  /** Streams due a batch, across organisations, taken for holdSeconds: identifiers only (security definer). */
  async claimDue(db: Queryable, now: string, holdSeconds: number, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id, id from siloes.claim_data_silo_streams($1, $2, $3)', [now, holdSeconds, limit]);
    return (rows as { organisation_id: string; id: string }[]).map((r) => ({ organisationId: r.organisation_id, id: r.id }));
  },

  /** A batch's outcome: its counts added, the offsets moved on, the hold let go. Only while it still runs. */
  async progress(db: Queryable, id: string, p: StreamProgress): Promise<DataSiloStream | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_streams
       set offsets = $2::jsonb, rows_loaded = rows_loaded + $3, rows_rejected = rows_rejected + $4, messages_expired = messages_expired + $5,
           batches_loaded = batches_loaded + case when $6 then 1 else 0 end, last_batch_at = case when $6 then now() else last_batch_at end,
           next_run_at = $7, claimed_until = null, failure_code = null, failure_message = null
       where id = $1 and status = 'running'
       returning ${dataSiloStreamTable.select}`,
      [id, JSON.stringify(p.offsets), p.rowsLoaded, p.rowsRejected, p.messagesExpired, p.batchLoaded, p.nextRunAt]);
    return rows[0] as DataSiloStream | undefined;
  },

  /** Paused: by a person, by the compute allowance, or by a batch that failed (with why). The hold let go. */
  async pause(db: Queryable, id: string, by: 'person' | 'compute' | 'failure', nextRunAt: string, failure?: { code: string; message: string }): Promise<DataSiloStream | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_streams
       set status = 'paused', paused_by = $2, next_run_at = $3, claimed_until = null,
           failure_code = coalesce($4, failure_code), failure_message = coalesce($5, failure_message)
       where id = $1 and status <> 'stopped'
       returning ${dataSiloStreamTable.select}`,
      [id, by, nextRunAt, failure?.code ?? null, failure?.message ?? null]);
    return rows[0] as DataSiloStream | undefined;
  },

  /** Running again, its last failure cleared. */
  async resume(db: Queryable, id: string): Promise<DataSiloStream | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_streams
       set status = 'running', paused_by = null, failure_code = null, failure_message = null, next_run_at = now(), claimed_until = null
       where id = $1 and status = 'paused'
       returning ${dataSiloStreamTable.select}`,
      [id]);
    return rows[0] as DataSiloStream | undefined;
  },

  /** Stopped for good: it reads nothing more, and its table may be filled by another. */
  async stop(db: Queryable, id: string): Promise<DataSiloStream | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_streams set status = 'stopped', paused_by = null, stopped_at = now(), claimed_until = null
       where id = $1 and status <> 'stopped'
       returning ${dataSiloStreamTable.select}`,
      [id]);
    return rows[0] as DataSiloStream | undefined;
  },

  /** The hold let go without a batch: it looks again at nextRunAt, with the problem it met, if one. */
  async release(db: Queryable, id: string, nextRunAt: string, problem?: { code: string; message: string }): Promise<void> {
    await db.query(
      `update siloes.data_silo_streams set claimed_until = null, next_run_at = $2,
         failure_code = case when status = 'running' then $3 else failure_code end,
         failure_message = case when status = 'running' then $4 else failure_message end
       where id = $1`,
      [id, nextRunAt, problem?.code ?? null, problem?.message ?? null]);
  },

  /** Running again past a batch that could not be loaded: the offsets moved past it, its messages counted as passed over. */
  async resumePast(db: Queryable, id: string, offsets: { partition: number; offset: string }[], skipped: number): Promise<DataSiloStream | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_streams
       set status = 'running', paused_by = null, failure_code = null, failure_message = null, next_run_at = now(), claimed_until = null,
           offsets = $2::jsonb, messages_skipped = messages_skipped + $3
       where id = $1 and status = 'paused'
       returning ${dataSiloStreamTable.select}`,
      [id, JSON.stringify(offsets), skipped]);
    return rows[0] as DataSiloStream | undefined;
  },
};
