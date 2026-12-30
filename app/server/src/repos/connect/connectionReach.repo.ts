// Data access for connect.connection_reach, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  connectionReachTable,
  type ConnectionReach,
  type ConnectionReachChanges,
  type ConnectionReachPrimaryKey,
  type NewConnectionReach,
} from '../../models/connect/connectionReach.model.ts';

export const connectionReachRepo = {
  insert(db: Queryable, row: NewConnectionReach): Promise<ConnectionReach> {
    return insertRow(db, connectionReachTable, row);
  },

  findByKey(db: Queryable, key: ConnectionReachPrimaryKey): Promise<ConnectionReach | undefined> {
    return findRow(db, connectionReachTable, key);
  },

  update(
    db: Queryable,
    key: ConnectionReachPrimaryKey,
    changes: ConnectionReachChanges,
  ): Promise<ConnectionReach | undefined> {
    return updateRow(db, connectionReachTable, key, changes);
  },

  /** ENG-818: the latest check of a connection, written whole: its first, or over the last. */
  async put(db: Queryable, row: NewConnectionReach): Promise<ConnectionReach> {
    const { rows } = await db.query(
      `insert into connect.connection_reach (organisation_id, connection_id, checked_at, failures, failing_since, reason, outage_id)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (organisation_id, connection_id) do update set checked_at = excluded.checked_at, failures = excluded.failures,
         failing_since = excluded.failing_since, reason = excluded.reason, outage_id = excluded.outage_id
       returning ${connectionReachTable.select}`,
      [row.organisationId, row.connectionId, row.checkedAt, row.failures ?? 0, row.failingSince ?? null, row.reason ?? null, row.outageId ?? null]);
    return rows[0] as ConnectionReach;
  },

  /**
   * ENG-818: connections due a check, across organisations (identifiers only, through a definer function): never checked,
   * checked longer ago than the interval, or failing once and checked longer ago than the retry.
   */
  async due(db: Queryable, intervalSeconds: number, retrySeconds: number, limit: number): Promise<{ organisationId: string; connectionId: string }[]> {
    const { rows } = await db.query(
      `select organisation_id as "organisationId", connection_id as "connectionId"
       from connect.connections_due_for_reach_check(make_interval(secs => $1), make_interval(secs => $2), $3)`, [intervalSeconds, retrySeconds, limit]);
    return rows as { organisationId: string; connectionId: string }[];
  },
};
