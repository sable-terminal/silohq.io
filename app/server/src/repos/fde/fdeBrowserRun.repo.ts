// Data access for fde.fde_browser_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  fdeBrowserRunTable,
  type FdeBrowserRun,
  type NewFdeBrowserRun,
} from '../../models/fde/fdeBrowserRun.model.ts';

export const fdeBrowserRunRepo = {
  insert(db: Queryable, row: NewFdeBrowserRun): Promise<FdeBrowserRun> {
    return insertRow(db, fdeBrowserRunTable, row);
  },

  findById(db: Queryable, id: FdeBrowserRun['id']): Promise<FdeBrowserRun | undefined> {
    return findRow(db, fdeBrowserRunTable, { id });
  },

  /** ENG-628: a use case's runs, newest first: what its app tests did, round by round. */
  async listForUseCase(db: Queryable, useCaseId: string, limit = 200): Promise<FdeBrowserRun[]> {
    const { rows } = await db.query(
      `select ${fdeBrowserRunTable.select} from fde.fde_browser_runs where use_case_id = $1 order by ended_at desc, id limit $2`, [useCaseId, limit]);
    return rows as FdeBrowserRun[];
  },
};
