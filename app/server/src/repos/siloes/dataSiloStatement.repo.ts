// Data access for siloes.data_silo_statements, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloStatementTable,
  type DataSiloStatement,
  type DataSiloStatementChanges,
  type NewDataSiloStatement,
} from '../../models/siloes/dataSiloStatement.model.ts';

export type StatementEnd = { status: 'succeeded'; rowsReturned: number | null; rowsAffected: number | null; truncated: boolean }
  | { status: 'failed'; failureCode: string; failureMessage: string }
  | { status: 'cancelled' };

export const dataSiloStatementRepo = {
  insert(db: Queryable, row: NewDataSiloStatement): Promise<DataSiloStatement> {
    return insertRow(db, dataSiloStatementTable, row);
  },

  findById(db: Queryable, id: DataSiloStatement['id']): Promise<DataSiloStatement | undefined> {
    return findRow(db, dataSiloStatementTable, { id });
  },

  update(db: Queryable, id: DataSiloStatement['id'], changes: DataSiloStatementChanges): Promise<DataSiloStatement | undefined> {
    return updateRow(db, dataSiloStatementTable, { id }, changes);
  },

  /** Taken up by its job: running, once. */
  async start(db: Queryable, id: string): Promise<void> {
    await db.query(`update siloes.data_silo_statements set status = 'running', started_at = now() where id = $1 and status = 'queued'`, [id]);
  },

  /** Ended, once: a statement already ended keeps its end. */
  async finish(db: Queryable, id: string, end: StatementEnd): Promise<DataSiloStatement | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_statements
       set status = $2, finished_at = now(), started_at = coalesce(started_at, case when $2 = 'cancelled' then null else now() end),
           rows_returned = $3, rows_affected = $4, truncated = $5, failure_code = $6, failure_message = $7, engine_connection_id = null
       where id = $1 and finished_at is null
       returning ${dataSiloStatementTable.select}`,
      [id, end.status, end.status === 'succeeded' ? end.rowsReturned : null, end.status === 'succeeded' ? end.rowsAffected : null,
        end.status === 'succeeded' ? end.truncated : false, end.status === 'failed' ? end.failureCode : null, end.status === 'failed' ? end.failureMessage : null]);
    return rows[0] as DataSiloStatement | undefined;
  },

  /** A member's own statements, newest first. */
  async listForMember(db: Queryable, membershipId: string, limit: number): Promise<DataSiloStatement[]> {
    const { rows } = await db.query(
      `select ${dataSiloStatementTable.select} from siloes.data_silo_statements where membership_id = $1
       order by queued_at desc, id desc limit $2`, [membershipId, Math.max(1, Math.min(limit, 100))]);
    return rows as DataSiloStatement[];
  },

  /** Housekeeping in every organisation (siloes.sweep_data_silo_statements, security definer): results past their day, statements past 30 days. */
  async sweep(db: Queryable, now: string, limit: number): Promise<{ results: number; statements: number }> {
    const { rows } = await db.query('select results, statements from siloes.sweep_data_silo_statements($1, $2)', [now, limit]);
    return rows[0] as { results: number; statements: number };
  },
};
