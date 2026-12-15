// Data access for action.bulk_loads, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  bulkLoadTable,
  type BulkLoad,
  type BulkLoadChanges,
  type NewBulkLoad,
} from '../../models/action/bulkLoad.model.ts';

export const bulkLoadRepo = {
  insert(db: Queryable, row: NewBulkLoad): Promise<BulkLoad> {
    return insertRow(db, bulkLoadTable, row);
  },

  findById(db: Queryable, id: BulkLoad['id']): Promise<BulkLoad | undefined> {
    return findRow(db, bulkLoadTable, { id });
  },

  update(db: Queryable, id: BulkLoad['id'], changes: BulkLoadChanges): Promise<BulkLoad | undefined> {
    return updateRow(db, bulkLoadTable, { id }, changes);
  },

  remove(db: Queryable, id: BulkLoad['id']): Promise<boolean> {
    return deleteRow(db, bulkLoadTable, { id });
  },

  /** The organisation's loads, newest first (bulk_loads_created). */
  async list(db: Queryable, limit: number): Promise<BulkLoad[]> {
    const { rows } = await db.query(`select ${bulkLoadTable.select} from action.bulk_loads order by created_at desc limit $1`, [limit]);
    return rows as BulkLoad[];
  },

  /** Loads waiting on their approval chain, across the cell (a definer function: identifiers only). */
  /** ENG-557: a load's withdrawal, the newest one not rejected or cancelled. */
  async withdrawalOf(db: Queryable, loadId: string): Promise<BulkLoad | undefined> {
    const { rows } = await db.query(
      `select ${bulkLoadTable.select} from action.bulk_loads where withdraws_load_id = $1 and status not in ('rejected', 'cancelled') order by created_at desc limit 1`,
      [loadId]);
    return rows[0] as BulkLoad | undefined;
  },

  async awaitingAcrossCell(db: Queryable, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", id from action.bulk_loads_awaiting($1)', [limit]);
    return rows as { organisationId: string; id: string }[];
  },
};
