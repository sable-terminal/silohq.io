// Data access for siloes.data_silo_policy_views, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloPolicyViewTable,
  type DataSiloPolicyView,
  type DataSiloPolicyViewChanges,
  type DataSiloPolicyViewPrimaryKey,
  type NewDataSiloPolicyView,
} from '../../models/siloes/dataSiloPolicyView.model.ts';

export const dataSiloPolicyViewRepo = {
  insert(db: Queryable, row: NewDataSiloPolicyView): Promise<DataSiloPolicyView> {
    return insertRow(db, dataSiloPolicyViewTable, row);
  },

  findByKey(db: Queryable, key: DataSiloPolicyViewPrimaryKey): Promise<DataSiloPolicyView | undefined> {
    return findRow(db, dataSiloPolicyViewTable, key);
  },

  findByEngineName(
    db: Queryable,
    engineName: DataSiloPolicyView['engineName'],
  ): Promise<DataSiloPolicyView | undefined> {
    return findRow(db, dataSiloPolicyViewTable, { engineName });
  },

  update(
    db: Queryable,
    key: DataSiloPolicyViewPrimaryKey,
    changes: DataSiloPolicyViewChanges,
  ): Promise<DataSiloPolicyView | undefined> {
    return updateRow(db, dataSiloPolicyViewTable, key, changes);
  },

  remove(db: Queryable, key: DataSiloPolicyViewPrimaryKey): Promise<boolean> {
    return deleteRow(db, dataSiloPolicyViewTable, key);
  },

  /** The organisation's people's view databases. */
  async listForOrganisation(db: Queryable): Promise<DataSiloPolicyView[]> {
    const { rows } = await db.query(`select ${dataSiloPolicyViewTable.select} from siloes.data_silo_policy_views order by membership_id`);
    return rows as DataSiloPolicyView[];
  },
};
