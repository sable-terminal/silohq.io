// Ask (spec 36): threads and turns over the compile stage and the federated engine.
//
// A turn, in the order the spec makes the security property (36.2): the question and the
// thread's context go to compile, which owns vocabulary, the model call, validation, the
// plan, bounds and the charge; a plan is executed under the asker's own access; the turn
// records the finished outcome. Ask never picks between candidates (36.3): a clarification
// is a reply, and the next turn names the candidate chosen. Ask never writes; proposing an
// Action is a draft a person submits (not built here: the actions service owns the form).
//
// A turn keeps the outcome and references only (36.8). The data plane result expires with
// its TTL; re-running an answered turn is unmetered. Charging is metering's, through
// compile: a refusal and a clarification are free, the compile after a choice is charged
// once, a rephrase inside the window is charged once across both (36.10).

import { effectiveWebPolicy, withinDomains, type EffectiveWebPolicy } from './webPolicy.service.ts';
import { webQueryOf } from './webQuery.service.ts';
import { documentContextFor, keptDocuments, type DocumentContext, type DocumentSearch } from './documents.service.ts';
import type { WebResult, WebSearch } from '../../infra/webSearch.infra.ts';
import type {
  ClarificationOption, StoredScope, ThreadScope, ThreadView, TurnView,
} from '../../contracts/ask/thread.contract.ts';
import type { AskEventName } from '../../contracts/ask/events.contract.ts';
import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { authorise, listPermittedScopes, resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { getLineage } from '../../contracts/lineage/lineage.contract.ts';
import { getFinding } from '../../contracts/recognition/finding.contract.ts';
import { saveScenario } from '../../contracts/simulation/scenario.contract.ts';
import type { PendingTurnView, ToolSubject } from '../../contracts/ask/thread.contract.ts';
import { listPipelines } from '../../contracts/workspace/pipeline.contract.ts';
import { searchBlocks } from '../../contracts/workspace/registry.contract.ts';
import { computation as computationSchema, computeDocument, REPAIRABLE, type ComputeOutcome } from '../../contracts/workspace/compute.contract.ts';
import type { ComputedView } from '../../contracts/ask/thread.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { askProgressKeys, askReplyKeys, type ASK_STAGES } from '../../infra/keyspaces.infra.ts';
import { LIMITS } from '../../config/limits.config.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import { inTransaction, type Databases, type Queryable, type RequestContext } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { AskThread } from '../../models/workspace/askThread.model.ts';
import type { AskTurn } from '../../models/workspace/askTurn.model.ts';
import { compiledManifestRepo, objectSetRepo } from '../../repos/ontology/index.repo.ts';
import { outboxRepo } from '../../repos/platform/index.repo.ts';
import { aiAgentRepo, analysisStepRepo, askArtifactRepo, askCheckRepo, askCheckRunRepo, askPendingTurnRepo, askThreadRepo, askTurnRepo, askWebPolicyRepo, workRunRepo } from '../../repos/workspace/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/index.repo.ts';
import type { AskPendingTurn } from '../../models/workspace/askPendingTurn.model.ts';
import type { BackgroundJob } from '../../models/platform/backgroundJob.model.ts';
import { enqueueJob, jobView, type JobHandler, type JobReferences } from '../jobs/jobs.service.ts';
import type { AskCheck } from '../../models/workspace/askCheck.model.ts';
import type { AskCheckRun } from '../../models/workspace/askCheckRun.model.ts';
import { CHECK_RUN_STALE_MS, MAX_ASK_CHECKS } from '../../contracts/ask/check.contract.ts';
import type { AiAgent } from '../../models/workspace/aiAgent.model.ts';
import { aiAgentHeld } from '../workspace/aiAgents.service.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { comparePlans, compileQuestion, draftPlanTable, EFFORTS, openPlanValues, runPlanBehind, type Effort } from '../../contracts/compile/compile.contract.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { CompileOutcome, CompileRequest, QueryEngine } from '../workspace/queryEngine.service.ts';
import type { QuestionVault } from './questionVault.service.ts';
import {
  appendAsked, describeOps, madeAt, makeDocument, makeForTurn, openFor, openThingOf, prepareEdit, prepareForAnswer, prepareReplace, replaced, type PreparedChange,
} from './artifacts.service.ts';
import { changesAt } from './changes.service.ts';


/** A thread's name until a person names it or its first answer does (D377). */
const NEW_THREAD = 'New thread';
export interface AskDeps {
  databases: Databases;
  services: ServiceClient;
  logger: Logger;
  engine: QueryEngine;
  vault: QuestionVault;
  /** Ask's web context (36.7); absent where the cell has no provider (and always in the sovereign build). */
  webSearch?: WebSearch | undefined;
  /** Ask's document context (D313): the asker's own files, through Files. */
  documents?: DocumentSearch | undefined;
  /** Where a question's stages are kept while it runs (D344); absent, none are. */
  progress?: RedisStore | undefined;
  /**
   * Background work (4 Dec 2026): where what an answer worked out after its request returned says once is kept while its
   * result is (askReplyKeys); absent, it is said only to whoever waited.
   */
  kept?: RedisStore | undefined;
  /** Background work: looks for waiting questions now (Ask's worker), after one is recorded. */
  wake?: (() => void) | undefined;
}

/** Background work (4 Dec 2026): a question answered by its job, under the id and with the sealed question it waited with. */
export interface Reserved {
  turnId: string;
  sealed: Buffer | null;
  /** How far it has got, as the job records it. */
  stage(stage: string): Promise<void>;
  /** Aborts when the asker cancels or the job stops: checked at each stage. */
  signal: AbortSignal;
}

type AskStage = (typeof ASK_STAGES)[number];

/** Notes a stage reached, for the asker's page; best effort: a failure here never fails the question. */
async function reached(deps: AskDeps, me: Member, progressId: string | undefined, stage: AskStage, planId?: string): Promise<void> {
  if (deps.progress === undefined || progressId === undefined) return;
  try {
    const key = askProgressKeys.key(me.organisationId, { membershipId: me.membershipId, progressId });
    const held = await deps.progress.read(askProgressKeys, key);
    const stages = (held?.stages ?? []).filter((s) => s.stage !== stage);
    await deps.progress.put(askProgressKeys, key, {
      stages: [...stages, { stage, at: new Date().toISOString() }], ...(planId !== undefined ? { planId } : held?.planId !== undefined ? { planId: held.planId } : {}),
    });
  } catch {
    deps.logger.warn('a question\'s progress was not recorded', { event: 'ask.progress_unrecorded', organisationId: me.organisationId, reason: stage });
  }
}

/** How far the asker's question has got: the stages reached, in order. */
export async function progressOf(deps: AskDeps, ctx: Context, progressId: string): Promise<{ stages: { stage: AskStage; at: string }[]; planId?: string }> {
  const me = member(ctx);
  if (deps.progress === undefined) return { stages: [] };
  const held = await deps.progress.read(askProgressKeys, askProgressKeys.key(me.organisationId, { membershipId: me.membershipId, progressId }));
  return { stages: held?.stages ?? [], ...(held?.planId === undefined ? {} : { planId: held.planId }) };
}

export interface OutsideContext {
  status: 'ok' | 'unavailable';
  query: string;
  retrievedAt: string;
  results: WebResult[];
}

/**
 * Outside context for an answer (36.7): only after an answer exists, only where the cell has
 * a provider and the organisation has not turned it off, only for a query with no literal in
 * it. A failed search is stated as unavailable; the answer stands either way.
 */
async function outsideContextFor(deps: AskDeps, question: string, policy: EffectiveWebPolicy): Promise<OutsideContext | null> {
  if (deps.webSearch === undefined || !policy.enabled) return null;
  const query = webQueryOf(question);
  if (query === null) return null;
  const retrievedAt = new Date().toISOString();
  try {
    return { status: 'ok', query, retrievedAt, results: withinDomains(await deps.webSearch.search(query), policy) };
  } catch (error) {
    deps.logger.warn('web search was unavailable for an answer', { event: 'ask.web_unavailable', ...(isAppError(error) ? { errorCode: error.code } : {}) });
    return { status: 'unavailable', query, retrievedAt, results: [] };
  }
}

/**
 * ask.web.manage at a scope (36.7; D89): on or off there, with domain lists. Turning it on in a
 * scope holding marked data needs coverOverride, and the admin must satisfy every marking held
 * there now; those are kept as covered.
 */
export async function setWebScopePolicy(deps: AskDeps, ctx: Context, scopeId: string, input: {
  enabled: boolean; allowedDomains: string[]; blockedDomains: string[]; coverMarkedData: boolean;
}) {
  const me = member(ctx);
  const decision = await deps.services.call(authorise, { body: { permission: 'ask.web.manage', scopeId } }, { request: ctx.request, correlationId: ctx.correlationId });
  if (decision.decision !== 'allow') throw new AppError('forbidden', 'you may not manage web context here', { code: 'ask.not_permitted' });
  const pool = deps.databases.pool('control');
  const held = await inTransaction(pool, me.request, (db) => askWebPolicyRepo.markingsHeldIn(db, scopeId), { readOnly: true });
  let covered: string[] = [];
  if (input.enabled && input.coverMarkedData && held.length > 0) {
    const access = await deps.services.call(resolveAccess, { body: { markings: held } }, { request: ctx.request, correlationId: ctx.correlationId });
    if (held.some((m) => !access.markings.some((x) => x.id === m && x.satisfied))) {
      throw new AppError('forbidden', 'only an admin who holds every marking in this scope turns web context on despite it', { code: 'ask.web_marking_unsatisfied' });
    }
    covered = held;
  }
  return inTransaction(pool, me.request, async (db) => {
    const row = await askWebPolicyRepo.upsert(db, {
      id: uuidv7(), organisationId: me.organisationId, scopeId, enabled: input.enabled,
      allowedDomains: [...new Set(input.allowedDomains)], blockedDomains: [...new Set(input.blockedDomains)],
      markedOverrideMarkings: covered, overrideBy: covered.length > 0 ? me.membershipId : null, updatedBy: me.membershipId,
    });
    await recordEvent(db, me, ctx.correlationId, 'ask_web_policy_changed', { type: 'scope', id: scopeId }, {
      enabled: input.enabled, allowed: row.allowedDomains.length, blocked: row.blockedDomains.length, covered_markings: covered.length,
    });
    return {
      scopeId, enabled: row.enabled, allowedDomains: row.allowedDomains, blockedDomains: row.blockedDomains,
      markedData: held.length > 0, coveredMarkings: row.markedOverrideMarkings.length,
    };
  });
}

/**
 * The web context policy (36.7): the organisation's switch, for anyone in it, and the policies of
 * the scopes the reader may manage, each saying whether its scope holds marked data now.
 */
export async function readWebPolicy(deps: AskDeps, ctx: Context) {
  const me = member(ctx);
  const managed = await deps.services.call(listPermittedScopes, { body: { permission: 'ask.web.manage' } }, { request: ctx.request, correlationId: ctx.correlationId });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const organisation = await organisationRepo.findById(db, me.organisationId);
    const policies = managed.scopes.length === 0 ? [] : await askWebPolicyRepo.forScopes(db, managed.scopes.map((s) => s.id));
    return {
      enabled: organisation?.askWebEnabled === true, available: deps.webSearch !== undefined,
      scopes: policies.map((p) => ({
        scopeId: p.scopeId, enabled: p.enabled, allowedDomains: p.allowedDomains, blockedDomains: p.blockedDomains,
        markedData: p.markedData, coveredMarkings: p.markedOverrideMarkings.length, updatedBy: p.updatedBy, updatedAt: p.updatedAt,
      })),
    };
  }, { readOnly: true });
}

/** ask.web.manage (36.7): the organisation turns its web context off or on. */
export async function setWebPolicy(deps: AskDeps, ctx: Context, enabled: boolean): Promise<{ enabled: boolean; available: boolean }> {
  const me = member(ctx);
  await demand(deps, ctx, 'ask.web.manage');
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const organisation = await organisationRepo.findById(db, me.organisationId);
    if (organisation?.askWebEnabled !== enabled) {
      await organisationRepo.update(db, me.organisationId, { askWebEnabled: enabled, version: (organisation?.version ?? 0) + 1 });
      await recordEvent(db, me, ctx.correlationId, 'ask_web_policy_changed', { type: 'organisation', id: me.organisationId }, { enabled });
    }
    return { enabled, available: deps.webSearch !== undefined };
  });
}

export type Context = Pick<HandlerContext, 'request' | 'correlationId'> & { idempotencyKey?: string | undefined };

export interface Member { organisationId: string; membershipId: string; request: RequestContext }

export function member(ctx: Context): Member {
  const { organisationId, membershipId } = ctx.request;
  if (membershipId === undefined) throw new AppError('forbidden', 'Ask is a member\'s', { code: 'ask.member_required' });
  return { organisationId: organisationId!, membershipId, request: ctx.request };
}

/** The effort a question is asked at: as the person set it, high where an older caller sent advanced, else medium. */
export const effortOf = (input: { effort?: Effort | undefined; advanced?: boolean | undefined }): Effort => input.effort ?? (input.advanced === true ? 'high' : 'medium');

/** Whether the asker holds a permission, without refusing. */
async function holds(deps: AskDeps, ctx: Context, permission: string): Promise<boolean> {
  const answer = await deps.services.call(authorise, { body: { permission } }, { request: ctx.request, correlationId: ctx.correlationId });
  return answer.decision === 'allow';
}

export async function demand(deps: AskDeps, ctx: Context, permission: string): Promise<void> {
  const answer = await deps.services.call(authorise, { body: { permission } }, { request: ctx.request, correlationId: ctx.correlationId });
  if (answer.decision !== 'allow') {
    throw new AppError('forbidden', `you do not hold ${permission}`, { code: 'ask.not_permitted', details: { permission } });
  }
}

export async function recordEvent(db: Queryable, me: Member, correlationId: string, event: AskEventName | 'ask_scope_widened' | 'web_search_sent',
  resource: { type: string; id: string }, detail: Record<string, string | number | boolean | null> = {}): Promise<void> {
  const payload = auditEventMessage.schema.parse({
    event, actor: { kind: 'membership', membershipId: me.membershipId }, subjectMembershipId: null, scopeId: null, resource,
    purposeSessionId: null, operatorAccessSessionId: null, ipHash: null, detail,
  });
  await outboxRepo.insert(db, {
    id: uuidv7(), organisationId: me.organisationId, topic: auditEventMessage.topic, orderingKey: me.organisationId,
    event: auditEventMessage.name, schemaVersion: auditEventMessage.version, payload, correlationId,
  });
}

const threadNotFound = (): AppError => new AppError('not_found', 'no such thread', { code: 'ask.thread_not_found' });

function scopeOf(thread: AskThread): StoredScope | null {
  return thread.scopeRef === null ? null : thread.scopeRef as StoredScope;
}

export function threadViewOf(thread: AskThread): ThreadView {
  return {
    id: thread.id, title: thread.title, scope: scopeOf(thread), savedViewId: thread.savedViewId, aiAgentId: thread.aiAgentId, turnCount: thread.lastSequence,
    createdAt: thread.createdAt, lastActivityAt: thread.lastActivityAt, archivedAt: thread.archivedAt,
  };
}

/** A chain's steps, recorded once per manifest (37.8). */
async function recordChainSteps(db: Queryable, organisationId: string, manifestId: string, steps: NonNullable<Extract<CompileOutcome, { outcome: 'plan' }>['chain']>): Promise<void> {
  await analysisStepRepo.insertMissing(db, steps.map((x) => ({
    id: uuidv7(), organisationId, manifestId, position: x.position, operation: x.operation, inputSteps: x.inputSteps,
    definition: x.step as never, outputKind: x.outputKind, bound: x.bound,
  })));
}

/** Of these turns, the answers compiled as chains (37.8): each one's step operations, by manifest. */
async function chainsOf(db: Queryable, turns: readonly AskTurn[]): Promise<Map<string, string[]>> {
  const ids = turns.filter((t) => t.outcome === 'answer' && t.manifestId !== null).map((t) => t.manifestId!);
  return compiledManifestRepo.analysisOperations(db, ids);
}

function turnViewOf(turn: AskTurn, extra: {
  narrowing?: string | null; incompleteSources?: string[]; draft?: TurnView['draft']; explanation?: TurnView['explanation'];
  chains?: ReadonlyMap<string, string[]>;
  /** The reply's document context, with its passages (the turn keeps references only). */
  documents?: DocumentContext | null;
  /** D386: the asker's message and Silo's reply (and a computation's, ENG-625), opened for them. */
  said?: Said | undefined;
  /** D418, D419: what Ask made or changed at each turn, by sequence. */
  made?: ReadonlyMap<number, { artifactId: string; version: number; change: 'made' | 'asked' }> | undefined;
  /** WS3: changes proposed from each turn's answer, by sequence. */
  changes?: ReadonlyMap<number, { mutationId: string; proposedAt: string }[]> | undefined;
  /** ENG-625: the computation it ran, with its result where it was worked out now. */
  computation?: ComputedView | null | undefined;
} = {}): TurnView {
  const operations = turn.outcome === 'answer' && turn.manifestId !== null ? extra.chains?.get(turn.manifestId) : undefined;
  const proposed = turn.proposal as ({ kind?: string } & Record<string, unknown>) | null;
  const { kind: _kind, ...cron } = proposed?.kind === 'cron' ? proposed : { kind: undefined };
  return {
    proposal: proposed === null || proposed.kind === 'cron' || proposed.kind === 'pipeline_run' ? null : proposed as TurnView['proposal'],
    cron: proposed?.kind === 'cron' ? cron as TurnView['cron'] : null,
    pipelineRun: proposed?.kind === 'pipeline_run' ? { pipelineId: String(proposed['pipelineId']), name: String(proposed['name']) } : null,
    subject: (turn.subject ?? null) as TurnView['subject'],
    scenarioId: turn.scenarioId,
    ...(extra.explanation === undefined ? {} : { explanation: extra.explanation }),
    ...(extra.draft === undefined ? {} : { draft: extra.draft }),
    outsideContext: (turn.outsideContext ?? null) as TurnView['outsideContext'],
    documentContext: extra.documents !== undefined ? extra.documents : (turn.documentContext ?? null) as TurnView['documentContext'],
    id: turn.id, sequence: turn.sequence, outcome: turn.outcome, tool: turn.tool as TurnView['tool'], manifestId: turn.manifestId,
    chain: operations === undefined ? null : { operations: operations as NonNullable<TurnView['chain']>['operations'] },
    refusalReason: turn.refusalReason, narrowing: extra.narrowing ?? null,
    clarificationOptions: turn.clarificationOptions === null ? null : turn.clarificationOptions as ClarificationOption[],
    resultRef: turn.resultRef, incompleteSources: extra.incompleteSources ?? [], tokensCharged: turn.tokensCharged,
    questionRetained: turn.question !== null, createdAt: turn.createdAt,
    question: extra.said?.question ?? null, reply: extra.said?.reply ?? null,
    made: extra.made?.get(turn.sequence) ?? null,
    changes: extra.changes?.get(turn.sequence) ?? [],
    computation: extra.computation ?? extra.said?.computation ?? null,
  };
}

/** D386: each turn's question and reply, opened for its asker (the turns are theirs: ownThread checked). */
async function said(deps: AskDeps, organisationId: string, turns: readonly AskTurn[]): Promise<Map<string, Said>> {
  const opened = await deps.vault.open(organisationId, turns.flatMap((t) => [
    { turnId: t.id, column: 'question' as const, sealed: t.question }, { turnId: t.id, column: 'reply' as const, sealed: t.reply },
    { turnId: t.id, column: 'computation' as const, sealed: t.computation },
  ]));
  return new Map(turns.map((t, i) => [t.id, {
    question: opened[i * 3] ?? null, reply: opened[i * 3 + 1] ?? null, computation: computedOf(opened[i * 3 + 2] ?? null),
  }]));
}

/** D386, ENG-625: what a turn said, opened for its asker: the question, the reply, and a computation's (without its result). */
interface Said { question: string | null; reply: string | null; computation?: ComputedView | null | undefined }

/** A kept computation, as its view: its result is never kept, so none until it is worked out again. */
function computedOf(text: string | null): ComputedView | null {
  if (text === null) return null;
  try {
    const { draft: _draft, ...kept } = JSON.parse(text) as KeptComputation;
    return { ...kept, computation: computationSchema.parse(kept.computation), result: null };
  } catch {
    return null;
  }
}

/** What a turn said, as the model reads the conversation: the person's words, and Silo's reply or what it did (never a value it read). */
function conversationOf(turns: readonly AskTurn[], opened: ReadonlyMap<string, Said>): { by: 'person' | 'silo'; text: string }[] {
  const lines: { by: 'person' | 'silo'; text: string }[] = [];
  for (const t of turns) {
    const o = opened.get(t.id);
    if (o?.question) lines.push({ by: 'person', text: o.question.slice(0, 4_000) });
    const did = t.outcome === 'reply' ? o?.reply ?? null
      : t.outcome === 'edit' ? `(changed what it had made, open beside the conversation: ${o?.reply ?? 'as asked'})`
      : t.outcome === 'answer' && t.computation !== null ? '(worked it out from the organisation\'s data with a computation, checked before it was shown)'
      : t.outcome === 'answer' ? '(answered it from the organisation\'s data, as its earlier plan in this thread says)'
        : t.outcome === 'clarification' ? '(asked which of several things they meant)'
          : t.outcome === 'proposal' ? '(proposed a change for them to submit)'
            : `(could not answer it from their data: ${t.refusalReason?.replaceAll('_', ' ') ?? 'refused'})`;
    if (did) lines.push({ by: 'silo', text: did.slice(0, 4_000) });
  }
  return lines.slice(-20);
}

/** Scope crosses as references; a saved object set must be the person's or shared, like any other read of it. */
async function checkScope(db: Queryable, me: Member, scope: ThreadScope | null | undefined): Promise<void> {
  if (scope?.kind !== 'object_set') return;
  const set = await objectSetRepo.findById(db, scope.objectSetId);
  if (!set || set.archivedAt !== null || (set.ownerMembershipId !== me.membershipId && set.visibility !== 'shared')) {
    throw new AppError('not_found', 'no such object set', { code: 'ask.scope_not_found' });
  }
}

/**
 * An AI agent the person may ask (D236): their own, or one shared with them live under its
 * owner's policy, and not archived. Checked when a thread is made with it and at every question,
 * so a share revoked or an agent archived stops the next question.
 */
async function askableAiAgent(db: Queryable, me: Member, id: string, inThread: boolean): Promise<AiAgent> {
  const a = await aiAgentRepo.findById(db, id);
  const held = a === undefined ? undefined : await aiAgentHeld(db, a, me.membershipId);
  if (a === undefined || held === undefined) {
    throw inThread
      ? new AppError('forbidden', 'this thread\'s AI agent is no longer available to you', { code: 'ask.ai_agent_unavailable' })
      : new AppError('not_found', 'no such AI agent', { code: 'ask.ai_agent_not_found' });
  }
  if (a.archivedAt !== null) throw new AppError('conflict', 'this AI agent is archived and is asked no more', { code: 'ask.ai_agent_archived' });
  return a;
}

const TOOL_WORDS: Readonly<Record<AiAgent['tools'][number], string>> = {
  answer: 'answer questions', find_objects: 'find objects', propose_action: 'propose changes', propose_cron: 'propose Crons',
  run_pipeline: 'offer your pipelines to run',
};

export async function ownThread(db: Queryable, me: Member, threadId: string, lock: boolean): Promise<AskThread> {
  const thread = lock ? await askThreadRepo.findForUpdate(db, threadId) : await askThreadRepo.findById(db, threadId);
  // A thread is private and never shared (36.8).
  if (!thread || thread.ownerMembershipId !== me.membershipId) throw threadNotFound();
  return thread;
}

// ----------------------------------------------------------------------------- threads

export async function createThread(deps: AskDeps, ctx: Context,
  input: { title?: string | undefined; scope?: ThreadScope | undefined; aiAgentId?: string | undefined }): Promise<ThreadView> {
  const me = member(ctx);
  await demand(deps, ctx, 'query.compile');
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await checkScope(db, me, input.scope);
    const agent = input.aiAgentId === undefined ? undefined : await askableAiAgent(db, me, input.aiAgentId, false);
    const thread = await askThreadRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, title: input.title ?? agent?.name ?? NEW_THREAD,
      scopeKind: input.scope?.kind ?? null, scopeRef: input.scope ?? null, aiAgentId: agent?.id ?? null,
    });
    return threadViewOf(thread);
  });
}

export async function readThread(deps: AskDeps, ctx: Context, threadId: string): Promise<ThreadView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => threadViewOf(await ownThread(db, me, threadId, false)),
    { readOnly: true });
}

/** ENG-776: the values the asker's own turn was answered with, opened for them alone (the thread is theirs only). */
export async function readTurnValues(deps: AskDeps, ctx: Context, threadId: string, sequence: number): Promise<{ values: Record<string, unknown> }> {
  const me = member(ctx);
  const turn = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    return askTurnRepo.findBySequence(db, thread.id, sequence);
  }, { readOnly: true });
  if (turn === undefined || turn.manifestId === null) return { values: {} };
  const opened = await deps.services.call(openPlanValues, { params: { bindingId: turn.id }, body: { planId: turn.manifestId } },
    { request: me.request, correlationId: ctx.correlationId });
  return { values: opened.parameters };
}

export async function listThreads(deps: AskDeps, ctx: Context, input: { search?: string | undefined; archived: boolean; limit: number })
  : Promise<ThreadView[]> {
  const me = member(ctx);
  const { threads, firsts, answering, contents } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const owned = await askThreadRepo.listOwned(db, me.membershipId, input);
    // A thread no answer named is listed by its first question, opened for its owner here and never kept opened.
    const unnamed = owned.filter((t) => t.title === NEW_THREAD && t.lastSequence > 0);
    const found = await Promise.all(unnamed.map((t) => askTurnRepo.findBySequence(db, t.id, 1)));
    const ids = owned.map((t) => t.id);
    return {
      threads: owned, firsts: found.filter((t): t is AskTurn => t !== undefined), answering: await askPendingTurnRepo.answering(db, ids),
      contents: { turns: await askTurnRepo.contentsOf(db, ids), artifacts: await askArtifactRepo.shownIn(db, ids), work: await workRunRepo.countForThreads(db, ids) },
    };
  }, { readOnly: true });
  const opened = firsts.length === 0 ? new Map<string, { question: string | null }>() : await said(deps, me.organisationId, firsts);
  const openingOf = new Map(firsts.map((t) => [t.threadId, opened.get(t.id)?.question ?? null]));
  return threads.map((t) => {
    const opening = openingOf.get(t.id);
    return {
      ...threadViewOf(t), ...(answering.has(t.id) ? { answering: true } : {}),
      ...(opening == null ? {} : { opening: opening.length > 80 ? `${opening.slice(0, 79).trimEnd()}…` : opening }),
      workspace: workspaceOf(t.id, contents),
    };
  });
}

/** WS1: a thread as a workspace, by what it holds: counts, never values, and its kind from them. */
export function workspaceOf(threadId: string, contents: {
  turns: readonly { threadId: string; tool: string; outcome: string; n: number }[];
  artifacts: readonly { threadId: string; outline: unknown; kept: boolean }[]; work: readonly { threadId: string; n: number }[];
}): NonNullable<ThreadView['workspace']> {
  const turns = contents.turns.filter((x) => x.threadId === threadId);
  const sum = (f: (x: (typeof turns)[number]) => boolean) => turns.filter(f).reduce((n, x) => n + x.n, 0);
  const artifacts = contents.artifacts.filter((a) => a.threadId === threadId);
  const documents = artifacts.filter((a) => ((a.outline as { blocks?: { kind: string }[] } | null)?.blocks ?? []).some((b) => b.kind === 'text')).length;
  const out = {
    answers: sum((x) => x.outcome === 'answer'), findings: sum((x) => x.tool === 'explain_finding'), scenarios: sum((x) => x.tool === 'start_scenario'),
    proposals: sum((x) => x.outcome === 'proposal'), documents, kept: artifacts.filter((a) => a.kept).length,
    work: contents.work.find((x) => x.threadId === threadId)?.n ?? 0,
  };
  const kind = out.proposals > 0 ? 'action' as const : out.scenarios > 0 ? 'simulation' as const : out.work > 0 ? 'work' as const
    : out.documents + out.kept > 0 ? 'report' as const : out.findings > 0 ? 'investigation' as const : out.answers > 0 ? 'analysis' as const : 'conversation' as const;
  return { kind, ...out };
}

export async function getThread(deps: AskDeps, ctx: Context, threadId: string): Promise<{ thread: ThreadView; turns: TurnView[]; pending: PendingTurnView | null }> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    const turns = await askTurnRepo.listForThread(db, thread.id);
    const chains = await chainsOf(db, turns);
    return { thread, turns, chains, made: await madeAt(db, thread.id), changes: await changesAt(db, thread.id), waiting: await waitingIn(deps, db, me, thread.id) };
  }, { readOnly: true }).then(async ({ thread, turns, chains, made, changes, waiting }) => {
    const opened = await said(deps, me.organisationId, turns);
    // Background work: what each recent answer said once, and the question still waiting, opened for its asker.
    const kept = await keptReplies(deps, me.organisationId, turns);
    const [question] = waiting === null ? [null] : await deps.vault.open(me.organisationId, [{ turnId: waiting.pending.id, column: 'question', sealed: waiting.pending.question }]);
    return {
      thread: { ...threadViewOf(thread), ...(waiting !== null && active(waiting.job) ? { answering: true } : {}) },
      turns: turns.map((t) => ({ ...turnViewOf(t, { chains, said: opened.get(t.id), made, changes }), ...kept.get(t.id) })),
      pending: waiting === null ? null : pendingViewOf(waiting.pending, question ?? null, waiting.job),
    };
  });
}

export async function renameThread(deps: AskDeps, ctx: Context, threadId: string, title: string): Promise<ThreadView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    if (thread.savedViewId !== null) {
      throw new AppError('conflict', 'a saved view\'s thread takes the view\'s name; rename the view', { code: 'ask.thread_is_view' });
    }
    return threadViewOf((await askThreadRepo.update(db, thread.id, { title }))!);
  });
}

export async function archiveThread(deps: AskDeps, ctx: Context, threadId: string): Promise<ThreadView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    if (thread.savedViewId !== null) throw new AppError('conflict', 'a saved view\'s thread goes with the view', { code: 'ask.thread_is_view' });
    if (thread.archivedAt !== null) return threadViewOf(thread);
    const updated = (await askThreadRepo.update(db, thread.id, { archivedAt: new Date().toISOString() }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_thread_archived', { type: 'ask_thread', id: thread.id });
    return threadViewOf(updated);
  });
}

/** Widening (or narrowing) the scope is recorded on the thread and audited (33.6). */
export async function setScope(deps: AskDeps, ctx: Context, threadId: string, scope: ThreadScope | null): Promise<ThreadView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    if (thread.savedViewId !== null) throw new AppError('conflict', 'a saved view\'s thread is scoped to the view', { code: 'ask.thread_is_view' });
    await checkScope(db, me, scope);
    const updated = (await askThreadRepo.update(db, thread.id, { scopeKind: scope?.kind ?? null, scopeRef: scope ?? null }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_scope_widened', { type: 'ask_thread', id: thread.id }, {
      from: thread.scopeKind, to: scope?.kind ?? null,
    });
    return threadViewOf(updated);
  });
}

// ----------------------------------------------------------------------------- turns

export interface AskInput {
  question: string;
  tool: 'answer' | 'find_objects' | 'propose_action' | 'propose_cron' | 'explain_finding' | 'explain_lineage' | 'open_clone' | 'start_scenario';
  subject?: ToolSubject | undefined;
  clarification?: { sequence: number; optionId: string } | undefined;
  rephrases?: { sequence: number } | undefined;
  /** How hard to work on it, as the person set it; absent, medium (or high where an older caller sent advanced). */
  effort?: Effort | undefined;
  /** Before effort: true asks as high effort does. */
  advanced: boolean;
  /** The asker's page's id for this question, to read how far it has got (D344). */
  progressId?: string | undefined;
  /** D419: what Ask made, open beside the conversation, that the question may change. */
  artifactId?: string | undefined;
}

// A run refused for a reason the asker can act on is a refusal, never an answer without a result (D400: a system unreachable).
const RUN_REFUSALS = { bound_exceeded: 'bound_exceeded', capability_missing: 'capability_missing', unsupported: 'unsupported', unavailable: 'source_unavailable', no_match: 'no_match' } as const;

// ----------------------------------------------------------------------------- computations (ENG-625)

/** Attempts at a computation, at most: the first, and two written again after a failure the model can put right. */
const MAX_COMPUTE_ATTEMPTS = 3;

/** The organisation's own registered blocks that take tables and give one, for a computation to use; none where the asker may not use blocks. */
async function blocksFor(deps: AskDeps, caller: { request: Member['request']; correlationId: string }): Promise<NonNullable<CompileRequest['blocks']>> {
  const found = await deps.services.call(searchBlocks, { query: { runnable: 'true' } }, caller).catch(() => ({ blocks: [] as never[] }));
  const port = (p: { name: string; type: { kind: string; columns?: { name: string }[] | undefined } }) =>
    `${p.name}: a ${p.type.kind}${p.type.kind === 'table' && p.type.columns !== undefined ? ` with columns ${p.type.columns.map((c) => c.name).join(', ')}` : ''}`;
  return found.blocks
    .filter((b) => (b.origin === 'developer' || b.origin === 'fde' || b.origin === 'composite') && b.contract.inputs.length > 0
      && b.contract.inputs.every((p) => p.type.kind === 'table') && b.contract.outputs.some((p) => p.type.kind === 'table'))
    .slice(0, 50)
    .map((b) => ({ name: b.ref, purpose: b.purpose.slice(0, 500), takes: b.contract.inputs.map(port), gives: b.contract.outputs.map(port), settings: b.contract.params }));
}

/** What a computed turn keeps, sealed: all of its view but the result, and the model's draft for a repair. */
type KeptComputation = Omit<ComputedView, 'result'> & { draft: Record<string, unknown> };

const viewOfRun = (purpose: string, c: ComputedView['computation'], attempts: ComputedView['attempts'], ran: ComputeOutcome): ComputedView => ({
  purpose, computation: c, attempts, checks: ran.checks, inputs: ran.inputs, codeRuns: ran.codeRuns,
  connectionIds: ran.ok ? ran.connectionIds : [], result: ran.ok ? { columns: ran.columns, rows: ran.rows, total: ran.total, visual: ran.visual } : null,
});
const keptOf = (view: ComputedView, draft: Record<string, unknown>): KeptComputation => {
  const { result: _result, ...rest } = view;
  return { ...rest, draft };
};

/**
 * A question that needs working out (ENG-625): its computation run as the asker and checked; one that fails for a cause
 * the model can put right (understanding, design, implementation) written again with why, in names and structure only,
 * at most MAX_COMPUTE_ATTEMPTS in all; one that cannot be put right said as it is. Never shown unless it passed.
 */
async function workOut(deps: AskDeps, caller: { request: Member['request']; correlationId: string }, first: Extract<CompileOutcome, { outcome: 'computation' }>,
  again: (repair: NonNullable<CompileRequest['repair']>) => Promise<CompileOutcome>, at: (stage: AskStage) => Promise<void>)
  : Promise<{ ok: boolean; view: ComputedView; kept: KeptComputation; tokensCharged: number }> {
  let current = first;
  let tokensCharged = first.tokensCharged;
  const attempts: ComputedView['attempts'] = [];
  for (let attempt = 1; ; attempt++) {
    await at('computing');
    const ran = await deps.services.call(computeDocument, { body: current.computation }, caller);
    attempts.push({ attempt, ms: ran.ms, failure: ran.ok ? null : { class: ran.failure.class, message: ran.failure.message, step: ran.failure.step } });
    const view = viewOfRun(current.purpose, current.computation, [...attempts], ran);
    if (ran.ok) return { ok: true, view, kept: keptOf(view, current.draft), tokensCharged };
    if (!REPAIRABLE.includes(ran.failure.class) || attempt >= MAX_COMPUTE_ATTEMPTS) return { ok: false, view, kept: keptOf(view, current.draft), tokensCharged };
    await at('repairing');
    const next = await again({ draft: current.draft, failure: { class: ran.failure.class, hint: ran.failure.hint.slice(0, 2_000), step: ran.failure.step }, attempt: attempt + 1 });
    if (next.outcome !== 'computation') {
      // Not written again (the model unavailable, the budget spent): what was tried is said, and why it stopped.
      const why = next.outcome === 'refusal' ? `it could not be written again: ${next.narrowing ?? next.reason.replaceAll('_', ' ')}` : 'it could not be written again';
      const stopped = { ...view, attempts: [...attempts, { attempt: attempt + 1, ms: 0, failure: { class: ran.failure.class, message: why, step: null } }] };
      return { ok: false, view: stopped, kept: keptOf(stopped, current.draft), tokensCharged };
    }
    tokensCharged += next.tokensCharged;
    current = next;
  }
}

export async function ask(deps: AskDeps, ctx: Context, threadId: string, input: AskInput, reserved?: Reserved, part?: true): Promise<{ thread: ThreadView; turn: TurnView }> {
  if (input.tool === 'start_scenario') return startScenario(deps, ctx, threadId, input as AskInput & { subject: ToolSubject }, reserved);
  if (input.subject !== undefined) return explainOrOpen(deps, ctx, threadId, input as AskInput & { subject: ToolSubject }, reserved);
  const me = member(ctx);
  // Each stage reached: for the asker's page (D344), and for a job, its own record; a job cancelled stops here.
  const at = async (stage: AskStage, planId?: string) => {
    if (reserved?.signal.aborted === true) throw reserved.signal.reason;
    await reached(deps, me, input.progressId, stage, planId);
    await reserved?.stage(stage);
  };
  await demand(deps, ctx, 'query.compile');
  // High effort answers in steps where the asker holds query.advanced; without it, the strongest model still answers, in one plan.
  const effort = effortOf(input);
  const chains = effort === 'high' && await holds(deps, ctx, 'query.advanced');
  const pool = deps.databases.pool('control');
  await at('context');

  // The thread's context, read before the model is called (no lock held across it).
  const context = await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    if (thread.archivedAt !== null) throw new AppError('conflict', 'this thread is archived', { code: 'ask.thread_archived' });
    // Asked of an AI agent (D236): still the person's to ask, and only with a tool it allows.
    const aiAgent = thread.aiAgentId === null ? undefined : await askableAiAgent(db, me, thread.aiAgentId, true);
    if (aiAgent !== undefined && !(aiAgent.tools as string[]).includes(input.tool)) {
      throw new AppError('validation', `this AI agent may not ${TOOL_WORDS[input.tool as keyof typeof TOOL_WORDS] ?? input.tool}`, {
        code: 'ask.ai_agent_tool', details: { tool: input.tool },
      });
    }
    let chosen: ClarificationOption | undefined;
    let rejected: ClarificationOption[] = [];
    if (input.clarification !== undefined) {
      const offered = await askTurnRepo.findBySequence(db, thread.id, input.clarification.sequence);
      const options = offered?.outcome === 'clarification' ? offered.clarificationOptions as ClarificationOption[] : [];
      chosen = options.find((o) => o.id === input.clarification!.optionId);
      if (!chosen) throw new AppError('validation', 'choose one of the candidates that turn offered', { code: 'ask.clarification_unknown' });
      rejected = options.filter((o) => o !== chosen);
    }
    // A rephrase names an earlier turn of this thread that produced a plan: its compile is the one the window counts from.
    let rephraseOf: string | undefined;
    if (input.rephrases !== undefined) {
      const earlier = await askTurnRepo.findBySequence(db, thread.id, input.rephrases.sequence);
      if (earlier === undefined) throw new AppError('validation', 'that turn is not in this thread', { code: 'ask.rephrase_unknown' });
      rephraseOf = earlier.manifestId ?? undefined;
    }
    const turns = await askTurnRepo.listForThread(db, thread.id);
    // What a Cron proposed here would re-run (36.4): the thread's saved view, or its latest answer, to save as a view first (36.11).
    const latestAnswer = [...turns].reverse().find((t) => t.outcome === 'answer' && t.manifestId !== null && t.subject === null);
    const cronSubject = thread.savedViewId !== null ? { savedViewId: thread.savedViewId }
      : latestAnswer !== undefined ? { fromTurn: latestAnswer.sequence } : undefined;
    if (input.tool === 'propose_cron' && cronSubject === undefined) {
      throw new AppError('validation', 'a Cron re-runs a question: ask the question first, or ask from a saved view', { code: 'ask.cron_needs_question' });
    }
    const web = await effectiveWebPolicy(db, me.membershipId, (await organisationRepo.findById(db, me.organisationId))?.askWebEnabled === true);
    // D419: what Ask made that is open beside the conversation, the asker's, in this thread.
    const open = input.artifactId === undefined ? undefined : await openFor(deps, db, me, thread.id, input.artifactId);
    return {
      web, thread, chosen, rejected, rephraseOf, previousTurnId: turns.at(-1)?.id, cronSubject, aiAgent, open,
      priorManifestIds: await askTurnRepo.recentManifests(db, thread.id, 5), recent: turns.slice(-10),
    };
  }, { readOnly: true });
  // D386: the conversation so far, for the model: the person's words and Silo's replies.
  const conversation = conversationOf(context.recent, await said(deps, me.organisationId, context.recent));

  const turnId = reserved?.turnId ?? uuidv7();
  const caller = { request: me.request, correlationId: ctx.correlationId };
  // The question's retry key (the gateway scopes it to the member) makes the charge's key,
  // so a retried question is compiled and charged once.
  const chargeKey = `ask.${sha256(`${threadId}:${ctx.idempotencyKey ?? turnId}`).toString('hex').slice(0, 48)}`;
  await at('planning');
  // D393: the asker's own pipelines, by name, where the message may ask to run one (any trouble reading them leaves none).
  const mayRun = input.tool !== 'find_objects' && (context.aiAgent === undefined || context.aiAgent.tools.includes('run_pipeline'));
  // ENG-625: a question may be worked out by a computation (Ask's own answers, not an agent's), with the organisation's blocks.
  const computes = input.tool === 'answer' && context.aiAgent === undefined;
  const [pipelines, blocks] = await Promise.all([
    !mayRun ? [] : deps.services.call(listPipelines, { query: { archived: 'false', limit: 100 } }, caller)
      .then((r) => r.pipelines.map((p) => ({ id: p.id, name: p.name })), () => []),
    computes ? blocksFor(deps, caller) : [],
  ]);
  const request: CompileRequest = {
    // D399: the plan only, so it is shown in words while it is read; run below as the asker's question.
    execute: false,
    // The subject tools never reach compile (explainOrOpen); these are the compiled ones.
    // ENG-827: a document's part is written to stand on its own, so it is asked without the conversation before it: answered
    // as that question asked alone is (and, asked alone before, from the same plan, ENG-830).
    question: input.question, tool: input.tool as 'answer' | 'find_objects' | 'propose_action' | 'propose_cron', scope: scopeOf(context.thread),
    priorManifestIds: part === true ? [] : context.priorManifestIds,
    chosen: context.chosen, rejected: context.rejected, advanced: chains, effort, turnId, chargeKey, previousTurnId: context.previousTurnId,
    rephraseOf: context.rephraseOf, conversation: part === true ? [] : conversation, pipelines,
    ...(context.open === undefined ? {} : { open: openThingOf(context.open.outline) }),
    ...(context.aiAgent === undefined ? {} : {
      aiAgent: {
        id: context.aiAgent.id, name: context.aiAgent.name, brief: context.aiAgent.brief, objectTypeIds: context.aiAgent.objectTypeIds, tools: context.aiAgent.tools,
        actionTypeIds: context.aiAgent.actionTypeIds,
      },
    }),
    ...(computes ? { computes: true, blocks } : {}),
  };
  const first: CompileOutcome = await deps.engine.compile(request, caller);
  // ENG-827: a document asked for. Each part is asked first as a turn of its own, answered and checked as any question is
  // (the person sees Silo still asking meanwhile); then this turn says what was written, and the document is made from the
  // parts' answers. A part that asks for a document again is not answered as one.
  const document = first.outcome === 'document' && part !== true ? first : undefined;
  const sections = document === undefined ? undefined : await askParts(deps, ctx, threadId, input, document, at);
  let compiled: CompileOutcome = first.outcome !== 'document' ? first
    : part === true ? { outcome: 'refusal', reason: 'no_plan', narrowing: 'ask this part as one question about your records' }
      : { outcome: 'reply', text: documentReply(first, sections!), tokensCharged: first.tokensCharged, rephraseUncharged: first.rephraseUncharged };
  // ENG-625: worked out, checked, and written again where the model can put it right; its own charge key each time.
  const computed = compiled.outcome === 'computation'
    ? await workOut(deps, caller, compiled, (repair) => deps.engine.compile({ ...request, chargeKey: `${chargeKey}.${repair.attempt}`, repair }, caller), at)
    : undefined;
  // ENG-842: worked out in place of a refusal, and found nothing: the refusal, never "none" (a value no record holds is
  // refused, ENG-783; a plan that could not be made is not answered by an empty table).
  if (compiled.outcome === 'computation' && compiled.insteadOf !== undefined && computed?.ok === true && (computed.view.result?.total ?? 0) === 0) {
    compiled = { outcome: 'refusal', reason: compiled.insteadOf.reason, narrowing: compiled.insteadOf.narrowing };
  }

  // A plan runs under the asker's access (unless compile ran it already). A run the engine
  // cannot make now is still an answer: the plan is kept and re-running it later is free.
  let run: Awaited<ReturnType<QueryEngine['run']>> | undefined;
  // The values bound at compile are kept under the turn's id (a binding), so the plan replays with them.
  if (compiled.outcome === 'plan') {
    await at('reading', compiled.manifestId);
    run = compiled.ran ?? await deps.engine.run({ manifestId: compiled.manifestId, bindingId: turnId, trigger: 'authored' }, caller);
  }

  // Outside context runs only after an answer exists (36.7): never on a refusal or a clarification.
  const answered = compiled.outcome === 'plan' && !(run?.outcome === 'refused' && run.reason in RUN_REFUSALS);
  if (answered && context.web.enabled && deps.webSearch !== undefined) await at('web');
  const outside = answered ? await outsideContextFor(deps, input.question, context.web) : null;
  // D313: the asker's own documents, beside an answer, or where no figure answers the question.
  if ((answered || compiled.outcome === 'refusal') && deps.documents !== undefined) await at('documents');
  const documents = answered || compiled.outcome === 'refusal' ? await documentContextFor(deps, input.question, caller) : null;
  await at('recording');
  const sealed = reserved !== undefined ? reserved.sealed : await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: input.question });
  // D386: a reply is kept sealed as the question is; a build that keeps no questions keeps no replies, and says the reply once.
  const sealedReply = compiled.outcome === 'reply' && sealed !== null
    ? await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: compiled.text, column: 'reply' }) : null;
  // D419: a plan that asks one of the open thing's answers differently changes it (a version made by Ask), rather than
  // making a new one; an edit changes how it is shown or composed. Their words are sealed before the turn is recorded.
  const replacing = answered && compiled.outcome === 'plan' && compiled.replaces !== undefined && context.open !== undefined
    && context.open.outline.blocks.some((b) => b.kind === 'answer' && b.id === compiled.replaces) ? compiled.replaces : undefined;
  const change: PreparedChange | undefined = compiled.outcome === 'edit' && context.open !== undefined ? await prepareEdit(deps, me, context.open, compiled.ops)
    : replacing !== undefined ? await prepareReplace(deps, me, context.open!) : undefined;
  const describedEdit = compiled.outcome === 'edit' ? describeOps(compiled.ops) : undefined;
  const sealedEdit = describedEdit !== undefined && sealed !== null
    ? await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: describedEdit, column: 'reply' }) : null;
  // ENG-625: what a computation ran, sealed as the question is (a build that keeps no questions keeps none).
  const sealedComputation = computed !== undefined && sealed !== null
    ? await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: JSON.stringify(computed.kept), column: 'computation' }) : null;
  // D418: an answer opens as a thing of its own beside the conversation, its words sealed before the turn is recorded.
  // ENG-827: a document's part is shown in the document, not as a thing of its own beside the conversation.
  const artifact = answered && replacing === undefined && part !== true
    ? await prepareForAnswer(deps, me, compiled.outcome === 'plan' ? compiled.subject : undefined, input.question) : undefined;
  const recorded = await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    await withdrawn(db, reserved);
    const sequence = thread.lastSequence + 1;
    const now = new Date().toISOString();
    const base = {
      id: turnId, organisationId: me.organisationId, threadId: thread.id, sequence,
      question: sealed, questionPurgedAt: sealed === null ? now : null,
    };
    let turn: AskTurn;
    let narrowing: string | null = null;
    let incomplete: string[] = [];
    let draft: TurnView['draft'];
    const resource = { type: 'ask_thread', id: thread.id };
    // What was answered is recorded as answered: a proposal tool that came back with a plan answered a question.
    const answeredWith = input.tool === 'propose_action' || input.tool === 'propose_cron' ? 'answer' : input.tool;
    if (compiled.outcome === 'schedule' && context.cronSubject === undefined) {
      // A Cron asked for in a thread with nothing to re-run: a finished refusal saying what would succeed.
      narrowing = 'ask the question the Cron should re-run first, then ask for the schedule';
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'refusal', refusalReason: 'no_plan', tool: 'propose_cron' });
      await recordEvent(db, me, ctx.correlationId, 'ask_refused', resource, { sequence, reason: 'no_plan', at: 'cron_subject' });
    } else if (compiled.outcome === 'schedule') {
      // A Cron proposed (36.4): never saved here. The draft is createCron's body but its name; no record value, so kept whole.
      const s = compiled.schedule;
      const cron = {
        subject: context.cronSubject!, trigger: { schedule: s.schedule }, condition: s.condition,
        actions: [s.action === 'report' ? { kind: 'report' as const, format: 'csv' as const } : { kind: 'notify' as const, recipients: [] }], asWritten: s.asWritten,
      };
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'proposal', tool: 'propose_cron', tokensCharged: compiled.tokensCharged, proposal: { kind: 'cron', ...cron } as never,
        manifestId: 'fromTurn' in cron.subject ? (await askTurnRepo.findBySequence(db, thread.id, cron.subject.fromTurn))?.manifestId ?? null : null,
      });
      await recordEvent(db, me, ctx.correlationId, 'ask_cron_proposed', resource, {
        sequence, schedule: s.schedule, condition: s.condition?.operator ?? 'always', action: s.action,
        subject: 'savedViewId' in cron.subject ? 'saved_view' : 'turn', tokens_charged: compiled.tokensCharged,
      });
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
    } else if (compiled.outcome === 'intent') {
      // A change asked for (42.9, 36.4): never executed. The turn keeps how it would be made, as
      // references; the reply carries the Action form pre-filled, which a person submits.
      const i = compiled.intent;
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'proposal', manifestId: i.targetsPlanId, tool: 'propose_action', tokensCharged: compiled.tokensCharged,
        proposal: {
          objectTypeId: i.objectTypeId, operation: i.operation, properties: [...Object.keys(i.set), ...i.clear].sort(),
          candidates: i.candidates.map((c) => ({ actionTypeId: c.actionTypeId, actionTypeVersionId: c.actionTypeVersionId, displayName: c.displayName })),
          genericEdit: i.genericEdit,
        } as never,
      });
      draft = {
        candidates: i.candidates.map((c) => ({ actionTypeId: c.actionTypeId, parameters: c.parameters })),
        edit: i.genericEdit ? { objectTypeId: i.objectTypeId, operation: i.operation, set: i.set, clear: i.clear } : null,
      };
      // References and counts, never a value (36.13).
      await recordEvent(db, me, ctx.correlationId, 'ask_action_proposed', resource, {
        sequence, object_type_id: i.objectTypeId, operation: i.operation, candidates: i.candidates.length, generic_edit: i.genericEdit,
        manifest_id: i.targetsPlanId ?? 'none', tokens_charged: compiled.tokensCharged,
      });
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
    } else if (compiled.outcome === 'pipeline_run') {
      // D393: a pipeline of the asker's, offered to run; never run here. The asker runs it, as themselves.
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'proposal', tool: 'run_pipeline', tokensCharged: compiled.tokensCharged,
        proposal: { kind: 'pipeline_run', pipelineId: compiled.pipeline.id, name: compiled.pipeline.name } as never,
      });
      await recordEvent(db, me, ctx.correlationId, 'ask_pipeline_run_proposed', resource, { sequence, pipeline_id: compiled.pipeline.id, tokens_charged: compiled.tokensCharged });
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
    } else if (compiled.outcome === 'computation') {
      const done = computed!;
      // ENG-625: worked out and checked: an answer, its result in the reply only; or what was tried, said plainly.
      const c = done.view.computation.document;
      const counts = { sequence, attempts: done.view.attempts.length, inputs: c.inputs.length, steps: c.steps.length, code_steps: c.steps.filter((x) => x.op === 'code').length };
      if (done.ok) {
        turn = await askTurnRepo.insert(db, { ...base, outcome: 'answer', tool: answeredWith, tokensCharged: done.tokensCharged, computation: sealedComputation });
        await recordEvent(db, me, ctx.correlationId, 'ask_computed', resource, { ...counts, checks: done.view.checks.length, tokens_charged: done.tokensCharged });
      } else {
        turn = await askTurnRepo.insert(db, { ...base, outcome: 'refusal', refusalReason: 'computation_failed', tool: answeredWith, computation: sealedComputation });
        await recordEvent(db, me, ctx.correlationId, 'ask_computation_failed', resource, {
          ...counts, class: done.view.attempts.at(-1)?.failure?.class ?? 'design', tokens_charged_at_compile: done.tokensCharged,
        });
      }
    } else if (compiled.outcome === 'edit') {
      // D419: what is open beside the conversation changed as asked: a version made by Ask; nothing read from any system.
      if (change === undefined || change.outline === undefined || context.open === undefined) {
        throw new AppError('internal', 'an edit came back with nothing open to change', { code: 'ask.edit_without_open' });
      }
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'edit', reply: sealedEdit, tool: answeredWith, tokensCharged: compiled.tokensCharged });
      await appendAsked(deps, db, me, ctx.correlationId, context.open.artifact.id, { ...change, outline: change.outline }, sequence);
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
    } else if (compiled.outcome === 'reply') {
      // D386: answered in words by Silo's AI; nothing read from any system.
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'reply', reply: sealedReply, tool: answeredWith, tokensCharged: compiled.tokensCharged });
      await recordEvent(db, me, ctx.correlationId, 'ask_replied', resource, { sequence, tokens_charged: compiled.tokensCharged, length: compiled.text.length });
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
    } else if (compiled.outcome === 'clarification') {
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'clarification', clarificationOptions: compiled.options, tool: 'clarify' });
      await recordEvent(db, me, ctx.correlationId, 'ask_clarification_offered', resource, { sequence, candidates: compiled.options.length });
    } else if (compiled.outcome === 'refusal') {
      narrowing = compiled.narrowing;
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'refusal', refusalReason: compiled.reason, tool: answeredWith, documentContext: documents === null ? null : keptDocuments(documents) as never,
      });
      await recordEvent(db, me, ctx.correlationId, 'ask_refused', resource, { sequence, reason: compiled.reason });
    } else if (run?.outcome === 'refused' && run.reason in RUN_REFUSALS) {
      // Refused at execution (a bound only the data could show): a finished refusal.
      if (run.reason === 'no_match') {
        narrowing = `no record has the ${run.unmatchedProperty ?? 'value'} the question gave: ask with it as the system writes it (a code or another word)`;
      }
      if (compiled.outcome === 'plan' && compiled.chain !== undefined) await recordChainSteps(db, me.organisationId, compiled.manifestId, compiled.chain);
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'refusal', refusalReason: RUN_REFUSALS[run.reason as keyof typeof RUN_REFUSALS], manifestId: compiled.manifestId, tool: answeredWith,
      });
      await recordEvent(db, me, ctx.correlationId, 'ask_refused', resource, {
        sequence, reason: run.reason, at: 'execution', manifest_id: compiled.manifestId, tokens_charged_at_compile: compiled.tokensCharged,
      });
    } else if (compiled.outcome === 'plan') {
      incomplete = run?.outcome === 'result' ? run.incompleteSources : [];
      // A chain (37.8): its steps recorded as any analysis's are, once per manifest (they are immutable).
      if (compiled.chain !== undefined) await recordChainSteps(db, me.organisationId, compiled.manifestId, compiled.chain);
      turn = await askTurnRepo.insert(db, {
        ...base, outcome: 'answer', manifestId: compiled.manifestId, resultRef: run?.outcome === 'result' ? run.resultRef : null,
        tool: answeredWith, tokensCharged: compiled.tokensCharged, outsideContext: outside as never,
        documentContext: documents === null ? null : keptDocuments(documents) as never,
      });
      if (outside !== null) {
        // Every web call is audited with its scope and the query sent (decision 2026-11-14): the question's wording, never a record value.
        await recordEvent(db, me, ctx.correlationId, 'ask_web_context_added', resource, {
          sequence, status: outside.status, results: outside.results.length, query: outside.query, scope_id: context.web.scopeId ?? 'organisation',
        });
        // The search as it left the cell (62.8): counts only.
        await recordEvent(db, me, ctx.correlationId, 'web_search_sent', resource, { sequence, status: outside.status, results: outside.results.length });
      }
      // Read first by a reviewer: the manifest reference and the tokens charged, never a value (36.13).
      await recordEvent(db, me, ctx.correlationId, 'ask_question_compiled', resource, {
        sequence, manifest_id: compiled.manifestId, compile_class: compiled.compileClass, tokens_charged: compiled.tokensCharged,
        ran: run?.outcome === 'result',
        // Which AI agent, at which saved version, shaped the plan (D236).
        ...(context.aiAgent === undefined ? {} : { ai_agent_id: context.aiAgent.id, ai_agent_version: context.aiAgent.lockVersion }),
      });
      if (compiled.rephraseUncharged) await recordEvent(db, me, ctx.correlationId, 'ask_rephrase_uncharged', resource, { sequence });
      if (artifact !== undefined) await makeForTurn(db, me, ctx.correlationId, thread, turn, artifact, compiled.presentation);
      if (replacing !== undefined && change !== undefined && context.open !== undefined && turn.manifestId !== null) {
        await appendAsked(deps, db, me, ctx.correlationId, context.open.artifact.id,
          { ...change, outline: replaced(context.open.outline, replacing, sequence, turn.manifestId) }, sequence);
      }
    } else {
      throw new AppError('internal', 'compile returned an outcome Ask does not know', { code: 'ask.outcome_unknown' });
    }
    if (context.chosen !== undefined && compiled.outcome !== 'clarification') {
      await recordEvent(db, me, ctx.correlationId, 'ask_clarification_chosen', resource, {
        sequence, from_sequence: input.clarification!.sequence, element_id: context.chosen.elementId,
      });
    }
    // Counts only: never a file's name or a passage.
    const cited = documents !== null && (turn.outcome === 'answer' || turn.outcome === 'refusal');
    if (cited) await recordEvent(db, me, ctx.correlationId, 'ask_document_context_added', resource, { sequence, status: documents.status, results: documents.results.length });
    // D377: a thread nobody has named is named by what its first answer was about, in the model's words (never the
    // question's, which stays sealed); a name a person gave is never replaced.
    const named = thread.title === NEW_THREAD && compiled.outcome === 'plan' && compiled.subject !== undefined ? { title: compiled.subject } : {};
    const updated = (await askThreadRepo.update(db, thread.id, { lastSequence: sequence, lastActivityAt: now, ...named }))!;
    return {
      thread: threadViewOf(updated),
      turn: turnViewOf(turn, {
        narrowing, incompleteSources: incomplete, draft, chains: await chainsOf(db, [turn]), ...(cited ? { documents } : {}),
        said: { question: input.question, reply: compiled.outcome === 'reply' ? compiled.text : describedEdit ?? null },
        made: await madeAt(db, thread.id),
        ...(computed === undefined ? {} : { computation: computed.view }),
      }),
    };
  });
  if (document === undefined || sections === undefined) return recorded;
  await makeDocument(deps, me, ctx.correlationId, threadId, recorded.turn.sequence, document.title, sections);
  return { ...recorded, turn: { ...recorded.turn, made: (await inTransaction(pool, me.request, (db) => madeAt(db, threadId), { readOnly: true })).get(recorded.turn.sequence) ?? null } };
}

type Section = { heading: string; answer?: { sequence: number; manifestId: string }; unanswered?: string };

/** ENG-827: what the turn asking for a document says: what was written, from which questions, and what could not be answered. */
function documentReply(d: { title: string; parts: { heading: string }[] }, sections: readonly Section[]): string {
  const unanswered = sections.filter((s) => s.answer === undefined).length;
  return `Wrote "${d.title}" beside the conversation from ${d.parts.length} questions, each asked and answered from your records above: `
    + `${d.parts.map((p) => p.heading).join('; ')}.${unanswered === 0 ? '' : ` ${unanswered === 1 ? 'One part' : `${unanswered} parts`} could not be answered from your records, and the document says so in its place, never filling it in.`}`;
}

/**
 * ENG-827: each part of a document asked as a question of its own (a turn of the thread, answered and checked as any is);
 * the document is then written beside the conversation from their answers, each part under its heading, and a part that
 * was not answered says why in its place.
 */
async function askParts(deps: AskDeps, ctx: Context, threadId: string, input: AskInput, d: { title: string; parts: { heading: string; question: string }[] },
  at: (stage: AskStage) => Promise<void>): Promise<Section[]> {
  const sections: Section[] = [];
  for (const [i, p] of d.parts.entries()) {
    await at('reading');
    try {
      const asked = await ask(deps, { ...ctx, idempotencyKey: `${ctx.idempotencyKey ?? threadId}.part${i + 1}` }, threadId, {
        question: p.question, tool: 'answer', advanced: input.advanced, ...(input.effort === undefined ? {} : { effort: input.effort }),
      }, undefined, true);
      const t = asked.turn;
      // Why, where the refusal says something of this part (not Ask's general advice to ask one thing at a time).
      const why = t.narrowing === null || /one question about your records at a time/.test(t.narrowing) ? '' : `: ${t.narrowing.replace(/[.\s]+$/, '')}`;
      sections.push(t.outcome === 'answer' && t.manifestId !== null
        ? { heading: p.heading, answer: { sequence: t.sequence, manifestId: t.manifestId } }
        : { heading: p.heading, unanswered: `Silo could not answer this part from your records${why}.` });
    } catch (error) {
      if (isAbort(error)) throw error;
      deps.logger.failure('a part of a document Ask was writing could not be asked', error, { event: 'ask.document_part_failed', resourceId: threadId });
      sections.push({ heading: p.heading, unanswered: 'Silo could not ask this part just now.' });
    }
  }
  return sections;
}

/** A job cancelled while a document's parts were asked stops there, as any question stops. */
const isAbort = (error: unknown): boolean => error instanceof Error && (error.name === 'AbortError' || /aborted|cancel/i.test(error.message));

/**
 * The explanation and navigation tools (36.4): about a subject named by reference, answered
 * by the service that owns it under the asker's own access, with no model call and no charge.
 * Explain lineage reads the lineage of a turn's answer (its plan), a property, or an object's
 * type (lineage.view; what the asker's markings withhold is withheld); explain a finding reads
 * the finding (its detector, inputs, computation and score); open a clone checks the asker may
 * see the type (clone.view, its markings) and returns where to go: navigation only, the
 * destination reads under its own checks. The turn keeps the subject; the reply carries the
 * explanation once.
 */
async function explainOrOpen(deps: AskDeps, ctx: Context, threadId: string, input: AskInput & { subject: ToolSubject }, reserved?: Reserved)
  : Promise<{ thread: ThreadView; turn: TurnView }> {
  const me = member(ctx);
  await demand(deps, ctx, 'query.compile');
  const pool = deps.databases.pool('control');
  const caller = { request: me.request, correlationId: ctx.correlationId };
  const subject = input.subject;
  const planOf = await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    if (thread.archivedAt !== null) throw new AppError('conflict', 'this thread is archived', { code: 'ask.thread_archived' });
    if (subject.kind !== 'turn') return null;
    const earlier = await askTurnRepo.findBySequence(db, thread.id, subject.sequence);
    if (earlier?.manifestId == null) throw new AppError('not_found', 'that turn has no answer to explain', { code: 'ask.subject_not_found' });
    return earlier.manifestId;
  }, { readOnly: true });

  let explanation: NonNullable<TurnView['explanation']>;
  if (input.tool === 'explain_finding' && subject.kind === 'finding') {
    explanation = { kind: 'finding', finding: await deps.services.call(getFinding, { params: { findingId: subject.findingId }, query: {} }, caller) };
  } else if (input.tool === 'explain_lineage') {
    const node = subject.kind === 'turn' ? { kind: 'ask_prompt' as const, refId: planOf! }
      : subject.kind === 'property' ? { kind: 'property' as const, refId: subject.propertyIdentityId }
        : { kind: 'object_type_version' as const, refId: (subject as { objectTypeId: string }).objectTypeId };
    explanation = { kind: 'lineage', graph: await deps.services.call(getLineage, { query: { ...node, depth: 32, maxNodes: 2_000 } }, caller) };
  } else {
    const objectTypeId = (subject as { objectTypeId: string }).objectTypeId;
    const decision = await deps.services.call(authorise, { body: { permission: 'clone.view', resource: { type: 'object_type', id: objectTypeId } } }, caller);
    // Not visible and not there are one answer, so existence is never disclosed.
    if (decision.decision !== 'allow') throw new AppError('not_found', 'nothing to open there', { code: 'ask.subject_not_found' });
    explanation = {
      kind: 'navigation',
      target: subject.kind === 'object' ? { kind: 'object_view', objectTypeId, objectId: subject.objectId } : { kind: 'clone_canvas', objectTypeId },
    };
  }

  const turnId = reserved?.turnId ?? uuidv7();
  const sealed = reserved !== undefined ? reserved.sealed : await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: input.question });
  return inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    await withdrawn(db, reserved);
    const sequence = thread.lastSequence + 1;
    const now = new Date().toISOString();
    const turn = await askTurnRepo.insert(db, {
      id: turnId, organisationId: me.organisationId, threadId: thread.id, sequence, question: sealed, questionPurgedAt: sealed === null ? now : null,
      outcome: 'answer', tool: input.tool, subject: subject as never, manifestId: planOf, tokensCharged: 0,
    });
    const updated = (await askThreadRepo.update(db, thread.id, { lastSequence: sequence, lastActivityAt: now }))!;
    return { thread: threadViewOf(updated), turn: turnViewOf(turn, { explanation }) };
  });
}

/**
 * Start a scenario (36.4, 39.4): the question states how the named object fails; compile
 * states it in simulation's forms (charged as a compile); simulation saves it as the asker's
 * failure scenario (simulation.run), private and ready to run. Creating a scenario writes
 * nothing to a source: running it is the asker's next step, charged as a simulation then.
 */
async function startScenario(deps: AskDeps, ctx: Context, threadId: string, input: AskInput & { subject: ToolSubject }, reserved?: Reserved)
  : Promise<{ thread: ThreadView; turn: TurnView }> {
  const me = member(ctx);
  await demand(deps, ctx, 'query.compile');
  const pool = deps.databases.pool('control');
  const caller = { request: me.request, correlationId: ctx.correlationId };
  const subject = input.subject as Extract<ToolSubject, { kind: 'object' }>;
  await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    if (thread.archivedAt !== null) throw new AppError('conflict', 'this thread is archived', { code: 'ask.thread_archived' });
  }, { readOnly: true });
  const turnId = reserved?.turnId ?? uuidv7();
  const chargeKey = `ask.${sha256(`${threadId}:${ctx.idempotencyKey ?? turnId}`).toString('hex').slice(0, 48)}`;
  const stated = await deps.engine.failure({ question: input.question, objectTypeId: subject.objectTypeId, chargeKey }, caller);
  let scenarioId: string | null = null;
  if (stated.outcome === 'failure') {
    const { asWritten, ...failure } = stated.failure;
    const scenario = await deps.services.call(saveScenario, {
      body: { name: (asWritten.trim() === '' ? 'Scenario from Ask' : asWritten).slice(0, 200), statedFailure: { ...failure, objectTypeId: subject.objectTypeId, objectIds: [subject.objectId] } },
    }, caller);
    scenarioId = scenario.id;
  }
  const sealed = reserved !== undefined ? reserved.sealed : await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: input.question });
  return inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    await withdrawn(db, reserved);
    const sequence = thread.lastSequence + 1;
    const now = new Date().toISOString();
    const base = { id: turnId, organisationId: me.organisationId, threadId: thread.id, sequence, question: sealed, questionPurgedAt: sealed === null ? now : null,
      tool: 'start_scenario', subject: subject as never };
    const resource = { type: 'ask_thread', id: thread.id };
    let turn: AskTurn;
    if (stated.outcome === 'refusal') {
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'refusal', refusalReason: stated.reason });
      await recordEvent(db, me, ctx.correlationId, 'ask_refused', resource, { sequence, reason: stated.reason, at: 'scenario' });
    } else {
      turn = await askTurnRepo.insert(db, { ...base, outcome: 'answer', scenarioId, tokensCharged: stated.tokensCharged });
      // References and counts: the scenario, the form and how many objects, never a value.
      await recordEvent(db, me, ctx.correlationId, 'ask_scenario_started', resource, {
        sequence, scenario_id: scenarioId!, form: stated.failure.form, objects: 1, tokens_charged: stated.tokensCharged,
      });
    }
    const updated = (await askThreadRepo.update(db, thread.id, { lastSequence: sequence, lastActivityAt: now }))!;
    return { thread: threadViewOf(updated), turn: turnViewOf(turn, { narrowing: stated.outcome === 'refusal' ? stated.narrowing : null }) };
  });
}

// ----------------------------------------------------------------------------- background work (4 Dec 2026)
// A question asked in the web client is answered after its request returns (docs/siloBackgroundWork.doc.md): it is
// checked, sealed and recorded as waiting (workspace.ask_pending_turns) with a job, and Ask's worker answers it as the
// asker, through ask() under the id it waited with; the turn is written and the waiting row removed in one
// transaction. What the answer says once is kept while its result is, for the asker to read when they come back.

export const ASK_TURN = 'ask_turn';

/** A question waiting in a thread, its job finished or not: the turn's write removes it, once, in the same transaction. */
async function withdrawn(db: Queryable, reserved: Reserved | undefined): Promise<void> {
  if (reserved === undefined) return;
  if (!await askPendingTurnRepo.remove(db, reserved.turnId)) {
    throw new AppError('conflict', 'the question was withdrawn before it was answered', { code: 'ask.pending_withdrawn' });
  }
}

export type StartInput = Omit<AskInput, 'progressId'>;

/** What a waiting question's job names: references only. The question stays sealed on its waiting row. */
function referencesOf(threadId: string, turnId: string, input: StartInput): JobReferences {
  return {
    threadId, turnId, tool: input.tool, effort: effortOf(input),
    ...(input.subject === undefined ? {} : { subject: JSON.stringify(input.subject) }),
    ...(input.clarification === undefined ? {} : { clarificationSequence: input.clarification.sequence, clarificationOptionId: input.clarification.optionId }),
    ...(input.rephrases === undefined ? {} : { rephrasesSequence: input.rephrases.sequence }),
    ...(input.artifactId === undefined ? {} : { artifactId: input.artifactId }),
  };
}

/** The question as ask() takes it, from its job's references and its opened words. */
function inputOf(refs: JobReferences, question: string): AskInput {
  return {
    question, tool: refs['tool'] as AskInput['tool'], advanced: refs['advanced'] === true,
    ...(typeof refs['effort'] === 'string' && (EFFORTS as readonly string[]).includes(refs['effort']) ? { effort: refs['effort'] as Effort } : {}),
    ...(typeof refs['subject'] === 'string' ? { subject: JSON.parse(refs['subject']) as ToolSubject } : {}),
    ...(typeof refs['clarificationSequence'] === 'number'
      ? { clarification: { sequence: refs['clarificationSequence'], optionId: String(refs['clarificationOptionId']) } } : {}),
    ...(typeof refs['rephrasesSequence'] === 'number' ? { rephrases: { sequence: refs['rephrasesSequence'] } } : {}),
    ...(typeof refs['artifactId'] === 'string' ? { artifactId: refs['artifactId'] } : {}),
  };
}

function pendingViewOf(p: AskPendingTurn, question: string | null, job: BackgroundJob): PendingTurnView {
  return { id: p.id, question, tool: p.tool, createdAt: p.createdAt, job: jobView(job) };
}

const active = (job: BackgroundJob | undefined): boolean => job !== undefined && (job.status === 'queued' || job.status === 'running');

/**
 * Asks without waiting: checks what can be checked now (the permission, the thread, an AI agent's tools), seals the
 * question under the id its turn will take, and records it as waiting with its job. One question waits in a thread at a
 * time: one still being answered refuses another; one that failed, was interrupted or was cancelled is replaced.
 */
export async function startTurn(deps: AskDeps, ctx: Context, threadId: string, input: StartInput): Promise<{ thread: ThreadView; pending: PendingTurnView }> {
  const me = member(ctx);
  await demand(deps, ctx, 'query.compile');
  const pool = deps.databases.pool('control');
  await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    if (thread.archivedAt !== null) throw new AppError('conflict', 'this thread is archived', { code: 'ask.thread_archived' });
    const aiAgent = thread.aiAgentId === null ? undefined : await askableAiAgent(db, me, thread.aiAgentId, true);
    if (aiAgent !== undefined && !(aiAgent.tools as string[]).includes(input.tool)) {
      throw new AppError('validation', `this AI agent may not ${TOOL_WORDS[input.tool as keyof typeof TOOL_WORDS] ?? input.tool}`, {
        code: 'ask.ai_agent_tool', details: { tool: input.tool },
      });
    }
  }, { readOnly: true });
  const turnId = uuidv7();
  const sealed = await deps.vault.seal({ organisationId: me.organisationId, threadId, turnId, question: input.question });
  if (sealed === null) {
    throw new AppError('configuration', 'this Silo keeps no questions, so it cannot answer one after you leave', { code: 'ask.background_needs_vault' });
  }
  const out = await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    const waiting = await askPendingTurnRepo.findByThreadId(db, { organisationId: me.organisationId, threadId: thread.id });
    if (waiting !== undefined) {
      if (active(await backgroundJobRepo.findById(db, waiting.backgroundJobId))) {
        throw new AppError('conflict', 'Silo is still answering the last question in this thread: wait for it, or start another thread', { code: 'ask.turn_waiting' });
      }
      await askPendingTurnRepo.remove(db, waiting.id);
    }
    const job = await enqueueJob(db, me.request, { kind: ASK_TURN, service: 'ask', subject: referencesOf(thread.id, turnId, input) });
    const pending = await askPendingTurnRepo.insert(db, {
      id: turnId, organisationId: me.organisationId, threadId: thread.id, question: sealed, questionPurgedAt: null, tool: input.tool, backgroundJobId: job.id,
    });
    const updated = (await askThreadRepo.update(db, thread.id, { lastActivityAt: new Date().toISOString() }))!;
    return { thread: { ...threadViewOf(updated), answering: true }, pending: pendingViewOf(pending, input.question, job) };
  });
  deps.wake?.();
  return out;
}

/** Asks a waiting question again, after its job failed, was interrupted or was cancelled: charged once, as the same question. */
export async function retryTurn(deps: AskDeps, ctx: Context, threadId: string): Promise<{ thread: ThreadView; pending: PendingTurnView }> {
  const me = member(ctx);
  await demand(deps, ctx, 'query.compile');
  const out = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    const waiting = await askPendingTurnRepo.findByThreadId(db, { organisationId: me.organisationId, threadId: thread.id });
    if (waiting === undefined) throw new AppError('not_found', 'no question is waiting in this thread', { code: 'ask.pending_not_found' });
    const earlier = await backgroundJobRepo.findById(db, waiting.backgroundJobId);
    if (active(earlier)) throw new AppError('conflict', 'Silo is still answering it', { code: 'ask.turn_waiting' });
    const job = await enqueueJob(db, me.request, { kind: ASK_TURN, service: 'ask', subject: earlier!.subject as JobReferences });
    const pending = (await askPendingTurnRepo.update(db, waiting.id, { backgroundJobId: job.id }))!;
    return { thread: { ...threadViewOf(thread), answering: true }, pending, job };
  });
  const [question] = await deps.vault.open(me.organisationId, [{ turnId: out.pending.id, column: 'question', sealed: out.pending.question }]);
  deps.wake?.();
  return { thread: out.thread, pending: pendingViewOf(out.pending, question ?? null, out.job) };
}

/** Removes a waiting question; one still being answered is cancelled first, and its answer, if it comes, is not written. */
export async function discardTurn(deps: AskDeps, ctx: Context, threadId: string): Promise<{ thread: ThreadView }> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, true);
    const waiting = await askPendingTurnRepo.findByThreadId(db, { organisationId: me.organisationId, threadId: thread.id });
    if (waiting !== undefined) {
      if (active(await backgroundJobRepo.findById(db, waiting.backgroundJobId))) await backgroundJobRepo.requestCancel(db, waiting.backgroundJobId, me.membershipId);
      await askPendingTurnRepo.remove(db, waiting.id);
    }
    return { thread: threadViewOf(thread) };
  });
}

/**
 * What a turn says once (why it narrowed, systems not heard from, a drafted change, an explanation, passages, a computed
 * result: ENG-625), kept while its result is.
 */
async function keepReply(deps: AskDeps, organisationId: string, turn: TurnView): Promise<void> {
  if (deps.kept === undefined) return;
  const once = {
    ...(turn.computation !== null && turn.computation.result !== null ? { computation: turn.computation } : {}),
    ...(turn.narrowing !== null ? { narrowing: turn.narrowing } : {}),
    ...(turn.incompleteSources.length > 0 ? { incompleteSources: turn.incompleteSources } : {}),
    ...(turn.draft !== undefined ? { draft: turn.draft } : {}),
    ...(turn.explanation !== undefined ? { explanation: turn.explanation } : {}),
    ...(turn.documentContext !== null ? { documentContext: turn.documentContext } : {}),
  };
  if (Object.keys(once).length === 0) return;
  try {
    await deps.kept.put(askReplyKeys, askReplyKeys.key(organisationId, { turnId: turn.id }), once as never);
  } catch {
    deps.logger.warn('what an answer said once was not kept', { event: 'ask.reply_unkept', organisationId });
  }
}

/** What these turns said once, where it is still kept (their results' lifetime): by turn. */
async function keptReplies(deps: AskDeps, organisationId: string, turns: readonly AskTurn[]): Promise<Map<string, Partial<TurnView>>> {
  const out = new Map<string, Partial<TurnView>>();
  if (deps.kept === undefined) return out;
  const recent = turns.filter((t) => Date.now() - Date.parse(t.createdAt) < LIMITS.redisData.resultPageTtl * 1000);
  await Promise.all(recent.map(async (t) => {
    try {
      const held = await deps.kept!.read(askReplyKeys, askReplyKeys.key(organisationId, { turnId: t.id }));
      if (held !== undefined) out.set(t.id, held as Partial<TurnView>);
    } catch {
      // Kept replies are a convenience: unreadable, the turn shows what it keeps.
    }
  }));
  return out;
}

/** The waiting question in a thread, opened for its asker, with its job; null where none waits. */
async function waitingIn(deps: AskDeps, db: Queryable, me: Member, threadId: string): Promise<{ pending: AskPendingTurn; job: BackgroundJob } | null> {
  const pending = await askPendingTurnRepo.findByThreadId(db, { organisationId: me.organisationId, threadId });
  if (pending === undefined) return null;
  const job = await backgroundJobRepo.findById(db, pending.backgroundJobId);
  return job === undefined ? null : { pending, job };
}

/** A retried start (its key) replays what it answered: the question as it now waits, or, answered since, as its job left it. */
export async function replayStart(deps: AskDeps, ctx: Context, threadId: string, turnId: string, jobId: string): Promise<{ thread: ThreadView; pending: PendingTurnView }> {
  const me = member(ctx);
  const { thread, waiting, job } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => ({
    thread: await ownThread(db, me, threadId, false), waiting: await askPendingTurnRepo.findById(db, turnId), job: await backgroundJobRepo.findById(db, jobId),
  }), { readOnly: true });
  if (job === undefined || job.requestedBy !== me.membershipId) throw new AppError('not_found', 'no such question of yours', { code: 'ask.pending_not_found' });
  const [question] = waiting === undefined ? [null] : await deps.vault.open(me.organisationId, [{ turnId, column: 'question', sealed: waiting.question }]);
  return {
    thread: threadViewOf(thread),
    pending: { id: turnId, question: question ?? null, tool: waiting?.tool ?? String((job.subject as JobReferences)['tool']), createdAt: waiting?.createdAt ?? job.queuedAt, job: jobView(job) },
  };
}

/** Ask's job: answers a waiting question as its asker, through ask(), under the id it waited with. */
export function askTurnJob(deps: AskDeps): JobHandler {
  return {
    kind: ASK_TURN,
    async run(run) {
      const refs = run.job.subject as JobReferences;
      const threadId = String(refs['threadId']);
      const turnId = String(refs['turnId']);
      // The waiting question's id keys its charge: asked again after a failure, it is still charged once.
      const ctx: Context = { request: run.ctx.request, correlationId: run.ctx.correlationId, idempotencyKey: turnId };
      const me = member(ctx);
      const waiting = await inTransaction(deps.databases.pool('control'), me.request, (db) => askPendingTurnRepo.findById(db, turnId), { readOnly: true });
      if (waiting === undefined || waiting.backgroundJobId !== run.job.id) {
        throw new AppError('conflict', 'the question was withdrawn before it was answered', { code: 'ask.pending_withdrawn' });
      }
      const [question] = await deps.vault.open(me.organisationId, [{ turnId, column: 'question', sealed: waiting.question }]);
      if (question == null) throw new AppError('conflict', 'the question is no longer kept, so it cannot be answered', { code: 'ask.pending_purged' });
      // Its stages are kept under its own id (D344), for the asker's page to show while it works, after a reload too.
      const out = await ask(deps, ctx, threadId, { ...inputOf(refs, question), progressId: turnId },
        { turnId, sealed: waiting.question, stage: run.stage, signal: run.signal });
      await keepReply(deps, me.organisationId, out.turn);
      // ENG-767: whether it was answered, so the asker is never told "Silo answered your question" of a refusal.
      return { threadId, turnId, sequence: out.turn.sequence, answered: out.turn.outcome !== 'refusal', refusal: out.turn.refusalReason ?? null };
    },
  };
}

export async function readTurn(deps: AskDeps, ctx: Context, threadId: string, sequence: number): Promise<{ thread: ThreadView; turn: TurnView }> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    const turn = await askTurnRepo.findBySequence(db, thread.id, sequence);
    if (!turn) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
    return { thread, turn, chains: await chainsOf(db, [turn]), made: await madeAt(db, thread.id), changes: await changesAt(db, thread.id) };
  }, { readOnly: true }).then(async ({ thread, turn, chains, made, changes }) => {
    const opened = await said(deps, me.organisationId, [turn]);
    return { thread: threadViewOf(thread), turn: turnViewOf(turn, { chains, said: opened.get(turn.id), made, changes }) };
  });
}

/** Re-runs an answered turn's plan against live data, unmetered (36.8, 36.10). The turn itself is never rewritten. */
/** D385: see draftTurnTable. The asker's own answered turn; its values reach only them. */
export async function draftTable(deps: AskDeps, ctx: Context, threadId: string, sequence: number) {
  const me = member(ctx);
  const { thread, turn } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const t = await ownThread(db, me, threadId, false);
    return { thread: t, turn: await askTurnRepo.findBySequence(db, t.id, sequence) };
  }, { readOnly: true });
  if (!turn) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
  if (turn.outcome !== 'answer' || turn.manifestId === null) throw new AppError('conflict', 'only an answer is kept as a table', { code: 'ask.turn_not_answer' });
  const draft = await deps.services.call(draftPlanTable, { params: { planId: turn.manifestId }, body: { bindingId: turn.id } },
    { request: me.request, correlationId: ctx.correlationId });
  // A table's name: letters, digits, spaces, _ and -, from a letter.
  const name = (thread.title ?? '').replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[^A-Za-z]+/, '').slice(0, 63).trim();
  return { ...draft, name: name === '' ? 'Kept table' : name };
}

/** D401: see listTurnBehind. The asker's own answered turn, run with its values under their access now. */
export async function behind(deps: AskDeps, ctx: Context, threadId: string, sequence: number, key: Record<string, string | number | boolean | null>) {
  const me = member(ctx);
  const turn = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    return askTurnRepo.findBySequence(db, thread.id, sequence);
  }, { readOnly: true });
  if (!turn) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
  if (turn.outcome !== 'answer' || turn.manifestId === null) throw new AppError('conflict', 'only an answer has records behind it', { code: 'ask.turn_not_answer' });
  const out = await deps.services.call(runPlanBehind, { params: { planId: turn.manifestId }, body: { bindingId: turn.id, key } },
    { request: me.request, correlationId: ctx.correlationId });
  return out.outcome === 'answer'
    ? { resultRef: out.result.queryId, refusal: null }
    : { resultRef: null, refusal: { code: out.refusal.code, reason: out.refusal.reason } };
}

/** ENG-625: a computed answer worked out again, as the asker now: its computation run and checked as it was; no model asked. */
export async function recompute(deps: AskDeps, ctx: Context, threadId: string, sequence: number): Promise<{ computation: ComputedView }> {
  const me = member(ctx);
  const turn = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    return askTurnRepo.findBySequence(db, thread.id, sequence);
  }, { readOnly: true });
  if (!turn) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
  const kept = (await said(deps, me.organisationId, [turn])).get(turn.id)?.computation ?? null;
  if (turn.outcome !== 'answer' || kept === null) {
    throw new AppError('conflict', 'only a computed answer kept on its thread is worked out again', { code: 'ask.turn_not_computed' });
  }
  const ran = await deps.services.call(computeDocument, { body: kept.computation }, { request: me.request, correlationId: ctx.correlationId });
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, 'ask_recomputed', { type: 'ask_thread', id: turn.threadId }, {
    sequence, passed: ran.ok, class: ran.ok ? null : ran.failure.class,
  }));
  const failure = ran.ok ? null : { class: ran.failure.class, message: ran.failure.message, step: ran.failure.step };
  return { computation: viewOfRun(kept.purpose, kept.computation, [{ attempt: 1, ms: ran.ms, failure }], ran) };
}

export async function rerun(deps: AskDeps, ctx: Context, threadId: string, sequence: number) {
  const me = member(ctx);
  const turn = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    return askTurnRepo.findBySequence(db, thread.id, sequence);
  }, { readOnly: true });
  if (!turn) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
  if (turn.outcome !== 'answer' || turn.manifestId === null) {
    throw new AppError('conflict', 'only an answered turn re-runs', { code: 'ask.turn_not_answer' });
  }
  const run = await deps.engine.run({ manifestId: turn.manifestId, bindingId: turn.id }, { request: me.request, correlationId: ctx.correlationId });
  return run.outcome === 'result'
    ? { resultRef: run.resultRef, refusalReason: null, incompleteSources: run.incompleteSources, ranAt: run.ranAt }
    : { resultRef: null, refusalReason: run.reason, incompleteSources: [], ranAt: new Date().toISOString() };
}

// ----------------------------------------------------------------------------- checks (D396)

/** A check as its owner sees it: the question opened (null once purged). */
async function checkViews(deps: AskDeps, me: Member, checks: readonly AskCheck[]) {
  const turns = await inTransaction(deps.databases.pool('control'), me.request,
    (db) => Promise.all(checks.map((c) => askTurnRepo.findBySequence(db, c.threadId, c.sequence))), { readOnly: true });
  const present = turns.filter((t): t is AskTurn => t !== undefined);
  const opened = await said(deps, me.organisationId, present);
  return checks.map((c, n) => ({
    id: c.id, threadId: c.threadId, sequence: c.sequence, manifestId: c.manifestId, createdAt: c.createdAt,
    question: turns[n] === undefined ? null : opened.get(turns[n]!.id)?.question ?? null,
  }));
}

const runViewOf = (r: AskCheckRun) => ({
  id: r.id, total: r.total, same: r.same, tokensCharged: r.tokensCharged, startedAt: r.startedAt, finishedAt: r.finishedAt,
  // Ended with fewer results than checks (its job interrupted or cancelled), or not heard from in an hour: stopped.
  state: r.finishedAt !== null ? ((r.results as unknown[]).length < r.total ? 'stopped' as const : 'finished' as const)
    : Date.now() - Date.parse(r.startedAt) > CHECK_RUN_STALE_MS ? 'stopped' as const : 'running' as const,
  results: r.results as { checkId: string; outcome: 'same' | 'different' | 'refused' | 'gone'; planId: string | null; differences: string[]; reason: string | null }[],
});

/** An answer of the person's own kept as a check: its turn and the plan it compiled to. */
export async function keepCheck(deps: AskDeps, ctx: Context, input: { threadId: string; sequence: number }) {
  const me = member(ctx);
  const check = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, input.threadId, false);
    const turn = await askTurnRepo.findBySequence(db, thread.id, input.sequence);
    if (turn === undefined) throw new AppError('not_found', 'that turn is not in this thread', { code: 'ask.turn_not_found' });
    if (turn.outcome !== 'answer' || turn.manifestId === null || turn.subject !== null) {
      throw new AppError('validation', 'only an answer from your data can be kept as a check', { code: 'ask.check_not_an_answer' });
    }
    if (turn.question === null) throw new AppError('validation', 'the question of that answer is no longer kept', { code: 'ask.check_question_gone' });
    const mine = await askCheckRepo.listMine(db, me.membershipId);
    if (mine.some((c) => c.turnId === turn.id)) throw new AppError('conflict', 'that answer is already a check', { code: 'ask.check_exists' });
    if (mine.length >= MAX_ASK_CHECKS) throw new AppError('validation', `a person keeps at most ${MAX_ASK_CHECKS} checks`, { code: 'ask.check_too_many' });
    const made = await askCheckRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, threadId: thread.id, turnId: turn.id, sequence: turn.sequence, manifestId: turn.manifestId,
    });
    await recordEvent(db, me, ctx.correlationId, 'ask_check_kept', { type: 'ask_thread', id: thread.id }, { sequence: turn.sequence, checks: mine.length + 1 });
    return made;
  });
  return (await checkViews(deps, me, [check]))[0]!;
}

export async function listChecks(deps: AskDeps, ctx: Context) {
  const me = member(ctx);
  const [checks, runs] = await inTransaction(deps.databases.pool('control'), me.request,
    (db) => Promise.all([askCheckRepo.listMine(db, me.membershipId), askCheckRunRepo.listMine(db, me.membershipId, 20)]), { readOnly: true });
  return { checks: await checkViews(deps, me, checks), runs: runs.map(runViewOf) };
}

export async function removeCheck(deps: AskDeps, ctx: Context, checkId: string) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const c = await askCheckRepo.findById(db, checkId);
    if (c === undefined || c.ownerMembershipId !== me.membershipId) return { removed: false };
    await askCheckRepo.remove(db, c.id);
    await recordEvent(db, me, ctx.correlationId, 'ask_check_removed', { type: 'ask_thread', id: c.threadId }, { sequence: c.sequence });
    return { removed: true };
  });
}

/**
 * Every check of the person's compiled again (the plan only, nothing read, each charged as a question) and compared by
 * compile with the plan its answer had, values included.
 */
export async function runChecks(deps: AskDeps, ctx: Context) {
  const me = member(ctx);
  const pool = deps.databases.pool('control');
  const [checks, runs] = await inTransaction(pool, me.request,
    (db) => Promise.all([askCheckRepo.listMine(db, me.membershipId), askCheckRunRepo.listMine(db, me.membershipId, 1)]), { readOnly: true });
  if (checks.length === 0) throw new AppError('validation', 'keep an answer as a check first', { code: 'ask.no_checks' });
  if (runs[0] !== undefined && runViewOf(runs[0]).state === 'running') {
    throw new AppError('conflict', 'your checks are being run already: their results appear as each is checked', { code: 'ask.checks_running' });
  }
  const runId = uuidv7();
  // Background work (4 Dec 2026): started now and run as a job, each question compiled in turn (minutes each with a large
  // model), its result written as it is checked, so the person sees them arrive and nothing waits on one request.
  const run = await inTransaction(pool, me.request, async (db) => {
    const recorded = await askCheckRunRepo.insert(db, {
      id: runId, organisationId: me.organisationId, ownerMembershipId: me.membershipId, total: checks.length, same: 0, results: [] as never, tokensCharged: 0,
    });
    await enqueueJob(db, me.request, { kind: ASK_CHECKS, service: 'ask', subject: { runId } });
    return recorded;
  });
  deps.wake?.();
  return runViewOf(run);
}

export const ASK_CHECKS = 'ask_checks';

/**
 * Ask's checks job: each check's question compiled again (plan only) and compared with the plan its answer had, its
 * result written as it is checked. Each compile is keyed on the run and the check, so a run picked up again is charged
 * once. A run its job could not finish is ended with what it had, and so said to have stopped.
 */
export function askChecksJob(deps: AskDeps): JobHandler {
  const pool = deps.databases.pool('control');
  return {
    kind: ASK_CHECKS,
    async run(job) {
      const runId = String((job.job.subject as Record<string, unknown>)['runId']);
      const ctx: Context = { request: job.ctx.request, correlationId: job.ctx.correlationId };
      const me = member(ctx);
      const checks = await inTransaction(pool, me.request, (db) => askCheckRepo.listMine(db, me.membershipId), { readOnly: true });
      const views = await checkViews(deps, me, checks);
      const correlationId = ctx.correlationId;
      const options = { request: me.request, correlationId };
      const compileOnce = (question: string, bindingId: string, key: string) => deps.services.call(compileQuestion, {
        body: { question, priorPlanIds: [], execute: false, bindingId, intents: false },
      }, { ...options, idempotencyKey: key });
      let tokens = 0;
      const results: { checkId: string; outcome: 'same' | 'different' | 'refused' | 'gone'; planId: string | null; differences: string[]; reason: string | null }[] = [];
      const checkOne = async (n: number, check: AskCheck) => {
        const question = views[n]!.question;
        if (question === null) return results.push({ checkId: check.id, outcome: 'gone', planId: null, differences: [], reason: 'its question is no longer kept' });
        const bindingId = uuidv7();
        let out: Awaited<ReturnType<typeof compileOnce>>;
        try {
          out = await compileOnce(question, bindingId, `askcheck.${runId}.${check.id}`);
        } catch (error) {
          return results.push({ checkId: check.id, outcome: 'refused', planId: null, differences: [], reason: isAppError(error) ? error.message.slice(0, 300) : 'it could not be compiled' });
        }
        if ('charge' in out && out.charge.charged) tokens += Number(out.charge.weight);
        if (out.outcome === 'refusal') return results.push({ checkId: check.id, outcome: 'refused', planId: null, differences: [], reason: out.refusal.reason.slice(0, 300) });
        if (out.outcome === 'clarification') return results.push({ checkId: check.id, outcome: 'different', planId: null, differences: [], reason: 'it now asks which of several things you meant' });
        if (out.outcome !== 'plan' && out.outcome !== 'answer') return results.push({ checkId: check.id, outcome: 'different', planId: null, differences: [], reason: `it now compiles to ${out.outcome === 'analysis' ? 'a chain of steps' : 'something else'}` });
        try {
          const compared = await deps.services.call(comparePlans, {
            body: { expected: { planId: check.manifestId, bindingId: check.turnId }, actual: { planId: out.planId, bindingId } },
          }, options);
          return results.push({ checkId: check.id, outcome: compared.same ? 'same' : 'different', planId: out.planId, differences: compared.differences, reason: null });
        } catch (error) {
          return results.push({ checkId: check.id, outcome: 'different', planId: out.planId, differences: [], reason: isAppError(error) ? error.message.slice(0, 300) : 'the plans could not be compared' });
        }
      };
      const save = (finished: boolean) => inTransaction(pool, me.request, async (db) => {
        const same = results.filter((r) => r.outcome === 'same').length;
        await askCheckRunRepo.update(db, runId, { same, results: results as never, tokensCharged: tokens, ...(finished ? { finishedAt: new Date().toISOString() } : {}) });
        if (finished) await recordEvent(db, me, correlationId, 'ask_checks_run', { type: 'ask_check_run', id: runId }, { total: results.length, same, tokens_charged: tokens });
      });
      // A failure fails the job, and the run is ended with what it had (ended, below); a cancellation stops between checks.
      for (const [n, check] of checks.entries()) {
        if (job.signal.aborted) throw job.signal.reason;
        await checkOne(n, check);
        if (n < checks.length - 1) await save(false);
      }
      await save(true);
      return { runId };
    },
    async ended(job, _end, ctx) {
      const runId = String((job.subject as Record<string, unknown>)['runId']);
      await inTransaction(pool, ctx.request, async (db) => {
        const run = await askCheckRunRepo.findById(db, runId);
        if (run !== undefined && run.finishedAt === null) await askCheckRunRepo.update(db, runId, { finishedAt: new Date().toISOString() });
      });
    },
  };
}
