// Data access for workspace.skills, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  skillTable,
  type NewSkill,
  type Skill,
  type SkillChanges,
} from '../../models/workspace/skill.model.ts';

export const skillRepo = {
  insert(db: Queryable, row: NewSkill): Promise<Skill> {
    return insertRow(db, skillTable, row);
  },

  findById(db: Queryable, id: Skill['id']): Promise<Skill | undefined> {
    return findRow(db, skillTable, { id });
  },

  update(db: Queryable, id: Skill['id'], changes: SkillChanges): Promise<Skill | undefined> {
    return updateRow(db, skillTable, { id }, changes);
  },

  /** The organisation's skills, newest change first: every member sees the library; drafts are their authors'. */
  async listLive(db: Queryable, limit: number): Promise<Skill[]> {
    const { rows } = await db.query(`select ${skillTable.select} from workspace.skills where archived_at is null order by updated_at desc, id limit $1`, [limit]);
    return rows as Skill[];
  },

  async findForUpdate(db: Queryable, id: string): Promise<Skill | undefined> {
    const { rows } = await db.query(`select ${skillTable.select} from workspace.skills where id = $1 for update`, [id]);
    return rows[0] as Skill | undefined;
  },
};
