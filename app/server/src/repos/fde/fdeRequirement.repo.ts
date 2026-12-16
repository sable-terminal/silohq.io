// Data access for fde.fde_requirements, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeRequirementTable,
  type FdeRequirement,
  type NewFdeRequirement,
} from '../../models/fde/fdeRequirement.model.ts';

export const fdeRequirementRepo = {
  insert(db: Queryable, row: NewFdeRequirement): Promise<FdeRequirement> {
    return insertRow(db, fdeRequirementTable, row);
  },

  findById(db: Queryable, id: FdeRequirement['id']): Promise<FdeRequirement | undefined> {
    return findRow(db, fdeRequirementTable, { id });
  },

  findByUseCaseIdAndRef(
    db: Queryable,
    key: Pick<FdeRequirement, 'organisationId' | 'useCaseId' | 'ref'>,
  ): Promise<FdeRequirement | undefined> {
    return findRow(db, fdeRequirementTable, key);
  },

  /** A use case's requirements, in number order. */
  async listForUseCase(db: Queryable, useCaseId: string): Promise<FdeRequirement[]> {
    const { rows } = await db.query(`select ${fdeRequirementTable.select} from fde.fde_requirements where use_case_id = $1 order by ref`, [useCaseId]);
    return rows as FdeRequirement[];
  },

  async nextRef(db: Queryable, useCaseId: string): Promise<number> {
    const { rows } = await db.query('select coalesce(max(ref), 0) + 1 as next from fde.fde_requirements where use_case_id = $1', [useCaseId]);
    return Number((rows[0] as { next: number }).next);
  },
};
