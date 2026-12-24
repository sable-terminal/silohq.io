// Data access for iam.oauth_applications, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's OAuth (ENG-723): applications an organisation's developers registered; the secret only as its hash.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  oauthApplicationTable,
  type NewOauthApplication,
  type OauthApplication,
  type OauthApplicationChanges,
} from '../../models/iam/oauthApplication.model.ts';

export const oauthApplicationRepo = {
  insert(db: Queryable, row: NewOauthApplication): Promise<OauthApplication> {
    return insertRow(db, oauthApplicationTable, row);
  },

  findById(db: Queryable, id: OauthApplication['id']): Promise<OauthApplication | undefined> {
    return findRow(db, oauthApplicationTable, { id });
  },

  findBySecretHash(
    db: Queryable,
    secretHash: OauthApplication['secretHash'],
  ): Promise<OauthApplication | undefined> {
    return findRow(db, oauthApplicationTable, { secretHash });
  },

  update(
    db: Queryable,
    id: OauthApplication['id'],
    changes: OauthApplicationChanges,
  ): Promise<OauthApplication | undefined> {
    return updateRow(db, oauthApplicationTable, { id }, changes);
  },

  /**
   * The organisation of a client id, before app.org_id can be set (iam.client_organisation): a developer credential's, an
   * API client's or an application's. Null for any other id.
   */
  async organisationOfClient(db: Queryable, clientId: string): Promise<string | null> {
    const { rows } = await db.query('select iam.client_organisation($1) as id', [clientId]);
    return (rows[0] as { id: string | null }).id;
  },

  /** A membership's applications, or (no membership) the organisation's, newest first, each with its owner's name. */
  async listWithOwners(db: Queryable, membershipId: string | null): Promise<(OauthApplication & { ownerName: string })[]> {
    const { rows } = await db.query(
      `select a.id, a.organisation_id as "organisationId", a.membership_id as "membershipId", a.name, a.kind, a.secret_hash as "secretHash",
              a.redirect_uris as "redirectUris", a.scopes, a.created_by as "createdBy", a.created_at as "createdAt",
              a.rotated_at as "rotatedAt", a.revoked_at as "revokedAt", a.revoked_by as "revokedBy", a.updated_at as "updatedAt", a.version,
              btrim(p.first_name || ' ' || p.last_name) as "ownerName"
         from iam.oauth_applications a
         join iam.member_profiles p on p.membership_id = a.membership_id
        where $1::uuid is null or a.membership_id = $1
        order by a.created_at desc, a.id desc
        limit 500`, [membershipId]);
    const iso = (v: string | Date | null): string | null => (v === null ? null : new Date(v).toISOString());
    return (rows as (OauthApplication & { ownerName: string })[]).map((row) => ({
      ...row, createdAt: iso(row.createdAt)!, rotatedAt: iso(row.rotatedAt), revokedAt: iso(row.revokedAt), updatedAt: iso(row.updatedAt)!,
    }));
  },
};
