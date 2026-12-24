// Data access for action.action_event_subscriptions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  actionEventSubscriptionTable,
  type ActionEventSubscription,
  type ActionEventSubscriptionChanges,
  type NewActionEventSubscription,
} from '../../models/action/actionEventSubscription.model.ts';

export const actionEventSubscriptionRepo = {
  insert(db: Queryable, row: NewActionEventSubscription): Promise<ActionEventSubscription> {
    return insertRow(db, actionEventSubscriptionTable, row);
  },

  findById(db: Queryable, id: ActionEventSubscription['id']): Promise<ActionEventSubscription | undefined> {
    return findRow(db, actionEventSubscriptionTable, { id });
  },

  findByEndpointUrlAndSecretRef(
    db: Queryable,
    key: Pick<ActionEventSubscription, 'organisationId' | 'endpointUrl' | 'secretRef'>,
  ): Promise<ActionEventSubscription | undefined> {
    return findRow(db, actionEventSubscriptionTable, key);
  },

  update(
    db: Queryable,
    id: ActionEventSubscription['id'],
    changes: ActionEventSubscriptionChanges,
  ): Promise<ActionEventSubscription | undefined> {
    return updateRow(db, actionEventSubscriptionTable, { id }, changes);
  },

  /** The organisation's subscriptions, newest first; deleted ones are not listed. With madeBy, only those that person made. */
  async list(db: Queryable, limit: number, madeBy?: string): Promise<ActionEventSubscription[]> {
    const { rows } = await db.query(
      `select ${actionEventSubscriptionTable.select} from action.action_event_subscriptions
       where status <> 'deleted' and ($2::uuid is null or created_by = $2) order by created_at desc, id desc limit $1`, [limit, madeBy ?? null]);
    return rows as ActionEventSubscription[];
  },

  /** Each subscription's most recent delivery other than a test. */
  async lastDeliveries(db: Queryable, ids: readonly string[]): Promise<Map<string, { status: string; at: string; lastStatus: number | null }>> {
    if (ids.length === 0) return new Map();
    const { rows } = await db.query(
      `select distinct on (d.subscription_id) d.subscription_id as "subscriptionId", d.status,
              coalesce(d.delivered_at, d.dead_lettered_at, d.withheld_at, d.updated_at) as at, d.last_status as "lastStatus"
       from action.action_event_deliveries d where d.subscription_id = any($1::uuid[]) and not d.test
       order by d.subscription_id, d.created_at desc, d.id desc`, [ids]);
    return new Map((rows as { subscriptionId: string; status: string; at: Date | string; lastStatus: number | null }[])
      .map((r) => [r.subscriptionId, { status: r.status, at: new Date(r.at).toISOString(), lastStatus: r.lastStatus }]));
  },

  /** The organisation's active subscriptions: those an event is offered to. */
  async listActive(db: Queryable): Promise<ActionEventSubscription[]> {
    const { rows } = await db.query(
      `select ${actionEventSubscriptionTable.select} from action.action_event_subscriptions where status = 'active' order by id`);
    return rows as ActionEventSubscription[];
  },
};
