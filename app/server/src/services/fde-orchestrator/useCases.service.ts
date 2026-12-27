// Use cases, as people work with them (D325; see contracts/fde-orchestrator/useCase.contract.ts
// and useCaseTasks.service.ts for the AI FDE's side). Describing one queues its compile; answering
// the last required question makes it ready; asking for the build queues it; confirming the last
// figure queues its presentation, and a figure said to be wrong puts it back to ready. A question
// passed to someone else tells them (in the product). Each step is in the engagement's log, by
// reference and count only.
//
// ENG-626: the requirements contract as people work with it. Nothing is built until every requirement the AI FDE
// proposed is confirmed or withdrawn. A person may add one, amend one, withdraw one or waive a mandatory one, each a
// new version with their reason; who may depends on whose responsibility it touches (decision 5). A figure or "does it
// do this?" answered decides its requirement's criterion. A withdrawal or waiver that clears a blocked use case's last
// blocker sends it to the gate again; a change after it was presented asks for it to be built again.

import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { getFinding } from '../../contracts/recognition/finding.contract.ts';
import type { ARTEFACT_KINDS, UseCaseView } from '../../contracts/fde-orchestrator/useCase.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { FdeEngagement, FdeRequirement, FdeUseCase, FdeUseCaseQuestion } from '../../models/fde/index.model.ts';
import {
  fdeBrowserRunRepo, fdePrincipalRepo, fdeProposalRepo, fdeReleaseGateRepo, fdeRequirementLinkRepo, fdeRequirementRepo, fdeRequirementVersionRepo, fdeStageRepo, fdeTaskRepo,
  fdeUseCaseQuestionRepo, fdeUseCaseRepo, fdeVerificationRepo,
} from '../../repos/fde/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { limitsOf, recordEvent, type Context, type FdeDeps } from './deps.service.ts';
import { createPrincipal, holds, loadEngagement } from './engagements.service.ts';
import { closeReview, regulatoryReviewer } from './aiEngineer.service.ts';
import {
  addVersion, awaitingConfirmation, builtPieces, contractView, criteriaOf, currentTests, raisedByOf, recordAnswer, refOf, requirementViewOf, settle, wouldPass,
  type Criterion,
} from './requirements.service.ts';
import type { Piece } from './useCaseTasks.service.ts';

const notFound = (): AppError => new AppError('not_found', 'no such use case', { code: 'fde.use_case_not_found' });
const conflict = (message: string, code: string): AppError => new AppError('conflict', message, { code });

export function questionView(q: FdeUseCaseQuestion) {
  return {
    id: q.id, useCaseId: q.useCaseId, ordinal: q.ordinal, phase: q.phase, askedOf: q.askedOf, question: q.question, purpose: q.purpose,
    answerKind: q.answerKind, options: q.options as string[], figure: q.figure as UseCaseView['questions'][number]['figure'], required: q.required,
    status: q.status, answer: q.answer as string | number | boolean | null, answeredBy: q.answeredBy, answeredAt: q.answeredAt,
    requirementId: q.requirementId, criterion: q.criterion,
  } as UseCaseView['questions'][number];
}

const piecesOf = (u: FdeUseCase): Piece[] => (u.build as { pieces?: Piece[] }).pieces ?? [];

/** A use case as people read it; each piece's proposal with where it stands (ENG-561), from statuses read with it. */
export function useCaseView(u: FdeUseCase, questions: FdeUseCaseQuestion[], statuses: ReadonlyMap<string, string> = new Map(),
  contract: Pick<UseCaseView, 'requirements' | 'gate' | 'depth'> = { requirements: [], gate: null, depth: null }): UseCaseView {
  const plan = u.plan as Partial<NonNullable<UseCaseView['plan']>>;
  const pieces = piecesOf(u).map(({ objectTypeIds: _o, payload: _p, ...p }) => ({
    ...p, kind: p.kind ?? 'pipeline', summary: p.summary ?? null, proposalStatus: p.proposalId == null ? null : statuses.get(p.proposalId) ?? null,
  }));
  return {
    id: u.id, engagementId: u.engagementId, requestedBy: u.requestedBy, description: u.description, status: u.status, failure: u.failure,
    plan: plan.summary === undefined ? null : { summary: plan.summary, blocks: plan.blocks ?? [], gaps: plan.gaps ?? [] },
    pieces: pieces as UseCaseView['pieces'], questions: questions.filter((q) => q.status !== 'withdrawn').map(questionView),
    requirements: contract.requirements, gate: contract.gate, depth: contract.depth,
    findingId: u.findingId, createdAt: u.createdAt, updatedAt: u.updatedAt,
  };
}

/**
 * The AI FDE's next step on a use case, in the engagement's current stage: as its Application principal; a model change
 * as its Ontology principal (ENG-612); assurance as its Assurance principal (ENG-627), made for an engagement started
 * before there was one.
 */
export async function queueUseCaseTask(db: Queryable, e: FdeEngagement, useCaseId: string,
  kind: 'compile_use_case' | 'build_use_case' | 'present_use_case' | 'propose_use_case_model' | 'assure_use_case' | 'verify_use_case' | 'repair_use_case',
  role: 'application' | 'ontology' | 'assurance' = 'application'): Promise<void> {
  if (e.status !== 'active' && e.status !== 'paused') throw conflict(`the engagement is ${e.status}`, 'fde.not_active');
  const stage = await fdeStageRepo.latest(db, e.id, e.currentStage);
  const live = (await fdePrincipalRepo.listForEngagement(db, e.id)).filter((p) => p.revokedAt === null);
  const principal = live.find((p) => p.role === role)
    ?? (role === 'assurance' && live.length > 0 ? await createPrincipal(db, {}, e, 'assurance', e.engagingMembershipId, useCaseId) : undefined);
  const NAMES = { application: 'Application', ontology: 'Ontology', assurance: 'Assurance' } as const;
  if (stage === undefined || principal === undefined) throw conflict(`the engagement has no ${NAMES[role]} principal to do this`, 'fde.no_principal');
  await fdeTaskRepo.insert(db, {
    id: uuidv7(), organisationId: e.organisationId, engagementId: e.id, stageId: stage.id, role, principalId: principal.id,
    connectionId: null, kind, inputRefs: { useCaseId } as never, maxAttempts: limitsOf(e.rateLimits).attemptsPerTask,
  });
}

export function createUseCases(deps: FdeDeps) {
  const pool = deps.databases.pool('control');
  const tx = <T>(ctx: Context, work: (db: Queryable) => Promise<T>) => inTransaction(pool, ctx.request, work);
  const viewOf = async (db: Queryable, u: FdeUseCase) => useCaseView(u, await fdeUseCaseQuestionRepo.listForUseCase(db, u.id),
    await fdeProposalRepo.statusesOf(db, piecesOf(u).map((p) => p.proposalId).filter((id): id is string => typeof id === 'string')),
    await contractView(db, u));
  const me = (ctx: Context): string => {
    if (ctx.request.membershipId === undefined) throw new AppError('forbidden', 'a person describes and answers a use case', { code: 'fde.not_permitted' });
    return ctx.request.membershipId;
  };

  const queue = queueUseCaseTask;

  /** The person who described it, or one holding fde.engage. */
  async function steward(ctx: Context, u: FdeUseCase): Promise<void> {
    if (u.requestedBy === ctx.request.membershipId) return;
    if (!await holds(deps, ctx, 'fde.engage')) throw new AppError('forbidden', 'only the person who described the use case, or one holding fde.engage, may do this', { code: 'fde.not_permitted' });
  }

  async function load(db: Queryable, id: string, forUpdate = false): Promise<FdeUseCase> {
    const u = forUpdate ? await fdeUseCaseRepo.findForUpdate(db, id) : await fdeUseCaseRepo.findById(db, id);
    if (u === undefined) throw notFound();
    return u;
  }

  /** ENG-626: changed only while the use case waits on people, never while the AI FDE is working on it. */
  function open(u: FdeUseCase, statuses: readonly FdeUseCase['status'][]): void {
    if (!statuses.includes(u.status)) throw conflict(`the use case is ${u.status}: its requirements change only while it waits on people`, 'fde.use_case_busy');
  }

  /**
   * A requirement of this use case, at the version the person read. The use case is locked first (its requirements change
   * one at a time); a requirement's row is never updated by a service (only by its next version), so it is read, not locked.
   */
  async function requirementOf(db: Queryable, u: FdeUseCase, requirementId: string, version: number) {
    const r = await fdeRequirementRepo.findById(db, requirementId);
    if (r === undefined || r.useCaseId !== u.id) throw new AppError('not_found', 'no such requirement in this use case', { code: 'fde.requirement_not_found' });
    if (r.version !== version) throw conflict(`${refOf(r.ref)} changed since you read it (it is at version ${r.version})`, 'fde.requirement_changed');
    const v = (await fdeRequirementVersionRepo.findByKey(db, { organisationId: r.organisationId, requirementId: r.id, version: r.version }))!;
    return { r, v };
  }

  async function requirementFor(db: Queryable, requirementId: string, version: number) {
    const found = await fdeRequirementRepo.findById(db, requirementId);
    if (found === undefined) throw new AppError('not_found', 'no such requirement', { code: 'fde.requirement_not_found' });
    const u = await load(db, found.useCaseId, true);
    return { u, ...await requirementOf(db, u, requirementId, version) };
  }

  /**
   * ENG-763: with regulatory review on, a regulatory requirement is the compliance officer's alone; without it, the use
   * case's owner's, as the business's are.
   */
  async function officerOrSteward(ctx: Context, db: Queryable, u: FdeUseCase, what: string): Promise<void> {
    const reviewer = await regulatoryReviewer(db, u.organisationId);
    if (reviewer === null) return steward(ctx, u);
    if (ctx.request.membershipId !== reviewer) {
      throw new AppError('forbidden', `a regulatory requirement is ${what} by your compliance officer`, { code: 'fde.compliance_officer_only' });
    }
  }

  /**
   * Decision 5: the business's requirements are the use case's owner's to withdraw, waive or change (the person who
   * described it, or fde.engage); security's need a designated security owner; administration's an administrator;
   * regulatory ones the compliance officer, where the organisation sends them there (ENG-763); a platform security
   * control, no one.
   */
  async function mayChange(ctx: Context, db: Queryable, u: FdeUseCase, concern: FdeRequirement['concern'], what: 'withdrawn' | 'waived' | 'changed'): Promise<void> {
    if (concern === 'platform_control') {
      throw new AppError('forbidden', `a platform security control is never ${what}, by anyone`, { code: 'fde.platform_control' });
    }
    if (concern === 'regulatory') return officerOrSteward(ctx, db, u, what);
    if (concern === 'business') return steward(ctx, u);
    const permission = concern === 'security' ? 'fde.requirement_security' : 'fde.requirement_administration';
    if (!await holds(deps, ctx, permission)) {
      throw new AppError('forbidden', `a requirement about ${concern} is ${what} only by someone holding ${permission}`, { code: 'fde.not_permitted', details: { permission } });
    }
  }

  /** Asking until every required question is answered and every proposed requirement confirmed or withdrawn; then ready. */
  async function refreshAsking(db: Queryable, u: FdeUseCase): Promise<void> {
    if (u.status !== 'asking' && u.status !== 'ready') return;
    const open = (await fdeUseCaseQuestionRepo.listForUseCase(db, u.id)).some((q) => q.phase === 'before_build' && q.required && q.status === 'open');
    const next = open || await awaitingConfirmation(db, u.id) ? 'asking' : 'ready';
    if (next !== u.status) await fdeUseCaseRepo.update(db, u.id, { status: next });
  }

  /** A requirement added or changed: built for again, unless the use case is still being asked about. */
  async function rebuildAfterChange(db: Queryable, u: FdeUseCase): Promise<void> {
    if (u.status === 'presented' || u.status === 'blocked') await fdeUseCaseRepo.update(db, u.id, { status: 'ready' });
    else await refreshAsking(db, u);
  }

  /** Withdrawn or waived, with the person's reason: a blocked use case whose last blocker it was goes to the gate again. */
  async function release(ctx: Context, requirementId: string, input: { version: number; reason: string }, to: 'withdrawn' | 'waived'): Promise<UseCaseView> {
    const membershipId = me(ctx);
    return tx(ctx, async (db) => {
      const { u, r, v } = await requirementFor(db, requirementId, input.version);
      await mayChange(ctx, db, u, r.concern, to);
      open(u, ['asking', 'ready', 'blocked', 'presented']);
      if (!isLive(r.status)) throw conflict(`${refOf(r.ref)} is already ${r.status}`, 'fde.requirement_not_live');
      if (to === 'waived' && r.priority !== 'mandatory') {
        throw new AppError('validation', 'only a mandatory requirement is waived; an optional one is withdrawn', { code: 'fde.waive_optional' });
      }
      await addVersion(db, v, { status: to, change: to, actor: 'person', changedBy: membershipId, reason: input.reason });
      await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: to === 'waived' ? 'fde_requirement_waived' : 'fde_requirement_withdrawn',
        engagementId: u.engagementId, actor: { membershipId }, resource: { type: 'fde_requirement', id: r.id }, detail: { ref: refOf(r.ref), priority: r.priority, concern: r.concern } });
      await closeReview(db, deps, r, u.engagementId, u.organisationId, membershipId, `${refOf(r.ref)} ${to}: ${input.reason}`.slice(0, 2000), ctx.correlationId);
      const now = (await fdeUseCaseRepo.findById(db, u.id))!;
      if (now.status === 'blocked' && await wouldPass(db, now)) {
        await fdeUseCaseRepo.update(db, u.id, { status: 'presenting' });
        await queue(db, await loadEngagement(db, u.engagementId), u.id, 'present_use_case');
      } else {
        await refreshAsking(db, now);
      }
      return viewOf(db, (await fdeUseCaseRepo.findById(db, u.id))!);
    });
  }

  return {
    async describe(ctx: Context, engagementId: string, description: string, findingId?: string): Promise<UseCaseView> {
      const membershipId = me(ctx);
      if (!await holds(deps, ctx, 'fde.engage') && !await holds(deps, ctx, 'fde.confirm')) {
        throw new AppError('forbidden', 'describing a use case needs fde.engage or fde.confirm', { code: 'fde.not_permitted' });
      }
      // ENG-561: a fix asked for from a finding is read as the person (one they may not see is refused as not found), and
      // kept with what it is about, so the fix is found again when a later run states the finding afresh.
      const finding = findingId === undefined ? undefined
        : await deps.services.call(getFinding, { params: { findingId }, query: {} }, { request: ctx.request, correlationId: ctx.correlationId });
      return tx(ctx, async (db) => {
        const e = await loadEngagement(db, engagementId);
        const u = await fdeUseCaseRepo.insert(db, {
          id: uuidv7(), organisationId: e.organisationId, engagementId: e.id, requestedBy: membershipId, description, status: 'compiling',
          findingId: finding?.id ?? null, findingSubject: finding?.computation.scan?.subject ?? null,
        });
        await queue(db, e, u.id, 'compile_use_case');
        await recordEvent(db, { organisationId: e.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_described', engagementId: e.id,
          actor: { membershipId }, resource: { type: 'fde_use_case', id: u.id }, detail: { characters: description.length, from_finding: finding !== undefined } });
        return viewOf(db, u);
      });
    },

    /** ENG-561: each finding's fix: by what it is about first (the same from run to run), else by its id; the newest. */
    async fixes(ctx: Context, findings: readonly { findingId: string; subject: string | null }[]) {
      return inTransaction(pool, ctx.request, async (db) => {
        const found = await fdeUseCaseRepo.forFindings(db, findings.map((f) => f.findingId),
          findings.map((f) => f.subject).filter((s): s is string => s !== null));
        const out: { findingId: string; useCase: UseCaseView }[] = [];
        for (const f of findings) {
          const u = (f.subject === null ? undefined : found.find((x) => x.findingSubject === f.subject)) ?? found.find((x) => x.findingId === f.findingId);
          if (u !== undefined) out.push({ findingId: f.findingId, useCase: await viewOf(db, u) });
        }
        return { fixes: out };
      }, { readOnly: true });
    },

    async list(ctx: Context, engagementId: string) {
      return inTransaction(pool, ctx.request, async (db) => {
        await loadEngagement(db, engagementId);
        const found = await fdeUseCaseRepo.listForEngagement(db, engagementId, 200);
        return { useCases: await Promise.all(found.map((u) => viewOf(db, u))) };
      }, { readOnly: true });
    },

    async get(ctx: Context, id: string) {
      return inTransaction(pool, ctx.request, async (db) => viewOf(db, await load(db, id)), { readOnly: true });
    },

    async mine(ctx: Context) {
      const membershipId = me(ctx);
      return inTransaction(pool, ctx.request, async (db) => {
        const open = await fdeUseCaseQuestionRepo.listOpenFor(db, membershipId, 200);
        const descriptions = new Map<string, string>();
        for (const q of open) if (!descriptions.has(q.useCaseId)) descriptions.set(q.useCaseId, (await fdeUseCaseRepo.findById(db, q.useCaseId))?.description ?? '');
        return { questions: open.map((q) => ({ ...questionView(q), description: descriptions.get(q.useCaseId) ?? '' })) };
      }, { readOnly: true });
    },

    async answer(ctx: Context, questionId: string, answer: string | number | boolean): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const q = await fdeUseCaseQuestionRepo.findForUpdate(db, questionId);
        if (q === undefined) throw notFound();
        const u = await load(db, q.useCaseId, true);
        if (q.askedOf !== membershipId && u.requestedBy !== membershipId) {
          throw new AppError('forbidden', 'a question is answered by the person it is asked of, or by the person who described the use case', { code: 'fde.not_permitted' });
        }
        if (q.status !== 'open') throw conflict('this question is no longer open', 'fde.question_closed');
        const confirming = q.phase !== 'before_build';
        const wanted = confirming ? ['confirming'] : ['asking', 'ready'];
        if (!wanted.includes(u.status)) throw conflict(`the use case is ${u.status}`, 'fde.use_case_not_waiting');
        const value = valueOf(q, answer);
        await fdeUseCaseQuestionRepo.update(db, q.id, { status: 'answered', answer: value as never, answeredBy: membershipId, answeredAt: new Date().toISOString() });
        // ENG-626: a figure or "does it do this?" decides its requirement's criterion.
        if (confirming) await recordAnswer(db, u, { ...q, round: roundOfQuestion(q) }, value, membershipId);
        const all = await fdeUseCaseQuestionRepo.listForUseCase(db, u.id);
        // A confirming question counts only in the build round that asked it (an earlier round's answers are history).
        const round = (u.build as { round?: number }).round;
        const phase = all.filter((x) => (x.phase !== 'before_build') === confirming && x.status !== 'withdrawn' && (!confirming || roundOfQuestion(x) === round));
        const waiting = phase.some((x) => x.required && x.status === 'open');
        const e = await loadEngagement(db, u.engagementId);
        if (!confirming && !waiting && u.status === 'asking') await refreshAsking(db, u);
        if (confirming && !waiting) {
          // Every figure confirmed and every "does it do this?" said yes: to the gate. One said to be wrong: back to
          // ready, to build again with what was said. Either way the contract says what was found.
          const wrong = phase.some((x) => x.status === 'answered' && x.answer !== true);
          await settle(db, u, round ?? 1, builtPieces(u));
          if (wrong) {
            await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'figure');
            await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'acceptance');
            await fdeUseCaseRepo.update(db, u.id, { status: 'ready' });
          } else {
            await fdeUseCaseRepo.update(db, u.id, { status: 'presenting' });
            await queue(db, e, u.id, 'present_use_case');
          }
        }
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_question_answered', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_use_case_question', id: q.id }, detail: { phase: q.phase, kind: q.answerKind } });
        return viewOf(db, (await fdeUseCaseRepo.findById(db, u.id))!);
      });
    },

    async assign(ctx: Context, questionId: string, assignee: string): Promise<UseCaseView> {
      const membershipId = me(ctx);
      const view = await tx(ctx, async (db) => {
        const q = await fdeUseCaseQuestionRepo.findForUpdate(db, questionId);
        if (q === undefined) throw notFound();
        const u = await load(db, q.useCaseId, true);
        await steward(ctx, u);
        if (q.status !== 'open') throw conflict('this question is no longer open', 'fde.question_closed');
        await fdeUseCaseQuestionRepo.update(db, q.id, { askedOf: assignee });
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_question_asked', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_use_case_question', id: q.id }, detail: { passed_on: true } });
        return viewOf(db, u);
      });
      // They are told in the product; the question itself is read where they answer it.
      await deps.services.call(raiseNotification, { body: { recipientMembershipId: assignee, kind: 'use_case_question', source: { useCaseQuestionId: questionId } } },
        { request: ctx.request, correlationId: ctx.correlationId });
      return view;
    },

    async build(ctx: Context, id: string): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const u = await load(db, id, true);
        await steward(ctx, u);
        if (u.status !== 'ready' && u.status !== 'blocked') {
          throw conflict(u.status === 'asking' ? 'a required question or an unconfirmed requirement is still open' : `the use case is ${u.status}`, 'fde.use_case_not_ready');
        }
        await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'figure');
        await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'acceptance');
        // ENG-627: the assurance FDE first: the contract's depth, and its tests, before anything is built.
        const built = await fdeUseCaseRepo.update(db, u.id, { status: 'assuring' });
        await queue(db, await loadEngagement(db, u.engagementId), u.id, 'assure_use_case', 'assurance');
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_build_requested', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_use_case', id: u.id } });
        return viewOf(db, built!);
      });
    },

    // ----------------------------------------------------------------------------- the requirements contract (ENG-626)

    async confirmRequirements(ctx: Context, id: string, which: readonly { id: string; version: number }[]): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const u = await load(db, id, true);
        open(u, ['asking', 'ready', 'blocked']);
        // ENG-763: a regulatory requirement is confirmed by the compliance officer, where the organisation sends them there;
        // every other by the use case's owner. Each is checked before any is confirmed.
        const found = [];
        for (const w of which) found.push(await requirementOf(db, u, w.id, w.version));
        const reviewer = await regulatoryReviewer(db, u.organisationId);
        const theirs = (r: FdeRequirement) => r.concern === 'regulatory' && reviewer !== null;
        if (found.some(({ r }) => !theirs(r))) await steward(ctx, u);
        if (found.some(({ r }) => theirs(r)) && membershipId !== reviewer) {
          throw new AppError('forbidden', 'a regulatory requirement is confirmed by your compliance officer', { code: 'fde.compliance_officer_only' });
        }
        let changed = 0;
        for (const { r, v } of found) {
          if (r.status !== 'proposed' && r.status !== 'withdrawn' && r.status !== 'waived') continue;
          await addVersion(db, v, { status: 'confirmed', change: r.status === 'proposed' ? 'confirmed' : 'reinstated', actor: 'person', changedBy: membershipId });
          changed++;
          await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_requirement_confirmed', engagementId: u.engagementId,
            actor: { membershipId }, resource: { type: 'fde_requirement', id: r.id }, detail: { ref: refOf(r.ref), reinstated: r.status !== 'proposed' } });
          if (theirs(r)) await closeReview(db, deps, r, u.engagementId, u.organisationId, membershipId, `${refOf(r.ref)} confirmed`, ctx.correlationId);
        }
        // A reinstated requirement has nothing built for it in this round: a blocked use case is built again for it.
        if (changed > 0 && u.status === 'blocked') await fdeUseCaseRepo.update(db, u.id, { status: 'ready' });
        await refreshAsking(db, (await fdeUseCaseRepo.findById(db, u.id))!);
        return viewOf(db, (await fdeUseCaseRepo.findById(db, u.id))!);
      });
    },

    async addRequirement(ctx: Context, id: string, input: { kind: FdeRequirement['kind']; statement: string; priority: FdeRequirement['priority'];
      concern: Exclude<FdeRequirement['concern'], 'platform_control'>; acceptance: Criterion[] }): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const u = await load(db, id, true);
        if (input.concern === 'regulatory') await officerOrSteward(ctx, db, u, 'added');
        else await steward(ctx, u);
        open(u, ['asking', 'ready', 'blocked', 'presented']);
        const r = await fdeRequirementRepo.insert(db, {
          id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ref: await fdeRequirementRepo.nextRef(db, u.id),
          kind: input.kind, priority: input.priority, concern: input.concern, status: 'confirmed',
        });
        await fdeRequirementVersionRepo.insert(db, {
          organisationId: u.organisationId, requirementId: r.id, version: 1, kind: input.kind, priority: input.priority, concern: input.concern, status: 'confirmed',
          statement: input.statement, source: 'quoted', quote: input.statement, acceptance: input.acceptance as never, change: 'confirmed', reason: null,
          actor: 'person', changedBy: membershipId, changedByPrincipal: null, round: null,
        });
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_requirement_added', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_requirement', id: r.id }, detail: { ref: refOf(r.ref), kind: input.kind, priority: input.priority, concern: input.concern } });
        await rebuildAfterChange(db, u);
        return viewOf(db, (await fdeUseCaseRepo.findById(db, u.id))!);
      });
    },

    async amendRequirement(ctx: Context, requirementId: string, input: { version: number; reason: string; kind?: FdeRequirement['kind'] | undefined;
      statement?: string | undefined; priority?: FdeRequirement['priority'] | undefined; concern?: Exclude<FdeRequirement['concern'], 'platform_control'> | undefined;
      acceptance?: Criterion[] | undefined }): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const { u, r, v } = await requirementFor(db, requirementId, input.version);
        await mayChange(ctx, db, u, r.concern, 'changed');
        if (input.concern !== undefined && input.concern !== r.concern) await mayChange(ctx, db, u, input.concern, 'changed');
        open(u, ['asking', 'ready', 'blocked', 'presented']);
        if (!isLive(r.status)) throw conflict('a withdrawn or waived requirement is confirmed again before it is changed', 'fde.requirement_not_live');
        const statement = input.statement !== undefined && input.statement !== v.statement ? input.statement : undefined;
        await addVersion(db, v, {
          status: 'confirmed', change: 'amended', actor: 'person', changedBy: membershipId, reason: input.reason,
          ...(input.kind !== undefined ? { kind: input.kind } : {}), ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.concern !== undefined ? { concern: input.concern } : {}), ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}),
          // Changed words are the person's own.
          ...(statement !== undefined ? { statement, source: 'quoted' as const, quote: statement } : {}),
        });
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_requirement_amended', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_requirement', id: r.id },
          detail: { ref: refOf(r.ref), statement: statement !== undefined, priority: input.priority ?? null, criteria: input.acceptance?.length ?? null } });
        // ENG-763: amended, it stands confirmed, by whoever mayChange allowed (the compliance officer, for a regulatory one).
        if (r.concern === 'regulatory') {
          await closeReview(db, deps, r, u.engagementId, u.organisationId, membershipId, `${refOf(r.ref)} amended: ${input.reason}`.slice(0, 2000), ctx.correlationId);
        }
        await rebuildAfterChange(db, u);
        return viewOf(db, (await fdeUseCaseRepo.findById(db, u.id))!);
      });
    },

    async withdrawRequirement(ctx: Context, requirementId: string, input: { version: number; reason: string }): Promise<UseCaseView> {
      return release(ctx, requirementId, input, 'withdrawn');
    },

    async waiveRequirement(ctx: Context, requirementId: string, input: { version: number; reason: string }): Promise<UseCaseView> {
      return release(ctx, requirementId, input, 'waived');
    },

    /** A requirement's whole history, as fde.view reads it. */
    async trace(ctx: Context, requirementId: string) {
      return inTransaction(pool, ctx.request, async (db) => {
        const r = await fdeRequirementRepo.findById(db, requirementId);
        if (r === undefined) throw new AppError('not_found', 'no such requirement', { code: 'fde.requirement_not_found' });
        const u = (await fdeUseCaseRepo.findById(db, r.useCaseId))!;
        const versions = await fdeRequirementVersionRepo.listForRequirement(db, r.id);
        const links = await fdeRequirementLinkRepo.listForRequirement(db, r.id);
        const verifications = await fdeVerificationRepo.listForRequirement(db, u.id, r.id);
        const gates = await fdeReleaseGateRepo.listForUseCase(db, u.id);
        const round = (u.build as { round?: number }).round;
        return {
          requirement: requirementViewOf(r, versions.at(-1)!, links, verifications, round, await currentTests(db, u.id), (await raisedByOf(db, u)).get(r.id),
            undefined, await fdeBrowserRunRepo.listForUseCase(db, u.id)),
          versions: versions.map((x) => ({
            version: x.version, kind: x.kind, statement: x.statement, source: x.source, quote: x.quote, priority: x.priority, concern: x.concern, status: x.status,
            acceptance: criteriaOf(x), change: x.change, reason: x.reason, actor: x.actor, changedBy: x.changedBy, round: x.round, createdAt: x.createdAt,
          })),
          links: links.map((l) => ({
            kind: l.kind, requirementVersion: l.requirementVersion, questionId: l.questionId, round: l.round, piece: l.piece, pieceKind: l.pieceKind, proposalId: l.proposalId,
            artefactKind: l.artefactKind, artefactId: l.artefactId, artefactVersion: l.artefactVersion, createdAt: l.createdAt,
          })),
          verifications: verifications.map((x) => ({
            id: x.id, requirementVersion: x.requirementVersion, criterion: x.criterion, method: x.method, round: x.round, result: x.result,
            questionId: x.questionId, decidedBy: x.decidedBy, testId: x.testId, recordedAt: x.recordedAt,
          })),
          gates: gates.map((g) => {
            const entry = (g.requirements as unknown as { id: string; satisfied: boolean }[]).find((e) => e.id === r.id);
            return { id: g.id, round: g.round, outcome: g.outcome, satisfied: entry?.satisfied ?? false, evaluatedAt: g.evaluatedAt };
          }),
        };
      }, { readOnly: true });
    },

    /** What an artefact was accepted to deliver, and the checks to decide again after it changes. */
    async affected(ctx: Context, artefactKind: (typeof ARTEFACT_KINDS)[number], artefactId: string) {
      return inTransaction(pool, ctx.request, async (db) => {
        const applied = await fdeRequirementLinkRepo.appliedAs(db, artefactKind, artefactId);
        const out = [];
        for (const requirementId of [...new Set(applied.map((l) => l.requirementId))]) {
          const r = (await fdeRequirementRepo.findById(db, requirementId))!;
          const u = (await fdeUseCaseRepo.findById(db, r.useCaseId))!;
          const versions = await fdeRequirementVersionRepo.listForRequirement(db, r.id);
          const links = await fdeRequirementLinkRepo.listForRequirement(db, r.id);
          const verifications = await fdeVerificationRepo.listForRequirement(db, u.id, r.id);
          const link = applied.filter((l) => l.requirementId === r.id).at(-1)!;
          const v = versions.at(-1)!;
          out.push({
            requirement: requirementViewOf(r, v, links, verifications, (u.build as { round?: number }).round, await currentTests(db, u.id), (await raisedByOf(db, u)).get(r.id),
              undefined, await fdeBrowserRunRepo.listForUseCase(db, u.id)),
            useCaseId: u.id, description: u.description, artefactVersion: link.artefactVersion,
            checks: criteriaOf(v).map((c, i) => ({
              criterion: i + 1, statement: c.criterion, check: c.check,
              lastResult: verifications.filter((x) => x.criterion === i + 1).at(-1)?.result ?? null,
            })),
          });
        }
        // By use case, then in number order.
        out.sort((a, b) => a.useCaseId.localeCompare(b.useCaseId) || a.requirement.ref.localeCompare(b.requirement.ref));
        return { requirements: out };
      }, { readOnly: true });
    },

    async abandon(ctx: Context, id: string): Promise<UseCaseView> {
      const membershipId = me(ctx);
      return tx(ctx, async (db) => {
        const u = await load(db, id, true);
        await steward(ctx, u);
        if (u.status === 'abandoned') return viewOf(db, u);
        if (u.status === 'presented') throw conflict('what it built is with the people who decide it: decide those proposals instead', 'fde.use_case_presented');
        await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'before_build');
        await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'figure');
        const done = await fdeUseCaseRepo.update(db, u.id, { status: 'abandoned', failure: null });
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_abandoned', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_use_case', id: u.id } });
        return viewOf(db, done!);
      });
    },
  };
}

const isLive = (status: FdeRequirement['status']): boolean => status !== 'withdrawn' && status !== 'waived';
/** The build round a confirming question belongs to: its own (ENG-626), or, for a figure asked before, its figure's. */
const roundOfQuestion = (q: FdeUseCaseQuestion): number | null => q.round ?? (q.figure as { round?: number } | null)?.round ?? null;

/** An answer of the question's kind: a number, yes or no, one of its choices, or text. */
function valueOf(q: FdeUseCaseQuestion, answer: string | number | boolean): string | number | boolean {
  const refuse = (why: string) => new AppError('validation', why, { code: 'fde.answer_invalid' });
  // A figure is confirmed (yes), or said to be wrong in words: what it should be, or how it is worked out. ENG-626:
  // "does it do this?" likewise: yes, or what is missing or wrong.
  if (q.phase === 'figure') {
    if (answer === true || (typeof answer === 'string' && answer.trim() !== '')) return answer;
    throw refuse('confirm the figure, or say what it should be or how it is worked out');
  }
  if (q.phase === 'acceptance') {
    if (answer === true || (typeof answer === 'string' && answer.trim() !== '')) return answer;
    throw refuse('say it does this, or say what is missing or wrong');
  }
  switch (q.answerKind) {
    case 'number': {
      const n = typeof answer === 'number' ? answer : typeof answer === 'string' && answer.trim() !== '' ? Number(answer) : Number.NaN;
      if (!Number.isFinite(n)) throw refuse('this question is answered with a number');
      return n;
    }
    case 'yes_no':
      if (typeof answer !== 'boolean') throw refuse('this question is answered yes or no');
      return answer;
    case 'choice':
      if (typeof answer !== 'string' || !(q.options as string[]).includes(answer)) throw refuse('this question is answered with one of its choices');
      return answer;
    default:
      if (typeof answer !== 'string') throw refuse('this question is answered in words');
      return answer;
  }
}

export type UseCases = ReturnType<typeof createUseCases>;
