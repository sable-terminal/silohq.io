// Data access for iam.developer_policies, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  developerPolicyTable,
  type DeveloperPolicy,
  type DeveloperPolicyChanges,
  type NewDeveloperPolicy,
} from '../../models/iam/developerPolicy.model.ts';

export const developerPolicyRepo = {
  insert(db: Queryable, row: NewDeveloperPolicy): Promise<DeveloperPolicy> {
    return insertRow(db, developerPolicyTable, row);
  },

  findByOrganisationId(
    db: Queryable,
    organisationId: DeveloperPolicy['organisationId'],
  ): Promise<DeveloperPolicy | undefined> {
    return findRow(db, developerPolicyTable, { organisationId });
  },

  update(
    db: Queryable,
    organisationId: DeveloperPolicy['organisationId'],
    changes: DeveloperPolicyChanges,
  ): Promise<DeveloperPolicy | undefined> {
    return updateRow(db, developerPolicyTable, { organisationId }, changes);
  },
};
