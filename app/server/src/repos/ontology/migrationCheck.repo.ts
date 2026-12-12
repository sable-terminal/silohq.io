// Data access for ontology.migration_checks, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  migrationCheckTable,
  type MigrationCheck,
  type MigrationCheckChanges,
  type NewMigrationCheck,
} from '../../models/ontology/migrationCheck.model.ts';

export const migrationCheckRepo = {
  insert(db: Queryable, row: NewMigrationCheck): Promise<MigrationCheck> {
    return insertRow(db, migrationCheckTable, row);
  },

  findById(db: Queryable, id: MigrationCheck['id']): Promise<MigrationCheck | undefined> {
    return findRow(db, migrationCheckTable, { id });
  },

  update(
    db: Queryable,
    id: MigrationCheck['id'],
    changes: MigrationCheckChanges,
  ): Promise<MigrationCheck | undefined> {
    return updateRow(db, migrationCheckTable, { id }, changes);
  },

  remove(db: Queryable, id: MigrationCheck['id']): Promise<boolean> {
    return deleteRow(db, migrationCheckTable, { id });
  },

  /** A change made only at the version read: undefined where someone changed it since. */
  updateAtVersion(db: Queryable, id: string, version: number, changes: Omit<MigrationCheckChanges, 'version'>): Promise<MigrationCheck | undefined> {
    return updateRow(db, migrationCheckTable, { id, version }, { ...changes, version: version + 1 });
  },

  /** The organisation's checks, newest first (migration_checks_created). */
  async list(db: Queryable, limit: number): Promise<MigrationCheck[]> {
    const { rows } = await db.query(`select ${migrationCheckTable.select} from ontology.migration_checks order by created_at desc limit $1`, [limit]);
    return rows as MigrationCheck[];
  },
};
