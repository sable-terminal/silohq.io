// Data access for workspace.measurement_runs (D315), in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  measurementRunTable,
  type MeasurementRun,
  type MeasurementRunChanges,
  type NewMeasurementRun,
} from '../../models/workspace/measurementRun.model.ts';

export const measurementRunRepo = {
  insert(db: Queryable, row: NewMeasurementRun): Promise<MeasurementRun> {
    return insertRow(db, measurementRunTable, row);
  },

  findById(db: Queryable, id: MeasurementRun['id']): Promise<MeasurementRun | undefined> {
    return findRow(db, measurementRunTable, { id });
  },

  async listForPlan(db: Queryable, planId: string, limit: number): Promise<MeasurementRun[]> {
    const { rows } = await db.query(`select ${measurementRunTable.select} from workspace.measurement_runs where plan_id = $1 order by started_at desc, id desc limit $2`, [planId, limit]);
    return rows as MeasurementRun[];
  },

  update(
    db: Queryable,
    id: MeasurementRun['id'],
    changes: MeasurementRunChanges,
  ): Promise<MeasurementRun | undefined> {
    return updateRow(db, measurementRunTable, { id }, changes);
  },
};
