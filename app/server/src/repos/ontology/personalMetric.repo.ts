// Data access for ontology.personal_metrics, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  personalMetricTable,
  type NewPersonalMetric,
  type PersonalMetric,
  type PersonalMetricChanges,
} from '../../models/ontology/personalMetric.model.ts';

export const personalMetricRepo = {
  insert(db: Queryable, row: NewPersonalMetric): Promise<PersonalMetric> {
    return insertRow(db, personalMetricTable, row);
  },

  findById(db: Queryable, id: PersonalMetric['id']): Promise<PersonalMetric | undefined> {
    return findRow(db, personalMetricTable, { id });
  },

  findByMembershipIdAndApiName(
    db: Queryable,
    key: Pick<PersonalMetric, 'organisationId' | 'membershipId' | 'apiName'>,
  ): Promise<PersonalMetric | undefined> {
    return findRow(db, personalMetricTable, key);
  },

  update(
    db: Queryable,
    id: PersonalMetric['id'],
    changes: PersonalMetricChanges,
  ): Promise<PersonalMetric | undefined> {
    return updateRow(db, personalMetricTable, { id }, changes);
  },

  remove(db: Queryable, id: PersonalMetric['id']): Promise<boolean> {
    return deleteRow(db, personalMetricTable, { id });
  },

  /** A person's own, oldest first (the organisation is the request context's, under RLS). */
  async mine(db: Queryable, membershipId: string): Promise<PersonalMetric[]> {
    const { rows } = await db.query(
      `select ${personalMetricTable.select} from ontology.personal_metrics where membership_id = $1 order by created_at, id`, [membershipId]);
    return rows as PersonalMetric[];
  },
};
