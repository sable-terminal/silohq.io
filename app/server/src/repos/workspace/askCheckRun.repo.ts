// Data access for workspace.ask_check_runs, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  askCheckRunTable,
  type AskCheckRun,
  type AskCheckRunChanges,
  type NewAskCheckRun,
} from '../../models/workspace/askCheckRun.model.ts';

export const askCheckRunRepo = {
  insert(db: Queryable, row: NewAskCheckRun): Promise<AskCheckRun> {
    return insertRow(db, askCheckRunTable, row);
  },

  findById(db: Queryable, id: AskCheckRun['id']): Promise<AskCheckRun | undefined> {
    return findRow(db, askCheckRunTable, { id });
  },

  update(db: Queryable, id: AskCheckRun['id'], changes: AskCheckRunChanges): Promise<AskCheckRun | undefined> {
    return updateRow(db, askCheckRunTable, { id }, changes);
  },

  /** A person's runs, newest first. */
  async listMine(db: Queryable, ownerMembershipId: string, limit: number): Promise<AskCheckRun[]> {
    const { rows } = await db.query(
      `select ${askCheckRunTable.select} from workspace.ask_check_runs where owner_membership_id = $1 order by started_at desc, id desc limit $2`, [ownerMembershipId, limit]);
    return rows as AskCheckRun[];
  },
};
