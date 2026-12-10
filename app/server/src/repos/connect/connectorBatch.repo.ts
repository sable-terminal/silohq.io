// Data access for connect.connector_batches, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  connectorBatchTable,
  type ConnectorBatch,
  type NewConnectorBatch,
} from '../../models/connect/connectorBatch.model.ts';

export const connectorBatchRepo = {
  insert(db: Queryable, row: NewConnectorBatch): Promise<ConnectorBatch> {
    return insertRow(db, connectorBatchTable, row);
  },

  findById(db: Queryable, id: ConnectorBatch['id']): Promise<ConnectorBatch | undefined> {
    return findRow(db, connectorBatchTable, { id });
  },

  /** A member's own lists, newest first (connector_batches_requester). */
  async listForMember(db: Queryable, membershipId: string, limit: number): Promise<ConnectorBatch[]> {
    const { rows } = await db.query(
      `select ${connectorBatchTable.select} from connect.connector_batches
        where requested_by = $1 order by created_at desc, id desc limit $2`, [membershipId, limit]);
    return rows as ConnectorBatch[];
  },
};
