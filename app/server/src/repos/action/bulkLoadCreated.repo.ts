// Data access for action.bulk_load_created, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  bulkLoadCreatedTable,
  type BulkLoadCreated,
  type BulkLoadCreatedPrimaryKey,
  type NewBulkLoadCreated,
} from '../../models/action/bulkLoadCreated.model.ts';

export const bulkLoadCreatedRepo = {
  insert(db: Queryable, row: NewBulkLoadCreated): Promise<BulkLoadCreated> {
    return insertRow(db, bulkLoadCreatedTable, row);
  },

  findByKey(db: Queryable, key: BulkLoadCreatedPrimaryKey): Promise<BulkLoadCreated | undefined> {
    return findRow(db, bulkLoadCreatedTable, key);
  },

  remove(db: Queryable, key: BulkLoadCreatedPrimaryKey): Promise<boolean> {
    return deleteRow(db, bulkLoadCreatedTable, key);
  },

  /** ENG-557: a page's created records kept, numbered on from what the load has kept; one kept already is not kept twice. */
  async insertMany(db: Queryable, organisationId: string, loadId: string, from: number, identifiers: readonly string[]): Promise<number> {
    if (identifiers.length === 0) return 0;
    const { rowCount } = await db.query(`insert into action.bulk_load_created (organisation_id, load_id, seq, identifier)
      select $1, $2, $3 + n - 1, i from unnest($4::text[]) with ordinality as t(i, n)
      on conflict do nothing`, [organisationId, loadId, from, identifiers]);
    return rowCount ?? 0;
  },

  /** ENG-557: a load's created records after a seq, in the order they were created. */
  async page(db: Queryable, loadId: string, after: number, limit: number): Promise<BulkLoadCreated[]> {
    const { rows } = await db.query(`select ${bulkLoadCreatedTable.select} from action.bulk_load_created where load_id = $1 and seq > $2 order by seq limit $3`,
      [loadId, after, limit]);
    return rows as BulkLoadCreated[];
  },

  async count(db: Queryable, loadId: string): Promise<number> {
    const { rows } = await db.query('select count(*)::bigint as n from action.bulk_load_created where load_id = $1', [loadId]);
    return Number((rows[0] as { n: string }).n);
  },
};
