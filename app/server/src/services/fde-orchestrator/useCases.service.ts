// Use cases, as people work with them (D325; see contracts/fde-orchestrator/useCase.contract.ts
// and useCaseTasks.service.ts for the AI FDE's side). Describing one queues its compile; answering
// the last required question makes it ready; asking for the build queues it; confirming the last
// figure queues its presentation, and a figure said to be wrong puts it back to ready. A question
// passed to someone else tells them (in the product). Each step is in the engagement's log, by
// reference and count only.

import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { getFinding } from '../../contracts/recognition/finding.contract.ts';
import type { UseCaseView } from '../../contracts/fde-orchestrator/useCase.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { FdeEngagement, FdeUseCase, FdeUseCaseQuestion } from '../../models/fde/index.model.ts';
import { fdePrincipalRepo, fdeProposalRepo, fdeStageRepo, fdeTaskRepo, fdeUseCaseQuestionRepo, fdeUseCaseRepo } from '../../repos/fde/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { limitsOf, recordEvent, type Context, type FdeDeps } from './deps.service.ts';
import { holds, loadEngagement } from './engagements.service.ts';
import type { Piece } from './useCaseTasks.service.ts';

const notFound = (): AppError => new AppError('not_found', 'no such use case', { code: 'fde.use_case_not_found' });
const conflict = (message: string, code: string): AppError => new AppError('conflict', message, { code });

export function questionView(q: FdeUseCaseQuestion) {
  return {
    id: q.id, useCaseId: q.useCaseId, ordinal: q.ordinal, phase: q.phase, askedOf: q.askedOf, question: q.question, purpose: q.purpose,
    answerKind: q.answerKind, options: q.options as string[], figure: q.figure as UseCaseView['questions'][number]['figure'], required: q.required,
    status: q.status, answer: q.answer as string | number | boolean | null, answeredBy: q.answeredBy, answeredAt: q.answeredAt,
  } as UseCaseView['questions'][number];
}

const piecesOf = (u: FdeUseCase): Piece[] => (u.build as { pieces?: Piece[] }).pieces ?? [];

/** A use case as people read it; each piece's proposal with where it stands (ENG-561), from statuses read with it. */
export function useCaseView(u: FdeUseCase, questions: FdeUseCaseQuestion[], statuses: ReadonlyMap<string, string> = new Map()): UseCaseView {
  const plan = u.plan as Partial<NonNullable<UseCaseView['plan']>>;
  const pieces = piecesOf(u).map(({ objectTypeIds: _o, payload: _p, ...p }) => ({
    ...p, kind: p.kind ?? 'pipeline', summary: p.summary ?? null, proposalStatus: p.proposalId == null ? null : statuses.get(p.proposalId) ?? null,
  }));
  return {
    id: u.id, engagementId: u.engagementId, requestedBy: u.requestedBy, description: u.description, status: u.status, failure: u.failure,
    plan: plan.summary === undefined ? null : { summary: plan.summary, blocks: plan.blocks ?? [], gaps: plan.gaps ?? [] },
    pieces: pieces as UseCaseView['pieces'], questions: questions.filter((q) => q.status !== 'withdrawn').map(questionView),
    findingId: u.findingId, createdAt: u.createdAt, updatedAt: u.updatedAt,
  };
}

/** The AI FDE's next step on a use case, as the engagement's Application principal, in its current stage. */
export async function queueUseCaseTask(db: Queryable, e: FdeEngagement, useCaseId: string,
  kind: 'compile_use_case' | 'build_use_case' | 'present_use_case' | 'propose_use_case_model', role: 'application' | 'ontology' = 'application'): Promise<void> {
  if (e.status !== 'active' && e.status !== 'paused') throw conflict(`the engagement is ${e.status}`, 'fde.not_active');
  const stage = await fdeStageRepo.latest(db, e.id, e.currentStage);
  // ENG-612: a use case's model change is the Ontology principal's (49.3); everything else the Application principal's.
  const principal = (await fdePrincipalRepo.listForEngagement(db, e.id)).find((p) => p.role === role && p.revokedAt === null);
  if (stage === undefined || principal === undefined) throw conflict(`the engagement has no ${role === 'ontology' ? 'Ontology' : 'Application'} principal to do this`, 'fde.no_principal');
  await fdeTaskRepo.insert(db, {
    id: uuidv7(), organisationId: e.organisationId, engagementId: e.id, stageId: stage.id, role, principalId: principal.id,
    connectionId: null, kind, inputRefs: { useCaseId } as never, maxAttempts: limitsOf(e.rateLimits).attemptsPerTask,
  });
}

export function createUseCases(deps: FdeDeps) {
  const pool = deps.databases.pool('control');
  const tx = <T>(ctx: Context, work: (db: Queryable) => Promise<T>) => inTransaction(pool, ctx.request, work);
  const viewOf = async (db: Queryable, u: FdeUseCase) => useCaseView(u, await fdeUseCaseQuestionRepo.listForUseCase(db, u.id),
    await fdeProposalRepo.statusesOf(db, piecesOf(u).map((p) => p.proposalId).filter((id): id is string => typeof id === 'string')));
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
        const wanted = q.phase === 'figure' ? ['confirming'] : ['asking', 'ready'];
        if (!wanted.includes(u.status)) throw conflict(`the use case is ${u.status}`, 'fde.use_case_not_waiting');
        const value = valueOf(q, answer);
        await fdeUseCaseQuestionRepo.update(db, q.id, { status: 'answered', answer: value as never, answeredBy: membershipId, answeredAt: new Date().toISOString() });
        const all = await fdeUseCaseQuestionRepo.listForUseCase(db, u.id);
        // A figure question counts only in the build round that asked it (an earlier round's answers are history).
        const round = (u.build as { round?: number }).round;
        const phase = all.filter((x) => x.phase === q.phase && x.status !== 'withdrawn' && (q.phase !== 'figure' || (x.figure as { round?: number } | null)?.round === round));
        const waiting = phase.some((x) => x.required && x.status === 'open');
        const e = await loadEngagement(db, u.engagementId);
        if (q.phase === 'before_build' && !waiting && u.status === 'asking') await fdeUseCaseRepo.update(db, u.id, { status: 'ready' });
        if (q.phase === 'figure' && !waiting) {
          // Every figure confirmed: present. One said to be wrong: back to ready, to build again with what was said.
          const wrong = phase.some((x) => x.status === 'answered' && x.answer !== true);
          if (wrong) {
            await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'figure');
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
        if (u.status !== 'ready') throw conflict(u.status === 'asking' ? 'a required question is still open' : `the use case is ${u.status}`, 'fde.use_case_not_ready');
        await fdeUseCaseQuestionRepo.withdrawOpen(db, u.id, 'figure');
        const built = await fdeUseCaseRepo.update(db, u.id, { status: 'building' });
        await queue(db, await loadEngagement(db, u.engagementId), u.id, 'build_use_case');
        await recordEvent(db, { organisationId: u.organisationId, correlationId: ctx.correlationId, event: 'fde_use_case_build_requested', engagementId: u.engagementId,
          actor: { membershipId }, resource: { type: 'fde_use_case', id: u.id } });
        return viewOf(db, built!);
      });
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

/** An answer of the question's kind: a number, yes or no, one of its choices, or text. */
function valueOf(q: FdeUseCaseQuestion, answer: string | number | boolean): string | number | boolean {
  const refuse = (why: string) => new AppError('validation', why, { code: 'fde.answer_invalid' });
  // A figure is confirmed (yes), or said to be wrong in words: what it should be, or how it is worked out.
  if (q.phase === 'figure') {
    if (answer === true || (typeof answer === 'string' && answer.trim() !== '')) return answer;
    throw refuse('confirm the figure, or say what it should be or how it is worked out');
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
