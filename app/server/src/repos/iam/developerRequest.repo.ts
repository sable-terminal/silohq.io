// Data access for iam.developer_requests, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  developerRequestTable,
  type DeveloperRequest,
  type DeveloperRequestPrimaryKey,
  type NewDeveloperRequest,
} from '../../models/iam/developerRequest.model.ts';

export const developerRequestRepo = {
  insert(db: Queryable, row: NewDeveloperRequest): Promise<DeveloperRequest> {
    return insertRow(db, developerRequestTable, row);
  },

  findByKey(db: Queryable, key: DeveloperRequestPrimaryKey): Promise<DeveloperRequest | undefined> {
    return findRow(db, developerRequestTable, key);
  },

  /** One organisation's batch of request rows in one statement (ENG-722): each a credential's or a grant's (ENG-723). */
  async insertMany(db: Queryable, rows: readonly NewDeveloperRequest[]): Promise<void> {
    if (rows.length === 0) return;
    const values: unknown[] = [];
    const tuples = rows.map((row, i) => {
      values.push(row.organisationId, row.credentialId ?? null, row.grantId ?? null, row.membershipId, row.route, row.method, row.status,
        row.errorCode ?? null, row.durationMs, row.correlationId, row.ipHash ?? null, row.occurredAt);
      const at = i * 12;
      return `(${Array.from({ length: 12 }, (_, k) => `$${at + k + 1}`).join(', ')})`;
    });
    await db.query(
      `insert into iam.developer_requests (organisation_id, credential_id, grant_id, membership_id, route, method, status, error_code,
         duration_ms, correlation_id, ip_hash, occurred_at) values ${tuples.join(', ')}`, values);
  },
};
