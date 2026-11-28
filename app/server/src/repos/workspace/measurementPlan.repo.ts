// Data access for workspace.measurement_plans (D315), in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  measurementPlanTable,
  type MeasurementPlan,
  type MeasurementPlanChanges,
  type NewMeasurementPlan,
} from '../../models/workspace/measurementPlan.model.ts';

export const measurementPlanRepo = {
  insert(db: Queryable, row: NewMeasurementPlan): Promise<MeasurementPlan> {
    return insertRow(db, measurementPlanTable, row);
  },

  findById(db: Queryable, id: MeasurementPlan['id']): Promise<MeasurementPlan | undefined> {
    return findRow(db, measurementPlanTable, { id });
  },

  /** Locked for a save that must see the version it was read at. */
  async findForUpdate(db: Queryable, id: string): Promise<MeasurementPlan | undefined> {
    const { rows } = await db.query(`select ${measurementPlanTable.select} from workspace.measurement_plans where id = $1 for update`, [id]);
    return rows[0] as MeasurementPlan | undefined;
  },

  async list(db: Queryable, filter: { objectTypeId?: string | undefined; archived: boolean }): Promise<MeasurementPlan[]> {
    const { rows } = await db.query(
      `select ${measurementPlanTable.select} from workspace.measurement_plans
        where (archived_at is not null) = $1 and ($2::uuid is null or object_type_id = $2) order by lower(name), id limit 500`,
      [filter.archived, filter.objectTypeId ?? null]);
    return rows as MeasurementPlan[];
  },

  update(db: Queryable, id: MeasurementPlan['id'], changes: MeasurementPlanChanges): Promise<MeasurementPlan | undefined> {
    return updateRow(db, measurementPlanTable, { id }, changes);
  },
};
