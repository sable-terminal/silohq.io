// Data access for ontology.migration_check_differences, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  migrationCheckDifferenceTable,
  type MigrationCheckDifference,
  type MigrationCheckDifferencePrimaryKey,
  type NewMigrationCheckDifference,
} from '../../models/ontology/migrationCheckDifference.model.ts';

export const migrationCheckDifferenceRepo = {
  insert(db: Queryable, row: NewMigrationCheckDifference): Promise<MigrationCheckDifference> {
    return insertRow(db, migrationCheckDifferenceTable, row);
  },

  findByKey(
    db: Queryable,
    key: MigrationCheckDifferencePrimaryKey,
  ): Promise<MigrationCheckDifference | undefined> {
    return findRow(db, migrationCheckDifferenceTable, key);
  },

  remove(db: Queryable, key: MigrationCheckDifferencePrimaryKey): Promise<boolean> {
    return deleteRow(db, migrationCheckDifferenceTable, key);
  },

  /** A run's differences after a seq, in seq order, of one kind or all (migration_check_differences_kind, or the key). */
  async page(db: Queryable, runId: string, options: { kind?: MigrationCheckDifference['kind'] | undefined; after: number; limit: number })
    : Promise<MigrationCheckDifference[]> {
    const { rows } = options.kind === undefined
      ? await db.query(`select ${migrationCheckDifferenceTable.select} from ontology.migration_check_differences
          where run_id = $1 and seq > $2 order by seq limit $3`, [runId, options.after, options.limit])
      : await db.query(`select ${migrationCheckDifferenceTable.select} from ontology.migration_check_differences
          where run_id = $1 and kind = $2 and seq > $3 order by seq limit $4`, [runId, options.kind, options.after, options.limit]);
    return rows as MigrationCheckDifference[];
  },
};
