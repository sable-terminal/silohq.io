// Data access for fde.fde_requirement_links, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeRequirementLinkTable,
  type FdeRequirementLink,
  type NewFdeRequirementLink,
} from '../../models/fde/fdeRequirementLink.model.ts';

export const fdeRequirementLinkRepo = {
  insert(db: Queryable, row: NewFdeRequirementLink): Promise<FdeRequirementLink> {
    return insertRow(db, fdeRequirementLinkTable, row);
  },

  findById(db: Queryable, id: FdeRequirementLink['id']): Promise<FdeRequirementLink | undefined> {
    return findRow(db, fdeRequirementLinkTable, { id });
  },

  /** Every link of a use case's requirements, oldest first. */
  async listForUseCase(db: Queryable, useCaseId: string): Promise<FdeRequirementLink[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementLinkTable.select} from fde.fde_requirement_links
        where requirement_id in (select id from fde.fde_requirements where use_case_id = $1) order by created_at, id`, [useCaseId]);
    return rows as FdeRequirementLink[];
  },

  async listForRequirement(db: Queryable, requirementId: string): Promise<FdeRequirementLink[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementLinkTable.select} from fde.fde_requirement_links where requirement_id = $1 order by created_at, id`, [requirementId]);
    return rows as FdeRequirementLink[];
  },

  /** The requirements an artefact was accepted to deliver: how a later change finds what it affects. */
  async appliedAs(db: Queryable, artefactKind: string, artefactId: string): Promise<FdeRequirementLink[]> {
    const { rows } = await db.query(
      `select ${fdeRequirementLinkTable.select} from fde.fde_requirement_links
        where kind = 'applied_as' and artefact_kind = $1 and artefact_id = $2 order by created_at, id`, [artefactKind, artefactId]);
    return rows as FdeRequirementLink[];
  },
};
