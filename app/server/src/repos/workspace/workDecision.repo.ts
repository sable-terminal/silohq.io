// Data access for workspace.work_decisions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  workDecisionTable,
  type NewWorkDecision,
  type WorkDecision,
} from '../../models/workspace/workDecision.model.ts';

export const workDecisionRepo = {
  insert(db: Queryable, row: NewWorkDecision): Promise<WorkDecision> {
    return insertRow(db, workDecisionTable, row);
  },

  findById(db: Queryable, id: WorkDecision['id']): Promise<WorkDecision | undefined> {
    return findRow(db, workDecisionTable, { id });
  },

  /** A run's decisions in the order they were made: a later decision on the same value stands. */
  async listForRun(db: Queryable, runId: string): Promise<WorkDecision[]> {
    const { rows } = await db.query(
      `select ${workDecisionTable.select} from workspace.work_decisions where run_id = $1 order by decided_at, id`, [runId]);
    return rows as WorkDecision[];
  },
};
