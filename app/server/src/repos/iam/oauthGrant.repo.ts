// Data access for iam.oauth_grants, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's OAuth (ENG-723): a person's sign-ins to applications.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  oauthGrantTable,
  type NewOauthGrant,
  type OauthGrant,
  type OauthGrantChanges,
} from '../../models/iam/oauthGrant.model.ts';

export const oauthGrantRepo = {
  insert(db: Queryable, row: NewOauthGrant): Promise<OauthGrant> {
    return insertRow(db, oauthGrantTable, row);
  },

  findById(db: Queryable, id: OauthGrant['id']): Promise<OauthGrant | undefined> {
    return findRow(db, oauthGrantTable, { id });
  },

  update(db: Queryable, id: OauthGrant['id'], changes: OauthGrantChanges): Promise<OauthGrant | undefined> {
    return updateRow(db, oauthGrantTable, { id }, changes);
  },

  /** A membership's grants, or (no membership) the organisation's, newest first, each with its person's name. */
  async listWithOwners(db: Queryable, membershipId: string | null): Promise<(OauthGrant & { ownerName: string })[]> {
    const { rows } = await db.query(
      `select g.id, g.organisation_id as "organisationId", g.membership_id as "membershipId", g.client_kind as "clientKind",
              g.application_id as "applicationId", g.client_id as "clientId", g.client_name as "clientName", g.scopes, g.flow,
              g.created_at as "createdAt", g.expires_at as "expiresAt", g.last_used_at as "lastUsedAt", g.revoked_at as "revokedAt",
              g.revoked_by as "revokedBy", g.revoked_reason as "revokedReason", g.updated_at as "updatedAt", g.version,
              btrim(p.first_name || ' ' || p.last_name) as "ownerName"
         from iam.oauth_grants g
         join iam.member_profiles p on p.membership_id = g.membership_id
        where $1::uuid is null or g.membership_id = $1
        order by g.created_at desc, g.id desc
        limit 500`, [membershipId]);
    const iso = (v: string | Date | null): string | null => (v === null ? null : new Date(v).toISOString());
    return (rows as (OauthGrant & { ownerName: string })[]).map((row) => ({
      ...row, createdAt: iso(row.createdAt)!, expiresAt: iso(row.expiresAt)!, lastUsedAt: iso(row.lastUsedAt), revokedAt: iso(row.revokedAt),
      updatedAt: iso(row.updatedAt)!,
    }));
  },

  /** Revokes a grant if it is live. True when this call revoked it. */
  async revoke(db: Queryable, id: string, reason: NonNullable<OauthGrant['revokedReason']>, by: string | null): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.oauth_grants set revoked_at = now(), revoked_reason = $2, revoked_by = $3, version = version + 1
        where id = $1 and revoked_at is null`, [id, reason, by]);
    return rowCount === 1;
  },

  /** Every live grant of an application, when the application is revoked. Returns their ids. */
  async revokeForApplication(db: Queryable, applicationId: string, by: string): Promise<string[]> {
    const { rows } = await db.query(
      `update iam.oauth_grants set revoked_at = now(), revoked_reason = 'application_revoked', revoked_by = $2, version = version + 1
        where application_id = $1 and revoked_at is null returning id`, [applicationId, by]);
    return rows.map((row) => (row as { id: string }).id);
  },

  /** Whether a grant is live: not revoked, not expired, and its application (if it has one) not revoked. */
  async live(db: Queryable, id: string): Promise<boolean> {
    const { rows } = await db.query(
      `select exists (
         select 1 from iam.oauth_grants g
           left join iam.oauth_applications a on a.organisation_id = g.organisation_id and a.id = g.application_id
          where g.id = $1 and g.revoked_at is null and g.expires_at > now() and (g.application_id is null or a.revoked_at is null)
       ) as live`, [id]);
    return (rows[0] as { live: boolean }).live;
  },

  /** Marks a grant used, at most once a minute. */
  async markUsed(db: Queryable, id: string): Promise<void> {
    await db.query(
      `update iam.oauth_grants set last_used_at = now()
        where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`, [id]);
  },
};
