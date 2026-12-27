// Data access for iam.signups, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth; written by silo_auth.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  signupTable,
  type NewSignup,
  type Signup,
  type SignupChanges,
} from '../../models/iam/signup.model.ts';

export const signupRepo = {
  insert(db: Queryable, row: NewSignup): Promise<Signup> {
    return insertRow(db, signupTable, row);
  },

  findById(db: Queryable, id: Signup['id']): Promise<Signup | undefined> {
    return findRow(db, signupTable, { id });
  },

  findByTokenHash(db: Queryable, tokenHash: Signup['tokenHash']): Promise<Signup | undefined> {
    return findRow(db, signupTable, { tokenHash });
  },

  update(db: Queryable, id: Signup['id'], changes: SignupChanges): Promise<Signup | undefined> {
    return updateRow(db, signupTable, { id }, changes);
  },

  remove(db: Queryable, id: Signup['id']): Promise<boolean> {
    return deleteRow(db, signupTable, { id });
  },

  /** A sign-up still waiting, by its link's token hash: not completed, declined or expired. */
  async findLiveByTokenHash(db: Queryable, tokenHash: Buffer): Promise<Signup | undefined> {
    const { rows } = await db.query(
      `select ${signupTable.select} from iam.signups
        where token_hash = $1 and completed_at is null and declined_at is null and expires_at > now()`, [tokenHash]);
    return rows[0] as Signup | undefined;
  },

  /**
   * Marks it completed by the organisation it created, once, on the plan as it was chosen (ENG-771: an approver may change
   * it); the founder's, the one who asked and the approver's names and title are not kept past it.
   */
  async complete(db: Queryable, id: string, organisationId: string, chosen: {
    plan: Signup['plan']; seats: number; pilotPayment: 'card' | 'invoice' | null; purchaseOrder: string | null;
  }): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.signups set completed_at = now(), created_organisation_id = $2, first_name = null, last_name = null, job_title = null,
              approver_first_name = null, approver_last_name = null, plan = $3, term = case when $3 = 'pilot' then null else 'annual' end,
              seats = $4, pilot_payment = $5, purchase_order = $6
        where id = $1 and completed_at is null and declined_at is null and expires_at > now()`,
      [id, organisationId, chosen.plan, chosen.seats, chosen.pilotPayment, chosen.purchaseOrder]);
    return rowCount === 1;
  },

  /**
   * ENG-771: the one who asked confirmed their address: the link becomes the approver's (a new token, until expiresAt), once.
   */
  async requestApproval(db: Queryable, id: string, oldHash: Buffer, newHash: Buffer, expiresAt: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.signups set token_hash = $3, expires_at = $4, approval_requested_at = now()
        where id = $1 and token_hash = $2 and approver_email is not null and approval_requested_at is null
          and completed_at is null and expires_at > now()`, [id, oldHash, newHash, expiresAt]);
    return rowCount === 1;
  },

  /** ENG-771: the approver declined it, once: its link stops working, and the row goes with the expired ones. */
  async decline(db: Queryable, id: string, reason: string | null): Promise<boolean> {
    const { rowCount } = await db.query(
      `update iam.signups set declined_at = now(), decline_reason = $2, expires_at = now()
        where id = $1 and approval_requested_at is not null and completed_at is null and declined_at is null and expires_at > now()`, [id, reason]);
    return rowCount === 1;
  },

  /** Whether the database knows an IANA time zone, as the organisation's own check reads it. */
  async knownTimeZone(db: Queryable, zone: string): Promise<boolean> {
    const { rows } = await db.query('select exists (select 1 from pg_catalog.pg_timezone_names where name = $1) as known', [zone]);
    return (rows[0] as { known: boolean }).known;
  },

  /** Unverified sign-ups a day past their expiry: the address is not kept for nothing. */
  async purgeExpired(db: Queryable): Promise<number> {
    const { rowCount } = await db.query(`delete from iam.signups where completed_at is null and expires_at < now() - interval '1 day'`);
    return rowCount ?? 0;
  },
};
