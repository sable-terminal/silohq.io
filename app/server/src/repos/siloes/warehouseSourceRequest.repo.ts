// Data access for siloes.warehouse_source_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  warehouseSourceRequestTable,
  type NewWarehouseSourceRequest,
  type WarehouseSourceRequest,
  type WarehouseSourceRequestChanges,
} from '../../models/siloes/warehouseSourceRequest.model.ts';

export const warehouseSourceRequestRepo = {
  insert(db: Queryable, row: NewWarehouseSourceRequest): Promise<WarehouseSourceRequest> {
    return insertRow(db, warehouseSourceRequestTable, row);
  },

  findById(db: Queryable, id: WarehouseSourceRequest['id']): Promise<WarehouseSourceRequest | undefined> {
    return findRow(db, warehouseSourceRequestTable, { id });
  },

  findByWarehouseProjectIdAndConnectionId(
    db: Queryable,
    key: Pick<WarehouseSourceRequest, 'organisationId' | 'warehouseProjectId' | 'connectionId'>,
  ): Promise<WarehouseSourceRequest | undefined> {
    return findRow(db, warehouseSourceRequestTable, key);
  },

  update(
    db: Queryable,
    id: WarehouseSourceRequest['id'],
    changes: WarehouseSourceRequestChanges,
  ): Promise<WarehouseSourceRequest | undefined> {
    return updateRow(db, warehouseSourceRequestTable, { id }, changes);
  },

  /** A system waiting for approval, recorded once: false where it was already recorded (ENG-685). */
  async request(db: Queryable, row: Pick<WarehouseSourceRequest, 'id' | 'organisationId' | 'warehouseProjectId' | 'connectionId' | 'requestedBy'>): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into siloes.warehouse_source_requests (id, organisation_id, warehouse_project_id, connection_id, requested_by)
       values ($1, $2, $3, $4, $5) on conflict (organisation_id, warehouse_project_id, connection_id) do nothing`,
      [row.id, row.organisationId, row.warehouseProjectId, row.connectionId, row.requestedBy]);
    return rowCount === 1;
  },

  /** A Warehouse's requests, oldest first. */
  async listForProject(db: Queryable, warehouseProjectId: string): Promise<WarehouseSourceRequest[]> {
    const { rows } = await db.query(
      `select ${warehouseSourceRequestTable.select} from siloes.warehouse_source_requests where warehouse_project_id = $1 order by requested_at, id`,
      [warehouseProjectId]);
    return rows as WarehouseSourceRequest[];
  },
};
