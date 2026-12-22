// Data access for billing.compute_usage, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  computeUsageTable,
  type ComputeUsage,
  type NewComputeUsage,
} from '../../models/billing/computeUsage.model.ts';

export const computeUsageRepo = {
  insert(db: Queryable, row: NewComputeUsage): Promise<ComputeUsage> {
    return insertRow(db, computeUsageTable, row);
  },

  findById(db: Queryable, id: ComputeUsage['id']): Promise<ComputeUsage | undefined> {
    return findRow(db, computeUsageTable, { id });
  },

  findByKindAndSourceId(
    db: Queryable,
    key: Pick<ComputeUsage, 'organisationId' | 'kind' | 'sourceId'>,
  ): Promise<ComputeUsage | undefined> {
    return findRow(db, computeUsageTable, key);
  },

  /** A run recorded once: false where it was already recorded (ENG-692). */
  async recordOnce(db: Queryable, row: NewComputeUsage): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (organisation_id, kind, source_id) do nothing`,
      [row.id, row.organisationId, row.kind, row.sourceId, row.membershipId, row.elapsedMs, row.startedAt, row.finishedAt]);
    return rowCount === 1;
  },

  /** The milliseconds of the runs that finished from a time on (ENG-692). */
  async elapsedSince(db: Queryable, from: string): Promise<number> {
    const { rows } = await db.query(
      'select coalesce(sum(elapsed_ms), 0)::text as ms from billing.compute_usage where finished_at >= $1', [from]);
    return Number((rows[0] as { ms: string }).ms);
  },
};
