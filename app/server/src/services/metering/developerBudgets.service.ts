// Developer Mode's credit budgets (ENG-725, ENG-734; docs/siloDeveloperMode.doc.md 2.6), at metering's charge.
//
// Work done through a credential or a signed-in tool is charged as the person's, as any of their work is. Where the
// charge's session is a developer session (iam.developer_session_controls), what it charges also counts against the
// organisation's budgets for the period (a day, or the billing month, in the organisation's calendar): one for the
// credential or sign-in, one for the person (all their credentials and sign-ins together). Tokens and simulations each
// have their own budgets (D-29). The counts are rows locked in the charge's transaction, so racing charges count one after
// the other and a hard limit holds.
//
// - At 80% and 100%, recorded once per budget, subject, period and threshold (billing.developer_budget_warnings), the
//   holders of developer.manage are told, and so is the credential's or sign-in's owner (D-30): in the product and by
//   email, and it is audited (developer_budget_reached).
// - At 100% with the organisation's choice refuse, a charge that would go past the budget is refused
//   (metering.developer_budget_reached) and nothing is charged; the 100% warning is recorded then if it was not already.
// - Every charge in a developer session names its credential or grant in the ledger.

import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import { developerBudgetUsageRepo, developerBudgetWarningRepo } from '../../repos/billing/index.repo.ts';
import { roleAssignmentRepo } from '../../repos/iam/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { BillingCalendar } from '../../repos/billing/tokenAllowance.repo.ts';
import { recordEvent, type MeteringDeps } from './deps.service.ts';

const THRESHOLDS = [80, 100] as const;

type SubjectKind = 'credential' | 'grant' | 'person';
export type BudgetPool = 'tokens' | 'simulations';

/** A simulation charge's units: ten-thousandths (numeric(12,4) charges). */
const UNITS = 10_000n;

interface Subject {
  kind: SubjectKind;
  id: string;
  /** Each pool's budget for the period, in its own units (tokens, whole simulations); null for none. */
  budget: Record<BudgetPool, number | null>;
}

/** A charge's developer session, and what its organisation's budgets say of it. */
export interface DeveloperCharge {
  membershipId: string;
  credentialId: string | null;
  grantId: string | null;
  periodStart: string;
  period: 'day' | 'period';
  action: 'alert' | 'refuse';
  subjects: Subject[];
}

/** The charge's developer session and its budgets, or undefined when the charge is not made in one. */
export async function developerChargeOf(db: Queryable, ctx: HandlerContext, calendar: BillingCalendar): Promise<DeveloperCharge | undefined> {
  const sessionId = ctx.request.sessionId;
  if (sessionId === undefined) return undefined;
  const controls = await developerBudgetUsageRepo.sessionControls(db, sessionId);
  if (controls === undefined) return undefined;
  const ownBudget = { tokens: controls.budgetTokensCredential, simulations: controls.budgetSimulationsCredential };
  const own: Subject = controls.credentialId !== null
    ? { kind: 'credential', id: controls.credentialId, budget: ownBudget }
    : { kind: 'grant', id: controls.grantId!, budget: ownBudget };
  return {
    membershipId: controls.membershipId, credentialId: controls.credentialId, grantId: controls.grantId,
    periodStart: controls.budgetPeriod === 'day' ? calendar.today : `${calendar.today.slice(0, 7)}-01`,
    period: controls.budgetPeriod, action: controls.budgetAction,
    subjects: [own, { kind: 'person', id: controls.membershipId, budget: { tokens: controls.budgetTokensPerson, simulations: controls.budgetSimulationsPerson } }],
  };
}

const WHOSE: Record<SubjectKind, string> = { credential: 'this credential\'s', grant: 'this sign-in\'s', person: 'your' };

/** A charge's weight in its pool's units: tokens whole, simulations in ten-thousandths. */
const unitsOf = (pool: BudgetPool, weight: string): bigint => BigInt(Math.round(Number(weight) * (pool === 'tokens' ? 1 : 10_000)));
const budgetUnits = (pool: BudgetPool, budget: number): bigint => BigInt(budget) * (pool === 'tokens' ? 1n : UNITS);
/** Units as the pool counts them, for messages, audit and the warning: tokens, or simulations to four places. */
const shown = (pool: BudgetPool, units: bigint): string => (pool === 'tokens' ? units.toString() : String(Number(units) / 10_000));

/**
 * Before the charge is applied, in its transaction: each subject's count locked, and the charge refused if it would take
 * its pool's budget past 100% where the organisation refuses.
 */
export async function holdBudgets(db: Queryable, organisationId: string, charge: DeveloperCharge, pool: BudgetPool, weight: string): Promise<void> {
  const adding = unitsOf(pool, weight);
  for (const subject of charge.subjects) {
    const counts = await developerBudgetUsageRepo.lock(db, { organisationId, subjectKind: subject.kind, subjectId: subject.id, periodStart: charge.periodStart });
    const used = pool === 'tokens' ? BigInt(counts.tokens) : counts.simulationUnits;
    const budget = subject.budget[pool];
    if (charge.action === 'refuse' && budget !== null && used + adding > budgetUnits(pool, budget)) {
      throw new AppError('bounds', `${WHOSE[subject.kind]} Developer Mode budget of ${budget} ${pool} ${charge.period === 'day' ? 'today' : 'this month'} `
        + `would be passed (${shown(pool, used)} used). It resets ${charge.period === 'day' ? 'tomorrow' : 'next month'}, or an admin can raise it in Settings, Developer Mode.`, {
        code: 'metering.developer_budget_reached', retryable: false,
        details: { bound: 'developer_budget', pool, weight, subject: subject.kind, subjectId: subject.id, limit: budget, used: Number(shown(pool, used)),
          periodStart: charge.periodStart, membershipId: charge.membershipId },
      });
    }
  }
}

/** After the charge is applied, in its transaction: each count raised, and each threshold newly reached recorded and audited. */
export async function countBudgets(db: Queryable, organisationId: string, charge: DeveloperCharge, pool: BudgetPool, weight: string,
  correlationId: string): Promise<boolean> {
  let reached = false;
  for (const subject of charge.subjects) {
    const key = { organisationId, subjectKind: subject.kind, subjectId: subject.id, periodStart: charge.periodStart };
    const total = pool === 'tokens'
      ? BigInt(await developerBudgetUsageRepo.add(db, key, Number(weight)))
      : await developerBudgetUsageRepo.addSimulations(db, key, weight);
    const budget = subject.budget[pool];
    if (budget === null) continue;
    for (const threshold of THRESHOLDS) {
      if (total * 100n < budgetUnits(pool, budget) * BigInt(threshold)) continue;
      const warning = { pool, budget, threshold, used: shown(pool, total) };
      if (await recordWarning(db, organisationId, charge.membershipId, charge.periodStart, charge.action, subject, warning, correlationId)) reached = true;
    }
  }
  return reached;
}

async function recordWarning(db: Queryable, organisationId: string, membershipId: string, periodStart: string, action: 'alert' | 'refuse',
  subject: { kind: SubjectKind; id: string }, warning: { pool: BudgetPool; budget: number; threshold: number; used: string }, correlationId: string): Promise<boolean> {
  const { pool, budget, threshold, used } = warning;
  const recorded = await developerBudgetWarningRepo.recordOnce(db, {
    id: uuidv7(), organisationId, subjectKind: subject.kind, subjectId: subject.id, membershipId, periodStart, threshold, pool,
    used, budget: String(budget), action, reachedAt: new Date().toISOString(),
  });
  if (recorded) {
    await recordEvent(db, {
      organisationId, correlationId, event: 'developer_budget_reached', actor: { kind: 'service', service: 'metering' }, subjectMembershipId: membershipId,
      resource: subject.kind === 'person' ? null : { type: subject.kind === 'credential' ? 'developer_credential' : 'oauth_grant', id: subject.id },
      detail: { threshold, pool, subject: subject.kind, used, budget, period_start: periodStart, action },
    });
  }
  return recorded;
}

/** A refused charge's budget, recorded as reached (its transaction was rolled back) and told. */
export async function afterBudgetRefusal(deps: MeteringDeps, ctx: HandlerContext, error: unknown): Promise<void> {
  if (!isAppError(error) || error.code !== 'metering.developer_budget_reached') return;
  const organisationId = ctx.request.organisationId!;
  const d = error.details;
  try {
    const warning = { pool: d['pool'] as BudgetPool, budget: Number(d['limit']), threshold: 100, used: String(d['used']) };
    const recorded = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordWarning(db, organisationId, String(d['membershipId']),
      String(d['periodStart']), 'refuse', { kind: d['subject'] as SubjectKind, id: String(d['subjectId']) }, warning, ctx.correlationId));
    if (recorded) await tellPeople(deps, organisationId, ctx.correlationId);
  } catch (cause) {
    deps.logger.failure('a Developer Mode budget refusal was not recorded', cause, { event: 'metering.developer_budget_failed' });
  }
}

/**
 * Each threshold reached that has not been told yet, told once to each holder of developer.manage (developer_budget_reached,
 * leading to Settings, Developer Mode) and to the credential's or sign-in's owner (developer_budget_yours, leading to their
 * usage). An owner who manages Developer Mode is told as one of those who manage it (D-30).
 */
export async function tellPeople(deps: MeteringDeps, organisationId: string, correlationId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  try {
    const { unsent, managers } = await inTransaction(pool, { organisationId }, async (db) => ({
      unsent: await developerBudgetWarningRepo.unsent(db), managers: await roleAssignmentRepo.holdersOf(db, 'developer.manage'),
    }), { readOnly: true });
    for (const warning of unsent) {
      const recipients = [
        ...managers.map((recipientMembershipId) => ({ recipientMembershipId, kind: 'developer_budget_reached' as const })),
        ...(managers.includes(warning.membershipId) ? [] : [{ recipientMembershipId: warning.membershipId, kind: 'developer_budget_yours' as const }]),
      ];
      for (const { recipientMembershipId, kind } of recipients) {
        await deps.services.call(raiseNotification, {
          body: { recipientMembershipId, kind, source: { developerBudgetWarningId: warning.id }, channels: ['in_app', 'email'] },
        }, { request: { organisationId }, correlationId });
      }
      await inTransaction(pool, { organisationId }, (db) => developerBudgetWarningRepo.update(db, warning.id, { notifiedAt: new Date().toISOString() }));
    }
  } catch (cause) {
    // The warning stands; the next charge that reaches a threshold tells again.
    deps.logger.failure('those told of a Developer Mode budget were not told', cause, { event: 'metering.developer_budget_notice_failed' });
  }
}
