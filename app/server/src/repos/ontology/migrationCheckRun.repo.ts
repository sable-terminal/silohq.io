// Data access for ontology.migration_check_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  migrationCheckRunTable,
  type MigrationCheckRun,
  type MigrationCheckRunChanges,
  type NewMigrationCheckRun,
} from '../../models/ontology/migrationCheckRun.model.ts';

export const migrationCheckRunRepo = {
  insert(db: Queryable, row: NewMigrationCheckRun): Promise<MigrationCheckRun> {
    return insertRow(db, migrationCheckRunTable, row);
  },

  findById(db: Queryable, id: MigrationCheckRun['id']): Promise<MigrationCheckRun | undefined> {
    return findRow(db, migrationCheckRunTable, { id });
  },

  update(
    db: Queryable,
    id: MigrationCheckRun['id'],
    changes: MigrationCheckRunChanges,
  ): Promise<MigrationCheckRun | undefined> {
    return updateRow(db, migrationCheckRunTable, { id }, changes);
  },

  remove(db: Queryable, id: MigrationCheckRun['id']): Promise<boolean> {
    return deleteRow(db, migrationCheckRunTable, { id });
  },

  /** A check's runs, newest first (migration_check_runs_check). */
  async listForCheck(db: Queryable, checkId: string, limit: number): Promise<MigrationCheckRun[]> {
    const { rows } = await db.query(`select ${migrationCheckRunTable.select} from ontology.migration_check_runs
      where check_id = $1 order by queued_at desc limit $2`, [checkId, limit]);
    return rows as MigrationCheckRun[];
  },

  /** Each check's newest run (migration_check_runs_check). */
  async latestFor(db: Queryable, checkIds: readonly string[]): Promise<MigrationCheckRun[]> {
    if (checkIds.length === 0) return [];
    const { rows } = await db.query(`select distinct on (check_id) ${migrationCheckRunTable.select} from ontology.migration_check_runs
      where check_id = any($1::uuid[]) order by check_id, queued_at desc`, [checkIds]);
    return rows as MigrationCheckRun[];
  },

  /** Whether a run of the check is queued or running: one at a time. */
  async active(db: Queryable, checkId: string): Promise<MigrationCheckRun | undefined> {
    const { rows } = await db.query(`select ${migrationCheckRunTable.select} from ontology.migration_check_runs
      where check_id = $1 and status in ('queued', 'running') order by queued_at desc limit 1`, [checkId]);
    return rows[0] as MigrationCheckRun | undefined;
  },

  /** Finished runs past a check's newest keep, removed with their differences (cascade). */
  async prune(db: Queryable, checkId: string, keep: number): Promise<number> {
    const { rowCount } = await db.query(`delete from ontology.migration_check_runs where id in (
        select id from ontology.migration_check_runs where check_id = $1 and status in ('completed', 'failed', 'cancelled')
        order by queued_at desc offset $2)`, [checkId, keep]);
    return rowCount ?? 0;
  },
};
