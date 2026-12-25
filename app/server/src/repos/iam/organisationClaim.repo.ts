// Data access for iam.organisation_claims, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  organisationClaimTable,
  type NewOrganisationClaim,
  type OrganisationClaim,
  type OrganisationClaimChanges,
} from '../../models/iam/organisationClaim.model.ts';

export interface ClaimByToken {
  id: string; organisationId: string; expiresAt: string; usedAt: string | null; revokedAt: string | null;
  organisationName: string; organisationSlug: string;
}

export const organisationClaimRepo = {
  /** A claim by its token's hash, from anywhere (the customer has no organisation yet), with its organisation's names. */
  async byTokenHash(db: Queryable, tokenHash: Buffer): Promise<ClaimByToken | undefined> {
    const { rows } = await db.query(
      `select id, organisation_id as "organisationId", expires_at as "expiresAt", used_at as "usedAt", revoked_at as "revokedAt",
              organisation_name as "organisationName", organisation_slug as "organisationSlug"
         from iam.organisation_claim_by_token($1)`, [tokenHash]);
    return rows[0] as ClaimByToken | undefined;
  },

  /** Revokes the organisation's links not yet used: a new one replaces them. */
  async revokeLive(db: Queryable): Promise<number> {
    const { rowCount } = await db.query(
      `update iam.organisation_claims set revoked_at = now() where used_at is null and revoked_at is null`, []);
    return rowCount ?? 0;
  },

  /** Uses a live link once, for the membership it made. */
  async use(db: Queryable, id: string, membershipId: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.organisation_claims set used_at = now(), used_by_membership_id = $2
        where id = $1 and used_at is null and revoked_at is null and expires_at > now()`, [id, membershipId]);
    return (rowCount ?? 0) > 0;
  },

  /** The organisation's latest link, for staff to see whether it was used. */
  async latest(db: Queryable): Promise<OrganisationClaim | undefined> {
    const { rows } = await db.query(
      `select ${organisationClaimTable.select} from iam.organisation_claims order by created_at desc limit 1`, []);
    return rows[0] as OrganisationClaim | undefined;
  },

  insert(db: Queryable, row: NewOrganisationClaim): Promise<OrganisationClaim> {
    return insertRow(db, organisationClaimTable, row);
  },

  findById(db: Queryable, id: OrganisationClaim['id']): Promise<OrganisationClaim | undefined> {
    return findRow(db, organisationClaimTable, { id });
  },

  findByTokenHash(
    db: Queryable,
    tokenHash: OrganisationClaim['tokenHash'],
  ): Promise<OrganisationClaim | undefined> {
    return findRow(db, organisationClaimTable, { tokenHash });
  },

  update(
    db: Queryable,
    id: OrganisationClaim['id'],
    changes: OrganisationClaimChanges,
  ): Promise<OrganisationClaim | undefined> {
    return updateRow(db, organisationClaimTable, { id }, changes);
  },
};
