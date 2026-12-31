// The compile stage (spec 26): a question in the organisation's own words becomes a
// validated plan over the ontology, in this order and no other (26.2):
//
//   vocabulary → model → compile → plan → bounds → charge → execute
//
// - vocabulary: what this reader may see, resolved before any model call; what they cannot
//   see is never named, so it cannot enter a plan (26.3);
// - model: the question and the vocabulary through model-gateway, names and types only;
// - compile: schema validity and referential truth; a plan naming anything not offered is
//   refused, never repaired (26.5);
// - plan and bounds: the planner decomposes it and states its bounds (26.7, 26.10);
// - charge: metering, only once a plan exists, keyed so a retry never charges twice;
// - execute: the executor runs it.
//
// Structured callers (a saved view, an Explorer filter, a Studio widget, a Cron) enter at
// compile with a plan in structure: vocabulary still first, no model call, never metered.

import { z } from 'zod';
import { keptStep, stepOutcome } from './analysis.contract.ts';
import { defineContract, MAX_TIMEOUT_MS } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { pipelineDocument } from '../workspace/pipeline.contract.ts';
import { computation, FAILURE_CLASSES } from '../workspace/compute.contract.ts';
import { DATA_TYPES, METRIC_UNITS, metricView } from '../ontology/manifest.contract.ts';
import { queryResult, RUN_TIMEOUT_MS } from '../executor/result.contract.ts';
import { clarification, planCalculation, planExplanation, planParameters, queryPlan, refusal } from '../planner/plan.contract.ts';
import { duration } from '../simulation/graph.contract.ts';
import { FAILURE_FORMS } from '../simulation/scenario.contract.ts';

export const COMPILE_CLASSES = ['standard', 'advanced'] as const;

/**
 * How hard Ask works on a question, as the person sets it (Claude's effort, 7 Dec 2026). low: the fast model only, never
 * the strongest, and the model at low effort. medium: the fast model first, the strongest where it could not plan the
 * question (D399). high: the strongest model first at high effort, and a question may be answered as a chain of steps
 * (37.8, query.advanced).
 */
export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

const charged = z.discriminatedUnion('charged', [
  z.object({ charged: z.literal(true), transactionId: z.string(), weight: z.string() }),
  z.object({ charged: z.literal(false), reason: z.enum(['never_metered', 'rephrase_window']) }),
]);

/** A deprecated element the plan uses (spec 25.7): still usable, with its replacement and retirement date. */
export const deprecationNotice = z.object({
  kind: z.literal('deprecated'),
  elementKind: z.enum(['object_type', 'link_type']),
  elementId: z.uuid(),
  apiName: z.string(),
  replacedById: z.uuid().nullable(),
  retireAfter: z.string().nullable(),
});
export type DeprecationNotice = z.infer<typeof deprecationNotice>;

/**
 * D419, what Ask made, open beside the conversation (references only: its blocks by id, each answer's plan): a message
 * may change it. An edit is named operations over its blocks; the words in them are Silo's AI's (record values, as a
 * reply's), never a figure: an answer's figure is referred to as {{its block id}} and drawn from the answer itself.
 */
export const SHOW_AS = ['table', 'chart', 'summary', 'ranking', 'series', 'distribution', 'composition', 'comparison'] as const;
const blockRef = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const editOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('show'), block: blockRef, as: z.enum(SHOW_AS) }),
  z.object({ op: z.literal('rename'), title: z.string().min(1).max(200) }),
  z.object({ op: z.literal('add'), style: z.enum(['heading', 'paragraph']), text: z.string().min(1).max(4_000), after: blockRef.optional() }),
  z.object({ op: z.literal('reword'), block: blockRef, text: z.string().min(1).max(4_000) }),
  z.object({ op: z.literal('remove'), block: blockRef }),
  z.object({ op: z.literal('move'), block: blockRef, before: blockRef.optional() }),
]);
export type EditOp = z.infer<typeof editOp>;
export const openThing = z.strictObject({
  blocks: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ id: blockRef, kind: z.literal('answer'), planId: z.uuid() }),
    z.strictObject({ id: blockRef, kind: z.literal('heading') }),
    z.strictObject({ id: blockRef, kind: z.literal('paragraph') }),
  ])).min(1).max(60),
});
export type OpenThingInput = z.infer<typeof openThing>;

const compiled = {
  planId: z.uuid(),
  plan: queryPlan,
  parameters: planParameters,
  compileClass: z.enum(COMPILE_CLASSES),
  /** Every compile that uses a deprecated element says so (spec 25.7). */
  notices: z.array(deprecationNotice).optional(),
  /**
   * The object types the question was compiled against, when the reader's vocabulary was
   * narrowed (decision 2026-11-15), and whether it was widened to all of it once.
   */
  narrowing: z.object({ objectTypeIds: z.array(z.uuid()), widened: z.boolean() }).optional(),
  /**
   * D377: what the question was about, in the model's own words and never a value: "Number of suppliers by region",
   * "Suppliers by rating". A new Ask thread is named by it.
   */
  subject: z.string().max(120).optional(),
  /** D419: with something open, the answer of it this question asks differently, by its block id. */
  replaces: z.string().optional(),
  /** D419: how it is first shown, from the question's words and the plan's shape (never the model's choice); absent, its table. */
  presentation: z.enum(['chart', 'table', 'summary']).optional(),
};

/**
 * A change the question asks for (spec 42.9), compiled, never executed: Ask turns it into a
 * draft a person submits through the mutation path. It names the object type, the operation,
 * the properties with the values written in the question (record values, the asker's own),
 * the plan that finds the records an update or delete changes (its values bound under the
 * request's binding), and how it would be made: the confirmed Action types that fit, each
 * with its parameters pre-filled (one is bound; several, the person chooses), or, where none
 * fits, the generic governed edit, where the organisation allows it.
 */
export const compiledIntent = z.object({
  objectTypeId: z.uuid(),
  operation: z.enum(['update', 'create', 'delete']),
  /** Property API names to the values written in the question. */
  set: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  clear: z.array(z.string()),
  targetsPlanId: z.uuid().nullable(),
  candidates: z.array(z.object({
    actionTypeId: z.uuid(), actionTypeVersionId: z.uuid(), apiName: z.string(), displayName: z.string(),
    parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  })),
  /** None fits: silo.edit, with set and clear as its edit. */
  genericEdit: z.boolean(),
});
export type CompiledIntent = z.infer<typeof compiledIntent>;

/** A Cron asked for (36.4, 40): the schedule compile wrote, the result condition and the first action; never saved here. */
export const compiledSchedule = z.object({
  schedule: z.string(),
  condition: z.object({
    kind: z.literal('result'), operator: z.enum(['returned_rows', 'returned_none', 'differs_from_previous', 'count_crossed']),
    threshold: z.int().optional(), direction: z.enum(['above', 'below']).optional(),
  }).nullable(),
  action: z.enum(['notify', 'report']),
  asWritten: z.string(),
});
export type CompiledSchedule = z.infer<typeof compiledSchedule>;

export const compileOutcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('answer'), ...compiled, charge: charged, result: queryResult }),
  /** With execute false: compiled, bounded and charged, not run. */
  z.object({ outcome: z.literal('plan'), ...compiled, charge: charged, explanation: planExplanation }),
  z.object({ outcome: z.literal('refusal'), refusal }),
  z.object({ outcome: z.literal('clarification'), clarification }),
  /** Where the caller allows changes (intents): a change, compiled and charged, never executed (42.9). */
  z.object({ outcome: z.literal('intent'), intent: compiledIntent, charge: charged, compileClass: z.enum(COMPILE_CLASSES) }),
  /** Where the caller allows changes: a Cron asked for, its schedule written by compile, charged as a compile, never saved (36.4). */
  z.object({ outcome: z.literal('schedule'), schedule: compiledSchedule, charge: charged, compileClass: z.enum(COMPILE_CLASSES) }),
  /** D393: where the caller allows changes, a pipeline of the asker's the message asks to run; never run here. */
  z.object({ outcome: z.literal('pipeline_run'), pipeline: z.object({ id: z.uuid(), name: z.string() }), charge: charged, compileClass: z.enum(COMPILE_CLASSES) }),
  /**
   * Where the caller converses (Ask, D386): a message that is not a question over the data, answered in words by Silo's
   * AI, charged as a compile. Never a fact read from the organisation's systems.
   */
  z.object({ outcome: z.literal('reply'), text: recordValue(z.string()), charge: charged, compileClass: z.enum(COMPILE_CLASSES) }),
  /**
   * ENG-827: a document asked for, planned as its parts, each a question Ask asks and checks as any is; the document is
   * written beside the conversation from their answers. Its words may hold names from the message, as a question does.
   */
  z.object({
    outcome: z.literal('document'), title: recordValue(z.string()),
    parts: z.array(z.object({ heading: recordValue(z.string()), question: recordValue(z.string()) })).min(2).max(8),
    charge: charged, compileClass: z.enum(COMPILE_CLASSES),
  }),
  /** D419: where something is open, a change to how it is shown or composed, charged as a compile; nothing read. */
  z.object({ outcome: z.literal('edit'), ops: recordValue(z.array(editOp)), charge: charged, compileClass: z.enum(COMPILE_CLASSES) }),
  /**
   * ENG-625: where the caller computes (Ask), a question that needs working out: the computation written by the model,
   * its names resolved over what the asker may see, charged as an advanced compile, never run here (the caller runs it
   * as the asker). The draft is the model's, in names, for a repair; its purpose is said beside the answer. The asker's
   * values may be in either: record values.
   */
  z.object({
    outcome: z.literal('computation'), computation, purpose: recordValue(z.string()), draft: recordValue(z.record(z.string(), z.unknown())),
    charge: charged, compileClass: z.enum(COMPILE_CLASSES),
    /**
     * ENG-842: worked out in place of this refusal (ENG-834): a result with nothing in it is not "none" but this refusal,
     * so a value no record holds is still refused, never answered with nothing (ENG-783).
     */
    insteadOf: refusal.optional(),
  }),
  /**
   * Where the caller allows chains (37.8): the question compiled into a chain of analysis steps,
   * kept as an analysis manifest with its values under the binding, charged once as an advanced
   * compile. With execute, each step run in order: the first refused names itself, nothing after it runs.
   */
  z.object({
    outcome: z.literal('analysis'), manifestId: z.uuid(), compileClass: z.literal('advanced'), charge: charged,
    steps: z.array(keptStep.omit({ plans: true })),
    ran: z.array(stepOutcome).optional(),
  }),
]);
export type CompileOutcome = z.infer<typeof compileOutcome>;

const CALLERS = ['gateway', 'ask', 'workspace', 'studio', 'scheduler', 'fde-orchestrator', 'render'] as const;

/** A person's own metric as something else carries it: its definition as the organisation's are read, and the calculations it reads. */
export const carriedMetric = z.object({ metric: metricView, calculations: z.array(planCalculation).max(20) });
export type CarriedMetric = z.infer<typeof carriedMetric>;

/** A failure stated in words (36.4 "Start a scenario", 39.4): its form and how long, as simulation states it; the objects are the asker's reference. */
export const compiledFailure = z.object({
  form: z.enum(FAILURE_FORMS),
  delay: duration.optional(),
  period: duration.optional(),
  capacityRemaining: z.number().gt(0).lt(1).optional(),
  /** The asker's words for it. */
  asWritten: z.string(),
});
export type CompiledFailure = z.infer<typeof compiledFailure>;

/**
 * Ask's start a scenario (36.4): the failure the question states, for an object type the
 * asker may see, compiled by the model in simulation's closed set of forms, checked as a
 * stated failure is, charged as a compile. Keyed: a retry is compiled and charged once.
 */
export const compileFailure = defineContract({
  service: 'compile', name: 'compileFailure', method: 'POST', path: '/v1/compilations/failures', callers: ['ask'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ question: z.string().trim().min(1).max(2_000), objectTypeId: z.uuid() }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('failure'), failure: compiledFailure, charge: charged }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
  maxBodyBytes: 16 * 1024,
});
const purposeSessionIds = z.array(z.uuid()).max(16);

/** A question to an answer, a refusal or a clarification (spec 26.9). Keyed: the charge is. */
export const compileQuestion = defineContract({
  service: 'compile', name: 'compileQuestion', method: 'POST', path: '/v1/compilations',
  callers: CALLERS,
  // Compiled, then run within the executor's bound. ENG-842: the longest a contract may wait; compile answers inside it
  // (COMPILE_DEADLINE_MS), so its caller never asks again while it runs ("the first request with this idempotency key is
  // still running", a retry after 190 s).
  timeoutMs: MAX_TIMEOUT_MS,
  shed: 'compile', context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    /** Length-bounded: a model is charged by the token (spec 26.4). */
    question: z.string().trim().min(1).max(2_000),
    /** Compile against this version; main's head when absent. */
    ontologyVersionId: z.uuid().optional(),
    /**
     * Compile against this ontology branch's head (spec 25.3), for a holder of ontology.branch on
     * it. The answer says it was computed on a branch, and lineage records the branch.
     */
    branchId: z.uuid().optional(),
    /** Earlier plans in an Ask thread: their structure, never their results (spec 26.4). */
    priorPlanIds: z.array(z.uuid()).max(5).default([]),
    /** The earlier compile this rephrases: within the window it is not charged again (spec 73.2). */
    rephraseOf: z.uuid().optional(),
    /** Where the question is asked from (an Ask thread's scope, spec 33.6): its subject type, offered to the model first. */
    focus: z.strictObject({ objectTypeId: z.uuid() }).optional(),
    /**
     * A clarification answered (spec 26.9): the element chosen and the candidates it was
     * chosen over, which this compile leaves out of the vocabulary so the term means one thing.
     */
    chosen: z.strictObject({
      about: z.enum(['object_type', 'time_field', 'route', 'property']),
      elementId: z.uuid(),
      rejectedIds: z.array(z.uuid()).max(20),
    }).optional(),
    /**
     * Keep the values bound at compile (planParameters) sealed under this id, for the holder
     * of the plan (an Ask turn, a saved view) to replay it with runCompiledPlan. Record values:
     * sealed under the organisation's data key, never in the plan.
     */
    bindingId: z.uuid().optional(),
    /** Run it (answer) or stop once it is bounded and charged (plan). */
    execute: z.boolean().default(true),
    /** The question may ask for a change (Ask, spec 42.9): compiled to an intent, never executed. */
    intents: z.boolean().default(false),
    /**
     * D386, a conversation (Ask): a message that is not a question over the data is answered in words, and the
     * conversation so far (the person's messages and Silo's replies; an answer as that it was answered from the data)
     * goes to the model with it. Record values: the person's own words and the AI's.
     */
    replies: z.boolean().default(false),
    conversation: recordValue(z.array(z.strictObject({ by: z.enum(['person', 'silo']), text: z.string().max(4_000) })).max(20)).default([]),
    /**
     * The question may compile into a chain of analysis steps (Ask's harder question, 37.8): an
     * advanced compile (query.advanced), charged once when the chain plan exists.
     */
    chains: z.boolean().default(false),
    /** How hard to work on the question (EFFORTS): which model is asked first, whether the strongest is asked after, and at what effort. */
    effort: z.enum(EFFORTS).default('medium'),
    purposeSessionIds: purposeSessionIds.optional(),
    /**
     * Asked of an AI agent (D236): its brief goes to the model as documentation, and the model is
     * offered only its object types of those the reader may see (all of them when it names none).
     * It narrows; it never widens what the reader may see. A change or a Cron its tools do not
     * allow is refused before anything is charged. The caller has checked the reader may ask it.
     */
    aiAgent: z.strictObject({
      id: z.uuid(),
      name: z.string().trim().min(1).max(200),
      brief: z.string().max(8_000),
      objectTypeIds: z.array(z.uuid()).max(50),
      tools: z.array(z.enum(['answer', 'find_objects', 'propose_action', 'propose_cron', 'run_pipeline'])).min(1).max(5),
      /** D393: the Action types it may propose a change with; empty, any that fits. */
      actionTypeIds: z.array(z.uuid()).max(50).default([]),
    }).optional(),
    /**
     * D393: the asker's own pipelines, by name, where a change may be asked for: a message asking to run one ("refresh my
     * purchases") compiles to a pipeline run the asker confirms. Names only, each screened for value patterns.
     */
    pipelines: z.array(z.strictObject({ id: z.uuid(), name: z.string().max(200) })).max(100).default([]),
    /** D419: what Ask made that is open beside the conversation, as references; the question may change it. */
    open: openThing.optional(),
    /** ENG-625: a question that needs working out (an optimisation, a forecast, statistics) may compile to a computation. */
    computes: z.boolean().default(false),
    /**
     * ENG-625: the organisation's own registered blocks a computation may use as steps: names, what each is for, what it
     * takes and gives, its settings' schema. No values.
     */
    blocks: z.array(z.strictObject({
      name: z.string().max(200), purpose: z.string().max(500), takes: z.array(z.string().max(300)).max(20), gives: z.array(z.string().max(300)).max(20),
      settings: z.record(z.string(), z.unknown()).nullable(),
    })).max(50).default([]),
    /**
     * ENG-625: a computation that failed, to be written again: the previous draft (the model's own, in names) and why, in
     * names and structure only (never a value read: a hint, not the person's message). Its attempt, from 2.
     */
    repair: z.strictObject({
      draft: recordValue(z.record(z.string(), z.unknown())),
      failure: z.strictObject({ class: z.enum(FAILURE_CLASSES), hint: z.string().max(2_000), step: z.int().nullable() }),
      attempt: z.int().min(2).max(5),
    }).optional(),
  }),
  response: compileOutcome,
  // ENG-625: a repair carries the computation's draft, its code included.
  maxBodyBytes: 512 * 1024,
});

/**
 * A plan already in structure (spec 26.2): checked against the reader's vocabulary, kept,
 * bounded and run. No model call, so never metered.
 */
export const compilePlan = defineContract({
  service: 'compile', name: 'compilePlan', method: 'POST', path: '/v1/plans',
  callers: CALLERS,
  // Identical plans are one row (the manifest hash); a retry finds it.
  // Compiled, then run within the executor's bound.
  timeoutMs: RUN_TIMEOUT_MS + 60_000,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    plan: queryPlan,
    parameters: planParameters.default({}),
    trigger: z.enum(['structured', 'saved_view_run', 'dashboard_refresh', 'alert_poll', 'cron_run']).default('structured'),
    execute: z.boolean().default(true),
    purposeSessionIds: purposeSessionIds.optional(),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('answer'), planId: z.uuid(), result: queryResult }),
    z.object({ outcome: z.literal('plan'), planId: z.uuid(), explanation: planExplanation }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
  maxBodyBytes: 256 * 1024,
});

// authored: a person's own question, run once its plan is compiled and shown (Ask, D399).
const RUN_TRIGGERS = ['structured', 'saved_view_run', 'dashboard_refresh', 'alert_poll', 'cron_run', 'authored'] as const;

/**
 * Runs a stored plan with the values bound when it was compiled (a binding), under the
 * caller's own access now. Never metered: the compile was.
 */
export const runCompiledPlan = defineContract({
  service: 'compile', name: 'runCompiledPlan', method: 'POST', path: '/v1/plans/:planId/runs',
  callers: CALLERS,
  // Compiled, then run within the executor's bound.
  timeoutMs: RUN_TIMEOUT_MS + 60_000,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: z.uuid() }),
  body: z.strictObject({
    /** The binding of the plan's values; a plan with no parameters needs none. */
    bindingId: z.uuid().optional(),
    trigger: z.enum(RUN_TRIGGERS).default('saved_view_run'),
    purposeSessionIds: purposeSessionIds.optional(),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('answer'), result: queryResult }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
});

/** D401: at most this many of the records behind a figure are listed (the count of them all is said). */
export const BEHIND_LIMIT = 100;

/**
 * D401, the evidence at once: the records behind a figure of a stored plan, run with the values bound when it was
 * compiled, under the caller's access now: the same records the figure measured (its filters, links, values read from
 * text and each thing counted once), narrowed to one group by its key, listed by title with the group's and the measures'
 * properties, the largest amount first. Never metered: no model is asked.
 */
export const runPlanBehind = defineContract({
  service: 'compile', name: 'runPlanBehind', method: 'POST', path: '/v1/plans/:planId/behind',
  callers: CALLERS,
  timeoutMs: RUN_TIMEOUT_MS + 60_000,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: z.uuid() }),
  body: z.strictObject({
    bindingId: z.uuid().optional(),
    /** The group's key, as the result names it (by API name); none for a figure over everything. */
    key: z.record(z.string(), z.union([z.string().max(4_096), z.number().finite(), z.boolean(), z.null()])).default({}),
    purposeSessionIds: purposeSessionIds.optional(),
  }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('answer'), planId: z.uuid(), result: queryResult }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
});

/**
 * D405, the first five minutes: questions to start from, written from what the person may see: for a type holding
 * amounts of money, the names it is most spent with, read now as the person (at most five, never sent to a model); for
 * the rest, their names alone. Never metered: no model is asked. A type holding no money is never read for this.
 */
export const suggestQuestions = defineContract({
  service: 'compile', name: 'suggestQuestions', method: 'GET', path: '/v1/question-suggestions',
  callers: CALLERS,
  timeoutMs: 30_000,
  context: 'organisation', idempotency: 'none',
  response: z.object({
    questions: z.array(z.object({
      text: z.string(),
      objectTypeId: z.uuid(),
      /** from_data: written from values read now; from_names: from the type's and properties' names only. */
      basis: z.enum(['from_data', 'from_names']),
      /** Their own model, stage 4: why it comes first, where it is about a type they use most. */
      why: z.string().optional(),
    })).max(8),
  }),
});

/**
 * D423: the organisation's metrics the caller may use, each worked out now over everything as defined, as the caller
 * (never metered: no model is asked), with its target and whether it meets it (by the direction that is better).
 * A metric the caller cannot read whole says why.
 */
export const measureMetrics = defineContract({
  // simulation: a possible response priced by the metrics it moves (ENG-562).
  service: 'compile', name: 'measureMetrics', method: 'POST', path: '/v1/metrics/measurements', callers: [...CALLERS, 'simulation'],
  timeoutMs: RUN_TIMEOUT_MS + 60_000,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    metricIds: z.array(z.uuid()).max(50).optional(),
    /**
     * Their own model: metrics a caller carries (a Cron watching its owner's own metric, as it was when the Cron was set),
     * each with the owner's calculations it reads, measured under the caller's access as the owner's own would be.
     */
    carried: z.array(carriedMetric).max(20).optional(),
  }),
  response: z.object({
    measured: z.array(z.object({
      metricId: z.uuid(), apiName: z.string(),
      /** As defined, so a reader (Home, an app's widget) says it without the model; the reader's own name where they gave one. */
      displayName: z.string(), unit: z.enum(METRIC_UNITS), better: z.enum(['higher', 'lower']),
      /** The organisation's name, where the reader calls it something else (their own model). */
      organisationName: z.string().optional(),
      /** The reader's own metric (their own model, stage 2), measured for them alone. */
      yours: z.literal(true).optional(),
      /** As a share's percentage, a total or an average; null where nothing is counted, or refused. */
      value: z.number().nullable(),
      target: z.number().nullable(),
      /** Whether it meets its target, the better direction considered; null with no target or no value. */
      meets: z.boolean().nullable(),
      refused: z.string().nullable(),
      /**
       * ENG-562: how many values it measured (a count: the value; a share: its whole, the records it is a share of), so a
       * change to some records can be worked through it; absent where it was not worked out.
       */
      counted: z.int().nullable().optional(),
      /** The plan it was worked out with, to ask about it further or open it. */
      planId: z.uuid().nullable(),
    })),
    computedAt: z.string(),
  }),
});

/**
 * D425: a plan written in the model's names (types, properties, links, metrics by API name, values as literals), as
 * Ask's own model writes them, checked and run as the caller: what code and AI agents send (the MCP server's query tool,
 * the SDK). Translated exactly as a model's plan is, so it reads nothing the caller may not; never metered, since no
 * model is asked. Each object comes with the records it is read from, for an Action proposed on it.
 */
export const runNamedPlan = defineContract({
  service: 'compile', name: 'runNamedPlan', method: 'POST', path: '/v1/plans/named', callers: CALLERS,
  timeoutMs: RUN_TIMEOUT_MS + 60_000,
  context: 'organisation', idempotency: 'none',
  /** Checked against the model plan's own schema when it is translated. */
  body: z.strictObject({ plan: z.record(z.string(), z.unknown()) }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('answer'), planId: z.uuid(), result: queryResult }),
    z.object({ outcome: z.literal('refusal'), refusal }),
    z.object({ outcome: z.literal('clarification'), clarification }),
  ]),
  maxBodyBytes: 64 * 1024,
});

/**
 * ENG-776: the values a binding holds, opened for the person who bound them (an Ask turn's asker), so "how Silo worked it
 * out" says the value compared ("margin below 10") instead of "a value you gave". Refused to anyone else.
 */
export const openPlanValues = defineContract({
  service: 'compile', name: 'openPlanValues', method: 'POST', path: '/v1/plan-bindings/:bindingId/values',
  callers: ['ask'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ bindingId: z.uuid() }),
  body: z.strictObject({ planId: z.uuid() }),
  response: z.object({ parameters: planParameters }),
});

/** A binding copied to a new holder: a saved view made from an Ask turn keeps the turn's values. */
export const copyPlanBinding = defineContract({
  service: 'compile', name: 'copyPlanBinding', method: 'POST', path: '/v1/plan-bindings/:bindingId/copies',
  callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ bindingId: z.uuid() }),
  body: z.strictObject({ toBindingId: z.uuid() }),
  response: z.object({ bindingId: z.uuid(), planId: z.uuid() }),
});

/**
 * D385: an answer that read values from text (D381) as the pipeline that keeps them as a table, for its asker to check
 * and keep: the root's type read, only what its search found (the words they gave), every property the answer read,
 * and the AI step reading the same values. Where it reads an amount, Silo adds what keeps a table of them honest: a
 * reference (so one order mailed twice counts once) and its currency (so amounts in two currencies are never summed);
 * each addition says why. The answer's other filters are not carried (a table keeps every record; ask about a period
 * of it), and each is said.
 */
export const draftPlanTable = defineContract({
  service: 'compile', name: 'draftPlanTable', method: 'POST', path: '/v1/plans/:planId/table-drafts',
  callers: ['ask'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: z.uuid() }),
  body: z.strictObject({ bindingId: z.uuid().optional() }),
  response: z.object({
    document: pipelineDocument,
    /** The column each row is one of, where Silo added a reference: duplicates of it are removed. */
    identifier: z.string().nullable(),
    added: z.array(z.object({ column: z.string(), why: z.string() })),
    notCarried: z.array(z.string()),
  }),
});

/** A stored plan's structure, for an Ask thread, a saved view or an analysis step to replay. */
export const getCompiledPlan = defineContract({
  service: 'compile', name: 'getCompiledPlan', method: 'GET', path: '/v1/plans/:planId',
  callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: z.uuid() }),
  response: z.object({
    planId: z.uuid(),
    plan: queryPlan,
    compileClass: z.enum(COMPILE_CLASSES),
    ontologyVersionId: z.uuid(),
    /** The policy version in force at compile: a stale plan is detectable (it is re-checked when run). */
    policyVersion: z.int(),
    createdAt: z.string(),
  }),
});

/**
 * D396: whether two kept plans ask the same thing: each with the values bound to it put in its parameters' places, then
 * compared part by part (the ontology version they were compiled against aside). The parts that differ, by name; never a
 * value. For an Ask check: the plan an answer had, and the plan its question compiles to now.
 */
export const comparePlans = defineContract({
  service: 'compile', name: 'comparePlans', method: 'POST', path: '/v1/plan-comparisons',
  callers: ['ask'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    expected: z.strictObject({ planId: z.uuid(), bindingId: z.uuid().optional() }),
    actual: z.strictObject({ planId: z.uuid(), bindingId: z.uuid().optional() }),
  }),
  response: z.object({ same: z.boolean(), differences: z.array(z.string()) }),
});

/** What this reader may plan over (spec 26.3), by id: for Explorer filters and Studio bindings. */
export const getVocabulary = defineContract({
  service: 'compile', name: 'getVocabulary', method: 'GET', path: '/v1/vocabulary',
  callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  /** A branch's head for a holder of ontology.branch on it (spec 25.3); main's head when neither is given. */
  query: z.strictObject({ ontologyVersionId: z.uuid().optional(), branchId: z.uuid().optional() }),
  response: z.object({
    ontologyVersionId: z.uuid(),
    objectTypes: z.array(z.object({
      id: z.uuid(),
      apiName: z.string(),
      /** The reader's own name for it where they gave one (their own model, 4 Dec 2026), otherwise the organisation's. */
      displayName: z.string(),
      pluralName: z.string(),
      /** The organisation's names, where the reader calls it something else: what the organisation model's pages show. */
      organisationName: z.string().optional(),
      organisationPluralName: z.string().optional(),
      /** Their own model, stage 5: made from their own data, seen by them alone; the source's name. */
      ownData: z.string().optional(),
      description: z.string().nullable(),
      /** single_source: one system's records; resolvable: merged across systems by the entity graph. */
      resolutionClass: z.enum(['single_source', 'resolvable']),
      /** The title property, where the reader may see it (spec 34.2's header, 33.5's matches); otherwise the type name stands in. */
      titleProperty: z.uuid().nullable(),
      /** The identifying property, where the reader may see it unmasked: what names one object in a filter (spec 37.8). */
      primaryKey: z.uuid().nullable(),
      /** The interfaces it implements that the reader may see (spec 34.1 groups types by them). */
      interfaces: z.array(z.uuid()),
      properties: z.array(z.object({
        identityId: z.uuid(),
        apiName: z.string(),
        /** The reader's own name for it where they gave one, otherwise the organisation's. */
        displayName: z.string(),
        /** The organisation's name, where the reader calls it something else. */
        organisationName: z.string().optional(),
        dataType: z.enum(DATA_TYPES),
        description: z.string().nullable(),
        /** A masked or redacted property is shown but never filtered, sorted or grouped on. */
        effect: z.enum(['allow', 'mask', 'redact']),
        isTimeField: z.boolean(),
        /** The reader's own calculation (their own model, stage 2): theirs alone, its description says how it is worked out. */
        yours: z.literal(true).optional(),
        /** Stage 3: one of the reader's own sets, as a yes-or-no property of its type (in it or not), by the set's id. */
        inSet: z.uuid().optional(),
        /**
         * ENG-567: the type whose objects its values name (an order's supplier: a link's key), where the reader may see that
         * type: a table may show other fields of the object each row points at.
         */
        pointsAt: z.uuid().optional(),
      })),
      defaultTimeField: z.uuid().nullable(),
      /** The connections it reads from (its contributing objects'), by id: which connected systems a question can reach. */
      connections: z.array(z.uuid()),
    })),
    linkTypes: z.array(z.object({
      id: z.uuid(),
      apiName: z.string(),
      /** As read from the from side, and from the to side (spec 34.2: linked objects by link type and direction); the reader's own where they gave them. */
      forwardName: z.string(),
      reverseName: z.string(),
      /** The organisation's names, where the reader calls it something else. */
      organisationForwardName: z.string().optional(),
      organisationReverseName: z.string().optional(),
      fromTypeId: z.uuid(),
      toTypeId: z.uuid(),
      /** Only the routes through connections this reader holds (spec 26.3). */
      routes: z.array(z.object({ id: z.uuid(), position: z.int() })),
      defaultRouteId: z.uuid().nullable(),
      /** D424: the link's own properties on a route this reader holds. */
      properties: z.array(z.object({ apiName: z.string(), displayName: z.string(), dataType: z.string() })).optional(),
    })),
    /** The interfaces the reader may see that a visible type implements. */
    interfaces: z.array(z.object({ id: z.uuid(), apiName: z.string(), displayName: z.string(), description: z.string().nullable() })),
  }),
});
