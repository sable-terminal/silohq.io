// Data access for fde.fde_requirement_versions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeRequirementVersionTable,
  type FdeRequirementVersion,
  type FdeRequirementVersionPrimaryKey,
  type NewFdeRequirementVersion,
} from '../../models/fde/fdeRequirementVersion.model.ts';

export const fdeRequirementVersionRepo = {
  insert(db: Queryable, row: NewFdeRequirementVersion): Promise<FdeRequirementVersion> {
    return insertRow(db, fdeRequirementVersionTable, row);
  },

  findByKey(db: Queryable, key: FdeRequirementVersionPrimaryKey): Promise<FdeRequirementVersion | undefined> {
    return findRow(db, fdeRequirementVersionTable, key);
  },

  /** What each of a use case's requirements says now: its latest version. */
  async latestForUseCase(db: Queryable, useCaseId: string): Promise<FdeRequirementVersion[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementVersionTable.select} from fde.fde_requirement_versions
        where (requirement_id, version) in (select id, version from fde.fde_requirements where use_case_id = $1)`, [useCaseId]);
    return rows as FdeRequirementVersion[];
  },

  /** Every version of a requirement, oldest first. */
  async listForRequirement(db: Queryable, requirementId: string): Promise<FdeRequirementVersion[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementVersionTable.select} from fde.fde_requirement_versions where requirement_id = $1 order by version`, [requirementId]);
    return rows as FdeRequirementVersion[];
  },

  /**
   * ENG-627: each requirement's content version: the latest version that set its words and criteria (proposed,
   * confirmed, amended, reinstated), as against one that only records what the platform found.
   */
  async contentVersionsForUseCase(db: Queryable, useCaseId: string): Promise<Map<string, number>> {
    const { rows } = await db.query(
      `select requirement_id as "requirementId", max(version) as version from fde.fde_requirement_versions
        where requirement_id in (select id from fde.fde_requirements where use_case_id = $1)
          and change in ('proposed', 'confirmed', 'amended', 'reinstated')
        group by requirement_id`, [useCaseId]);
    return new Map((rows as { requirementId: string; version: number }[]).map((r) => [r.requirementId, Number(r.version)]));
  },

  /** ENG-627: each of a use case's requirements as first written, to say who raised it. */
  async firstForUseCase(db: Queryable, useCaseId: string): Promise<FdeRequirementVersion[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementVersionTable.select} from fde.fde_requirement_versions
        where version = 1 and requirement_id in (select id from fde.fde_requirements where use_case_id = $1)`, [useCaseId]);
    return rows as FdeRequirementVersion[];
  },
};
