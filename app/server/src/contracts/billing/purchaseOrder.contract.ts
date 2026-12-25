// A customer's purchase order becomes an invoice (ENG-746, docs/siloBilling.doc.md 2.4): uploaded by staff against a
// contract, read inside the cell, its fields confirmed by staff, checked against the contract, and invoiced (drafted in
// Silo's Xero where it is connected), then sent and tracked as any contract invoice is. Staff work from the admin portal.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { invoiceView } from './contract.contract.ts';

const STAFF = ['admin-portal'] as const;
const timestamp = z.iso.datetime({ offset: true });
const day = z.iso.date();
export const MAX_PURCHASE_ORDER_BYTES = 10 * 1024 * 1024;

export const purchaseOrderFields = z.strictObject({
  poNumber: z.string().trim().min(1).max(100).nullable(),
  amount: z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/, 'an amount, to two places').nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  buyer: z.string().trim().min(1).max(200).nullable(),
  accountsEmail: z.string().trim().max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'an email address').nullable(),
  billingAddress: z.string().trim().min(1).max(500).nullable(),
  periodStart: day.nullable(),
  periodEnd: day.nullable(),
});
export type PurchaseOrderFieldsView = z.infer<typeof purchaseOrderFields>;

/** How each field stands against the contract. */
export const purchaseOrderCheck = z.object({
  /** What the contract says is due for the period the PO covers: before VAT, with it, and over how many months. */
  due: z.object({ net: z.string(), gross: z.string(), months: z.int() }).nullable(),
  results: z.array(z.object({
    field: z.enum(['poNumber', 'amount', 'currency', 'period', 'accountsEmail']),
    ok: z.boolean(),
    said: z.string(),
  })),
  matches: z.boolean(),
});

export const purchaseOrderView = z.object({
  id: z.uuid(),
  contractId: z.uuid(),
  filename: z.string(),
  contentType: z.string(),
  readMethod: z.enum(['native', 'ocr', 'mixed']).nullable(),
  readFields: purchaseOrderFields,
  fields: purchaseOrderFields,
  status: z.enum(['read', 'invoiced', 'withdrawn']),
  mismatchReason: z.string().nullable(),
  invoiceId: z.uuid().nullable(),
  uploadedAt: timestamp,
  check: purchaseOrderCheck,
});

const contractParams = z.strictObject({ contractId: z.uuid() });
const purchaseOrderParams = z.strictObject({ purchaseOrderId: z.uuid() });

export const uploadPurchaseOrder = defineContract({
  service: 'billing', name: 'uploadPurchaseOrder', method: 'POST', path: '/v1/contracts/:contractId/purchase-orders', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  // Reading a scan may take a while.
  timeoutMs: 120_000,
  params: contractParams,
  body: z.strictObject({
    filename: z.string().trim().min(1).max(255),
    /** The document's bytes, base64: a PDF, a PNG or JPEG image, or text. */
    contentBase64: z.base64().min(4).max(Math.ceil(MAX_PURCHASE_ORDER_BYTES / 3) * 4),
  }),
  response: purchaseOrderView.extend({ text: z.string() }),
  status: 201,
  maxBodyBytes: Math.ceil(MAX_PURCHASE_ORDER_BYTES / 3) * 4 + 4096,
});

export const listPurchaseOrders = defineContract({
  service: 'billing', name: 'listPurchaseOrders', method: 'GET', path: '/v1/purchase-orders', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ contractId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
  response: z.object({ purchaseOrders: z.array(purchaseOrderView) }),
});

/** One purchase order with the text read from it, to set beside its fields. */
export const readPurchaseOrder = defineContract({
  service: 'billing', name: 'readPurchaseOrder', method: 'GET', path: '/v1/purchase-orders/:purchaseOrderId', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: purchaseOrderParams,
  response: purchaseOrderView.extend({ text: z.string() }),
});

/** The document itself, as uploaded. */
export const readPurchaseOrderFile = defineContract({
  service: 'billing', name: 'readPurchaseOrderFile', method: 'GET', path: '/v1/purchase-orders/:purchaseOrderId/file', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: purchaseOrderParams,
  response: z.object({ filename: z.string(), contentType: z.string(), contentBase64: z.string() }),
});

/** Staff's corrections to its fields, before it is invoiced. */
export const updatePurchaseOrder = defineContract({
  service: 'billing', name: 'updatePurchaseOrder', method: 'PATCH', path: '/v1/purchase-orders/:purchaseOrderId', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: purchaseOrderParams,
  body: z.strictObject({ fields: purchaseOrderFields }),
  response: purchaseOrderView,
});

/** The invoice raised from it: the contract's lines for its period, its number as the reference. A mismatch needs a reason. */
export const invoicePurchaseOrder = defineContract({
  service: 'billing', name: 'invoicePurchaseOrder', method: 'POST', path: '/v1/purchase-orders/:purchaseOrderId/invoice', callers: STAFF,
  context: 'organisation', idempotency: 'none',
  params: purchaseOrderParams,
  body: z.strictObject({ mismatchReason: z.string().trim().min(1).max(500).optional(), requestKey: z.uuid() }),
  response: z.object({ purchaseOrder: purchaseOrderView, invoice: invoiceView }),
});

/** Every contract invoice across organisations, for the staff console: overdue first, then drafts and sent. */
export const listContractInvoicesForStaff = defineContract({
  service: 'billing', name: 'listContractInvoicesForStaff', method: 'GET', path: '/v1/contract-invoices', callers: STAFF,
  context: 'none', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(500).default(200) }),
  response: z.object({
    invoices: z.array(z.object({
      organisationId: z.uuid(), organisationName: z.string(), id: z.uuid(), contractId: z.uuid(), ledgerNumber: z.string().nullable(),
      periodCovered: z.string(), amount: z.string(), amountPaid: z.string(), amountCredited: z.string(), currency: z.string(),
      status: z.enum(['draft', 'open', 'paid', 'overdue', 'void']), dueDate: day, sentAt: timestamp.nullable(), paidAt: timestamp.nullable(),
      purchaseOrder: z.string().nullable(), manual: z.boolean(),
    })),
  }),
});
