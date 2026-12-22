// Data access for siloes.data_silo_loads, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloLoadTable,
  type DataSiloLoad,
  type DataSiloLoadChanges,
  type NewDataSiloLoad,
} from '../../models/siloes/dataSiloLoad.model.ts';

export type LoadEnd = { status: 'succeeded'; filesLoaded: number; rowsLoaded: number; rowsRejected: number; reasons: string[] }
  | { status: 'failed'; failureCode: string; failureMessage: string; filesLoaded: number; rowsLoaded: number; rowsRejected: number; reasons: string[] }
  | { status: 'cancelled' };

export const dataSiloLoadRepo = {
  insert(db: Queryable, row: NewDataSiloLoad): Promise<DataSiloLoad> {
    return insertRow(db, dataSiloLoadTable, row);
  },

  findById(db: Queryable, id: DataSiloLoad['id']): Promise<DataSiloLoad | undefined> {
    return findRow(db, dataSiloLoadTable, { id });
  },

  update(db: Queryable, id: DataSiloLoad['id'], changes: DataSiloLoadChanges): Promise<DataSiloLoad | undefined> {
    return updateRow(db, dataSiloLoadTable, { id }, changes);
  },

  /** Taken up by its job: running, once. */
  async start(db: Queryable, id: string, filesTotal: number): Promise<void> {
    await db.query(`update siloes.data_silo_loads set status = 'running', started_at = now(), files_total = $2 where id = $1 and status = 'queued'`, [id, filesTotal]);
  },

  /** Ended, once: a load already ended keeps its end. Its staged upload is cleared with it. */
  async finish(db: Queryable, id: string, end: LoadEnd): Promise<DataSiloLoad | undefined> {
    const counted = end.status !== 'cancelled';
    const { rows } = await db.query(
      `update siloes.data_silo_loads
       set status = $2, finished_at = now(), started_at = coalesce(started_at, case when $2 = 'cancelled' then null else now() end),
           files_loaded = $3, rows_loaded = $4, rows_rejected = $5, reasons = $6::jsonb, failure_code = $7, failure_message = $8, staged_key = null
       where id = $1 and finished_at is null
       returning ${dataSiloLoadTable.select}`,
      [id, end.status, counted ? end.filesLoaded : null, counted ? end.rowsLoaded : null, counted ? end.rowsRejected : null,
        JSON.stringify(counted ? end.reasons : []), end.status === 'failed' ? end.failureCode : null, end.status === 'failed' ? end.failureMessage : null]);
    return rows[0] as DataSiloLoad | undefined;
  },

  /** A member's own loads, newest first. */
  async listForMember(db: Queryable, membershipId: string, limit: number): Promise<DataSiloLoad[]> {
    const { rows } = await db.query(
      `select ${dataSiloLoadTable.select} from siloes.data_silo_loads where membership_id = $1 order by queued_at desc, id desc limit $2`,
      [membershipId, Math.max(1, Math.min(limit, 100))]);
    return rows as DataSiloLoad[];
  },
};
