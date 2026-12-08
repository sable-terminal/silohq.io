// Data access for workspace.app_drafting, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  appDraftingTable,
  type AppDrafting,
  type AppDraftingChanges,
  type NewAppDrafting,
} from '../../models/workspace/appDrafting.model.ts';

export const appDraftingRepo = {
  insert(db: Queryable, row: NewAppDrafting): Promise<AppDrafting> {
    return insertRow(db, appDraftingTable, row);
  },

  findById(db: Queryable, id: AppDrafting['id']): Promise<AppDrafting | undefined> {
    return findRow(db, appDraftingTable, { id });
  },

  update(
    db: Queryable,
    id: AppDrafting['id'],
    changes: AppDraftingChanges,
  ): Promise<AppDrafting | undefined> {
    return updateRow(db, appDraftingTable, { id }, changes);
  },

  /** Locks the record while its worker or Undo changes it. */
  async findForUpdate(db: Queryable, id: string): Promise<AppDrafting | undefined> {
    const { rows } = await db.query(`select ${appDraftingTable.select} from workspace.app_drafting where id = $1 for update`, [id]);
    return rows[0] as AppDrafting | undefined;
  },

  /** An app's requests, newest first (app_drafting_app). */
  async listForApp(db: Queryable, appId: string, limit: number): Promise<AppDrafting[]> {
    const { rows } = await db.query(
      `select ${appDraftingTable.select} from workspace.app_drafting where app_id = $1 order by created_at desc, id desc limit $2`, [appId, limit]);
    return rows as AppDrafting[];
  },

  /** The request on an app still queued or working, if any (at most one: app_drafting_one_working). */
  async working(db: Queryable, appId: string): Promise<AppDrafting | undefined> {
    const { rows } = await db.query(
      `select ${appDraftingTable.select} from workspace.app_drafting where app_id = $1 and state in ('queued', 'working')`, [appId]);
    return rows[0] as AppDrafting | undefined;
  },
};
