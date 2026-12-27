// The AI engineer's organisation settings (ENG-763, 26 Dec 2026): its monthly limit, regulatory review and the
// compliance officer; the kind a new engagement takes, which follows the deployment and these settings and is never
// chosen; and the review that sends every regulatory requirement to the compliance officer.
//
// The kind: sovereign on a sovereign cell (its kind or its build), where the cell's model routes already keep every
// call to the models it allows; otherwise regulated where the organisation has regulatory review on; otherwise
// enterprise where its entitlement is a contract; otherwise standard. An organisation on a shared cell is never
// sovereign. The monthly limit is in pounds at the top-up price; metering refuses a charge past it (charge.service.ts)
// and the orchestrator pauses at it. Regulatory review: a regulatory requirement of what the AI engineer builds goes
// to the compliance officer, who alone confirms, changes, withdraws or waives it (useCases.service.ts), and is told.

import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { monthStart, poundsForTokens, tokensForPounds } from '../../contracts/billing/autoTopup.contract.ts';
import type { ENGAGEMENT_CLASSES } from '../../contracts/fde-orchestrator/engagement.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { FdeRequirement, FdeUseCase } from '../../models/fde/index.model.ts';
import { entitlementRepo, tokenTransactionRepo } from '../../repos/billing/index.repo.ts';
import {
  aiEngineerSettingRepo, fdeEngagementRepo, fdeEscalationRepo, fdeRequirementRepo, fdeRequirementVersionRepo, fdeUseCaseRepo,
} from '../../repos/fde/index.repo.ts';
import { membershipRepo, roleAssignmentRepo } from '../../repos/iam/index.repo.ts';
import { outboxRepo } from '../../repos/platform/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { nowOf, recordEvent, type Context, type FdeDeps } from './deps.service.ts';

type Kind = (typeof ENGAGEMENT_CLASSES)[number];

export interface Settings { monthlyLimit: string; regulatoryReview: boolean; complianceOfficerMembershipId: string | null }

/** What an organisation with no row of its own has. */
export const DEFAULT_SETTINGS: Settings = { monthlyLimit: '500.00', regulatoryReview: false, complianceOfficerMembershipId: null };

export async function settingsOf(db: Queryable, organisationId: string): Promise<Settings> {
  const row = await aiEngineerSettingRepo.findByOrganisationId(db, organisationId);
  return row === undefined ? DEFAULT_SETTINGS
    : { monthlyLimit: row.monthlyLimit, regulatoryReview: row.regulatoryReview, complianceOfficerMembershipId: row.complianceOfficerMembershipId };
}

export interface MonthUse { limit: string; spent: string; reached: boolean; from: string }

/** This calendar month's AI engineer charges against the organisation's limit, in pounds at the top-up price. */
export async function monthUseOf(db: Queryable, organisationId: string, at: Date): Promise<MonthUse> {
  const settings = await settingsOf(db, organisationId);
  const from = monthStart(at);
  const used = await tokenTransactionRepo.engagementTokensSince(db, organisationId, from);
  return {
    limit: Number(settings.monthlyLimit).toFixed(2), spent: poundsForTokens(used), from,
    reached: used >= tokensForPounds(Number(settings.monthlyLimit)),
  };
}

/** The kind a new engagement takes now, and what decided it. */
export async function kindOf(deps: Pick<FdeDeps, 'sovereignCell'>, db: Queryable, organisationId: string)
  : Promise<{ kind: Kind; sovereignCell: boolean; contract: boolean; settings: Settings }> {
  const settings = await settingsOf(db, organisationId);
  const source = (await entitlementRepo.findOpen(db, organisationId))?.source;
  const contract = source === 'contract' || source === 'sovereign_terms';
  const sovereignCell = deps.sovereignCell === true;
  const kind: Kind = sovereignCell ? 'sovereign' : settings.regulatoryReview ? 'regulated' : contract ? 'enterprise' : 'standard';
  return { kind, sovereignCell, contract, settings };
}

/** With regulatory review on, who alone decides a regulatory requirement: the compliance officer. Otherwise null. */
export async function regulatoryReviewer(db: Queryable, organisationId: string): Promise<string | null> {
  const settings = await settingsOf(db, organisationId);
  return settings.regulatoryReview ? settings.complianceOfficerMembershipId : null;
}

/**
 * Each regulatory requirement just proposed goes to the compliance officer, where the organisation asks for it: an open
 * escalation, which the orchestrator's next step tells them of. Nothing is built until they decide it (a proposed
 * requirement holds the use case at asking).
 */
export async function sendForReview(db: Queryable, u: Pick<FdeUseCase, 'organisationId' | 'engagementId'>, requirements: readonly FdeRequirement[],
  correlationId: string): Promise<number> {
  const regulatory = requirements.filter((r) => r.concern === 'regulatory');
  if (regulatory.length === 0 || await regulatoryReviewer(db, u.organisationId) === null) return 0;
  let sent = 0;
  for (const r of regulatory) {
    if (await fdeEscalationRepo.openForRequirement(db, r.id) !== undefined) continue;
    const x = await fdeEscalationRepo.insert(db, {
      id: uuidv7(), organisationId: u.organisationId, engagementId: u.engagementId, requirementId: r.id, cause: 'regulated_requirement',
      path: 'compliance_officer', raisedByMembershipId: null,
    });
    await recordEvent(db, { organisationId: u.organisationId, correlationId, event: 'fde_escalation_raised', engagementId: u.engagementId, actor: 'orchestrator',
      resource: { type: 'fde_escalation', id: x.id }, detail: { cause: 'regulated_requirement', path: 'compliance_officer' } });
    sent += 1;
  }
  return sent;
}

/** The officer decided the requirement: its review is resolved, with what they did. */
export async function closeReview(db: Queryable, deps: Pick<FdeDeps, 'now'>, r: Pick<FdeRequirement, 'id'>, engagementId: string, organisationId: string,
  membershipId: string, note: string, correlationId: string): Promise<void> {
  const x = await fdeEscalationRepo.openForRequirement(db, r.id);
  if (x === undefined) return;
  await fdeEscalationRepo.update(db, x.id, { status: 'resolved', resolvedBy: membershipId, resolutionNote: note, resolvedAt: nowOf(deps).toISOString() });
  await recordEvent(db, { organisationId, correlationId, event: 'fde_escalation_resolved', engagementId, actor: { membershipId },
    resource: { type: 'fde_escalation', id: x.id }, detail: { cause: 'regulated_requirement' } });
}

const money = /^\d{1,8}(\.\d{1,2})?$/;

export function createAiEngineerSettings(deps: FdeDeps) {
  const pool = deps.databases.pool('control');

  async function allowed(ctx: Context, permission: string): Promise<boolean> {
    return (await deps.services.call(authorise, { body: { permission } }, { request: ctx.request, correlationId: ctx.correlationId })).decision === 'allow';
  }

  async function view(ctx: Context, db: Queryable) {
    const organisationId = ctx.request.organisationId!;
    const { kind, sovereignCell, contract, settings } = await kindOf(deps, db, organisationId);
    const superAdmin = await roleAssignmentRepo.isSuperAdmin(db, organisationId, ctx.request.membershipId!);
    return {
      monthlyLimit: Number(settings.monthlyLimit).toFixed(2), month: await monthUseOf(db, organisationId, nowOf(deps)),
      regulatoryReview: settings.regulatoryReview, complianceOfficerMembershipId: settings.complianceOfficerMembershipId,
      kind, sovereignCell, contract, mayChangeLimit: superAdmin || await allowed(ctx, 'billing.manage'), mayChangeReview: superAdmin,
    };
  }

  return {
    /** ENG-763: what waits on the caller as compliance officer, with the words of each requirement; nothing for anyone else. */
    async myReviews(ctx: Context) {
      return inTransaction(pool, ctx.request, async (db) => {
        if (await regulatoryReviewer(db, ctx.request.organisationId!) !== ctx.request.membershipId) return { reviews: [] };
        const reviews = [];
        for (const x of await fdeEscalationRepo.openReviews(db, 200)) {
          const r = x.requirementId === null ? undefined : await fdeRequirementRepo.findById(db, x.requirementId);
          if (r === undefined) continue;
          const v = await fdeRequirementVersionRepo.findByKey(db, { organisationId: r.organisationId, requirementId: r.id, version: r.version });
          const u = await fdeUseCaseRepo.findById(db, r.useCaseId);
          const e = await fdeEngagementRepo.findById(db, x.engagementId);
          reviews.push({
            escalationId: x.id, engagementId: x.engagementId, engagementName: e?.name ?? '', useCaseId: r.useCaseId, useCase: (u?.description ?? '').slice(0, 500),
            requirementId: r.id, ref: `REQ-${String(r.ref).padStart(3, '0')}`, version: r.version, statement: v?.statement ?? '', createdAt: x.createdAt,
          });
        }
        return { reviews };
      }, { readOnly: true });
    },

    /** Anyone who may see the AI engineer's work, start it, or see what the organisation is charged. */
    async read(ctx: Context) {
      const may = await allowed(ctx, 'fde.view') || await allowed(ctx, 'fde.engage') || await allowed(ctx, 'billing.view');
      if (!may) throw new AppError('forbidden', 'this needs fde.view, fde.engage or billing.view', { code: 'fde.not_permitted' });
      return inTransaction(pool, ctx.request, (db) => view(ctx, db), { readOnly: true });
    },

    /** The limit: billing.manage or a super admin. Regulatory review and the officer: a super admin, as a control on everyone. */
    async set(ctx: Context, input: { monthlyLimit?: string | undefined; regulatoryReview?: boolean | undefined; complianceOfficerMembershipId?: string | null | undefined }) {
      const organisationId = ctx.request.organisationId!;
      const membershipId = ctx.request.membershipId!;
      const billing = input.monthlyLimit !== undefined && await allowed(ctx, 'billing.manage');
      return inTransaction(pool, ctx.request, async (db) => {
        const superAdmin = await roleAssignmentRepo.isSuperAdmin(db, organisationId, membershipId);
        if (input.monthlyLimit !== undefined && !superAdmin && !billing) {
          throw new AppError('forbidden', 'the monthly limit is changed by someone holding billing.manage, or a super admin', { code: 'fde.not_permitted', details: { permission: 'billing.manage' } });
        }
        const review = input.regulatoryReview !== undefined || input.complianceOfficerMembershipId !== undefined;
        if (review && !superAdmin) {
          throw new AppError('forbidden', 'regulatory review and the compliance officer are changed by a super admin', { code: 'fde.review_super_admin' });
        }
        if (input.monthlyLimit !== undefined && (!money.test(input.monthlyLimit) || Number(input.monthlyLimit) > 10_000_000)) {
          throw new AppError('validation', 'the monthly limit is pounds, to the penny, up to £10,000,000', { code: 'fde.limit_invalid' });
        }
        const current = await aiEngineerSettingRepo.ensure(db, organisationId);
        const officer = input.complianceOfficerMembershipId === undefined ? current.complianceOfficerMembershipId : input.complianceOfficerMembershipId;
        if (input.complianceOfficerMembershipId != null && (await membershipRepo.findById(db, input.complianceOfficerMembershipId))?.status !== 'active') {
          throw new AppError('validation', 'the compliance officer is an active member of the organisation', { code: 'fde.officer_unknown' });
        }
        const reviewing = input.regulatoryReview ?? current.regulatoryReview;
        if (reviewing && officer === null) {
          throw new AppError('validation', 'name the compliance officer who reviews regulatory requirements first', { code: 'fde.officer_needed' });
        }
        await aiEngineerSettingRepo.update(db, organisationId, {
          ...(input.monthlyLimit !== undefined ? { monthlyLimit: Number(input.monthlyLimit).toFixed(2) } : {}),
          regulatoryReview: reviewing, complianceOfficerMembershipId: officer, updatedBy: membershipId,
        });
        // The organisation's audit log: what changed, never who the officer is beyond their membership.
        const payload = auditEventMessage.schema.parse({
          event: 'ai_engineer_settings_changed', actor: { kind: 'membership', membershipId }, subjectMembershipId: officer, scopeId: null,
          resource: { type: 'organisation', id: organisationId }, purposeSessionId: null, operatorAccessSessionId: null, ipHash: null,
          detail: {
            monthly_limit: input.monthlyLimit !== undefined ? Number(input.monthlyLimit).toFixed(2) : null,
            regulatory_review: reviewing, officer_changed: officer !== current.complianceOfficerMembershipId,
          },
        });
        await outboxRepo.insert(db, {
          id: uuidv7(), organisationId, topic: auditEventMessage.topic, orderingKey: organisationId, event: auditEventMessage.name,
          schemaVersion: auditEventMessage.version, payload, correlationId: ctx.correlationId,
        });
        return view(ctx, db);
      });
    },
  };
}

export type AiEngineerSettings = ReturnType<typeof createAiEngineerSettings>;
