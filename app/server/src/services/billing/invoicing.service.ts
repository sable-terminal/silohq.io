// Enterprise invoices (spec 74.5, 74.6), on the staff path from the admin portal.
//
// - Where Silo's ledger is connected (ENG-714), a contract invoice is drafted there: the customer as a contact (made
//   once, its accounts address kept on the contract), its lines coded to sales with UK VAT, the purchase order as its
//   reference and a due date from the payment terms. Staff send it from the console: approved in the ledger and emailed
//   by it, with Silo's bank details. Only then is it raised for the customer (invoice_raised) and shown to them.
// - Otherwise a contract invoice is Stripe Invoicing without a subscription: its lines, payment terms
//   for bank transfer, the purchase order as a field on the invoice. It is mirrored at once
//   (invoice_raised), and the webhook keeps it current; paid, it settles.
// - Some enterprises pay through their own supplier portal. Such an invoice is recorded
//   manually, with no Stripe identifier, and marked paid by a member of staff holding
//   payment.record: one field (recorded_by with paid_at), one permission and one audit event,
//   payment_recorded_manually, which names who recorded it.
// - Paying the last overdue invoice lifts a past-due status the overdue sweep set (75.3).
// - A contract a pilot converted to has the pilot's fee credited on its invoices for periods
//   starting in its first year (decision 2026-11-27): reserved before the invoice is created, a
//   "Pilot credit" line on it, given back if the invoice is never created or was created before.

import type { raiseContractInvoice, recordManualInvoice } from '../../contracts/billing/contract.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Invoice } from '../../models/billing/invoice.model.ts';
import { contractRepo, invoiceRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { staffOf } from './contracts.service.ts';
import { recordEvent, SYSTEM, type BillingDeps } from './deps.service.ts';
import { releaseContractCredit, reserveContractCredit } from './pilots.service.ts';
import { majorAmount, periodCovered } from './plans.service.ts';
import { settleOverdue, upsertProviderInvoice } from './webhook.service.ts';
import { ledgerBooks } from '../../infra/ledger/xero.infra.ts';
import { createLedger } from './ledger.service.ts';
import type { Contract } from '../../models/billing/contract.model.ts';

type RaiseBody = (typeof raiseContractInvoice)['body']['_output'];
type ManualBody = (typeof recordManualInvoice)['body']['_output'];

export const invoiceViewOf = (i: Invoice) => {
  const { organisationId: _o, updatedAt: _u, ...view } = i;
  return view;
};

/** Pounds as pence, exactly. */
const pence = (pounds: string): number => {
  const [whole, fraction = ''] = pounds.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
};

/** Days until due from payment terms such as "net 30"; 30 when the terms name none. */
export function daysFromTerms(terms: string): number {
  const days = /\bnet\s*(\d{1,3})\b/i.exec(terms)?.[1];
  return days === undefined ? 30 : Math.min(365, Number(days));
}

/** Pence as pounds, exactly, as a numeric column takes them. */
const poundsText = (minor: number): string => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;

const dayAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function createInvoicing(deps: BillingDeps) {
  const control = deps.databases.pool('control');
  const ledger = createLedger(deps);
  const booksFor = (correlationId: string) => {
    const app = deps.config.ledger.app!;
    return ledgerBooks(app, (call) => ledger.call(correlationId, call));
  };

  /** A contract invoice drafted in Silo's ledger: the customer as a contact, the lines with VAT, the PO as its reference. */
  async function raiseInLedger(ctx: HandlerContext, contract: Contract, organisationName: string, body: RaiseBody) {
    const organisationId = ctx.request.organisationId!;
    const books = booksFor(ctx.correlationId);
    const billingEmail = body.billingEmail ?? contract.billingEmail ?? undefined;
    let contactId = contract.ledgerContactId;
    if (contactId === null) contactId = await books.contact({ name: organisationName, email: billingEmail });
    else if (body.billingEmail !== undefined && body.billingEmail !== contract.billingEmail) await books.setEmail(contactId, body.billingEmail);
    if (contactId !== contract.ledgerContactId || (body.billingEmail !== undefined && body.billingEmail !== contract.billingEmail)) {
      const changes = { ledgerContactId: contactId, ...(body.billingEmail === undefined ? {} : { billingEmail: body.billingEmail }) };
      await inTransaction(control, ctx.request, (db) => contractRepo.update(db, contract.id, changes));
    }
    const lines = body.lines.map((l) => ({ description: l.description, amountMinor: pence(l.amount) }));
    const periodStart = `${body.periodStart}T00:00:00Z`;
    const credit = await inTransaction(control, { organisationId }, (db) =>
      reserveContractCredit(db, contract.id, organisationId, lines.reduce((total, l) => total + l.amountMinor, 0), periodStart));
    if (credit !== undefined) lines.push({ description: 'Pilot credit', amountMinor: -credit.amountMinor });
    const today = new Date().toISOString().slice(0, 10);
    const days = body.daysUntilDue ?? daysFromTerms(contract.paymentTerms);
    const purchaseOrder = body.purchaseOrder ?? contract.purchaseOrderRef ?? undefined;
    let drafted: Awaited<ReturnType<typeof books.draft>>;
    try {
      drafted = await books.draft({ contactId, lines, date: today, dueDate: dayAfter(today, days), reference: purchaseOrder, key: `contract-invoice:${body.requestKey}` });
    } catch (error) {
      if (credit !== undefined) await inTransaction(control, { organisationId }, (db) => releaseContractCredit(db, credit.pilotId, credit.amountMinor));
      throw error;
    }
    return invoiceViewOf(await inTransaction(control, { organisationId }, async (db) => {
      // A retried request finds the invoice it drafted before, credit and all: this reservation was one too many.
      const existing = await invoiceRepo.lockByLedgerInvoiceId(db, drafted.invoiceId);
      if (existing !== undefined) {
        if (credit !== undefined) await releaseContractCredit(db, credit.pilotId, credit.amountMinor);
        return existing;
      }
      const row = await invoiceRepo.insert(db, {
        id: uuidv7(), organisationId, stripeInvoiceId: null, ledgerInvoiceId: drafted.invoiceId, ledgerNumber: drafted.number, manual: false,
        contractId: contract.id, periodCovered: periodCovered(periodStart, `${dayAfter(body.periodEnd, 1)}T00:00:00Z`),
        amount: poundsText(drafted.totalMinor), currency: 'GBP', terms: `net ${days}`, dueDate: dayAfter(today, days), status: 'draft',
        purchaseOrder: purchaseOrder ?? null,
      });
      if (credit !== undefined) {
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'pilot_credit_applied', actor: SYSTEM, resource: { type: 'invoice', id: row.id },
          detail: { to: 'contract', amount: majorAmount(credit.amountMinor), currency: 'GBP', contract_id: contract.id },
        });
      }
      deps.logger.info('contract invoice drafted in the ledger', { event: 'invoice.ledger_drafted', resourceType: 'invoice', resourceId: row.id, correlationId: ctx.correlationId });
      return row;
    }));
  }

  return {
    async raise(ctx: HandlerContext, contractId: string, body: RaiseBody) {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      if (body.periodEnd < body.periodStart) throw new AppError('validation', 'the period ends after it starts', { code: 'invoice.period_invalid' });
      // The customer is created once, under the contract, before any invoice.
      const { contract, organisationName } = await inTransaction(control, ctx.request, async (db) => {
        const c = await contractRepo.findById(db, contractId);
        if (c === undefined) throw new AppError('not_found', 'no such contract', { code: 'contract.not_found' });
        if (c.status !== 'active' && c.status !== 'expired') throw new AppError('conflict', `a ${c.status} contract is not invoiced`, { code: 'invoice.contract_not_signed' });
        return { contract: c, organisationName: (await organisationRepo.findById(db, organisationId))!.name };
      }, { readOnly: true });
      // Silo's ledger, where it is connected (ENG-714); Stripe Invoicing otherwise.
      if (deps.config.ledger.app !== undefined && await ledger.connected() !== undefined) {
        return raiseInLedger(ctx, contract, organisationName, body);
      }
      let customerId = contract.stripeCustomerId;
      if (customerId === null) {
        customerId = (await deps.payments.createCustomer({ organisationId, cellId: deps.config.cell.id, name: organisationName }, `contract-customer:${contractId}`)).id;
        await inTransaction(control, ctx.request, (db) => contractRepo.update(db, contractId, { stripeCustomerId: customerId }));
      }
      const lines = body.lines.map((l) => ({ description: l.description, amountMinor: pence(l.amount) }));
      const periodStart = `${body.periodStart}T00:00:00Z`;
      const credit = await inTransaction(control, { organisationId }, (db) =>
        reserveContractCredit(db, contractId, organisationId, lines.reduce((total, l) => total + l.amountMinor, 0), periodStart));
      if (credit !== undefined) lines.push({ description: 'Pilot credit', amountMinor: -credit.amountMinor });
      let invoice: Awaited<ReturnType<typeof deps.payments.createContractInvoice>>;
      try {
        invoice = await deps.payments.createContractInvoice({
          customerId, currency: 'GBP', daysUntilDue: body.daysUntilDue ?? daysFromTerms(contract.paymentTerms), lines,
          purchaseOrder: body.purchaseOrder ?? contract.purchaseOrderRef ?? undefined,
          periodStart, periodEnd: `${body.periodEnd}T23:59:59Z`,
          metadata: { organisation_id: organisationId, cell_id: deps.config.cell.id, contract_id: contractId, raised_by: operatorId },
        }, `contract-invoice:${body.requestKey}`);
      } catch (error) {
        if (credit !== undefined) await inTransaction(control, { organisationId }, (db) => releaseContractCredit(db, credit.pilotId, credit.amountMinor));
        throw error;
      }
      return invoiceViewOf(await inTransaction(control, { organisationId }, async (db) => {
        const status = await organisationRepo.lockBillingStatus(db, organisationId);
        // A retried request finds the invoice it made before, credit and all: this reservation was one too many.
        const repeated = await invoiceRepo.lockByStripeInvoiceId(db, invoice.id) !== undefined;
        const row = await upsertProviderInvoice(db, organisationId, invoice, contractId, status!, ctx.correlationId);
        if (credit !== undefined) {
          if (repeated) await releaseContractCredit(db, credit.pilotId, credit.amountMinor);
          else {
            await recordEvent(db, {
              organisationId, correlationId: ctx.correlationId, event: 'pilot_credit_applied', actor: SYSTEM, resource: { type: 'invoice', id: row.id },
              detail: { to: 'contract', amount: majorAmount(credit.amountMinor), currency: 'GBP', contract_id: contractId },
            });
          }
        }
        return row;
      }));
    },

    /** A draft in Silo's ledger sent to the customer: approved there and emailed by it; raised for the customer now. */
    async send(ctx: HandlerContext, invoiceId: string) {
      staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      const invoice = await inTransaction(control, ctx.request, (db) => invoiceRepo.findById(db, invoiceId), { readOnly: true });
      if (invoice === undefined) throw new AppError('not_found', 'no such invoice', { code: 'invoice.not_found' });
      if (invoice.ledgerInvoiceId === null) {
        throw new AppError('conflict', 'only an invoice drafted in Silo\'s ledger is sent from here', { code: 'invoice.not_in_ledger' });
      }
      if (invoice.status !== 'draft') return invoiceViewOf(invoice);
      const sent = await booksFor(ctx.correlationId).send(invoice.ledgerInvoiceId, `invoice-send:${invoice.id}`);
      return invoiceViewOf(await inTransaction(control, { organisationId }, async (db) => {
        const locked = (await invoiceRepo.lockById(db, invoiceId))!;
        if (locked.status !== 'draft') return locked;
        const row = (await invoiceRepo.update(db, invoiceId, {
          status: sent.status === 'paid' ? 'paid' : 'open', sentAt: new Date().toISOString(), ledgerNumber: sent.number ?? locked.ledgerNumber,
          ...(sent.status === 'paid' ? { paidAt: sent.paidAt ?? new Date().toISOString(), amountPaid: poundsText(sent.paidMinor) } : {}),
        }))!;
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'invoice_raised', actor: SYSTEM, resource: { type: 'invoice', id: row.id },
          detail: { amount: row.amount, currency: row.currency, period: row.periodCovered, ledger_number: row.ledgerNumber },
        });
        return row;
      }));
    },

    /** Every invoice of the organisation, drafts included, for staff. */
    async list(ctx: HandlerContext, limit: number) {
      staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      const rows = await inTransaction(control, ctx.request, (db) => invoiceRepo.listRecent(db, organisationId, limit, { drafts: true }), { readOnly: true });
      return { invoices: rows.map(invoiceViewOf) };
    },

    async recordManual(ctx: HandlerContext, body: ManualBody) {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      return invoiceViewOf(await inTransaction(control, ctx.request, async (db) => {
        if (body.contractId !== undefined && await contractRepo.findById(db, body.contractId) === undefined) {
          throw new AppError('not_found', 'no such contract', { code: 'contract.not_found' });
        }
        const row = await invoiceRepo.insert(db, {
          id: uuidv7(), organisationId, stripeInvoiceId: null, manual: true, contractId: body.contractId ?? null, periodCovered: body.periodCovered,
          amount: body.amount, currency: body.currency, terms: body.terms, dueDate: body.dueDate, status: 'open',
          purchaseOrder: body.purchaseOrder ?? null,
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'invoice_raised', actor: SYSTEM, resource: { type: 'invoice', id: row.id },
          detail: { amount: row.amount, currency: row.currency, period: row.periodCovered, manual: true, operator_id: operatorId },
        });
        return row;
      }));
    },

    async recordPayment(ctx: HandlerContext, invoiceId: string, body: { paidAt?: string | undefined }) {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      const paidAt = body.paidAt ?? new Date().toISOString();
      if (Date.parse(paidAt) > Date.now() + 60_000) throw new AppError('validation', 'a payment is recorded once it has arrived', { code: 'invoice.paid_in_future' });
      return invoiceViewOf(await inTransaction(control, ctx.request, async (db) => {
        const billingStatus = await organisationRepo.lockBillingStatus(db, organisationId);
        const invoice = await invoiceRepo.lockById(db, invoiceId);
        if (invoice === undefined) throw new AppError('not_found', 'no such invoice', { code: 'invoice.not_found' });
        if (!invoice.manual) {
          throw new AppError('conflict', 'a Stripe invoice is paid in Stripe; its webhook records the payment', { code: 'invoice.not_manual' });
        }
        if (invoice.status !== 'open' && invoice.status !== 'overdue') {
          throw new AppError('conflict', `a ${invoice.status} invoice cannot be marked paid`, { code: 'invoice.not_payable' });
        }
        const paid = (await invoiceRepo.update(db, invoiceId, { status: 'paid', paidAt, recordedBy: operatorId }))!;
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'payment_recorded_manually', actor: SYSTEM,
          resource: { type: 'invoice', id: invoiceId }, detail: { operator_id: operatorId, amount: paid.amount, currency: paid.currency, paid_at: paidAt },
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'invoice_paid', actor: SYSTEM, resource: { type: 'invoice', id: invoiceId },
          detail: { amount: paid.amount, currency: paid.currency, manual: true },
        });
        await settleOverdue(db, organisationId, billingStatus!, ctx.correlationId);
        return paid;
      }));
    },
  };
}

export type Invoicing = ReturnType<typeof createInvoicing>;
