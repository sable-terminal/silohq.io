// Data access for connect.connection_credentials, in plain SQL through base.repo.ts; no ORM.
// Read by silo_credential; written by silo_credential.
// silo_app, silo_report may read only some columns, so cannot use these finders, which
// select every column; give them their own query.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  connectionCredentialTable,
  type ConnectionCredential,
  type ConnectionCredentialChanges,
  type NewConnectionCredential,
} from '../../models/connect/connectionCredential.model.ts';

/** What any service may know about a live credential: never a sealed column. */
export type CredentialMetadata = Pick<ConnectionCredential, 'fieldName' | 'expiresAt' | 'refreshedAt' | 'refreshFailureCount'>;

export const connectionCredentialRepo = {
  insert(db: Queryable, row: NewConnectionCredential): Promise<ConnectionCredential> {
    return insertRow(db, connectionCredentialTable, row);
  },

  findById(db: Queryable, id: ConnectionCredential['id']): Promise<ConnectionCredential | undefined> {
    return findRow(db, connectionCredentialTable, { id });
  },

  update(
    db: Queryable,
    id: ConnectionCredential['id'],
    changes: ConnectionCredentialChanges,
  ): Promise<ConnectionCredential | undefined> {
    return updateRow(db, connectionCredentialTable, { id }, changes);
  },

  /**
   * The live rows of a connection's sign-in, sealed columns included: the credential service only.
   * whose: a person's own sign-in (D376), or null for the shared one.
   */
  async liveForConnection(db: Queryable, connectionId: string, whose: string | null = null): Promise<ConnectionCredential[]> {
    const { rows } = await db.query(
      `select ${connectionCredentialTable.select} from connect.connection_credentials
       where connection_id = $1 and revoked_at is null and membership_id is not distinct from $2 order by field_name`, [connectionId, whose]);
    return rows as ConnectionCredential[];
  },

  /**
   * Revokes live rows and crypto-shreds them in the same statement: the sealed columns are
   * nulled as revoked_at is set, and the row stays for audit. All fields, or one.
   */
  async revokeLive(db: Queryable, connectionId: string, fieldName?: string, whose: string | null | 'everyone' = null): Promise<number> {
    // whose: one sign-in (a person's, or the shared one when null), or every sign-in of the connection.
    const { rowCount } = await db.query(
      `update connect.connection_credentials
          set revoked_at = now(), ciphertext = null, nonce = null, dek_wrapped = null
        where connection_id = $1 and revoked_at is null and ($2::text is null or field_name = $2)
          and ($3::boolean or membership_id is not distinct from $4::uuid)`,
      [connectionId, fieldName ?? null, whose === 'everyone', whose === 'everyone' ? null : whose]);
    return rowCount ?? 0;
  },

  /**
   * Silo's ledger token (purpose ledger_token, ENG-714), live, for its refresh: two refreshes never race, held apart by a
   * lock for this transaction alone. Not a row lock: opening it stamps the row's last use, and records the opening, from
   * another transaction meanwhile.
   */
  async lockLedgerToken(db: Queryable, id: string): Promise<ConnectionCredential | undefined> {
    await db.query(`select pg_advisory_xact_lock(hashtextextended('silo.ledger_token:' || $1, 0))`, [id]);
    const { rows } = await db.query(
      `select ${connectionCredentialTable.select} from connect.connection_credentials
        where id = $1 and purpose = 'ledger_token' and revoked_at is null`, [id]);
    return rows[0] as ConnectionCredential | undefined;
  },

  /** Shreds Silo's ledger token: disconnected, or refused by the ledger. */
  async revokeLedgerToken(db: Queryable, id: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update connect.connection_credentials set revoked_at = now(), ciphertext = null, nonce = null, dek_wrapped = null
        where id = $1 and purpose = 'ledger_token' and revoked_at is null`, [id]);
    return (rowCount ?? 0) > 0;
  },

  /** Shreds one OAuth client secret (purpose oauth_client_secret): its sealed columns nulled with revoked_at. */
  async revokeClientSecret(db: Queryable, id: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update connect.connection_credentials set revoked_at = now(), ciphertext = null, nonce = null, dek_wrapped = null
        where id = $1 and purpose = 'oauth_client_secret' and revoked_at is null`, [id]);
    return (rowCount ?? 0) > 0;
  },

  /** Shreds a webhook's signing secret (purpose action_event_secret), rotated away or its webhook deleted (DM6). */
  async revokeActionEventSecret(db: Queryable, id: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update connect.connection_credentials set revoked_at = now(), ciphertext = null, nonce = null, dek_wrapped = null
        where id = $1 and purpose = 'action_event_secret' and revoked_at is null`, [id]);
    return (rowCount ?? 0) > 0;
  },

  /** Live secrets of a connection, through the safe view: any service may count them, none may read them. */
  async countLive(db: Queryable, connectionId: string): Promise<number> {
    const { rows } = await db.query(
      'select count(id)::int as n from connect.connection_credentials_safe where connection_id = $1 and revoked_at is null', [connectionId]);
    return (rows[0] as { n: number }).n;
  },

  /**
   * The row standing for an agent-held field (custody agent, spec 10.7): no value, so a use is
   * recorded against it. Made once; a row already there is left as it is.
   */
  async ensureAgentHeld(db: Queryable, row: Pick<NewConnectionCredential, 'id' | 'organisationId' | 'connectionId' | 'fieldName' | 'authStrategy'>): Promise<void> {
    await db.query(
      `insert into connect.connection_credentials (id, organisation_id, connection_id, purpose, field_name, custody, auth_strategy)
       values ($1, $2, $3, 'connection_auth', $4, 'agent', $5)
       on conflict (organisation_id, connection_id, coalesce(membership_id, '00000000-0000-0000-0000-000000000000'::uuid), field_name)
         where revoked_at is null and connection_id is not null do nothing`,
      [row.id, row.organisationId, row.connectionId, row.fieldName, row.authStrategy]);
  },

  /** Written in the transaction that records the unwraps (spec 61.3). */
  async markUsed(db: Queryable, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await db.query('update connect.connection_credentials set last_used_at = now() where id = any($1::uuid[])', [ids]);
  },

  /** A failed refresh: counted, so a run of failures surfaces as reconnect, never as an empty result. */
  async recordRefreshFailure(db: Queryable, id: string): Promise<void> {
    await db.query('update connect.connection_credentials set refresh_failure_count = refresh_failure_count + 1 where id = $1', [id]);
  },

  /** Live rows without the sealed columns, through the safe view: what any service may read. */
  async liveMetadata(db: Queryable, connectionId: string, whose: string | null = null): Promise<CredentialMetadata[]> {
    const { rows } = await db.query(
      `select field_name as "fieldName", expires_at as "expiresAt", refreshed_at as "refreshedAt", refresh_failure_count as "refreshFailureCount"
       from connect.connection_credentials_safe where connection_id = $1 and revoked_at is null and membership_id is not distinct from $2
       order by field_name`, [connectionId, whose]);
    return rows as CredentialMetadata[];
  },

  /** D376: the people signed in to a per-person connection, each once, through the safe view. */
  async peopleSignedIn(db: Queryable, connectionId: string): Promise<{ membershipId: string; since: string }[]> {
    const { rows } = await db.query(
      `select membership_id as "membershipId", min(created_at) as since from connect.connection_credentials_safe
       where connection_id = $1 and revoked_at is null and membership_id is not null group by membership_id order by min(created_at)`, [connectionId]);
    return (rows as { membershipId: string; since: Date | string }[]).map((r) => ({ membershipId: r.membershipId, since: new Date(r.since).toISOString() }));
  },

  /** Connections among these whose live credentials record a failed refresh, through the safe view (the Estate map's warning). */
  async connectionsWithRefreshFailures(db: Queryable, connectionIds: readonly string[]): Promise<string[]> {
    if (connectionIds.length === 0) return [];
    const { rows } = await db.query(
      `select distinct connection_id as id from connect.connection_credentials_safe
       where connection_id = any($1::uuid[]) and revoked_at is null and refresh_failure_count > 0`, [connectionIds]);
    return (rows as { id: string }[]).map((r) => r.id);
  },
};
