// Data access for workspace.ask_pending_turns, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  askPendingTurnTable,
  type AskPendingTurn,
  type AskPendingTurnChanges,
  type NewAskPendingTurn,
} from '../../models/workspace/askPendingTurn.model.ts';

export const askPendingTurnRepo = {
  insert(db: Queryable, row: NewAskPendingTurn): Promise<AskPendingTurn> {
    return insertRow(db, askPendingTurnTable, row);
  },

  findById(db: Queryable, id: AskPendingTurn['id']): Promise<AskPendingTurn | undefined> {
    return findRow(db, askPendingTurnTable, { id });
  },

  findByThreadId(
    db: Queryable,
    key: Pick<AskPendingTurn, 'organisationId' | 'threadId'>,
  ): Promise<AskPendingTurn | undefined> {
    return findRow(db, askPendingTurnTable, key);
  },

  update(
    db: Queryable,
    id: AskPendingTurn['id'],
    changes: AskPendingTurnChanges,
  ): Promise<AskPendingTurn | undefined> {
    return updateRow(db, askPendingTurnTable, { id }, changes);
  },

  remove(db: Queryable, id: AskPendingTurn['id']): Promise<boolean> {
    return deleteRow(db, askPendingTurnTable, { id });
  },

  /** Of these threads, those with a question still being answered: its job waiting or working. */
  async answering(db: Queryable, threadIds: readonly string[]): Promise<Set<string>> {
    if (threadIds.length === 0) return new Set();
    const { rows } = await db.query(
      `select p.thread_id as "threadId" from workspace.ask_pending_turns p
         join platform.background_jobs j on j.organisation_id = p.organisation_id and j.id = p.background_job_id
        where p.thread_id = any($1) and j.status in ('queued', 'running')`, [threadIds]);
    return new Set((rows as { threadId: string }[]).map((r) => r.threadId));
  },
};
