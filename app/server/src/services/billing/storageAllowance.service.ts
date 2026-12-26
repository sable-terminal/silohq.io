// Storage allowances (ENG-682; D-59; contracts/billing/storageAllowance.contract.ts). Upfront billing: the customer commits
// to storage on their contract, or their self-serve plan includes it; Silo staff record a contract's from the signed
// contract. Since D-59 (Tommy, 25 December 2026) it covers every byte Silo holds for the organisation (the Data Silo,
// Capture, Import files, BigQuery, the Object Index), not the Data Silo alone. Customer admins see usage against it, are
// told at 80% and 100% (metering, as each measurement arrives), and ask for more as a quote. Writing never stops, and
// nothing here charges anything: storage is never billed monthly in arrears (siloCharges.service.ts).
//
// - Staff writes carry the request's operatorId, set only by the admin portal (D45); the tables' row-level security
//   refuses an allowance or an answer without one, so no tenant endpoint can change its own allowance.
// - An allowance is never changed or removed: each change is a new row, with its reason and the member of staff, and is
//   audited. The one in force is the latest to have taken effect.

import type {
  StorageAllowanceView, StorageQuoteRequestView, StorageStandingView,
} from '../../contracts/billing/storageAllowance.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { StorageAllowance, StorageQuoteRequest } from '../../models/billing/index.model.ts';
import {
  contractRepo, entitlementRepo, storageAllowanceRepo, storageAllowanceWarningRepo, storageMeasurementRepo, storageQuoteRequestRepo,
} from '../../repos/billing/index.repo.ts';
import { PLANS, type PlanId } from '../../contracts/billing/pricing.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { staffOf } from './contracts.service.ts';
import { recordEvent, SYSTEM, type BillingDeps } from './deps.service.ts';

type Ctx = Pick<HandlerContext, 'request' | 'correlationId'>;
const STORE = 'all' as const;
/** An allowance recorded for the Data Silo alone before D-59, read as the whole commitment until a new one is recorded. */
const EARLIER = 'data_silo' as const;
export const allowanceInForce = async (db: Queryable, day: string) =>
  (await storageAllowanceRepo.inForce(db, STORE, day)) ?? (await storageAllowanceRepo.inForce(db, EARLIER, day));
const today = (): string => new Date().toISOString().slice(0, 10);

export const allowanceView = (a: StorageAllowance): StorageAllowanceView => ({
  id: a.id, allowanceBytes: Number(a.allowanceBytes), effectiveFrom: a.effectiveFrom.slice(0, 10), contractReference: a.contractReference,
  contractId: a.contractId, reason: a.reason, setBy: a.setBy, createdAt: a.createdAt,
});

export const requestView = (r: StorageQuoteRequest): StorageQuoteRequestView => ({
  id: r.id, requestedBy: r.requestedBy, requestedAt: r.requestedAt, usedBytes: Number(r.usedBytes),
  allowanceBytes: r.allowanceBytes === null ? null : Number(r.allowanceBytes), increaseBytes: Number(r.increaseBytes), note: r.note,
  status: r.status, staffNote: r.staffNote, handledAt: r.handledAt,
});

/** Usage as a share of the allowance, in whole percent, rounded down. */
export const percentOf = (usedBytes: number, allowanceBytes: number): number => Math.floor((usedBytes * 100) / allowanceBytes);

/** The organisation's standing, read in its own context. */
async function standing(db: Queryable): Promise<StorageStandingView & { inForce: StorageAllowance | undefined }> {
  const inForce = await allowanceInForce(db, today());
  const held = await storageMeasurementRepo.heldNow(db);
  const usage = held.measuredAt === null ? null
    : { usedBytes: held.total, measuredAt: held.measuredAt, byStore: held.byStore.map((s) => ({ store: s.store, usedBytes: s.bytes })) };
  const warnings = inForce === undefined ? [] : await storageAllowanceWarningRepo.forAllowance(db, inForce.id);
  // Without one staff recorded, a self-serve plan's storage is what is included (ENG-744).
  const plan = inForce === undefined ? await entitlementRepo.openPlanAllowances(db) : undefined;
  const planned = plan?.plan != null && plan.storageIncludedBytes > 0
    ? { allowanceBytes: plan.storageIncludedBytes, effectiveFrom: today(), contractReference: `${PLANS[plan.plan as PlanId].name} plan` } : null;
  const allowance = inForce === undefined ? planned
    : { allowanceBytes: Number(inForce.allowanceBytes), effectiveFrom: inForce.effectiveFrom.slice(0, 10), contractReference: inForce.contractReference };
  return {
    inForce,
    usage,
    allowance,
    percent: allowance === null || usage === null ? null : percentOf(usage.usedBytes, allowance.allowanceBytes),
    warnings: warnings.map((w) => ({ threshold: w.threshold as 80 | 100, measuredAt: w.measuredAt })),
    requests: (await storageQuoteRequestRepo.listForOrganisation(db, 50)).map(requestView),
  };
}

export function createStorageAllowances(deps: Pick<BillingDeps, 'databases'>) {
  const pool = deps.databases.pool('control');

  return {
    /** Staff: the committed allowance from the signed contract, audited; it takes effect on its date. */
    async set(ctx: Ctx, body: { allowanceBytes: number; effectiveFrom: string; contractReference: string; contractId?: string | undefined; reason: string })
      : Promise<StorageAllowanceView> {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      return inTransaction(pool, ctx.request, async (db) => {
        if (body.contractId !== undefined && await contractRepo.findById(db, body.contractId) === undefined) {
          throw new AppError('validation', 'no such contract for this organisation', { code: 'billing.contract_not_found' });
        }
        const row = await storageAllowanceRepo.insert(db, {
          id: uuidv7(), organisationId, store: STORE, allowanceBytes: String(body.allowanceBytes), effectiveFrom: body.effectiveFrom,
          contractReference: body.contractReference, contractId: body.contractId ?? null, reason: body.reason, setBy: operatorId,
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'storage_allowance_set', actor: SYSTEM,
          resource: { type: 'storage_allowance', id: row.id },
          detail: { operator_id: operatorId, allowance_bytes: body.allowanceBytes, effective_from: body.effectiveFrom, store: STORE },
        });
        return allowanceView(row);
      });
    },

    /** Staff: the allowance in force, every change, the usage and the requests. */
    async read(ctx: Ctx) {
      staffOf(ctx);
      return inTransaction(pool, ctx.request, async (db) => {
        const s = await standing(db);
        const { inForce, ...rest } = s;
        const history = [...await storageAllowanceRepo.history(db, STORE, 200), ...await storageAllowanceRepo.history(db, EARLIER, 200)]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200);
        return { ...rest, inForce: inForce === undefined ? null : allowanceView(inForce), history: history.map(allowanceView) };
      }, { readOnly: true });
    },

    /** Staff: a request answered (quoted; the customer's approval or decline, as staff record it). */
    async answer(ctx: Ctx, requestId: string, body: { status: 'quoted' | 'approved' | 'declined'; staffNote?: string | undefined }): Promise<StorageQuoteRequestView> {
      const operatorId = staffOf(ctx);
      return inTransaction(pool, ctx.request, async (db) => {
        const found = await storageQuoteRequestRepo.findById(db, requestId);
        if (found === undefined) throw new AppError('not_found', 'no such storage request', { code: 'billing.storage_request_not_found' });
        if (found.status === 'approved' || found.status === 'declined') {
          throw new AppError('conflict', 'that request has been answered', { code: 'billing.storage_request_closed' });
        }
        const row = (await storageQuoteRequestRepo.update(db, requestId, {
          status: body.status, staffNote: body.staffNote ?? found.staffNote, handledBy: operatorId, handledAt: new Date().toISOString(),
        }))!;
        await recordEvent(db, {
          organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'storage_quote_answered', actor: SYSTEM,
          resource: { type: 'storage_quote_request', id: row.id }, detail: { operator_id: operatorId, status: body.status },
        });
        return requestView(row);
      });
    },

    /**
     * Staff: requests still to answer, across organisations, oldest first. In no organisation's context, so it carries no
     * member of staff: only the admin portal may call it (its contract), for staff who may read contracts (its route).
     */
    async listOpen(_ctx: Ctx) {
      const ids = await inTransaction(pool, {}, (db) => storageQuoteRequestRepo.openAcross(db, 200), { readOnly: true });
      const out: (StorageQuoteRequestView & { organisationId: string })[] = [];
      for (const { organisationId, id } of ids) {
        const row = await inTransaction(pool, { organisationId }, (db) => storageQuoteRequestRepo.findById(db, id), { readOnly: true });
        if (row !== undefined) out.push({ ...requestView(row), organisationId });
      }
      return { requests: out };
    },

    /** The customer: usage against the allowance, the thresholds reached, and their requests. */
    async standing(ctx: Ctx): Promise<StorageStandingView> {
      return inTransaction(pool, ctx.request, async (db) => {
        const { inForce: _inForce, ...view } = await standing(db);
        return view;
      }, { readOnly: true });
    },

    /** The customer: more storage asked for, as a quote, with the usage and allowance as they stand. Nothing is charged. */
    async request(ctx: Ctx, body: { increaseBytes: number; note?: string | undefined }): Promise<StorageQuoteRequestView> {
      const membershipId = ctx.request.membershipId;
      if (membershipId === undefined) throw new AppError('forbidden', 'a person asks for more storage', { code: 'billing.person_required' });
      const organisationId = ctx.request.organisationId!;
      return inTransaction(pool, ctx.request, async (db) => {
        const now = await standing(db);
        const row = await storageQuoteRequestRepo.insert(db, {
          id: uuidv7(), organisationId, store: STORE, requestedBy: membershipId, usedBytes: String(now.usage?.usedBytes ?? 0),
          allowanceBytes: now.allowance === null ? null : String(now.allowance.allowanceBytes), increaseBytes: String(body.increaseBytes),
          note: body.note === undefined || body.note === '' ? null : body.note,
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'storage_quote_requested', actor: { kind: 'membership', membershipId },
          resource: { type: 'storage_quote_request', id: row.id }, detail: { increase_bytes: body.increaseBytes, store: STORE },
        });
        return requestView(row);
      });
    },
  };
}

export type StorageAllowances = ReturnType<typeof createStorageAllowances>;
