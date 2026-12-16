// Data access for fde.fde_release_gates, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeReleaseGateTable,
  type FdeReleaseGate,
  type NewFdeReleaseGate,
} from '../../models/fde/fdeReleaseGate.model.ts';

export const fdeReleaseGateRepo = {
  insert(db: Queryable, row: NewFdeReleaseGate): Promise<FdeReleaseGate> {
    return insertRow(db, fdeReleaseGateTable, row);
  },

  findById(db: Queryable, id: FdeReleaseGate['id']): Promise<FdeReleaseGate | undefined> {
    return findRow(db, fdeReleaseGateTable, { id });
  },

  /** A use case's gates, newest first. */
  async listForUseCase(db: Queryable, useCaseId: string, limit = 50): Promise<FdeReleaseGate[]> {
    const { rows } = await db.query(
      `select ${fdeReleaseGateTable.select} from fde.fde_release_gates where use_case_id = $1 order by evaluated_at desc, id desc limit $2`, [useCaseId, limit]);
    return rows as FdeReleaseGate[];
  },
};
