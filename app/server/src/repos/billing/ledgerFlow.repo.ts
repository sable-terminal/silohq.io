// Data access for billing.ledger_flows, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { deleteRow, findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  ledgerFlowTable,
  type LedgerFlow,
  type LedgerFlowChanges,
  type NewLedgerFlow,
} from '../../models/billing/ledgerFlow.model.ts';

export const ledgerFlowRepo = {
  insert(db: Queryable, row: NewLedgerFlow): Promise<LedgerFlow> {
    return insertRow(db, ledgerFlowTable, row);
  },

  findByStateHash(db: Queryable, stateHash: LedgerFlow['stateHash']): Promise<LedgerFlow | undefined> {
    return findRow(db, ledgerFlowTable, { stateHash });
  },

  update(
    db: Queryable,
    stateHash: LedgerFlow['stateHash'],
    changes: LedgerFlowChanges,
  ): Promise<LedgerFlow | undefined> {
    return updateRow(db, ledgerFlowTable, { stateHash }, changes);
  },

  /** Takes a flow once: by the member of staff who began it, before it expires. Undefined where none such is waiting. */
  async take(db: Queryable, stateHash: string, operatorId: string): Promise<LedgerFlow | undefined> {
    const { rows } = await db.query(
      `update billing.ledger_flows set used_at = now()
        where state_hash = $1 and operator_id = $2 and used_at is null and expires_at > now()
        returning ${ledgerFlowTable.select}`, [stateHash, operatorId]);
    return rows[0] as LedgerFlow | undefined;
  },

  /** Flows past their time, finished or not. */
  async removeExpired(db: Queryable): Promise<number> {
    const { rowCount } = await db.query(`delete from billing.ledger_flows where expires_at < now() - interval '1 day'`, []);
    return rowCount ?? 0;
  },

  remove(db: Queryable, stateHash: LedgerFlow['stateHash']): Promise<boolean> {
    return deleteRow(db, ledgerFlowTable, { stateHash });
  },
};
