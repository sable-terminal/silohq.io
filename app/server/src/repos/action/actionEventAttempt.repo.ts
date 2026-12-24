// Data access for action.action_event_attempts, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  actionEventAttemptTable,
  type ActionEventAttempt,
  type NewActionEventAttempt,
} from '../../models/action/actionEventAttempt.model.ts';

export const actionEventAttemptRepo = {
  insert(db: Queryable, row: NewActionEventAttempt): Promise<ActionEventAttempt> {
    return insertRow(db, actionEventAttemptTable, row);
  },

  findById(db: Queryable, id: ActionEventAttempt['id']): Promise<ActionEventAttempt | undefined> {
    return findRow(db, actionEventAttemptTable, { id });
  },

  /** A delivery's attempts, in the order they were made. */
  async listByDelivery(db: Queryable, deliveryId: string): Promise<ActionEventAttempt[]> {
    const { rows } = await db.query(
      `select ${actionEventAttemptTable.select} from action.action_event_attempts where delivery_id = $1 order by attempt`, [deliveryId]);
    return rows as ActionEventAttempt[];
  },
};
