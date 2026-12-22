// Data access for billing.compute_allowances, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  computeAllowanceTable,
  type ComputeAllowance,
  type NewComputeAllowance,
} from '../../models/billing/computeAllowance.model.ts';

export const computeAllowanceRepo = {
  insert(db: Queryable, row: NewComputeAllowance): Promise<ComputeAllowance> {
    return insertRow(db, computeAllowanceTable, row);
  },

  findById(db: Queryable, id: ComputeAllowance['id']): Promise<ComputeAllowance | undefined> {
    return findRow(db, computeAllowanceTable, { id });
  },

  /** The allowance in force on a day: the latest to have taken effect by then (ENG-692). */
  async inForce(db: Queryable, day: string): Promise<ComputeAllowance | undefined> {
    const { rows } = await db.query(
      `select ${computeAllowanceTable.select} from billing.compute_allowances
       where effective_from <= $1::date order by effective_from desc, created_at desc, id desc limit 1`, [day]);
    return rows[0] as ComputeAllowance | undefined;
  },

  /** Every allowance set, newest first: the audit trail of changes. */
  async history(db: Queryable, limit: number): Promise<ComputeAllowance[]> {
    const { rows } = await db.query(
      `select ${computeAllowanceTable.select} from billing.compute_allowances order by created_at desc, id desc limit $1`, [limit]);
    return rows as ComputeAllowance[];
  },
};
