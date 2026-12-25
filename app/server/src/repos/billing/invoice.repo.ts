// Data access for billing.invoices, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app, silo_report; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  invoiceTable,
  type Invoice,
  type InvoiceChanges,
  type NewInvoice,
} from '../../models/billing/invoice.model.ts';

export const invoiceRepo = {
  insert(db: Queryable, row: NewInvoice): Promise<Invoice> {
    return insertRow(db, invoiceTable, row);
  },

  findById(db: Queryable, id: Invoice['id']): Promise<Invoice | undefined> {
    return findRow(db, invoiceTable, { id });
  },

  update(db: Queryable, id: Invoice['id'], changes: InvoiceChanges): Promise<Invoice | undefined> {
    return updateRow(db, invoiceTable, { id }, changes);
  },

  // The mirror of one provider invoice, locked while a webhook applies it.
  async lockByStripeInvoiceId(db: Queryable, stripeInvoiceId: string): Promise<Invoice | undefined> {
    const { rows } = await db.query(
      `select ${invoiceTable.select} from ${invoiceTable.sql} where stripe_invoice_id = $1 for update`, [stripeInvoiceId]);
    return rows[0] as Invoice | undefined;
  },

  /** Newest first. Drafts (an invoice in Silo's ledger not yet sent, ENG-714) only for staff: a customer sees what was sent. */
  async listRecent(db: Queryable, organisationId: string, limit: number, options: { drafts?: boolean } = {}): Promise<Invoice[]> {
    const { rows } = await db.query(
      `select ${invoiceTable.select} from ${invoiceTable.sql} where organisation_id = $1 and ($3 or status <> 'draft')
        order by created_at desc limit $2`,
      [organisationId, limit, options.drafts === true]);
    return rows as Invoice[];
  },

  async lockByLedgerInvoiceId(db: Queryable, ledgerInvoiceId: string): Promise<Invoice | undefined> {
    const { rows } = await db.query(
      `select ${invoiceTable.select} from ${invoiceTable.sql} where ledger_invoice_id = $1 for update`, [ledgerInvoiceId]);
    return rows[0] as Invoice | undefined;
  },

  async lockById(db: Queryable, id: string): Promise<Invoice | undefined> {
    const { rows } = await db.query(`select ${invoiceTable.select} from ${invoiceTable.sql} where id = $1 for update`, [id]);
    return rows[0] as Invoice | undefined;
  },

  /** Across organisations: open invoices past their due date (identifiers only). */
  async pastDue(db: Queryable, today: string, limit: number): Promise<{ organisationId: string; id: string }[]> {
    const { rows } = await db.query('select organisation_id as "organisationId", id from billing.invoices_past_due($1::date, $2)', [today, limit]);
    return rows as { organisationId: string; id: string }[];
  },

  /** Every contract invoice across organisations, for the staff console (ENG-746): overdue first, then drafts and sent. */
  async contractInvoicesForStaff(db: Queryable, limit: number): Promise<StaffContractInvoice[]> {
    const { rows } = await db.query(
      `select organisation_id as "organisationId", organisation_name as "organisationName", id, contract_id as "contractId",
              ledger_number as "ledgerNumber", period_covered as "periodCovered", amount::text, amount_paid::text as "amountPaid",
              amount_credited::text as "amountCredited", currency, status, due_date::text as "dueDate", sent_at as "sentAt", paid_at as "paidAt",
              purchase_order as "purchaseOrder", manual, created_at as "createdAt"
         from billing.contract_invoices_for_staff($1)`, [limit]);
    return rows as StaffContractInvoice[];
  },

  /** Silo's ledger's invoices sent and not yet settled, across organisations (ENG-714). */
  async ledgerUnsettled(db: Queryable, limit: number): Promise<{ organisationId: string; id: string; ledgerInvoiceId: string }[]> {
    const { rows } = await db.query(
      'select organisation_id as "organisationId", id, ledger_invoice_id as "ledgerInvoiceId" from billing.invoices_ledger_unsettled($1)', [limit]);
    return rows as { organisationId: string; id: string; ledgerInvoiceId: string }[];
  },

  /** The invoices the ledger's webhook names, across organisations. */
  async byLedgerIds(db: Queryable, ledgerInvoiceIds: readonly string[]): Promise<{ organisationId: string; id: string; ledgerInvoiceId: string }[]> {
    const { rows } = await db.query(
      'select organisation_id as "organisationId", id, ledger_invoice_id as "ledgerInvoiceId" from billing.invoices_by_ledger_ids($1::text[])', [ledgerInvoiceIds]);
    return rows as { organisationId: string; id: string; ledgerInvoiceId: string }[];
  },

  /** How many of the organisation's invoices are overdue. */
  async countOverdue(db: Queryable): Promise<number> {
    const { rows } = await db.query(`select count(*)::int as n from ${invoiceTable.sql} where status = 'overdue'`);
    return (rows[0] as { n: number }).n;
  },
};

export interface StaffContractInvoice {
  organisationId: string; organisationName: string; id: string; contractId: string; ledgerNumber: string | null; periodCovered: string;
  amount: string; amountPaid: string; amountCredited: string; currency: string; status: Invoice['status']; dueDate: string;
  sentAt: string | null; paidAt: string | null; purchaseOrder: string | null; manual: boolean; createdAt: string;
}
