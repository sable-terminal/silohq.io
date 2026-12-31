// What the model returns, and how it becomes a plan (spec 26.4, 26.5, 26.9).
//
// The model speaks in the vocabulary's names; it never sees an id. Its output is one of a
// plan in names, a clarification among names it was given, or a statement that the
// question cannot be answered from the vocabulary. Compile then applies referential truth:
// every name must be in the reader's vocabulary, on the right type, used as its type allows.
// A name nobody offered is refused by name and never repaired. The question's literal
// values become parameters, so the plan itself holds placeholders only.
//
// Clarification is first-class (26.9): a term two types could match, a period on a type
// with several time fields and no default, a link with several routes and no default.
//
// Where the caller allows it (Ask, 42.9), the model may instead return an intent: a change
// the question asks for (set or clear properties, create a record, delete records), in the
// vocabulary's names, with the values written in the question and filters naming the
// records. Compile checks it against the reader's vocabulary as it checks a plan; the
// records it changes become a plan that finds them.
//
// Where the caller allows it (Ask's harder question, 37.8), the model may answer with an analysis:
// an ordered chain of typed steps in the vocabulary's names, each reading earlier steps by
// position. Compile checks every name as it checks a plan, the question's literals become the
// chain's parameters, and the chain is kept and charged as an advanced compile.

import { namedIn } from './narrowing.service.ts';
import { editOp, type EditOp } from '../../contracts/compile/compile.contract.ts';
import { z } from 'zod';
import { MAX_STEPS, type AnalysisStepInput } from '../../contracts/compile/analysis.contract.ts';
import { FILTER_OPS } from '../../contracts/connect/manifest.contract.ts';
import type { MetricView } from '../../contracts/ontology/manifest.contract.ts';
import {
  ARITHMETIC_OPS, CALENDAR_UNITS, COMPARE_OPS, EXTRACT_TYPES, MEASURE_FUNCTIONS, PLAN_SCHEMA_VERSION, queryPlan, TO_DATE_UNITS, TRAILING_UNITS,
  type CalculationRecipe, type Clarification, type PlanCalculation, type PlanExtract, type PlanFilter, type PlanParameters, type PlanPeriod, type QueryPlan,
  type QueryPlanInput, type Refusal,
} from '../../contracts/planner/plan.contract.ts';
import { calculationAccess, linkedFrom } from '../planner/calculation.service.ts';
import type { LinkAccess, PropertyAccess, ReaderAccess, TypeAccess } from '../planner/access.service.ts';
import { uuidv5 } from '../../utils/siloObjectId.util.ts';
import { computeCheck, UNITS, type Computation } from '../../contracts/workspace/compute.contract.ts';
import { pipelineStep } from '../../contracts/workspace/pipeline.contract.ts';
import { CODE_LANGUAGES } from '../../utils/codeLanguages.util.ts';
import { interfaceRoots, metricsOf, routeName } from './vocabulary.service.ts';
import { modelScheduleSchema, translateSchedule, type TranslatedSchedule } from './schedule.service.ts';

const literal = z.union([z.string().max(1_000), z.number(), z.boolean()]);
const modelFilter = z.object({
  property: z.string().max(200),
  op: z.enum(FILTER_OPS),
  value: z.union([literal, z.array(literal).max(200)]).optional(),
});
const modelExpression = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('calendar'), unit: z.enum(CALENDAR_UNITS), offset: z.int().min(-120).max(120) }),
  z.object({ kind: z.literal('trailing'), unit: z.enum(TRAILING_UNITS), count: z.int().min(1).max(3_660) }),
  z.object({ kind: z.literal('leading'), unit: z.enum(TRAILING_UNITS), count: z.int().min(1).max(3_660) }),
  z.object({ kind: z.literal('to_date'), unit: z.enum(TO_DATE_UNITS) }),
  z.object({ kind: z.literal('between'), from: z.string().max(40), to: z.string().max(40) }),
]);
const modelPeriod = z.object({
  /** A time field's name; absent to use the type's default time field. */
  property: z.string().max(200).optional(),
  /** The asker's words for the period. */
  asWritten: z.string().max(200),
  expression: modelExpression,
});
const nodeRef = z.object({ node: z.int().min(0).max(7), property: z.string().max(200) });

export const modelPlanSchema = z.object({
  nodes: z.array(z.object({
    objectType: z.string().max(200),
    filters: z.array(modelFilter).max(20).optional(),
    period: modelPeriod.optional(),
    /** ENG-776: the parent keeps only objects linked to at least one here ("suppliers with a contract"). Not on the root. */
    required: z.boolean().optional(),
    /** ENG-783: the parent keeps only records linked to none here ("customers never invoiced"). */
    excluded: z.boolean().optional(),
    /** ENG-823: one of the root's alternatives: the root keeps records reaching any node of the same number. */
    anyOf: z.int().min(1).max(5).optional(),
    /** ENG-837: keep only the records whose systems hold one of these properties differently ("where do our systems disagree"). */
    disagree: z.array(z.string().max(200)).max(10).optional(),
    /** ENG-849: keep only the records that repeat one another: sharing by (at least atLeast of them), or across that many values of across. */
    repeated: z.object({ by: z.array(z.string().max(200)).min(1).max(5), atLeast: z.int().min(2).max(1_000).optional(), across: z.string().max(200).optional() }).optional(),
  })).min(1).max(8),
  hops: z.array(z.object({
    from: z.int().min(0).max(7), to: z.int().min(1).max(7), link: z.string().max(200), route: z.string().max(200).optional(),
    /** D424: conditions on the link's own properties (as the vocabulary lists them under the link): only pairs meeting them are linked. */
    where: z.array(modelFilter).max(5).optional(),
    /** ENG-783: only for a link joining a type to itself, as its description says (forward or reverse); never otherwise. */
    along: z.enum(['forward', 'reverse']).optional(),
  })).max(7).optional(),
  select: z.array(nodeRef).max(100).optional(),
  aggregate: z.object({
    /** D417: a date grouped by a calendar unit ("each month") with its bucket. */
    groupBy: z.array(nodeRef.extend({ bucket: z.enum(CALENDAR_UNITS).optional() })).max(5).optional(),
    measures: z.array(z.object({
      fn: z.enum(MEASURE_FUNCTIONS), node: z.int().min(0).max(7), property: z.string().max(200).optional(), as: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
      /** D415: only the node's objects meeting these (none: every one). */
      where: z.array(modelFilter).max(3).optional(),
    })).max(20).optional(),
    /** D423: the organisation's metrics, by name, each on the node of its type: worked out as the organisation defined it. */
    metrics: z.array(z.object({ metric: z.string().max(200), node: z.int().min(0).max(7) })).max(5).optional(),
    /** D415: one measure as a percentage of another, per group. */
    shares: z.array(z.object({
      as: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), of: z.string().max(63), per: z.string().max(63), name: z.string().min(1).max(100).optional(),
    })).max(10).optional(),
    /** ENG-783: only the groups whose measure (by its as) meets each: compared with a number, or a property grouped by. */
    having: z.array(z.object({
      measure: z.string().max(63), op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'ne']), value: z.number().optional(), property: z.string().max(200).optional(),
    })).max(5).optional(),
  }).nullable().optional(),
  sort: z.array(z.object({ property: z.string().max(200).optional(), measure: z.string().max(63).optional(), direction: z.enum(['asc', 'desc']) })).max(5).optional(),
  limit: z.int().min(1).max(100_000).optional(),
  /** How the root stood at a past moment (69.6): a date (YYYY-MM-DD) or a date and time with its offset, and the asker's words. */
  asOf: z.object({ at: z.string().max(40), asWritten: z.string().max(200) }).optional(),
  /** How the selected root properties changed over a period (69.16), and the asker's words. */
  history: z.object({ expression: modelExpression, asWritten: z.string().max(200) }).optional(),
  /**
   * D381: values written in the root's text that no property holds (an amount in a receipt email): each named, typed, the
   * root's text properties to read it from, and what to find. Its name is then used like a property's in this plan.
   */
  extract: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    label: z.string().min(1).max(100),
    type: z.enum(EXTRACT_TYPES),
    from: z.array(z.string().max(200)).min(1).max(5),
    find: z.string().min(1).max(500),
  })).max(5).optional(),
  /** One thing recorded more than once counted once: the root's properties or extract names whose values name it. */
  once: z.array(z.string().max(200)).max(5).optional(),
  /**
   * ENG-776: a value worked out from each object's own properties for this question alone (days late, days overdue, the
   * difference of two amounts, whether one is more than another), on a node's type; its name is then used like a property's.
   */
  calculate: z.array(z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    label: z.string().min(1).max(100),
    node: z.int().min(0).max(7).optional(),
    kind: z.enum(['days_between', 'days_since', 'days_until', 'arithmetic', 'compare']),
    /** days_between: from and to; days_since: from; days_until: to. */
    from: z.string().max(200).optional(),
    to: z.string().max(200).optional(),
    /** arithmetic and compare: a, the op, and b (another property) or number. */
    a: z.string().max(200).optional(),
    op: z.enum([...ARITHMETIC_OPS, ...COMPARE_OPS]).optional(),
    b: z.string().max(200).optional(),
    number: z.number().finite().optional(),
    /**
     * ENG-828: where b (or a days_between's from or to) is a property of the one record a link reaches from this node's
     * (a job's product, an invoice's purchase order): that record's node, hopped to directly from this one.
     */
    b_node: z.int().min(0).max(7).optional(),
    from_node: z.int().min(0).max(7).optional(),
    to_node: z.int().min(0).max(7).optional(),
  })).max(5).optional(),
});

export const UNANSWERABLE = ['outside_vocabulary', 'needs_values', 'cross_system_ordering', 'not_a_question'] as const;

/** A change the question asks for (42.9), in the vocabulary's names. */
export const modelIntentSchema = z.object({
  objectType: z.string().max(200),
  operation: z.enum(['update', 'create', 'delete']),
  /** The properties to set (update) or give (create), each with the value written in the question. */
  set: z.array(z.object({ property: z.string().max(200), value: literal })).max(50).optional(),
  /** The properties to clear (update). */
  clear: z.array(z.string().max(200)).max(50).optional(),
  /** Which records an update or delete changes. */
  filters: z.array(modelFilter).max(20).optional(),
});

const position = z.int().min(1).max(MAX_STEPS);
const alias = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const modelMeasure = z.object({ fn: z.enum(MEASURE_FUNCTIONS), property: z.string().max(200).optional(), as: alias });
const modelKey = z.object({ property: z.string().max(200), bucket: z.enum(CALENDAR_UNITS).optional() });
const modelConditions = { filters: z.array(modelFilter).max(20).optional(), period: modelPeriod.optional() };

/** One step of a chain (37.8), in the vocabulary's names, reading earlier steps by position (from 1). */
export const modelStepSchema = z.discriminatedUnion('operation', [
  /** A fresh set of a type, or an earlier set narrowed: one of objectType and input. */
  z.object({ operation: z.literal('filter'), objectType: z.string().max(200).optional(), input: position.optional(), ...modelConditions }),
  z.object({ operation: z.literal('traverse'), input: position, link: z.string().max(200), route: z.string().max(200).optional(), ...modelConditions }),
  z.object({ operation: z.literal('derive'), input: position, properties: z.array(z.string().max(200)).min(1).max(10) }),
  z.object({ operation: z.literal('group'), input: position, groupBy: z.array(modelKey).max(5).optional(), measures: z.array(modelMeasure).min(1).max(20) }),
  z.object({ operation: z.literal('time_series'), input: position, property: z.string().max(200), unit: z.enum(CALENDAR_UNITS), measures: z.array(modelMeasure).min(1).max(20) }),
  z.object({ operation: z.literal('pivot'), input: position, rows: z.string().max(200), columns: z.string().max(200), measure: modelMeasure }),
  z.object({ operation: z.literal('compare'), inputs: z.array(position).min(2).max(2), groupBy: z.array(modelKey).max(2).optional(), measures: z.array(modelMeasure).min(1).max(20) }),
  /** The objects behind one group of a group, time series or pivot step: its key, with values written in the question. */
  z.object({
    operation: z.literal('select'), input: position,
    key: z.array(z.object({ property: z.string().max(200), value: literal.nullable(), to: literal.optional() })).min(1).max(5),
  }),
]);
export type ModelStep = z.infer<typeof modelStepSchema>;
const analysisOutcome = z.object({ outcome: z.literal('analysis'), steps: z.array(modelStepSchema).min(2).max(MAX_STEPS) });

const outcomes = [
  z.object({ outcome: z.literal('plan'), plan: modelPlanSchema }),
  z.object({ outcome: z.literal('clarification'), about: z.enum(['object_type', 'property']), options: z.array(z.string().max(200)).min(2).max(10) }),
  z.object({ outcome: z.literal('unanswerable'), reason: z.enum(UNANSWERABLE) }),
] as const;
export const modelOutputSchema = z.discriminatedUnion('outcome', [...outcomes]);
/** Where the caller allows a change to be asked for (Ask, 42.9). */
export const modelOutputWithIntentSchema = z.discriminatedUnion('outcome', [
  ...outcomes, z.object({ outcome: z.literal('intent'), intent: modelIntentSchema }),
  /** A Cron asked for (36.4, 40): how often and when, in words; compile writes the schedule. */
  z.object({ outcome: z.literal('schedule'), schedule: modelScheduleSchema }),
  /** D393: one of the pipelines the person may run, by its name as listed. */
  z.object({ outcome: z.literal('run_pipeline'), pipeline: z.string().min(1).max(200) }),
  /**
   * ENG-625: where the caller computes (Ask), a question a plan cannot answer, which needs working out: what kind of
   * working out. Compile then has the computation written (COMPUTE_INSTRUCTIONS, modelComputationSchema).
   */
  z.object({ outcome: z.literal('compute'), needs: z.enum(['optimisation', 'forecast', 'simulation', 'statistics', 'comparison', 'calculation']) }),
]);
/** Where the caller allows a chain too (Ask's harder question, 37.8). */
export const modelOutputWithChainSchema = z.discriminatedUnion('outcome', [...outcomes, analysisOutcome]);
export const modelOutputWithIntentAndChainSchema = z.discriminatedUnion('outcome', [
  ...modelOutputWithIntentSchema.options, analysisOutcome,
]);
/**
 * D386: where the caller converses (Ask), the model may answer in words a message that is not a question over the data:
 * a greeting, thanks, what Silo can do, what an earlier answer meant. Never a fact about the organisation's records.
 */
export const replyOutcome = z.object({ outcome: z.literal('reply'), text: z.string().min(1).max(4_000) });
/**
 * ENG-827: a document asked for (a handover pack, an evidence pack, a brief) written from the records: its parts, each a
 * question Silo asks and checks as any is, the document written beside the conversation from their answers.
 */
export const documentOutcome = z.object({
  outcome: z.literal('document'),
  title: z.string().min(1).max(200),
  parts: z.array(z.object({ heading: z.string().min(1).max(200), question: z.string().min(1).max(500) })).min(2).max(8),
});
export type ModelOutput = z.infer<typeof modelOutputWithIntentAndChainSchema> | z.infer<typeof replyOutcome> | z.infer<typeof documentOutcome>
  // D419: where something is open beside the conversation.
  | z.infer<typeof editOutcome> | z.infer<typeof planReplacing>;

/**
 * ENG-827: whether a message asks for a document to be written (write, draft, prepare, assemble, produce a pack, report or
 * brief), rather than asks a question; a question planned as a document is sent back once to be planned as a question.
 */
export function asksForDocument(message: string): boolean {
  const m = message.trim().toLowerCase();
  if (/^(write|draft|prepare|assemble|produce|compile|put together|create|make|build|give me|pull together|turn)\b/.test(m)) return true;
  if (/\b(pack|report|brief|briefing|review|summary|handover|memo|timeline|procedure|workbook|scope|letter|answers for)\b/.test(m) && !/\?\s*$/.test(m)) return true;
  return false;
}

/**
 * D419, what Ask made, open beside the conversation: a message may change it. How it is shown or composed is an edit, a
 * list of named operations over its blocks (by their ids); what one of its answers asks is a plan that replaces that
 * answer. Words the model writes never state a figure: they refer to an answer by {{its block id}}, drawn as that
 * answer's own sentence for whoever reads it.
 */
const blockRef = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const editOutcome = z.object({ outcome: z.literal('edit'), ops: z.array(editOp).min(1).max(20) });
/** A plan that is one of the open thing's answers asked differently ("make it weekly", "only the open ones"). */
const planReplacing = z.object({ outcome: z.literal('plan'), plan: modelPlanSchema, replaces: blockRef.optional() });
/** Where something is open: the plan may replace one of its answers, and an edit may change it. */
export const withOpen = (schema: { options: readonly z.ZodType[] }) => z.discriminatedUnion('outcome', [
  ...schema.options.map((o) => ((o as z.ZodObject<{ outcome: z.ZodLiteral<string> }>).shape.outcome.value === 'plan' ? planReplacing : o)), editOutcome,
] as never);

/** The open thing as the model is told it: its blocks by id, each answer's plan in names; never its words (record values). */
export interface OpenThing { blocks: ({ id: string; kind: 'answer'; plan: string } | { id: string; kind: 'heading' | 'paragraph' })[] }
export function openText(open: OpenThing): string {
  return open.blocks.map((b) => (b.kind === 'answer' ? `${b.id}: an answer, from this plan: ${b.plan}` : `${b.id}: a ${b.kind} of words`)).join('\n');
}

export const OPEN_INSTRUCTIONS = [
  'Something Silo made is open beside the conversation (the documentation titled "Open beside the conversation" lists its blocks by id, in order).',
  'Where the message asks to change how it is shown or what it holds (show it as a chart, table or summary, rename it, add a heading or a paragraph, reword, remove or move a block, write it up for someone),',
  'answer with outcome edit: its operations in order, each naming the blocks it changes by their ids exactly as listed.',
  'Where the message asks one of its answers differently (another period, grouping, filter or measure: "make it weekly", "only the open ones", "by region instead"),',
  'answer with a plan for the whole changed question, built on that answer\'s plan, and set replaces to that answer\'s block id. A new question, about something else, is a plan without replaces.',
  'Words you write in add and reword never state a figure, a count, an amount or a name from their records, and never guess one: where your words need what an answer shows,',
  'write the answer\'s block id in double braces, {{answer-3}}, and Silo puts that answer\'s own sentence there, worked out from the data for whoever reads it. Years may be written.',
  'Write as a careful analyst writes for the reader the message names: short headings, plain paragraphs that say what each answer is and why it matters.',
].join('\n');

/** Figures in the model's own words: any digit outside a {{block}} reference and a year. */
export function figuresIn(text: string): boolean {
  return /\d/.test(text.replace(/\{\{[a-z0-9-]{1,40}\}\}/g, '').replace(/\b(?:19|20)\d{2}\b/g, ''));
}

/** What is wrong with an edit, said for the model to correct, or undefined: a block it does not have, or a figure in its words. */
export function editProblem(ops: readonly EditOp[], open: OpenThing): string | undefined {
  const ids = new Set(open.blocks.map((b) => b.id));
  const answers = new Set(open.blocks.flatMap((b) => (b.kind === 'answer' ? [b.id] : [])));
  for (const [i, op] of ops.entries()) {
    const named = [...('block' in op ? [op.block] : []), ...('after' in op && op.after !== undefined ? [op.after] : []), ...('before' in op && op.before !== undefined ? [op.before] : [])];
    const unknown = named.find((id) => !ids.has(id));
    if (unknown !== undefined) return `operation ${i + 1} (${op.op}) names ${unknown}, which the open thing does not have: use only the block ids listed`;
    if (op.op === 'show' && !answers.has(op.block)) return `operation ${i + 1} shows ${op.block} as ${op.as}, but only an answer is shown that way`;
    if (op.op === 'reword' && answers.has(op.block)) return `operation ${i + 1} rewords ${op.block}, an answer: its sentences are worked out from the data, never written`;
    if ((op.op === 'add' || op.op === 'reword') && figuresIn(op.text)) {
      return `operation ${i + 1} (${op.op}) writes a figure: never state one; write the answer's block id in double braces where its figure belongs`;
    }
    for (const ref of (op.op === 'add' || op.op === 'reword' ? op.text : '').matchAll(/\{\{([a-z0-9-]{1,40})\}\}/g)) {
      if (!answers.has(ref[1]!)) return `operation ${i + 1} refers to {{${ref[1]}}}, which is not an answer of the open thing`;
    }
  }
  return undefined;
}

/**
 * How a new answer is first shown, decided from the question's words and the plan's shape, never by the model: a picture
 * where the person asks for one or the answer is over time (a calendar bucket), a summary where they ask for words, a
 * table where they ask for one; otherwise as every answer opens, on its table (Tommy, 2026-12-02).
 */
export function presentationOf(question: string, plan: { aggregate?: { groupBy: readonly { bucket?: string | undefined }[] } | undefined }): 'chart' | 'table' | 'summary' | undefined {
  const q = question.toLowerCase();
  if (/\b(chart|graph|plot|visuali[sz]e|picture|trend)\b/.test(q)) return 'chart';
  if (/\b(table|spreadsheet|list (?:them|it|each|every|all))\b/.test(q)) return 'table';
  if (/\b(summary|summari[sz]e|in words|explain)\b/.test(q)) return 'summary';
  if ((plan.aggregate?.groupBy ?? []).some((g) => g.bucket !== undefined)) return 'chart';
  return undefined;
}

/** The task, constant text: names only, no data. */
// D417: the examples are from lines of business in neither of the benchmark's companies, so a result is never an
// example coming back.
export const INSTRUCTIONS = [
  'Translate the question into a query plan over the vocabulary. Use only the names the vocabulary gives, exactly as written.',
  'nodes[0] is the object type the question is about. Each further node is reached by a hop along a named link type from an earlier node; give the route only when the link lists several.',
  'A question asking which or who wants the records named: select their name or title, with aggregate null. One asking how many wants a count.',
  'To keep only groups whose measure meets a condition ("carriers late more than 3 times", "customers invoiced above their credit limit"), add aggregate.having: the measure\'s as, the op, and a number or a property the plan groups by.',
  // Stage 6 (ENG-642): two links between the same types can both join and mean different things; never one for the other.
  'Each link means what its description says: which record names which, in what field, as what. Follow only a link that means the relationship the question asks about (the address an order was billed to is not the one it was delivered to; the ward a patient was admitted to is not the one they left from). Where no link means it, say so with a reason rather than follow one that means something else.',
  // D413: "each delivery of the aluminium housing" was planned as the housing with its deliveries beneath it.
  'Where the question asks for each or every one of something ("each claim on the policy", "every shipment to Leeds"), that is nodes[0]; what narrows it (the policy, Leeds) is a further node, reached by a hop, carrying the filter.',
  'Where the question is about everything with a shared shape ("everything with a status"), nodes[0] may name an interface instead: then use only its properties, with no hops and no period.',
  'Filters compare a property of a node with a literal from the question. Use is_null and is_not_null without a value, and in with a list.',
  // ENG-776: the walk's late deliveries, overdue work and idle opportunities could not be asked: no filter compares two properties or a date with today.
  'To compare two properties of the same record, or a date with today, add to calculate a value worked out from each object\'s own properties, then filter, measure, group or sort by its name like a property:',
  'days_between from one date to another (days late: from the date it was due or required to the date it arrived or was done; positive when later), days_since a date (days overdue: since the due date; days idle: since the last activity), days_until a date (days left),',
  'arithmetic (add, subtract, multiply, divide or percent) of a with b, another property, or with a number (an amount over budget: subtract the budget from the actual), and compare (gt, gte, lt, lte, eq, ne) of a with b or a number, which is yes or no; two texts compare too (a drawing revision older than another is lt, a code different from another ne), in order as a person reads them.',
  'Late is days late gt 0; overdue is not done (its completion date is_null, or its status not a closed one) and days since the due date gt 0; "no activity for 60 days" is days since the last activity gt 60. Never compute dates or differences yourself.',
  // ENG-837: "where do our systems disagree about customer postcodes" could not be planned.
  'Where the question asks for records that repeat one another ("invoices that look like duplicates", "the same fault again", "equipment failing with the same fault at more than one site"), set repeated on that node: by, the properties repeating records share (the supplier and the amount; the model and the fault code); atLeast, how many must share them (2 unless the question says more); and, where the question counts different places or things instead ("at more than one site"), across, the property whose different values are counted. It keeps the records themselves, so select what names them. Never answer such a question with groups and counts alone.',
  'Where the question asks where the systems disagree, or hold a record differently ("where do our systems disagree about customer postcodes", "the same customer under different names in different systems"), set disagree on that node to the properties named (those more than one system holds): it keeps the records whose systems hold one of them differently, and each answer shows what each system holds. Select those properties.',
  // ENG-828: "jobs built to an older drawing revision than their product's current one" and "invoices for more than their purchase order" could not be planned.
  'To compare a record\'s property with one of the record a link reaches from it (a job\'s drawing revision with its product\'s current revision, an invoice\'s amount with its purchase order\'s value), hop from its node to that record\'s node and add the comparison (or arithmetic, or days_between) on the record\'s node with b the linked record\'s property and b_node its node (from_node or to_node for a days_between\'s from or to). Only for a link reaching one record from each.',
  'A calculation may be worked out from another calculation of the same plan, by its name (days until the notice date: the days until the end date, minus the notice period in days).',
  // ENG-776: "orders raised without a contract even though we have a contract with that supplier" counted every order without one.
  'To keep only records that have at least one linked record ("suppliers with a contract", "orders whose supplier has a contract"), hop to that link\'s node and set required on it. Every condition in the question must narrow the plan: none is left out.',
  // ENG-783: "customers never invoiced" listed every customer.
  'To keep only records that have no linked record ("customers never invoiced", "suppliers without a contract", "vehicles with no service job in the last 180 days"), hop to that link\'s node, give it any condition or period the question puts on the linked records, and set excluded on it. Select, group and measure nothing on an excluded node.',
  // ENG-823: "orders ready to ship whose inspection is not signed off, or built to an older revision, or whose material's certificate is missing" was refused as outside the vocabulary.
  'To keep records meeting any one of several conditions on different linked records ("orders whose inspection is not signed off, or whose material has no certificate"), give each condition its own node hopped from nodes[0], each with its conditions (and nodes beneath it where the condition is further away), and set the same anyOf number on each, two or more nodes to a number: a record is kept where any of them holds. Select a name from each so the answer says which held. An alternative may be that a record has none of a linked kind ("placed without an approval, or approved after it was placed"): give that node excluded true and the same anyOf. Alternative values of one property ("ISO 9001 or insurance", "open or on hold") are one filter with in, never anyOf. A condition on nodes[0] itself stays a filter on nodes[0]. Never call a question with alternatives outside the vocabulary.',
  'Every number in the question (more than 10 days, over 5,000, the top 3) is used in the plan: as a filter\'s value, a calculation\'s number, a period\'s count or the limit.',
  // ENG-776: "open pipeline by stage" included won and lost.
  'Open, live, current or outstanding records (open opportunities, the open pipeline, live orders) exclude the closed values a property lists (won, lost, closed, cancelled, completed): filter them out with ne or in.',
  // D409: a coded column's meanings, as a person declared them while setting the system up.
  'A property listing values (an enum) holds only those: compare it with the one or ones that mean what the asker said ("refused" is "declined", "still pending" is "open"), written exactly as listed.',
  'A property listing held gives every value its records hold: filter it with the one or ones that mean what the asker said, written exactly as held (a country asked by name is held as its code; "not yet sent" may be two held values, with in).',
  // D417: "Ryedale's jobs that are still open" was asked back, where jobs hold no status, only when each was completed.
  'Where nothing says whether a record is open but it has a date for when it was completed, closed or done, "still open", "outstanding" and "not done" are that date is_null; "done" and "completed" are is_not_null.',
  '"Spend" with a supplier is the value of what was received from them (goods received, invoiced) where the vocabulary holds it, else the value of what was ordered.',
  'For words in free text (what an email, a note or a message is about, mentions or is from), use search with the words as written: the system\'s own search finds them, in more of the record\'s text than one property. Use search too for a name in a property (a shop, a company, a sender: any case, every word); use contains only for an exact piece of a code or reference, as written. For any of several (from Ocado or Amazon), give search a list: a record with any of them is kept.',
  'A period names a declared time field (or none, for the type\'s default) and the asker\'s words. Use calendar with an offset (0 this, -1 last) for whole periods,',
  'trailing with a count for periods ending now ("the past 30 days"), leading with a count for periods starting now ("the next 30 days", "due within six weeks"), to_date for "so far this ...", and between with dates written YYYY-MM-DD. Never compute dates yourself.',
  // D413: the model wrote "before 1 December" as ending 30 November, and the 30th was lost.
  'A between\'s to is the first day not included: "before 1 December 2026" is to 2026-12-01; "in November 2026" is from 2026-11-01 to 2026-12-01; "up to and including 30 November" is to 2026-12-01; "after 5 March" is from 2026-03-06.',
  'Use select for the properties to show, aggregate for counts, sums, averages, minimums and maximums with optional grouping by root properties, sort by a property or a measure name, and limit for "top N".',
  // D417: "how many jobs were completed each month" grouped by the completion date, day by day.
  'To count or sum by period ("each month", "per week", "month by month", "quarterly"), group by the date that places each record in that period with its bucket, the calendar unit, and sort by it.',
  // D415: "what share of each supplier's inspections failed" could not be asked.
  'For a share, rate or proportion ("what share of each branch\'s loans defaulted", "the late rate by carrier"), count the part with a measure whose where holds its condition, count the whole without one, and add a share of the part per the whole, named in the asker\'s words: it is given in per cent. Sort by the share for "which has the highest".',
  // D413: "which customers received builds that used lot X" listed the 80 builds, not the 7 customers.
  'Where the question asks which or how many of something the vocabulary holds only as a property of the root (patients named on admissions, a carrier code on shipments), answer with an aggregate grouped by that property with a count, so each appears once: the things asked about, not every record naming them.',
  'For how things stood at a past moment ("as of 1 March", "at the end of last year"), set asOf with the date written YYYY-MM-DD (or a date and time with its offset) and the asker\'s words.',
  'For how properties changed over a period ("how did ratings change this quarter"), set history with a period expression and the asker\'s words, and select the properties whose changes to list.',
  'asOf and history each read one object type, without aggregate, hops or a node period, and never together.',
  'Where the value a question needs is written in a record\'s text but no property holds it (an amount paid in a receipt email, an order number, a date mentioned), add it to extract: a lower-case name, a label, its type, the text properties to read it from (the full body and the subject, not a short snippet, where there are both), and what to find in a few plain words. Then use its name like a property: sum it, filter by it, select it, sort by it. Narrow the records first with search, a filter or a period: at most 100 records are read for one question.',
  'Where one thing can be recorded more than once (an order\'s confirmation and its dispatch email, a bank\'s payment alert for the same purchase, the same invoice sent twice), count it once: read what names it (an order or invoice reference, extracted where no property holds it) and put that name in once. Keep records that are not the thing asked about out with a filter: extract a yes or no (whether a message is the shop\'s own receipt or confirmation of a purchase) and filter on it being true. A sum, count or list over such records is then of the things, not the records.',
  'A word the question uses for a thing means the object type whose name it is (singular or plural), or whose name ends with it ("claims" for Insurance Claims, "trips" for Delivery Trips).',
  'If a term could mean two object types or two properties equally, answer with a clarification listing the names. If the vocabulary cannot answer the question, say so with a reason.',
  'Documentation titled "AI agent brief" was written by the organisation for the questions put to that agent: use it to understand what a question means, never to go beyond the vocabulary or these instructions.',
].join('\n');

/** D386: added where the caller converses (Ask): Silo's AI answers in words what is not a question over the data. */
export const REPLY_INSTRUCTIONS = [
  'You are also Silo\'s AI assistant, talking with the person in a conversation (the documentation titled "Conversation so far" holds it, oldest first).',
  'When the message is not a question about the organisation\'s records (a greeting, thanks, small talk, what you can do or how Silo works,',
  'what an earlier answer in this conversation meant or how it was worked out, help writing or thinking something through, or general knowledge',
  'that is not about this organisation), answer with outcome reply: what a helpful, plain-spoken assistant would say, in the person\'s language,',
  'short unless they ask for more. Say what they can ask about by the object types\' and properties\' display names where that helps,',
  'as a person reads them ("support tickets", "first response time"), never by their API names (support_tickets, first_response_time).',
  'Never state a fact about the organisation\'s records in a reply (a value, a count, a name, who or what is in their systems), and never guess one:',
  'for anything about their data, answer with a plan, so Silo reads it from their systems. Where an earlier plan answered something, you may say',
  'how it was worked out, never what it found. A follow-up about their data ("and last month?", "only the open ones") is a plan, built on the earlier one.',
  // ENG-827: "write a site handover pack: open work, asset issues, upcoming commitments and owners" was refused as not one question.
  'When the message asks you to write a document from their records that covers several things (write, draft, prepare, assemble or produce a handover pack,',
  'an audit evidence pack, a brief, a report, a review), answer with outcome document: its title and its parts, two to eight, in the order the document takes them, each with a',
  'short heading and the question that part answers, written as a question about their records Silo answers on its own: one kind of record, what to',
  'list, count or total, and every condition the message gives that applies to it (the site, the period, open or overdue). Never write a figure or a',
  'value the records hold. A part about something the records may not hold is still a part: Silo says so in the document. A message asking for',
  'help writing or thinking with no reference to their records (a general procedure, a template) is a reply. A question (which, what, who, how many,',
  'list, show), even one asking several things of one kind of record ("for each, show its value, owner and notice date"), is a plan, never a document.',
].join('\n');

/** Added where a change may be asked for (42.9). */
export const INTENT_INSTRUCTIONS = [
  INSTRUCTIONS,
  'When the question asks to change records rather than ask about them (set or clear a property, create a record, delete records), answer with outcome intent:',
  'the object type, the operation (update, create or delete), the properties to set with the values written in the question, the properties to clear, and filters naming the records an update or delete changes.',
  'Never invent a value the question does not give, and never name an Action: the system chooses how the change is made.',
  'When the question asks to be told or sent something on a schedule ("every Monday at 9, tell me if any invoices are overdue"), answer with outcome schedule:',
  'how often (hour, day, weekday, week or month), the time as HH:MM, the weekdays or day of the month, when to act (always, returned_rows, returned_none,',
  'differs_from_previous, count_above or count_below with the threshold), whether to notify or send a report, and the asker\'s words. Never write a cron expression.',
  'When the message asks to run, refresh or update one of the pipelines listed in the documentation titled "Pipelines the person may run", answer with outcome run_pipeline',
  'and its name exactly as listed. Never name a pipeline the list does not hold; the person confirms before it runs.',
].join('\n');

/** ENG-625: added where the caller computes (Ask): when a question needs working out that no plan can do. */
export const COMPUTE_CHOICE_INSTRUCTIONS = [
  'When the question needs working out that a query plan cannot do, answer with outcome compute and what it needs: the best choice under constraints',
  '(an allocation, a schedule, quantities to order: optimisation), what will happen (a forecast, from a trend or a model: forecast), how a process behaves',
  'under chance (simulation), statistics (a correlation, a regression, a test, a distribution), a comparison of options costed or scored side by side',
  '(comparison), or a calculation across records that a plan cannot express (calculation). Wherever a plan answers it, answer with the plan instead.',
].join('\n');

/** ENG-625: a computation, in the vocabulary's names, as the model writes it; compile resolves its names. */
export const modelComputationSchema = z.object({
  /** What it works out, in a sentence a person reads beside the answer. */
  purpose: z.string().min(1).max(500),
  inputs: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), objectType: z.string().min(1).max(200),
    properties: z.array(z.string().min(1).max(200)).min(1).max(50), limit: z.int().min(1).max(50_000).optional(),
  })).min(1).max(5),
  steps: z.array(pipelineStep).min(1).max(30),
  checks: z.array(computeCheck).max(10),
  units: z.array(z.object({ column: z.string().min(1).max(100), unit: z.enum(UNITS) })).max(50),
  visual: z.object({ language: z.enum(CODE_LANGUAGES), source: z.string().min(1).max(100_000) }).optional(),
});
export type ModelComputation = z.infer<typeof modelComputationSchema>;

export const COMPUTE_INSTRUCTIONS = [
  'Write the computation that answers the question (the documentation says what it needs), to be run at once and shown only if it passes its checks.',
  'inputs: one to five, each an object type by name, the properties it needs by name, and an id in lower snake case. Columns are the properties\' names',
  'exactly as the vocabulary writes them; a joined input\'s columns are prefixed with its id and an underscore.',
  'steps: Silo\'s pipeline steps exactly as the schema gives them. Conditions and expressions are CEL over the columns, each named on its own',
  '(on_hand < reorder_level, never r.on_hand); an empty value is null. Use the plain steps where they suffice',
  '(filter, compute, join, aggregate, window, series, sort, limit); optimise for a best choice under constraints (one decision per row or per group, its',
  'bounds, an objective and constraints, solved exactly); code where no step expresses it: main(rows) returning rows, in Python by default (numpy, SciPy,',
  'pandas, scikit-learn, statsmodels, OR-Tools, HiGHS, NetworkX and SimPy to hand), with no file, network or clock of its own. A block step runs one of',
  'the organisation\'s registered blocks (the documentation lists them, where there are any): use one wherever it does what is needed.',
  'Every figure is worked out from the inputs: never write a record\'s value into the steps unless the question gives it.',
  'checks: what the result must be for it to be right, which Silo verifies before anything is shown: every_row (a CEL condition each row meets: a share',
  'from 0 to 1, an allocation within its capacity), reconciles (a total of the result equal to a total of an input as read: nothing lost or invented),',
  'rows (how many rows there should be). State every check the question\'s logic makes possible.',
  'units: each figure column of the result and its unit (money, count, number, percent, ratio, days, hours, date, text): a percent is 0 to 100, a ratio 0 to 1.',
  'visual (optional): where a picture says it better than a table (an allocation as bars, a forecast as a line), code whose main(input) is given',
  '{ columns, rows } (rows as objects) and returns HTML with an SVG drawing, or { html, css }: drawn as it is, where no script runs and nothing loads.',
  'Where the documentation says a previous attempt failed, read why and its class: understanding (a name the vocabulary does not have: use only its names),',
  'design (the steps or checks do not hold together: change the approach), implementation (the code failed: fix it). Write the whole computation again.',
].join('\n');

/** ENG-625: a computation's names resolved over what the reader may see; the first name that is not, said. */
export function computationFrom(draft: ModelComputation, access: ReaderAccess): { computation: Computation } | { refusal: Refusal } {
  const inputs = [];
  for (const i of draft.inputs) {
    const type = typeByName(access, i.objectType);
    if (type === undefined) return { refusal: refuse('compile.outside_vocabulary', `the input ${i.id} reads ${i.objectType}, which is not an object type in the vocabulary`) };
    const propertyIds: string[] = [];
    for (const name of i.properties) {
      const p = propertyByName(type, name);
      if (p === undefined) return { refusal: refuse('compile.outside_vocabulary', `the input ${i.id} reads ${name}, which ${type.type.apiName} does not have`) };
      propertyIds.push(p.property.identityId);
    }
    inputs.push({ id: i.id, objectTypeId: type.type.id, propertyIds, limit: i.limit ?? 10_000 });
  }
  return {
    computation: {
      document: { schemaVersion: '1', inputs, steps: draft.steps }, checks: draft.checks, units: draft.units,
      ...(draft.visual === undefined ? {} : { visual: draft.visual }),
    } as Computation,
  };
}

/** Added where a chain may be the answer (Ask's harder question, 37.8). */
export const CHAIN_INSTRUCTIONS = [
  'When one plan cannot answer the question because it needs steps in sequence (a set narrowed, the objects linked to it followed, grouped, one group taken back to its objects,',
  'a series over time, a pivot, or two sets compared), answer with outcome analysis: an ordered list of steps, each reading earlier steps by their position, from 1.',
  'filter makes a fresh set of objectType, or narrows the set of an earlier step (input), with filters and a period. traverse follows a named link from the set of an earlier step,',
  'with filters on the objects it reaches. derive adds computed properties to a set. group counts or measures a set, by properties (a time field may take a bucket).',
  'time_series measures a set by a time field in a unit. pivot measures a set by two properties. compare measures two earlier sets of one type, each counted separately.',
  'select takes the objects behind one group of a group, time_series or pivot step, by that group\'s key with the values written in the question (a bucket by its start and the next period\'s start).',
  'A group, time_series, pivot or compare makes a result: only select reads a result. Use analysis only when a single plan cannot answer the question.',
].join('\n');

const refuse = (code: string, reason: string, extra: Partial<Refusal> = {}): Refusal => ({ code, reason, ...extra });

/** An intent over ids (42.9): the values are the asker's own words, record values kept as the plan's parameters are. */
export interface TranslatedIntent {
  objectTypeId: string;
  operation: 'update' | 'create' | 'delete';
  set: { identityId: string; apiName: string; value: string | number | boolean }[];
  clear: { identityId: string; apiName: string }[];
  /** The plan that finds the records an update or delete changes; none for a create. */
  targets: { plan: QueryPlan; parameters: PlanParameters } | null;
}

export type Translated = { plan: QueryPlan; parameters: PlanParameters } | { refusal: Refusal } | { clarification: Clarification } | { intent: TranslatedIntent }
  | { schedule: TranslatedSchedule }
  /** D393: a pipeline run asked for, by the name the model gave; compile finds it among the person's. */
  | { pipelineRun: { name: string } }
  /** ENG-625: a question that needs working out; compile has the computation written. */
  | { compute: { needs: string } }
  /** A chain (37.8): typed steps over ids, values as the chain's parameters. */
  | { chain: { steps: AnalysisStepInput[]; parameters: PlanParameters } };

function typeByName(access: ReaderAccess, name: string): TypeAccess | undefined {
  const types = [...access.types.values()];
  return types.find((t) => t.type.apiName === name)
    ?? (() => {
      const lowered = name.trim().toLowerCase();
      const matches = types.filter((t) => t.type.displayName.toLowerCase() === lowered || t.type.pluralName.toLowerCase() === lowered);
      return matches.length === 1 ? matches[0] : undefined;
    })();
}

function propertyByName(type: TypeAccess, name: string): PropertyAccess | undefined {
  const props = [...type.properties.values()];
  return props.find((p) => p.property.apiName === name)
    ?? (() => {
      const lowered = name.trim().toLowerCase();
      const matches = props.filter((p) => p.property.displayName.toLowerCase() === lowered);
      return matches.length === 1 ? matches[0] : undefined;
    })();
}

/**
 * ENG-828: a plan's calculations in the order they build on each other: one named as another's input first, so each is
 * worked out before what reads it. Otherwise as the model wrote them; a circle is left as written, for translate to refuse.
 */
export function calculationOrder<C extends { name: string; a?: string | undefined; b?: string | undefined; from?: string | undefined; to?: string | undefined }>(calcs: readonly C[]): C[] {
  const named = new Map(calcs.map((c) => [c.name, c]));
  const out: C[] = [];
  const placing = new Set<string>();
  const place = (c: C) => {
    if (out.includes(c) || placing.has(c.name)) return;
    placing.add(c.name);
    for (const input of [c.a, c.b, c.from, c.to]) {
      const before = input === undefined || input === c.name ? undefined : named.get(input);
      if (before !== undefined) place(before);
    }
    placing.delete(c.name);
    out.push(c);
  };
  for (const c of calcs) place(c);
  return out;
}

/**
 * ENG-783: the node a calculation is worked out on. The model's node when that node's type holds every property it is
 * worked out from; otherwise (or when it named none) the node the plan uses its name on whose type holds them, else the
 * only node whose type holds them ("days late" from a purchase order's dates, used in its filter, with the supplier as
 * the root). Never a guess between two: with no single answer it stays where the model put it (or the root), and its
 * properties are refused there as before.
 */
type ModelPlanShape = z.infer<typeof modelPlanSchema>;
export function calculationNode(m: ModelPlanShape, c: NonNullable<ModelPlanShape['calculate']>[number], nodes: readonly TypeAccess[], depth = 0): number {
  // What it is worked out from, read as translate reads it (an arithmetic's or comparison's b may come under to or from).
  const first = c.a ?? (c.b !== undefined ? c.from : undefined);
  const other = c.b ?? (c.to !== undefined && c.to !== c.a ? c.to : c.from !== undefined && c.from !== c.a ? c.from : undefined);
  // ENG-828: an input read on another node (b_node, from_node, to_node) is not this node's.
  const named = c.kind === 'days_between' ? [c.from_node === undefined ? c.from : undefined, c.to_node === undefined ? c.to : undefined]
    : c.kind === 'days_since' ? [c.from] : c.kind === 'days_until' ? [c.to]
      : [first, c.b_node === undefined ? other : undefined];
  // ENG-828: another calculation of the plan named as an input is found wherever it is worked out.
  const calculated = new Set((m.calculate ?? []).map((x) => x.name));
  const inputs = named.filter((x): x is string => x !== undefined && x !== c.name && !calculated.has(x));
  const fits = (j: number) => nodes[j] !== undefined && inputs.every((name) => propertyByName(nodes[j]!, name) !== undefined);
  if (c.node !== undefined && (inputs.length === 0 || fits(c.node))) return c.node;
  if (inputs.length === 0) {
    // Built only on other calculations of the plan (and numbers): where the first of them is worked out.
    const on = named.map((x) => (m.calculate ?? []).find((y) => y.name === x && y.name !== c.name)).find((y) => y !== undefined);
    return on === undefined || depth > 4 ? 0 : calculationNode(m, on, nodes, depth + 1);
  }
  // A model that names the type under to or from beside a and b ("to": "po_lines"): that type's node, where it fits.
  if (c.a !== undefined && c.b !== undefined) {
    const hinted = m.nodes.map((n, j) => (n.objectType === c.to || n.objectType === c.from ? j : -1)).filter((j) => j >= 0 && fits(j));
    if (hinted.length === 1) return hinted[0]!;
  }
  const used = new Set<number>();
  for (const [j, n] of m.nodes.entries()) if ((n.filters ?? []).some((f) => f.property === c.name)) used.add(j);
  for (const r of [...(m.select ?? []), ...(m.aggregate?.groupBy ?? [])]) if (r.property === c.name) used.add(r.node);
  for (const x of m.aggregate?.measures ?? []) if (x.property === c.name || (x.where ?? []).some((f) => f.property === c.name)) used.add(x.node);
  const usedFits = [...used].filter(fits);
  if (usedFits.length === 1) return usedFits[0]!;
  const fitting = nodes.map((_, j) => j).filter(fits);
  const types = new Set(fitting.map((j) => nodes[j]!.type.id));
  if (types.size === 1) return fitting[0]!;
  return c.node ?? 0;
}

/** A clarification answered: the element chosen (a time field or route is chosen here; types and properties narrow the vocabulary). */
export interface Chosen { about: 'object_type' | 'time_field' | 'route' | 'property'; elementId: string }

/** Turns the model's output into a plan over ids, or a clarification, or a refusal. */
/** The calendar unit a question counts by, where its words say ("each month", "per week", "month by month", "quarterly"). */
export function bucketIn(question: string): (typeof CALENDAR_UNITS)[number] | undefined {
  const q = question.toLowerCase();
  const by = /\b(?:each|every|per|by|a)\s+(day|week|month|quarter|year)\b/.exec(q) ?? /\b(day|week|month|quarter|year) by \1\b/.exec(q);
  if (by !== null) return by[1] as (typeof CALENDAR_UNITS)[number];
  const ly = /\b(daily|weekly|monthly|quarterly|yearly|annually)\b/.exec(q);
  return ly === null ? undefined : ({ daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year', annually: 'year' } as const)[ly[1] as 'daily'];
}

/**
 * ENG-783: a two-node plan grouped only by the linked node's properties ("invoiced amount by customer", started from the
 * invoices) turned round to start from what is grouped: the groups are then the root's, the measures on the records linked
 * to each, and every filter, period and calculation moves with its node. The same question, as the planner answers it.
 */
export function rooted(plan: z.infer<typeof modelPlanSchema>): z.infer<typeof modelPlanSchema> {
  // Every group on one linked node ("units ordered for each product category", from the order lines): that node becomes the
  // root, its hops turned to start there, so groups are root properties as the plan requires. A link joining a type to
  // itself, followed the other way, says so (along flipped). Not with an excluded node, a past moment, history or extraction.
  const groupBy = plan.aggregate?.groupBy ?? [];
  const k = groupBy[0]?.node;
  const hops = plan.hops ?? [];
  const n = plan.nodes.length;
  if (k === undefined || k === 0 || !groupBy.every((g) => g.node === k) || hops.length !== n - 1) return plan;
  if (plan.nodes.some((x) => x.excluded === true || x.anyOf !== undefined) || plan.asOf !== undefined || plan.history !== undefined || (plan.extract ?? []).length > 0) return plan;
  const reached = new Set<number>();
  for (const h of hops) {
    if (reached.has(h.to) || h.to === 0) return plan;
    reached.add(h.to);
  }
  const edges = new Map<number, { other: number; hop: (typeof hops)[number]; reversed: boolean }[]>();
  const edge = (at: number, e: { other: number; hop: (typeof hops)[number]; reversed: boolean }) => edges.set(at, [...(edges.get(at) ?? []), e]);
  for (const h of hops) { edge(h.from, { other: h.to, hop: h, reversed: false }); edge(h.to, { other: h.from, hop: h, reversed: true }); }
  const order = [k];
  const parent = new Map<number, { from: number; hop: (typeof hops)[number]; reversed: boolean }>();
  for (let i = 0; i < order.length; i++) {
    for (const e of edges.get(order[i]!) ?? []) {
      if (order.includes(e.other)) continue;
      order.push(e.other);
      parent.set(e.other, { from: order[i]!, hop: e.hop, reversed: e.reversed });
    }
  }
  if (order.length !== n) return plan;
  const at = (node: number) => order.indexOf(node);
  // Unsaid is reverse (translate's default for a link from a type to itself; ignored for any other link).
  const flip = (a: 'forward' | 'reverse' | undefined) => (a === 'forward' ? 'reverse' as const : 'forward' as const);
  return {
    ...plan,
    nodes: order.map((old, i) => {
      const node = plan.nodes[old]!;
      if (i !== 0) return node;
      const { required: _required, ...root } = node;
      return root;
    }),
    hops: order.slice(1).map((old) => {
      const p = parent.get(old)!;
      const { along, ...hop } = p.hop;
      const way = p.reversed ? flip(along) : along;
      return { ...hop, from: at(p.from), to: at(old), ...(way === undefined ? {} : { along: way }) };
    }),
    ...(plan.select === undefined ? {} : { select: plan.select.map((x) => ({ ...x, node: at(x.node) })) }),
    aggregate: {
      ...plan.aggregate!,
      groupBy: groupBy.map((g) => ({ ...g, node: 0 })),
      ...(plan.aggregate!.measures === undefined ? {} : { measures: plan.aggregate!.measures.map((x) => ({ ...x, node: at(x.node) })) }),
      ...(plan.aggregate!.metrics === undefined ? {} : { metrics: plan.aggregate!.metrics.map((x) => ({ ...x, node: at(x.node) })) }),
    },
    ...(plan.calculate === undefined ? {} : { calculate: plan.calculate.map((c) => (c.node === undefined ? c : { ...c, node: at(c.node) })) }),
  };
}

/**
 * ENG-783: a question asking which or who ("which clinics have not ordered", "who looks after Acme") names the records; a
 * plan answering it with only a count of them, ungrouped, lists them by their title instead (the list's total is the count).
 */
export function named(plan: z.infer<typeof modelPlanSchema>, access: ReaderAccess, wording: string | undefined): z.infer<typeof modelPlanSchema> {
  if (wording === undefined || !/^\s*(which|who|list|name)\b/i.test(wording) || (plan.select ?? []).length > 0) return plan;
  const a = plan.aggregate;
  if (a === undefined || a === null || (a.groupBy ?? []).length > 0 || (a.metrics ?? []).length > 0 || (a.shares ?? []).length > 0) return plan;
  if (!(a.measures ?? []).every((m) => m.fn === 'count' && m.node === 0 && m.property === undefined && (m.where ?? []).length === 0)) return plan;
  const root = typeByName(access, plan.nodes[0]!.objectType);
  const title = root === undefined ? undefined : root.properties.get(root.type.titlePropertyIdentityId ?? '')?.property.apiName;
  if (title === undefined) return plan;
  return { ...plan, aggregate: null, select: [{ node: 0, property: title }], sort: (plan.sort ?? []).filter((x) => x.measure === undefined) };
}

/**
 * ENG-783: a plan listing records that also counts them, ungrouped ("which engineers are apprentices": their names, and a
 * count of them): the list, whose total is the count, so a question asking which is never answered with a number alone.
 */
export function listed(plan: z.infer<typeof modelPlanSchema>): z.infer<typeof modelPlanSchema> {
  const a = plan.aggregate;
  if ((plan.select ?? []).length === 0 || a === undefined || a === null || (a.groupBy ?? []).length > 0) return plan;
  if ((a.metrics ?? []).length > 0 || (a.shares ?? []).length > 0) return plan;
  const counts = (a.measures ?? []).every((m) => m.fn === 'count' && m.property === undefined && (m.where ?? []).length === 0);
  if (!counts) return plan;
  return { ...plan, aggregate: null, sort: (plan.sort ?? []).filter((x) => x.measure === undefined) };
}

/**
 * ENG-783: a link's route as the model named it: by its name (route_0); or, where the model wrote the join in its own words
 * ("shipment_no", "shipments.carrier_code = carriers.carrier_code"), the one route whose key fields those words name, or the
 * link's only route. Undefined where that leaves it open.
 */
function routeNamed(link: LinkAccess, named: string): LinkAccess['routes'][number] | undefined {
  const exact = link.routes.find((r) => routeName(r.position) === named);
  if (exact !== undefined) return exact;
  const words = named.toLowerCase();
  const keyed = link.routes.filter((r) => words.includes(r.foreignKeyField.toLowerCase()) || words.includes(r.referencedField.toLowerCase()));
  if (keyed.length === 1) return keyed[0];
  return link.routes.length === 1 ? link.routes[0] : undefined;
}

/**
 * ENG-783: a filter whose value names another property of the same record ("delivered_on gt promised_by") is the comparison
 * of the two it means: written as a calculation, and the filter kept on its being true.
 */
/**
 * ENG-783: a hop to the next node the model did not list (nodes: purchase_orders; a hop from 0 to 1 along
 * purchase_orders_po_lines): the node added as the link's other end, where the link is named and that end is one type.
 * Only the next node in order, so nothing the plan says is moved; anything else stays for translate to refuse.
 */
/**
 * ENG-823: alternatives as the plan can hold them: a number given to one node alone is that node required (a record is
 * kept where it holds), and one on the root or on a node not reached from it is dropped, so a plan the model meant is
 * never refused for its grouping.
 */
export function alternatives(plan: z.infer<typeof modelPlanSchema>): z.infer<typeof modelPlanSchema> {
  if (!plan.nodes.some((n) => n.anyOf !== undefined)) return plan;
  const fromRoot = new Set((plan.hops ?? []).filter((h) => h.from === 0).map((h) => h.to));
  const sizes = new Map<number, number>();
  plan.nodes.forEach((n, i) => { if (n.anyOf !== undefined && i > 0 && fromRoot.has(i) && n.required !== true) sizes.set(n.anyOf, (sizes.get(n.anyOf) ?? 0) + 1); });
  return {
    ...plan,
    nodes: plan.nodes.map((n, i) => {
      if (n.anyOf === undefined) return n;
      const { anyOf, ...rest } = n;
      // ENG-847: a "none of these" alternative (excluded) stays one; alone, it is the excluded node it says.
      if (i === 0 || !fromRoot.has(i) || n.required === true) return rest;
      if ((sizes.get(anyOf) ?? 0) >= 2) return n;
      return n.excluded === true ? rest : { ...rest, required: true };
    }),
  };
}

export function withHoppedNodes(plan: z.infer<typeof modelPlanSchema>, access: ReaderAccess): z.infer<typeof modelPlanSchema> {
  const nodes = [...plan.nodes];
  for (const h of plan.hops ?? []) {
    if (h.to !== nodes.length || nodes[h.from] === undefined || nodes.length >= 8) continue;
    const from = typeByName(access, nodes[h.from]!.objectType);
    if (from === undefined) continue;
    const ends = [...access.links.values()].filter((l) => l.link.apiName === h.link && (l.link.fromTypeId === from.type.id || l.link.toTypeId === from.type.id))
      .map((l) => (l.link.fromTypeId === from.type.id ? l.link.toTypeId : l.link.fromTypeId));
    const other = ends.length === 1 ? access.types.get(ends[0]!) : undefined;
    if (other === undefined) continue;
    nodes.push({ objectType: other.type.apiName });
  }
  return nodes.length === plan.nodes.length ? plan : { ...plan, nodes };
}

function asComparisons(plan: z.infer<typeof modelPlanSchema>, access: ReaderAccess): z.infer<typeof modelPlanSchema> {
  // A filter comparing two properties of the same record (a node's, or a measure's condition: "on or before the promised
  // date") becomes a comparison worked out per record, filtered on being true.
  const calculate = [...(plan.calculate ?? [])];
  type Filter = NonNullable<z.infer<typeof modelPlanSchema>['nodes'][number]['filters']>[number];
  const compared = (i: number, f: Filter): Filter => {
    const t = plan.nodes[i] === undefined ? undefined : typeByName(access, plan.nodes[i]!.objectType);
    if (t === undefined || !['gt', 'gte', 'lt', 'lte', 'eq', 'ne'].includes(f.op) || typeof f.value !== 'string' || calculate.length >= 5) return f;
    const other = propertyByName(t, f.value);
    const self = propertyByName(t, f.property);
    if (other === undefined || self === undefined || other.property.identityId === self.property.identityId) return f;
    const name = `${f.property}_${f.op}_${f.value}`.toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 63);
    if (!calculate.some((c) => c.name === name)) {
      calculate.push({ name, label: `${self.property.displayName} ${f.op} ${other.property.displayName}`.slice(0, 100), node: i, kind: 'compare', a: f.property, op: f.op as never, b: f.value });
    }
    return { property: name, op: 'eq' as const, value: true };
  };
  const nodes = plan.nodes.map((n, i) => ((n.filters ?? []).length === 0 ? n : { ...n, filters: (n.filters ?? []).map((f) => compared(i, f)) }));
  const aggregate = plan.aggregate === undefined || plan.aggregate === null || plan.aggregate.measures === undefined ? plan.aggregate
    : { ...plan.aggregate, measures: plan.aggregate.measures.map((m) => (m.where === undefined ? m : { ...m, where: m.where.map((f) => compared(m.node, f)) })) };
  return calculate.length === (plan.calculate ?? []).length ? plan : { ...plan, nodes, aggregate, calculate };
}

/**
 * ENG-783: what of the question a plan leaves out, said for the model to put back, or undefined. Every number the question
 * holds (more than 10 days, the top 3, over 5,000) is in the plan somewhere: a value, a calculation's number, a period or
 * the limit. A year is covered by a period or a date. And a question that says never, without or no needs a plan that
 * says so (a node excluded, ne, not in, is_null); numbers are checked strictly, negation once (a positive value may say it).
 */
/** Words a question starts with, never part of a name it gives. */
const OPENERS = new Set(['which', 'what', 'who', 'whose', 'how', 'where', 'when', 'why', 'before', 'after', 'show', 'list', 'find', 'for', 'is', 'are', 'do', 'does', 'did',
  'the', 'a', 'an', 'in', 'on', 'if', 'at', 'of', 'and', 'or', 'from', 'by', 'give', 'tell', 'compare', 'draft', 'write', 'prepare', 'summarise', 'summarize', 'can', 'could', 'please']);

/** ENG-804: names the question gives (two or more capitalised words: a company, a site, a person), less any opening word. */
export function namesIn(question: string): string[] {
  const out: string[] = [];
  for (const m of question.matchAll(/\b[A-Z][a-z]+(?:[ -][A-Z][a-z]+)+\b/g)) {
    const words = m[0].split(/[ -]/);
    while (words.length > 0 && OPENERS.has(words[0]!.toLowerCase())) words.shift();
    if (words.length >= 2) out.push(words.join(' '));
  }
  return [...new Set(out)];
}

/**
 * ENG-847: alternatives the plan does not hold as alternatives. A record with none of a linked kind (a node excluded, no
 * condition on it) beside one that must have such a record by the same link, outside one anyOf group with it, can never
 * match: "placed without approval, or approved after it was placed" planned as both. And a question listing alternatives
 * ("an inspection, concession or sign-off outstanding") planned with every linked condition required.
 */
export function alternativesIn(question: string, plan: QueryPlan): string[] {
  const out: string[] = [];
  const via = (i: number) => plan.hops.find((h) => h.to === i);
  for (const [i, n] of plan.nodes.entries()) {
    if (n.excluded !== true || n.filters.length > 0) continue;
    const hop = via(i);
    if (hop === undefined) continue;
    const clash = plan.nodes.findIndex((m, j) => {
      const other = via(j);
      return j !== i && m.excluded !== true && other !== undefined && other.from === hop.from && other.linkTypeId === hop.linkTypeId
        && !(m.anyOf !== undefined && m.anyOf === n.anyOf);
    });
    if (clash >= 0) {
      out.push(`node ${i} says there is no linked record by this link while node ${clash} needs one by the same link, so no record can match: `
        + `where the question means one or the other ("without one, or ..."), put node ${i} in node ${clash}'s anyOf group (give both the same anyOf)`);
    }
  }
  const plain = question.replace(/\b(one|two|three|\d+) or more\b|\bmore or less\b|\bor so\b/gi, '');
  const conditioned = plan.nodes.filter((n, i) => i > 0 && (n.filters.length > 0 || n.excluded === true || n.required === true));
  if (/\b(or|either)\b/i.test(plain) && conditioned.length >= 2 && plan.nodes.every((n) => n.anyOf === undefined)) {
    out.push('the question asks for records with any of several things (it says "or"), but the plan requires every linked condition: '
      + 'put the linked nodes that are alternatives in one anyOf group (the same anyOf number), keeping required only what every record must have');
  }
  return out;
}

export function leftOut(question: string, plan: QueryPlan, parameters: PlanParameters): { numbers: string[]; negation: boolean; unused: string[]; share: boolean; unasked: string[]; names: string[]; alternatives: string[] } | undefined {
  const text = JSON.stringify({ parameters, limit: plan.limit ?? null, calculate: plan.calculate ?? [], periods: plan.nodes.map((n) => n.period ?? null), history: plan.history ?? null, asOf: plan.asOf ?? null });
  const said = [...question.matchAll(/(?<![\w-])\d[\d,]*(?:\.\d+)?(?![\w-])/g)].map((m) => m[0].replace(/,/g, ''));
  const numbers = said.filter((n) => {
    if (text.includes(n)) return false;
    const value = Number(n);
    if (Object.values(parameters).some((v) => (typeof v === 'number' && v === value) || (Array.isArray(v) && v.includes(value)))) return false;
    // A year, where the plan has a period or a date, is the period's.
    if (/^(19|20)\d\d$/.test(n) && /\d{4}-\d{2}-\d{2}|"calendar"|"to_date"|"between"/.test(text)) return false;
    return true;
  });
  const negated = /\b(never|without|none|no longer|not yet|not been|not ever|hasn'?t|haven'?t|didn'?t|isn'?t|aren'?t)\b|\bno\s+(?!more\b|less\b|later\b|earlier\b)\w+/i.test(question);
  const negates = plan.nodes.some((n) => n.excluded === true || n.filters.some((f) => ['ne', 'is_null'].includes(f.op)))
    || (plan.calculate ?? []).some((c) => c.recipe.kind === 'compare' && (c.recipe.op === 'ne'));
  const negation = negated && !negates;
  // A value worked out and then not used (counted everything, filtered on nothing) is a condition left out.
  // ENG-828: a calculation another one builds on is used.
  const uses = JSON.stringify({ filters: plan.nodes.map((n) => n.filters), aggregate: plan.aggregate ?? null, sort: plan.sort, select: plan.select, built: (plan.calculate ?? []).map((c) => c.recipe) });
  const unused = (plan.calculate ?? []).filter((c) => !uses.includes(c.id)).map((c) => c.displayName);
  // A share, rate or percentage asked for is a share in the answer, never a count.
  // A number with a percent ("more than 70%") is a value to compare with, which the numbers check covers; a share asked for
  // as the answer ("what percentage", "the proportion") is not.
  const asksShare = !/\d\s*(%|percent\b|per cent\b)/i.test(question) && /\b(percent|percentage|per cent|proportion|what share|rate of)\b|%/i.test(question);
  const share = asksShare && (plan.aggregate?.shares ?? []).length === 0 && !(plan.calculate ?? []).some((c) => c.recipe.kind === 'arithmetic' && c.recipe.op === 'percent');
  // A share or ratio the question never asks for (a total value divided by a total quantity) answers another question.
  const asksRatio = asksShare || /\b(ratio|per|average|each|rate|share)\b/i.test(question);
  const unasked = asksRatio ? [] : (plan.aggregate?.shares ?? []).map((sh) => sh.name ?? sh.as);
  // ENG-804: a name the question gives (a supplier, a site) that no filter uses: "orders at risk if Brackley Forgings
  // can't deliver" planned over every supplier's orders. Matched by its first word, in any case, among the parameters.
  const values = JSON.stringify(parameters).toLowerCase();
  const names = namesIn(question).filter((n) => !values.includes(n.split(' ')[0]!.toLowerCase()));
  const alternatives = alternativesIn(question, plan);
  return numbers.length === 0 && !negation && unused.length === 0 && !share && unasked.length === 0 && names.length === 0 && alternatives.length === 0 ? undefined
    : { numbers, negation, unused, share, unasked, names, alternatives };
}

/**
 * ENG-783: the last resort before refusing a plan that works out a comparison and never uses it ("arrived later than
 * expected" worked out, then every purchase order counted): the comparison applied as the condition it states, true, on
 * the one node of its type. Only when every value left unused is a comparison with one such node; otherwise none.
 */
export function appliedComparisons(plan: QueryPlan, parameters: PlanParameters): { plan: QueryPlan; parameters: PlanParameters } | undefined {
  const uses = JSON.stringify({ filters: plan.nodes.map((n) => n.filters), aggregate: plan.aggregate ?? null, sort: plan.sort, select: plan.select, built: (plan.calculate ?? []).map((c) => c.recipe) });
  const unused = (plan.calculate ?? []).filter((c) => !uses.includes(c.id));
  if (unused.length === 0) return undefined;
  const nodes = plan.nodes.map((n) => ({ ...n, filters: [...n.filters] }));
  const values: Record<string, PlanParameters[string]> = { ...parameters };
  let next = Math.max(0, ...Object.keys(parameters).map((k) => Number(/^p(\d+)$/.exec(k)?.[1] ?? 0))) + 1;
  for (const c of unused) {
    if (c.recipe.kind !== 'compare') return undefined;
    const at = nodes.map((n, j) => (n.objectTypeId === c.objectTypeId ? j : -1)).filter((j) => j >= 0);
    if (at.length !== 1) return undefined;
    const param = `p${next++}`;
    values[param] = true;
    nodes[at[0]!]!.filters.push({ property: c.id, op: 'eq', value: { param } } as QueryPlan['nodes'][number]['filters'][number]);
  }
  return { plan: { ...plan, nodes }, parameters: values as PlanParameters };
}

export function translate(output: Exclude<ModelOutput, { outcome: 'reply' } | { outcome: 'edit' } | { outcome: 'document' }>, access: ReaderAccess, chosen?: Chosen, wording?: string): Translated {
  if (output.outcome === 'intent') return translateIntent(output.intent, access, chosen);
  if (output.outcome === 'run_pipeline') return { pipelineRun: { name: output.pipeline } };
  if (output.outcome === 'compute') return { compute: { needs: output.needs } };
  if (output.outcome === 'analysis') return translateChain(output.steps, access, chosen);
  if (output.outcome === 'schedule') {
    const translated = translateSchedule(output.schedule);
    return 'code' in translated ? { refusal: translated } : { schedule: translated };
  }
  if (output.outcome === 'unanswerable') {
    const reasons: Record<(typeof UNANSWERABLE)[number], string> = {
      outside_vocabulary: 'the question asks about something that is not in the ontology available to you',
      needs_values: 'the question needs values the system is never told; ask it with the names of what you mean',
      cross_system_ordering: 'which happened first across two systems is not determined: each system keeps its own clock (spec 27.11)',
      not_a_question: 'that is not a question about your data',
    };
    // What may be asked about instead, by name (the UI walkthrough: "whats in my gmail", with only Gmail's Labels applied,
    // was refused with nothing to say what Silo could answer).
    const names = [...access.types.values()].map((t) => t.type.pluralName ?? t.type.displayName);
    // ENG-823: a question naming records Silo holds is never told to connect them: it is asked more simply.
    const holds = wording !== undefined && namedIn(wording, access).length > 0;
    const remedy = output.reason !== 'outside_vocabulary' ? undefined : names.length === 0 ? undefined
      : holds ? 'Silo holds the records this question names but could not put all of it into one question: ask about one condition at a time, or name the records and what to count, total or list'
        : `Silo can answer about ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}. To ask about anything else, connect the system that holds it and turn it into object types`;
    return { refusal: refuse(`compile.${output.reason}`, reasons[output.reason], remedy === undefined ? {} : { remedy }) };
  }
  if (output.outcome === 'clarification') {
    const options: { id: string; name: string }[] = [];
    if (output.about === 'object_type') {
      for (const name of output.options) {
        const t = typeByName(access, name);
        if (t !== undefined && !options.some((o) => o.id === t.type.id)) options.push({ id: t.type.id, name: t.type.displayName });
      }
    } else {
      for (const t of access.types.values()) {
        for (const name of output.options) {
          const p = propertyByName(t, name);
          if (p !== undefined && !options.some((o) => o.id === p.property.identityId)) options.push({ id: p.property.identityId, name: `${t.type.displayName} ${p.property.displayName}` });
        }
      }
    }
    if (options.length < 2) return { refusal: refuse('compile.could_not_compile', 'the question could not be compiled into a plan') };
    return { clarification: { about: output.about, question: 'Which did you mean?', options: options.slice(0, 20) } };
  }

  const m = named(listed(rooted(alternatives(asComparisons(withHoppedNodes(output.plan, access), access)))), access, wording);
  const parameters: PlanParameters = {};
  let next = 1;
  const param = (value: z.infer<typeof literal> | z.infer<typeof literal>[]) => {
    const name = `p${next}`;
    next += 1;
    parameters[name] = value;
    return { param: name };
  };

  const nodes: TypeAccess[] = [];
  // The root may be an interface (21.9), standing alone: its properties are its shared properties.
  const iface = m.nodes.length === 1 && typeByName(access, m.nodes[0]!.objectType) === undefined
    ? interfaceRoots(access).find((i) => i.type.type.apiName === m.nodes[0]!.objectType)?.type : undefined;
  if (iface !== undefined) {
    if ((m.hops ?? []).length > 0 || m.nodes[0]!.period !== undefined || m.asOf !== undefined || m.history !== undefined) {
      return { refusal: refuse('compile.interface_plan', `a question over ${iface.type.displayName} reads its shared properties only: no links, period, as-of or history`, { element: { kind: 'interface', id: iface.type.id, name: iface.type.apiName } }) };
    }
    nodes.push(iface);
  }
  for (const n of iface === undefined ? m.nodes : []) {
    const t = typeByName(access, n.objectType);
    if (t === undefined) return { refusal: refuse('compile.object_type_unknown', `there is no object type called ${n.objectType.slice(0, 100)} available to you`, { element: { kind: 'object_type', name: n.objectType.slice(0, 200) } }) };
    nodes.push(t);
  }
  // D381: values the root's text holds, read by Silo's AI: named in the plan like the root's own properties.
  const extract: PlanExtract[] = [];
  if ((m.extract ?? []).length > 0) {
    if (iface !== undefined) return { refusal: refuse('compile.interface_plan', 'values are read from one type\'s text, not across an interface', { element: { kind: 'interface', id: iface.type.id } }) };
    const root = nodes[0]!;
    // Put first, so the plan's own use of the name means the value read, even where the type has a property of that name.
    const read = new Map<string, PropertyAccess>();
    for (const x of m.extract!) {
      const from: string[] = [];
      for (const name of x.from) {
        const input = propertyByName(root, name);
        if (input === undefined) return { refusal: refuse('compile.property_unknown', `${root.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } }) };
        from.push(input.property.identityId);
      }
      // Kept under another name where the type has one like it, so the answer's columns never meet.
      const apiName = propertyByName(root, x.name) === undefined ? x.name : `${x.name.slice(0, 53)}_from_text`;
      const id = uuidv5(root.type.id, `extract:${apiName}:${x.find}`);
      extract.push({ id, apiName, displayName: x.label.trim(), dataType: x.type, from, find: x.find.trim() });
      read.set(id, {
        property: {
          identityId: id, apiName: x.name, displayName: x.label.trim(), description: null, dataType: x.type, typeParams: {}, nullable: true, isMatchKey: false,
          sharedPropertyId: null, computedFunctionVersionId: null, status: 'active', mappings: [],
        },
        effect: 'allow',
      });
    }
    nodes[0] = { ...root, properties: new Map([...read, ...root.properties]) };
  }
  // ENG-776: values worked out from each object's own properties for this question (days late, overdue, a difference),
  // checked as the planner checks a person's own calculation, then named in the plan like the type's own properties.
  const calculate: PlanCalculation[] = [];
  const readers = access;
  for (const c of calculationOrder(m.calculate ?? [])) {
    if (iface !== undefined) return { refusal: refuse('compile.interface_plan', 'a value is worked out on one type, not across an interface', { element: { kind: 'interface', id: iface.type.id } }) };
    const at = calculationNode(m, c, nodes);
    const t = nodes[at];
    if (t === undefined) return { refusal: refuse('compile.plan_invalid', 'a calculation names a node the plan does not have', { element: { kind: 'plan' } }) };
    // ENG-828: an input on the record a link reaches from this node's: that node's property, read through the link between them.
    const linkTo = (other: number | undefined): string | undefined | Refusal => {
      if (other === undefined || other === at) return undefined;
      const hop = (m.hops ?? []).find((h) => (h.from === at && h.to === other) || (h.from === other && h.to === at));
      const there = nodes[other];
      const link = hop === undefined || there === undefined ? undefined
        : [...readers.links.values()].find((l) => l.link.apiName === hop.link && l.link.fromTypeId !== l.link.toTypeId
          && ((l.link.fromTypeId === t.type.id && l.link.toTypeId === there.type.id) || (l.link.toTypeId === t.type.id && l.link.fromTypeId === there.type.id)));
      return link?.link.id ?? refuse('compile.calculation_incomplete', `${c.label} reads node ${other}, which is not hopped to directly from node ${at} along a link between them`, { element: { kind: 'plan' } });
    };
    const viaOf = { b: linkTo(c.b_node), from: c.kind === 'days_between' ? linkTo(c.from_node) : undefined, to: c.kind === 'days_between' ? linkTo(c.to_node) : undefined };
    for (const v of Object.values(viaOf)) if (typeof v === 'object') return { refusal: v };
    const nodeOf = (key: 'b' | 'from' | 'to') => (typeof viaOf[key] === 'string' ? nodes[key === 'b' ? c.b_node! : key === 'from' ? c.from_node! : c.to_node!]! : t);
    const idOn = (key: 'b' | 'from' | 'to', name: string | undefined): string | Refusal => {
      if (typeof viaOf[key] !== 'string' || name === undefined) return id(name);
      const there = nodeOf(key);
      return propertyByName(there, name)?.property.identityId
        ?? refuse('compile.property_unknown', `${there.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } });
    };
    const id = (name: string | undefined): string | Refusal => {
      if (name === undefined) {
        // ENG-783: said in the terms of its own output, so the model writes it again whole.
        const given = (['a', 'b', 'from', 'to', 'number'] as const).filter((k) => c[k] !== undefined).join(', ') || 'none';
        const shape = c.kind === 'arithmetic' || c.kind === 'compare' ? 'both properties, as a and b (b may be a number instead), and the op'
          : c.kind === 'days_between' ? 'both dates, as from and to' : c.kind === 'days_since' ? 'the date, as from' : 'the date, as to';
        return refuse('compile.calculation_incomplete', `${c.label} (${c.kind}) needs ${shape}; it gave ${given}`, { element: { kind: 'plan' } });
      }
      return propertyByName(t, name)?.property.identityId
        ?? refuse('compile.property_unknown', `${t.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } });
    };
    let recipe: CalculationRecipe | Refusal;
    const second = (): { b: string } | { number: number } | Refusal => {
      // ENG-783: the second property as the model sometimes names it (under to or from), for a comparison or a sum.
      const other = c.b ?? (c.to !== undefined && c.to !== c.a ? c.to : c.from !== undefined && c.from !== c.a ? c.from : undefined);
      if (other !== undefined) {
        const b = idOn('b', other);
        return typeof b === 'string' ? { b, ...(typeof viaOf.b === 'string' ? { bVia: viaOf.b } : {}) } : b;
      }
      if (c.number !== undefined) return { number: c.number };
      return refuse('compile.calculation_incomplete', `${c.label} needs another property or a number`, { element: { kind: 'plan' } });
    };
    if (c.kind === 'days_between') {
      const from = idOn('from', c.from); const to = idOn('to', c.to);
      recipe = typeof from !== 'string' ? from : typeof to !== 'string' ? to : {
        kind: 'days_between', from, to,
        ...(typeof viaOf.from === 'string' ? { fromVia: viaOf.from } : {}), ...(typeof viaOf.to === 'string' ? { toVia: viaOf.to } : {}),
      };
    } else if (c.kind === 'days_since') {
      const from = id(c.from);
      recipe = typeof from !== 'string' ? from : { kind: 'days_since', from };
    } else if (c.kind === 'days_until') {
      const to = id(c.to);
      recipe = typeof to !== 'string' ? to : { kind: 'days_until', to };
    } else {
      const a = id(c.a ?? (c.b !== undefined ? c.from : undefined)); const rest = second();
      const ops: readonly string[] = c.kind === 'arithmetic' ? ARITHMETIC_OPS : COMPARE_OPS;
      recipe = typeof a !== 'string' ? a : 'code' in rest ? rest as Refusal
        : c.op === undefined || !ops.includes(c.op) ? refuse('compile.calculation_incomplete', `${c.label} needs one of ${ops.join(', ')}`, { element: { kind: 'plan' } })
          : { kind: c.kind, op: c.op, a, ...rest } as CalculationRecipe;
    }
    if (!('kind' in recipe)) return { refusal: recipe };
    const planned: PlanCalculation = {
      id: uuidv5(t.type.id, `calculate:${c.name}:${JSON.stringify(recipe)}`), objectTypeId: t.type.id, apiName: c.name, displayName: c.label.trim(), recipe,
      origin: 'question',
    };
    const laid = calculationAccess(t, planned, undefined, linkedFrom(readers, t.type.id));
    if ('code' in laid) return { refusal: laid };
    calculate.push(planned);
    // Named on every node of its type, first, so the plan's own use of the name means the value worked out.
    for (const [j, n] of nodes.entries()) {
      if (n.type.id === t.type.id) nodes[j] = { ...n, properties: new Map([[planned.id, { ...laid, property: { ...laid.property, apiName: c.name } }], ...n.properties]) };
    }
  }
  const prop = (node: number, name: string): PropertyAccess | Refusal => {
    const t = nodes[node];
    if (t === undefined) return refuse('compile.plan_invalid', 'the plan names a node it does not have', { element: { kind: 'plan' } });
    return propertyByName(t, name)
      ?? refuse('compile.property_unknown', `${t.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } });
  };
  const isRefusal = (v: unknown): v is Refusal => typeof v === 'object' && v !== null && 'code' in v && 'reason' in v;

  const planNodes: QueryPlanInput['nodes'] = [];
  for (const [i, n] of m.nodes.entries()) {
    const conditions = conditionsOn(nodes[i]!, n, chosen, param);
    if (!('filters' in conditions)) return conditions;
    // ENG-837: where its systems disagree, by the properties named; one a single system holds cannot be disagreed about.
    const disagree: string[] = [];
    for (const name of n.disagree ?? []) {
      const p = prop(i, name);
      if (isRefusal(p)) return { refusal: p };
      if (new Set(p.property.mappings.map((x) => x.connectionId)).size < 2) {
        return { refusal: refuse('compile.disagree_single_source', `${p.property.displayName} is held by one system, so its systems cannot disagree about it: name a property more than one system holds`, { element: { kind: 'property', name: name.slice(0, 200) } }) };
      }
      if (!disagree.includes(p.property.identityId)) disagree.push(p.property.identityId);
    }
    // ENG-849: what repeating records share, by the properties named.
    let repeated: { by: string[]; atLeast: number; across?: string } | undefined;
    if (n.repeated !== undefined) {
      const by: string[] = [];
      for (const name of n.repeated.by) {
        const p = prop(i, name);
        if (isRefusal(p)) return { refusal: p };
        if (!by.includes(p.property.identityId)) by.push(p.property.identityId);
      }
      const across = n.repeated.across === undefined ? undefined : prop(i, n.repeated.across);
      if (across !== undefined && isRefusal(across)) return { refusal: across };
      repeated = { by, atLeast: n.repeated.atLeast ?? 2, ...(across === undefined ? {} : { across: across.property.identityId }) };
    }
    planNodes.push({
      ...(disagree.length === 0 ? {} : { disagree }),
      ...(repeated === undefined ? {} : { repeated }),
      ...(iface === undefined ? { objectTypeId: nodes[i]!.type.id } : { interfaceId: iface.type.id }), filters: conditions.filters,
      ...(conditions.period === undefined ? {} : { period: conditions.period }), ...(n.required === true && i > 0 ? { required: true } : {}), ...(n.excluded === true && i > 0 ? { excluded: true } : {}),
      // ENG-847: an alternative may be "none of these" (excluded), never required.
      ...(n.anyOf !== undefined && i > 0 && n.required !== true ? { anyOf: n.anyOf } : {}),
    });
  }

  const hops: QueryPlanInput['hops'] = [];
  for (const h of m.hops ?? []) {
    const from = nodes[h.from];
    const to = nodes[h.to];
    if (from === undefined || to === undefined) return { refusal: refuse('compile.plan_invalid', 'the plan joins a node it does not have', { element: { kind: 'plan' } }) };
    const link = [...access.links.values()].find((l) => l.link.apiName === h.link
      && ((l.link.fromTypeId === from.type.id && l.link.toTypeId === to.type.id) || (l.link.fromTypeId === to.type.id && l.link.toTypeId === from.type.id)));
    if (link === undefined) return { refusal: refuse('compile.link_type_unknown', `there is no link called ${h.link.slice(0, 100)} between ${from.type.displayName} and ${to.type.displayName} available to you`, { element: { kind: 'link_type', name: h.link.slice(0, 200) } }) };
    let route = h.route === undefined ? undefined : routeNamed(link, h.route);
    if (h.route !== undefined && route === undefined) return { refusal: refuse('compile.route_unknown', `${link.link.apiName} has no route called ${h.route.slice(0, 50)}`, { element: { kind: 'route', name: h.route.slice(0, 200) } }) };
    route ??= (chosen?.about === 'route' ? link.routes.find((r) => r.id === chosen.elementId) : undefined)
      ?? (link.routes.length === 1 ? link.routes[0] : link.routes.find((r) => r.id === link.link.defaultRouteId));
    if (route === undefined) {
      return {
        clarification: {
          about: 'route', question: `${link.link.forwardName} can be followed more than one way. Which route did you mean?`,
          options: link.routes.map((r) => ({ id: r.id, name: `${link.link.apiName} ${routeName(r.position)}` })),
        },
      };
    }
    // D424: conditions on the link's own properties, each a property the link holds on this route, its value a plan value.
    const where: NonNullable<QueryPlanInput['hops']>[number]['where'] = [];
    for (const f of h.where ?? []) {
      const own = (link.link.properties ?? []).find((p) => p.apiName === f.property);
      if (own === undefined || !own.mappings.some((x) => x.routeId === route.id)) {
        return { refusal: refuse('compile.link_property_unknown', `${link.link.apiName} has no property of its own called ${f.property.slice(0, 100)}${own === undefined ? '' : ' on this route'}`, {
          element: { kind: 'link_type', id: link.link.id, name: link.link.apiName },
        }) };
      }
      if ((f.op === 'is_null' || f.op === 'is_not_null') !== (f.value === undefined)) {
        return { refusal: refuse('compile.plan_invalid', 'a null check has no value; every other comparison has one', { element: { kind: 'link_type', id: link.link.id, name: link.link.apiName } }) };
      }
      where.push({ linkProperty: own.id, op: f.op, ...(f.value === undefined ? {} : { value: param(f.value) }) });
    }
    // ENG-783: a link from a type to itself is followed the way the model said (by its forward or reverse name).
    // Named by its forward or reverse name instead ("route": "has sites"), that is the way.
    const selfLink = link.link.fromTypeId === link.link.toTypeId;
    const said = (h.route ?? '').trim().toLowerCase();
    const along = h.along ?? (said === '' ? undefined : said === link.link.forwardName.toLowerCase() ? 'forward' as const
      : said === link.link.reverseName.toLowerCase() ? 'reverse' as const : undefined);
    hops.push({ from: h.from, to: h.to, linkTypeId: link.link.id, routeId: route.id, ...(where.length === 0 ? {} : { where }),
      ...(selfLink && along !== undefined ? { along } : {}) });
  }

  const select = [];
  for (const s of m.select ?? []) {
    const p = prop(s.node, s.property);
    if (isRefusal(p)) return { refusal: p };
    select.push({ node: s.node, property: p.property.identityId });
  }
  let aggregate: QueryPlanInput['aggregate'];
  if (m.aggregate !== undefined && m.aggregate !== null) {
    const groupBy = [];
    for (const g of m.aggregate.groupBy ?? []) {
      const p = prop(g.node, g.property);
      if (isRefusal(p)) return { refusal: p };
      const dated = p.property.dataType === 'date' || p.property.dataType === 'timestamp';
      // D417: "each month" grouped by a date without its month counted each day apart; the asker's words give the unit.
      const bucket = dated ? g.bucket ?? (wording === undefined ? undefined : bucketIn(wording)) : undefined;
      groupBy.push({ node: g.node, property: p.property.identityId, ...(bucket === undefined ? {} : { bucket }) });
    }
    const measures = [];
    for (const ms of m.aggregate.measures ?? []) {
      let property: string | undefined;
      if (ms.property !== undefined) {
        const p = prop(ms.node, ms.property);
        if (isRefusal(p)) return { refusal: p };
        property = p.property.identityId;
      }
      // D415: a measure's condition, on its own node, each value a parameter.
      let where: PlanFilter[] | undefined;
      if (ms.where !== undefined && ms.where.length > 0) {
        const t = nodes[ms.node];
        if (t === undefined) return { refusal: refuse('compile.plan_invalid', 'the plan measures a node it does not have', { element: { kind: 'plan' } }) };
        const conditions = conditionsOn(t, { filters: ms.where }, chosen, param);
        if (!('filters' in conditions)) return conditions;
        where = conditions.filters;
      }
      measures.push({ fn: ms.fn, node: ms.node, as: ms.as, ...(property === undefined ? {} : { property }), ...(where === undefined ? {} : { where }) });
    }
    const shares: { as: string; of: string; per: string; name?: string }[] = (m.aggregate.shares ?? []).map((sh) => ({ as: sh.as, of: sh.of, per: sh.per, ...(sh.name === undefined ? {} : { name: sh.name }) }));
    // D423: each metric named, expanded as the organisation defined it: its measure, or a share's part and whole.
    for (const named of m.aggregate.metrics ?? []) {
      const metric = metricsOf(access).find((x) => x.apiName === named.metric);
      if (metric === undefined) return { refusal: refuse('compile.metric_unknown', `there is no metric ${named.metric}: use one of the metrics the vocabulary lists`, { element: { kind: 'plan' } }) };
      const t = nodes[named.node];
      if (t === undefined || t.type.id !== metric.objectTypeId) {
        const about = access.types.get(metric.objectTypeId)?.type.apiName ?? 'another type';
        return { refusal: refuse('compile.metric_node', `the metric ${metric.apiName} is about ${about}: name it on a node of that type`, { element: { kind: 'plan' } }) };
      }
      const conditionsOf = (cs: MetricView['where']): PlanFilter[] => cs.map((c) => ({
        property: c.propertyIdentityId, op: c.op as PlanFilter['op'], ...(c.value === undefined ? {} : { value: param(c.value as never) }),
      }) as PlanFilter);
      const alias = (suffix: string) => `${metric.apiName.slice(0, 62 - suffix.length)}${suffix}`;
      if (metric.measure === 'share') {
        const whole = conditionsOf(metric.where);
        measures.push({ fn: 'count' as const, node: named.node, as: alias('_part'), where: conditionsOf([...metric.where, ...metric.share]) });
        measures.push({ fn: 'count' as const, node: named.node, as: alias('_whole'), ...(whole.length === 0 ? {} : { where: whole }) });
        shares.push({ as: metric.apiName, of: alias('_part'), per: alias('_whole'), name: metric.displayName.slice(0, 100) });
      } else {
        const where = conditionsOf(metric.where);
        measures.push({
          fn: metric.measure as Exclude<MetricView['measure'], 'share'>, node: named.node, as: metric.apiName,
          ...(metric.propertyIdentityId === null ? {} : { property: metric.propertyIdentityId }), ...(where.length === 0 ? {} : { where }),
        });
      }
    }
    if (measures.length === 0) return { refusal: refuse('compile.plan_invalid', 'the plan aggregates with no measure and no metric', { element: { kind: 'plan' } }) };
    // ENG-783: a condition on a group's measure, with a number (a plan value) or a property it groups by.
    const having: NonNullable<NonNullable<QueryPlanInput['aggregate']>['having']> = [];
    for (const h of m.aggregate.having ?? []) {
      if (!measures.some((x) => x.as === h.measure)) {
        return { refusal: refuse('compile.plan_invalid', `a condition names ${h.measure.slice(0, 63)}, which is not one of the plan's measures`, { element: { kind: 'plan' } }) };
      }
      if (h.property !== undefined) {
        const p = prop(0, h.property);
        if (isRefusal(p)) return { refusal: p };
        if (!groupBy.some((g) => g.property === p.property.identityId)) groupBy.push({ node: 0, property: p.property.identityId });
        having.push({ measure: h.measure, op: h.op, key: p.property.identityId });
      } else if (h.value !== undefined) {
        having.push({ measure: h.measure, op: h.op, value: param(h.value) });
      } else {
        return { refusal: refuse('compile.plan_invalid', `the condition on ${h.measure.slice(0, 63)} compares with nothing: give a number or a property grouped by`, { element: { kind: 'plan' } }) };
      }
    }
    aggregate = { groupBy, measures, shares, ...(having.length === 0 ? {} : { having }) };
  }
  const sort = [];
  for (const s of m.sort ?? []) {
    if (s.property !== undefined) {
      const p = prop(0, s.property);
      if (isRefusal(p)) return { refusal: p };
      sort.push({ property: p.property.identityId, direction: s.direction });
    } else if (s.measure !== undefined) {
      sort.push({ measure: s.measure, direction: s.direction });
    }
  }

  // Counted once by what names one thing: the root's properties, or values read from its text.
  const distinct: string[] = [];
  for (const name of m.once ?? []) {
    const p = prop(0, name);
    if (isRefusal(p)) return { refusal: p };
    if (!distinct.includes(p.property.identityId)) distinct.push(p.property.identityId);
  }

  // As of a moment (69.6) or over a period (69.16): the moment, or a between's ends, are parameters, never in the plan.
  const asOf = m.asOf === undefined ? undefined : { at: param(m.asOf.at), asWritten: m.asOf.asWritten.trim() || 'then' };
  const history = m.history === undefined ? undefined : {
    asWritten: m.history.asWritten.trim() || 'the period',
    expression: m.history.expression.kind === 'between'
      ? { kind: 'between' as const, from: param(m.history.expression.from), to: param(m.history.expression.to) } : m.history.expression,
  };
  const parsed = queryPlan.safeParse({
    schemaVersion: PLAN_SCHEMA_VERSION, ontologyVersionId: access.manifest.version.id, nodes: planNodes, hops, select,
    ...(aggregate === undefined ? {} : { aggregate }), sort, ...(m.limit === undefined ? {} : { limit: m.limit }),
    ...(asOf === undefined ? {} : { asOf }), ...(history === undefined ? {} : { history }), extract, distinct,
    ...(calculate.length === 0 ? {} : { calculate }),
  });
  if (!parsed.success) {
    // Where it does not hold together, by path and rule (structure only), so the model may be told (D386).
    const where = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'the plan'}: ${i.message}`.slice(0, 160)).join('; ');
    return { refusal: refuse('compile.plan_invalid', `the question compiled to a plan that does not hold together (${where}), and it is refused rather than repaired`, { element: { kind: 'plan' } }) };
  }
  return { plan: parsed.data, parameters };
}

type Param = (value: z.infer<typeof literal> | z.infer<typeof literal>[]) => { param: string };

/**
 * A node's or step's filters and period on its type, by name: each property one the reader may see,
 * each value a parameter; a period on a declared time field, the type's default, the one chosen,
 * or a clarification among several.
 */
function conditionsOn(t: TypeAccess, n: { filters?: z.infer<typeof modelFilter>[] | undefined; period?: z.infer<typeof modelPeriod> | undefined }, chosen: Chosen | undefined, param: Param)
  : { filters: PlanFilter[]; period?: PlanPeriod | undefined } | { refusal: Refusal } | { clarification: Clarification } {
  const unknown = (name: string) => refuse('compile.property_unknown', `${t.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } });
  const filters: PlanFilter[] = [];
  for (const f of n.filters ?? []) {
    const p = propertyByName(t, f.property);
    if (p === undefined) return { refusal: unknown(f.property) };
    const needsValue = f.op !== 'is_null' && f.op !== 'is_not_null';
    if (needsValue && f.value === undefined) return { refusal: refuse('compile.filter_value_missing', `a filter on ${p.property.apiName} has no value`, { element: { kind: 'property', id: p.property.identityId, name: p.property.apiName } }) };
    filters.push({ property: p.property.identityId, op: f.op, ...(needsValue ? { value: param(f.value!) } : {}) });
  }
  if (n.period === undefined) return { filters };
  const visibleTimes = t.type.timeFields.filter((f) => t.properties.has(f.propertyIdentityId));
  let fieldId: string | undefined;
  if (n.period.property !== undefined) {
    const p = propertyByName(t, n.period.property);
    if (p === undefined) return { refusal: unknown(n.period.property) };
    if (!visibleTimes.some((f) => f.propertyIdentityId === p.property.identityId)) {
      return { refusal: refuse('compile.period_field', `${p.property.apiName} is not a declared time field of ${t.type.displayName}`, { element: { kind: 'time_field', id: p.property.identityId, name: p.property.apiName } }) };
    }
    fieldId = p.property.identityId;
  } else {
    const fallback = (chosen?.about === 'time_field' ? visibleTimes.find((f) => f.propertyIdentityId === chosen.elementId) : undefined)
      ?? visibleTimes.find((f) => f.isDefault) ?? (visibleTimes.length === 1 ? visibleTimes[0] : undefined);
    if (fallback === undefined && visibleTimes.length > 1) {
      return {
        clarification: {
          about: 'time_field', question: `${t.type.displayName} has several dates. Which one should the period apply to?`,
          options: visibleTimes.map((f) => ({ id: f.propertyIdentityId, name: t.properties.get(f.propertyIdentityId)!.property.displayName })),
        },
      };
    }
    if (fallback === undefined) {
      return { refusal: refuse('compile.no_time_field', `${t.type.displayName} declares no time field a period could apply to`, { element: { kind: 'object_type', id: t.type.id, name: t.type.apiName } }) };
    }
    fieldId = fallback.propertyIdentityId;
  }
  const e = n.period.expression;
  return {
    filters,
    period: {
      property: fieldId, asWritten: n.period.asWritten.trim() || 'the period',
      expression: e.kind === 'between' ? { kind: 'between', from: param(e.from), to: param(e.to) } : e,
    },
  };
}

/**
 * A chain in names to typed steps over ids (37.8), with referential truth as for a plan: each step's
 * names on the type of the set it reads, each link one from that type, an input an earlier step (a
 * set, except select, which reads a group). Values become the chain's parameters; compile then
 * plans every step and refuses the chain at the first step that cannot run.
 */
function translateChain(steps: readonly ModelStep[], access: ReaderAccess, chosen?: Chosen): Translated {
  const parameters: PlanParameters = {};
  let next = 1;
  const param: Param = (value) => {
    const name = `p${next}`;
    next += 1;
    parameters[name] = value;
    return { param: name };
  };
  /** The type of each step that makes a set. */
  const typeAt = new Map<number, TypeAccess>();
  const out: AnalysisStepInput[] = [];
  for (const [i, step] of steps.entries()) {
    const position = i + 1;
    const fail = (code: string, reason: string, extra: Partial<Refusal> = {}): Translated => ({ refusal: refuse(code, `step ${position}: ${reason}`, extra) });
    const setAt = (p: number): TypeAccess | string => {
      if (p >= position) return `it reads step ${p}; a step reads earlier steps only`;
      return typeAt.get(p) ?? `it needs a set of objects, and step ${p} makes a result, which only select turns back into a set`;
    };
    const propertyOf = (t: TypeAccess, name: string): PropertyAccess | Translated => propertyByName(t, name)
      ?? fail('compile.property_unknown', `${t.type.displayName} has no property called ${name.slice(0, 100)}`, { element: { kind: 'property', name: name.slice(0, 200) } });
    const isTranslated = (v: unknown): v is Translated => typeof v === 'object' && v !== null && ('refusal' in v || 'clarification' in v);
    const measuresOn = (t: TypeAccess, measures: readonly z.infer<typeof modelMeasure>[]) => {
      const kept: { fn: (typeof MEASURE_FUNCTIONS)[number]; property?: string; as: string }[] = [];
      for (const m of measures) {
        if (m.property === undefined) {
          if (m.fn !== 'count') return fail('compile.measure_property', `${m.fn} needs a property to measure`);
          kept.push({ fn: m.fn, as: m.as });
          continue;
        }
        const p = propertyOf(t, m.property);
        if (isTranslated(p)) return p;
        kept.push({ fn: m.fn, property: p.property.identityId, as: m.as });
      }
      return kept;
    };
    const keysOn = (t: TypeAccess, keys: readonly z.infer<typeof modelKey>[]) => {
      const kept: { property: string; bucket?: (typeof CALENDAR_UNITS)[number] }[] = [];
      for (const k of keys) {
        const p = propertyOf(t, k.property);
        if (isTranslated(p)) return p;
        kept.push({ property: p.property.identityId, ...(k.bucket === undefined ? {} : { bucket: k.bucket }) });
      }
      return kept;
    };

    switch (step.operation) {
      case 'filter': {
        if ((step.objectType === undefined) === (step.input === undefined)) return fail('compile.step_source', 'a filter makes a fresh set of a type or narrows an earlier set: one of them');
        let t: TypeAccess | string | undefined;
        if (step.objectType !== undefined) {
          t = typeByName(access, step.objectType);
          if (t === undefined) return fail('compile.object_type_unknown', `there is no object type called ${step.objectType.slice(0, 100)} available to you`, { element: { kind: 'object_type', name: step.objectType.slice(0, 200) } });
        } else {
          t = setAt(step.input!);
        }
        if (typeof t === 'string') return fail('compile.step_input', t);
        const c = conditionsOn(t, step, chosen, param);
        if (!('filters' in c)) return c;
        out.push({
          operation: 'filter', ...(step.objectType !== undefined ? { base: { objectTypeId: t.type.id } } : { input: step.input! }), filters: c.filters,
          ...(c.period === undefined ? {} : { period: c.period }),
        });
        typeAt.set(position, t);
        break;
      }
      case 'traverse': {
        const from = setAt(step.input);
        if (typeof from === 'string') return fail('compile.step_input', from);
        const link = [...access.links.values()].find((l) => l.link.apiName === step.link && (l.link.fromTypeId === from.type.id || l.link.toTypeId === from.type.id));
        if (link === undefined) return fail('compile.link_type_unknown', `there is no link called ${step.link.slice(0, 100)} from ${from.type.displayName} available to you`, { element: { kind: 'link_type', name: step.link.slice(0, 200) } });
        const targetId = link.link.fromTypeId === from.type.id ? link.link.toTypeId : link.link.fromTypeId;
        const target = access.types.get(targetId);
        if (target === undefined) return fail('compile.link_type_unknown', `${link.link.apiName} leads to objects not available to you`, { element: { kind: 'link_type', id: link.link.id, name: link.link.apiName } });
        let route = step.route === undefined ? undefined : routeNamed(link, step.route);
        if (step.route !== undefined && route === undefined) return fail('compile.route_unknown', `${link.link.apiName} has no route called ${step.route.slice(0, 50)}`, { element: { kind: 'route', name: step.route.slice(0, 200) } });
        route ??= (chosen?.about === 'route' ? link.routes.find((r) => r.id === chosen.elementId) : undefined)
          ?? (link.routes.length === 1 ? link.routes[0] : link.routes.find((r) => r.id === link.link.defaultRouteId));
        if (route === undefined) {
          return {
            clarification: {
              about: 'route', question: `${link.link.forwardName} can be followed more than one way. Which route did you mean?`,
              options: link.routes.map((r) => ({ id: r.id, name: `${link.link.apiName} ${routeName(r.position)}` })),
            },
          };
        }
        const c = conditionsOn(target, step, chosen, param);
        if (!('filters' in c)) return c;
        out.push({ operation: 'traverse', input: step.input, linkTypeId: link.link.id, routeId: route.id, filters: c.filters, ...(c.period === undefined ? {} : { period: c.period }) });
        typeAt.set(position, target);
        break;
      }
      case 'derive': {
        const from = setAt(step.input);
        if (typeof from === 'string') return fail('compile.step_input', from);
        const properties: string[] = [];
        for (const name of step.properties) {
          const p = propertyOf(from, name);
          if (isTranslated(p)) return p;
          properties.push(p.property.identityId);
        }
        out.push({ operation: 'derive', input: step.input, properties });
        typeAt.set(position, from);
        break;
      }
      case 'group': case 'time_series': case 'pivot': {
        const from = setAt(step.input);
        if (typeof from === 'string') return fail('compile.step_input', from);
        if (step.operation === 'group') {
          const groupBy = keysOn(from, step.groupBy ?? []);
          if (isTranslated(groupBy)) return groupBy;
          const measures = measuresOn(from, step.measures);
          if (isTranslated(measures)) return measures;
          out.push({ operation: 'group', input: step.input, groupBy, measures });
        } else if (step.operation === 'time_series') {
          const p = propertyOf(from, step.property);
          if (isTranslated(p)) return p;
          const measures = measuresOn(from, step.measures);
          if (isTranslated(measures)) return measures;
          out.push({ operation: 'time_series', input: step.input, property: p.property.identityId, unit: step.unit, measures });
        } else {
          const rows = propertyOf(from, step.rows);
          if (isTranslated(rows)) return rows;
          const columns = propertyOf(from, step.columns);
          if (isTranslated(columns)) return columns;
          const measure = measuresOn(from, [step.measure]);
          if (isTranslated(measure)) return measure;
          out.push({ operation: 'pivot', input: step.input, rows: rows.property.identityId, columns: columns.property.identityId, measure: measure[0]! });
        }
        break;
      }
      case 'compare': {
        const [a, b] = step.inputs as [number, number];
        const left = setAt(a);
        if (typeof left === 'string') return fail('compile.step_input', left);
        const right = setAt(b);
        if (typeof right === 'string') return fail('compile.step_input', right);
        if (left.type.id !== right.type.id) return fail('compile.compare_types', `steps ${a} and ${b} are sets of different types; a comparison measures one type on both sides`);
        const groupBy = keysOn(left, step.groupBy ?? []);
        if (isTranslated(groupBy)) return groupBy;
        const measures = measuresOn(left, step.measures);
        if (isTranslated(measures)) return measures;
        out.push({ operation: 'compare', inputs: [a, b], groupBy, measures });
        break;
      }
      case 'select': {
        if (step.input >= position) return fail('compile.step_input', `it reads step ${step.input}; a step reads earlier steps only`);
        const grouped = out[step.input - 1]!;
        if (grouped.operation !== 'group' && grouped.operation !== 'time_series' && grouped.operation !== 'pivot') {
          return fail('compile.select_source', `select takes the objects behind a group of a group, time series or pivot step, and step ${step.input} is a ${grouped.operation.replace('_', ' ')}`);
        }
        const t = typeAt.get(grouped.input)!;
        const key: { property: string; value: { param: string } | null; to?: { param: string } }[] = [];
        for (const k of step.key) {
          const p = propertyOf(t, k.property);
          if (isTranslated(p)) return p;
          key.push({ property: p.property.identityId, value: k.value === null ? null : param(k.value), ...(k.to === undefined ? {} : { to: param(k.to) }) });
        }
        out.push({ operation: 'select', input: step.input, key });
        typeAt.set(position, t);
        break;
      }
    }
  }
  return { chain: { steps: out, parameters } };
}

/** A stored plan in names, with its placeholders, for an Ask thread's later turn (spec 26.4). */
export function planInNames(plan: QueryPlan, access: ReaderAccess): string | undefined {
  // An interface node is named by its interface, its properties by their shared properties (21.9).
  const typeName = (n: QueryPlan['nodes'][number]) => (n.objectTypeId !== undefined ? access.types.get(n.objectTypeId)?.type.apiName
    : access.interfaces.has(n.interfaceId!) ? access.manifest.interfaces.find((i) => i.id === n.interfaceId)?.apiName : undefined);
  const propName = (node: number, id: string) => {
    const n = plan.nodes[node];
    if (n?.interfaceId !== undefined) return access.manifest.sharedProperties.find((s) => s.id === id)?.apiName;
    return access.types.get(n?.objectTypeId ?? '')?.properties.get(id)?.property.apiName;
  };
  const nodes = plan.nodes.map((n, i) => ({
    objectType: typeName(n),
    filters: n.filters.map((f) => ({ property: propName(i, f.property), op: f.op })),
    ...(n.period ? { period: { property: propName(i, n.period.property), asWritten: n.period.asWritten, expression: n.period.expression.kind } } : {}),
  }));
  if (nodes.some((n) => n.objectType === undefined)) return undefined;
  return JSON.stringify({
    nodes, select: plan.select.map((s) => propName(s.node, s.property)), hops: plan.hops.length,
    ...(plan.asOf === undefined ? {} : { asOf: { asWritten: plan.asOf.asWritten } }),
    ...(plan.history === undefined ? {} : { history: { asWritten: plan.history.asWritten, expression: plan.history.expression.kind } }),
  }).slice(0, 20_000);
}

/**
 * An intent in names to one over ids (42.9), with referential truth as for a plan: every name
 * in the reader's vocabulary, every property one they may see in clear and that is stored,
 * not computed. The records an update or delete changes become a plan that finds them.
 */
function translateIntent(intent: z.infer<typeof modelIntentSchema>, access: ReaderAccess, chosen?: Chosen): Translated {
  const type = typeByName(access, intent.objectType);
  if (type === undefined) return { refusal: refuse('compile.unknown_object_type', `${intent.objectType} is not an object type available to you`) };
  const writable = (name: string): PropertyAccess | Refusal => {
    const p = propertyByName(type, name);
    if (p === undefined) return refuse('compile.unknown_property', `${name} is not a property of ${type.type.displayName} available to you`);
    if (p.computed !== undefined) return refuse('compile.property_computed', `${p.property.displayName} is computed and cannot be changed`);
    if (p.effect !== 'allow') return refuse('compile.property_not_writable', `${p.property.displayName} is not shown to you in clear, so you cannot change it`);
    return p;
  };
  const set: TranslatedIntent['set'] = [];
  for (const s of intent.set ?? []) {
    const p = writable(s.property);
    if ('code' in p) return { refusal: p };
    if (set.some((x) => x.identityId === p.property.identityId)) return { refusal: refuse('compile.property_twice', `${p.property.displayName} is set twice`) };
    set.push({ identityId: p.property.identityId, apiName: p.property.apiName, value: s.value });
  }
  const clear: TranslatedIntent['clear'] = [];
  for (const name of intent.clear ?? []) {
    const p = writable(name);
    if ('code' in p) return { refusal: p };
    if (set.some((x) => x.identityId === p.property.identityId)) return { refusal: refuse('compile.property_twice', `${p.property.displayName} is either set or cleared`) };
    clear.push({ identityId: p.property.identityId, apiName: p.property.apiName });
  }
  const changes = set.length + clear.length;
  if (intent.operation === 'update' && changes === 0) return { refusal: refuse('compile.intent_empty', 'say what the change sets or clears') };
  if (intent.operation === 'create' && (set.length === 0 || clear.length > 0)) return { refusal: refuse('compile.intent_empty', 'say what the new record holds') };
  if (intent.operation === 'delete' && changes > 0) return { refusal: refuse('compile.intent_invalid', 'a delete changes no property') };
  if (intent.operation === 'create') return { intent: { objectTypeId: type.type.id, operation: 'create', set, clear, targets: null } };
  if ((intent.filters ?? []).length === 0) return { refusal: refuse('compile.intent_unbounded', 'say which records the change is to', { remedy: 'name the records, for example by a property\'s value' }) };

  // The records, as a plan over their title (or first) property: the person sees which, and the Action form is pre-filled with them.
  const shown = type.properties.get(type.type.titlePropertyIdentityId) ?? [...type.properties.values()][0];
  if (shown === undefined) return { refusal: refuse('compile.unknown_property', `no property of ${type.type.displayName} is available to you`) };
  const found = translate({
    outcome: 'plan', plan: { nodes: [{ objectType: type.type.apiName, filters: intent.filters }], select: [{ node: 0, property: shown.property.apiName }] },
  }, access, chosen);
  if (!('plan' in found)) return found;
  return { intent: { objectTypeId: type.type.id, operation: intent.operation, set, clear, targets: found } };
}
