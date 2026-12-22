// Data access for siloes.data_silo_stream_batches, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloStreamBatchTable,
  type DataSiloStreamBatch,
  type DataSiloStreamBatchChanges,
  type NewDataSiloStreamBatch,
} from '../../models/siloes/dataSiloStreamBatch.model.ts';

export const dataSiloStreamBatchRepo = {
  insert(db: Queryable, row: NewDataSiloStreamBatch): Promise<DataSiloStreamBatch> {
    return insertRow(db, dataSiloStreamBatchTable, row);
  },

  findById(db: Queryable, id: DataSiloStreamBatch['id']): Promise<DataSiloStreamBatch | undefined> {
    return findRow(db, dataSiloStreamBatchTable, { id });
  },

  findByLoadLabel(
    db: Queryable,
    loadLabel: DataSiloStreamBatch['loadLabel'],
  ): Promise<DataSiloStreamBatch | undefined> {
    return findRow(db, dataSiloStreamBatchTable, { loadLabel });
  },

  findByStreamIdAndSequence(
    db: Queryable,
    key: Pick<DataSiloStreamBatch, 'streamId' | 'sequence'>,
  ): Promise<DataSiloStreamBatch | undefined> {
    return findRow(db, dataSiloStreamBatchTable, key);
  },

  update(
    db: Queryable,
    id: DataSiloStreamBatch['id'],
    changes: DataSiloStreamBatchChanges,
  ): Promise<DataSiloStreamBatch | undefined> {
    return updateRow(db, dataSiloStreamBatchTable, { id }, changes);
  },

  remove(db: Queryable, id: DataSiloStreamBatch['id']): Promise<boolean> {
    return deleteRow(db, dataSiloStreamBatchTable, { id });
  },
  /** The stream's batch still loading, if one is: it is retried with its own range and label. */
  async loadingOf(db: Queryable, streamId: string): Promise<DataSiloStreamBatch | undefined> {
    const { rows } = await db.query(
      `select ${dataSiloStreamBatchTable.select} from siloes.data_silo_stream_batches where stream_id = $1 and status = 'loading'`, [streamId]);
    return rows[0] as DataSiloStreamBatch | undefined;
  },

  /** The stream's next batch's sequence. */
  async nextSequence(db: Queryable, streamId: string): Promise<number> {
    const { rows } = await db.query('select coalesce(max(sequence), 0) + 1 as next from siloes.data_silo_stream_batches where stream_id = $1', [streamId]);
    return Number((rows[0] as { next: string | number }).next);
  },

  /** Another attempt at a batch still loading. */
  async attempted(db: Queryable, id: string): Promise<void> {
    await db.query(`update siloes.data_silo_stream_batches set attempts = attempts + 1 where id = $1 and status = 'loading'`, [id]);
  },

  /** Ended, once. */
  async finish(db: Queryable, id: string, end: { status: 'loaded'; rowsLoaded: number | null; rowsRejected: number | null; reasons: string[] }
    | { status: 'failed'; failureCode: string; failureMessage: string; rowsLoaded: number; rowsRejected: number; reasons: string[] }): Promise<DataSiloStreamBatch | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_stream_batches
       set status = $2, finished_at = now(), rows_loaded = $3, rows_rejected = $4, reasons = $5::jsonb, failure_code = $6, failure_message = $7
       where id = $1 and status = 'loading'
       returning ${dataSiloStreamBatchTable.select}`,
      [id, end.status, end.rowsLoaded, end.rowsRejected, JSON.stringify(end.reasons.slice(0, 20)),
        end.status === 'failed' ? end.failureCode : null, end.status === 'failed' ? end.failureMessage : null]);
    return rows[0] as DataSiloStreamBatch | undefined;
  },

  /** A stream's latest batches, newest first. */
  async recent(db: Queryable, streamId: string, limit: number): Promise<DataSiloStreamBatch[]> {
    const { rows } = await db.query(
      `select ${dataSiloStreamBatchTable.select} from siloes.data_silo_stream_batches where stream_id = $1 order by sequence desc limit $2`,
      [streamId, Math.max(1, Math.min(limit, 50))]);
    return rows as DataSiloStreamBatch[];
  },
};
