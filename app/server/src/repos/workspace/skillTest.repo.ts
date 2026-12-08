// Data access for workspace.skill_tests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  skillTestTable,
  type NewSkillTest,
  type SkillTest,
  type SkillTestChanges,
} from '../../models/workspace/skillTest.model.ts';

export const skillTestRepo = {
  insert(db: Queryable, row: NewSkillTest): Promise<SkillTest> {
    return insertRow(db, skillTestTable, row);
  },

  findById(db: Queryable, id: SkillTest['id']): Promise<SkillTest | undefined> {
    return findRow(db, skillTestTable, { id });
  },

  update(db: Queryable, id: SkillTest['id'], changes: SkillTestChanges): Promise<SkillTest | undefined> {
    return updateRow(db, skillTestTable, { id }, changes);
  },

  async listForSkill(db: Queryable, skillId: string): Promise<SkillTest[]> {
    const { rows } = await db.query(`select ${skillTestTable.select} from workspace.skill_tests where skill_id = $1 and archived_at is null order by created_at, id`, [skillId]);
    return rows as SkillTest[];
  },
};
