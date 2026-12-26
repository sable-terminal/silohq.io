// What each Silo cost the month it closed (spec 74.1, 74.2, 74.5): recorded, never invoiced. Since D-59 (Tommy,
// 25 December 2026: "customers pay once yearly or multiple years, this is not SaaS subscriptions") storage is bought
// upfront for the whole of what Silo holds (a contract's commitment, or a self-serve plan's allowance with top-ups bought
// upfront; storageAllowance.service.ts), and the meters are a check against what was bought. The month's lines below are
// kept as the provider's cost behind each Silo, for margin and for the customer's usage page; every one is recorded as
// not billed (paid_upfront). What follows describes how a line is worked out.
//
// When a month closes, each organisation's storage measurements for it (Capture's Postgres
// from siloes-capture; Import's BigQuery and the Object Index from bigquery-metering) are
// summed per Silo and store into charges: the provider cost of storage, compute and egress,
// less what the entitlement's included storage covers, plus 10%. Each charge is one invoice
// line stating its provider cost and its 10%, never a blended rate (74.1 binding rule).
//
// - Included storage (74.2): storage_included_bytes covers a share of the month's storage.
//   The organisation's held bytes are the mean of each Silo store's measurements, summed;
//   holding no more than is included, no storage is billed; above it, each line's storage
//   cost is billed less its included share (included / held). Compute and egress always bill.
// - The invoice: a self-serve subscription's card is charged automatically; an Enterprise
//   contract's invoice is sent with its payment terms and purchase order. With neither, or
//   nothing due, the charges are recorded and not billed.
// - Once: charges are keyed by organisation, month, Silo and store, and the provider invoice
//   by organisation and month, so a sweep that stopped part way finds what it made.
// - Exact: costs are micro-pounds (bigint) until the line is rounded to the penny.

import type { SiloChargeLine } from '../../contracts/billing/siloCharges.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { SiloCharge } from '../../models/billing/index.model.ts';
import { entitlementRepo, siloChargeRepo, storageMeasurementRepo } from '../../repos/billing/index.repo.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordEvent, requirePermission, SYSTEM, type BillingDeps } from './deps.service.ts';

export type Store = 'postgres' | 'gcs' | 'bigquery' | 'index';

/**
 * The stores charged here, at provider cost plus 10%. A Data Silo's storage (ENG-677) is measured but
 * never charged here: it is priced per TB within Data Silo, Managed Capacity, once ENG-671 settles the
 * price and spec 74.1 allows it. Its bytes are not counted against the storage included either.
 */
export function chargeable<T extends { store: string }>(total: T): total is T & { store: Store } {
  return total.store !== 'data_silo';
}

/** One Silo store's month, as the measurements sum to. Pounds as six-decimal strings. */
export interface PeriodTotal {
  siloId: string;
  store: Store;
  meanBytesHeld: bigint;
  bytesScanned: bigint;
  bytesEgressed: bigint;
  costStorage: string;
  costCompute: string;
  costEgress: string;
}

export interface Charge extends PeriodTotal {
  includedCost: string;
  providerCost: string;
  uplift: string;
  amount: string;
}

const STORE_LABEL: Record<Store, string> = {
  postgres: 'Capture storage (Postgres)', gcs: 'Import files (Cloud Storage)', bigquery: 'BigQuery storage and queries', index: 'Object Index',
};

/** Pounds as micro-pounds: '4.80' is 4_800_000n. */
export function micros(pounds: string): bigint {
  const negative = pounds.startsWith('-');
  const [whole, fraction = ''] = (negative ? pounds.slice(1) : pounds).split('.');
  const value = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, '0').slice(0, 6));
  return negative ? -value : value;
}

/** Micro-pounds as pounds with six decimals. */
export const pounds = (value: bigint): string => `${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, '0')}`;

/** Pence as pounds with two decimals. */
const fromPence = (value: bigint): string => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;

/** a / b, rounded half up, for non-negative integers. */
const divide = (a: bigint, b: bigint): bigint => (a + b / 2n) / b;

/** The month's charges, from its totals and the bytes included (pure). */
export function chargesFor(totals: readonly PeriodTotal[], includedBytes: bigint): Charge[] {
  const held = totals.reduce((n, t) => n + t.meanBytesHeld, 0n);
  return totals.map((t) => {
    const storage = micros(t.costStorage);
    const included = includedBytes <= 0n || held === 0n ? 0n : includedBytes >= held ? storage : divide(storage * includedBytes, held);
    const provider = storage - included + micros(t.costCompute) + micros(t.costEgress);
    const uplift = divide(provider, 10n);
    return { ...t, includedCost: pounds(included), providerCost: pounds(provider), uplift: pounds(uplift), amount: fromPence(divide(provider + uplift, 10_000n)) };
  });
}

/** Pounds to the penny, from six decimals, for a line's description. */
const display = (value: string): string => fromPence(divide(micros(value), 10_000n));

/** The invoice line's words: the Silo, the store, the month, the provider cost and the 10%. */
export function lineDescription(siloName: string, store: Store, period: string, providerCost: string, uplift: string): string {
  return `${siloName} · ${STORE_LABEL[store]}, ${period}: provider cost £${display(providerCost)} + 10% £${display(uplift)}`.slice(0, 500);
}

/** The month before the one `now` falls in, as YYYY-MM. */
export function closedPeriod(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

export type ChargeOutcome = 'invoiced' | 'not_billed' | 'done';

export function createSiloCharges(deps: BillingDeps) {
  const control = deps.databases.pool('control');

  /** Makes the month's lines once, and records what is pending as not billed: storage is paid for upfront (D-59). */
  async function chargeOrganisation(organisationId: string, period: string, correlationId: string): Promise<ChargeOutcome> {
    const request = { organisationId };
    const loaded = await inTransaction(control, request, async (db) => {
      let charges = await siloChargeRepo.forPeriod(db, period);
      if (charges.length === 0) {
        const totals = (await storageMeasurementRepo.periodTotals(db, period)).filter(chargeable);
        const included = BigInt((await entitlementRepo.findOpen(db, organisationId))?.storageIncludedBytes ?? 0);
        for (const c of chargesFor(totals, included)) {
          await siloChargeRepo.insert(db, {
            id: uuidv7(), organisationId, period, siloId: c.siloId, store: c.store, meanBytesHeld: String(c.meanBytesHeld),
            bytesScanned: String(c.bytesScanned), bytesEgressed: String(c.bytesEgressed), costStorage: c.costStorage, costCompute: c.costCompute,
            costEgress: c.costEgress, includedCost: c.includedCost, providerCost: c.providerCost, uplift: c.uplift, amount: c.amount,
          });
        }
        charges = await siloChargeRepo.forPeriod(db, period);
      }
      return { pending: charges.filter((c) => c.invoiceState === 'pending') };
    });
    const { pending } = loaded;
    if (pending.length === 0) return 'done';
    const due = pending.filter((c) => micros(c.amount) > 0n);
    const totals = summed(pending);
    const notBilled = async (reason: 'nothing_due' | 'no_payment_relationship' | 'paid_upfront') => {
      await inTransaction(control, request, async (db) => {
        await siloChargeRepo.setState(db, pending.map((c) => c.id), 'not_billed', null);
        await recordEvent(db, {
          organisationId, correlationId, event: 'silo_charges_not_billed', actor: SYSTEM,
          detail: { period, lines: pending.length, provider_cost: totals.providerCost, uplift: totals.uplift, amount: totals.amount, reason },
        });
      });
      return 'not_billed' as const;
    };
    if (due.length === 0) return notBilled('nothing_due');
    // D-59: storage is paid for upfront; the month's lines are a check against it, never an invoice in arrears.
    return notBilled('paid_upfront');
  }

  return {
    chargeOrganisation,

    /** The closed month's charges for every organisation due, and any still pending from before. */
    async sweep(period: string, correlationId: string, batch = 200): Promise<{ invoiced: number; notBilled: number }> {
      const counts = { invoiced: 0, notBilled: 0 };
      const due = await inTransaction(control, {}, (db) => siloChargeRepo.due(db, period, batch), { readOnly: true });
      for (const { organisationId, period: month } of due) {
        try {
          const outcome = await chargeOrganisation(organisationId, month, correlationId);
          if (outcome === 'invoiced') counts.invoiced += 1;
          if (outcome === 'not_billed') counts.notBilled += 1;
        } catch (error) {
          // Pending charges stay pending; the next sweep invoices them with the same key.
          deps.logger.failure('a month\'s Silo charges were not invoiced; the next sweep retries', error, {
            event: 'billing.silo_charges_failed', organisationId,
          });
        }
      }
      return counts;
    },

    /** billing.view: a month's lines, each with its provider cost and its 10%. */
    async list(ctx: HandlerContext, period: string | undefined) {
      await requirePermission(deps, ctx, 'billing.view');
      return inTransaction(control, ctx.request, async (db) => {
        const month = period ?? await siloChargeRepo.latestPeriod(db);
        const charges = month === undefined ? [] : await siloChargeRepo.forPeriod(db, month);
        const names = new Map<string, string>();
        for (const siloId of new Set(charges.map((c) => c.siloId))) names.set(siloId, (await siloRepo.findById(db, siloId))?.name ?? 'Silo');
        const lines: SiloChargeLine[] = charges.map((c) => ({
          siloId: c.siloId, siloName: names.get(c.siloId)!, store: c.store, meanBytesHeld: c.meanBytesHeld, bytesScanned: c.bytesScanned,
          bytesEgressed: c.bytesEgressed, costStorage: c.costStorage, costCompute: c.costCompute, costEgress: c.costEgress,
          includedCost: c.includedCost, providerCost: c.providerCost, uplift: c.uplift, amount: c.amount, invoiceState: c.invoiceState,
          invoiceId: c.invoiceId,
        }));
        return { period: month ?? null, lines, totals: summed(charges) };
      }, { readOnly: true });
    },
  };
}

/** A month's totals: provider cost and uplift to the micro-pound, the amount as the lines' pence add up. */
function summed(charges: readonly Pick<SiloCharge, 'providerCost' | 'uplift' | 'amount'>[]) {
  const sum = (pick: (c: Pick<SiloCharge, 'providerCost' | 'uplift' | 'amount'>) => string) => charges.reduce((n, c) => n + micros(pick(c)), 0n);
  return { providerCost: pounds(sum((c) => c.providerCost)), uplift: pounds(sum((c) => c.uplift)), amount: fromPence(divide(sum((c) => c.amount), 10_000n)) };
}

export type SiloCharges = ReturnType<typeof createSiloCharges>;
