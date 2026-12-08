// Data access for workspace.ask_turn_changes, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  askTurnChangeTable,
  type AskTurnChange,
  type NewAskTurnChange,
} from '../../models/workspace/askTurnChange.model.ts';

export const askTurnChangeRepo = {
  insert(db: Queryable, row: NewAskTurnChange): Promise<AskTurnChange> {
    return insertRow(db, askTurnChangeTable, row);
  },

  findById(db: Queryable, id: AskTurnChange['id']): Promise<AskTurnChange | undefined> {
    return findRow(db, askTurnChangeTable, { id });
  },

  findByThreadIdAndTurnSequenceAndMutationId(
    db: Queryable,
    key: Pick<AskTurnChange, 'organisationId' | 'threadId' | 'turnSequence' | 'mutationId'>,
  ): Promise<AskTurnChange | undefined> {
    return findRow(db, askTurnChangeTable, key);
  },

  /** The changes proposed from a thread, oldest first, by turn. */
  async listForThread(db: Queryable, threadId: string): Promise<AskTurnChange[]> {
    const { rows } = await db.query(
      `select ${askTurnChangeTable.select} from workspace.ask_turn_changes where thread_id = $1 order by created_at`, [threadId]);
    return rows as AskTurnChange[];
  },
};
