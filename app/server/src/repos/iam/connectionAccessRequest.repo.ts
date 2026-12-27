// Data access for iam.connection_access_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  connectionAccessRequestTable,
  type ConnectionAccessRequest,
  type ConnectionAccessRequestChanges,
  type NewConnectionAccessRequest,
} from '../../models/iam/connectionAccessRequest.model.ts';

export const connectionAccessRequestRepo = {
  insert(db: Queryable, row: NewConnectionAccessRequest): Promise<ConnectionAccessRequest> {
    return insertRow(db, connectionAccessRequestTable, row);
  },

  findById(db: Queryable, id: ConnectionAccessRequest['id']): Promise<ConnectionAccessRequest | undefined> {
    return findRow(db, connectionAccessRequestTable, { id });
  },

  update(
    db: Queryable,
    id: ConnectionAccessRequest['id'],
    changes: ConnectionAccessRequestChanges,
  ): Promise<ConnectionAccessRequest | undefined> {
    return updateRow(db, connectionAccessRequestTable, { id }, changes);
  },

  /** The open request for a connection and target (null: the whole organisation), if any. */
  async findOpen(db: Queryable, connectionId: string, granteeScopeId: string | null): Promise<ConnectionAccessRequest | undefined> {
    const { rows } = await db.query(
      `select ${connectionAccessRequestTable.select} from iam.connection_access_requests
       where connection_id = $1 and grantee_scope_id is not distinct from $2 and decided_at is null`, [connectionId, granteeScopeId]);
    return rows[0] as ConnectionAccessRequest | undefined;
  },

  /** Requests waiting for a super admin, oldest first; or, with requestedBy, one person's, newest first, decided ones too. */
  async list(db: Queryable, filter: { requestedBy?: string | undefined; connectionId?: string | undefined; limit: number })
    : Promise<ConnectionAccessRequest[]> {
    const { rows } = await db.query(
      `select ${connectionAccessRequestTable.select} from iam.connection_access_requests
       where ($1::uuid is null and decided_at is null or requested_by = $1)
         and ($2::uuid is null or connection_id = $2)
       order by case when $1::uuid is null then created_at end asc, created_at desc limit $3`,
      [filter.requestedBy ?? null, filter.connectionId ?? null, filter.limit]);
    return rows as ConnectionAccessRequest[];
  },

  /** Records a super admin's decision once; undefined when it was already decided. */
  async decide(db: Queryable, id: string, decidedBy: string, decision: 'approved' | 'declined'): Promise<ConnectionAccessRequest | undefined> {
    const { rows } = await db.query(
      `update iam.connection_access_requests set decided_by = $2, decided_at = now(), decision = $3
       where id = $1 and decided_at is null returning ${connectionAccessRequestTable.select}`, [id, decidedBy, decision]);
    return rows[0] as ConnectionAccessRequest | undefined;
  },
};
