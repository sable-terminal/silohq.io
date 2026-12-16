// Data access for fde.fde_assurance_tests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeAssuranceTestTable,
  type FdeAssuranceTest,
  type NewFdeAssuranceTest,
} from '../../models/fde/fdeAssuranceTest.model.ts';

export const fdeAssuranceTestRepo = {
  insert(db: Queryable, row: NewFdeAssuranceTest): Promise<FdeAssuranceTest> {
    return insertRow(db, fdeAssuranceTestTable, row);
  },

  findById(db: Queryable, id: FdeAssuranceTest['id']): Promise<FdeAssuranceTest | undefined> {
    return findRow(db, fdeAssuranceTestTable, { id });
  },

  /** A use case's assurance tests, oldest first. */
  async listForUseCase(db: Queryable, useCaseId: string): Promise<FdeAssuranceTest[]> {
    const { rows } = await db.query(
      `select ${fdeAssuranceTestTable.select} from fde.fde_assurance_tests where use_case_id = $1 order by created_at, id`, [useCaseId]);
    return rows as FdeAssuranceTest[];
  },
};
