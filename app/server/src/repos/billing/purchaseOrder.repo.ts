// Data access for billing.purchase_orders, in plain SQL through base.repo.ts; no ORM.
// Read by silo_app; written by silo_app.
// Row-level security applies: call it inside inTransaction with the request context.
// Scaffolded once by npm run db:models; this table's own queries belong here.

import { findRow, insertRow, updateRow, type Queryable } from '../base.repo.ts';
import {
  purchaseOrderTable,
  type NewPurchaseOrder,
  type PurchaseOrder,
  type PurchaseOrderChanges,
} from '../../models/billing/purchaseOrder.model.ts';

/** A purchase order without its document or text, for lists and checks. */
export type PurchaseOrderSummary = Omit<PurchaseOrder, 'content' | 'readText'>;

const SUMMARY = `id, organisation_id as "organisationId", contract_id as "contractId", filename, content_type as "contentType", sha256,
  read_method as "readMethod", read_fields as "readFields", fields, status, mismatch_reason as "mismatchReason", invoice_id as "invoiceId",
  uploaded_by as "uploadedBy", invoiced_by as "invoicedBy", created_at as "createdAt", updated_at as "updatedAt"`;

export const purchaseOrderRepo = {
  /** The organisation's purchase orders, a contract's where one is given, newest first, without their documents. */
  async list(db: Queryable, contractId: string | undefined, limit: number): Promise<PurchaseOrderSummary[]> {
    const { rows } = await db.query(
      `select ${SUMMARY} from billing.purchase_orders where ($1::uuid is null or contract_id = $1) order by created_at desc limit $2`,
      [contractId ?? null, limit]);
    return rows as PurchaseOrderSummary[];
  },

  async lockSummary(db: Queryable, id: string): Promise<PurchaseOrderSummary | undefined> {
    const { rows } = await db.query(`select ${SUMMARY} from billing.purchase_orders where id = $1 for update`, [id]);
    return rows[0] as PurchaseOrderSummary | undefined;
  },

  insert(db: Queryable, row: NewPurchaseOrder): Promise<PurchaseOrder> {
    return insertRow(db, purchaseOrderTable, row);
  },

  findById(db: Queryable, id: PurchaseOrder['id']): Promise<PurchaseOrder | undefined> {
    return findRow(db, purchaseOrderTable, { id });
  },

  update(
    db: Queryable,
    id: PurchaseOrder['id'],
    changes: PurchaseOrderChanges,
  ): Promise<PurchaseOrder | undefined> {
    return updateRow(db, purchaseOrderTable, { id }, changes);
  },
};
