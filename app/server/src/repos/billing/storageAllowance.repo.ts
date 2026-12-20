// Data access for billing.storage_allowances, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  storageAllowanceTable,
  type NewStorageAllowance,
  type StorageAllowance,
} from '../../models/billing/storageAllowance.model.ts';

export const storageAllowanceRepo = {
  insert(db: Queryable, row: NewStorageAllowance): Promise<StorageAllowance> {
    return insertRow(db, storageAllowanceTable, row);
  },

  findById(db: Queryable, id: StorageAllowance['id']): Promise<StorageAllowance | undefined> {
    return findRow(db, storageAllowanceTable, { id });
  },

  /** The allowance in force on a day: the latest to have taken effect by then (ENG-682). */
  async inForce(db: Queryable, store: StorageAllowance['store'], day: string): Promise<StorageAllowance | undefined> {
    const { rows } = await db.query(
      `select ${storageAllowanceTable.select} from billing.storage_allowances
       where store = $1 and effective_from <= $2::date order by effective_from desc, created_at desc, id desc limit 1`, [store, day]);
    return rows[0] as StorageAllowance | undefined;
  },

  /** Every allowance set, newest first: the audit trail of changes. */
  async history(db: Queryable, store: StorageAllowance['store'], limit: number): Promise<StorageAllowance[]> {
    const { rows } = await db.query(
      `select ${storageAllowanceTable.select} from billing.storage_allowances
       where store = $1 order by created_at desc, id desc limit $2`, [store, limit]);
    return rows as StorageAllowance[];
  },
};
