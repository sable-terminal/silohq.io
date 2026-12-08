// Data access for workspace.skill_files, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// silo_report may read only some columns, so cannot use these finders, which
// select every column; give them their own query.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import { skillFileTable, type NewSkillFile, type SkillFile } from '../../models/workspace/skillFile.model.ts';

export const skillFileRepo = {
  insert(db: Queryable, row: NewSkillFile): Promise<SkillFile> {
    return insertRow(db, skillFileTable, row);
  },

  findById(db: Queryable, id: SkillFile['id']): Promise<SkillFile | undefined> {
    return findRow(db, skillFileTable, { id });
  },

  async listForSkill(db: Queryable, skillId: string): Promise<SkillFile[]> {
    const { rows } = await db.query(`select ${skillFileTable.select} from workspace.skill_files where skill_id = $1 order by created_at, id`, [skillId]);
    return rows as SkillFile[];
  },
};
