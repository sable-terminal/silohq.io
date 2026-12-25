// Data access for platform.operator_key_enrolments, in plain SQL through base.repo.ts; no ORM.
// Read and written by admin-portal: one-time codes to enrol a staff security key (D-50, ENG-750).
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  operatorKeyEnrolmentTable,
  type NewOperatorKeyEnrolment,
  type OperatorKeyEnrolment,
  type OperatorKeyEnrolmentChanges,
} from '../../models/platform/operatorKeyEnrolment.model.ts';

export const operatorKeyEnrolmentRepo = {
  insert(db: Queryable, row: NewOperatorKeyEnrolment): Promise<OperatorKeyEnrolment> {
    return insertRow(db, operatorKeyEnrolmentTable, row);
  },

  findById(db: Queryable, id: OperatorKeyEnrolment['id']): Promise<OperatorKeyEnrolment | undefined> {
    return findRow(db, operatorKeyEnrolmentTable, { id });
  },

  findByCodeHash(
    db: Queryable,
    codeHash: OperatorKeyEnrolment['codeHash'],
  ): Promise<OperatorKeyEnrolment | undefined> {
    return findRow(db, operatorKeyEnrolmentTable, { codeHash });
  },

  update(
    db: Queryable,
    id: OperatorKeyEnrolment['id'],
    changes: OperatorKeyEnrolmentChanges,
  ): Promise<OperatorKeyEnrolment | undefined> {
    return updateRow(db, operatorKeyEnrolmentTable, { id }, changes);
  },

  /** Revokes a member of staff's live code, if any, so the one issued next is the only one. */
  async revokeLive(db: Queryable, operatorId: string): Promise<void> {
    await db.query(
      `update ${operatorKeyEnrolmentTable.sql} set revoked_at = now() where operator_id = $1 and used_at is null and revoked_at is null`, [operatorId]);
  },

  /** Uses a member of staff's code once: only while it is live and unexpired. False when it is not. */
  async use(db: Queryable, id: string, operatorId: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `update ${operatorKeyEnrolmentTable.sql} set used_at = now()
       where id = $1 and operator_id = $2 and used_at is null and revoked_at is null and expires_at > now()`, [id, operatorId]);
    return rowCount === 1;
  },
};
