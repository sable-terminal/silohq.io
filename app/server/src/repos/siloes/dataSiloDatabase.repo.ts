// Data access for siloes.data_silo_databases, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloDatabaseTable,
  type DataSiloDatabase,
  type DataSiloDatabaseChanges,
  type NewDataSiloDatabase,
} from '../../models/siloes/dataSiloDatabase.model.ts';

export const dataSiloDatabaseRepo = {
  insert(db: Queryable, row: NewDataSiloDatabase): Promise<DataSiloDatabase> {
    return insertRow(db, dataSiloDatabaseTable, row);
  },

  findById(db: Queryable, id: DataSiloDatabase['id']): Promise<DataSiloDatabase | undefined> {
    return findRow(db, dataSiloDatabaseTable, { id });
  },

  update(db: Queryable, id: DataSiloDatabase['id'], changes: DataSiloDatabaseChanges): Promise<DataSiloDatabase | undefined> {
    return updateRow(db, dataSiloDatabaseTable, { id }, changes);
  },

  /** The organisation's own databases not dropped, by name (ENG-687). */
  async listActive(db: Queryable): Promise<DataSiloDatabase[]> {
    const { rows } = await db.query(
      `select ${dataSiloDatabaseTable.select} from siloes.data_silo_databases where status = 'active' order by name`);
    return rows as DataSiloDatabase[];
  },
};
