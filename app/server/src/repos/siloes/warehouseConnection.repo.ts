// Data access for siloes.warehouse_connections, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  warehouseConnectionTable,
  type NewWarehouseConnection,
  type WarehouseConnection,
} from '../../models/siloes/warehouseConnection.model.ts';

export const warehouseConnectionRepo = {
  insert(db: Queryable, row: NewWarehouseConnection): Promise<WarehouseConnection> {
    return insertRow(db, warehouseConnectionTable, row);
  },

  findById(db: Queryable, id: WarehouseConnection['id']): Promise<WarehouseConnection | undefined> {
    return findRow(db, warehouseConnectionTable, { id });
  },

  findByWarehouseProjectIdAndConnectionId(
    db: Queryable,
    key: Pick<WarehouseConnection, 'organisationId' | 'warehouseProjectId' | 'connectionId'>,
  ): Promise<WarehouseConnection | undefined> {
    return findRow(db, warehouseConnectionTable, key);
  },

  /** A connection the Warehouse's principal was granted, recorded once: false where it was already recorded. */
  async record(db: Queryable, row: Pick<WarehouseConnection, 'id' | 'organisationId' | 'warehouseProjectId' | 'connectionId' | 'grantedBy'>): Promise<boolean> {
    const { rowCount } = await db.query(
      `insert into siloes.warehouse_connections (id, organisation_id, warehouse_project_id, connection_id, granted_by)
       values ($1, $2, $3, $4, $5) on conflict (organisation_id, warehouse_project_id, connection_id) do nothing`,
      [row.id, row.organisationId, row.warehouseProjectId, row.connectionId, row.grantedBy]);
    return rowCount === 1;
  },

  /** A Warehouse's kept connections, with who granted each and when. */
  async listForProject(db: Queryable, warehouseProjectId: string): Promise<WarehouseConnection[]> {
    const { rows } = await db.query(
      `select ${warehouseConnectionTable.select} from siloes.warehouse_connections where warehouse_project_id = $1 order by granted_at, id`, [warehouseProjectId]);
    return rows as WarehouseConnection[];
  },

  /** The connections a Warehouse's principal was granted read on (ENG-680). */
  async listConnectionIds(db: Queryable, warehouseProjectId: string): Promise<string[]> {
    const { rows } = await db.query(
      'select connection_id from siloes.warehouse_connections where warehouse_project_id = $1 order by granted_at, id', [warehouseProjectId]);
    return rows.map((r: { connection_id: string }) => r.connection_id);
  },
};
