// Data access for workspace.skill_versions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  skillVersionTable,
  type NewSkillVersion,
  type SkillVersion,
  type SkillVersionChanges,
} from '../../models/workspace/skillVersion.model.ts';

export const skillVersionRepo = {
  insert(db: Queryable, row: NewSkillVersion): Promise<SkillVersion> {
    return insertRow(db, skillVersionTable, row);
  },

  findById(db: Queryable, id: SkillVersion['id']): Promise<SkillVersion | undefined> {
    return findRow(db, skillVersionTable, { id });
  },

  findBySkillIdAndVersion(
    db: Queryable,
    key: Pick<SkillVersion, 'organisationId' | 'skillId' | 'version'>,
  ): Promise<SkillVersion | undefined> {
    return findRow(db, skillVersionTable, key);
  },

  update(
    db: Queryable,
    id: SkillVersion['id'],
    changes: SkillVersionChanges,
  ): Promise<SkillVersion | undefined> {
    return updateRow(db, skillVersionTable, { id }, changes);
  },

  async listForSkill(db: Queryable, skillId: string): Promise<SkillVersion[]> {
    const { rows } = await db.query(`select ${skillVersionTable.select} from workspace.skill_versions where skill_id = $1 order by version`, [skillId]);
    return rows as SkillVersion[];
  },

  async findVersion(db: Queryable, skillId: string, version: number): Promise<SkillVersion | undefined> {
    const { rows } = await db.query(`select ${skillVersionTable.select} from workspace.skill_versions where skill_id = $1 and version = $2`, [skillId, version]);
    return rows[0] as SkillVersion | undefined;
  },

  /** The version being worked on (draft, in review or returned), locked. */
  async openForUpdate(db: Queryable, skillId: string): Promise<SkillVersion | undefined> {
    const { rows } = await db.query(
      `select ${skillVersionTable.select} from workspace.skill_versions where skill_id = $1 and state in ('draft', 'review', 'returned') for update`, [skillId]);
    return rows[0] as SkillVersion | undefined;
  },

  async nextVersion(db: Queryable, skillId: string): Promise<number> {
    const { rows } = await db.query('select coalesce(max(version), 0) + 1 as n from workspace.skill_versions where skill_id = $1', [skillId]);
    return Number((rows[0] as { n: number }).n);
  },
};
