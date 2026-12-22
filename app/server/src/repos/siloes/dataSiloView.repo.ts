// Data access for siloes.data_silo_views, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloViewTable,
  type DataSiloView,
  type DataSiloViewChanges,
  type NewDataSiloView,
} from '../../models/siloes/dataSiloView.model.ts';

export const dataSiloViewRepo = {
  insert(db: Queryable, row: NewDataSiloView): Promise<DataSiloView> {
    return insertRow(db, dataSiloViewTable, row);
  },

  findById(db: Queryable, id: DataSiloView['id']): Promise<DataSiloView | undefined> {
    return findRow(db, dataSiloViewTable, { id });
  },

  update(
    db: Queryable,
    id: DataSiloView['id'],
    changes: DataSiloViewChanges,
  ): Promise<DataSiloView | undefined> {
    return updateRow(db, dataSiloViewTable, { id }, changes);
  },

  /** The live record of a view, by its database, kind and name (ENG-701). */
  async findLive(db: Queryable, databaseId: string, kind: DataSiloView['kind'], name: string): Promise<DataSiloView | undefined> {
    const { rows } = await db.query(
      `select ${dataSiloViewTable.select} from siloes.data_silo_views where database_id = $1 and kind = $2 and name = $3 and removed_at is null`,
      [databaseId, kind, name]);
    return rows[0] as DataSiloView | undefined;
  },

  /** Every live view on its maker's rights in the organisation. */
  async listLive(db: Queryable): Promise<DataSiloView[]> {
    const { rows } = await db.query(`select ${dataSiloViewTable.select} from siloes.data_silo_views where removed_at is null order by made_at, id`);
    return rows as DataSiloView[];
  },

  /** Removed, once, with why. */
  async markRemoved(db: Queryable, id: string, reason: NonNullable<DataSiloView['removedReason']>): Promise<DataSiloView | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_views set removed_at = now(), removed_reason = $2 where id = $1 and removed_at is null returning ${dataSiloViewTable.select}`,
      [id, reason]);
    return rows[0] as DataSiloView | undefined;
  },

  /** The organisations with live views on their makers' rights, across organisations (security definer). */
  async organisationsWithLive(db: Queryable, limit: number): Promise<string[]> {
    const { rows } = await db.query('select organisation_id from siloes.organisations_with_maker_views($1)', [limit]);
    return (rows as { organisation_id: string }[]).map((r) => r.organisation_id);
  },
};
