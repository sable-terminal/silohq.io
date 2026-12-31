// The compile stage (spec 26.2): vocabulary → model → compile → plan → bounds → charge →
// execute, in that order and no other.
//
// - vocabulary: the reader's, resolved before the model is called (planner/access);
// - model: model-gateway, role compile, names and types only, with the organisation's
//   calendar and today's date so a phrase can be recognised as a period (26.4);
// - compile: the output is checked against the plan schema and for referential truth; one
//   re-prompt after a schema failure, without any data, then a refusal (26.5);
// - plan and bounds: the planner decomposes it against the reader's access and states its
//   bounds; a plan over them is refused before anything runs (26.10);
// - charge: weight 1, or 3 for an advanced compile (more than two hops), only once a plan
//   exists, keyed so a retry never charges twice; a charge refused names what ran out;
// - execute: the executor runs it.
// A structured plan (a saved view, an Explorer filter) enters at compile: vocabulary and
// bounds still first, no model call, never metered.
// Plans are kept in ontology.compiled_manifests as structure with placeholders, one row per
// manifest hash and policy version.

import { fieldAliasRepo, fieldProfileRepo } from '../../repos/ontology/index.repo.ts';
import { narrowFor, WIDEN_ON } from './narrowing.service.ts';
import { z } from 'zod';
import type {
  CompileOutcome, comparePlans, compileFailure, compilePlan, DeprecationNotice, draftPlanTable, getCompiledPlan, getVocabulary, runCompiledPlan, runPlanBehind, suggestQuestions,
} from '../../contracts/compile/compile.contract.ts';
import { BEHIND_LIMIT } from '../../contracts/compile/compile.contract.ts';
import { moneyOf } from '../../utils/money.util.ts';
import { openRecordValues, sealRecordValues } from '../../contracts/credential/recordValue.contract.ts';
import { runPlan, type queryResult } from '../../contracts/executor/result.contract.ts';
import { carriedFound, provenChains, provenRoutes, testPlanLinks, withFoundLinks } from './linkStanding.service.ts';
import { charge, CHARGE_REFUSALS } from '../../contracts/metering/charge.contract.ts';
import { duration } from '../../contracts/simulation/graph.contract.ts';
import { FAILURE_FORMS, statedFailure } from '../../contracts/simulation/scenario.contract.ts';
import type { MetricView, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import { computation as computationSchema, type Computation } from '../../contracts/workspace/compute.contract.ts';
import { findValuePatterns } from '../../utils/redaction.util.ts';
import {
  ADVANCED_HOPS, explainPlan, EXTRACT_TYPES, PLAN_SCHEMA_VERSION, queryPlan, refusal as refusalSchema, type MeasureFunction, type PlanExplanation, type PlanParameters, type QueryPlan, type Refusal,
} from '../../contracts/planner/plan.contract.ts';
import { authorise } from '../../contracts/policy/decision.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { compileOutcomeKeys, compilePlanKeys, compileValuesKeys } from '../../infra/keyspaces.infra.ts';
import { inTransaction, type Databases, type Queryable } from '../../infra/postgres.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { ExecutorBounds } from '../../config/limits.config.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { organisationRepo, policyVersionRepo } from '../../repos/iam/index.repo.ts';
import { compiledManifestRepo, planBindingRepo, questionPlanRepo } from '../../repos/ontology/index.repo.ts';
import { connectionRepo } from '../../repos/connect/index.repo.ts';
import { canonicalJsonBytes } from '../../utils/canonicalJson.util.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { AppError, fromDatabaseError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordQueryEvent, recordQueryEvents } from '../executor/events.service.ts';
import { reportLineageWriteFailure, writeLineage, type LineageActor } from '../lineage/writer.service.ts';
import { isRefusal, readerAccess, type PropertyAccess, type ReaderAccess, type TypeAccess } from '../planner/access.service.ts';
import type { PlanCall } from '../planner/deps.service.ts';
import { activeVersion, manifestOf } from '../planner/manifests.service.ts';
import { pipelineDocument, type PipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { localToday } from '../planner/period.service.ts';
import {
  appliedComparisons,
  leftOut,
  CHAIN_INSTRUCTIONS, COMPUTE_CHOICE_INSTRUCTIONS, COMPUTE_INSTRUCTIONS, computationFrom, modelComputationSchema, type ModelComputation, INSTRUCTIONS, INTENT_INSTRUCTIONS, REPLY_INSTRUCTIONS, replyOutcome, documentOutcome, asksForDocument, modelOutputSchema, modelOutputWithChainSchema, modelOutputWithIntentAndChainSchema, modelOutputWithIntentSchema,
  modelPlanSchema, planInNames, translate, type ModelOutput, OPEN_INSTRUCTIONS, editProblem, openText, presentationOf, withOpen, type OpenThing,
} from './modelPlan.service.ts';
import type { CarriedMetric, EditOp, Effort, OpenThingInput } from '../../contracts/compile/compile.contract.ts';
import { compileChain, runChainSteps } from './analysis.service.ts';
import { measureMetrics, runNamedPlan } from '../../contracts/compile/compile.contract.ts';
import { analysisStep } from '../../contracts/compile/analysis.contract.ts';
import { bindIntent } from './intent.service.ts';
import { columnKey, metricsOf, modelVocabulary, ownKey, vocabularyView } from './vocabulary.service.ts';
import { difficultyOf } from './difficulty.service.ts';
import { completeOwn, layCarried, layOwn, readOwnLayer, type OwnLayer } from './ownModel.service.ts';
import { setsOf } from '../planner/calculation.service.ts';
import { countAsked, firstBecause, learnedTypes } from './learning.service.ts';
import type { LearnedUse } from '../../contracts/compile/personalModel.contract.ts';

export interface CompileDeps {
  databases: Databases;
  services: ServiceClient;
  /** redis-data: keyed outcomes, for replay. */
  data: RedisStore;
  bounds: ExecutorBounds;
  logger: Logger;
  /** The object types a question is compiled against when the reader may see more (decision 2026-11-15). */
  narrowTypes: number;
  /** Whether a standalone question asked again unchanged reuses its plan (D413); off where tests script the model. */
  keepPlans?: boolean;
}

/**
 * ENG-783: a plan's aggregate as the model must decide it, every time: required in what it is sent (null for none), so a
 * plan that ranks or totals ("which depot has the most vehicles") is never written without the measures it sorts by. Gemini
 * left the optional aggregate out of such plans, sorting by a count no aggregate defined. Silo's own check still takes a
 * plan without one.
 */
function decidingAggregate<T extends { schema: Record<string, unknown> }>(spec: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const n = Object.fromEntries(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, walk(v)]));
    const properties = n['properties'] as Record<string, unknown> | undefined;
    if (properties !== undefined && properties['nodes'] !== undefined && properties['aggregate'] !== undefined) {
      properties['aggregate'] = { anyOf: [properties['aggregate'], { type: 'null' }] };
      n['required'] = [...new Set([...((n['required'] as string[] | undefined) ?? []), 'aggregate'])];
    }
    // A value worked out for the question names what each kind is worked out from, so none is written half (an
    // arithmetic with one property under "to"): one shape per kind. Silo's own check still reads the looser forms.
    const kinds = (properties?.['kind'] as { enum?: unknown } | undefined)?.enum;
    if (properties !== undefined && Array.isArray(kinds) && kinds.includes('days_between') && kinds.includes('arithmetic')) {
      const shape = (kind: string[], keep: string[], needs: string[]) => ({
        type: 'object', additionalProperties: false, required: ['name', 'label', 'kind', ...needs],
        properties: Object.fromEntries([
          ...['name', 'label', 'node'].filter((k) => properties[k] !== undefined).map((k) => [k, properties[k]]),
          ['kind', { type: 'string', enum: kind }], ...keep.filter((k) => properties[k] !== undefined).map((k) => [k, properties[k]]),
        ]),
      });
      // ENG-828: a second input on the record a link reaches names that record's node (b_node, from_node, to_node).
      return { anyOf: [
        shape(['days_between'], ['from', 'to', 'from_node', 'to_node'], ['from', 'to']), shape(['days_since'], ['from'], ['from']), shape(['days_until'], ['to'], ['to']),
        shape(['arithmetic', 'compare'], ['a', 'op', 'b', 'number', 'b_node'], ['a', 'op']),
      ] };
    }
    return n;
  };
  return { ...spec, schema: walk(spec.schema) as Record<string, unknown> };
}

const MODEL_OUTPUT = decidingAggregate(outputSpec('QueryPlan', modelOutputSchema));
/** Where a change may be asked for (Ask, 42.9): a plan, or an intent. */
const MODEL_OUTPUT_WITH_INTENT = decidingAggregate(outputSpec('QueryPlanOrIntent', modelOutputWithIntentSchema));
/** Where a chain may be the answer too (Ask's harder question, 37.8). */
const MODEL_OUTPUT_WITH_CHAIN = decidingAggregate(outputSpec('QueryPlanOrAnalysis', modelOutputWithChainSchema));
const MODEL_OUTPUT_WITH_INTENT_AND_CHAIN = decidingAggregate(outputSpec('QueryPlanIntentOrAnalysis', modelOutputWithIntentAndChainSchema));
/** D386: each of them with a reply in words besides, where the caller converses. */
// ENG-827: and a document written from several questions' answers.
const withReply = (schema: { options: readonly z.ZodType[] }) => z.discriminatedUnion('outcome', [...schema.options, replyOutcome, documentOutcome] as never);
const REPLY_SCHEMAS = {
  plain: withReply(modelOutputSchema), intent: withReply(modelOutputWithIntentSchema), chain: withReply(modelOutputWithChainSchema),
  both: withReply(modelOutputWithIntentAndChainSchema),
};
const REPLY_OUTPUTS = {
  plain: decidingAggregate(outputSpec('QueryPlanOrReply', REPLY_SCHEMAS.plain)), intent: decidingAggregate(outputSpec('QueryPlanIntentOrReply', REPLY_SCHEMAS.intent)),
  chain: decidingAggregate(outputSpec('QueryPlanAnalysisOrReply', REPLY_SCHEMAS.chain)), both: decidingAggregate(outputSpec('QueryPlanIntentAnalysisOrReply', REPLY_SCHEMAS.both)),
};
/** D419: where something Ask made is open, each of those with an edit besides, and a plan that may replace one of its answers. */
const OPEN_SCHEMAS = {
  plain: withOpen(REPLY_SCHEMAS.plain), intent: withOpen(REPLY_SCHEMAS.intent), chain: withOpen(REPLY_SCHEMAS.chain), both: withOpen(REPLY_SCHEMAS.both),
};
const OPEN_OUTPUTS = {
  plain: decidingAggregate(outputSpec('QueryPlanReplyOrEdit', OPEN_SCHEMAS.plain)), intent: decidingAggregate(outputSpec('QueryPlanIntentReplyOrEdit', OPEN_SCHEMAS.intent)),
  chain: decidingAggregate(outputSpec('QueryPlanAnalysisReplyOrEdit', OPEN_SCHEMAS.chain)), both: decidingAggregate(outputSpec('QueryPlanIntentAnalysisReplyOrEdit', OPEN_SCHEMAS.both)),
};
/** D386: refusals of a model's plan for a name or shape it got wrong: it is told what and asked once more. */
/**
 * ENG-783: what to say to the model about a plan that did not hold together, in the terms of its own output: a measure it
 * sorted by and never defined is named, with how such a question is aggregated ("which depot has the most vehicles").
 */
function correctionFor(reason: string, output: unknown): string {
  const plan = (output as { plan?: { sort?: { measure?: string }[]; aggregate?: unknown; hops?: { to: number }[] } } | undefined)?.plan;
  const missing = (plan?.sort ?? []).map((x) => x.measure).filter((m): m is string => m !== undefined);
  if (plan !== undefined && /a measure sorts only with an aggregate/.test(reason) && missing.length > 0 && plan.aggregate === undefined) {
    const linked = plan.hops?.[0]?.to;
    return `the plan sorts by ${missing.join(', ')} but defines no aggregate: add an aggregate whose groupBy is what is ranked (its name, on node 0) and whose measures define ${missing.join(', ')} (as), such as a count${linked === undefined ? '' : ` on node ${linked} to count the linked records per group`}, then sort by that measure and limit for the top N`;
  }
  return reason;
}

/**
 * ENG-834: refusals for a question's shape, not its subject: what no plan can hold, worked out as a computation instead
 * where Ask can (a question about something Silo does not hold is still refused).
 */
const WORK_OUT_ON: ReadonlySet<string> = new Set([
  'compile.needs_values', 'compile.could_not_compile', 'compile.plan_invalid', 'compile.condition_left_out', 'compile.cross_system_ordering',
  'compile.calculation_incomplete', 'plan.too_many_hops', 'plan.calculation_input',
  // ENG-842: a filter the planner found of the wrong type; a value no record holds (a stand-in that finds nothing is refused
  // as the plan was, never "none").
  'plan.filter_value_type', 'query.value_unmatched',
]);

/**
 * ENG-842: when compile must have answered, from when it began: inside its callers' wait (compileQuestion's 270 s, the
 * most a contract may wait), so a caller never gives up and asks again while it still runs. Every model call is given only
 * the time left; a retry, or working a question out, is begun only with time for it.
 */
const COMPILE_DEADLINE_MS = 250_000;
/** ENG-842: the least time left in which a question is worked out instead of refused. */
const WORK_OUT_NEEDS_MS = 45_000;

const CORRECTABLE: ReadonlySet<string> = new Set([
  // ENG-837: a disagreement asked about a property one system holds.
  'compile.disagree_single_source',
  // D423: a metric named that the vocabulary does not list, or on a node of another type.
  'compile.metric_unknown', 'compile.metric_node',
  'compile.property_unknown', 'compile.unknown_property', 'compile.plan_invalid', 'compile.property_twice', 'compile.unknown_object_type',
  'compile.object_type_unknown', 'compile.link_type_unknown', 'compile.route_unknown', 'compile.period_field', 'compile.no_time_field',
  'compile.filter_value_missing', 'compile.interface_plan',
  // ENG-783: a calculation the model left half-written.
  'compile.calculation_incomplete',
  // D424: a link property named that the link does not hold on its route.
  'compile.link_property_unknown',
]);

/** D399: a plan that totals or counts values read from text: its own (extract) or a property an AI function reads. */
export function overText(plan: QueryPlan, access: ReaderAccess): boolean {
  if (plan.aggregate === undefined) return false;
  if (plan.extract.length > 0) return true;
  const root = plan.nodes[0]?.objectTypeId === undefined ? undefined : access.types.get(plan.nodes[0].objectTypeId);
  return plan.aggregate.measures.some((m) => m.property !== undefined && root?.properties.get(m.property)?.extracted !== undefined);
}

/** D386: the conversation so far, as the model reads it: a line the gateway would refuse as a record value left out. */
export function conversationText(conversation: readonly { by: 'person' | 'silo'; text: string }[]): string | undefined {
  const lines = conversation.filter((c) => c.text.trim() !== '' && findValuePatterns(c.text).length === 0)
    .map((c) => `${c.by === 'person' ? 'Person' : 'Silo'}: ${c.text.trim().slice(0, 1_500)}`);
  return lines.length === 0 ? undefined : lines.join('\n').slice(-12_000);
}
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

const callOf = (ctx: HandlerContext, purposeSessionIds?: readonly string[]): PlanCall => ({
  request: ctx.request, correlationId: ctx.correlationId, signal: ctx.signal, purposeSessionIds,
});
const opts = (ctx: HandlerContext) => ({ request: ctx.request, correlationId: ctx.correlationId });
const plannerDeps = (deps: CompileDeps) => ({ databases: deps.databases, services: deps.services, bounds: deps.bounds, logger: deps.logger });

async function allowed(deps: CompileDeps, ctx: HandlerContext, permission: string, purposeSessionIds?: readonly string[]): Promise<boolean> {
  const decision = await deps.services.call(authorise, {
    body: { permission, ...(purposeSessionIds === undefined ? {} : { purposeSessionIds: [...purposeSessionIds] }) },
  }, opts(ctx));
  return decision.decision === 'allow';
}

/**
 * A stored plan's lineage (spec 59.2, 59.3): an ask_prompt node (the plan's vocabulary
 * references, never a prompt's text), using the object type versions it reads and
 * traversing the link types it follows, written in the transaction that stores the plan,
 * so a plan over marked types carries their markings to every view made from it.
 */
async function planLineage(deps: CompileDeps, ctx: HandlerContext, plan: QueryPlan, manifestHash: Buffer) {
  const manifest = await manifestOf(plannerDeps(deps), callOf(ctx), plan.ontologyVersionId);
  const versions = new Map(manifest.objectTypes.map((t) => [t.id, t.typeVersionId]));
  const inputs = [
    // A plan over an interface uses the types implementing it (21.9).
    ...[...new Set(plan.nodes.flatMap((n) => (n.objectTypeId !== undefined ? [n.objectTypeId]
      : manifest.objectTypes.filter((t) => t.implements.some((i) => i.interfaceId === n.interfaceId)).map((t) => t.id))))].flatMap((typeId) => {
      const version = versions.get(typeId);
      return version === undefined ? [] : [{ node: { kind: 'object_type_version' as const, refId: typeId, version }, relation: 'uses' as const }];
    }),
    ...[...new Set(plan.hops.map((h) => h.linkTypeId))].map((linkTypeId) => ({
      node: { kind: 'link_type_version' as const, refId: linkTypeId, version: plan.ontologyVersionId }, relation: 'traverses' as const,
    })),
  ];
  return (planId: string) => ({ artefact: { kind: 'ask_prompt' as const, refId: planId, version: manifestHash.toString('hex') }, inputs });
}

const lineageActor = (ctx: HandlerContext): LineageActor => ({
  organisationId: ctx.request.organisationId!,
  createdBy: ctx.request.membershipId !== undefined ? { membershipId: ctx.request.membershipId } : { servicePrincipalId: ctx.request.servicePrincipalId },
});

/** Keeps a plan's structure, once per manifest hash and policy version; returns its id. */
async function keepPlan(deps: CompileDeps, ctx: HandlerContext, plan: QueryPlan, compileClass: 'standard' | 'advanced'): Promise<string> {
  const organisationId = ctx.request.organisationId!;
  const control = deps.databases.pool('control');
  const manifestHash = sha256(canonicalJsonBytes(plan));
  const lineageOf = await planLineage(deps, ctx, plan, manifestHash);
  const policyVersion = await inTransaction(control, ctx.request, async (db) =>
    String((await policyVersionRepo.findByOrganisationId(db, organisationId))?.version ?? 1), { readOnly: true });
  const key = { organisationId, manifestHash, policyVersion };
  const existing = await inTransaction(control, ctx.request, (db) => compiledManifestRepo.findByManifestHashAndPolicyVersion(db, key), { readOnly: true });
  if (existing) return existing.id;
  const periods = plan.nodes.flatMap((n, node) => (n.period ? [{ node, property: n.period.property, asWritten: n.period.asWritten, expression: n.period.expression }] : []));
  const planId = uuidv7();
  let markings: string[] = [];
  try {
    const kept = await inTransaction(control, ctx.request, async (db) => {
      const row = await compiledManifestRepo.insert(db, {
        id: planId, organisationId, kind: 'query', manifest: plan as never, manifestHash, schemaVersion: PLAN_SCHEMA_VERSION,
        ontologyVersionId: plan.ontologyVersionId, policyVersion, periodExpressions: periods.length === 0 ? null : periods as never, compileClass,
        ...(ctx.request.membershipId !== undefined ? { createdByMembershipId: ctx.request.membershipId } : { createdByServicePrincipalId: ctx.request.servicePrincipalId ?? null }),
      });
      // An artefact cannot exist without its lineage (spec 59.3).
      markings = (await writeLineage(db, lineageActor(ctx), lineageOf(row.id))).markingIds;
      return row.id;
    });
    // The prompt's vocabulary carries its entries' markings (62.4): recorded once, when the plan is first kept.
    if (markings.length > 0) {
      await recordQueryEvent(deps.databases, ctx.request, ctx.correlationId, 'prompt_vocabulary_marked', { markings: markings.length }, kept);
    }
    return kept;
  } catch (error) {
    if (isAppError(error) && error.code === 'lineage.write_failed') {
      await reportLineageWriteFailure(control, lineageActor(ctx), lineageOf(planId).artefact, ctx.correlationId, 'compile');
      throw error;
    }
    // Two identical compiles raced: the other row is this plan.
    if (fromDatabaseError(error).category !== 'conflict') throw error;
    const raced = await inTransaction(control, ctx.request, (db) => compiledManifestRepo.findByManifestHashAndPolicyVersion(db, key), { readOnly: true });
    if (!raced) throw error;
    return raced.id;
  }
}

/**
 * Keeps an analysis manifest (spec 37.8), once per hash and policy version, with its lineage: every
 * type and link its steps' plans use, as a plan's own lineage would name them. Returns its id.
 */
export async function keepAnalysis(deps: CompileDeps, ctx: HandlerContext, manifest: { schemaVersion: string; ontologyVersionId: string; steps: { plans: QueryPlan[] }[] })
  : Promise<string> {
  const organisationId = ctx.request.organisationId!;
  const control = deps.databases.pool('control');
  const manifestHash = sha256(canonicalJsonBytes(manifest));
  const plans = manifest.steps.flatMap((s) => s.plans);
  const parts = await Promise.all(plans.map((p) => planLineage(deps, ctx, p, manifestHash)));
  const inputs = [...new Map(parts.flatMap((part) => part('x').inputs).map((i) => [JSON.stringify(i), i])).values()];
  const policyVersion = await inTransaction(control, ctx.request, async (db) =>
    String((await policyVersionRepo.findByOrganisationId(db, organisationId))?.version ?? 1), { readOnly: true });
  const key = { organisationId, manifestHash, policyVersion };
  const existing = await inTransaction(control, ctx.request, (db) => compiledManifestRepo.findByManifestHashAndPolicyVersion(db, key), { readOnly: true });
  if (existing) return existing.id;
  const id = uuidv7();
  const artefact = { kind: 'ask_prompt' as const, refId: id, version: manifestHash.toString('hex') };
  try {
    return await inTransaction(control, ctx.request, async (db) => {
      await compiledManifestRepo.insert(db, {
        id, organisationId, kind: 'analysis', manifest: manifest as never, manifestHash, schemaVersion: manifest.schemaVersion,
        ontologyVersionId: manifest.ontologyVersionId, policyVersion, periodExpressions: null, compileClass: 'standard',
        ...(ctx.request.membershipId !== undefined ? { createdByMembershipId: ctx.request.membershipId } : { createdByServicePrincipalId: ctx.request.servicePrincipalId ?? null }),
      });
      // An artefact cannot exist without its lineage (spec 59.3).
      await writeLineage(db, lineageActor(ctx), { artefact, inputs });
      return id;
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'lineage.write_failed') {
      await reportLineageWriteFailure(control, lineageActor(ctx), artefact, ctx.correlationId, 'compile');
      throw error;
    }
    if (fromDatabaseError(error).category !== 'conflict') throw error;
    const raced = await inTransaction(control, ctx.request, (db) => compiledManifestRepo.findByManifestHashAndPolicyVersion(db, key), { readOnly: true });
    if (!raced) throw error;
    return raced.id;
  }
}

/** The bounds stage: the planner's decomposition and bounds, or its refusal. */
export async function bound(deps: CompileDeps, ctx: HandlerContext, plan: QueryPlan, parameters: PlanParameters, purposeSessionIds?: readonly string[])
  : Promise<PlanExplanation | Refusal> {
  const out = await deps.services.call(explainPlan, {
    body: { plan, parameters, ...(purposeSessionIds === undefined ? {} : { purposeSessionIds: [...purposeSessionIds] }) },
  }, opts(ctx));
  return out.outcome === 'plan' ? out.explanation : out.refusal;
}

const classOf = (plan: QueryPlan): 'standard' | 'advanced' => (plan.hops.length > ADVANCED_HOPS ? 'advanced' : 'standard');

export async function execute(deps: CompileDeps, ctx: HandlerContext, plan: QueryPlan, parameters: PlanParameters, planId: string, trigger: string,
  purposeSessionIds?: readonly string[], options: { references?: boolean } = {}): Promise<{ result: z.infer<typeof queryResult> } | { refusal: Refusal }> {
  const out = await deps.services.call(runPlan, {
    body: {
      plan, parameters, planId, trigger: trigger as never, useCache: true,
      ...(purposeSessionIds === undefined ? {} : { purposeSessionIds: [...purposeSessionIds] }),
      ...(options.references === true ? { references: true } : {}),
    },
  }, { ...opts(ctx), timeoutMs: deps.bounds.wallTimeMs + 10_000 });
  return out.outcome === 'answer' ? { result: out.result } : { refusal: out.refusal };
}

/** The model call, with one re-prompt after a schema failure and no data in it (spec 26.5). */
async function askModel(deps: CompileDeps, ctx: HandlerContext, question: string, access: ReaderAccess, priorPlans: string[], focusTypeId: string | undefined,
  intents: boolean, aiAgent?: QuestionInput['aiAgent'], chains = false,
  talk: {
    replies: boolean; conversation: readonly { by: 'person' | 'silo'; text: string }[]; notes: string[]; pipelines?: readonly string[] | undefined;
    /** D419: what Ask made, open beside the conversation (with replies only). */
    open?: OpenThing | undefined;
    /** ENG-625: a question that needs working out may be answered by a computation (with intents only). */
    computes?: boolean | undefined;
    /** ENG-842: when compile must have answered (epoch ms): no model call outlasts it. */
    deadline?: number | undefined;
  } = { replies: false, conversation: [], notes: [] },
  correction?: string,
  /**
   * D399: the route asked. compile, the cell's fast model, for every question first; compile_advanced, its strongest, for a
   * question worked out in steps and for one the fast model could not plan. A cell with no strongest route uses compile.
   */
  role: 'compile' | 'compile_advanced' = 'compile',
  /** An escalation: with no strongest route, nothing is asked again (the fast model's answer stands). */
  escalation = false,
  /** How hard Ask works on the question, as the person set it (EFFORTS): low never asks the strongest model. */
  effort: Effort = 'medium'): Promise<ModelOutput | Refusal> {
  // D386: a plan the vocabulary refused goes back once, saying what was refused (names and structure, never a value).
  const corrected = correction === undefined ? '' : `\nYour previous answer to this question was refused: ${correction}. Answer again, corrected: use only the names the vocabulary gives, exactly as written; in sort, name a measure by its "as" under measure, never under property.`;
  const open = talk.replies ? talk.open : undefined;
  const instructions = `${intents ? INTENT_INSTRUCTIONS : INSTRUCTIONS}${intents && talk.computes === true ? `\n${COMPUTE_CHOICE_INSTRUCTIONS}` : ''}${chains ? `\n${CHAIN_INSTRUCTIONS}` : ''}${talk.replies ? `\n${REPLY_INSTRUCTIONS}` : ''}${open !== undefined ? `\n${OPEN_INSTRUCTIONS}` : ''}${corrected}`;
  const organisationId = ctx.request.organisationId!;
  const { organisation, columns } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    organisation: await organisationRepo.findById(db, organisationId),
    // The organisation's names for its columns (21.6), heard as names for the properties mapped from them.
    columns: new Map((await fieldAliasRepo.live(db)).map((a) => [columnKey(a.connectionId, a.fieldPath), a.alias])),
  }), { readOnly: true });
  if (!organisation) throw new AppError('not_found', 'no such organisation', { code: 'compile.organisation_unknown' });
  const today = localToday(Date.now(), organisation.calendarTimeZone);
  // Where the question is asked from: a type the reader may see, named, never a value.
  const focus = focusTypeId === undefined ? undefined : access.types.get(focusTypeId)?.type;
  // An AI agent's brief is first, so a value pattern the gateway finds in it is named as the brief's (D236).
  const brief = aiAgent === undefined || aiAgent.brief.trim() === '' ? [] : [{ title: `AI agent brief: ${aiAgent.name}`, text: aiAgent.brief }];
  const documentation = [
    ...brief,
    ...(focus === undefined ? [] : [{ title: 'Asked from', text: `The question is asked from ${focus.displayName} (${focus.apiName}); where it does not say what it is about, it is about that type.` }]),
    ...priorPlans.map((text, i) => ({ title: `Earlier plan ${i + 1} in this thread`, text })),
    ...(talk.replies ? [conversationText(talk.conversation)].filter((t): t is string => t !== undefined).map((text) => ({ title: 'Conversation so far', text })) : []),
    ...(open === undefined ? [] : [{ title: 'Open beside the conversation', text: openText(open) }]),
    // D423: where the organisation has defined metrics, they are asked for by name and worked out as defined.
    ...(metricsOf(access).length === 0 ? [] : [{
      title: 'The organisation\'s metrics',
      text: 'The vocabulary lists the organisation\'s metrics, each defined once over one object type. Where the question asks for one of them, by its name or its meaning (an on-time rate, a failure rate, spend), put it in aggregate.metrics with the node of its type instead of writing its measure yourself, so it is worked out exactly as the organisation defined it; group and filter as the question says.',
    }]),
    // D424: where links hold properties of their own, a condition on one belongs on the hop.
    ...([...access.links.values()].every((l) => (l.link.properties ?? []).length === 0) ? [] : [{
      title: 'Properties of links',
      text: 'Some links list properties of their own: values held by the record joining the two (a quantity on what a supplier supplies, a role on who works on what). To narrow by one ("parts Acme supplies at over 50 each"), put the condition in that hop\'s where, not on either node.',
    }]),
    ...talk.notes.map((text) => ({ title: 'About this organisation\'s Silo', text })),
    // D393: the person's pipelines, by name, where a change may be asked for.
    ...(intents && talk.pipelines !== undefined && talk.pipelines.length > 0 ? [{ title: 'Pipelines the person may run', text: talk.pipelines.join('\n') }] : []),
  ];
  // ENG-783: what category columns hold, where their systems let Silo's AI read them (the planning-values carve-out).
  const values = await heldValues(deps, ctx, access);
  if (values.held.size > 0) {
    await recordQueryEvent(deps.databases, ctx.request, ctx.correlationId, 'compile_values_shown', { columns: values.held.size, connections: values.from.length });
  }
  // C.H.A.O.S (D441): which inferred links already stand as fact, so the model knows which are proven.
  const proven = await provenRoutes(deps, ctx, access);
  // CH-79: the routes proven end to end the reader may follow, so they are reused rather than found again.
  const provenEndToEnd = await provenChains(deps, ctx, access);
  const body = {
    role,
    // The model's own effort: low and high as the person set them; medium leaves the route's own.
    ...(effort === 'medium' ? {} : { effort }),
    vocabulary: {
      // The asker's own model is laid over access (compileQuestion): a question in their words means what they named.
      ...modelVocabulary(access, columns, undefined, proven.proven, provenEndToEnd, proven.hierarchies, proven.meanings, values.held),
      ...(documentation.length === 0 ? {} : { documentation }),
    },
    question,
    context: {
      today: `${String(today.y).padStart(4, '0')}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`,
      timeZone: organisation.calendarTimeZone,
      ...(organisation.financialYearStartMonth === null ? {} : { fiscalYearStartMonth: organisation.financialYearStartMonth }),
      weekStartsOn: WEEKDAYS[organisation.weekStartDay - 1]!,
    },
    output: open !== undefined ? OPEN_OUTPUTS[chains ? (intents ? 'both' : 'chain') : intents ? 'intent' : 'plain']
      : talk.replies ? REPLY_OUTPUTS[chains ? (intents ? 'both' : 'chain') : intents ? 'intent' : 'plain']
      : chains ? (intents ? MODEL_OUTPUT_WITH_INTENT_AND_CHAIN : MODEL_OUTPUT_WITH_CHAIN) : intents ? MODEL_OUTPUT_WITH_INTENT : MODEL_OUTPUT,
    ...(values.from.length === 0 ? {} : { recordValuesFrom: values.from.slice(0, 20) }),
  };
  // D413: a question asked on its own (no thread, no correction) is planned once for all it was shown: asked again, the
  // same plan, so the same answer. Best effort: a cache that cannot be read or written plans afresh.
  const schemaOf = () => (open !== undefined ? OPEN_SCHEMAS[chains ? (intents ? 'both' : 'chain') : intents ? 'intent' : 'plain']
    : talk.replies ? REPLY_SCHEMAS[chains ? (intents ? 'both' : 'chain') : intents ? 'intent' : 'plain']
    : chains ? (intents ? modelOutputWithIntentAndChainSchema : modelOutputWithChainSchema) : intents ? modelOutputWithIntentSchema : modelOutputSchema);
  const standalone = priorPlans.length === 0 && talk.conversation.length === 0 && correction === undefined && open === undefined;
  const planKey = standalone && deps.keepPlans !== false ? compilePlanKeys.key(organisationId, { promptHash: sha256(JSON.stringify({ body, instructions })).toString('hex') }) : undefined;
  if (planKey !== undefined) {
    const kept = await deps.data.read(compilePlanKeys, planKey).catch(() => undefined);
    if (kept !== undefined && kept !== null) {
      try {
        return parseOutput(schemaOf(), kept) as ModelOutput;
      } catch {
        // A kept plan no longer of the shape: planned afresh.
      }
    }
  }
  // Where the previous output went wrong (its place in the structure and the kind of mismatch, never a value).
  let wrong: string | undefined;
  // ENG-839: a call that timed out, or could not reach the model, is asked once more.
  let retried = false;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    // ENG-842: within compile's deadline.
    const left = talk.deadline === undefined ? 60_000 : talk.deadline - Date.now();
    if (left < 5_000) return { code: 'compile.model_unavailable', reason: 'the question took longer than Silo allows to compile it', remedy: 'try again, perhaps asking less at once' };
    try {
      const reply = await deps.services.call(callModel, {
        body: { ...body, instructions: wrong === undefined ? instructions : `${instructions}\n${outOfShapeInstruction(wrong)}` },
      }, { ...opts(ctx), timeoutMs: Math.min(60_000, left) });
      const output = parseOutput(schemaOf(), reply.output) as ModelOutput;
      if (planKey !== undefined) await deps.data.put(compilePlanKeys, planKey, reply.output as Record<string, unknown>).catch(() => undefined);
      return output;
    } catch (error) {
      if (!isAppError(error)) throw error;
      if (error.code === 'model.role_unavailable' && role !== 'compile') {
        if (escalation) return { code: 'compile.no_strongest_model', reason: 'this cell has no stronger model to ask' };
        return askModel(deps, ctx, question, access, priorPlans, focusTypeId, intents, aiAgent, chains, talk, correction, 'compile', false, effort);
      }
      if (error.code === 'model.output_invalid' && wrong === undefined) {
        wrong = wrongAt(error);
        continue;
      }
      if (!retried && worthAskingAgain(error) && (talk.deadline === undefined || talk.deadline - Date.now() > 20_000)) {
        retried = true;
        await pauseBeforeAgain(error);
        continue;
      }
      // Twice out of structure on the fast model: the strongest is asked before Silo says it could not (not at low effort).
      if (error.code === 'model.output_invalid' && role === 'compile' && !escalation && effort !== 'low') {
        return askModel(deps, ctx, question, access, priorPlans, focusTypeId, intents, aiAgent, chains, talk, correction, 'compile_advanced', true, effort);
      }
      if (error.code === 'model.output_invalid') return { code: 'compile.could_not_compile', reason: 'the question could not be compiled into a plan' };
      if (error.code === 'model.value_pattern' && brief.length > 0 && String(error.details['where'] ?? '').startsWith('vocabulary.documentation.0.')) {
        return {
          code: 'compile.ai_agent_brief_refused', reason: 'this AI agent\'s brief holds something that looks like a record value, which is never sent to a model',
          remedy: 'ask its owner to take the value out of the brief',
        };
      }
      if (error.code === 'model.value_pattern') {
        return {
          code: 'compile.question_refused', reason: 'the question contains something that looks like a record value, which is never sent to a model',
          remedy: 'ask it with the names of what you mean, and filter on values afterwards',
        };
      }
      // D387: the model refused Silo's own credentials (a key gone stale, a sign-in expired): said, with who fixes it.
      if (error.code === 'model.provider_auth' || error.code === 'model.credentials_unavailable') {
        return {
          code: 'compile.model_unavailable', reason: 'Silo\'s AI model refused Silo\'s credentials, so the question was not sent',
          remedy: 'an administrator renews the model\'s key or sign-in (running Silo on this machine: the key file, or gcloud auth login)',
        };
      }
      if (['unavailable', 'upstream', 'timeout', 'bounds'].includes(error.category)) {
        return { code: 'compile.model_unavailable', reason: 'the model is not available to compile the question just now', remedy: 'try again shortly' };
      }
      throw error;
    }
  }
  return { code: 'compile.could_not_compile', reason: 'the question could not be compiled into a plan' };
}

/**
 * ENG-839: a model call that timed out, or could not reach the model, is worth asking once more before Silo says the model
 * could not be reached. A busy or failing endpoint is already asked again by the provider (ENG-783), Silo's own bounds
 * were already waited on (ENG-825), and output out of shape is asked again with where it went wrong instead.
 */
const worthAskingAgain = (error: AppError): boolean => error.category === 'timeout' || error.code === 'model.provider_unreachable';
const pauseBeforeAgain = (error: AppError): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(5, Math.max(1, error.retryAfterSeconds ?? 1)) * 1_000));
/** Where an output went out of structure: its place and the kind of mismatch, never a value ('' where not said). */
const wrongAt = (error: AppError): string => {
  const first = error.details['first'];
  return typeof first === 'string' ? first.slice(0, 200) : '';
};
const outOfShapeInstruction = (at: string): string => `The previous output did not match the required structure${at === '' ? '' : ` (at ${at})`}. `
  + 'Return only that structure: one JSON object, every name as the vocabulary writes it, every enum value one of those allowed.';

/** ENG-625: one of the organisation's registered blocks, as a computation is told of it. */
export interface ComputeBlock { name: string; purpose: string; takes: string[]; gives: string[]; settings: Record<string, unknown> | null }

/**
 * The computation's output schema with its defaults and examples taken out: the gateway refuses a keyword that carries sample
 * values (they could carry a record value). Defaults still apply when the answer is parsed with the schema itself.
 */
const withoutSamples = <T>(spec: T): T => {
  const strip = (v: unknown): unknown => (Array.isArray(v) ? v.map(strip)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'default' && k !== 'examples').map(([k, x]) => [k, strip(x)])) : v);
  return strip(spec) as T;
};
const COMPUTATION_OUTPUT = withoutSamples(outputSpec('Computation', modelComputationSchema));
const NEEDS: Readonly<Record<string, string>> = {
  optimisation: 'the best choice under constraints (an allocation, a schedule, quantities): use optimise, or OR-Tools or HiGHS in code',
  forecast: 'what will happen: a forecast from a trend or a model (statsmodels or scikit-learn in code, or a window step for a moving average)',
  simulation: 'how something behaves under chance: a simulation (SimPy or numpy in code), its seed fixed so it gives the same answer again',
  statistics: 'statistics: a correlation, a regression, a test or a distribution (SciPy, statsmodels or numpy in code)',
  comparison: 'options compared side by side, each costed or scored the same way',
  calculation: 'a calculation across records that a query plan cannot express',
};

/**
 * ENG-625: a computation written by the strongest model for a question that needs working out, or written again after a
 * failure (its previous draft and why, in names and structure only); its names resolved over what the asker may see, a
 * name the vocabulary does not have sent back once. Never a value read from a system: the vocabulary, the question, the
 * conversation, the organisation's blocks, and the model's own previous draft.
 */
async function writeComputation(deps: CompileDeps, ctx: HandlerContext, input: {
  question: string; access: ReaderAccess; needs: string | undefined; conversation: readonly { by: 'person' | 'silo'; text: string }[];
  blocks: readonly ComputeBlock[]; repair?: QuestionInput['repair']; effort: Effort;
  /** ENG-842: when compile must have answered (epoch ms). */
  deadline?: number | undefined;
}): Promise<{ computation: Computation; draft: ModelComputation } | Refusal> {
  const columns = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
    new Map((await fieldAliasRepo.live(db)).map((a) => [columnKey(a.connectionId, a.fieldPath), a.alias])), { readOnly: true });
  const documentation = [
    ...(input.needs === undefined ? [] : [{ title: 'What it needs', text: NEEDS[input.needs] ?? input.needs }]),
    ...[conversationText(input.conversation)].filter((t): t is string => t !== undefined).map((text) => ({ title: 'Conversation so far', text })),
    ...(input.blocks.length === 0 ? [] : [{ title: 'The organisation\'s registered blocks', text: JSON.stringify(input.blocks).slice(0, 20_000) }]),
    ...(input.repair === undefined ? [] : [
      { title: 'The previous attempt', text: JSON.stringify(input.repair.draft).slice(0, 60_000) },
      { title: `Why it failed (attempt ${input.repair.attempt - 1}, ${input.repair.failure.class})`,
        text: `${input.repair.failure.step === null ? '' : `At step ${input.repair.failure.step}: `}${input.repair.failure.hint}` },
    ]),
  ];
  // ENG-839: once out of the output's structure, it is asked again, told where (names and structure only); a call that
  // timed out, or could not reach the model, is asked once more after a pause.
  const ask = async (correction?: string, outOfShape?: string, retried = false): Promise<ModelComputation | Refusal> => {
    const body = {
      role: input.effort === 'low' ? 'compile' as const : 'compile_advanced' as const, ...(input.effort === 'medium' ? {} : { effort: input.effort }),
      vocabulary: { ...modelVocabulary(input.access, columns), ...(documentation.length === 0 ? {} : { documentation }) },
      question: input.question,
      instructions: `${correction === undefined ? COMPUTE_INSTRUCTIONS : `${COMPUTE_INSTRUCTIONS}\nYour previous computation was refused: ${correction}. Write it again, corrected.`}${
        outOfShape === undefined ? '' : `\n${outOfShapeInstruction(outOfShape)}`}`,
      output: COMPUTATION_OUTPUT,
    };
    for (const role of body.role === 'compile_advanced' ? ['compile_advanced', 'compile'] as const : ['compile'] as const) {
      // ENG-842: within compile's deadline.
      const left = input.deadline === undefined ? 120_000 : input.deadline - Date.now();
      if (left < 5_000) return { code: 'compile.model_unavailable', reason: 'there was no time left to work the question out', remedy: 'try again, perhaps asking less at once' };
      try {
        const reply = await deps.services.call(callModel, { body: { ...body, role } }, { ...opts(ctx), timeoutMs: Math.min(120_000, left) });
        return parseOutput(modelComputationSchema, reply.output);
      } catch (error) {
        if (!isAppError(error)) throw error;
        if (error.code === 'model.role_unavailable' && role === 'compile_advanced') continue;
        if (error.code === 'model.output_invalid' && outOfShape === undefined) return ask(correction, wrongAt(error), retried);
        if (error.code === 'model.output_invalid') return { code: 'compile.could_not_compile', reason: 'the computation could not be written in the shape Silo runs' };
        if (!retried && worthAskingAgain(error) && (input.deadline === undefined || input.deadline - Date.now() > 30_000)) {
          await pauseBeforeAgain(error);
          return ask(correction, outOfShape, true);
        }
        if (error.code === 'model.value_pattern' || error.code === 'model.record_value_field') {
          return { code: 'compile.question_refused', reason: 'the question contains something that looks like a record value, which is never sent to a model', remedy: 'ask it with the names of what you mean' };
        }
        if (error.code === 'model.provider_auth' || error.code === 'model.credentials_unavailable' || ['unavailable', 'upstream', 'timeout', 'bounds'].includes(error.category)) {
          return { code: 'compile.model_unavailable', reason: 'the model is not available to work the question out just now', remedy: 'try again shortly' };
        }
        throw error;
      }
    }
    return { code: 'compile.model_unavailable', reason: 'the model is not available to work the question out just now', remedy: 'try again shortly' };
  };
  let draft = await ask();
  if (isRefusal(draft)) return draft;
  let resolved = computationFrom(draft, input.access);
  if ('refusal' in resolved) {
    // Understanding: a name the vocabulary does not have, sent back once.
    const again = await ask(resolved.refusal.reason.slice(0, 600));
    if (isRefusal(again)) return again;
    draft = again;
    resolved = computationFrom(draft, input.access);
    if ('refusal' in resolved) return resolved.refusal;
  }
  return { computation: resolved.computation, draft };
}

export interface QuestionInput {
  question: string;
  ontologyVersionId?: string | undefined;
  branchId?: string | undefined;
  priorPlanIds: string[];
  rephraseOf?: string | undefined;
  focus?: { objectTypeId: string } | undefined;
  /** The question may ask for a change (Ask, 42.9). */
  intents?: boolean | undefined;
  /** The question may compile into a chain of analysis steps (37.8): an advanced compile. */
  chains?: boolean | undefined;
  /** How hard to work on it (EFFORTS); medium when not said. */
  effort?: Effort | undefined;
  /** D386: a conversation: what is not a question over the data answered in words, with the conversation so far. */
  replies?: boolean | undefined;
  conversation?: readonly { by: 'person' | 'silo'; text: string }[] | undefined;
  /** Asked of an AI agent (D236): its brief, and the types it works with. */
  aiAgent?: { id: string; name: string; brief: string; objectTypeIds: string[]; tools: string[]; actionTypeIds?: string[] | undefined } | undefined;
  /** D393: the asker's own pipelines, by name, a message may ask to run. */
  pipelines?: readonly { id: string; name: string }[] | undefined;
  /** D419: what Ask made, open beside the conversation, as references. */
  open?: OpenThingInput | undefined;
  /** ENG-625: a question that needs working out may compile to a computation; the organisation's blocks it may use; a repair. */
  computes?: boolean | undefined;
  blocks?: readonly ComputeBlock[] | undefined;
  repair?: { draft: Record<string, unknown>; failure: { class: string; hint: string; step: number | null }; attempt: number } | undefined;
  chosen?: { about: 'object_type' | 'time_field' | 'route' | 'property'; elementId: string; rejectedIds: string[] } | undefined;
  bindingId?: string | undefined;
  execute: boolean;
  purposeSessionIds?: string[] | undefined;
}

/**
 * The vocabulary with the candidates a clarification was answered against left out (spec
 * 26.9): a type or property the person did not mean is not offered again, so the term now
 * names one thing. A type left out takes its links with it.
 */
/**
 * An AI agent's object types, of those the reader may see (D236): the model is offered no other.
 * A link stays only between two types kept. An agent naming no type keeps the reader's whole view.
 */
export function withinAiAgent(access: ReaderAccess, aiAgent: QuestionInput['aiAgent']): ReaderAccess {
  if (aiAgent === undefined || aiAgent.objectTypeIds.length === 0) return access;
  const kept = new Set(aiAgent.objectTypeIds);
  const types = new Map([...access.types].filter(([id]) => kept.has(id)));
  const links = new Map([...access.links].filter(([, l]) => types.has(l.link.fromTypeId) && types.has(l.link.toTypeId)));
  return { ...access, types, links };
}

export function narrowed(access: ReaderAccess, chosen: QuestionInput['chosen']): ReaderAccess {
  if (chosen === undefined || chosen.rejectedIds.length === 0) return access;
  const rejected = new Set(chosen.rejectedIds.filter((id) => id !== chosen.elementId));
  if (chosen.about === 'object_type') {
    const types = new Map([...access.types].filter(([id]) => !rejected.has(id)));
    const links = new Map([...access.links].filter(([, l]) => types.has(l.link.fromTypeId) && types.has(l.link.toTypeId)));
    return { ...access, types, links };
  }
  if (chosen.about === 'property') {
    const types = new Map([...access.types].map(([id, t]) => [id, { ...t, properties: new Map([...t.properties].filter(([pid]) => !rejected.has(pid))) }]));
    return { ...access, types };
  }
  return access;
}

/** Keeps the values bound into a plan sealed under the holder's id (an Ask turn, a saved view). */
export async function keepBinding(deps: CompileDeps, ctx: HandlerContext, bindingId: string, planId: string, parameters: PlanParameters): Promise<void> {
  const binding = { table: 'ontology.plan_bindings', id: bindingId, plan: planId };
  const sealed = await deps.services.call(sealRecordValues, {
    body: { items: [{ binding, value: Buffer.from(JSON.stringify(parameters)).toString('base64') }] },
  }, opts(ctx));
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => planBindingRepo.insertOnce(db, {
    id: bindingId, organisationId: ctx.request.organisationId!, compiledManifestId: planId, parameters: Buffer.from(sealed.items[0]!, 'base64'),
    createdByMembershipId: ctx.request.membershipId ?? null,
    createdByServicePrincipalId: ctx.request.membershipId === undefined ? ctx.request.servicePrincipalId ?? null : null,
  }));
}

/** The values a binding holds for its plan, opened; none when the holder has no binding. */
export async function boundParameters(deps: CompileDeps, ctx: HandlerContext, planId: string, bindingId: string | undefined): Promise<PlanParameters | Refusal> {
  if (bindingId === undefined) return {};
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => planBindingRepo.findById(db, bindingId), { readOnly: true });
  if (row === undefined) return {};
  if (row.compiledManifestId !== planId) {
    return { code: 'compile.binding_mismatch', reason: 'those values were bound to another plan', element: { kind: 'plan', id: planId } };
  }
  const opened = await deps.services.call(openRecordValues, {
    body: { items: [{ binding: { table: 'ontology.plan_bindings', id: bindingId, plan: planId }, sealed: row.parameters.toString('base64') }] },
  }, opts(ctx));
  return JSON.parse(Buffer.from(opened.items[0]!, 'base64').toString('utf8')) as PlanParameters;
}

/** ENG-776: a binding's values, opened only for the member who bound them (their own question's values). */
export async function openOwnValues(deps: CompileDeps, ctx: HandlerContext, planId: string, bindingId: string): Promise<{ parameters: PlanParameters }> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => planBindingRepo.findById(db, bindingId), { readOnly: true });
  if (row === undefined || ctx.request.membershipId === undefined || row.createdByMembershipId !== ctx.request.membershipId) {
    throw new AppError('not_found', 'there are no values of yours bound to that plan', { code: 'compile.binding_unknown' });
  }
  const opened = await boundParameters(deps, ctx, planId, bindingId);
  if ('code' in opened && 'reason' in opened) throw new AppError('validation', String(opened.reason), { code: String(opened.code) });
  return { parameters: opened as PlanParameters };
}

/** ENG-830: a question as its plan memory keys it: case, spacing and closing punctuation do not make another question. */
export function normalisedQuestion(question: string): string {
  return question.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[\s?!.]+$/, '').trim();
}

/** ENG-830: the key a question's plan is kept under: its words with the model's version, the asker's access and own model, and the effort. */
export function questionKey(organisationId: string, question: string, versionId: string, access: ReaderAccess, effort: Effort): Buffer {
  const own = access.own === undefined ? null : {
    names: [access.own.names.types, access.own.names.properties, access.own.names.links, access.own.names.metrics].map((m) => [...m.entries()]),
    metrics: access.own.metrics.map((m) => m.id), calculations: [...access.own.calculations.entries()],
  };
  return sha256(JSON.stringify({ organisationId, question: normalisedQuestion(question), versionId, access: access.fingerprint, own, effort }));
}

/** ENG-833: where a kept computation or document is bound: the organisation and the question's key. */
const keptBinding = (organisationId: string, key: Buffer) => ({ table: 'ontology.question_plans', organisation_id: organisationId, question_key: key.toString('hex') });

/** ENG-833: a computation's or document's outcome sealed for keeping with its question. */
async function sealKept(deps: CompileDeps, ctx: HandlerContext, key: Buffer, value: unknown): Promise<Buffer> {
  const out = await deps.services.call(sealRecordValues, {
    body: { items: [{ binding: keptBinding(ctx.request.organisationId!, key), value: Buffer.from(JSON.stringify(value)).toString('base64') }] },
  }, opts(ctx));
  return Buffer.from(out.items[0]!, 'base64');
}

type Kept = { kind: 'plan'; id: string; planId: string; plan: QueryPlan; parameters: PlanParameters } | { kind: 'computation' | 'document'; id: string; value: unknown };

/** ENG-830, ENG-833: what was kept for a question (a plan with its values, a computation or a document), where it is still of this version and readable; else nothing. */
async function recall(deps: CompileDeps, ctx: HandlerContext, key: Buffer, versionId: string): Promise<Kept | undefined> {
  try {
    const row = await inTransaction(deps.databases.pool('control'), ctx.request,
      (db) => questionPlanRepo.findByQuestionKey(db, { organisationId: ctx.request.organisationId!, questionKey: key }), { readOnly: true });
    if (row === undefined || row.ontologyVersionId !== versionId) return undefined;
    if (row.kind !== 'plan') {
      if (row.sealed === null) return undefined;
      const opened = await deps.services.call(openRecordValues, {
        body: { items: [{ binding: keptBinding(ctx.request.organisationId!, key), sealed: row.sealed.toString('base64') }] },
      }, opts(ctx));
      return { kind: row.kind, id: row.id, value: JSON.parse(Buffer.from(opened.items[0]!, 'base64').toString('utf8')) as unknown };
    }
    if (row.compiledManifestId === null) return undefined;
    const manifestId = row.compiledManifestId;
    const manifest = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => compiledManifestRepo.findById(db, manifestId), { readOnly: true });
    const parsed = manifest === undefined ? undefined : queryPlan.safeParse(manifest.manifest);
    if (parsed === undefined || !parsed.success) return undefined;
    const parameters = row.planBindingId === null ? {} : await boundParameters(deps, ctx, manifestId, row.planBindingId);
    if ('code' in parameters && 'reason' in parameters) return undefined;
    return { kind: 'plan', id: row.id, planId: manifestId, plan: parsed.data, parameters: parameters as PlanParameters };
  } catch (error) {
    deps.logger.failure('a question\'s kept answer could not be read; it is planned afresh', error, { event: 'compile.plan_memory_unreadable' });
    return undefined;
  }
}

export async function compileQuestion(deps: CompileDeps, ctx: HandlerContext, input: QuestionInput): Promise<CompileOutcome> {
  // ENG-842: when compile began, so it answers within its budget.
  const startedAt = Date.now();
  // How hard to work on it, as the person set it: low keeps to the fast model (a correction goes back to it, and nothing is
  // escalated); medium and high send corrections and escalations to the strongest.
  const effort: Effort = input.effort ?? 'medium';
  const strongestRole = effort === 'low' ? 'compile' as const : 'compile_advanced' as const;
  const call = callOf(ctx, input.purposeSessionIds);
  const event = (name: Parameters<typeof recordQueryEvent>[3], detail: Record<string, string | number | boolean | null>, planId?: string) =>
    recordQueryEvent(deps.databases, ctx.request, ctx.correlationId, name, detail, planId);
  const refused = async (refusal: Refusal): Promise<CompileOutcome> => {
    await event('compile_refused', { code: refusal.code });
    return { outcome: 'refusal', refusal };
  };

  if (!await allowed(deps, ctx, 'query.compile', input.purposeSessionIds)) {
    return refused({ code: 'compile.not_permitted', reason: 'you may not compile questions', element: { kind: 'plan' } });
  }
  // Vocabulary, before any model call.
  const versionId = input.ontologyVersionId ?? (await activeVersion(plannerDeps(deps), call, input.branchId)).id;
  const manifest = await manifestOf(plannerDeps(deps), call, versionId);
  const base = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(base)) return refused(base);
  // Their own model (docs/siloPersonalModel.doc.md): their names, calculations and metrics laid over what they may see.
  const visible = layOwn(base, await ownLayer(deps, ctx));
  // Spec 21.15, 57.11: each type the reader's markings left out, never resolved and filtered
  // afterwards, is recorded by reference with how many markings it lacks; never the question.
  await recordQueryEvents(deps.databases, ctx.request, ctx.correlationId, visible.droppedForMarkings.map((d) => ({
    event: 'type_dropped_from_plan' as const, resource: { type: 'object_type', id: d.objectTypeId },
    detail: { unsatisfied_markings: d.unsatisfiedMarkings, ontology_version_id: versionId },
  })));
  // C.H.A.O.S (D441, CH-40): links found on the map and not yet in the ontology, which the model may follow; each is
  // tested against its source records before any value crosses it.
  const access = await withFoundLinks(deps, ctx, narrowed(withinAiAgent(visible, input.aiAgent), input.chosen));
  if (access.types.size === 0 && input.aiAgent !== undefined && input.aiAgent.objectTypeIds.length > 0) {
    return refused({
      code: 'compile.ai_agent_nothing_visible', reason: 'none of the object types this AI agent works with is available to you',
      remedy: 'ask an administrator for access to them, or ask in a thread without the agent',
    });
  }
  // Nothing in the model at all is not a matter of access (the UI walkthrough: a super admin was told to ask an
  // administrator, when Gmail's object types were approved but never applied).
  // In a conversation (D386) these still reach the model, which may reply ("hi"), and says how to begin; a plan is refused.
  const empty: Refusal | undefined = manifest.objectTypes.length === 0 ? {
    code: 'compile.nothing_applied', reason: 'nothing has been added to the model yet',
    remedy: 'turn a connection\'s records into object types, then approve and apply them (Ontology, Proposals)',
  } : access.types.size === 0 ? {
    code: 'compile.nothing_visible', reason: 'no object type is available to you to ask about',
    remedy: 'the object types come from connected systems you have not been given: whoever connected them, or a super admin, can give you access',
  } : undefined;
  if (empty !== undefined && input.replies !== true) return refused(empty);
  // D393: the asker's pipelines the model may name, where the agent (if any) may run them; a name that looks like a record value is left out.
  const runnable = input.aiAgent !== undefined && !input.aiAgent.tools.includes('run_pipeline') ? []
    : (input.pipelines ?? []).filter((p) => p.name.trim() !== '' && findValuePatterns(p.name).length === 0);
  const talk = {
    replies: input.replies === true, conversation: input.conversation ?? [], open: undefined as OpenThing | undefined,
    notes: empty === undefined ? [] : [`There is nothing to ask about yet: ${empty.reason}. To begin, ${empty.remedy}.`],
    pipelines: runnable.map((p) => p.name.trim()),
    // ENG-625: Ask works out what a plan cannot; an AI agent's thread keeps to its tools.
    computes: input.computes === true && input.aiAgent === undefined,
    deadline: startedAt + COMPILE_DEADLINE_MS,
  };
  await event('compile_requested', {
    ontology_version_id: versionId, question_length: input.question.length, prior_plans: input.priorPlanIds.length, ai_agent_id: input.aiAgent?.id ?? null,
  });

  const prior: string[] = [];
  const priorTypes: string[] = [];
  for (const id of input.priorPlanIds) {
    const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => compiledManifestRepo.findById(db, id), { readOnly: true });
    const parsed = row ? queryPlan.safeParse(row.manifest) : undefined;
    const text = parsed?.success ? planInNames(parsed.data, access) : undefined;
    if (text !== undefined) prior.push(text);
    if (parsed?.success) priorTypes.push(...parsed.data.nodes.flatMap((n) => (n.objectTypeId === undefined ? [] : [n.objectTypeId])));
  }
  // D419: what is open beside the conversation, told to the model as its blocks and each answer's plan in names.
  let open: OpenThing | undefined;
  if (input.open !== undefined && input.replies === true) {
    const blocks: OpenThing['blocks'] = [];
    for (const b of input.open.blocks) {
      if (b.kind !== 'answer') { blocks.push({ id: b.id, kind: b.kind }); continue; }
      const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => compiledManifestRepo.findById(db, b.planId), { readOnly: true });
      const parsed = row ? queryPlan.safeParse(row.manifest) : undefined;
      const text = parsed?.success ? planInNames(parsed.data, access) : undefined;
      blocks.push({ id: b.id, kind: 'answer', plan: text ?? 'a plan no longer readable' });
      if (parsed?.success) priorTypes.push(...parsed.data.nodes.flatMap((n) => (n.objectTypeId === undefined ? [] : [n.objectTypeId])));
    }
    open = { blocks };
    talk.open = open;
  }

  // Narrowing (decision 2026-11-15): a vocabulary larger than the bound is compiled against the
  // types the question is about, and against all of it once where that cannot answer.
  const narrowing = await narrowFor(deps, opts(ctx), {
    question: input.question, access, limit: deps.narrowTypes, keepAlso: [...(input.focus ? [input.focus.objectTypeId] : []), ...priorTypes],
  });

  // Charge, only once a plan (or a compiled intent) exists, keyed so a retry never charges twice.
  type Charged = CompileOutcome extends infer O ? O extends { charge: infer C } ? C : never : never;
  const chargeFor = async (correlationId: string, compileClass: 'standard' | 'advanced'): Promise<Charged | Refusal> => {
    try {
      const key = `chg.${sha256(`${ctx.idempotencyKey ?? uuidv7()}`).toString('hex').slice(0, 48)}`;
      const out = await deps.services.call(charge, {
        body: { operation: compileClass === 'advanced' ? 'advanced_compile' : 'compile', correlationId, ...(input.rephraseOf ? { rephraseOf: input.rephraseOf } : {}) },
      }, { ...opts(ctx), idempotencyKey: key });
      return out.charged ? { charged: true, transactionId: out.transactionId, weight: out.weight } : { charged: false, reason: out.reason };
    } catch (error) {
      if (isAppError(error) && (CHARGE_REFUSALS as readonly string[]).includes(error.code ?? '')) {
        return {
          code: error.code!, reason: error.message.slice(0, 1_000), element: { kind: 'plan', id: correlationId },
          remedy: 'buy tokens, or ask again when the allowance renews',
        };
      }
      throw error;
    }
  };

  // ENG-830: a question asked on its own (no thread before it, nothing open, no choice or correction, no AI agent) is
  // answered by the plan its first asking was checked into, while the organisation's model, what the asker may see and the
  // effort asked for are the same: the same words on Monday and Tuesday give the same answer. Asked at high effort, or
  // rephrased, it is planned afresh, and that plan is kept instead. ENG-833: a computation (and a computation written again
  // after a failed check) or a document is kept the same way.
  const onItsOwn = deps.keepPlans !== false && input.priorPlanIds.length === 0 && (input.conversation ?? []).length === 0 && input.open === undefined
    && input.chosen === undefined && input.aiAgent === undefined && input.rephraseOf === undefined
    && input.focus === undefined && (input.intents !== true || input.replies === true);
  const writeKey = onItsOwn ? questionKey(ctx.request.organisationId!, input.question, versionId, access, effort) : undefined;
  const memoryKey = input.repair === undefined ? writeKey : undefined;
  /** ENG-833: the answer came from what was kept: not kept again. */
  let recalledAnswer = false;
  // The keys a new answer is kept under: its own effort's; at high effort, every effort's.
  const keysToWrite = (): Buffer[] => (writeKey === undefined ? [] : effort === 'high'
    ? (['high', 'medium', 'low'] as const).map((e) => questionKey(ctx.request.organisationId!, input.question, versionId, access, e)) : [writeKey]);
  // ENG-833: a computation's or document's outcome kept for the question, sealed and bound to the question's key.
  const keepOther = async (kind: 'computation' | 'document', value: unknown): Promise<void> => {
    try {
      const rows: { key: Buffer; sealed: Buffer }[] = [];
      for (const key of keysToWrite()) rows.push({ key, sealed: await sealKept(deps, ctx, key, value) });
      if (rows.length === 0) return;
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        for (const r of rows) {
          await questionPlanRepo.remember(db, {
            id: uuidv7(), organisationId: ctx.request.organisationId!, questionKey: r.key, kind, compiledManifestId: null, planBindingId: null, sealed: r.sealed,
            ontologyVersionId: versionId, createdByMembershipId: ctx.request.membershipId ?? null,
          });
        }
      });
    } catch (error) {
      deps.logger.failure('a question\'s answer could not be kept for asking again', error, { event: 'compile.plan_memory_failed' });
    }
  };

  // D386: a reply in words, charged as a compile: no plan, nothing read from any system.
  const replied = async (text: string): Promise<CompileOutcome> => {
    const charged = await chargeFor(uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    await event('compile_reply_returned', { length: text.length });
    return { outcome: 'reply', text, charge: charged, compileClass: 'standard' };
  };

  // ENG-827: a document asked for, planned as its parts: Ask asks each as a question of its own and writes the document from
  // their answers. Charged as a compile, as a reply is; each part is charged when it is asked. Only where the caller converses.
  const documented = async (d: { title: string; parts: { heading: string; question: string }[] }, retried = false): Promise<CompileOutcome> => {
    if (!talk.replies) return refused({ code: 'compile.not_a_question', reason: 'that asks for a document written from several questions: ask it in Ask, which writes it' });
    // A question the model wrote up as a document (several things asked of one kind of record) goes back once to be planned
    // as the question it is; one still written up is written.
    if (!retried && !asksForDocument(input.question)) {
      const again = await askModel(deps, ctx, input.question, narrowing?.access ?? access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
        'the message is a question about their records, not a request to write a document: answer it with a plan (filters, select and calculations on the records it asks about), or say it cannot be answered', strongestRole, false, effort);
      await event('compile_corrected', { code: 'compile.question_as_document', corrected: !isRefusal(again) && again.outcome !== 'document' });
      if (!isRefusal(again) && again.outcome === 'document') return documented(again, true);
      if (!isRefusal(again) && again.outcome === 'reply') return replied(again.text);
      if (!isRefusal(again) && again.outcome === 'edit') return edited(again.ops);
      if (isRefusal(again)) return refused(again);
      const planned = translate(again, narrowing?.access ?? access, input.chosen, input.question);
      if ('plan' in planned) {
        const replacing = {};
        const narrowedTo = narrowing === undefined ? {} : { narrowing: { objectTypeIds: narrowing.objectTypeIds, widened: false } };
        return answerWith(completeOwn(planned.plan, access.own?.calculations), planned.parameters, { replacing, widened: false, narrowedTo });
      }
      if ('refusal' in planned) return refused(planned.refusal);
    }
    const charged = await chargeFor(uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    await event('compile_reply_returned', { length: d.parts.length });
    if (!recalledAnswer) await keepOther('document', { title: d.title, parts: d.parts });
    return { outcome: 'document', title: d.title, parts: d.parts, charge: charged, compileClass: 'standard' };
  };

  // D419: a change to what is open, checked (its blocks, and no figure in its words), sent back once to the strongest model
  // where it is wrong, and charged as a compile: nothing is read from any system.
  const edited = async (ops: EditOp[], retried = false): Promise<CompileOutcome> => {
    const problem = open === undefined ? 'nothing is open beside the conversation to change' : editProblem(ops, open);
    if (problem !== undefined) {
      const refusal: Refusal = { code: 'compile.edit_invalid', reason: problem, element: { kind: 'plan' }, remedy: 'say what to change in other words' };
      if (retried || open === undefined) return refused(refusal);
      const again = await askModel(deps, ctx, input.question, narrowing?.access ?? access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
        problem.slice(0, 600), strongestRole, false, effort);
      await event('compile_corrected', { code: refusal.code, corrected: !isRefusal(again) && again.outcome === 'edit' && editProblem(again.ops, open) === undefined });
      if (!isRefusal(again) && again.outcome === 'edit') return edited(again.ops, true);
      if (!isRefusal(again) && again.outcome === 'reply') return replied(again.text);
      return refused(refusal);
    }
    const charged = await chargeFor(uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    await event('compile_edit_returned', { operations: ops.length });
    return { outcome: 'edit', ops, charge: charged, compileClass: 'standard' };
  };

  // ENG-625: a question that needs working out: the computation written (or written again after a failure), charged as an
  // advanced compile, returned for the caller to run as the asker.
  const computed = async (needs: string | undefined, kept?: Awaited<ReturnType<typeof writeComputation>>, insteadOf?: Refusal): Promise<CompileOutcome> => {
    if (!talk.computes) {
      return refused(input.aiAgent !== undefined
        ? { code: 'compile.ai_agent_tool', reason: 'this AI agent answers from plans only, and this needs working out', remedy: 'ask it in a thread without the agent' }
        : { code: 'compile.not_a_question', reason: 'that needs working out beyond a query: ask it in Ask' });
    }
    const written = kept ?? await writeComputation(deps, ctx, {
      question: input.question, access: narrowing?.access ?? access, needs, conversation: talk.conversation, blocks: input.blocks ?? [], repair: input.repair, effort,
      deadline: talk.deadline,
    });
    if (isRefusal(written)) return refused(written);
    if (kept === undefined) await keepOther('computation', { computation: written.computation, draft: written.draft, ...(insteadOf === undefined ? {} : { insteadOf }) });
    const charged = await chargeFor(uuidv7(), 'advanced');
    if (isRefusal(charged)) return refused(charged);
    await event('compile_computation_returned', {
      inputs: written.computation.document.inputs.length, steps: written.computation.document.steps.length, checks: written.computation.checks.length,
      code: written.computation.document.steps.filter((x) => x.op === 'code').length, attempt: input.repair?.attempt ?? 1,
    });
    return {
      outcome: 'computation', computation: written.computation, purpose: written.draft.purpose, draft: written.draft as unknown as Record<string, unknown>,
      charge: charged, compileClass: 'advanced', ...(insteadOf === undefined ? {} : { insteadOf }),
    };
  };
  // ENG-834: a question no plan can hold (the model says it needs values it is never told, or cannot put it into one
  // question though Silo holds what it names; compile cannot apply a condition; the planner's link or calculation limits)
  // is worked out as a computation instead, where the conversation lets Ask work things out. The refusal stands where it
  // cannot be written either. ENG-839: so is a plan the model still named or shaped wrongly once told what was wrong (D386):
  // the computation's names are resolved over the same vocabulary, so it cannot name what Silo does not hold either. Not a
  // disagreement asked of what one system holds: that is the answer.
  const workedOutOr = async (refusal: Refusal): Promise<CompileOutcome> => {
    const holds = refusal.code === 'compile.outside_vocabulary' && (refusal.remedy ?? '').startsWith('Silo holds the records');
    const misnamed = CORRECTABLE.has(refusal.code);
    if (!talk.computes || input.repair !== undefined || (!WORK_OUT_ON.has(refusal.code) && !holds && !misnamed)) return refused(refusal);
    // ENG-842: not past compile's own budget: it answers with what it has.
    if (startedAt + COMPILE_DEADLINE_MS - Date.now() < WORK_OUT_NEEDS_MS) return refused(refusal);
    const out = await computed('calculation', undefined, refusal);
    await event('compile_corrected', { code: 'compile.worked_out_instead', corrected: out.outcome === 'computation' });
    return out.outcome === 'computation' ? out : refused(refusal);
  };

  // A repair goes straight to writing the computation again: the question was already found to need it.
  if (input.repair !== undefined) {
    if (empty !== undefined) return refused(empty);
    return computed(undefined);
  }

  // The plan as asked: checked within its bounds, kept, charged, and (where asked) run. A plan kept for the same question
  // before (ENG-830) is used as it was kept: the same plan, so the same answer.
  const answerWith = async (plan: QueryPlan, parameters: PlanParameters, how: {
    replacing: { replaces?: string }; widened: boolean; narrowedTo: Record<string, unknown>; recalled?: { id: string; planId: string };
    /** ENG-842: the other model's plan, answering in the first's place: not tried again. */
    second?: true;
  }): Promise<CompileOutcome> => {
    const compileClass = classOf(plan);
    if (compileClass === 'advanced' && !await allowed(deps, ctx, 'query.advanced', input.purposeSessionIds)) {
      return refused({
        code: 'compile.advanced_not_permitted', reason: `the question joins over more than ${ADVANCED_HOPS} links, an advanced compile your seat does not include`,
        element: { kind: 'plan' }, remedy: 'ask it in fewer steps, or ask for a Business or Enterprise seat',
      });
    }

    // Plan and bounds.
    const explanation = await bound(deps, ctx, plan, parameters, input.purposeSessionIds);
    if (isRefusal(explanation)) {
      await event('plan_bounds_refused', { code: explanation.code, ...(explanation.bound ? { bound: explanation.bound.name } : {}) });
      // ENG-842: a new plan the planner refused: the other model's plan, then worked out.
      if (how.recalled !== undefined) return refused(explanation);
      return (how.second === true ? undefined : await secondPlanInstead()) ?? workedOutOr(explanation);
    }
    const planId = how.recalled?.planId ?? await keepPlan(deps, ctx, plan, compileClass);
    if (input.bindingId !== undefined && Object.keys(parameters).length > 0) await keepBinding(deps, ctx, input.bindingId, planId, parameters);
    await event('plan_validated', {
      compile_class: compileClass, hops: plan.hops.length, nodes: plan.nodes.length,
      // Which set the question was compiled against, when narrowed: its size and a digest of its ids (the outcome carries them).
      narrowed: narrowing !== undefined, widened: how.widened,
      narrowed_types: narrowing?.objectTypeIds.length ?? null,
      narrowed_set: narrowing === undefined ? null : sha256(narrowing.objectTypeIds.join(',')).toString('hex').slice(0, 32),
      recalled: how.recalled !== undefined,
    }, planId);
    // ENG-830: a question asked on its own keeps the plan it was checked into (best effort: a memory that cannot be
    // written leaves the question planned afresh next time); one asked again counts the use.
    if (memoryKey !== undefined) {
      try {
        if (how.recalled !== undefined) {
          await inTransaction(deps.databases.pool('control'), ctx.request, (db) => questionPlanRepo.used(db, how.recalled!.id));
        } else {
          const bindingId = Object.keys(parameters).length > 0 ? uuidv7() : null;
          if (bindingId !== null) await keepBinding(deps, ctx, bindingId, planId, parameters);
          // Asked at high effort, the plan made is kept for the same words at every effort: asking harder is how a person
          // replaces a kept plan that answered wrongly.
          const keys = keysToWrite();
          await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
            for (const key of keys) {
              await questionPlanRepo.remember(db, {
                id: uuidv7(), organisationId: ctx.request.organisationId!, questionKey: key, compiledManifestId: planId, planBindingId: bindingId,
                ontologyVersionId: versionId, createdByMembershipId: ctx.request.membershipId ?? null,
              });
            }
          });
        }
      } catch (error) {
        deps.logger.failure('a question\'s plan could not be kept for asking again', error, { event: 'compile.plan_memory_failed', resourceId: planId });
      }
    }

    // Charge, only now that a plan exists.
    const charged = await chargeFor(planId, compileClass);
    if (isRefusal(charged)) return refused(charged);
    // Their own model, stage 4: the question's shape (its types and their sets, never its words) is learned from.
    await countAsked(deps, ctx, plan);

    const notices = deprecationNotices(plan, manifest);
    const noted = notices.length === 0 ? {} : { notices };
    const subject = subjectOf(plan, manifest, access.own);
    // D419: how a new answer is first shown.
    const presentation = presentationOf(input.question, plan);
    const named = { ...(subject === undefined ? {} : { subject }), ...how.replacing, ...(presentation === undefined ? {} : { presentation }) };
    if (!input.execute) return { outcome: 'plan', planId, plan, parameters, compileClass, charge: charged, explanation, ...noted, ...how.narrowedTo, ...named };
    const ran = await execute(deps, ctx, plan, parameters, planId, 'authored', input.purposeSessionIds);
    if ('refusal' in ran) return refused(ran.refusal);
    const unmatched = unmatchedRefusal(ran.result);
    if (unmatched !== undefined) return refused(unmatched);
    return { outcome: 'answer', planId, plan, parameters, compileClass, charge: charged, result: ran.result, ...noted, ...how.narrowedTo, ...named };
  };

  // At high effort it is always planned afresh (and the plan kept for every effort): how a kept plan that answered wrongly
  // is replaced.
  if (memoryKey !== undefined && empty === undefined && effort !== 'high') {
    const kept = await recall(deps, ctx, memoryKey, versionId);
    if (kept !== undefined && kept.kind === 'plan') {
      const narrowedTo = narrowing === undefined ? {} : { narrowing: { objectTypeIds: narrowing.objectTypeIds, widened: false } };
      return answerWith(kept.plan, kept.parameters, { replacing: {}, widened: false, narrowedTo, recalled: { id: kept.id, planId: kept.planId } });
    }
    // ENG-833: a computation or a document kept for the question, as it was written.
    const used = async (id: string) => inTransaction(deps.databases.pool('control'), ctx.request, (db) => questionPlanRepo.used(db, id)).catch(() => undefined);
    if (kept !== undefined && kept.kind === 'computation' && talk.computes) {
      const value = kept.value as { computation?: unknown; draft?: unknown; insteadOf?: unknown };
      const parsed = computationSchema.safeParse(value.computation);
      if (parsed.success && value.draft !== null && typeof value.draft === 'object') {
        recalledAnswer = true;
        await used(kept.id);
        const instead = refusalSchema.safeParse(value.insteadOf);
        return computed(undefined, { computation: parsed.data, draft: value.draft as never }, instead.success ? instead.data : undefined);
      }
    }
    if (kept !== undefined && kept.kind === 'document' && talk.replies) {
      const parsed = documentOutcome.omit({ outcome: true }).safeParse(kept.value);
      if (parsed.success) {
        recalledAnswer = true;
        await used(kept.id);
        return documented(parsed.data, true);
      }
    }
  }

  // Model, then compile's two checks. D399: the fast model first (the strongest at high effort, or for a question worked out
  // in steps); a plan it could not make, or got wrong, goes to the strongest once (not at low effort). ENG-787: at medium
  // effort a question judged hard before any model is asked (difficultyOf) goes to the strongest first.
  const difficulty = difficultyOf(input.question, narrowing?.access ?? access);
  const firstRole = effort === 'low' ? 'compile' as const
    : effort === 'high' || input.chains === true || difficulty.level === 'hard' ? 'compile_advanced' as const : 'compile' as const;
  await event('compile_routed', { route: firstRole, difficulty: difficulty.level, signals: difficulty.signals.join(','), effort });
  let output = await askModel(deps, ctx, input.question, narrowing?.access ?? access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
    undefined, firstRole, false, effort);
  // ENG-836: a question asked on its own, with nothing kept for it, that the first model planned, is planned by the other
  // model too, alongside the checks the first plan goes through: where the two plans agree the answer is kept as it is;
  // where they differ, the strongest model's plan is used where it passes the same checks. Not at low effort (the fast
  // model only) nor high (the strongest first, planned afresh).
  const rivalRole = firstRole === 'compile' ? 'compile_advanced' as const : 'compile' as const;
  const rival = memoryKey !== undefined && empty === undefined && effort === 'medium' && !isRefusal(output) && output.outcome === 'plan'
    ? askModel(deps, ctx, input.question, narrowing?.access ?? access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
      undefined, rivalRole, true, effort).catch(() => undefined)
    : undefined;
  if (isRefusal(output) && firstRole === 'compile' && effort !== 'low' && output.code === 'compile.could_not_compile') {
    const strongest = await askModel(deps, ctx, input.question, narrowing?.access ?? access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
      undefined, 'compile_advanced', true, effort);
    if (!isRefusal(strongest) || strongest.code !== 'compile.no_strongest_model') {
      output = strongest;
      await event('compile_escalated', { reason: 'could_not_compile', planned: !isRefusal(output) });
    }
  }
  if (isRefusal(output)) return workedOutOr(output);
  if (output.outcome === 'reply') return replied(output.text);
  if (output.outcome === 'edit') return edited(output.ops);
  if (output.outcome === 'document') return documented(output);
  if (empty !== undefined) return refused(empty);
  let translated = translate(output, narrowing?.access ?? access, input.chosen, input.question);
  let widened = false;
  if (narrowing !== undefined && 'refusal' in translated && WIDEN_ON.has(translated.refusal.code)) {
    widened = true;
    output = await askModel(deps, ctx, input.question, access, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk, undefined, firstRole, false, effort);
    if (isRefusal(output)) return refused(output);
    if (output.outcome === 'reply') return replied(output.text);
    if (output.outcome === 'edit') return edited(output.ops);
    if (output.outcome === 'document') return documented(output);
    translated = translate(output, access, input.chosen, input.question);
  }
  // D399: a question the fast model said the vocabulary cannot answer is asked of the strongest once, as it was asked.
  if ('refusal' in translated && firstRole === 'compile' && effort !== 'low' && translated.refusal.code === 'compile.outside_vocabulary') {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const strongest = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
      undefined, 'compile_advanced', true, effort);
    if (!isRefusal(strongest)) {
      if (strongest.outcome === 'reply') return replied(strongest.text);
      if (strongest.outcome === 'edit') return edited(strongest.ops);
      if (strongest.outcome === 'document') return documented(strongest);
      const retried = translate(strongest, used, input.chosen, input.question);
      await event('compile_escalated', { reason: 'outside_vocabulary', planned: !('refusal' in retried) });
      output = strongest;
      translated = retried;
    }
  }
  // D386: a plan refused for a name or a shape the model got wrong is sent back once, saying what was refused (D399: to the
  // strongest model).
  for (let round = 0; round < 1 && 'refusal' in translated && CORRECTABLE.has(translated.refusal.code); round++) {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const again = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
      correctionFor(translated.refusal.reason, output).slice(0, 600), strongestRole, false, effort);
    if (!isRefusal(again)) {
      if (again.outcome === 'reply') return replied(again.text);
      if (again.outcome === 'edit') return edited(again.ops);
      if (again.outcome === 'document') return documented(again);
      const retried = translate(again, used, input.chosen, input.question);
      await event('compile_corrected', { code: translated.refusal.code, corrected: !('refusal' in retried) });
      output = again;
      translated = retried;
    }
  }
  // D399: a total or count over values Silo's AI reads from text is planned by the strongest model: whether a record
  // repeats one already counted (an order's confirmation and dispatch emails) or is not the thing asked about (a bank's
  // alert) decides the answer, and the fast model plans it naively. The question reads text anyway; the rest stay fast.
  if ('plan' in translated && firstRole === 'compile' && effort !== 'low' && overText(translated.plan, widened || narrowing === undefined ? access : narrowing.access)) {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const strongest = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
      undefined, 'compile_advanced', true, effort);
    if (!isRefusal(strongest) && strongest.outcome !== 'reply' && strongest.outcome !== 'edit' && strongest.outcome !== 'document') {
      const planned = translate(strongest, used, input.chosen, input.question);
      await event('compile_escalated', { reason: 'aggregate_over_text', planned: 'plan' in planned });
      if ('plan' in planned) {
        output = strongest;
        translated = planned;
      }
    }
  }
  // ENG-783: a plan that leaves out what the question said (a number, a "never") goes back once to the strongest, saying
  // what; a number still left out is refused, never answered as a different question.
  if ('plan' in translated) {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const missing = leftOut(input.question, translated.plan, translated.parameters);
    if (missing !== undefined) {
      const what = [
        missing.numbers.length > 0 ? `the plan does not use ${missing.numbers.join(', ')} from the question: use each as a filter's value, a calculation's number, a period's count or the limit` : null,
        missing.negation ? 'the question asks for records with none (never, without, no): hop to the linked node and set excluded, or filter with ne or is_null' : null,
        missing.unused.length > 0 ? `the plan works out ${missing.unused.join(', ')} and then does not use it: filter on it (eq true for a comparison, or gt a number), measure, group or sort by it` : null,
        missing.share ? 'the question asks for a share or percentage: count the part with a measure whose where holds its condition, count the whole, and add a share of the part per the whole' : null,
        missing.unasked.length > 0 ? `the plan works out ${missing.unasked.join(', ')}, a share the question does not ask for: answer what it asks (a value per record, such as quantity times unit price, is a calculation measured with sum)` : null,
        missing.names.length > 0 ? `the plan does not use ${missing.names.map((n) => `"${n}"`).join(', ')} from the question: filter the node whose records it names by their name or title (contains, where the question gives part of it)` : null,
        // ENG-847: alternatives held as all required, or a "none" that contradicts a "has one" by the same link.
        ...missing.alternatives,
      ].filter((x): x is string => x !== null).join('; ');
      const again = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
        what.slice(0, 600), strongestRole, false, effort);
      const retried = isRefusal(again) || again.outcome === 'reply' || again.outcome === 'edit' || again.outcome === 'document' ? undefined : translate(again, used, input.chosen, input.question);
      const still = retried !== undefined && 'plan' in retried ? leftOut(input.question, retried.plan, retried.parameters) : missing;
      // Numbers, a value worked out and a share are strict: a plan still without one answers another question. A negation
      // may be said by a value ("unpaid"), so it is asked for once.
      // ENG-847: so is a plan whose conditions contradict each other (a "none" beside a "has one" by the same link).
      const contradicts = (x: typeof missing | undefined) => x !== undefined && x.alternatives.some((a) => a.startsWith('node '));
      const strict = (x: typeof missing | undefined) => x !== undefined && (x.numbers.length > 0 || x.unused.length > 0 || x.share || x.unasked.length > 0 || contradicts(x));
      await event('compile_corrected', { code: 'compile.condition_left_out', corrected: !strict(still) });
      // The last resort for a comparison worked out and still unused: applied as it states (appliedComparisons).
      const onlyUnused = (x: typeof missing | undefined) => x !== undefined && x.numbers.length === 0 && !x.share && !x.negation && x.unasked.length === 0 && x.unused.length > 0;
      const fromRetry = retried !== undefined && 'plan' in retried && onlyUnused(still) ? appliedComparisons(retried.plan, retried.parameters) : undefined;
      const fromFirst = fromRetry === undefined && onlyUnused(missing) ? appliedComparisons(translated.plan, translated.parameters) : undefined;
      if (retried !== undefined && 'plan' in retried && !strict(still)) {
        output = again as typeof output;
        translated = retried;
      } else if (fromRetry !== undefined && retried !== undefined && 'plan' in retried) {
        await event('compile_corrected', { code: 'compile.comparison_applied', corrected: true });
        output = again as typeof output;
        translated = { ...retried, ...fromRetry };
      } else if (fromFirst !== undefined) {
        await event('compile_corrected', { code: 'compile.comparison_applied', corrected: true });
        translated = { ...translated, ...fromFirst };
      } else if (strict(missing)) {
        const named = [...missing.numbers, ...missing.unused, ...(missing.share ? ['the share asked for'] : []), ...missing.unasked.map((x) => `only what was asked (not ${x})`),
          ...(contradicts(missing) ? ['its alternatives together'] : [])].join(', ');
        return workedOutOr({
          code: 'compile.condition_left_out', reason: `Silo could not apply ${named} from the question, so it gave no answer rather than one to a different question`,
          remedy: 'ask it again with that condition said another way, or in two questions',
        });
      }
    }
  }
  // C.H.A.O.S (D441): the AI followed the map; each inferred link the plan crosses is tested now against its source
  // records. One that does not hold goes back to the model once, saying what was found, to try another route.
  if ('plan' in translated) {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const unproven = await testPlanLinks(deps, ctx, used, translated.plan);
    if (unproven !== undefined && unproven.code === 'compile.link_failed') {
      const again = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
        `${unproven.reason}. Use another link or route that joins what the question needs, or say it cannot be answered`.slice(0, 600), strongestRole, false, effort);
      const retried = isRefusal(again) || again.outcome === 'reply' || again.outcome === 'edit' || again.outcome === 'document' ? undefined : translate(again, used, input.chosen, input.question);
      const stillUnproven = retried !== undefined && 'plan' in retried ? await testPlanLinks(deps, ctx, used, retried.plan) : undefined;
      await event('compile_link_rerouted', { code: unproven.code, rerouted: retried !== undefined && 'plan' in retried && stillUnproven === undefined });
      // CH-65: what was tried is said, each link and what was found.
      if (retried === undefined || !('plan' in retried) || stillUnproven !== undefined) {
        return refused(stillUnproven === undefined ? unproven : { ...stillUnproven, reason: `${unproven.reason}; then ${stillUnproven.reason}`.slice(0, 1_000) });
      }
      output = again as typeof output;
      translated = retried;
    } else if (unproven !== undefined) return refused(unproven);
    // A plan that follows a found link carries its definition, so the planner and executor follow the same link.
    const carried = carriedFound(translated.plan, access);
    if (carried !== undefined) translated = { ...translated, plan: { ...translated.plan, found: carried } };
  }
  // ENG-839: the first model's plan refused even once told why, or giving a value no record holds: the other model's plan,
  // where it was asked (ENG-836), answers instead where it holds up as a plan must (nothing the question says left out,
  // every value it gives held by a record), before the question is worked out another way or refused.
  let secondTried = false;
  const secondPlanInstead = async (): Promise<CompileOutcome | undefined> => {
    if (rival === undefined || secondTried) return undefined;
    secondTried = true;
    const used = widened || narrowing === undefined ? access : narrowing.access;
    const other = await rival;
    const theirs = other === undefined || isRefusal(other) || other.outcome !== 'plan' ? undefined : translate(other, used, input.chosen, input.question);
    const holds = theirs !== undefined && 'plan' in theirs && leftOut(input.question, theirs.plan, theirs.parameters) === undefined
      && await valuesHeld(theirs.plan, theirs.parameters);
    await event('compile_corrected', { code: 'compile.second_plan_instead', corrected: holds });
    if (!holds || theirs === undefined || !('plan' in theirs)) return undefined;
    return answerWith(completeOwn(theirs.plan, access.own?.calculations), theirs.parameters,
      { replacing: {}, widened, narrowedTo: narrowing === undefined ? {} : { narrowing: { objectTypeIds: narrowing.objectTypeIds, widened } }, second: true });
  };
  /** Whether every value a plan gives is held by a record (a plan giving none holds). */
  const valuesHeld = async (plan: QueryPlan, parameters: PlanParameters): Promise<boolean> => {
    if (!givesText(plan, parameters)) return true;
    const probe = await execute(deps, ctx, plan, parameters, uuidv7(), 'authored', input.purposeSessionIds);
    return !('result' in probe) || (probe.result.unmatched ?? []).length === 0;
  };
  // ENG-783: a value the question gave that no record holds ("Great Britain" where suppliers hold GB, "gloves" asked of a
  // product's name where its category holds it) is found before the plan is kept: the plan is run (its answer then comes
  // from the cache) and, where it matched nothing, the model is told once where the value is held and, only where the
  // system lets Silo's AI read its text, the values the property holds. A value still unmatched is refused, never "none".
  if ('plan' in translated && givesText(translated.plan, translated.parameters)) {
    const used = widened || narrowing === undefined ? access : narrowing.access;
    let probe = await execute(deps, ctx, translated.plan, translated.parameters, uuidv7(), 'authored', input.purposeSessionIds);
    let unmatched = 'result' in probe ? probe.result.unmatched ?? [] : [];
    // The same words as the system writes them ("in transit" kept as in_transit): asked again with its spelling, no model.
    const respelt = unmatched.length > 0 && unmatched.every((u) => u.spelt !== undefined) ? respell(translated.parameters, unmatched) : undefined;
    if (respelt !== undefined) {
      const again = await execute(deps, ctx, translated.plan, respelt, uuidv7(), 'authored', input.purposeSessionIds);
      if ('result' in again && (again.result.unmatched ?? []).length === 0) {
        await event('compile_value_unmatched', { values: unmatched.length, respelt: true, corrected: true });
        translated = { ...translated, parameters: respelt };
        probe = again;
        unmatched = [];
      }
    }
    if (unmatched.length > 0) {
      const hints = await valueHints(deps, ctx, unmatched);
      const again = await askModel(deps, ctx, input.question, used, prior, input.focus?.objectTypeId, input.intents === true, input.aiAgent, input.chains === true, talk,
        hints.text, strongestRole, false, effort);
      const retried = isRefusal(again) || again.outcome === 'reply' || again.outcome === 'edit' || again.outcome === 'document' ? undefined : translate(again, used, input.chosen, input.question);
      const rerun = retried !== undefined && 'plan' in retried && leftOut(input.question, retried.plan, retried.parameters) === undefined
        ? await execute(deps, ctx, retried.plan, retried.parameters, uuidv7(), 'authored', input.purposeSessionIds) : undefined;
      const matched = rerun !== undefined && 'result' in rerun && (rerun.result.unmatched ?? []).length === 0;
      await event('compile_value_unmatched', { values: unmatched.length, held_elsewhere: unmatched.filter((u) => (u.heldIn ?? []).length > 0).length, values_shown: hints.shown, corrected: matched });
      if (matched && retried !== undefined && 'plan' in retried) {
        output = again as typeof output;
        translated = retried;
      } else {
        return (await secondPlanInstead()) ?? workedOutOr(unmatchedRefusal((probe as { result: z.output<typeof queryResult> }).result)!);
      }
    }
  }
  const narrowedTo = narrowing === undefined ? {} : { narrowing: { objectTypeIds: narrowing.objectTypeIds, widened } };
  if ('refusal' in translated) return (await secondPlanInstead()) ?? workedOutOr(translated.refusal);
  if ('clarification' in translated) {
    await event('compile_clarification_returned', { about: translated.clarification.about, options: translated.clarification.options.length });
    return { outcome: 'clarification', clarification: translated.clarification };
  }
  // ENG-625: a question that needs working out.
  if ('compute' in translated) return computed(translated.compute.needs);

  // An AI agent proposes only what its tools allow (D236): refused here, before anything is charged.
  const agentMay = (tool: string) => input.aiAgent === undefined || input.aiAgent.tools.includes(tool);
  if ('schedule' in translated && !agentMay('propose_cron')) {
    return refused({ code: 'compile.ai_agent_tool', reason: 'this AI agent may not propose Crons', remedy: 'ask it about your data, or ask for the Cron in a thread without the agent' });
  }
  if ('intent' in translated && !agentMay('propose_action')) {
    return refused({ code: 'compile.ai_agent_tool', reason: 'this AI agent may not propose changes', remedy: 'ask it about your data, or ask for the change in a thread without the agent' });
  }

  // D393: a pipeline of the asker's the message asks to run, by its name; Ask offers it for the person to run.
  if ('pipelineRun' in translated) {
    if (!agentMay('run_pipeline')) {
      return refused({ code: 'compile.ai_agent_tool', reason: 'this AI agent may not run pipelines', remedy: 'run it from Studio, or ask in a thread without the agent' });
    }
    if (input.intents !== true) return refused({ code: 'compile.not_a_question', reason: 'that asks to run a pipeline: ask it in Ask, or run it from Studio' });
    const wanted = translated.pipelineRun.name.trim().toLowerCase();
    const pipeline = runnable.find((p) => p.name.trim().toLowerCase() === wanted);
    if (pipeline === undefined) {
      // ENG-807: a model can read a question as a request to run a pipeline. One naming a pipeline the message never names, in a
      // message that never speaks of one, was misread: the person is told what helps a question, not to name a pipeline.
      const meant = (wanted.length >= 3 && input.question.toLowerCase().includes(wanted)) || /\bpipelines?\b/i.test(input.question);
      return meant ? refused({ code: 'compile.pipeline_unknown', reason: 'none of your pipelines has that name', remedy: 'name one of your pipelines as Studio lists it' })
        : refused({ code: 'compile.misread', reason: 'Silo could not read that as a question over your data', remedy: 'ask it again naming the records you mean and what you want to know of them' });
    }
    const charged = await chargeFor(uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    await event('compile_pipeline_run_returned', { pipeline_id: pipeline.id });
    return { outcome: 'pipeline_run', compileClass: 'standard', charge: charged, pipeline: { id: pipeline.id, name: pipeline.name } };
  }

  // A Cron asked for (36.4): the schedule compile wrote; Ask makes it a draft a person saves.
  if ('schedule' in translated) {
    if (input.intents !== true) {
      return refused({ code: 'compile.not_a_question', reason: 'that asks for a Cron: ask it in Ask, which drafts it for you to save' });
    }
    const charged = await chargeFor(uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    await event('plan_validated', { compile_class: 'standard', hops: 0, nodes: 0, narrowed: narrowing !== undefined, widened, schedule: true });
    return { outcome: 'schedule', compileClass: 'standard', charge: charged, schedule: translated.schedule };
  }

  // A change asked for (42.9): compiled and bound, never executed; Ask makes it a draft a person submits.
  if ('intent' in translated) {
    if (input.intents !== true) {
      return refused({ code: 'compile.not_a_question', reason: 'that asks for a change: ask it in Ask, which proposes it as an Action for you to submit' });
    }
    const intent = translated.intent.targets === null ? translated.intent
      : { ...translated.intent, targets: { ...translated.intent.targets, plan: completeOwn(translated.intent.targets.plan, access.own?.calculations) } };
    let targetsPlanId: string | null = null;
    if (intent.targets !== null) {
      const explanation = await bound(deps, ctx, intent.targets.plan, intent.targets.parameters, input.purposeSessionIds);
      if (isRefusal(explanation)) {
        await event('plan_bounds_refused', { code: explanation.code, ...(explanation.bound ? { bound: explanation.bound.name } : {}) });
        return refused(explanation);
      }
      targetsPlanId = await keepPlan(deps, ctx, intent.targets.plan, 'standard');
      if (input.bindingId !== undefined && Object.keys(intent.targets.parameters).length > 0) {
        await keepBinding(deps, ctx, input.bindingId, targetsPlanId, intent.targets.parameters);
      }
      await event('plan_validated', { compile_class: 'standard', hops: 0, nodes: 1, narrowed: narrowing !== undefined, widened, intent: true }, targetsPlanId);
    }
    let binding = await bindIntent(deps.services, ctx, intent);
    if (binding === null) {
      return refused({
        code: 'compile.generic_edit_disabled', reason: 'no confirmed Action type makes this change, and the organisation does not allow the generic edit',
        remedy: 'propose an Action type for this change to a holder of action.define',
      });
    }
    // D393: an AI agent naming its Action types proposes a change only with one of them, never the generic edit.
    const agentTypes = input.aiAgent?.actionTypeIds ?? [];
    if (agentTypes.length > 0) {
      const candidates = binding.candidates.filter((c) => agentTypes.includes(c.actionTypeId));
      if (candidates.length === 0) {
        return refused({
          code: 'compile.ai_agent_tool', reason: 'none of the Action types this AI agent may use makes that change',
          remedy: 'ask its owner to add the Action type, or ask for the change in a thread without the agent',
        });
      }
      binding = { ...binding, candidates, genericEdit: false };
    }
    if (binding.candidates.length > 0) {
      // Which was chosen, or that the person chooses among several (42.12). References and counts, never a value.
      await recordQueryEvents(deps.databases, ctx.request, ctx.correlationId, [{
        event: 'action_intent_bound', resource: { type: 'object_type', id: intent.objectTypeId },
        detail: {
          operation: intent.operation, candidates: binding.candidates.length, properties: intent.set.length + intent.clear.length,
          action_type_id: binding.candidates.length === 1 ? binding.candidates[0]!.actionTypeId : null, targets_plan_id: targetsPlanId,
        },
      }]);
    }
    const charged = await chargeFor(targetsPlanId ?? uuidv7(), 'standard');
    if (isRefusal(charged)) return refused(charged);
    return {
      outcome: 'intent', compileClass: 'standard', charge: charged,
      intent: {
        objectTypeId: intent.objectTypeId, operation: intent.operation, set: Object.fromEntries(intent.set.map((s) => [s.apiName, s.value])),
        clear: intent.clear.map((c) => c.apiName), targetsPlanId, ...binding,
      },
    };
  }
  // A chain (37.8): an advanced compile, kept as an analysis manifest with its values under the
  // binding, charged once now that the chain plan exists, then (to answer) run step by step.
  if ('chain' in translated) {
    if (!agentMay('answer')) return refused({ code: 'compile.ai_agent_tool', reason: 'this AI agent may not answer questions' });
    if (!await allowed(deps, ctx, 'query.advanced', input.purposeSessionIds)) {
      return refused({
        code: 'compile.advanced_not_permitted', reason: 'the question needs a chain of steps, an advanced compile your seat does not include',
        element: { kind: 'plan' }, remedy: 'ask it as one question at a time, or ask for a Business or Enterprise seat',
      });
    }
    const bindingId = input.bindingId ?? uuidv7();
    // Typed as any chain's steps are, with each step's default bound.
    const typed = analysisStep.array().safeParse(translated.chain.steps);
    if (!typed.success) {
      return refused({ code: 'compile.plan_invalid', reason: 'the question compiled to steps that do not hold together, and they are refused rather than repaired', element: { kind: 'plan' } });
    }
    const kept = await compileChain(deps, ctx, { steps: typed.data, parameters: translated.chain.parameters, bindingId }, versionId);
    if (kept.outcome === 'refusal') {
      const r = kept.refused.refusal;
      if (r.bound !== undefined) await event('plan_bounds_refused', { code: r.code, bound: r.bound.name, step: kept.refused.position });
      return refused({ ...r, reason: `step ${kept.refused.position} (${kept.refused.operation.replace('_', ' ')}): ${r.reason}` });
    }
    await event('plan_validated', {
      compile_class: 'advanced', steps: kept.steps.length, hops: kept.steps.filter((x) => x.operation === 'traverse').length, nodes: 0,
      narrowed: narrowing !== undefined, widened, analysis: true,
    }, kept.manifestId);
    const charged = await chargeFor(kept.manifestId, 'advanced');
    if (isRefusal(charged)) return refused(charged);
    const steps = kept.steps.map(({ plans: _plans, ...rest }) => rest);
    if (!input.execute) return { outcome: 'analysis', manifestId: kept.manifestId, compileClass: 'advanced', charge: charged, steps };
    const ran = await runChainSteps(deps, ctx, kept.manifestId, { bindingId, trigger: 'authored', purposeSessionIds: input.purposeSessionIds });
    return { outcome: 'analysis', manifestId: kept.manifestId, compileClass: 'advanced', charge: charged, steps, ran: ran.steps };
  }

  // A plan carries the asker's own calculations it uses, so it means what it meant whoever runs it.
  const replacing = open !== undefined && output.outcome === 'plan' && 'replaces' in output && typeof output.replaces === 'string'
    && open.blocks.some((b) => b.kind === 'answer' && b.id === output.replaces) ? { replaces: output.replaces } : {};
  // ENG-836: the other model's plan, where it was asked: the same plan is confirmed; a different one from the strongest model
  // is used instead where it holds up as the first had to (it leaves nothing the question says out, and is a plan at all).
  if (rival !== undefined) {
    const other = await rival;
    const theirs = other === undefined || isRefusal(other) || other.outcome !== 'plan' ? undefined : translate(other, widened || narrowing === undefined ? access : narrowing.access, input.chosen, input.question);
    const same = theirs !== undefined && 'plan' in theirs && samePlan(theirs.plan, theirs.parameters, translated.plan, translated.parameters);
    const better = theirs !== undefined && 'plan' in theirs && !same && rivalRole === 'compile_advanced' && leftOut(input.question, theirs.plan, theirs.parameters) === undefined
      && await valuesHeld(theirs.plan, theirs.parameters) ? theirs : undefined;
    await event('compile_corrected', { code: 'compile.second_plan', corrected: same || better !== undefined });
    if (better !== undefined) {
      return answerWith(completeOwn(better.plan, access.own?.calculations), better.parameters, { replacing, widened, narrowedTo });
    }
  }
  return answerWith(completeOwn(translated.plan, access.own?.calculations), translated.parameters, { replacing, widened, narrowedTo });
}

/** ENG-836: two plans mean the same where they and the values they are asked with are the same. */
function samePlan(a: unknown, aParameters: PlanParameters, b: unknown, bParameters: PlanParameters): boolean {
  return canonicalJsonBytes({ plan: a, parameters: aParameters } as never).equals(canonicalJsonBytes({ plan: b, parameters: bParameters } as never));
}

const MEASURE_WORDS: Readonly<Record<MeasureFunction, string>> = {
  count: 'Number of', sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest', count_distinct: 'Distinct',
};

/**
 * D377: what a plan is about, from the ontology's names only (types, properties, measures), never a filter's value: a
 * thread is named by it, and a title is not sealed as a question is. "Number of suppliers by region", "Suppliers by rating".
 */
export function subjectOf(plan: QueryPlan, manifest: OntologyManifest, own?: ReaderAccess['own']): string | undefined {
  const found = plan.nodes[0]?.objectTypeId === undefined ? undefined : manifest.objectTypes.find((t) => t.id === plan.nodes[0]!.objectTypeId);
  if (found === undefined) return undefined;
  // Their own model: named in the asker's words, where they gave the type or its properties their own names.
  const theirs = own?.names.types.get(found.id);
  const root = { ...found, pluralName: theirs === undefined ? found.pluralName : theirs.pluralName ?? theirs.name };
  const property = (id: string | undefined) => (id === undefined ? undefined
    : own?.names.properties.get(ownKey(root.id, id)) ?? root.properties.find((p) => p.identityId === id)?.displayName
      ?? (plan.extract ?? []).find((x) => x.id === id)?.displayName ?? (plan.calculate ?? []).find((c) => c.id === id)?.displayName);
  let title: string;
  const m = plan.aggregate?.measures[0];
  // D423: a question for one of the organisation's metrics (or the asker's own) is about that metric, by its name.
  const metric = [...(manifest.metrics ?? []), ...(own?.metrics ?? [])]
    .find((x) => plan.aggregate?.shares.some((sh) => sh.as === x.apiName) || plan.aggregate?.measures.some((ms) => ms.as === x.apiName));
  if (plan.aggregate !== undefined && metric !== undefined) {
    title = own?.names.metrics.get(metric.id) ?? metric.displayName;
    const by = plan.aggregate.groupBy.map((g) => property(g.property)).filter((x): x is string => x !== undefined);
    if (by.length > 0) title += ` by ${by.map((b) => b.toLowerCase()).join(' and ')}`;
  } else if (plan.aggregate !== undefined && m !== undefined) {
    title = m.fn === 'count' ? `Number of ${root.pluralName.toLowerCase()}` : `${MEASURE_WORDS[m.fn]} ${(property(m.property) ?? 'value').toLowerCase()} of ${root.pluralName.toLowerCase()}`;
    const by = plan.aggregate.groupBy.map((g) => property(g.property)).filter((x): x is string => x !== undefined);
    if (by.length > 0) title += ` by ${by.map((b) => b.toLowerCase()).join(' and ')}`;
  } else {
    title = root.pluralName;
    const sorted = property(plan.sort[0]?.property);
    if (sorted !== undefined) title += ` by ${sorted.toLowerCase()}`;
  }
  return title.slice(0, 120);
}

/** The deprecated object types and link types a plan uses, each once (spec 25.7). */
export function deprecationNotices(plan: QueryPlan, manifest: OntologyManifest): DeprecationNotice[] {
  const notices = new Map<string, DeprecationNotice>();
  const note = (elementKind: DeprecationNotice['elementKind'], e: { id: string; apiName: string; status: string; replacedById?: string | null | undefined; retireAfter?: string | undefined } | undefined) => {
    if (e === undefined || e.status !== 'deprecated' || notices.has(e.id)) return;
    notices.set(e.id, { kind: 'deprecated', elementKind, elementId: e.id, apiName: e.apiName, replacedById: e.replacedById ?? null, retireAfter: e.retireAfter ?? null });
  };
  for (const n of plan.nodes) note('object_type', manifest.objectTypes.find((t) => t.id === n.objectTypeId));
  for (const h of plan.hops) note('link_type', manifest.linkTypes.find((l) => l.id === h.linkTypeId));
  return [...notices.values()];
}

/** Keeps the outcome of a keyed compile for a retry; returns the reference the key records. */
export async function keepOutcome(deps: CompileDeps, ctx: HandlerContext, outcome: CompileOutcome): Promise<string> {
  const compileId = uuidv7();
  await deps.data.put(compileOutcomeKeys, compileOutcomeKeys.key(ctx.request.organisationId!, { compileId }), outcome as unknown as Record<string, unknown>);
  return compileId;
}

export async function replayOutcome(deps: CompileDeps, ctx: HandlerContext, ref: string | undefined): Promise<CompileOutcome> {
  const kept = ref === undefined ? undefined : await deps.data.read(compileOutcomeKeys, compileOutcomeKeys.key(ctx.request.organisationId!, { compileId: ref }));
  if (kept === undefined) {
    throw new AppError('conflict', 'this request already ran and its reply has expired; ask again with a new key', { code: 'compile.replay_expired' });
  }
  return kept as unknown as CompileOutcome;
}

/** A plan in structure (spec 26.2): vocabulary and bounds first, no model call, never metered. */
export async function compileStructured(deps: CompileDeps, ctx: HandlerContext, given: z.output<typeof compilePlan.body>)
  : Promise<z.output<typeof compilePlan.response>> {
  // Their own model: a plan naming one of the asker's calculations (Explore's column) carries it from here on.
  const input = { ...given, plan: completeOwn(given.plan, (await ownLayer(deps, ctx)).calculations) };
  const explanation = await bound(deps, ctx, input.plan, input.parameters, input.purposeSessionIds);
  if (isRefusal(explanation)) {
    await recordQueryEvent(deps.databases, ctx.request, ctx.correlationId, 'plan_bounds_refused', { code: explanation.code });
    return { outcome: 'refusal', refusal: explanation };
  }
  const planId = await keepPlan(deps, ctx, input.plan, classOf(input.plan));
  if (!input.execute) return { outcome: 'plan', planId, explanation };
  const ran = await execute(deps, ctx, input.plan, input.parameters, planId, input.trigger, input.purposeSessionIds);
  return 'refusal' in ran ? { outcome: 'refusal', refusal: ran.refusal } : { outcome: 'answer', planId, result: ran.result };
}

/**
 * ENG-783: no record holds a value the question gave (it holds "GB", the question said "Great Britain"): refused, so the
 * answer is never a count of none. It names the property, never the value (a refusal names elements, never values).
 */
export function unmatchedRefusal(result: z.output<typeof queryResult>): Refusal | undefined {
  const unmatched = result.unmatched ?? [];
  if (unmatched.length === 0) return undefined;
  const properties = [...new Set(unmatched.map((u) => u.property))];
  return {
    code: 'query.value_unmatched',
    reason: `no record has the ${properties.join(' or ')} the question gave, so Silo gave no answer rather than a wrong one`,
    remedy: 'ask with the value as the system writes it (a code or another word), or about another property',
    element: { kind: 'property', name: properties[0]!.slice(0, 200) },
  };
}

/** ENG-783: the most category columns read for one vocabulary, the most values each, and the reads at once. */
const MAX_HELD_COLUMNS = 30;
const MAX_HELD_VALUES = 25;
const HELD_READS_AT_ONCE = 4;

/**
 * ENG-783, the planning-values case of 62.5's carve-out: the few values each category column holds, so the model writes
 * a question's "waiting to be dispatched" as the system's new and picking, and "outside the UK" as not GB. A column is a
 * category where its profile counts few distinct short values among more records, it is not the type's key or a link's
 * field, and its system lets Silo's AI read its records. Read as the asker through the executor (their policies
 * applied), kept an hour per person and ontology version; a column with a value shaped like personal data is never said.
 */
async function heldValues(deps: CompileDeps, ctx: HandlerContext, access: ReaderAccess): Promise<{ held: Map<string, string[]>; from: string[] }> {
  const none = { held: new Map<string, string[]>(), from: [] };
  const who = ctx.request.membershipId ?? ctx.request.servicePrincipalId;
  const versionId = access.manifest.version.id;
  if (who === undefined) return none;
  const keyFields = new Set([...access.links.values()].flatMap((l) => l.routes.flatMap((r) => [
    `${r.connectionId}/${r.sourceObject}/${r.foreignKeyField}`, `${r.referencedConnectionId ?? r.connectionId}/${r.referencedObject ?? ''}/${r.referencedField}`])));
  const connections = [...new Set([...access.types.values()].flatMap((t) => [...t.properties.values()].flatMap((p) => p.property.mappings.map((m) => m.connectionId))))].slice(0, 50);
  const { readable, profiles } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const readable = new Set<string>();
    const profiles = new Map<string, { rows: number; distinct: number | null; longest: number | null }>();
    for (const id of connections) {
      if ((await connectionRepo.findById(db, id))?.aiReadsText !== true) continue;
      readable.add(id);
      for (const f of await fieldProfileRepo.latestForConnection(db, id)) {
        profiles.set(`${id}/${f.sourceObject}/${f.fieldPath}`, { rows: Number(f.rowCount), distinct: f.distinctCount === null ? null : Number(f.distinctCount), longest: f.maxLength });
      }
    }
    return { readable, profiles };
  }, { readOnly: true }).catch(() => ({ readable: new Set<string>(), profiles: new Map<string, { rows: number; distinct: number | null; longest: number | null }>() }));
  if (readable.size === 0) return none;
  const candidates: { key: string; type: TypeAccess; property: PropertyAccess; connectionId: string }[] = [];
  for (const t of access.types.values()) {
    for (const p of t.properties.values()) {
      if (candidates.length >= MAX_HELD_COLUMNS) break;
      if (p.effect !== 'allow' || p.property.dataType !== 'string' || p.property.computedFunctionVersionId !== null || p.property.mappings.length !== 1) continue;
      // A title may itself be a category (an order with no name is titled by its status): the profile decides, not the role.
      if (p.property.identityId === t.type.primaryKeyPropertyIdentityId) continue;
      const m = p.property.mappings[0]!;
      const where = `${m.connectionId}/${m.sourceObject}/${m.fieldPath}`;
      const profile = profiles.get(where);
      if (!readable.has(m.connectionId) || keyFields.has(where) || profile === undefined || profile.distinct === null) continue;
      const category = profile.distinct >= 1 && profile.distinct <= MAX_HELD_VALUES && (profile.longest ?? 0) <= 80 && (profile.distinct < profile.rows || profile.rows <= 12);
      if (category) candidates.push({ key: `${t.type.id}:${p.property.identityId}`, type: t, property: p, connectionId: m.connectionId });
    }
  }
  if (candidates.length === 0) return none;
  const cacheKey = compileValuesKeys.key(ctx.request.organisationId!, { membershipId: who, ontologyVersion: versionId });
  const kept: Record<string, string[]> = { ...((await deps.data.read(compileValuesKeys, cacheKey).catch(() => undefined)) ?? {}) };
  const missing = candidates.filter((c) => kept[c.key] === undefined);
  for (let i = 0; i < missing.length; i += HELD_READS_AT_ONCE) {
    await Promise.all(missing.slice(i, i + HELD_READS_AT_ONCE).map(async (c) => {
      const plan = {
        schemaVersion: '1', ontologyVersionId: versionId, nodes: [{ objectTypeId: c.type.type.id, filters: [] }], hops: [], select: [], sort: [], extract: [], distinct: [],
        aggregate: { groupBy: [{ node: 0, property: c.property.property.identityId }], measures: [{ fn: 'count', node: 0, as: 'n' }], shares: [] }, limit: MAX_HELD_VALUES + 1,
      } as unknown as QueryPlan;
      const ran = await execute(deps, ctx, plan, {}, uuidv7(), 'structured').catch(() => undefined);
      if (ran === undefined || !('result' in ran)) { kept[c.key] = []; return; }
      const values = ran.result.page.groups.map((g) => g.key[c.property.property.apiName]).filter((v): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 80);
      // More than a category holds, or anything shaped like personal data: never said.
      kept[c.key] = ran.result.page.groups.length > MAX_HELD_VALUES || values.some((v) => findValuePatterns(v).length > 0) ? [] : [...new Set(values)].sort();
    }));
  }
  if (missing.length > 0) await deps.data.put(compileValuesKeys, cacheKey, kept).catch(() => undefined);
  const held = new Map(candidates.filter((c) => (kept[c.key] ?? []).length > 0).map((c) => [c.key, kept[c.key]!]));
  const from = [...new Set(candidates.filter((c) => held.has(c.key)).map((c) => c.connectionId))];
  return { held, from };
}

/** ENG-783: the plan's values with each unmatched one written as the system writes the same words; none where one is not found. */
function respell(parameters: PlanParameters, unmatched: NonNullable<z.output<typeof queryResult>['unmatched']>): PlanParameters | undefined {
  const out: Record<string, PlanParameters[string]> = { ...parameters };
  for (const u of unmatched) {
    const name = Object.keys(out).find((k) => out[k] === u.value || (Array.isArray(out[k]) && (out[k] as unknown[]).includes(u.value)));
    if (name === undefined) return undefined;
    const v = out[name];
    out[name] = Array.isArray(v) ? (v as unknown[]).map((x) => (x === u.value ? u.spelt! : x)) as PlanParameters[string] : u.spelt!;
  }
  return out as PlanParameters;
}

/** ENG-783: whether a plan holds a value the question gave as text, in an equality or an exclusion (checked against the records). */
function givesText(plan: QueryPlan, parameters: PlanParameters): boolean {
  const text = (v: unknown) => typeof v === 'string' || (Array.isArray(v) && v.some((x) => typeof x === 'string'));
  return plan.nodes.some((n) => n.filters.some((f) => (f.op === 'eq' || f.op === 'in' || f.op === 'ne') && f.value !== undefined && 'param' in f.value
    && text(parameters[(f.value as { param: string }).param])));
}

/**
 * ENG-783: what the model is told of a value no record holds: where it is held (properties' names) and, where its system
 * lets Silo's AI read its records, that the vocabulary lists the property's values. Names only: never a record value.
 */
async function valueHints(deps: CompileDeps, ctx: HandlerContext, unmatched: NonNullable<z.output<typeof queryResult>['unmatched']>): Promise<{ text: string; shown: number }> {
  const ids = [...new Set(unmatched.flatMap((u) => (u.connectionId === undefined || u.values === undefined ? [] : [u.connectionId])))];
  const readable = ids.length === 0 ? new Set<string>() : await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const out = new Set<string>();
    for (const id of ids) if ((await connectionRepo.findById(db, id))?.aiReadsText === true) out.add(id);
    return out;
  }, { readOnly: true });
  let shown = 0;
  const parts = unmatched.map((u) => {
    const said = [`no record has "${u.value.slice(0, 100)}" in ${u.property}`];
    if ((u.heldIn ?? []).length > 0) said.push(`${u.heldIn!.join(' or ')} holds it, so filter that property instead`);
    // The values themselves reach the model only in the vocabulary, under the planning-values carve-out (heldValues).
    if (u.values !== undefined && u.connectionId !== undefined && readable.has(u.connectionId)) {
      shown += 1;
      said.push(`the vocabulary lists the values ${u.property} holds (held): use the one the question means`);
    }
    return said.join('; ');
  });
  return { text: `${parts.join('. ')}. Plan again with the value as the system writes it, or say it cannot be answered`.slice(0, 1_500), shown };
}

/** A stored plan run with its bound values, under the caller's access now. Never metered. */
export async function runCompiled(deps: CompileDeps, ctx: HandlerContext, planId: string, input: z.output<typeof runCompiledPlan.body>)
  : Promise<z.output<typeof runCompiledPlan.response>> {
  // A chain kept from a question (37.8): run step by step; its answer is the last step's (a comparison's first side, its second beside it in Analysis).
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => compiledManifestRepo.findById(db, planId), { readOnly: true });
  if (row?.kind === 'analysis') {
    const ran = await runChainSteps(deps, ctx, planId, { bindingId: input.bindingId, trigger: input.trigger, purposeSessionIds: input.purposeSessionIds });
    const refused = ran.steps.find((x) => x.outcome === 'refused');
    if (refused?.outcome === 'refused') return { outcome: 'refusal', refusal: refused.refusal };
    const last = ran.last[0];
    if (last === undefined) return { outcome: 'refusal', refusal: { code: 'analysis.not_run', reason: 'the chain has no step that ran' } };
    return { outcome: 'answer', result: last };
  }
  const stored = await compiledPlan(deps, ctx, planId);
  const parameters = await boundParameters(deps, ctx, planId, input.bindingId);
  if (isRefusal(parameters)) return { outcome: 'refusal', refusal: parameters };
  const ran = await execute(deps, ctx, stored.plan, parameters, planId, input.trigger, input.purposeSessionIds);
  if ('refusal' in ran) return { outcome: 'refusal', refusal: ran.refusal };
  // A question's own run (Ask plans, then runs): a value it gave that nothing holds is said, as when compile runs it.
  const unmatched = input.trigger === 'authored' ? unmatchedRefusal(ran.result) : undefined;
  return unmatched === undefined ? { outcome: 'answer', result: ran.result } : { outcome: 'refusal', refusal: unmatched };
}

/** D405: what a type holding money is, by its name: what people spend. */
const SPENT_ON = /(purchase|order|payment|transaction|expense|receipt|invoice|bill|booking|subscription|spend|charge)/i;
/** D405: a property naming who was paid or bought from: what a total is asked "at". */
const WHO_PAID = /(paid_to|payee|merchant|vendor|supplier|seller|shop|store|retailer|company|customer|account|counterparty|category)/i;
/** D405: a number named for money, where the type says no currency. */
const MONEY_NAMED = /(^|_)(amount|total|price|cost|paid|value|fee|spend|spent|revenue)(_|$)/i;
/** UI polish, 8 Dec 2026: a price per unit is never added up as if it were spend ("total unit cost"). */
const PER_UNIT = /(^|_)(unit|per|price|rate)(_|$)|(unit|per)[A-Z]/;
/** A name's closing key word ("Supplier Id"): the question asks about the supplier, not its id. */
const KEY_WORD = /\s*\b(id|ref|reference|code|key|number|no)$/i;
/** D405: how long the values behind a suggestion are waited for. */
const SUGGEST_WAIT_MS = 6_000;

/** See suggestQuestions (D405). */
export async function suggestFirstQuestions(deps: CompileDeps, ctx: HandlerContext): Promise<z.output<typeof suggestQuestions.response>> {
  const call = callOf(ctx);
  const versionId = (await activeVersion(plannerDeps(deps), call)).id;
  const access = await readerAccess(plannerDeps(deps), call, await manifestOf(plannerDeps(deps), call, versionId));
  if (isRefusal(access)) return { questions: [] };
  // Suggested in the person's own words, where they have named things (their own model).
  const vocabulary = vocabularyView(layOwn(access, await ownLayer(deps, ctx)));
  type Question = z.output<typeof suggestQuestions.response>['questions'][number];
  const fromData: Question[] = [];
  const fromNames: Question[] = [];
  // Their own model, stage 4: the types they use most come first, each question about one saying so; the rest by name.
  const learned = await learnedTypes(deps, ctx).catch(() => new Map<string, LearnedUse>());
  const types = [...vocabulary.objectTypes].sort((a, b) => (learned.get(b.id)?.score ?? 0) - (learned.get(a.id)?.score ?? 0) || a.pluralName.localeCompare(b.pluralName));
  const why = (t: { id: string; pluralName: string }) => {
    const use = learned.get(t.id);
    return use === undefined ? {} : { why: firstBecause(use, t.pluralName.toLowerCase()) };
  };
  const money = types.flatMap((t) => {
    const full = access.manifest.objectTypes.find((x) => x.id === t.id);
    const view = (id: string) => full?.properties.find((q) => q.identityId === id);
    // Held by the system, never computed (an AI function's amount is read by the AI for every record: never for a suggestion).
    const amount = t.properties.find((p) => p.effect === 'allow' && (p.dataType === 'decimal' || p.dataType === 'integer') && view(p.identityId)?.computedFunctionVersionId == null
      && !PER_UNIT.test(p.apiName) && (moneyOf(view(p.identityId)?.typeParams as Record<string, unknown> | undefined) !== undefined || MONEY_NAMED.test(p.apiName)));
    if (amount === undefined) return [];
    const texts = t.properties.filter((p) => p.effect === 'allow' && p.dataType === 'string' && !/(currency|ccy)/i.test(p.apiName) && view(p.identityId)?.computedFunctionVersionId == null);
    // Who was paid, by name; else the title, where it names (an identifier names nothing to ask about).
    const who = texts.find((p) => WHO_PAID.test(p.apiName)) ?? texts.find((p) => p.identityId === t.titleProperty && p.identityId !== t.primaryKey);
    return [{ t, amount, who }];
  }).slice(0, 2);
  await Promise.all(money.map(async ({ t, amount, who }) => {
    const spent = SPENT_ON.test(`${t.apiName} ${t.pluralName}`);
    const total = amount.displayName.toLowerCase();
    if (who !== undefined) {
      const plan = queryPlan.parse({
        schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: versionId,
        nodes: [{ objectTypeId: t.id, filters: [{ property: who.identityId, op: 'is_not_null' }] }],
        aggregate: { groupBy: [{ node: 0, property: who.identityId }], measures: [{ fn: 'sum', node: 0, property: amount.identityId, as: 'total' }] },
        sort: [{ measure: 'total', direction: 'desc' }], limit: 5,
      });
      // Read as the person, briefly: a slow or refused read leaves the questions from names.
      const ran = await Promise.race([
        deps.services.call(runPlan, { body: { plan, parameters: {}, trigger: 'structured', useCache: true } }, opts(ctx)).catch(() => undefined),
        new Promise<undefined>((resolve) => { setTimeout(() => resolve(undefined), SUGGEST_WAIT_MS).unref(); }),
      ]);
      // A value naming another object (an invoice's supplier) by that object's title, as answers say it (D388).
      const titles = ran?.outcome === 'answer' ? ran.result.columns.find((c) => c.apiName === who.apiName)?.references?.titles ?? {} : {};
      const names = ran?.outcome === 'answer'
        ? ran.result.page.groups.map((g) => g.key[who.apiName]).filter((v): v is string => typeof v === 'string' && v.trim() !== '')
          // ENG-776: an identifier whose record's title could not be read ("ACC-328") names nothing a person asks about.
          .filter((v) => titles[v] !== undefined || !/(_id|_code|_ref|Id)$/.test(who.apiName))
          .map((v) => (titles[v] ?? v).trim()).filter((v) => v.length <= 60 && !v.includes(' / '))
        : [];
      if (names[0] !== undefined) fromData.push({ text: spent ? `How much has been spent at ${names[0]}?` : `What is the total ${total} for ${names[0]}?`, objectTypeId: t.id, basis: 'from_data', ...why(t) });
      if (names[1] !== undefined && names[2] !== undefined) {
        fromData.push({ text: spent ? `How much was spent at ${names[1]} and ${names[2]}?` : `What is the total ${total} for ${names[1]} and ${names[2]}?`, objectTypeId: t.id, basis: 'from_data', ...why(t) });
      }
      fromNames.push({ text: spent ? `Where has the most been spent?` : `Which ${who.displayName.replace(KEY_WORD, '').toLowerCase()} has the highest total ${total}?`, objectTypeId: t.id, basis: 'from_names', ...why(t) });
    }
    if (t.defaultTimeField !== null) {
      fromNames.push({ text: spent ? 'How much was spent each month?' : `What was the total ${total} each month?`, objectTypeId: t.id, basis: 'from_names', ...why(t) });
    }
  }));
  // The rest by their names, as before: a count, and a count by a property (those they use most first).
  for (const t of types) {
    if (fromNames.length >= 6 || money.some((m) => m.t.id === t.id)) continue;
    const by = t.properties.find((p) => p.effect === 'allow' && (p.dataType === 'enum' || p.dataType === 'string') && p.identityId !== t.titleProperty);
    fromNames.push({ text: by !== undefined && fromNames.length % 2 === 1 ? `How many ${t.pluralName.toLowerCase()} are there by ${by.displayName.toLowerCase()}?` : `How many ${t.pluralName.toLowerCase()} are there?`, objectTypeId: t.id, basis: 'from_names', ...why(t) });
  }
  // Each question once (two types naming the same shop ask the same thing); those about what they use most first.
  const seen = new Set<string>();
  const unique = [...fromData.slice(0, 3), ...fromNames].filter((q) => !seen.has(q.text.toLowerCase()) && seen.add(q.text.toLowerCase()) !== undefined);
  const first = [...unique.filter((q) => q.why !== undefined), ...unique.filter((q) => q.why === undefined)];
  return { questions: first.slice(0, 4) };
}

/** See runPlanBehind (D401). */
export async function runBehind(deps: CompileDeps, ctx: HandlerContext, planId: string, input: z.output<typeof runPlanBehind.body>)
  : Promise<z.output<typeof runPlanBehind.response>> {
  const refuse = (code: string, reason: string) => ({ outcome: 'refusal' as const, refusal: { code, reason } });
  const stored = await compiledPlan(deps, ctx, planId);
  const plan = stored.plan;
  if (plan.aggregate === undefined) return refuse('compile.behind_not_figure', 'this answer lists its records already');
  const root = plan.nodes[0]!;
  if (root.objectTypeId === undefined) return refuse('compile.behind_interface', 'the records behind a figure over several types are opened from each type');
  const parameters = await boundParameters(deps, ctx, planId, input.bindingId);
  if (isRefusal(parameters)) return { outcome: 'refusal', refusal: parameters };
  const manifest = await manifestOf(plannerDeps(deps), callOf(ctx), plan.ontologyVersionId);
  const type = manifest.objectTypes.find((t) => t.id === root.objectTypeId);
  if (type === undefined) return refuse('compile.behind_type_unknown', 'the type the answer read is not in the ontology now');
  const nameOf = (id: string) => type.properties.find((p) => p.identityId === id)?.apiName ?? plan.extract.find((x) => x.id === id)?.apiName;
  // The group, by its key: each key property equal to the group's value (or empty, for the group of none).
  const params: PlanParameters = { ...parameters };
  let next = Math.max(0, ...Object.keys(parameters).map((k) => Number(k.slice(1)))) + 1;
  const filters = [...root.filters];
  for (const g of plan.aggregate.groupBy) {
    const api = nameOf(g.property);
    if (g.node !== 0 || g.bucket !== undefined || api === undefined) {
      return refuse('compile.behind_group_unsupported', 'the records behind a group by period or by a linked record are opened from the table');
    }
    if (!(api in input.key)) return refuse('compile.behind_key_missing', `the group's ${api} was not given`);
    const value = input.key[api];
    if (value === null || value === undefined) filters.push({ property: g.property, op: 'is_null' });
    else {
      const param = `p${next++}`;
      params[param] = value;
      filters.push({ property: g.property, op: 'eq', value: { param } });
    }
  }
  if (filters.length > 20) return refuse('compile.behind_too_narrow', 'this figure has too many conditions to list its records');
  // By title, with the group's and the measures' properties; the largest amount first.
  const measured = plan.aggregate.measures.filter((m) => m.node === 0 && m.property !== undefined).map((m) => m.property!);
  const select = [...new Set([type.titlePropertyIdentityId, ...plan.aggregate.groupBy.map((g) => g.property), ...measured])]
    .filter((id): id is string => typeof id === 'string' && nameOf(id) !== undefined).map((property) => ({ node: 0, property }));
  const amount = plan.aggregate.measures.find((m) => m.node === 0 && m.property !== undefined && m.fn !== 'count_distinct');
  const { aggregate: _a, ...rest } = plan;
  const behind: QueryPlan = {
    ...rest, nodes: [{ ...root, filters }, ...plan.nodes.slice(1)], select,
    sort: amount === undefined ? [] : [{ property: amount.property!, direction: 'desc' }], limit: BEHIND_LIMIT,
  };
  const explanation = await bound(deps, ctx, behind, params, input.purposeSessionIds);
  if (isRefusal(explanation)) return { outcome: 'refusal', refusal: explanation };
  const behindId = await keepPlan(deps, ctx, behind, classOf(behind));
  const ran = await execute(deps, ctx, behind, params, behindId, 'structured', input.purposeSessionIds);
  return 'refusal' in ran ? { outcome: 'refusal', refusal: ran.refusal } : { outcome: 'answer', planId: behindId, result: ran.result };
}

/** A binding copied to a new holder, as a saved view made from an Ask turn keeps the turn's values. */
export async function copyBinding(deps: CompileDeps, ctx: HandlerContext, fromId: string, toId: string): Promise<{ bindingId: string; planId: string }> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => planBindingRepo.findById(db, fromId), { readOnly: true });
  if (row === undefined) throw new AppError('not_found', 'no such binding', { code: 'compile.binding_not_found' });
  const parameters = await boundParameters(deps, ctx, row.compiledManifestId, fromId);
  if (isRefusal(parameters)) throw new AppError('integrity', parameters.reason, { code: parameters.code });
  await keepBinding(deps, ctx, toId, row.compiledManifestId, parameters);
  return { bindingId: toId, planId: row.compiledManifestId };
}

/** D385: words that name a reference a record is one of; and an amount's. */
const REFERENCE_WORDS = /\b(order|reference|ref|invoice|receipt|booking|transaction|confirmation)\b/i;
const MONEY_WORDS = /\b(amount|total|price|cost|spent|spend|paid|payment|charge|fee|value)\b/i;

/** A plan with its bound values in its parameters' places: { param: "p1" } becomes the value. */
function withValues(node: unknown, parameters: PlanParameters): unknown {
  if (Array.isArray(node)) return node.map((x) => withValues(x, parameters));
  if (node === null || typeof node !== 'object') return node;
  const o = node as Record<string, unknown>;
  if (Object.keys(o).length === 1 && typeof o['param'] === 'string') return parameters[o['param']] ?? null;
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, withValues(v, parameters)]));
}

/** Canonical JSON: keys sorted, so two plans equal in content are equal in text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

/** See comparePlans (D396). */
/**
 * A plan as its meaning, for comparing: a value read from text is known by its name, type and the text it reads, not by
 * the model's wording of what to find (which names its id), so a rewording alone is not a change; every use of it follows.
 */
export function byMeaning(plan: Record<string, unknown>): Record<string, unknown> {
  const extracts = (plan['extract'] ?? []) as { id: string; apiName: string; dataType: string; from: string[] }[];
  const keys = new Map(extracts.map((x) => [x.id, `read:${x.apiName}`]));
  const swap = (v: unknown): unknown => (typeof v === 'string' ? keys.get(v) ?? v
    : Array.isArray(v) ? v.map(swap) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v);
  const { extract: _e, ...rest } = plan;
  return {
    ...(swap(rest) as Record<string, unknown>),
    extract: extracts.map((x) => ({ apiName: x.apiName, dataType: x.dataType, from: [...x.from].sort() })).sort((a, b) => (a.apiName < b.apiName ? -1 : 1)),
  };
}

export async function comparePlansOf(deps: CompileDeps, ctx: HandlerContext, input: z.output<typeof comparePlans.body>): Promise<z.output<typeof comparePlans.response>> {
  const read = async (side: { planId: string; bindingId?: string | undefined }) => {
    const stored = await compiledPlan(deps, ctx, side.planId);
    const parameters = await boundParameters(deps, ctx, side.planId, side.bindingId);
    if (isRefusal(parameters)) throw new AppError('integrity', parameters.reason, { code: parameters.code });
    const { ontologyVersionId: _v, schemaVersion: _s, ...rest } = stored.plan as Record<string, unknown>;
    return withValues(rest, parameters) as Record<string, unknown>;
  };
  const [expectedPlan, actualPlan] = await Promise.all([read(input.expected), read(input.actual)]);
  const expected = byMeaning(expectedPlan);
  const actual = byMeaning(actualPlan);
  const parts = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  // A part one plan leaves out and the other holds empty (a plan made before the part existed) is the same.
  const held = (v: unknown) => (v === undefined || (Array.isArray(v) && v.length === 0) ? null : v);
  const differences = parts.filter((k) => canonical(held(expected[k])) !== canonical(held(actual[k])));
  return { same: differences.length === 0, differences };
}

/** See draftPlanTable. */
export async function draftTable(deps: CompileDeps, ctx: HandlerContext, planId: string, bindingId: string | undefined): Promise<z.output<typeof draftPlanTable.response>> {
  const stored = await compiledPlan(deps, ctx, planId);
  const plan = stored.plan;
  const parameters = await boundParameters(deps, ctx, planId, bindingId);
  if (isRefusal(parameters)) throw new AppError('integrity', parameters.reason, { code: parameters.code });
  const root = plan.nodes[0];
  if (root?.objectTypeId === undefined) throw new AppError('validation', 'a table is kept of one type\'s records, and this answer read an interface', { code: 'compile.table_unsupported' });
  const manifest = await manifestOf(plannerDeps(deps), callOf(ctx), plan.ontologyVersionId);
  const type = manifest.objectTypes.find((t) => t.id === root.objectTypeId);
  if (type === undefined) throw new AppError('not_found', 'the type the answer read is not in the ontology now', { code: 'compile.table_type_unknown' });
  const property = (id: string) => type.properties.find((p) => p.identityId === id);
  // D390: a property of the type computed by an AI function, read by the answer, is read again by the table's AI step.
  const aiFunction = (id: string) => {
    const p = property(id);
    return p?.computedFunctionVersionId == null ? undefined : manifest.functions.find((f) => f.version.id === p.computedFunctionVersionId && f.kind === 'ai');
  };
  const readByAi = [...new Set([...plan.select.filter((x) => x.node === 0 && x.property !== undefined).map((x) => x.property!), ...root.filters.map((f) => f.property)])]
    .filter((id) => aiFunction(id) !== undefined);
  const extract: { id: string; apiName: string; displayName: string; dataType: (typeof EXTRACT_TYPES)[number]; from: string[]; find: string; function?: { apiName: string; versionId: string } }[] = [
    ...(plan.extract ?? []),
    ...readByAi.map((id) => {
      const p = property(id)!;
      const fn = aiFunction(id)!;
      return { id, apiName: p.apiName, displayName: p.displayName, dataType: fn.version.outputType.dataType as (typeof EXTRACT_TYPES)[number],
        from: fn.version.inputs.propertyIdentityIds, find: fn.version.expression, function: { apiName: fn.apiName, versionId: fn.version.id } };
    }),
  ];
  if (extract.length === 0) {
    throw new AppError('validation', 'this answer read no values from text: a table is kept of what Silo\'s AI reads; make a pipeline in Studio for the rest', { code: 'compile.table_no_text' });
  }
  const extracted = new Set(extract.map((x) => x.id));
  // Every property the answer read of the root, its title, and what the AI reads from.
  const read = [
    type.titlePropertyIdentityId, ...plan.select.filter((s) => s.node === 0 && s.property !== undefined).map((s) => s.property!),
    ...root.filters.map((f) => f.property), ...extract.flatMap((x) => x.from),
  ].filter((id) => !extracted.has(id) && property(id) !== undefined);
  const propertyIds = [...new Set(read)].slice(0, 50);
  const notCarried: string[] = [];
  let search: { propertyId: string; words: string } | undefined;
  for (const f of root.filters) {
    const name = property(f.property)?.displayName ?? extract.find((x) => x.id === f.property)?.displayName ?? 'a property';
    const bound = f.value !== undefined && typeof f.value === 'object' && f.value !== null && 'param' in f.value ? parameters[(f.value as { param: string }).param] : undefined;
    if (f.op === 'search' && search === undefined && typeof bound === 'string' && bound.trim() !== '') search = { propertyId: f.property, words: bound.trim().slice(0, 200) };
    else notCarried.push(`${name} ${f.op === 'search' ? 'mentions' : f.op.replaceAll('_', ' ')} the value you gave: the table keeps every one; ask about it of the table`);
  }
  if (plan.hops.length > 0) notCarried.push('the links the answer followed: the table keeps the records it read; link it in the ontology');
  const fields: Extract<PipelineDocument['steps'][number], { op: 'extract' }>['fields'] = extract.map((x) => ({
    as: x.apiName, type: x.dataType, find: x.find, ...(x.function !== undefined ? { function: x.function } : {}),
  }));
  const added: { column: string; why: string }[] = [];
  const taken = new Set([...fields.map((f) => f.as), ...propertyIds.map((id) => property(id)!.apiName)]);
  const money = extract.some((x) => x.dataType === 'decimal' && (MONEY_WORDS.test(x.displayName) || MONEY_WORDS.test(x.find)));
  let identifier: string | null = extract.find((x) => x.dataType === 'string' && (REFERENCE_WORDS.test(x.displayName) || REFERENCE_WORDS.test(x.find)))?.apiName ?? null;
  if (money && identifier === null && !taken.has('reference') && fields.length < 5) {
    fields.push({ as: 'reference', type: 'string', find: 'the order, invoice, booking or receipt number this is about, exactly as written' });
    added.push({ column: 'reference', why: 'so one order mailed more than once (confirmed, then dispatched) is counted once' });
    identifier = 'reference';
  }
  if (money && !extract.some((x) => /currency/i.test(x.apiName)) && !taken.has('currency') && fields.length < 5) {
    fields.push({ as: 'currency', type: 'string', find: 'the currency of the amount, as its three-letter code (GBP, EUR, USD)' });
    added.push({ column: 'currency', why: 'so amounts in different currencies are never added together' });
  }
  const from = [...new Set(extract.flatMap((x) => x.from))].map((id) => property(id)?.apiName).filter((n): n is string => n !== undefined);
  const steps: PipelineDocument['steps'] = [{ op: 'extract', from, fields }];
  if (identifier !== null) steps.push({ op: 'dedupe', by: [identifier], keepEmpty: true });
  const document = pipelineDocument.parse({
    schemaVersion: '1',
    inputs: [{ id: type.apiName.slice(0, 31).replace(/^[^a-z]+/, 'x'), objectTypeId: type.id, propertyIds, limit: 50_000, ...(search === undefined ? {} : { search }) }],
    steps,
  });
  return { document, identifier, added, notCarried };
}

export async function compiledPlan(deps: CompileDeps, ctx: HandlerContext, planId: string): Promise<z.output<typeof getCompiledPlan.response>> {
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => compiledManifestRepo.findById(db, planId), { readOnly: true });
  const plan = row ? queryPlan.safeParse(row.manifest) : undefined;
  if (!row || !plan?.success) throw new AppError('not_found', 'no such plan', { code: 'compile.plan_not_found' });
  return {
    planId: row.id, plan: plan.data, compileClass: row.compileClass, ontologyVersionId: row.ontologyVersionId,
    policyVersion: Number(row.policyVersion), createdAt: row.createdAt,
  };
}

export async function vocabularyOf(deps: CompileDeps, ctx: HandlerContext, ontologyVersionId: string | undefined, branchId?: string)
  : Promise<z.output<typeof getVocabulary.response>> {
  const call = callOf(ctx);
  const versionId = ontologyVersionId ?? (await activeVersion(plannerDeps(deps), call, branchId)).id;
  const access = await readerAccess(plannerDeps(deps), call, await manifestOf(plannerDeps(deps), call, versionId));
  if (isRefusal(access)) throw new AppError('forbidden', access.reason, { code: access.code });
  return vocabularyView(layOwn(access, await ownLayer(deps, ctx)));
}

/** The reader's own model (4 Dec 2026): their names, calculations and metrics; none for a service or service principal. */
export async function ownLayer(deps: CompileDeps, ctx: HandlerContext): Promise<OwnLayer> {
  return inTransaction(deps.databases.pool('control'), ctx.request, (db) => readOwnLayer(db, ctx.request.membershipId), { readOnly: true });
}

/** What the model may say a failure is (39.4): simulation's forms, no defaults (the model gateway refuses sample values). */
const modelFailureSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('failure'),
    failure: z.object({
      form: z.enum(FAILURE_FORMS), delay: duration.optional(), period: duration.optional(), capacityRemaining: z.number().gt(0).lt(1).optional(),
      asWritten: z.string().max(200),
    }),
  }),
  z.object({ outcome: z.literal('unanswerable') }),
]);
const FAILURE_OUTPUT = outputSpec('StatedFailure', modelFailureSchema);
const FAILURE_INSTRUCTIONS = [
  'State the failure the question describes for the objects it is asked about, in one of these forms: unavailable; delayed (give the delay);',
  'unavailable_for_period (give how long); reduced_capacity (give the share of capacity left, between 0 and 1). Give each duration as a number and a unit',
  '(minutes, hours, days or weeks), with the asker\'s words for the failure. Never compute dates. If the question states no failure, answer unanswerable.',
].join('\n');

/** Ask's start a scenario (36.4): the failure in words to a stated failure, for a type the asker may see; charged as a compile. */
export async function compileFailureStatement(deps: CompileDeps, ctx: HandlerContext, input: { question: string; objectTypeId: string })
  : Promise<z.output<typeof compileFailure.response>> {
  const refusal = (code: string, reason: string) => ({ outcome: 'refusal' as const, refusal: { code, reason } });
  if (!await allowed(deps, ctx, 'query.compile')) return refusal('compile.not_permitted', 'you may not compile questions');
  const call = callOf(ctx);
  const manifest = await manifestOf(plannerDeps(deps), call, (await activeVersion(plannerDeps(deps), call)).id);
  const access = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(access)) return { outcome: 'refusal', refusal: access };
  const type = access.types.get(input.objectTypeId);
  if (type === undefined) return refusal('compile.unknown_object_type', 'that object type is not available to you');
  const reply = await deps.services.call(callModel, {
    body: {
      role: 'compile', instructions: FAILURE_INSTRUCTIONS, question: input.question, output: FAILURE_OUTPUT,
      vocabulary: { objectTypes: [{ name: type.type.apiName, description: type.type.displayName.slice(0, 2_000), properties: [] }] },
    },
  }, { ...opts(ctx), timeoutMs: 60_000 }).catch((error: unknown) => {
    if (isAppError(error) && error.code === 'model.output_invalid') return undefined;
    throw error;
  });
  const output = reply === undefined ? undefined : modelFailureSchema.safeParse(reply.output);
  if (output === undefined || !output.success) return refusal('compile.could_not_compile', 'the failure could not be stated from that');
  if (output.data.outcome === 'unanswerable') return refusal('compile.not_a_failure', 'that states no failure: say how the objects fail, and for how long');
  const failure = output.data.failure;
  // Checked as simulation checks a stated failure: each form with its own measure, and only it.
  const { asWritten: _words, ...measure } = failure;
  const checked = statedFailure.safeParse({ ...measure, objectTypeId: input.objectTypeId, objectIds: [input.objectTypeId] });
  if (!checked.success) return refusal('compile.failure_invalid', 'each form states its own measure: a delay, a period, or the capacity left');
  let charged;
  try {
    const out = await deps.services.call(charge, { body: { operation: 'compile', correlationId: uuidv7() } },
      { ...opts(ctx), idempotencyKey: `chg.${sha256(`${ctx.idempotencyKey ?? uuidv7()}`).toString('hex').slice(0, 48)}` });
    charged = out.charged ? { charged: true as const, transactionId: out.transactionId, weight: out.weight } : { charged: false as const, reason: out.reason };
  } catch (error) {
    if (isAppError(error) && (CHARGE_REFUSALS as readonly string[]).includes(error.code ?? '')) return refusal(error.code!, error.message.slice(0, 1_000));
    throw error;
  }
  await recordQueryEvent(deps.databases, ctx.request, ctx.correlationId, 'compile_requested', { failure: true, question_length: input.question.length });
  return { outcome: 'failure', failure, charge: charged };
}

/** D423: each metric the caller may use, worked out now over everything as the organisation defined it. Never metered. */
/**
 * D425: a plan in the model's names, from code or an AI agent: translated as the model's plan is (names checked against
 * what the caller may see, values bound as parameters), bounded, kept and run, with each object's records. No model.
 */
export async function runNamedPlanNow(deps: CompileDeps, ctx: HandlerContext, raw: unknown): Promise<z.output<typeof runNamedPlan.response>> {
  const parsed = modelPlanSchema.safeParse(raw);
  if (!parsed.success) {
    const said = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`).join('; ');
    return { outcome: 'refusal', refusal: { code: 'compile.plan_invalid', reason: `the plan is not in the plan language: ${said}`.slice(0, 1_000), element: { kind: 'plan' } } as Refusal };
  }
  const call = callOf(ctx);
  const versionId = (await activeVersion(plannerDeps(deps), call)).id;
  const manifest = await manifestOf(plannerDeps(deps), call, versionId);
  const access = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(access)) return { outcome: 'refusal', refusal: access };
  const translated = translate({ outcome: 'plan', plan: parsed.data }, access);
  if ('clarification' in translated) return { outcome: 'clarification', clarification: translated.clarification };
  if (!('plan' in translated)) {
    return { outcome: 'refusal', refusal: 'refusal' in translated ? translated.refusal : { code: 'compile.plan_invalid', reason: 'a plan is nodes, hops and what to show', element: { kind: 'plan' } } as Refusal };
  }
  const explanation = await bound(deps, ctx, translated.plan, translated.parameters);
  if (isRefusal(explanation)) return { outcome: 'refusal', refusal: explanation };
  const planId = await keepPlan(deps, ctx, translated.plan, classOf(translated.plan));
  const ran = await execute(deps, ctx, translated.plan, translated.parameters, planId, 'structured', undefined, { references: true });
  if ('refusal' in ran) return { outcome: 'refusal', refusal: ran.refusal };
  return { outcome: 'answer', planId, result: ran.result };
}

/** A metric's measure's name for one of its parts, as translate names a share's part and whole. */
const metricAlias = (apiName: string, suffix: string) => `${apiName.slice(0, 62 - suffix.length)}${suffix}`;
const COUNTED = '_counted';

/**
 * ENG-562: beside a total, an average, a lowest or a highest, how many values it measured (the same objects, conditions
 * and property, counted), so a change to some records can be worked through it. A share already counts its whole.
 */
function withCounted(plan: QueryPlan, metric: MetricView): QueryPlan {
  if (metric.measure === 'count' || metric.measure === 'share' || plan.aggregate === undefined) return plan;
  const measure = plan.aggregate.measures.find((x) => x.as === metric.apiName);
  if (measure === undefined) return plan;
  const counted = { ...measure, fn: 'count' as const, as: metricAlias(metric.apiName, COUNTED) };
  return { ...plan, aggregate: { ...plan.aggregate, measures: [...plan.aggregate.measures, counted] } };
}

export async function measureMetricsNow(deps: CompileDeps, ctx: HandlerContext, metricIds: readonly string[] | undefined, carried: readonly CarriedMetric[] = [])
  : Promise<z.output<typeof measureMetrics.response>> {
  const call = callOf(ctx);
  const versionId = (await activeVersion(plannerDeps(deps), call)).id;
  const manifest = await manifestOf(plannerDeps(deps), call, versionId);
  const base = await readerAccess(plannerDeps(deps), call, manifest);
  if (isRefusal(base)) return { measured: [], computedAt: new Date().toISOString() };
  // Their own model: their own metrics after the organisation's, and their names for the organisation's; and a person's
  // own metrics the caller carries (a Cron watching its owner's), under the caller's access.
  const carriedCalculations = carried.flatMap((x) => x.calculations);
  const access = layCarried(layOwn(base, await ownLayer(deps, ctx)), carried,
    carriedCalculations.some((c) => c.recipe.kind === 'in_set') ? await setsOf(plannerDeps(deps), call, carriedCalculations) : undefined);
  const usable = metricsOf(access);
  const mine = new Set((access.own?.metrics ?? []).map((m) => m.id));
  const wanted = [...(manifest.metrics ?? []), ...(access.own?.metrics ?? [])]
    .filter((m) => m.status !== 'retired' && m.status !== 'proposed' && (metricIds === undefined || metricIds.includes(m.id)));
  const measured = await Promise.all(wanted.map(async (m) => {
    const theirs = access.own?.names.metrics.get(m.id);
    const out = {
      metricId: m.id, apiName: m.apiName, displayName: theirs ?? m.displayName, unit: m.unit, better: m.better, target: m.target,
      ...(theirs === undefined ? {} : { organisationName: m.displayName }), ...(mine.has(m.id) ? { yours: true as const } : {}),
    };
    if (!usable.some((u) => u.id === m.id)) return { ...out, value: null, meets: null, refused: 'it reads something you may not see', planId: null };
    const type = access.types.get(m.objectTypeId)!.type;
    const translated = translate({ outcome: 'plan', plan: { nodes: [{ objectType: type.apiName }], aggregate: { metrics: [{ metric: m.apiName, node: 0 }] } } }, access);
    if (!('plan' in translated)) return { ...out, value: null, meets: null, refused: 'refusal' in translated ? translated.refusal.reason : 'it could not be worked out', planId: null };
    const plan = withCounted(completeOwn(translated.plan, access.own?.calculations), m);
    const explanation = await bound(deps, ctx, plan, translated.parameters);
    if (isRefusal(explanation)) return { ...out, value: null, meets: null, refused: explanation.reason, planId: null };
    const planId = await keepPlan(deps, ctx, plan, classOf(plan));
    const ran = await execute(deps, ctx, plan, translated.parameters, planId, 'structured');
    if ('refusal' in ran) return { ...out, value: null, meets: null, refused: ran.refusal.reason, planId };
    const measures = ran.result.page.groups[0]?.measures ?? {};
    const numberOf = (raw: unknown) => {
      const n = typeof raw === 'number' ? raw : raw === null || raw === undefined ? null : Number(raw);
      return n !== null && Number.isFinite(n) ? n : null;
    };
    const value = numberOf(measures[m.apiName]);
    const meets = value === null || m.target === null ? null : m.better === 'higher' ? value >= m.target : value <= m.target;
    const counted = m.measure === 'count' ? value : numberOf(measures[metricAlias(m.apiName, m.measure === 'share' ? '_whole' : COUNTED)]);
    return { ...out, value, meets, refused: null, planId, counted: counted === null ? null : Math.round(counted) };
  }));
  return { measured, computedAt: new Date().toISOString() };
}
