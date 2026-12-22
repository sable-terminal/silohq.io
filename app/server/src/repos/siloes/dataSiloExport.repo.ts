// Data access for siloes.data_silo_exports, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloExportTable,
  type DataSiloExport,
  type DataSiloExportChanges,
  type NewDataSiloExport,
} from '../../models/siloes/dataSiloExport.model.ts';

export const dataSiloExportRepo = {
  insert(db: Queryable, row: NewDataSiloExport): Promise<DataSiloExport> {
    return insertRow(db, dataSiloExportTable, row);
  },

  findById(db: Queryable, id: DataSiloExport['id']): Promise<DataSiloExport | undefined> {
    return findRow(db, dataSiloExportTable, { id });
  },

  update(
    db: Queryable,
    id: DataSiloExport['id'],
    changes: DataSiloExportChanges,
  ): Promise<DataSiloExport | undefined> {
    return updateRow(db, dataSiloExportTable, { id }, changes);
  },

  /** Taken up by its job: running, once (ENG-703). */
  async start(db: Queryable, id: string): Promise<void> {
    await db.query(`update siloes.data_silo_exports set status = 'running', started_at = now() where id = $1 and status = 'queued'`, [id]);
  },

  /** Ended, once: an export already ended keeps its end. A made one is kept for the days given. */
  async finish(db: Queryable, id: string, end: ExportEnd, keptDays: number): Promise<DataSiloExport | undefined> {
    const made = end.status === 'succeeded';
    const { rows } = await db.query(
      `update siloes.data_silo_exports
       set status = $2, finished_at = now(), started_at = coalesce(started_at, case when $2 = 'cancelled' then null else now() end),
           files = $3::jsonb, schema_key = $4, left_out = $5::jsonb, tables_exported = $6, rows_exported = $7, bytes_exported = $8,
           failure_code = $9, failure_message = $10, expires_at = case when $2 = 'succeeded' then now() + make_interval(days => $11) end
       where id = $1 and finished_at is null
       returning ${dataSiloExportTable.select}`,
      [id, end.status, JSON.stringify(made ? end.files : []), made ? end.schemaKey : null, JSON.stringify(made ? end.leftOut : []),
        made ? end.files.reduce((n, f) => n.add(f.table), new Set<string>()).size : null,
        made ? end.files.reduce((n, f) => n + f.rows, 0) : null, made ? end.files.reduce((n, f) => n + f.bytes, 0) : null,
        end.status === 'failed' ? end.failureCode : null, end.status === 'failed' ? end.failureMessage : null, keptDays]);
    return rows[0] as DataSiloExport | undefined;
  },

  /** A member's own exports, newest first. */
  async listForMember(db: Queryable, membershipId: string, limit: number): Promise<DataSiloExport[]> {
    const { rows } = await db.query(
      `select ${dataSiloExportTable.select} from siloes.data_silo_exports where membership_id = $1
       order by queued_at desc, id desc limit $2`, [membershipId, Math.max(1, Math.min(limit, 100))]);
    return rows as DataSiloExport[];
  },

  /** Exports past their keeping whose files are still held, across organisations: identifiers only (security definer). */
  async expiredAcross(db: Queryable, now: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id, id from siloes.expired_data_silo_exports($1, $2)', [now, limit]);
    return (rows as { organisation_id: string; id: string }[]).map((r) => ({ organisationId: r.organisation_id, id: r.id }));
  },

  /** Its files removed: the row stays, saying so. */
  async markRemoved(db: Queryable, id: string): Promise<void> {
    await db.query('update siloes.data_silo_exports set removed_at = now() where id = $1 and removed_at is null', [id]);
  },
};

/** One Parquet file an export made. */
export interface ExportedFile { table: string; part: number; key: string; rows: number; bytes: number; sha256: string }

export type ExportEnd =
  | { status: 'succeeded'; files: ExportedFile[]; schemaKey: string; leftOut: { table: string; reason: string }[] }
  | { status: 'failed'; failureCode: string; failureMessage: string }
  | { status: 'cancelled' };
