// Data access for platform.operator_keys, in plain SQL through base.repo.ts; no ORM.
// Read and written by admin-portal: a member of staff's security keys (D-50, ENG-750).
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  operatorKeyTable,
  type NewOperatorKey,
  type OperatorKey,
  type OperatorKeyChanges,
} from '../../models/platform/operatorKey.model.ts';

export const operatorKeyRepo = {
  insert(db: Queryable, row: NewOperatorKey): Promise<OperatorKey> {
    return insertRow(db, operatorKeyTable, row);
  },

  findById(db: Queryable, id: OperatorKey['id']): Promise<OperatorKey | undefined> {
    return findRow(db, operatorKeyTable, { id });
  },

  findByCredentialId(
    db: Queryable,
    credentialId: OperatorKey['credentialId'],
  ): Promise<OperatorKey | undefined> {
    return findRow(db, operatorKeyTable, { credentialId });
  },

  update(
    db: Queryable,
    id: OperatorKey['id'],
    changes: OperatorKeyChanges,
  ): Promise<OperatorKey | undefined> {
    return updateRow(db, operatorKeyTable, { id }, changes);
  },

  remove(db: Queryable, id: OperatorKey['id']): Promise<boolean> {
    return deleteRow(db, operatorKeyTable, { id });
  },

  /** A member of staff's keys, oldest first. */
  async listForOperator(db: Queryable, operatorId: string): Promise<OperatorKey[]> {
    const { rows } = await db.query(
      `select ${operatorKeyTable.select} from ${operatorKeyTable.sql} where operator_id = $1 order by created_at, id`, [operatorId]);
    return rows as OperatorKey[];
  },

  /** How many keys each of these members of staff has. */
  async countByOperator(db: Queryable, operatorIds: readonly string[]): Promise<Map<string, number>> {
    if (operatorIds.length === 0) return new Map();
    const { rows } = await db.query(
      `select operator_id, count(*)::int as keys from ${operatorKeyTable.sql} where operator_id = any($1::uuid[]) group by operator_id`, [operatorIds]);
    return new Map((rows as { operator_id: string; keys: number }[]).map((r) => [r.operator_id, r.keys]));
  },

  /**
   * Accepts an assertion only by moving the counter forward (or both staying 0, for keys that do not count), with a
   * compare-and-set, so two requests racing with one assertion cannot both succeed and a cloned key shows itself.
   */
  async acceptCounter(db: Queryable, id: string, from: number, to: number): Promise<boolean> {
    const { rowCount } = await db.query(
      `update ${operatorKeyTable.sql} set sign_count = $3, last_used_at = now()
       where id = $1 and sign_count = $2 and ($3 > $2 or ($2 = 0 and $3 = 0))`, [id, from, to]);
    return rowCount === 1;
  },

  /** Removes one of a member of staff's keys, only while another remains. */
  async removeIfNotLast(db: Queryable, operatorId: string, id: string): Promise<'removed' | 'last' | 'missing'> {
    const { rows } = await db.query(
      `select id from ${operatorKeyTable.sql} where operator_id = $1 order by id for update`, [operatorId]);
    const ids = (rows as { id: string }[]).map((r) => r.id);
    if (!ids.includes(id)) return 'missing';
    if (ids.length === 1) return 'last';
    await db.query(`delete from ${operatorKeyTable.sql} where id = $1 and operator_id = $2`, [id, operatorId]);
    return 'removed';
  },

  /** Removes every key a member of staff has; how many there were. */
  async removeAllForOperator(db: Queryable, operatorId: string): Promise<number> {
    const { rowCount } = await db.query(`delete from ${operatorKeyTable.sql} where operator_id = $1`, [operatorId]);
    return rowCount ?? 0;
  },
};
