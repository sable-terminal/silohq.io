// Data access for connect.connector_batch_items, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  connectorBatchItemTable,
  type ConnectorBatchItem,
  type ConnectorBatchItemChanges,
  type NewConnectorBatchItem,
} from '../../models/connect/connectorBatchItem.model.ts';

export const connectorBatchItemRepo = {
  insert(db: Queryable, row: NewConnectorBatchItem): Promise<ConnectorBatchItem> {
    return insertRow(db, connectorBatchItemTable, row);
  },

  findById(db: Queryable, id: ConnectorBatchItem['id']): Promise<ConnectorBatchItem | undefined> {
    return findRow(db, connectorBatchItemTable, { id });
  },

  findByBatchIdAndPosition(
    db: Queryable,
    key: Pick<ConnectorBatchItem, 'organisationId' | 'batchId' | 'position'>,
  ): Promise<ConnectorBatchItem | undefined> {
    return findRow(db, connectorBatchItemTable, key);
  },

  update(
    db: Queryable,
    id: ConnectorBatchItem['id'],
    changes: ConnectorBatchItemChanges,
  ): Promise<ConnectorBatchItem | undefined> {
    return updateRow(db, connectorBatchItemTable, { id }, changes);
  },

  /** A list's systems, in the order they were typed (its unique key on batch and position). */
  async listForBatch(db: Queryable, batchId: string): Promise<ConnectorBatchItem[]> {
    const { rows } = await db.query(
      `select ${connectorBatchItemTable.select} from connect.connector_batch_items where batch_id = $1 order by position`, [batchId]);
    return rows as ConnectorBatchItem[];
  },

  /** The list a connection was made from, if it was (connector_batch_items_connection). */
  async findByConnection(db: Queryable, connectionId: string): Promise<ConnectorBatchItem | undefined> {
    const { rows } = await db.query(
      `select ${connectorBatchItemTable.select} from connect.connector_batch_items
        where connection_id = $1 and status <> 'removed' order by created_at desc limit 1`, [connectionId]);
    return rows[0] as ConnectorBatchItem | undefined;
  },
};
