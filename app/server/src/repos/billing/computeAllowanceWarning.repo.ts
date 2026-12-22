// Data access for billing.compute_allowance_warnings, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  computeAllowanceWarningTable,
  type ComputeAllowanceWarning,
  type ComputeAllowanceWarningChanges,
  type NewComputeAllowanceWarning,
} from '../../models/billing/computeAllowanceWarning.model.ts';

export const computeAllowanceWarningRepo = {
  insert(db: Queryable, row: NewComputeAllowanceWarning): Promise<ComputeAllowanceWarning> {
    return insertRow(db, computeAllowanceWarningTable, row);
  },

  findById(db: Queryable, id: ComputeAllowanceWarning['id']): Promise<ComputeAllowanceWarning | undefined> {
    return findRow(db, computeAllowanceWarningTable, { id });
  },

  findByAllowanceIdAndPeriodStartAndThreshold(
    db: Queryable,
    key: Pick<ComputeAllowanceWarning, 'organisationId' | 'allowanceId' | 'periodStart' | 'threshold'>,
  ): Promise<ComputeAllowanceWarning | undefined> {
    return findRow(db, computeAllowanceWarningTable, key);
  },

  update(
    db: Queryable,
    id: ComputeAllowanceWarning['id'],
    changes: ComputeAllowanceWarningChanges,
  ): Promise<ComputeAllowanceWarning | undefined> {
    return updateRow(db, computeAllowanceWarningTable, { id }, changes);
  },

  /** A threshold reached, recorded once per allowance and period: false where it was already recorded (ENG-692). */
  async recordOnce(db: Queryable, row: Pick<ComputeAllowanceWarning, 'id' | 'organisationId' | 'allowanceId' | 'periodStart' | 'threshold'
    | 'usedSeconds' | 'allowanceSeconds' | 'reachedAt'>): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into billing.compute_allowance_warnings (id, organisation_id, allowance_id, period_start, threshold, used_seconds, allowance_seconds, reached_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict on constraint compute_allowance_warnings_key do nothing`,
      [row.id, row.organisationId, row.allowanceId, row.periodStart, row.threshold, row.usedSeconds, row.allowanceSeconds, row.reachedAt]);
    return rowCount === 1;
  },

  /** Warnings whose admins have not been told yet. */
  async unsent(db: Queryable): Promise<ComputeAllowanceWarning[]> {
    const { rows } = await db.query(
      `select ${computeAllowanceWarningTable.select} from billing.compute_allowance_warnings where notified_at is null order by created_at, id`);
    return rows as ComputeAllowanceWarning[];
  },

  /** The warnings of one allowance (none: the starting allowance) in one period, by threshold. */
  async forPeriod(db: Queryable, allowanceId: string | null, periodStart: string): Promise<ComputeAllowanceWarning[]> {
    const { rows } = await db.query(
      `select ${computeAllowanceWarningTable.select} from billing.compute_allowance_warnings
       where allowance_id is not distinct from $1 and period_start = $2 order by threshold`, [allowanceId, periodStart]);
    return rows as ComputeAllowanceWarning[];
  },
};
