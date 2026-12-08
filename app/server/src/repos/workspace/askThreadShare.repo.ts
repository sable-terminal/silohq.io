// Data access for workspace.ask_thread_shares, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  askThreadShareTable,
  type AskThreadShare,
  type AskThreadShareChanges,
  type NewAskThreadShare,
} from '../../models/workspace/askThreadShare.model.ts';

export const askThreadShareRepo = {
  insert(db: Queryable, row: NewAskThreadShare): Promise<AskThreadShare> {
    return insertRow(db, askThreadShareTable, row);
  },

  findById(db: Queryable, id: AskThreadShare['id']): Promise<AskThreadShare | undefined> {
    return findRow(db, askThreadShareTable, { id });
  },

  update(
    db: Queryable,
    id: AskThreadShare['id'],
    changes: AskThreadShareChanges,
  ): Promise<AskThreadShare | undefined> {
    return updateRow(db, askThreadShareTable, { id }, changes);
  },

  /** A thread's live shares. */
  async listForThread(db: Queryable, threadId: string): Promise<AskThreadShare[]> {
    const { rows } = await db.query(
      `select ${askThreadShareTable.select} from workspace.ask_thread_shares where thread_id = $1 and revoked_at is null order by created_at`, [threadId]);
    return rows as AskThreadShare[];
  },

  /** The threads shared with one person, live shares only, newest first. */
  async listForGrantee(db: Queryable, membershipId: string, limit: number): Promise<AskThreadShare[]> {
    const { rows } = await db.query(
      `select ${askThreadShareTable.select} from workspace.ask_thread_shares where grantee_membership_id = $1 and revoked_at is null
        order by created_at desc, id desc limit $2`, [membershipId, limit]);
    return rows as AskThreadShare[];
  },

  /** One person's live share of a thread. */
  async findLive(db: Queryable, threadId: string, membershipId: string): Promise<AskThreadShare | undefined> {
    const { rows } = await db.query(
      `select ${askThreadShareTable.select} from workspace.ask_thread_shares where thread_id = $1 and grantee_membership_id = $2 and revoked_at is null`, [threadId, membershipId]);
    return rows[0] as AskThreadShare | undefined;
  },
};
