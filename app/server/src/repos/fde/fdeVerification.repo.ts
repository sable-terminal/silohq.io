// Data access for fde.fde_verifications, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeVerificationTable,
  type FdeVerification,
  type NewFdeVerification,
} from '../../models/fde/fdeVerification.model.ts';

export const fdeVerificationRepo = {
  insert(db: Queryable, row: NewFdeVerification): Promise<FdeVerification> {
    return insertRow(db, fdeVerificationTable, row);
  },

  findById(db: Queryable, id: FdeVerification['id']): Promise<FdeVerification | undefined> {
    return findRow(db, fdeVerificationTable, { id });
  },

  /** How a use case's criteria were decided in one build round, oldest first. */
  async listForRound(db: Queryable, useCaseId: string, round: number): Promise<FdeVerification[]> {
    const { rows } = await db.query(
      `select ${fdeVerificationTable.select} from fde.fde_verifications where use_case_id = $1 and round = $2 order by recorded_at, id`, [useCaseId, round]);
    return rows as FdeVerification[];
  },

  async listForRequirement(db: Queryable, useCaseId: string, requirementId: string): Promise<FdeVerification[]> {
    const { rows } = await db.query(
      `select ${fdeVerificationTable.select} from fde.fde_verifications where use_case_id = $1 and requirement_id = $2 order by recorded_at, id`,
      [useCaseId, requirementId]);
    return rows as FdeVerification[];
  },
};
