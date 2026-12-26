// Data access for iam.mfa_recovery_codes, in plain SQL through base.repo.ts; no ORM.
// Read by silo_auth; written by silo_auth.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  mfaRecoveryCodeTable,
  type MfaRecoveryCode,
  type MfaRecoveryCodeChanges,
  type NewMfaRecoveryCode,
} from '../../models/iam/mfaRecoveryCode.model.ts';

export const mfaRecoveryCodeRepo = {
  insert(db: Queryable, row: NewMfaRecoveryCode): Promise<MfaRecoveryCode> {
    return insertRow(db, mfaRecoveryCodeTable, row);
  },

  findById(db: Queryable, id: MfaRecoveryCode['id']): Promise<MfaRecoveryCode | undefined> {
    return findRow(db, mfaRecoveryCodeTable, { id });
  },

  findByCodeHash(db: Queryable, codeHash: MfaRecoveryCode['codeHash']): Promise<MfaRecoveryCode | undefined> {
    return findRow(db, mfaRecoveryCodeTable, { codeHash });
  },

  update(
    db: Queryable,
    id: MfaRecoveryCode['id'],
    changes: MfaRecoveryCodeChanges,
  ): Promise<MfaRecoveryCode | undefined> {
    return updateRow(db, mfaRecoveryCodeTable, { id }, changes);
  },

  remove(db: Queryable, id: MfaRecoveryCode['id']): Promise<boolean> {
    return deleteRow(db, mfaRecoveryCodeTable, { id });
  },

  /** ENG-761: the person's unused codes removed and these put in their place (the used ones kept, as a record). */
  async replaceUnused(db: Queryable, userId: string, rows: { id: string; codeHash: Buffer }[]): Promise<void> {
    await db.query('delete from iam.mfa_recovery_codes where user_id = $1 and used_at is null', [userId]);
    for (const row of rows) {
      await db.query('insert into iam.mfa_recovery_codes (id, user_id, code_hash) values ($1, $2, $3)', [row.id, userId, row.codeHash]);
    }
  },

  /** ENG-761: uses the person's code with this hash, if it is theirs and unused: once, even when two sign-ins race with it. */
  async consume(db: Queryable, userId: string, codeHash: Buffer): Promise<boolean> {
    const { rowCount } = await db.query(
      'update iam.mfa_recovery_codes set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null', [userId, codeHash]);
    return rowCount === 1;
  },

  /** ENG-761: how many of the person's codes are still unused. */
  async countUnused(db: Queryable, userId: string): Promise<number> {
    const { rows } = await db.query('select count(*)::int as n from iam.mfa_recovery_codes where user_id = $1 and used_at is null', [userId]);
    return (rows[0] as { n: number }).n;
  },
};
