// Data access for iam.developer_terms_acceptances, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  developerTermsAcceptanceTable,
  type DeveloperTermsAcceptance,
  type DeveloperTermsAcceptancePrimaryKey,
  type NewDeveloperTermsAcceptance,
} from '../../models/iam/developerTermsAcceptance.model.ts';

export const developerTermsAcceptanceRepo = {
  insert(db: Queryable, row: NewDeveloperTermsAcceptance): Promise<DeveloperTermsAcceptance> {
    return insertRow(db, developerTermsAcceptanceTable, row);
  },

  /** The acceptance recorded, unless it already is. */
  async acceptOnce(db: Queryable, row: { organisationId: string; membershipId: string; termsVersion: string }): Promise<void> {
    await db.query(
      `insert into iam.developer_terms_acceptances (organisation_id, membership_id, terms_version) values ($1, $2, $3)
        on conflict (organisation_id, membership_id, terms_version) do nothing`,
      [row.organisationId, row.membershipId, row.termsVersion]);
  },

  findByKey(
    db: Queryable,
    key: DeveloperTermsAcceptancePrimaryKey,
  ): Promise<DeveloperTermsAcceptance | undefined> {
    return findRow(db, developerTermsAcceptanceTable, key);
  },
};
