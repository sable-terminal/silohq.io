// Data access for action.action_event_deliveries, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  actionEventDeliveryTable,
  type ActionEventDelivery,
  type ActionEventDeliveryChanges,
  type NewActionEventDelivery,
} from '../../models/action/actionEventDelivery.model.ts';

export const actionEventDeliveryRepo = {
  /** Once per subscription and event: a redelivered event adds nothing. Returns whether it was new. */
  async insertOnce(db: Queryable, row: NewActionEventDelivery & { eventName: string }): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into action.action_event_deliveries (id, organisation_id, subscription_id, event_id, event_name, mutation_id, receipt_id, payload)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (organisation_id, subscription_id, event_id) do nothing`,
      [row.id, row.organisationId, row.subscriptionId, row.eventId, row.eventName, row.mutationId ?? null, row.receiptId ?? null,
        JSON.stringify(row.payload)]);
    return (rowCount ?? 0) > 0;
  },

  /** A subscription's deliveries, newest first, after the cursor; limit + 1 are read so the caller knows if more follow. */
  async page(db: Queryable, filter: {
    subscriptionId: string; status?: string | undefined; event?: string | undefined; before?: { createdAt: string; id: string } | undefined; limit: number;
  }): Promise<ActionEventDelivery[]> {
    const { rows } = await db.query(
      `select ${actionEventDeliveryTable.select} from action.action_event_deliveries
       where subscription_id = $1 and ($2::text is null or status = $2) and ($3::text is null or event_name = $3)
         and ($4::timestamptz is null or (created_at, id) < ($4::timestamptz, $5::uuid))
       order by created_at desc, id desc limit $6`,
      [filter.subscriptionId, filter.status ?? null, filter.event ?? null, filter.before?.createdAt ?? null, filter.before?.id ?? null, filter.limit + 1]);
    return rows as ActionEventDelivery[];
  },

  /** Back to waiting, now, with a new 24-hour window; its attempts stay counted and kept. */
  async redeliver(db: Queryable, id: string, at: string): Promise<ActionEventDelivery | undefined> {
    const { rows } = await db.query(
      `update action.action_event_deliveries set status = 'pending', next_attempt_at = $2, window_started_at = $2,
         delivered_at = null, dead_lettered_at = null, withheld_at = null
       where id = $1 and status <> 'pending' and not test returning ${actionEventDeliveryTable.select}`, [id, at]);
    return rows[0] as ActionEventDelivery | undefined;
  },

  /** Across organisations: deliveries due to an active subscription (identifiers only). */
  async due(db: Queryable, now: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", id from action.action_event_deliveries_due($1::timestamptz, $2)', [now, limit]);
    return rows as { organisationId: string; id: string }[];
  },

  /** A subscription's deliveries still pending: dead-lettered with it. */
  async deadLetterPending(db: Queryable, subscriptionId: string, at: string): Promise<number> {
    const { rowCount } = await db.query(
      `update action.action_event_deliveries set status = 'dead_lettered', dead_lettered_at = $2
       where subscription_id = $1 and status = 'pending'`, [subscriptionId, at]);
    return rowCount ?? 0;
  },

  insert(db: Queryable, row: NewActionEventDelivery): Promise<ActionEventDelivery> {
    return insertRow(db, actionEventDeliveryTable, row);
  },

  findById(db: Queryable, id: ActionEventDelivery['id']): Promise<ActionEventDelivery | undefined> {
    return findRow(db, actionEventDeliveryTable, { id });
  },

  findBySubscriptionIdAndEventId(
    db: Queryable,
    key: Pick<ActionEventDelivery, 'organisationId' | 'subscriptionId' | 'eventId'>,
  ): Promise<ActionEventDelivery | undefined> {
    return findRow(db, actionEventDeliveryTable, key);
  },

  update(
    db: Queryable,
    id: ActionEventDelivery['id'],
    changes: ActionEventDeliveryChanges,
  ): Promise<ActionEventDelivery | undefined> {
    return updateRow(db, actionEventDeliveryTable, { id }, changes);
  },
};
