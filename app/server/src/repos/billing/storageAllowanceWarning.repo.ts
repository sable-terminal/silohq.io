// Data access for billing.storage_allowance_warnings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  storageAllowanceWarningTable,
  type NewStorageAllowanceWarning,
  type StorageAllowanceWarning,
  type StorageAllowanceWarningChanges,
} from '../../models/billing/storageAllowanceWarning.model.ts';

export const storageAllowanceWarningRepo = {
  insert(db: Queryable, row: NewStorageAllowanceWarning): Promise<StorageAllowanceWarning> {
    return insertRow(db, storageAllowanceWarningTable, row);
  },

  findById(db: Queryable, id: StorageAllowanceWarning['id']): Promise<StorageAllowanceWarning | undefined> {
    return findRow(db, storageAllowanceWarningTable, { id });
  },

  findByAllowanceIdAndThreshold(
    db: Queryable,
    key: Pick<StorageAllowanceWarning, 'organisationId' | 'allowanceId' | 'threshold'>,
  ): Promise<StorageAllowanceWarning | undefined> {
    return findRow(db, storageAllowanceWarningTable, key);
  },

  update(
    db: Queryable,
    id: StorageAllowanceWarning['id'],
    changes: StorageAllowanceWarningChanges,
  ): Promise<StorageAllowanceWarning | undefined> {
    return updateRow(db, storageAllowanceWarningTable, { id }, changes);
  },

  /** A threshold reached, recorded once per allowance: false where it was already recorded (ENG-682). */
  async recordOnce(db: Queryable, row: Pick<StorageAllowanceWarning, 'id' | 'organisationId' | 'allowanceId' | 'threshold' | 'usedBytes' | 'measuredAt'>): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into billing.storage_allowance_warnings (id, organisation_id, allowance_id, threshold, used_bytes, measured_at)
       values ($1, $2, $3, $4, $5, $6) on conflict (organisation_id, allowance_id, threshold) do nothing`,
      [row.id, row.organisationId, row.allowanceId, row.threshold, row.usedBytes, row.measuredAt]);
    return rowCount === 1;
  },

  /** Warnings whose admins have not been told yet. */
  async unsent(db: Queryable): Promise<StorageAllowanceWarning[]> {
    const { rows } = await db.query(
      `select ${storageAllowanceWarningTable.select} from billing.storage_allowance_warnings where notified_at is null order by created_at, id`);
    return rows as StorageAllowanceWarning[];
  },

  /** The warnings for an allowance, by threshold. */
  async forAllowance(db: Queryable, allowanceId: string): Promise<StorageAllowanceWarning[]> {
    const { rows } = await db.query(
      `select ${storageAllowanceWarningTable.select} from billing.storage_allowance_warnings where allowance_id = $1 order by threshold`, [allowanceId]);
    return rows as StorageAllowanceWarning[];
  },
};
