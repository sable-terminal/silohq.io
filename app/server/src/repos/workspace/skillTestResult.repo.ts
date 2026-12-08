// Data access for workspace.skill_test_results, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  skillTestResultTable,
  type NewSkillTestResult,
  type SkillTestResult,
  type SkillTestResultChanges,
} from '../../models/workspace/skillTestResult.model.ts';

export const skillTestResultRepo = {
  insert(db: Queryable, row: NewSkillTestResult): Promise<SkillTestResult> {
    return insertRow(db, skillTestResultTable, row);
  },

  findById(db: Queryable, id: SkillTestResult['id']): Promise<SkillTestResult | undefined> {
    return findRow(db, skillTestResultTable, { id });
  },

  update(
    db: Queryable,
    id: SkillTestResult['id'],
    changes: SkillTestResultChanges,
  ): Promise<SkillTestResult | undefined> {
    return updateRow(db, skillTestResultTable, { id }, changes);
  },

  async listForVersion(db: Queryable, skillId: string, version: number): Promise<SkillTestResult[]> {
    const { rows } = await db.query(
      `select ${skillTestResultTable.select} from workspace.skill_test_results where skill_id = $1 and skill_version = $2 order by created_at desc, id desc`, [skillId, version]);
    return rows as SkillTestResult[];
  },

  async findByRun(db: Queryable, runId: string): Promise<SkillTestResult | undefined> {
    const { rows } = await db.query(`select ${skillTestResultTable.select} from workspace.skill_test_results where run_id = $1 for update`, [runId]);
    return rows[0] as SkillTestResult | undefined;
  },
};
