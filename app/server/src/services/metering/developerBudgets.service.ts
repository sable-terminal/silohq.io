// Developer Mode's credit budgets (ENG-725, docs/siloDeveloperMode.doc.md 2.6), at metering's charge.
//
// Work done through a credential or a signed-in tool is charged as the person's, as any of their work is. Where the
// charge's session is a developer session (iam.developer_session_controls), its tokens also count against the
// organisation's budgets for the period (a day, or the billing month, in the organisation's calendar): one for the
// credential or sign-in, one for the person (all their credentials and sign-ins together). The counts are rows locked in
// the charge's transaction, so racing charges count one after the other and a hard limit holds.
//
// - At 80% and 100%, recorded once per subject, period and threshold (billing.developer_budget_warnings), the holders of
//   developer.manage are told, in the product and by email (D-30), and it is audited (developer_budget_reached).
// - At 100% with the organisation's choice refuse, a charge that would go past the budget is refused
//   (metering.developer_budget_reached) and nothing is charged; the 100% warning is recorded then if it was not already.
// - Tokens only (D-29): simulations are not budgeted, but every charge in a developer session names its credential or
//   grant in the ledger.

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

interface Subject {
  kind: SubjectKind;
  id: string;
  budget: number | null;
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
  const own: Subject = controls.credentialId !== null
    ? { kind: 'credential', id: controls.credentialId, budget: controls.budgetTokensCredential }
    : { kind: 'grant', id: controls.grantId!, budget: controls.budgetTokensCredential };
  return {
    membershipId: controls.membershipId, credentialId: controls.credentialId, grantId: controls.grantId,
    periodStart: controls.budgetPeriod === 'day' ? calendar.today : `${calendar.today.slice(0, 7)}-01`,
    period: controls.budgetPeriod, action: controls.budgetAction,
    subjects: [own, { kind: 'person', id: controls.membershipId, budget: controls.budgetTokensPerson }],
  };
}

const WHOSE: Record<SubjectKind, string> = { credential: 'this credential\'s', grant: 'this sign-in\'s', person: 'your' };

/**
 * Before the charge is applied, in its transaction: each subject's count locked, and the charge refused if it would take a
 * budget past 100% where the organisation refuses. Returns the counts as they were.
 */
export async function holdBudgets(db: Queryable, organisationId: string, charge: DeveloperCharge, tokens: number): Promise<Map<SubjectKind, number>> {
  const used = new Map<SubjectKind, number>();
  for (const subject of charge.subjects) {
    const count = await developerBudgetUsageRepo.lock(db, { organisationId, subjectKind: subject.kind, subjectId: subject.id, periodStart: charge.periodStart });
    used.set(subject.kind, count);
    if (charge.action === 'refuse' && subject.budget !== null && count + tokens > subject.budget) {
      throw new AppError('bounds', `${WHOSE[subject.kind]} Developer Mode budget of ${subject.budget} tokens ${charge.period === 'day' ? 'today' : 'this month'} `
        + `would be passed (${count} used). It resets ${charge.period === 'day' ? 'tomorrow' : 'next month'}, or an admin can raise it in Settings, Developer Mode.`, {
        code: 'metering.developer_budget_reached', retryable: false,
        details: { bound: 'developer_budget', pool: 'tokens', weight: String(tokens), subject: subject.kind, subjectId: subject.id, limit: subject.budget, used: count,
          periodStart: charge.periodStart, membershipId: charge.membershipId },
      });
    }
  }
  return used;
}

/** After the charge is applied, in its transaction: each count raised, and each threshold newly reached recorded and audited. */
export async function countBudgets(db: Queryable, organisationId: string, charge: DeveloperCharge, tokens: number, correlationId: string): Promise<boolean> {
  let reached = false;
  for (const subject of charge.subjects) {
    const total = await developerBudgetUsageRepo.add(db, { organisationId, subjectKind: subject.kind, subjectId: subject.id, periodStart: charge.periodStart }, tokens);
    if (subject.budget === null) continue;
    for (const threshold of THRESHOLDS) {
      if (total * 100 < subject.budget * threshold) continue;
      if (await recordWarning(db, organisationId, charge.membershipId, charge.periodStart, charge.action, subject, threshold, total, correlationId)) reached = true;
    }
  }
  return reached;
}

async function recordWarning(db: Queryable, organisationId: string, membershipId: string, periodStart: string, action: 'alert' | 'refuse',
  subject: Subject, threshold: number, used: number, correlationId: string): Promise<boolean> {
  const recorded = await developerBudgetWarningRepo.recordOnce(db, {
    id: uuidv7(), organisationId, subjectKind: subject.kind, subjectId: subject.id, membershipId, periodStart, threshold,
    usedTokens: String(used), budgetTokens: String(subject.budget!), action, reachedAt: new Date().toISOString(),
  });
  if (recorded) {
    await recordEvent(db, {
      organisationId, correlationId, event: 'developer_budget_reached', actor: { kind: 'service', service: 'metering' }, subjectMembershipId: membershipId,
      resource: subject.kind === 'person' ? null : { type: subject.kind === 'credential' ? 'developer_credential' : 'oauth_grant', id: subject.id },
      detail: { threshold, subject: subject.kind, used_tokens: used, budget_tokens: subject.budget!, period_start: periodStart, action },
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
    const recorded = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordWarning(db, organisationId, String(d['membershipId']),
      String(d['periodStart']), 'refuse', { kind: d['subject'] as SubjectKind, id: String(d['subjectId']), budget: Number(d['limit']) }, 100, Number(d['used']),
      ctx.correlationId));
    if (recorded) await tellManagers(deps, organisationId, ctx.correlationId);
  } catch (cause) {
    deps.logger.failure('a Developer Mode budget refusal was not recorded', cause, { event: 'metering.developer_budget_failed' });
  }
}

/** The holders of developer.manage told of each threshold reached that they have not been told of yet. */
export async function tellManagers(deps: MeteringDeps, organisationId: string, correlationId: string): Promise<void> {
  const pool = deps.databases.pool('control');
  try {
    const { unsent, managers } = await inTransaction(pool, { organisationId }, async (db) => ({
      unsent: await developerBudgetWarningRepo.unsent(db), managers: await roleAssignmentRepo.holdersOf(db, 'developer.manage'),
    }), { readOnly: true });
    for (const warning of unsent) {
      for (const recipientMembershipId of managers) {
        await deps.services.call(raiseNotification, {
          body: { recipientMembershipId, kind: 'developer_budget_reached', source: { developerBudgetWarningId: warning.id }, channels: ['in_app', 'email'] },
        }, { request: { organisationId }, correlationId });
      }
      await inTransaction(pool, { organisationId }, (db) => developerBudgetWarningRepo.update(db, warning.id, { notifiedAt: new Date().toISOString() }));
    }
  } catch (cause) {
    // The warning stands; the next charge that reaches a threshold tells again.
    deps.logger.failure('the holders of developer.manage were not told of a budget', cause, { event: 'metering.developer_budget_notice_failed' });
  }
}
