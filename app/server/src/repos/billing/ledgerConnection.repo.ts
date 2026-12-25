// Data access for billing.ledger_connections, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// No row-level security: every caller sees every row.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  ledgerConnectionTable,
  type LedgerConnection,
  type LedgerConnectionChanges,
  type NewLedgerConnection,
} from '../../models/billing/ledgerConnection.model.ts';

export const ledgerConnectionRepo = {
  insert(db: Queryable, row: NewLedgerConnection): Promise<LedgerConnection> {
    return insertRow(db, ledgerConnectionTable, row);
  },

  findById(db: Queryable, id: LedgerConnection['id']): Promise<LedgerConnection | undefined> {
    return findRow(db, ledgerConnectionTable, { id });
  },

  /** The live connection, connected or failed; undefined where Xero is disconnected or was never connected. */
  async findLive(db: Queryable): Promise<LedgerConnection | undefined> {
    const { rows } = await db.query(
      `select ${ledgerConnectionTable.select} from billing.ledger_connections where status <> 'disconnected'
        order by connected_at desc limit 1`, []);
    return rows[0] as LedgerConnection | undefined;
  },

  /** Xero answered: heard from now, any failure cleared. */
  async heard(db: Queryable, id: string): Promise<void> {
    await db.query(
      `update billing.ledger_connections set last_heard_at = now(), failure = null, status = 'connected'
        where id = $1 and status <> 'disconnected'`, [id]);
  },

  /** Xero refused, in its words, kept short. */
  async failed(db: Queryable, id: string, failure: string): Promise<void> {
    await db.query(
      `update billing.ledger_connections set status = 'failed', failure = left($2, 500) where id = $1 and status <> 'disconnected'`, [id, failure]);
  },

  update(
    db: Queryable,
    id: LedgerConnection['id'],
    changes: LedgerConnectionChanges,
  ): Promise<LedgerConnection | undefined> {
    return updateRow(db, ledgerConnectionTable, { id }, changes);
  },
};
