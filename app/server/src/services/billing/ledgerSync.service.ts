// Knowing a contract invoice in Silo's ledger is paid (ENG-714, docs/siloBilling.doc.md 2.3): Tommy reconciles the bank
// transfer in Xero as usual, and Silo reads the invoice back.
//
// - The ledger's webhook says an invoice changed, signed with LEDGER_WEBHOOK_KEY over the body; billing checks the
//   signature (a bad one is refused, as the ledger's own check that Silo receives its webhooks expects), acknowledges at
//   once and reads the invoices it names afterwards.
// - A poll every LEDGER_POLL_SECONDS reads back every invoice sent and not yet settled, for anything a webhook missed.
// - Read back: what is paid and credited so far is kept, a part-payment showing as part-paid; paid in full, the invoice
//   is paid (invoice_paid) and a past-due status the overdue sweep set is lifted, as the Stripe webhook does; voided in
//   the ledger, void.
// - A credit note is raised against an invoice already sent (an amendment that reduces it), allocated to it there; what
//   is due falls by it.

import type { HandlerContext } from '../../infra/http.infra.ts';
import { ledgerBooks, type LedgerInvoice } from '../../infra/ledger/xero.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Invoice } from '../../models/billing/invoice.model.ts';
import { contractRepo, invoiceRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { constantTimeEqual, hmacSha256 } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { staffOf } from './contracts.service.ts';
import { recordEvent, SYSTEM, type BillingDeps } from './deps.service.ts';
import { invoiceViewOf } from './invoicing.service.ts';
import { createLedger } from './ledger.service.ts';
import { settleOverdue } from './webhook.service.ts';

const BATCH = 100;

const poundsText = (minor: number): string => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const minorOf = (pounds: string): number => Math.round(Number(pounds) * 100);

interface WebhookEvent { resourceId?: unknown; eventCategory?: unknown; tenantId?: unknown }

export function createLedgerSync(deps: BillingDeps) {
  const control = deps.databases.pool('control');
  const ledger = createLedger(deps);
  const books = (correlationId: string) => ledgerBooks(deps.config.ledger.app!, (call) => ledger.call(correlationId, call));

  /** One invoice brought in line with what the ledger says; whether it changed and whether it is now paid. */
  async function apply(organisationId: string, read: LedgerInvoice, correlationId: string): Promise<{ changed: boolean; paid: boolean }> {
    return inTransaction(control, { organisationId }, async (db) => {
      const billingStatus = await organisationRepo.lockBillingStatus(db, organisationId);
      const invoice = await invoiceRepo.lockByLedgerInvoiceId(db, read.invoiceId);
      if (invoice === undefined || invoice.status === 'draft') return { changed: false, paid: false };
      const status: Invoice['status'] = read.status === 'paid' ? 'paid' : read.status === 'void' ? 'void'
        : invoice.status === 'overdue' ? 'overdue' : 'open';
      const amountPaid = poundsText(read.paidMinor);
      const amountCredited = poundsText(read.creditedMinor);
      const changed = status !== invoice.status || minorOf(invoice.amountPaid) !== read.paidMinor || minorOf(invoice.amountCredited) !== read.creditedMinor;
      if (!changed) return { changed: false, paid: false };
      const paidNow = status === 'paid' && invoice.status !== 'paid';
      await invoiceRepo.update(db, invoice.id, {
        status, amountPaid, amountCredited, ...(paidNow ? { paidAt: read.paidAt ?? new Date().toISOString() } : {}),
      });
      if (paidNow) {
        await recordEvent(db, {
          organisationId, correlationId, event: 'invoice_paid', actor: SYSTEM, resource: { type: 'invoice', id: invoice.id },
          detail: { amount: invoice.amount, currency: invoice.currency, ledger_number: invoice.ledgerNumber },
        });
        await settleOverdue(db, organisationId, billingStatus!, correlationId);
      }
      return { changed: true, paid: paidNow };
    });
  }

  /** Reads back the invoices given (every unsettled one where none are), in batches; how many changed and were paid. */
  async function sync(correlationId: string, ledgerInvoiceIds?: readonly string[]) {
    const counts = { checked: 0, changed: 0, paid: 0 };
    if (deps.config.ledger.app === undefined || await ledger.connected() === undefined) return counts;
    const rows = await inTransaction(control, {}, (db) => (ledgerInvoiceIds === undefined
      ? invoiceRepo.ledgerUnsettled(db, 1000) : invoiceRepo.byLedgerIds(db, ledgerInvoiceIds)), { readOnly: true });
    const whose = new Map(rows.map((r) => [r.ledgerInvoiceId, r.organisationId]));
    for (let at = 0; at < rows.length; at += BATCH) {
      const read = await books(correlationId).read(rows.slice(at, at + BATCH).map((r) => r.ledgerInvoiceId));
      for (const invoice of read) {
        const organisationId = whose.get(invoice.invoiceId);
        if (organisationId === undefined) continue;
        counts.checked += 1;
        const outcome = await apply(organisationId, invoice, correlationId);
        if (outcome.changed) counts.changed += 1;
        if (outcome.paid) counts.paid += 1;
      }
    }
    return counts;
  }

  return {
    sync,

    /** The ledger's webhook: its signature checked over the bytes received, acknowledged, and its invoices read after. */
    async receive(body: { payload: string; signature: string }, correlationId: string) {
      const key = deps.config.ledger.app?.webhookKey;
      if (key === undefined) throw new AppError('configuration', 'the ledger\'s webhooks are not configured here (LEDGER_WEBHOOK_KEY)', { code: 'ledger.webhooks_unconfigured' });
      const expected = hmacSha256(Buffer.from(key, 'utf8'), Buffer.from(body.payload, 'utf8')).toString('base64');
      if (!constantTimeEqual(Buffer.from(expected, 'utf8'), Buffer.from(body.signature, 'utf8'))) {
        throw new AppError('unauthenticated', 'the ledger webhook\'s signature does not match', { code: 'ledger.webhook_signature' });
      }
      let events: WebhookEvent[] = [];
      try {
        const parsed = JSON.parse(body.payload) as { events?: unknown };
        events = Array.isArray(parsed.events) ? parsed.events as WebhookEvent[] : [];
      } catch {
        events = [];
      }
      const live = await ledger.connected();
      const ids = [...new Set(events
        .filter((e) => e.eventCategory === 'INVOICE' && typeof e.resourceId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(e.resourceId)
          && (live === undefined || e.tenantId === live.tenantId))
        .map((e) => e.resourceId as string))];
      if (ids.length === 0) return { outcome: 'ignored' as const };
      // Acknowledged now; the ledger waits only seconds. Anything this misses, the poll reads.
      void sync(correlationId, ids).catch((error: unknown) =>
        deps.logger.failure('reading back the invoices a ledger webhook named failed; the poll will', error, { event: 'ledger.webhook_sync_failed', correlationId }));
      return { outcome: 'applied' as const };
    },

    /** A credit note against an invoice sent from the ledger, allocated to it there; the invoice read back after. */
    async credit(ctx: HandlerContext, invoiceId: string, body: { amount: string; reason: string; requestKey: string }) {
      staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      const { invoice, contactId } = await inTransaction(control, ctx.request, async (db) => {
        const found = await invoiceRepo.findById(db, invoiceId);
        if (found === undefined) throw new AppError('not_found', 'no such invoice', { code: 'invoice.not_found' });
        const contract = found.contractId === null ? undefined : await contractRepo.findById(db, found.contractId);
        return { invoice: found, contactId: contract?.ledgerContactId ?? null };
      }, { readOnly: true });
      if (invoice.ledgerInvoiceId === null || contactId === null) {
        throw new AppError('conflict', 'only an invoice raised in Silo\'s ledger is credited from here', { code: 'invoice.not_in_ledger' });
      }
      if (invoice.status === 'draft' || invoice.status === 'void') {
        throw new AppError('conflict', `a ${invoice.status} invoice is not credited: ${invoice.status === 'draft' ? 'change the draft in the ledger' : 'it is void'}`, {
          code: 'invoice.not_creditable',
        });
      }
      const amountMinor = minorOf(body.amount);
      if (amountMinor <= 0) throw new AppError('validation', 'a credit is more than nothing', { code: 'invoice.credit_invalid' });
      const note = await books(ctx.correlationId).credit({
        contactId, invoiceId: invoice.ledgerInvoiceId, description: body.reason, amountMinor, date: new Date().toISOString().slice(0, 10),
        key: `invoice-credit:${body.requestKey}`,
      });
      await inTransaction(control, { organisationId }, (db) => recordEvent(db, {
        organisationId, correlationId: ctx.correlationId, event: 'invoice_credited', actor: SYSTEM, resource: { type: 'invoice', id: invoice.id },
        detail: { amount: poundsText(note.totalMinor), currency: invoice.currency, reason: body.reason, ledger_number: note.number, operator_id: ctx.request.operatorId ?? null },
      }));
      await sync(ctx.correlationId, [invoice.ledgerInvoiceId]);
      return invoiceViewOf((await inTransaction(control, ctx.request, (db) => invoiceRepo.findById(db, invoiceId), { readOnly: true }))!);
    },

    /** The poll, every LEDGER_POLL_SECONDS, while the ledger is configured. */
    worker() {
      const seconds = deps.config.ledger.app?.pollSeconds ?? 900;
      return {
        name: 'billing-ledger-poll',
        async run(signal: AbortSignal) {
          while (!signal.aborted) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, seconds * 1000);
              signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
            });
            if (signal.aborted) break;
            const correlationId = uuidv7();
            try {
              const counts = await sync(correlationId);
              if (counts.changed > 0) deps.logger.info('ledger invoices read back', { event: 'ledger.polled', correlationId, count: counts.changed });
            } catch (error) {
              deps.logger.failure('reading back the ledger\'s invoices failed; trying again at the next poll', error, { event: 'ledger.poll_failed', correlationId });
            }
          }
        },
      };
    },
  };
}

export type LedgerSync = ReturnType<typeof createLedgerSync>;
