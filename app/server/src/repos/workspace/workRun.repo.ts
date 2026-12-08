// Data access for workspace.work_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  workRunTable,
  type NewWorkRun,
  type WorkRun,
  type WorkRunChanges,
} from '../../models/workspace/workRun.model.ts';

export const workRunRepo = {
  insert(db: Queryable, row: NewWorkRun): Promise<WorkRun> {
    return insertRow(db, workRunTable, row);
  },

  findById(db: Queryable, id: WorkRun['id']): Promise<WorkRun | undefined> {
    return findRow(db, workRunTable, { id });
  },

  update(db: Queryable, id: WorkRun['id'], changes: WorkRunChanges): Promise<WorkRun | undefined> {
    return updateRow(db, workRunTable, { id }, changes);
  },

  async listMine(db: Queryable, membershipId: string, limit: number): Promise<WorkRun[]> {
    const { rows } = await db.query(
      `select ${workRunTable.select} from workspace.work_runs where owner_membership_id = $1 and purpose = 'work' order by created_at desc, id desc limit $2`, [membershipId, limit]);
    return rows as WorkRun[];
  },

  /** Work done in each of these Ask threads (WS1: a run belongs in a workspace). */
  async countForThreads(db: Queryable, threadIds: readonly string[]): Promise<{ threadId: string; n: number }[]> {
    if (threadIds.length === 0) return [];
    const { rows } = await db.query(
      `select thread_id as "threadId", count(*)::int as n from workspace.work_runs where thread_id = any($1::uuid[]) and purpose = 'work' group by thread_id`, [threadIds]);
    return rows as { threadId: string; n: number }[];
  },

  /** How many times a skill's work has been done (its test runs not counted). */
  async countForSkill(db: Queryable, skillId: string): Promise<number> {
    const { rows } = await db.query(`select count(*)::int as n from workspace.work_runs where skill_id = $1 and purpose = 'work'`, [skillId]);
    return (rows[0] as { n: number }).n;
  },

  async findForUpdate(db: Queryable, id: string): Promise<WorkRun | undefined> {
    const { rows } = await db.query(`select ${workRunTable.select} from workspace.work_runs where id = $1 for update`, [id]);
    return rows[0] as WorkRun | undefined;
  },
};
