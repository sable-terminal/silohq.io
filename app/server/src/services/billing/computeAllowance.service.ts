// Data Silo compute allowances (ENG-692; Tommy, 22 December 2026, D-16; contracts/billing/computeAllowance.contract.ts).
// Compute is priced apart from storage (decision 1, 20 December 2026), and Silo can't carry compute it hasn't been paid
// for, so the allowance is a cap:
//
// - What is counted: the time Silo spends running each statement and load in the organisation's Data Silo, from when it
//   starts in the engine to when it ends, as Silo records it (billing.compute_usage, written by metering). A materialised
//   view's refresh is the engine's own and is not counted.
// - Silo staff record the allowance from the signed contract, with the period it is counted over: a calendar month, or a
//   year from the day it takes effect. Each change is a new row; the one in force is the latest to have taken effect.
// - Without one, a self-serve plan's compute applies, a calendar month at a time (ENG-744); and without a plan, the cell's
//   starting allowance (DATA_SILO_STARTING_COMPUTE_SECONDS), counted from the first statement and never renewed.
// - Admins (billing.view) are told at 80% and 100%. At 100% new statements and loads are refused until the allowance is
//   raised (mustHaveCompute); what is already running finishes. Exports are never refused (ENG-703).
// - "Add more compute" (billing.manage) asks Silo for a quote; nothing is charged automatically.

import type {
  ComputeAllowanceView, ComputePeriodView, ComputeQuoteRequestView, ComputeStandingView,
} from '../../contracts/billing/computeAllowance.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { ComputeAllowance, ComputeQuoteRequest } from '../../models/billing/index.model.ts';
import {
  computeAllowanceRepo, computeAllowanceWarningRepo, computeQuoteRequestRepo, computeUsageRepo, contractRepo, entitlementRepo,
} from '../../repos/billing/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { staffOf } from './contracts.service.ts';
import { recordEvent, SYSTEM, type BillingDeps } from './deps.service.ts';

type Ctx = Pick<HandlerContext, 'request' | 'correlationId'>;

/** The starting allowance's period: from the beginning, never renewed. */
export const STARTING_PERIOD_START = '1970-01-01T00:00:00.000Z';

/** The shares of the allowance its admins are told of. */
export const COMPUTE_THRESHOLDS = [80, 100] as const;

/** The period an allowance is counted over at a moment, and how much it allows. */
export interface ComputePeriod {
  /** The allowance in force; null for the starting allowance. */
  allowanceId: string | null;
  allowanceSeconds: number;
  kind: 'month' | 'year' | 'starting';
  start: string;
  /** When it starts again; null for the starting allowance, which never does. */
  end: string | null;
}

const midnight = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));

/**
 * The period an allowance is counted over at a moment: staff's, or with none a plan's month (ENG-744), or with neither the
 * starting allowance.
 */
export function periodOf(allowance: Pick<ComputeAllowance, 'id' | 'allowanceSeconds' | 'period' | 'effectiveFrom'> | undefined,
  startingSeconds: number, now: Date, planSeconds: number | null = null): ComputePeriod {
  if (allowance === undefined && planSeconds !== null) {
    const start = midnight(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const end = midnight(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    return { allowanceId: null, allowanceSeconds: planSeconds, kind: 'month', start: start.toISOString(), end: end.toISOString() };
  }
  if (allowance === undefined) {
    return { allowanceId: null, allowanceSeconds: startingSeconds, kind: 'starting', start: STARTING_PERIOD_START, end: null };
  }
  const allowanceSeconds = Number(allowance.allowanceSeconds);
  if (allowance.period === 'month') {
    const start = midnight(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const end = midnight(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    return { allowanceId: allowance.id, allowanceSeconds, kind: 'month', start: start.toISOString(), end: end.toISOString() };
  }
  // A contract year: from the day the allowance took effect, each anniversary starting the next.
  const from = new Date(`${allowance.effectiveFrom.slice(0, 10)}T00:00:00.000Z`);
  const anniversary = (years: number): Date => midnight(from.getUTCFullYear() + years, from.getUTCMonth(), from.getUTCDate());
  let years = Math.max(0, now.getUTCFullYear() - from.getUTCFullYear());
  if (anniversary(years) > now && years > 0) years -= 1;
  return { allowanceId: allowance.id, allowanceSeconds, kind: 'year', start: anniversary(years).toISOString(), end: anniversary(years + 1).toISOString() };
}

/** Usage as a share of the allowance, in whole percent, rounded down. */
export const percentOf = (usedMs: number, allowanceSeconds: number): number => Math.floor((usedMs * 100) / (allowanceSeconds * 1000));

/** The thresholds a usage reaches against an allowance. */
export const thresholdsReached = (usedMs: number, allowanceSeconds: number): number[] =>
  COMPUTE_THRESHOLDS.filter((t) => usedMs * 100 >= allowanceSeconds * 1000 * t);

export interface ComputeStanding {
  inForce: ComputeAllowance | undefined;
  period: ComputePeriod;
  usedMs: number;
  /** The allowance is used: new statements and loads are refused. */
  usedUp: boolean;
}

/** Where the organisation's compute stands now, read in its own context. */
export async function computeStanding(db: Queryable, startingSeconds: number, now: Date = new Date()): Promise<ComputeStanding> {
  const inForce = await computeAllowanceRepo.inForce(db, now.toISOString().slice(0, 10));
  const plan = inForce === undefined ? await entitlementRepo.openPlanAllowances(db) : undefined;
  const period = periodOf(inForce, startingSeconds, now, plan?.computeSecondsPeriod ?? null);
  const usedMs = await computeUsageRepo.elapsedSince(db, period.start);
  return { inForce, period, usedMs, usedUp: usedMs >= period.allowanceSeconds * 1000 };
}

/** A length of time in words: seconds under two minutes, minutes under two hours, then hours (to a tenth under ten). */
export function durationWords(seconds: number): string {
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (seconds < 120) return unit(Math.round(seconds), 'second');
  if (seconds < 7_200) return unit(Math.round(seconds / 60), 'minute');
  const h = seconds / 3_600;
  return unit(h >= 10 ? Math.round(h) : Math.round(h * 10) / 10, 'hour');
}

const periodWords = (period: ComputePeriod): string =>
  period.kind === 'month' ? 'for this month' : period.kind === 'year' ? 'for this contract year' : 'included before your contract\'s allowance is recorded';

/**
 * Refuses new Data Silo work once the organisation's compute allowance is used (D-16). Statements, loads and scheduled
 * SQL call it before they start; exports never do.
 */
export async function mustHaveCompute(db: Queryable, startingSeconds: number, now: Date = new Date()): Promise<void> {
  const s = await computeStanding(db, startingSeconds, now);
  if (!s.usedUp) return;
  const used = durationWords(Math.floor(s.usedMs / 1000));
  throw new AppError('bounds',
    `Your organisation has used its Data Silo compute ${periodWords(s.period)} (${used} of ${durationWords(s.period.allowanceSeconds)}). `
    + 'New statements and loads start again when Silo raises your allowance: an admin can ask for more in Settings, Billing. '
    + 'You can still export your data.',
    { code: 'data_silo.compute_used', details: { period: s.period.kind, used_seconds: Math.floor(s.usedMs / 1000), allowance_seconds: s.period.allowanceSeconds } });
}

export const allowanceView = (a: ComputeAllowance): ComputeAllowanceView => ({
  id: a.id, allowanceSeconds: Number(a.allowanceSeconds), period: a.period, effectiveFrom: a.effectiveFrom.slice(0, 10),
  contractReference: a.contractReference, contractId: a.contractId, reason: a.reason, setBy: a.setBy, createdAt: a.createdAt,
});

export const requestView = (r: ComputeQuoteRequest): ComputeQuoteRequestView => ({
  id: r.id, requestedBy: r.requestedBy, requestedAt: r.requestedAt, usedSeconds: Number(r.usedSeconds),
  allowanceSeconds: r.allowanceSeconds === null ? null : Number(r.allowanceSeconds), increaseSeconds: Number(r.increaseSeconds), note: r.note,
  status: r.status, staffNote: r.staffNote, handledAt: r.handledAt,
});

const periodView = (p: ComputePeriod): ComputePeriodView => ({ kind: p.kind, allowanceSeconds: p.allowanceSeconds, start: p.start, end: p.end });

async function standingView(db: Queryable, organisationId: string, startingSeconds: number)
  : Promise<ComputeStandingView & { inForce: ComputeAllowance | undefined }> {
  const s = await computeStanding(db, startingSeconds);
  const warnings = await computeAllowanceWarningRepo.forPeriod(db, s.period.allowanceId, s.period.start);
  const project = await warehouseProjectRepo.findByOrganisationId(db, organisationId);
  return {
    inForce: s.inForce,
    dataSilo: project?.dataSiloDatabase != null,
    period: periodView(s.period),
    allowance: s.inForce === undefined ? null
      : { allowanceSeconds: Number(s.inForce.allowanceSeconds), period: s.inForce.period, effectiveFrom: s.inForce.effectiveFrom.slice(0, 10), contractReference: s.inForce.contractReference },
    usedSeconds: Math.floor(s.usedMs / 1000),
    percent: percentOf(s.usedMs, s.period.allowanceSeconds),
    usedUp: s.usedUp,
    warnings: warnings.map((w) => ({ threshold: w.threshold as 80 | 100, reachedAt: w.reachedAt })),
    requests: (await computeQuoteRequestRepo.listForOrganisation(db, 50)).map(requestView),
  };
}

export function createComputeAllowances(deps: Pick<BillingDeps, 'databases' | 'config'>) {
  const pool = deps.databases.pool('control');
  const starting = deps.config.warehouse.dataSiloStartingComputeSeconds;

  return {
    /** Staff: the committed allowance from the signed contract, audited; it takes effect on its date. */
    async set(ctx: Ctx, body: {
      allowanceSeconds: number; period: 'month' | 'year'; effectiveFrom: string; contractReference: string; contractId?: string | undefined; reason: string;
    }): Promise<ComputeAllowanceView> {
      const operatorId = staffOf(ctx);
      const organisationId = ctx.request.organisationId!;
      return inTransaction(pool, ctx.request, async (db) => {
        if (body.contractId !== undefined && await contractRepo.findById(db, body.contractId) === undefined) {
          throw new AppError('validation', 'no such contract for this organisation', { code: 'billing.contract_not_found' });
        }
        const row = await computeAllowanceRepo.insert(db, {
          id: uuidv7(), organisationId, allowanceSeconds: String(body.allowanceSeconds), period: body.period, effectiveFrom: body.effectiveFrom,
          contractReference: body.contractReference, contractId: body.contractId ?? null, reason: body.reason, setBy: operatorId,
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'compute_allowance_set', actor: SYSTEM,
          resource: { type: 'compute_allowance', id: row.id },
          detail: { operator_id: operatorId, allowance_seconds: body.allowanceSeconds, period: body.period, effective_from: body.effectiveFrom },
        });
        return allowanceView(row);
      });
    },

    /** Staff: the allowance in force, every change, the usage and the requests. */
    async read(ctx: Ctx) {
      staffOf(ctx);
      return inTransaction(pool, ctx.request, async (db) => {
        const { inForce, ...rest } = await standingView(db, ctx.request.organisationId!, starting);
        return { ...rest, inForce: inForce === undefined ? null : allowanceView(inForce), history: (await computeAllowanceRepo.history(db, 200)).map(allowanceView) };
      }, { readOnly: true });
    },

    /** Staff: a request answered (quoted; the customer's approval or decline, as staff record it). */
    async answer(ctx: Ctx, requestId: string, body: { status: 'quoted' | 'approved' | 'declined'; staffNote?: string | undefined }): Promise<ComputeQuoteRequestView> {
      const operatorId = staffOf(ctx);
      return inTransaction(pool, ctx.request, async (db) => {
        const found = await computeQuoteRequestRepo.findById(db, requestId);
        if (found === undefined) throw new AppError('not_found', 'no such compute request', { code: 'billing.compute_request_not_found' });
        if (found.status === 'approved' || found.status === 'declined') {
          throw new AppError('conflict', 'that request has been answered', { code: 'billing.compute_request_closed' });
        }
        const row = (await computeQuoteRequestRepo.update(db, requestId, {
          status: body.status, staffNote: body.staffNote ?? found.staffNote, handledBy: operatorId, handledAt: new Date().toISOString(),
        }))!;
        await recordEvent(db, {
          organisationId: row.organisationId, correlationId: ctx.correlationId, event: 'compute_quote_answered', actor: SYSTEM,
          resource: { type: 'compute_quote_request', id: row.id }, detail: { operator_id: operatorId, status: body.status },
        });
        return requestView(row);
      });
    },

    /**
     * Staff: requests still to answer, across organisations, oldest first. In no organisation's context, so it carries no
     * member of staff: only the admin portal may call it (its contract), for staff who may read contracts (its route).
     */
    async listOpen(_ctx: Ctx) {
      const ids = await inTransaction(pool, {}, (db) => computeQuoteRequestRepo.openAcross(db, 200), { readOnly: true });
      const out: (ComputeQuoteRequestView & { organisationId: string })[] = [];
      for (const { organisationId, id } of ids) {
        const row = await inTransaction(pool, { organisationId }, (db) => computeQuoteRequestRepo.findById(db, id), { readOnly: true });
        if (row !== undefined) out.push({ ...requestView(row), organisationId });
      }
      return { requests: out };
    },

    /** The customer: usage against the allowance, the thresholds reached, and their requests. */
    async standing(ctx: Ctx): Promise<ComputeStandingView> {
      return inTransaction(pool, ctx.request, async (db) => {
        const { inForce: _inForce, ...view } = await standingView(db, ctx.request.organisationId!, starting);
        return view;
      }, { readOnly: true });
    },

    /** The customer: more compute asked for, as a quote, with the usage and allowance as they stand. Nothing is charged. */
    async request(ctx: Ctx, body: { increaseSeconds: number; note?: string | undefined }): Promise<ComputeQuoteRequestView> {
      const membershipId = ctx.request.membershipId;
      if (membershipId === undefined) throw new AppError('forbidden', 'a person asks for more compute', { code: 'billing.person_required' });
      const organisationId = ctx.request.organisationId!;
      return inTransaction(pool, ctx.request, async (db) => {
        const now = await computeStanding(db, starting);
        const row = await computeQuoteRequestRepo.insert(db, {
          id: uuidv7(), organisationId, requestedBy: membershipId, usedSeconds: String(Math.floor(now.usedMs / 1000)),
          allowanceSeconds: now.inForce === undefined ? null : String(now.inForce.allowanceSeconds), increaseSeconds: String(body.increaseSeconds),
          note: body.note === undefined || body.note === '' ? null : body.note,
        });
        await recordEvent(db, {
          organisationId, correlationId: ctx.correlationId, event: 'compute_quote_requested', actor: { kind: 'membership', membershipId },
          resource: { type: 'compute_quote_request', id: row.id }, detail: { increase_seconds: body.increaseSeconds },
        });
        return requestView(row);
      });
    },
  };
}

export type ComputeAllowances = ReturnType<typeof createComputeAllowances>;
