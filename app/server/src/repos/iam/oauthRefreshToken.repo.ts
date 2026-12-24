// Data access for iam.oauth_refresh_tokens, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_auth, silo_report; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's OAuth (ENG-723): refresh tokens, each used once; only their hashes.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  oauthRefreshTokenTable,
  type NewOauthRefreshToken,
  type OauthRefreshToken,
  type OauthRefreshTokenChanges,
} from '../../models/iam/oauthRefreshToken.model.ts';

export const oauthRefreshTokenRepo = {
  insert(db: Queryable, row: NewOauthRefreshToken): Promise<OauthRefreshToken> {
    return insertRow(db, oauthRefreshTokenTable, row);
  },

  findById(db: Queryable, id: OauthRefreshToken['id']): Promise<OauthRefreshToken | undefined> {
    return findRow(db, oauthRefreshTokenTable, { id });
  },

  findByTokenHash(
    db: Queryable,
    tokenHash: OauthRefreshToken['tokenHash'],
  ): Promise<OauthRefreshToken | undefined> {
    return findRow(db, oauthRefreshTokenTable, { tokenHash });
  },

  update(
    db: Queryable,
    id: OauthRefreshToken['id'],
    changes: OauthRefreshTokenChanges,
  ): Promise<OauthRefreshToken | undefined> {
    return updateRow(db, oauthRefreshTokenTable, { id }, changes);
  },

  /** A refresh token by its hash, used or not, through iam.resolve_refresh_token: before app.org_id can be set. */
  async resolveByHash(db: Queryable, tokenHash: Buffer): Promise<{ id: string; organisationId: string; grantId: string } | undefined> {
    const { rows } = await db.query(
      'select id, organisation_id as "organisationId", grant_id as "grantId" from iam.resolve_refresh_token($1)', [tokenHash]);
    return rows[0] as { id: string; organisationId: string; grantId: string } | undefined;
  },

  /** Uses a refresh token once: true only for the one call that marked it used. */
  async use(db: Queryable, id: string): Promise<boolean> {
    const { rowCount } = await db.query('update iam.oauth_refresh_tokens set used_at = now() where id = $1 and used_at is null', [id]);
    return rowCount === 1;
  },
};
