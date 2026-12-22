// Data access for siloes.data_silo_functions, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloFunctionTable,
  type DataSiloFunction,
  type DataSiloFunctionChanges,
  type NewDataSiloFunction,
} from '../../models/siloes/dataSiloFunction.model.ts';

export const dataSiloFunctionRepo = {
  insert(db: Queryable, row: NewDataSiloFunction): Promise<DataSiloFunction> {
    return insertRow(db, dataSiloFunctionTable, row);
  },

  findById(db: Queryable, id: DataSiloFunction['id']): Promise<DataSiloFunction | undefined> {
    return findRow(db, dataSiloFunctionTable, { id });
  },

  update(
    db: Queryable,
    id: DataSiloFunction['id'],
    changes: DataSiloFunctionChanges,
  ): Promise<DataSiloFunction | undefined> {
    return updateRow(db, dataSiloFunctionTable, { id }, changes);
  },

  /** A database's live functions, by name (ENG-694). */
  async listLive(db: Queryable, databaseId: string): Promise<DataSiloFunction[]> {
    const { rows } = await db.query(
      `select ${dataSiloFunctionTable.select} from siloes.data_silo_functions where database_id = $1 and dropped_at is null order by name`, [databaseId]);
    return rows as DataSiloFunction[];
  },

  /** A live function of a database by its name. */
  async findLive(db: Queryable, databaseId: string, name: string): Promise<DataSiloFunction | undefined> {
    const { rows } = await db.query(
      `select ${dataSiloFunctionTable.select} from siloes.data_silo_functions where database_id = $1 and name = $2 and dropped_at is null`, [databaseId, name]);
    return rows[0] as DataSiloFunction | undefined;
  },

  /** Dropped, once: by whom and when. */
  async markDropped(db: Queryable, id: string, by: string): Promise<DataSiloFunction | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_functions set dropped_by = $2, dropped_at = now() where id = $1 and dropped_at is null returning ${dataSiloFunctionTable.select}`, [id, by]);
    return rows[0] as DataSiloFunction | undefined;
  },

  /** Every live function of a dropped database, gone with it. How many. */
  async markDatabaseDropped(db: Queryable, databaseId: string, by: string): Promise<number> {
    const { rowCount } = await db.query(
      'update siloes.data_silo_functions set dropped_by = $2, dropped_at = now() where database_id = $1 and dropped_at is null', [databaseId, by]);
    return rowCount ?? 0;
  },
};
