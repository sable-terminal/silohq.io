// Data access for siloes.data_silo_vault_measurements, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloVaultMeasurementTable,
  type DataSiloVaultMeasurement,
  type NewDataSiloVaultMeasurement,
} from '../../models/siloes/dataSiloVaultMeasurement.model.ts';

export const dataSiloVaultMeasurementRepo = {
  insert(db: Queryable, row: NewDataSiloVaultMeasurement): Promise<DataSiloVaultMeasurement> {
    return insertRow(db, dataSiloVaultMeasurementTable, row);
  },

  findById(db: Queryable, id: DataSiloVaultMeasurement['id']): Promise<DataSiloVaultMeasurement | undefined> {
    return findRow(db, dataSiloVaultMeasurementTable, { id });
  },

  /** A Data Silo's latest measurement (ENG-678): the daily measure waits a day after it. */
  async latestFor(db: Queryable, warehouseProjectId: string): Promise<DataSiloVaultMeasurement | undefined> {
    const { rows } = await db.query(
      `select ${dataSiloVaultMeasurementTable.select} from siloes.data_silo_vault_measurements
        where warehouse_project_id = $1 order by measured_at desc limit 1`, [warehouseProjectId]);
    return rows[0] as DataSiloVaultMeasurement | undefined;
  },
};
