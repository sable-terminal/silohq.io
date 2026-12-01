// Data access for iam.invitations, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  invitationTable,
  type Invitation,
  type InvitationChanges,
  type NewInvitation,
} from '../../models/iam/invitation.model.ts';

export const invitationRepo = {
  insert(db: Queryable, row: NewInvitation): Promise<Invitation> {
    return insertRow(db, invitationTable, row);
  },

  findById(db: Queryable, id: Invitation['id']): Promise<Invitation | undefined> {
    return findRow(db, invitationTable, { id });
  },

  findByTokenHash(
    db: Queryable,
    key: Pick<Invitation, 'organisationId' | 'tokenHash'>,
  ): Promise<Invitation | undefined> {
    return findRow(db, invitationTable, key);
  },

  update(db: Queryable, id: Invitation['id'], changes: InvitationChanges): Promise<Invitation | undefined> {
    return updateRow(db, invitationTable, { id }, changes);
  },

  /** Invitations neither accepted nor withdrawn, newest first, expired ones too; one person's sent ones where named. */
  async listOpen(db: Queryable, invitedBy?: string): Promise<Invitation[]> {
    const { rows } = await db.query(
      `select ${invitationTable.select} from iam.invitations where accepted_at is null and revoked_at is null
         and ($1::uuid is null or invited_by = $1) order by created_at desc, id limit 500`, [invitedBy ?? null]);
    return rows as Invitation[];
  },

  /** Withdraws an open invitation, once: its link no longer works. */
  async revoke(db: Queryable, id: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.invitations set revoked_at = now() where id = $1 and accepted_at is null and revoked_at is null`, [id]);
    return rowCount === 1;
  },

  /** Withdraws an address's open invitation that has expired, so the address may be invited again. */
  async revokeExpiredFor(db: Queryable, email: string): Promise<void> {
    await db.query(
      `update iam.invitations set revoked_at = now() where email = $1 and accepted_at is null and revoked_at is null and expires_at <= now()`, [email]);
  },
};
