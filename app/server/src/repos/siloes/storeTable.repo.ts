// Data access for siloes.store_tables, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  storeTableTable,
  type NewStoreTable,
  type StoreTable,
  type StoreTableChanges,
} from '../../models/siloes/storeTable.model.ts';

export const storeTableRepo = {
  insert(db: Queryable, row: NewStoreTable): Promise<StoreTable> {
    return insertRow(db, storeTableTable, row);
  },

  findById(db: Queryable, id: StoreTable['id']): Promise<StoreTable | undefined> {
    return findRow(db, storeTableTable, { id });
  },

  update(db: Queryable, id: StoreTable['id'], changes: StoreTableChanges): Promise<StoreTable | undefined> {
    return updateRow(db, storeTableTable, { id }, changes);
  },

  /** The Silo's tables still in the customer's schema, oldest first (store_tables_live). */
  async live(db: Queryable, siloId: string): Promise<StoreTable[]> {
    const { rows } = await db.query(
      `select ${storeTableTable.select} from siloes.store_tables where silo_id = $1 and dropped_at is null order by created_at, id`, [siloId]);
    return rows as StoreTable[];
  },

  /** The Silo's live table for an object, locked for this transaction so two loads change its columns in turn (store_tables_live). */
  async liveForUpdate(db: Queryable, siloId: string, objectTable: string): Promise<StoreTable | undefined> {
    const { rows } = await db.query(
      `select ${storeTableTable.select} from siloes.store_tables where silo_id = $1 and object_table = $2 and dropped_at is null for update`,
      [siloId, objectTable]);
    return rows[0] as StoreTable | undefined;
  },
};
