// Data access for ontology.metrics, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  metricTable,
  type Metric,
  type MetricChanges,
  type NewMetric,
} from '../../models/ontology/metric.model.ts';

export const metricRepo = {
  insert(db: Queryable, row: NewMetric): Promise<Metric> {
    return insertRow(db, metricTable, row);
  },

  findById(db: Queryable, id: Metric['id']): Promise<Metric | undefined> {
    return findRow(db, metricTable, { id });
  },

  findByApiName(db: Queryable, key: Pick<Metric, 'organisationId' | 'apiName'>): Promise<Metric | undefined> {
    return findRow(db, metricTable, key);
  },

  update(db: Queryable, id: Metric['id'], changes: MetricChanges): Promise<Metric | undefined> {
    return updateRow(db, metricTable, { id }, changes);
  },
};
