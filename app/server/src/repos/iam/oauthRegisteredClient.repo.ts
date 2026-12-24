// Data access for iam.oauth_registered_clients, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth; written by silo_auth.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.
// Developer Mode's OAuth (ENG-723): clients that registered themselves (RFC 7591), for AI tools speaking MCP. Not tenant data.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  oauthRegisteredClientTable,
  type NewOauthRegisteredClient,
  type OauthRegisteredClient,
  type OauthRegisteredClientChanges,
} from '../../models/iam/oauthRegisteredClient.model.ts';

export const oauthRegisteredClientRepo = {
  insert(db: Queryable, row: NewOauthRegisteredClient): Promise<OauthRegisteredClient> {
    return insertRow(db, oauthRegisteredClientTable, row);
  },

  findById(db: Queryable, id: OauthRegisteredClient['id']): Promise<OauthRegisteredClient | undefined> {
    return findRow(db, oauthRegisteredClientTable, { id });
  },

  update(
    db: Queryable,
    id: OauthRegisteredClient['id'],
    changes: OauthRegisteredClientChanges,
  ): Promise<OauthRegisteredClient | undefined> {
    return updateRow(db, oauthRegisteredClientTable, { id }, changes);
  },

  /** Marks a client used, at most once a day: maintenance removes one unused for 30 days. */
  async markUsed(db: Queryable, id: string): Promise<void> {
    await db.query(
      `update iam.oauth_registered_clients set last_used_at = now()
        where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 day')`, [id]);
  },
};
