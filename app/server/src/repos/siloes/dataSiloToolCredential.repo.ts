// Data access for siloes.data_silo_tool_credentials, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context; the sign-in lookup alone goes
// across organisations, through a security-definer function.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, type Queryable } from '../base.repo.ts';
import {
  dataSiloToolCredentialTable,
  type DataSiloToolCredential,
  type NewDataSiloToolCredential,
} from '../../models/siloes/dataSiloToolCredential.model.ts';

/** What a sign-in needs, before any organisation is known. */
export interface ToolCredentialSignIn {
  id: string;
  organisationId: string;
  membershipId: string;
  secretSha256: string;
  expiresAt: string;
  revokedAt: string | null;
}

export const dataSiloToolCredentialRepo = {
  insert(db: Queryable, row: NewDataSiloToolCredential): Promise<DataSiloToolCredential> {
    return insertRow(db, dataSiloToolCredentialTable, row);
  },

  findById(db: Queryable, id: DataSiloToolCredential['id']): Promise<DataSiloToolCredential | undefined> {
    return findRow(db, dataSiloToolCredentialTable, { id });
  },

  /** A person's own, newest first. */
  async listForMember(db: Queryable, membershipId: string): Promise<DataSiloToolCredential[]> {
    const { rows } = await db.query(
      `select ${dataSiloToolCredentialTable.select} from siloes.data_silo_tool_credentials where membership_id = $1
       order by created_at desc, id desc limit 100`, [membershipId]);
    return rows as DataSiloToolCredential[];
  },

  /** How many of a person's still sign in. */
  async countUsable(db: Queryable, membershipId: string, now: string): Promise<number> {
    const { rows } = await db.query(
      `select count(*)::int as n from siloes.data_silo_tool_credentials
       where membership_id = $1 and revoked_at is null and expires_at > $2`, [membershipId, now]);
    return (rows[0] as { n: number }).n;
  },

  /** Revoked now, if it was not already. */
  async revoke(db: Queryable, id: string, now: string): Promise<DataSiloToolCredential | undefined> {
    const { rows } = await db.query(
      `update siloes.data_silo_tool_credentials set revoked_at = $2 where id = $1 and revoked_at is null
       returning ${dataSiloToolCredentialTable.select}`, [id, now]);
    return rows[0] as DataSiloToolCredential | undefined;
  },

  /** Every one of a person's revoked at once (their access to the Data Silo taken away, or they leave). */
  async revokeAllOf(db: Queryable, membershipId: string, now: string): Promise<number> {
    const { rowCount } = await db.query(
      'update siloes.data_silo_tool_credentials set revoked_at = $2 where membership_id = $1 and revoked_at is null', [membershipId, now]);
    return rowCount ?? 0;
  },

  /** The time it was last used, at most once a minute. */
  async touch(db: Queryable, id: string, now: string): Promise<void> {
    await db.query(
      `update siloes.data_silo_tool_credentials set last_used_at = $2
       where id = $1 and (last_used_at is null or last_used_at < $2::timestamptz - interval '1 minute')`, [id, now]);
  },

  /** The credential a sign-in names, across organisations (siloes.find_data_silo_tool_credential, security definer). */
  async findForSignIn(db: Queryable, username: string): Promise<ToolCredentialSignIn | undefined> {
    const { rows } = await db.query(
      'select id, organisation_id, membership_id, secret_sha256, expires_at, revoked_at from siloes.find_data_silo_tool_credential($1)', [username]);
    const r = rows[0] as { id: string; organisation_id: string; membership_id: string; secret_sha256: string; expires_at: Date | string; revoked_at: Date | string | null } | undefined;
    if (r === undefined) return undefined;
    const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);
    return {
      id: r.id, organisationId: r.organisation_id, membershipId: r.membership_id, secretSha256: r.secret_sha256,
      expiresAt: iso(r.expires_at), revokedAt: r.revoked_at === null ? null : iso(r.revoked_at),
    };
  },
};
