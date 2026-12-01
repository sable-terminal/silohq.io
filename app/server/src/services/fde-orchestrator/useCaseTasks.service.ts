// The AI FDE's use-case work (D325; see contracts/fde-orchestrator/useCase.contract.ts): three
// tasks the orchestrator runs as the engagement's Application principal, within its budgets and
// limits, whatever stage it is in.
//
// - compile_use_case: the description and the ontology's names (structure only, as the principal
//   sees it; never a record value) to the model, which breaks the use case into building blocks,
//   names what the data lacks, and writes the questions only the business can answer. Every name
//   the plan uses is checked against the ontology: one it does not have is a gap, never assumed.
//   The questions are put to the person who described it (who may pass each to someone who knows);
//   with any required question open, nothing more happens until it is answered.
// - build_use_case: the plan and every answer to the model, which drafts the pipelines and the
//   figures a person would know. Each draft's inputs are resolved by name, its document validated
//   and run (a preview as the principal, nothing kept); what fails goes back to the model once
//   with why, and what fails again is reported, not proposed. Each figure is computed by the
//   pipeline itself plus one measuring step, and put to a person: "is this right?" (a draft with
//   no figure asks about its row count). Nothing is proposed until they answer.
// - present_use_case: once every figure is confirmed, each verified pipeline is run again and
//   proposed (use_case_pipeline), its evidence the answers and confirmations by reference and its
//   preview's counts; accepting it saves the pipeline as the person who accepts it.
//
// A figure said to be wrong puts the use case back to ready: building again sends the model what
// the person said, so the next draft follows it.

import { z } from 'zod';
import { charge } from '../../contracts/metering/charge.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { ANSWER_KINDS, BUILDING_BLOCKS, useCasePlan } from '../../contracts/fde-orchestrator/useCase.contract.ts';
import { pipelineDocument, pipelineStep, previewPipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import type { CallOptions } from '../../infra/serviceClient.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { FdeUseCase, FdeUseCaseQuestion } from '../../models/fde/index.model.ts';
import { fdeUseCaseQuestionRepo, fdeUseCaseRepo } from '../../repos/fde/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { asPrincipal, recordEvent } from './deps.service.ts';
import type { Evidence, NewProposal } from './proposals.service.ts';
import { markingsOf, TaskFailure, type ModelUse, type RoleContext, type TaskOutcome } from './roles.service.ts';

export const USE_CASE_TASKS: ReadonlySet<string> = new Set(['compile_use_case', 'build_use_case', 'present_use_case']);
export const isUseCaseTask = (kind: string): boolean => USE_CASE_TASKS.has(kind);

type Manifest = Awaited<ReturnType<typeof readManifest>>;
type Plan = z.infer<typeof useCasePlan>;
type Document = z.infer<typeof pipelineDocument>;

/** One verified (or failed) piece, as the use case's build holds it. */
export interface Piece {
  name: string; purpose: string; kind: 'pipeline'; status: 'verified' | 'failed'; rows: number | null; failure: string | null;
  proposalId: string | null; document: Document | null; objectTypeIds: string[];
}

const as = (r: Pick<RoleContext, 'e' | 'principal' | 'correlationId'>, extra: Partial<CallOptions> = {}): CallOptions =>
  ({ request: asPrincipal(r.e.organisationId, r.principal), correlationId: r.correlationId, ...extra });

const tx = <T>(r: Pick<RoleContext, 'deps' | 'e'>, work: (db: Queryable) => Promise<T>) =>
  inTransaction(r.deps.databases.pool('control'), { organisationId: r.e.organisationId }, work);

const useCaseOf = async (r: RoleContext): Promise<FdeUseCase> => {
  const id = String((r.task.inputRefs as Record<string, unknown>)['useCaseId']);
  const u = await tx(r, (db) => fdeUseCaseRepo.findById(db, id));
  if (u === undefined) throw new TaskFailure('not_found', 'plan', 'the use case is gone');
  return u;
};

async function readManifest(r: RoleContext) {
  return r.deps.services.call(getManifest, { query: {} }, as(r));
}

/** The ontology's names as the principal sees them: structure only (62.1). */
function vocabularyOf(manifest: Manifest) {
  const nameOf = new Map(manifest.objectTypes.map((t) => [t.id, t.apiName]));
  return {
    objectTypes: manifest.objectTypes.slice(0, 500).map((t) => ({
      name: t.apiName, ...(t.description ? { description: t.description.slice(0, 2000) } : {}),
      properties: t.properties.slice(0, 500).map((p) => ({ name: p.apiName, type: p.dataType, ...(p.description ? { description: p.description.slice(0, 2000) } : {}) })),
    })),
    linkTypes: manifest.linkTypes.filter((l) => nameOf.has(l.fromTypeId) && nameOf.has(l.toTypeId)).slice(0, 1000)
      .map((l) => ({ name: l.apiName, from: nameOf.get(l.fromTypeId)!, to: nameOf.get(l.toTypeId)! })),
  };
}

/**
 * The output schema with its defaults and examples taken out: the gateway refuses a keyword that
 * carries sample values (they could carry a record value). Defaults still apply when the answer is
 * parsed with the schema itself.
 */
function withoutSamples<T>(spec: T): T {
  const strip = (v: unknown): unknown => (Array.isArray(v) ? v.map(strip)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'default' && k !== 'examples').map(([k, x]) => [k, strip(x)])) : v);
  return strip(spec) as T;
}

/** The model's answer, validated and metered against the engagement (52.6). */
async function ask<S extends z.ZodType>(r: RoleContext, input: {
  instructions: string; question: string; documentation: { title: string; text: string }[]; manifest: Manifest; name: string; schema: S;
}): Promise<{ output: z.output<S>; modelUse: ModelUse }> {
  const result = await r.deps.services.call(callModel, {
    body: {
      role: 'fde', instructions: input.instructions, question: input.question,
      vocabulary: { ...vocabularyOf(input.manifest), documentation: input.documentation },
      output: withoutSamples(outputSpec(input.name, input.schema)), engagementId: r.e.id, taskId: r.task.id,
    },
  }, as(r));
  let output: z.output<S>;
  try {
    output = parseOutput(input.schema, result.output);
  } catch {
    // A draft failing validation is retried within the attempt limit, never repaired (49.6).
    throw new TaskFailure('schema', 'validate', 'the model\'s answer did not match its schema');
  }
  try {
    await r.deps.services.call(charge, { body: { operation: 'advanced_compile', correlationId: result.callId, engagementId: r.e.id } },
      as(r, { idempotencyKey: `fde.${r.task.id}.${result.callId}` }));
  } catch (error) {
    if (((error as { code?: string }).code ?? '').startsWith('metering.')) throw new TaskFailure('limit', 'charge', 'the engagement\'s budget refused the charge');
    throw error;
  }
  return { output, modelUse: { callId: result.callId, route: result.route, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens } };
}

const sumUse = (a: ModelUse | undefined, b: ModelUse): ModelUse => (a === undefined ? b
  : { callId: b.callId, route: b.route, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens });

// ----------------------------------------------------------------------------- compile

const BLOCKS = [
  'pipeline: read object types (the properties needed) and transform them step by step.',
  'join and aggregate: combine object types on keys; group and measure (count, count distinct, sum, average, minimum, maximum).',
  'series: spread a date range over days, weeks, months, quarters or years (a horizon, a calendar).',
  'window: ranks, previous and next values, running and moving totals, in an order within groups.',
  'as_of_join: each row joined to another input\'s latest row at or before its time.',
  'traverse: follow parent-to-child links to every level (a bill of materials exploded, or where a part is used).',
  'what_if: the same pipeline over the changes staged in a scenario branch.',
  'optimise: choose values for decisions so constraints hold and an objective is best (scheduling, allocation, staggering, quantities).',
  'code: a TypeScript or Python function over the rows, for what no other block expresses.',
  'extract: Silo\'s AI reads values from text (an email\'s body, a note, a description) into typed columns: an amount, a date, an order number, a name.',
  'version_match: versions compared as versions and matched against ranges (advisories against deployed software).',
  'action, cron and app: what people then do with the result (Actions staged for approval, a scheduled watch, an app).',
];

const COMPILE_INSTRUCTIONS = [
  'You are Silo\'s AI forward-deployed engineer. A person has described a use case in their own words (the question).',
  'Break it into Silo\'s building blocks, never a feature for one scenario:',
  ...BLOCKS.map((b) => `- ${b}`),
  'Use only the object types, properties and links in the vocabulary. In each block\'s uses, name what it reads as type, type.property, or the link\'s name.',
  'Where the data does not hold what the use case needs, say so in gaps: what is missing and why it matters.',
  'Never assume a business rule, a formula, a threshold, a period or who decides: ask. Each question is for a person who knows the business;',
  'its purpose says what the answer decides in what is built; make it as easy to answer as it can be (a choice, a number or yes or no where you can).',
  'Ask only what the names cannot tell you, and nothing about any record\'s values. At most twenty questions; mark a question not required only when a sensible default exists, and say the default in its purpose.',
].join('\n');

const PLAN_OUTPUT = z.object({
  summary: z.string().min(1).max(1000),
  blocks: z.array(z.object({ block: z.enum(BUILDING_BLOCKS), purpose: z.string().min(1).max(500), uses: z.array(z.string().min(1).max(200)).max(30) })).max(30),
  gaps: z.array(z.object({ what: z.string().min(1).max(300), why: z.string().min(1).max(500) })).max(30),
  questions: z.array(z.object({
    question: z.string().min(1).max(1000), purpose: z.string().min(1).max(1000), answerKind: z.enum(ANSWER_KINDS),
    options: z.array(z.string().min(1).max(200)).max(20), required: z.boolean(),
  })).max(20),
});

/** Every name a plan uses, checked: a type, a type's property, or a link the principal can see. */
export function checkPlan(plan: z.infer<typeof PLAN_OUTPUT>, manifest: Pick<Manifest, 'objectTypes' | 'linkTypes'>): Plan {
  const types = new Map(manifest.objectTypes.map((t) => [t.apiName, new Set(t.properties.map((p) => p.apiName))]));
  const links = new Set(manifest.linkTypes.map((l) => l.apiName));
  const unknown = new Set<string>();
  const known = (name: string): boolean => {
    const [type, property, ...rest] = name.split('.');
    if (rest.length > 0) return false;
    if (property === undefined) return types.has(type!) || links.has(type!);
    return types.get(type!)?.has(property) ?? false;
  };
  const blocks = plan.blocks.map((b) => ({ ...b, uses: b.uses.filter((u) => (known(u) ? true : (unknown.add(u), false))) }));
  const gaps = [...plan.gaps, ...[...unknown].map((u) => ({ what: u, why: 'the plan named it, but the ontology does not have it (or it is not visible to the AI FDE)' }))];
  return { summary: plan.summary, blocks, gaps };
}

async function compileUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'compiling') return { proposals: [] };
  const manifest = await readManifest(r);
  const { output, modelUse } = await ask(r, {
    instructions: COMPILE_INSTRUCTIONS, question: u.description.slice(0, 2000), documentation: [], manifest, name: 'use_case_plan', schema: PLAN_OUTPUT,
  });
  const plan = checkPlan(output, manifest);
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'compiling') return;
    let ordinal = await fdeUseCaseQuestionRepo.nextOrdinal(db, u.id);
    for (const q of output.questions) {
      // A choice needs its options; one without becomes free text.
      const kind = q.answerKind === 'choice' && q.options.length < 2 ? 'text' : q.answerKind;
      await fdeUseCaseQuestionRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ordinal: ordinal++, phase: 'before_build', askedOf: u.requestedBy,
        question: q.question, purpose: q.purpose, answerKind: kind, options: (kind === 'choice' ? q.options : []) as never, figure: null, required: q.required,
      });
    }
    const waiting = output.questions.some((q) => q.required);
    await fdeUseCaseRepo.update(db, u.id, { plan: plan as never, status: waiting ? 'asking' : 'ready' });
    if (output.questions.length > 0) {
      await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_use_case_question_asked', engagementId: r.e.id,
        actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id }, detail: { questions: output.questions.length, phase: 'before_build' } });
    }
  });
  return { proposals: [], modelUse };
}

// ----------------------------------------------------------------------------- build

const BUILD_INSTRUCTIONS = [
  'Build the pipelines that deliver the use case (the first documentation entry), from its plan and the people\'s answers (the other entries).',
  'Each pipeline reads one to five inputs: each an object type by name, with the properties it needs by name; an input\'s id is lower snake case.',
  'Columns are the property names; a joined input\'s columns are prefixed with its id and an underscore.',
  'Steps are Silo\'s pipeline steps exactly as the schema gives them. Conditions and expressions are CEL over the columns, with sum, avg, min and max over lists',
  'and version_compare, version_in, version_max and version_min (version, range, scheme). A code step\'s source defines main(rows) and returns rows.',
  'An extract step names the text columns Silo\'s AI reads (from) and each value it reads (as, a type, and find: what to read, said plainly, with the',
  'format wanted, such as "the order total in pounds" or "the date the order was placed"). Put it after the filters that keep only the rows it needs.',
  'Follow every answer exactly: where a person said how something is worked out, work it out that way; never invent a rule they did not give.',
  'For each pipeline, name up to five figures a person would recognise (a total, a count, an average, for a period they know), each a measure over the',
  'pipeline\'s output: its function, its column (none for a count) and what it is in the business\'s words. Never invent an object type, property or link.',
].join('\n');

const FIGURE = z.object({
  measure: z.string().min(1).max(300), fn: z.enum(['count', 'sum', 'avg', 'min', 'max']), column: z.string().min(1).max(100).optional(),
});
const DRAFT = z.object({
  name: z.string().min(1).max(200), purpose: z.string().min(1).max(1000),
  inputs: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), objectType: z.string().min(1).max(200), properties: z.array(z.string().min(1).max(200)).min(1).max(50),
    limit: z.int().min(1).max(50_000).optional(),
  })).min(1).max(5),
  steps: z.array(pipelineStep).max(50),
  figures: z.array(FIGURE).max(5),
});
const BUILD_OUTPUT = z.object({ pipelines: z.array(DRAFT).min(1).max(5) });
type Draft = z.infer<typeof DRAFT>;

/** A draft's inputs resolved by name to the types and properties the principal sees; what it names that is not there, said. */
export function resolveDraft(draft: Draft, manifest: Pick<Manifest, 'objectTypes'>): { document: Document; objectTypeIds: string[] } | { failure: string } {
  const inputs = [];
  const objectTypeIds: string[] = [];
  for (const input of draft.inputs) {
    const type = manifest.objectTypes.find((t) => t.apiName === input.objectType);
    if (type === undefined) return { failure: `the input ${input.id} reads ${input.objectType}, which the ontology does not have` };
    const properties = input.properties.map((name) => type.properties.find((p) => p.apiName === name));
    const missing = input.properties.filter((_, i) => properties[i] === undefined);
    if (missing.length > 0) return { failure: `the input ${input.id} reads ${missing.join(', ')}, which ${type.apiName} does not have` };
    objectTypeIds.push(type.id);
    inputs.push({ id: input.id, objectTypeId: type.id, propertyIds: properties.map((p) => p!.identityId), limit: input.limit ?? 10_000 });
  }
  const parsed = pipelineDocument.safeParse({ schemaVersion: '1', inputs, steps: draft.steps });
  if (!parsed.success) return { failure: `the pipeline is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  return { document: parsed.data, objectTypeIds };
}

async function preview(r: RoleContext, document: Document) {
  return r.deps.services.call(previewPipelineDocument, { body: { document } }, as(r));
}

/** A figure: the pipeline's own steps and one measuring step, run; its single value. */
async function figureOf(r: RoleContext, document: Document, figure: z.infer<typeof FIGURE>): Promise<number | string | boolean | null | undefined> {
  const measure = { as: 'figure', fn: figure.fn, ...(figure.fn === 'count' ? {} : { column: figure.column }) };
  if (figure.fn !== 'count' && figure.column === undefined) return undefined;
  const out = await preview(r, { ...document, steps: [...document.steps, { op: 'aggregate', by: [], measures: [measure] }] } as Document);
  if (out.failedStep !== null || out.rows.length !== 1) return undefined;
  return out.rows[0]![0] as number | string | boolean | null;
}

const answerText = (q: FdeUseCaseQuestion): string => (q.answer === null ? '' : typeof q.answer === 'string' ? q.answer : JSON.stringify(q.answer));

async function buildUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'building') return { proposals: [] };
  const manifest = await readManifest(r);
  const questions = await tx(r, (db) => fdeUseCaseQuestionRepo.listForUseCase(db, u.id));
  const plan = u.plan as Plan;
  const documentation = [
    { title: 'The use case', text: u.description },
    { title: 'The plan', text: JSON.stringify({ summary: plan.summary, blocks: plan.blocks, gaps: plan.gaps }).slice(0, 20_000) },
    // Answers are the people's statements; a figure question's own value never goes to the model, only what the person said of it.
    ...questions.filter((q) => q.status === 'answered').slice(0, 90).map((q) => ({
      title: q.phase === 'figure' ? `A person on the figure "${(q.figure as { measure: string }).measure}"` : `Asked: ${q.question}`.slice(0, 200),
      text: q.phase === 'figure' ? (q.answer === true ? 'They confirmed it.' : `They said it is wrong. In their words: ${answerText(q)}`) : `Answered: ${answerText(q)}`,
    })),
  ];
  let use: ModelUse | undefined;
  const first = await ask(r, { instructions: BUILD_INSTRUCTIONS, question: 'Build the pipelines for this use case.', documentation, manifest, name: 'use_case_build', schema: BUILD_OUTPUT });
  use = sumUse(use, first.modelUse);
  let drafts = first.output.pipelines;
  let checked = await Promise.all(drafts.map((d) => verify(r, d, manifest)));
  if (checked.some((c) => c.status === 'failed')) {
    // Once, the drafts back to the model with why each failed (51.1: what still fails is reported, not proposed).
    const why = checked.map((c, i) => `${drafts[i]!.name}: ${c.status === 'failed' ? c.failure : 'ran'}`).join('\n');
    const again = await ask(r, {
      instructions: `${BUILD_INSTRUCTIONS}\nSome pipelines you drafted failed when run (the last documentation entry says how). Return every pipeline again, corrected.`,
      question: 'Correct the pipelines that failed.', documentation: [...documentation, { title: 'What failed', text: why.slice(0, 20_000) }],
      manifest, name: 'use_case_build', schema: BUILD_OUTPUT,
    });
    use = sumUse(use, again.modelUse);
    drafts = again.output.pipelines;
    checked = await Promise.all(drafts.map((d) => verify(r, d, manifest)));
  }
  const pieces: Piece[] = checked.map((c, i) => ({
    name: drafts[i]!.name, purpose: drafts[i]!.purpose, kind: 'pipeline', status: c.status, rows: c.rows, failure: c.failure,
    proposalId: null, document: c.document, objectTypeIds: c.objectTypeIds,
  }));
  // Each figure computed by the pipeline itself, for a person to confirm.
  const figures: { piece: Piece; measure: string; value: number | string | boolean | null }[] = [];
  for (const [i, piece] of pieces.entries()) {
    if (piece.status !== 'verified') continue;
    const asked = [];
    for (const f of drafts[i]!.figures) {
      const value = await figureOf(r, piece.document!, f);
      if (value !== undefined) asked.push({ piece, measure: f.measure, value });
    }
    figures.push(...(asked.length > 0 ? asked : [{ piece, measure: 'rows it gives', value: piece.rows }]));
  }
  // Each build is a round: only this round's figures decide whether it is presented.
  const round = ((u.build as { round?: number }).round ?? 0) + 1;
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'building') return;
    const verified = pieces.filter((p) => p.status === 'verified');
    if (verified.length === 0) {
      await fdeUseCaseRepo.update(db, u.id, {
        build: { pieces, round } as never, status: 'failed',
        failure: `nothing built could be verified: ${pieces.map((p) => `${p.name}: ${p.failure}`).join('; ')}`.slice(0, 2000),
      });
      return;
    }
    let ordinal = await fdeUseCaseQuestionRepo.nextOrdinal(db, u.id);
    for (const f of figures) {
      await fdeUseCaseQuestionRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ordinal: ordinal++, phase: 'figure', askedOf: u.requestedBy,
        question: `${f.piece.name}: Silo works out ${f.measure} as ${f.value === null ? 'nothing (empty)' : String(f.value)}. Is that right?`,
        purpose: 'Confirming a figure you know is how the pipeline is checked against the business before it is proposed. If it is wrong, say what it should be or how it is worked out.',
        answerKind: 'yes_no', options: [] as never, figure: { pipeline: f.piece.name, measure: f.measure, value: f.value, round } as never, required: true,
      });
    }
    await fdeUseCaseRepo.update(db, u.id, { build: { pieces, round } as never, status: 'confirming' });
    await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_use_case_question_asked', engagementId: r.e.id,
      actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
      detail: { questions: figures.length, phase: 'figure', verified: verified.length, failed: pieces.length - verified.length } });
  });
  return { proposals: [], modelUse: use };
}

async function verify(r: RoleContext, draft: Draft, manifest: Manifest)
  : Promise<{ status: 'verified' | 'failed'; rows: number | null; failure: string | null; document: Document | null; objectTypeIds: string[] }> {
  const resolved = resolveDraft(draft, manifest);
  if ('failure' in resolved) return { status: 'failed', rows: null, failure: resolved.failure, document: null, objectTypeIds: [] };
  let out: Awaited<ReturnType<typeof preview>>;
  try {
    out = await preview(r, resolved.document);
  } catch (error) {
    return { status: 'failed', rows: null, failure: (error as Error).message.slice(0, 500), document: resolved.document, objectTypeIds: resolved.objectTypeIds };
  }
  if (out.failedStep !== null) return { status: 'failed', rows: null, failure: `step ${out.failedStep.step}: ${out.failedStep.message}`.slice(0, 500), document: resolved.document, objectTypeIds: resolved.objectTypeIds };
  const refused = out.inputs.find((i) => i.refused !== null);
  if (refused !== undefined) return { status: 'failed', rows: null, failure: `the input ${refused.id} could not be read: ${refused.refused}`, document: resolved.document, objectTypeIds: resolved.objectTypeIds };
  return { status: 'verified', rows: out.total, failure: null, document: resolved.document, objectTypeIds: resolved.objectTypeIds };
}

// ----------------------------------------------------------------------------- present

async function presentUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'presenting') return { proposals: [] };
  const questions = await tx(r, (db) => fdeUseCaseQuestionRepo.listForUseCase(db, u.id));
  const pieces = ((u.build as { pieces?: Piece[] }).pieces ?? []);
  const proposals: NewProposal[] = [];
  const answered = questions.filter((q) => q.status === 'answered');
  for (const piece of pieces.filter((p) => p.status === 'verified' && p.document !== null)) {
    // Run again: what is proposed is what the data supports now.
    const out = await preview(r, piece.document!);
    if (out.failedStep !== null) continue;
    const round = (u.build as { round?: number }).round;
    const confirmed = answered.filter((q) => q.phase === 'figure' && (q.figure as { pipeline: string; round?: number }).pipeline === piece.name
      && (q.figure as { round?: number }).round === round);
    const evidence: Evidence[] = [
      // The people's answers, by reference: their words stay in the use case, never in the evidence.
      { type: 'organisation_statement', useCaseId: u.id, questionIds: answered.filter((q) => q.phase === 'before_build').map((q) => q.id), figuresConfirmed: confirmed.map((q) => q.id) },
      { type: 'history', rows: out.total, inputs: out.inputs.map((i) => ({ id: i.id, rows: i.rows, truncated: i.truncated })) },
    ];
    proposals.push({
      kind: 'use_case_pipeline',
      payload: { useCaseId: u.id, name: piece.name, purpose: piece.purpose, document: piece.document, pieceName: piece.name },
      evidence, confidence: confirmed.length > 0 ? 0.8 : 0.6, verification: { previewRows: out.total, figuresConfirmed: confirmed.length },
      markings: await markingsOf(r, { objectTypes: piece.objectTypeIds }),
    });
  }
  return { proposals };
}

export const USE_CASE_TASK_RUNNERS: Readonly<Record<string, (r: RoleContext) => Promise<TaskOutcome>>> = {
  compile_use_case: compileUseCase,
  build_use_case: buildUseCase,
  present_use_case: presentUseCase,
};

/** After present_use_case's proposals exist: each piece knows its proposal, and the use case is presented. */
export async function markPresented(db: Queryable, useCaseId: string, proposals: { id: string; payload: unknown }[]): Promise<void> {
  const u = await fdeUseCaseRepo.findForUpdate(db, useCaseId);
  if (u === undefined || u.status !== 'presenting') return;
  if (proposals.length === 0) {
    await fdeUseCaseRepo.update(db, useCaseId, { status: 'failed', failure: 'when it came to be proposed, none of the pipelines ran on the data any more: build it again' });
    return;
  }
  const byName = new Map(proposals.map((p) => [String((p.payload as Record<string, unknown>)['pieceName']), p.id]));
  const pieces = ((u.build as { pieces?: Piece[] }).pieces ?? []).map((p) => ({ ...p, proposalId: byName.get(p.name) ?? p.proposalId }));
  await fdeUseCaseRepo.update(db, useCaseId, { build: { ...(u.build as object), pieces } as never, status: 'presented' });
}

/** A use-case task that stopped for good: its use case says why. */
export async function failUseCase(db: Queryable, useCaseId: string, why: string): Promise<void> {
  const u = await fdeUseCaseRepo.findForUpdate(db, useCaseId);
  if (u === undefined || ['presented', 'abandoned', 'failed'].includes(u.status)) return;
  await fdeUseCaseRepo.update(db, useCaseId, { status: 'failed', failure: why.slice(0, 2000) });
}
