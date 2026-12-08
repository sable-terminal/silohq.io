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

  /** What people decided on a skill's own work (never its test runs), by field and decision: counts, never values. */
  async summaryForSkill(db: Queryable, skillId: string): Promise<{ field: string | null; decision: WorkDecision['decision']; count: number; runs: number }[]> {
    const { rows } = await db.query(
      `select d.field, d.decision, count(*)::int as count, count(distinct d.run_id)::int as runs
         from workspace.work_decisions d
         join workspace.work_runs r on r.organisation_id = d.organisation_id and r.id = d.run_id
        where r.skill_id = $1 and r.purpose = 'work'
        group by d.field, d.decision order by count(*) desc, d.field limit 200`, [skillId]);
    return rows as { field: string | null; decision: WorkDecision['decision']; count: number; runs: number }[];
  },

  /** One person's own reasons on a skill's work, newest first: what they wrote when they decided. */
  async notesForSkill(db: Queryable, skillId: string, membershipId: string, limit: number): Promise<{ field: string | null; decision: WorkDecision['decision']; note: string }[]> {
    const { rows } = await db.query(
      `select d.field, d.decision, d.note
         from workspace.work_decisions d
         join workspace.work_runs r on r.organisation_id = d.organisation_id and r.id = d.run_id
        where r.skill_id = $1 and r.purpose = 'work' and d.decided_by = $2 and d.note is not null
        order by d.decided_at desc, d.id desc limit $3`, [skillId, membershipId, limit]);
    return rows as { field: string | null; decision: WorkDecision['decision']; note: string }[];
  },
};
