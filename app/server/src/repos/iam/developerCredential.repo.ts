// Data access for iam.developer_credentials, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode (ENG-722): a person's own credentials; the secret only as its hash.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  developerCredentialTable,
  type DeveloperCredential,
  type DeveloperCredentialChanges,
  type NewDeveloperCredential,
} from '../../models/iam/developerCredential.model.ts';

export const developerCredentialRepo = {
  insert(db: Queryable, row: NewDeveloperCredential): Promise<DeveloperCredential> {
    return insertRow(db, developerCredentialTable, row);
  },

  findById(db: Queryable, id: DeveloperCredential['id']): Promise<DeveloperCredential | undefined> {
    return findRow(db, developerCredentialTable, { id });
  },

  findBySecretHash(
    db: Queryable,
    secretHash: DeveloperCredential['secretHash'],
  ): Promise<DeveloperCredential | undefined> {
    return findRow(db, developerCredentialTable, { secretHash });
  },

  update(
    db: Queryable,
    id: DeveloperCredential['id'],
    changes: DeveloperCredentialChanges,
  ): Promise<DeveloperCredential | undefined> {
    return updateRow(db, developerCredentialTable, { id }, changes);
  },

  /** A membership's credentials, or (no membership) the organisation's, newest first, each with its owner's name. */
  async listWithOwners(db: Queryable, membershipId: string | null): Promise<(DeveloperCredential & { ownerName: string })[]> {
    const { rows } = await db.query(
      `select c.id, c.organisation_id as "organisationId", c.membership_id as "membershipId", c.name, c.secret_hash as "secretHash",
              c.scopes, c.expires_at as "expiresAt", c.ip_allow as "ipAllow", c.created_by as "createdBy", c.created_at as "createdAt",
              c.rotated_at as "rotatedAt", c.last_used_at as "lastUsedAt", c.revoked_at as "revokedAt", c.revoked_by as "revokedBy",
              c.updated_at as "updatedAt", c.version, btrim(p.first_name || ' ' || p.last_name) as "ownerName"
         from iam.developer_credentials c
         join iam.member_profiles p on p.membership_id = c.membership_id
        where $1::uuid is null or c.membership_id = $1
        order by c.created_at desc, c.id desc
        limit 500`, [membershipId]);
    const iso = (v: string | Date | null): string | null => (v === null ? null : new Date(v).toISOString());
    return (rows as (DeveloperCredential & { ownerName: string })[]).map((row) => ({
      ...row,
      expiresAt: iso(row.expiresAt)!, createdAt: iso(row.createdAt)!, rotatedAt: iso(row.rotatedAt),
      lastUsedAt: iso(row.lastUsedAt), revokedAt: iso(row.revokedAt), updatedAt: iso(row.updatedAt)!,
    }));
  },

  /** The name of a membership's person, for a credential's view. */
  async ownerName(db: Queryable, membershipId: string): Promise<string> {
    const { rows } = await db.query(
      `select btrim(first_name || ' ' || last_name) as name from iam.member_profiles where membership_id = $1`, [membershipId]);
    return (rows[0] as { name: string } | undefined)?.name ?? '';
  },

  /** Whether a credential's person is still an active member and an active user (iam.member_profiles; no user row is read). */
  async ownerActive(db: Queryable, membershipId: string): Promise<boolean> {
    const { rows } = await db.query(
      `select membership_status = 'active' and user_status = 'active' as active from iam.member_profiles where membership_id = $1`, [membershipId]);
    return (rows[0] as { active: boolean } | undefined)?.active === true;
  },

  /** Marks a credential used, at most once a minute so a busy credential does not rewrite its row on every exchange. */
  async markUsed(db: Queryable, id: string): Promise<void> {
    await db.query(
      `update iam.developer_credentials set last_used_at = now()
        where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`, [id]);
  },
};
