// A customer's purchase order becomes an invoice (ENG-746, docs/siloBilling.doc.md 2.4).
//
// - Upload: staff upload the PO (a PDF, a PNG or JPEG image, or text, at most 10 MB) against a contract. It is kept with
//   it, readable by staff alone.
// - Read: its text from its own text layer, or OCR for a scan, inside the cell; its fields picked out of the text
//   (purchaseOrderReading.service.ts), kept as read and as they stand. Staff correct any field beside the text.
// - Check: against the contract. The amount must be what the contract says is due for the period the PO covers, before
//   VAT or with it; the currency pounds; the period within the term; and a PO number and an accounts email to send to.
// - Invoice: the contract's lines for the period, the PO number as the reference, sent to the accounts email; drafted in
//   Silo's Xero where it is connected. A mismatch needs a reason, kept with the PO. Then sent and tracked as any.

import type { HandlerContext } from '../../infra/http.infra.ts';
import type { OcrEngine } from '../../infra/ocr.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Contract } from '../../models/billing/contract.model.ts';
import { contractRepo, invoiceRepo, purchaseOrderRepo } from '../../repos/billing/index.repo.ts';
import type { PurchaseOrderSummary } from '../../repos/billing/purchaseOrder.repo.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { DocumentTextError, extractText, sniffDocument } from '../../utils/documentText.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { staffOf } from './contracts.service.ts';
import type { BillingDeps } from './deps.service.ts';
import { invoiceViewOf, type Invoicing } from './invoicing.service.ts';
import { EMPTY_FIELDS, periodMonths, readPurchaseOrderFields, type PurchaseOrderFields } from './purchaseOrderReading.service.ts';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_TEXT = 200_000;
const VAT = 0.2;

const minor = (pounds: string | number): number => Math.round(Number(pounds) * 100);
const poundsText = (m: number): string => `${Math.floor(m / 100)}.${String(m % 100).padStart(2, '0')}`;

type ContentType = 'application/pdf' | 'image/png' | 'image/jpeg' | 'text/plain';

function contentTypeOf(bytes: Buffer, filename: string): ContentType | undefined {
  const format = sniffDocument(bytes, filename);
  if (format === 'pdf') return 'application/pdf';
  if (format === 'image') return bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : undefined;
  if (format === 'txt') return 'text/plain';
  return undefined;
}

/** What the contract says is due for a period: the platform fee for its months, and each seat at its rate. */
export function dueFor(contract: Pick<Contract, 'platformFee' | 'seatCount' | 'seatRate'>, periodStart: string, periodEnd: string) {
  const months = periodMonths(periodStart, periodEnd);
  const platform = Math.round(minor(contract.platformFee) * months / 12);
  const seats = contract.seatCount * minor(contract.seatRate) * months;
  const net = platform + seats;
  return { months, platformMinor: platform, seatsMinor: seats, netMinor: net, grossMinor: Math.round(net * (1 + VAT)) };
}

/** Each field against the contract, said plainly. */
export function checkAgainst(contract: Contract, fields: PurchaseOrderFields) {
  const results: { field: 'poNumber' | 'amount' | 'currency' | 'period' | 'accountsEmail'; ok: boolean; said: string }[] = [];
  results.push(fields.poNumber === null ? { field: 'poNumber', ok: false, said: 'No PO number: enter it from the document.' }
    : { field: 'poNumber', ok: true, said: `PO ${fields.poNumber}.` });
  const inTerm = fields.periodStart !== null && fields.periodEnd !== null && fields.periodStart <= fields.periodEnd
    && fields.periodStart >= contract.termStart && fields.periodEnd <= contract.termEnd;
  results.push(fields.periodStart === null || fields.periodEnd === null ? { field: 'period', ok: false, said: 'No period: enter the dates it covers.' }
    : inTerm ? { field: 'period', ok: true, said: `${fields.periodStart} to ${fields.periodEnd}, within the term.` }
      : { field: 'period', ok: false, said: `${fields.periodStart} to ${fields.periodEnd} is not within the contract's term, ${contract.termStart} to ${contract.termEnd}.` });
  results.push(fields.currency === null ? { field: 'currency', ok: false, said: 'No currency: the contract is in pounds.' }
    : fields.currency === 'GBP' ? { field: 'currency', ok: true, said: 'Pounds, as the contract.' }
      : { field: 'currency', ok: false, said: `${fields.currency}, but the contract is in pounds.` });
  const due = fields.periodStart !== null && fields.periodEnd !== null && fields.periodStart <= fields.periodEnd
    ? dueFor(contract, fields.periodStart, fields.periodEnd) : undefined;
  if (fields.amount === null) results.push({ field: 'amount', ok: false, said: 'No amount: enter the PO\'s total.' });
  else if (due === undefined) results.push({ field: 'amount', ok: false, said: 'The amount cannot be checked without the period.' });
  else {
    const amount = minor(fields.amount);
    const ok = amount === due.netMinor || amount === due.grossMinor;
    results.push({ field: 'amount', ok, said: ok
      ? `£${poundsText(amount)}, what the contract says is due for ${due.months} months ${amount === due.netMinor ? 'before VAT' : 'with VAT'}.`
      : `£${poundsText(amount)}, but the contract says £${poundsText(due.netMinor)} before VAT (£${poundsText(due.grossMinor)} with it) for ${due.months} months.` });
  }
  results.push(fields.accountsEmail === null ? { field: 'accountsEmail', ok: false, said: 'No accounts email: enter where the invoice goes.' }
    : { field: 'accountsEmail', ok: true, said: `Sent to ${fields.accountsEmail}.` });
  return {
    due: due === undefined ? null : { net: poundsText(due.netMinor), gross: poundsText(due.grossMinor), months: due.months },
    results, matches: results.every((r) => r.ok),
  };
}

const fieldsOf = (value: unknown): PurchaseOrderFields => ({ ...EMPTY_FIELDS, ...(value as Partial<PurchaseOrderFields>) });
/** The fields as the jsonb column keeps them. */
const asJson = (fields: PurchaseOrderFields): Record<string, string | null> => ({ ...fields });

export function createPurchaseOrders(deps: BillingDeps, invoicing: Invoicing, ocr: () => OcrEngine) {
  const control = deps.databases.pool('control');

  const contractOf = async (ctx: HandlerContext, contractId: string): Promise<Contract> => {
    const contract = await inTransaction(control, ctx.request, (db) => contractRepo.findById(db, contractId), { readOnly: true });
    if (contract === undefined) throw new AppError('not_found', 'no such contract', { code: 'contract.not_found' });
    return contract;
  };

  const viewOf = (po: PurchaseOrderSummary, contract: Contract) => {
    const fields = fieldsOf(po.fields);
    return {
      id: po.id, contractId: po.contractId, filename: po.filename, contentType: po.contentType, readMethod: po.readMethod,
      readFields: fieldsOf(po.readFields), fields, status: po.status, mismatchReason: po.mismatchReason, invoiceId: po.invoiceId,
      uploadedAt: po.createdAt, check: checkAgainst(contract, fields),
    };
  };

  const find = async (ctx: HandlerContext, id: string) => {
    const po = await inTransaction(control, ctx.request, (db) => purchaseOrderRepo.findById(db, id), { readOnly: true });
    if (po === undefined) throw new AppError('not_found', 'no such purchase order', { code: 'purchase_order.not_found' });
    return po;
  };

  return {
    async upload(ctx: HandlerContext, contractId: string, body: { filename: string; contentBase64: string }) {
      const operatorId = staffOf(ctx);
      const contract = await contractOf(ctx, contractId);
      if (contract.status !== 'active' && contract.status !== 'draft' && contract.status !== 'awaiting_margin_approval') {
        throw new AppError('conflict', `a ${contract.status} contract takes no purchase order`, { code: 'purchase_order.contract_closed' });
      }
      const bytes = Buffer.from(body.contentBase64, 'base64');
      if (bytes.length === 0 || bytes.length > MAX_BYTES) {
        throw new AppError('bounds', 'a purchase order is at most 10 MB', { code: 'purchase_order.too_large', details: { bytes: bytes.length } });
      }
      const contentType = contentTypeOf(bytes, body.filename);
      if (contentType === undefined) {
        throw new AppError('validation', 'a purchase order is a PDF, a PNG or JPEG image, or text', { code: 'purchase_order.format' });
      }
      let text = '';
      let readMethod: 'native' | 'ocr' | 'mixed' | null = null;
      try {
        const read = await extractText(bytes, body.filename, contentType === 'text/plain' ? {} : { ocr: ocr().read });
        text = read.text.slice(0, MAX_TEXT);
        readMethod = read.method;
      } catch (error) {
        // An unreadable document is still kept: staff enter its fields from it.
        if (!(error instanceof DocumentTextError)) throw error;
      }
      const read = text.trim() === '' ? { ...EMPTY_FIELDS } : readPurchaseOrderFields(text);
      const po = await inTransaction(control, ctx.request, (db) => purchaseOrderRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, contractId, filename: body.filename, contentType, content: bytes,
        sha256: sha256(bytes).toString('hex'), readMethod, readText: text, readFields: asJson(read), fields: asJson(read), uploadedBy: operatorId,
      }));
      return { ...viewOf(po, contract), text };
    },

    async list(ctx: HandlerContext, query: { contractId?: string | undefined; limit: number }) {
      staffOf(ctx);
      const { rows, contracts } = await inTransaction(control, ctx.request, async (db) => {
        const found = await purchaseOrderRepo.list(db, query.contractId, query.limit);
        const byId = new Map<string, Contract>();
        for (const id of new Set(found.map((p) => p.contractId))) {
          const c = await contractRepo.findById(db, id);
          if (c !== undefined) byId.set(id, c);
        }
        return { rows: found, contracts: byId };
      }, { readOnly: true });
      return { purchaseOrders: rows.filter((p) => contracts.has(p.contractId)).map((p) => viewOf(p, contracts.get(p.contractId)!)) };
    },

    async read(ctx: HandlerContext, id: string) {
      staffOf(ctx);
      const po = await find(ctx, id);
      return { ...viewOf(po, await contractOf(ctx, po.contractId)), text: po.readText ?? '' };
    },

    async file(ctx: HandlerContext, id: string) {
      staffOf(ctx);
      const po = await find(ctx, id);
      return { filename: po.filename, contentType: po.contentType, contentBase64: po.content.toString('base64') };
    },

    async update(ctx: HandlerContext, id: string, body: { fields: PurchaseOrderFields }) {
      staffOf(ctx);
      return inTransaction(control, ctx.request, async (db) => {
        const po = await purchaseOrderRepo.lockSummary(db, id);
        if (po === undefined) throw new AppError('not_found', 'no such purchase order', { code: 'purchase_order.not_found' });
        if (po.status !== 'read') throw new AppError('conflict', 'an invoiced purchase order is not changed', { code: 'purchase_order.invoiced' });
        const saved = (await purchaseOrderRepo.update(db, id, { fields: asJson(body.fields) }))!;
        const contract = (await contractRepo.findById(db, po.contractId))!;
        return viewOf(saved, contract);
      });
    },

    async invoice(ctx: HandlerContext, id: string, body: { mismatchReason?: string | undefined; requestKey: string }) {
      const operatorId = staffOf(ctx);
      const po = await find(ctx, id);
      const contract = await contractOf(ctx, po.contractId);
      const fields = fieldsOf(po.fields);
      if (po.status === 'invoiced') {
        const invoice = await inTransaction(control, ctx.request, (db) => invoiceRepo.findById(db, po.invoiceId!), { readOnly: true });
        return { purchaseOrder: viewOf(po, contract), invoice: invoiceViewOf(invoice!) };
      }
      if (po.status !== 'read') throw new AppError('conflict', 'a withdrawn purchase order is not invoiced', { code: 'purchase_order.withdrawn' });
      const check = checkAgainst(contract, fields);
      if (fields.periodStart === null || fields.periodEnd === null || fields.periodStart > fields.periodEnd) {
        throw new AppError('validation', 'enter the period the purchase order covers before invoicing it', { code: 'purchase_order.period_missing' });
      }
      if (!check.matches && body.mismatchReason === undefined) {
        throw new AppError('conflict', 'the purchase order does not match the contract: give the reason to invoice it anyway', {
          code: 'purchase_order.mismatch', details: { mismatches: check.results.filter((r) => !r.ok).map((r) => r.field).join(',') },
        });
      }
      const due = dueFor(contract, fields.periodStart, fields.periodEnd);
      const invoice = await invoicing.raise(ctx, contract.id, {
        lines: [
          { description: `Platform fee, ${due.months} months`, amount: poundsText(due.platformMinor) },
          { description: `Seats: ${contract.seatCount} at £${contract.seatRate} a month for ${due.months} months`, amount: poundsText(due.seatsMinor) },
        ].filter((l) => minor(l.amount) > 0),
        periodStart: fields.periodStart, periodEnd: fields.periodEnd, requestKey: body.requestKey,
        ...(fields.poNumber === null ? {} : { purchaseOrder: fields.poNumber }),
        ...(fields.accountsEmail === null ? {} : { billingEmail: fields.accountsEmail }),
      });
      const saved = await inTransaction(control, ctx.request, async (db) => {
        const locked = (await purchaseOrderRepo.lockSummary(db, id))!;
        if (locked.status === 'invoiced') return locked;
        return (await purchaseOrderRepo.update(db, id, {
          status: 'invoiced', invoiceId: invoice.id, invoicedBy: operatorId, mismatchReason: check.matches ? null : body.mismatchReason ?? null,
        }))!;
      });
      return { purchaseOrder: viewOf(saved, contract), invoice };
    },

    async listContractInvoices(ctx: HandlerContext, limit: number) {
      staffOf(ctx);
      const rows = await inTransaction(control, {}, (db) => invoiceRepo.contractInvoicesForStaff(db, limit), { readOnly: true });
      return { invoices: rows.map(({ createdAt: _c, ...row }) => row) };
    },
  };
}

export type PurchaseOrders = ReturnType<typeof createPurchaseOrders>;
