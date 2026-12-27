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
//
// D416: a build also drafts what people then do with it. An app that tracks it (a monitor over a type: its columns,
// a measure; Studio previews it as the Application principal and it is proposed only if it renders with no finding)
// and Actions that fix it (properties set to a value a person gives when they run it, or to one value fixed, a listed
// value exactly as the vocabulary lists it; checked as the Action's own checks would: the property is the type's,
// stored on a system that has earned writes and declares an update; never a delete). An Action the system cannot yet
// write is reported with why, never proposed. With no pipeline to check figures for, what was verified is proposed
// straight away. An app drafted beside an Action carries its button once that Action is accepted.
//
// ENG-626: the requirements contract (requirements.service.ts). A compile also proposes the use case's requirements,
// each with acceptance criteria, for a person to confirm before anything is built. A build names the requirements each
// piece delivers; the platform records what it made for each and how each criterion was decided (its own checks, a
// figure a person confirms, a person saying what was built does it), asking about figures and "does it do this?" in
// one round. Nothing is proposed until the release gate passes: every mandatory requirement verified in this round,
// withdrawn or waived; else the use case is blocked, saying by what.
//
// ENG-627: independent assurance, three more tasks.
// - assure_use_case, as the engagement's Assurance principal (it may only test and record verdicts): the first time,
//   the contract reviewed for depth along ten dimensions, what is missing raised as requirements for the owner to
//   confirm before anything is built; then acceptance tests written from the person's words, their answers and the
//   contract (never the engineering FDE's plan or drafts), each the assurance FDE's own computation of an answer from
//   the records, checked to run before it is kept.
// - verify_use_case, as the Assurance principal, after a build: each test run against what was built (its own answer
//   against the build's figure for the same criterion); a failure classed by cause. A design or implementation failure
//   goes back to the engineering FDE (repair_use_case) for only the failing piece, without the test or its answer, at
//   most twice; the same failure again is a blocker. Then the confirming round, as before.
// - repair_use_case, as the Application principal: the failing pipelines drafted again, under their names, from what
//   failed (the criterion, and the class of failure), checked, their figures worked out again; then verified again.

import { z } from 'zod';
import { versionDefinition, WRITING_PROTOCOLS } from '../../contracts/actions/actionType.contract.ts';
import { manifestSchema } from '../../contracts/connect/manifest.contract.ts';
import { getConnection, listConnections } from '../../contracts/connect-registry/connection.contract.ts';
import { startDerivation } from '../../contracts/ontology/proposal.contract.ts';
import { getManifestVersion } from '../../contracts/connect-registry/connector.contract.ts';
import { charge } from '../../contracts/metering/charge.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import { getManifest, type ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import { replayWatch } from '../../contracts/scheduler/cron.contract.ts';
import { archiveAppTestFixture, createAppTestFixture, previewApp } from '../../contracts/studio/app.contract.ts';
import { appTestStep, type AppTest } from '../../contracts/fde-orchestrator/appTest.contract.ts';
import {
  acceptanceCriterion, ANSWER_KINDS, BUILDING_BLOCKS, DEPTH_DIMENSIONS, REQUIREMENT_KINDS, REQUIREMENT_PRIORITIES, useCasePlan,
} from '../../contracts/fde-orchestrator/useCase.contract.ts';
import { pipelineDocument, pipelineStep, previewPipelineDocument } from '../../contracts/workspace/pipeline.contract.ts';
import { searchBlocks } from '../../contracts/workspace/registry.contract.ts';
import type { CallOptions } from '../../infra/serviceClient.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { FdeAssuranceTest, FdeUseCase, FdeUseCaseQuestion, NewFdeBrowserRun } from '../../models/fde/index.model.ts';
import {
  fdeAssuranceTestRepo, fdeBrowserRunRepo, fdeDepthReviewRepo, fdeRequirementLinkRepo, fdeRequirementRepo, fdeRequirementVersionRepo, fdeUseCaseQuestionRepo,
  fdeUseCaseRepo, fdeVerificationRepo,
} from '../../repos/fde/index.repo.ts';
import { testMemberRepo } from '../../repos/iam/index.repo.ts';
import { objectKey } from '../../infra/objectStorage.infra.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { canonicalJsonBytes } from '../../utils/canonicalJson.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { asPrincipal, recordEvent } from './deps.service.ts';
import type { Evidence, NewProposal } from './proposals.service.ts';
import { markingsOf, PARAMETER_OF, TaskFailure, type ModelUse, type RoleContext, type TaskOutcome, type WritableSource } from './roles.service.ts';
import {
  checkRequirements, computeGate, criteriaOf, currentTests, ensureRequirements, isActive, proposeRequirements, recordBuild, refNumber, refOf, settle,
  type CheckedRequirement,
} from './requirements.service.ts';
import { queueUseCaseTask } from './useCases.service.ts';

export const USE_CASE_TASKS: ReadonlySet<string> = new Set([
  'compile_use_case', 'build_use_case', 'present_use_case', 'propose_use_case_model', 'assure_use_case', 'verify_use_case', 'repair_use_case',
]);
export const isUseCaseTask = (kind: string): boolean => USE_CASE_TASKS.has(kind);

type Manifest = Awaited<ReturnType<typeof readManifest>>;
type Plan = z.infer<typeof useCasePlan>;
type Document = z.infer<typeof pipelineDocument>;

/** One verified (or failed) piece, as the use case's build holds it. */
export interface Piece {
  name: string; purpose: string; kind: 'pipeline' | 'app' | 'action' | 'cron' | 'model'; status: 'verified' | 'failed'; rows: number | null; failure: string | null;
  proposalId: string | null; document: Document | null; objectTypeIds: string[];
  /** An app's or an Action's: what it is, in words; and the model's draft, checked again when it comes to be proposed. */
  summary?: string | null; payload?: Record<string, unknown> | null;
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

/** A listed (enum) property's values: the meanings its code maps give. */
const listedValues = (p: ObjectTypeView['properties'][number]): string[] => (p.dataType !== 'enum' ? []
  : [...new Set(p.mappings.flatMap((m) => Object.values(m.valueMap ?? {})))].filter((v) => v.length > 0 && v.length <= 200).slice(0, 50));

/** The ontology's names as the principal sees them: structure only (62.1). */
function vocabularyOf(manifest: Manifest) {
  const nameOf = new Map(manifest.objectTypes.map((t) => [t.id, t.apiName]));
  return {
    objectTypes: manifest.objectTypes.slice(0, 500).map((t) => ({
      name: t.apiName, ...(t.description ? { description: t.description.slice(0, 2000) } : {}),
      properties: t.properties.slice(0, 500).map((p) => ({
        name: p.apiName, type: p.dataType, ...(p.description ? { description: p.description.slice(0, 2000) } : {}),
        // D409: a listed property's values, the meanings its code maps give (an Action sets one of them).
        ...(() => {
          const values = listedValues(p);
          return values.length === 0 ? {} : { values };
        })(),
      })),
    })),
    linkTypes: manifest.linkTypes.filter((l) => nameOf.has(l.fromTypeId) && nameOf.has(l.toTypeId)).slice(0, 1000)
      .map((l) => ({ name: l.apiName, from: nameOf.get(l.fromTypeId)!, to: nameOf.get(l.toTypeId)! })),
  };
}

/**
 * ENG-622: the organisation's own registered blocks a pipeline can use as a step (each takes tables and gives one): its
 * name, what it is for, what it takes and gives, and its settings, so the AI FDE reuses one rather than writing the same
 * again. A principal without block.use (an engagement started before the Application role held it) finds none.
 */
async function registeredBlocks(r: RoleContext): Promise<{ name: string; purpose: string; takes: string[]; gives: string[]; settings: unknown }[]> {
  let found;
  try {
    found = await r.deps.services.call(searchBlocks, { query: { runnable: 'true' } }, as(r));
  } catch (error) {
    if ((error as { category?: string }).category === 'forbidden') return [];
    throw error;
  }
  const port = (p: { name: string; type: { kind: string; columns?: { name: string }[] | undefined } }) =>
    `${p.name}: a ${p.type.kind}${p.type.kind === 'table' && p.type.columns !== undefined ? ` with columns ${p.type.columns.map((c) => c.name).join(', ')}` : ''}`;
  return found.blocks
    .filter((b) => (b.origin === 'developer' || b.origin === 'fde' || b.origin === 'composite')
      && b.contract.inputs.length > 0 && b.contract.inputs.every((p) => p.type.kind === 'table') && b.contract.outputs.some((p) => p.type.kind === 'table'))
    .slice(0, 50)
    .map((b) => ({ name: b.ref, purpose: b.purpose.slice(0, 500), takes: b.contract.inputs.map(port), gives: b.contract.outputs.map(port), settings: b.contract.params }));
}

const REGISTERED_BLOCKS = 'The organisation\'s registered blocks';
const blocksDocumentation = (blocks: Awaited<ReturnType<typeof registeredBlocks>>) =>
  (blocks.length === 0 ? [] : [{ title: REGISTERED_BLOCKS, text: JSON.stringify(blocks).slice(0, 20_000) }]);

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
  'code: a function over the rows, for what no other block expresses: Python (numpy, SciPy, pandas, scikit-learn, statsmodels, OR-Tools, HiGHS, NetworkX and SimPy to hand), TypeScript, or Rust, C, C++ or Go where speed over many rows matters.',
  'extract: Silo\'s AI reads values from text (an email\'s body, a note, a description) into typed columns: an amount, a date, an order number, a name.',
  'version_match: versions compared as versions and matched against ranges (advisories against deployed software).',
  'action, cron and app: what people then do with the result (Actions staged for approval, a scheduled watch, an app).',
  `block: one of the organisation's registered blocks (the documentation entry "${REGISTERED_BLOCKS}", where there is one), reused wherever one does what is needed rather than built again; name it in uses.`,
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
  'Write the requirements: what the use case must do, one requirement each, in the organisation\'s words. Each has a kind (objective: the outcome wanted;',
  'functional: something it must do; constraint: a limit it must keep; non_functional: how well, how fresh, or who may see it; success_criterion: how the',
  'person will know it worked), a statement, a source (quoted: in the person\'s own words, with quote their exact words from the question; data: found',
  'in the vocabulary; assumed: your assumption, said as one), mandatory or optional (mandatory only for what the use case fails without), a concern',
  '(business; security where it is about who may see or do something, or protecting information; administration where it is about settings, systems',
  'or roles; regulatory where a law, regulation, licence or industry standard the organisation must meet requires it), and one to five acceptance criteria, each decided by build (Silo\'s own checks of what is built: it runs over the records, validates,',
  'replays), figure (a person confirms a figure it computes: prefer this where a number shows it) or person (a person says what was built does it).',
  'Write each criterion so it can be decided. In decidedBy, the numbers (from 1) of your questions whose answers decide it. Always at least one objective.',
].join('\n');

const PLAN_OUTPUT = z.object({
  summary: z.string().min(1).max(1000),
  blocks: z.array(z.object({ block: z.enum(BUILDING_BLOCKS), purpose: z.string().min(1).max(500), uses: z.array(z.string().min(1).max(200)).max(30) })).max(30),
  gaps: z.array(z.object({ what: z.string().min(1).max(300), why: z.string().min(1).max(500) })).max(30),
  questions: z.array(z.object({
    question: z.string().min(1).max(1000), purpose: z.string().min(1).max(1000), answerKind: z.enum(ANSWER_KINDS),
    options: z.array(z.string().min(1).max(200)).max(20), required: z.boolean(),
  })).max(20),
  // ENG-626: optional, as the gateway checks the reply against the schema itself; with none, the person's words are the objective.
  requirements: z.array(z.object({
    kind: z.enum(REQUIREMENT_KINDS), statement: z.string().min(1).max(2000), source: z.enum(['quoted', 'data', 'assumed']), quote: z.string().max(2000).optional(),
    priority: z.enum(REQUIREMENT_PRIORITIES), concern: z.enum(['business', 'security', 'administration', 'regulatory']),
    acceptance: z.array(acceptanceCriterion).max(5), decidedBy: z.array(z.int().min(1).max(20)).max(20).optional(),
  })).max(30).optional(),
});

/** Every name a plan uses, checked: a type, a type's property, a link the principal can see, or (ENG-622) a registered block. */
export function checkPlan(plan: z.infer<typeof PLAN_OUTPUT>, manifest: Pick<Manifest, 'objectTypes' | 'linkTypes'>, registered: ReadonlySet<string> = new Set()): Plan {
  const types = new Map(manifest.objectTypes.map((t) => [t.apiName, new Set(t.properties.map((p) => p.apiName))]));
  const links = new Set(manifest.linkTypes.map((l) => l.apiName));
  const unknown = new Set<string>();
  const known = (name: string): boolean => {
    if (registered.has(name)) return true;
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
  const blocks = await registeredBlocks(r);
  const { output, modelUse } = await ask(r, {
    instructions: COMPILE_INSTRUCTIONS, question: u.description.slice(0, 2000), documentation: blocksDocumentation(blocks), manifest, name: 'use_case_plan', schema: PLAN_OUTPUT,
  });
  const plan = checkPlan(output, manifest, new Set(blocks.map((b) => b.name)));
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'compiling') return;
    let ordinal = await fdeUseCaseQuestionRepo.nextOrdinal(db, u.id);
    const asked: string[] = [];
    for (const q of output.questions) {
      // A choice needs its options; one without becomes free text.
      const kind = q.answerKind === 'choice' && q.options.length < 2 ? 'text' : q.answerKind;
      const made = await fdeUseCaseQuestionRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ordinal: ordinal++, phase: 'before_build', askedOf: u.requestedBy,
        question: q.question, purpose: q.purpose, answerKind: kind, options: (kind === 'choice' ? q.options : []) as never, figure: null, required: q.required,
      });
      asked.push(made.id);
    }
    // ENG-626: the requirements, proposed for the person to confirm: nothing is built until each is confirmed or withdrawn.
    const requirements = checkRequirements(output.requirements ?? [], u.description);
    await proposeRequirements(db, u, r.principal, requirements, asked);
    await fdeUseCaseRepo.update(db, u.id, { plan: plan as never, status: 'asking' });
    await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_requirements_proposed', engagementId: r.e.id,
      actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
      detail: { requirements: requirements.length, mandatory: requirements.filter((x) => x.priority === 'mandatory').length, assumed: requirements.filter((x) => x.source === 'assumed').length } });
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
  `A block step runs one of the organisation's registered blocks (the documentation entry "${REGISTERED_BLOCKS}", where there is one): block is its name, params`,
  'its settings, and inputs names the pipeline input for each table it takes after the first (the table so far goes into its first). Use one wherever it does',
  'what is needed, rather than writing the same again as code; never name a block that is not listed.',
  'and version_compare, version_in, version_max and version_min (version, range, scheme). A code step\'s source defines main(rows) and returns rows.',
  'An extract step names the text columns Silo\'s AI reads (from) and each value it reads (as, a type, and find: what to read, said plainly, with the',
  'format wanted, such as "the order total in pounds" or "the date the order was placed"). Put it after the filters that keep only the rows it needs.',
  'Follow every answer exactly: where a person said how something is worked out, work it out that way; never invent a rule they did not give.',
  'For each pipeline, name up to five figures a person would recognise (a total, a count, an average, for a period they know), each a measure over the',
  'pipeline\'s output: its function, its column (none for a count) and what it is in the business\'s words. Never invent an object type, property or link.',
  'Where the plan has app or action blocks, or the use case asks to track or to fix something, draft those too (pipelines then only where a figure needs working out):',
  '- an app that tracks it: a monitor over one object type (the records to watch), with up to six columns by property name, and optionally a measure',
  '  (a numeric property) its metrics and chart use; where an Action you draft acts on the same type, name that Action so the app carries its button.',
  '- an Action that fixes it, on one object type: each property it sets, either to a value the person gives when they run it (from: person) or to one',
  '  fixed value (from: fixed; for a property with listed values, one of them exactly as the vocabulary lists it); and whether the people concerned are',
  '  told. Name it in lower snake case and say it in a few words (put_on_hold, Put on hold). Never an Action that deletes. Every Action is staged for a',
  '  person to approve and can be undone. Follow the answers: where a person said which value means what, or who decides, use exactly that.',
  'Where the use case needs records a connected system holds that the organisation model does not have yet (the documentation entry "Records not yet in',
  'the organisation model" lists them, by system and by name), draft the object types for them and the links between them: each type from one system\'s',
  'records (its system and record names exactly as listed), its properties each from a field by name, its title one of them; each link from the records',
  'holding a key to the records it names, by a key the system declares (listed as keys). Build nothing else on those types now: once a person accepts them,',
  'the next build can. Never a type for records the model already has.',
  'Where the plan has a cron block, or the use case asks to be told when something happens, draft a Cron that tells people:',
  '- on one object type, the records to watch as conditions on its properties by name (each: equal, not_equal, below, at_most, above or at_least a value;',
  '  for a property with listed values, one of them exactly as the vocabulary lists it; all must hold), how often to look (daily or weekly), and whether to',
  '  tell people whenever any record matches (any) or only when the records that match change (changes). A Cron only tells people: it never changes a record.',
  'The requirements (the documentation entry "The requirements") are what must be delivered. Each pipeline, app, Action and Cron names in implements the',
  'requirements it delivers (REQ-001 and so on); the types and links, in modelImplements. Every mandatory requirement must be delivered by something you',
  'draft. Where a requirement has a figure criterion, give its pipeline a figure that decides it, naming the requirement in checks.',
].join('\n');

const FIGURE = z.object({
  measure: z.string().min(1).max(300), fn: z.enum(['count', 'sum', 'avg', 'min', 'max']), column: z.string().min(1).max(100).optional(),
  /** ENG-626: the requirement whose figure criterion it decides. */
  checks: z.string().max(20).optional(),
});
/** ENG-626: the requirements a piece delivers (REQ-001 …). */
const IMPLEMENTS = z.array(z.string().min(1).max(20)).max(10).optional();
const DRAFT = z.object({
  name: z.string().min(1).max(200), purpose: z.string().min(1).max(1000),
  inputs: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), objectType: z.string().min(1).max(200), properties: z.array(z.string().min(1).max(200)).min(1).max(50),
    limit: z.int().min(1).max(50_000).optional(),
  })).min(1).max(5),
  steps: z.array(pipelineStep).max(50),
  figures: z.array(FIGURE).max(5),
  implements: IMPLEMENTS,
});
const APP = z.object({
  name: z.string().min(1).max(200), purpose: z.string().min(1).max(1000), objectType: z.string().min(1).max(200),
  columns: z.array(z.string().min(1).max(200)).max(6), measure: z.string().min(1).max(200).optional(), action: z.string().min(1).max(63).optional(),
  implements: IMPLEMENTS,
});
const ACTION = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), displayName: z.string().min(1).max(200), purpose: z.string().min(1).max(1000),
  objectType: z.string().min(1).max(200),
  sets: z.array(z.object({
    property: z.string().min(1).max(200), from: z.enum(['person', 'fixed']), value: z.union([z.string().min(1).max(200), z.number(), z.boolean()]).optional(),
  })).min(1).max(10),
  tell: z.boolean(),
  implements: IMPLEMENTS,
});
/** ENG-610: a Cron that tells people when records of a type meet conditions on its properties; it never changes a record. */
const CRON = z.object({
  name: z.string().min(1).max(200), purpose: z.string().min(1).max(1000), objectType: z.string().min(1).max(200),
  when: z.array(z.object({
    property: z.string().min(1).max(200), is: z.enum(['equal', 'not_equal', 'below', 'at_most', 'above', 'at_least']),
    value: z.union([z.string().min(1).max(200), z.number(), z.boolean()]),
  })).min(1).max(5),
  cadence: z.enum(['daily', 'weekly']),
  tell: z.enum(['any', 'changes']),
  implements: IMPLEMENTS,
});
// Each part optional, as the gateway checks the reply against the schema itself (a default is not a schema keyword it keeps).
/** ENG-612: an object type for records a system holds that the model lacks, and a link between types by a key a system declares. */
const MODEL_NAME = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const TYPE = z.object({
  apiName: MODEL_NAME, displayName: z.string().min(1).max(200), pluralName: z.string().min(1).max(200),
  system: z.string().min(1).max(200), records: z.string().min(1).max(200),
  properties: z.array(z.object({ apiName: MODEL_NAME, displayName: z.string().min(1).max(200), field: z.string().min(1).max(200) })).min(1).max(40),
  title: MODEL_NAME,
});
const LINK = z.object({
  apiName: MODEL_NAME, one: MODEL_NAME, many: MODEL_NAME, key: z.string().min(1).max(200),
  forwardName: z.string().min(1).max(100), reverseName: z.string().min(1).max(100),
});
const BUILD_OUTPUT = z.object({
  pipelines: z.array(DRAFT).max(5).optional(),
  apps: z.array(APP).max(3).optional(),
  actions: z.array(ACTION).max(3).optional(),
  crons: z.array(CRON).max(3).optional(),
  types: z.array(TYPE).max(4).optional(),
  links: z.array(LINK).max(6).optional(),
  modelImplements: IMPLEMENTS,
});
type Build = {
  pipelines: z.infer<typeof DRAFT>[]; apps: z.infer<typeof APP>[]; actions: z.infer<typeof ACTION>[]; crons: z.infer<typeof CRON>[];
  types: z.infer<typeof TYPE>[]; links: z.infer<typeof LINK>[]; modelImplements: string[];
};
const whole = (o: z.infer<typeof BUILD_OUTPUT>): Build => ({
  pipelines: o.pipelines ?? [], apps: o.apps ?? [], actions: o.actions ?? [], crons: o.crons ?? [], types: o.types ?? [], links: o.links ?? [],
  modelImplements: o.modelImplements ?? [],
});

/** ENG-626: the requirements each piece names: a pipeline by its place among the drafts, the model by modelImplements, the rest by their drafts. */
function implementsOf(output: Build, pieces: readonly Piece[]): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const [i, p] of pieces.entries()) {
    const named = p.kind === 'pipeline' ? output.pipelines[i]?.implements
      : p.kind === 'model' ? output.modelImplements
        : ((p.payload as { draft?: { implements?: string[] } } | null | undefined)?.draft?.implements);
    out.set(p.name, named ?? []);
  }
  return out;
}

/**
 * The requirements, as the build reads them: each live one, its kind, priority, statement and criteria. ENG-627: a
 * criterion an independent test checks says so, and asks for the figure it is checked against, never what it should be.
 */
async function requirementsDocumentation(r: RoleContext, useCaseId: string): Promise<{ title: string; text: string }> {
  return tx(r, async (db) => {
    const latest = new Map((await fdeRequirementVersionRepo.latestForUseCase(db, useCaseId)).map((v) => [v.requirementId, v]));
    const live = (await fdeRequirementRepo.listForUseCase(db, useCaseId)).filter((x) => isActive(x.status));
    const tested = new Set((await currentTests(db, useCaseId)).map((t) => `${t.requirementId}:${t.criterion}`));
    return { title: 'The requirements', text: JSON.stringify(live.map((x) => {
      const v = latest.get(x.id)!;
      return { ref: refOf(x.ref), kind: x.kind, priority: x.priority, statement: v.statement, acceptance: criteriaOf(v).map((c, i) => `${i + 1}. ${c.criterion} (decided by ${c.check})${
        tested.has(`${x.id}:${i + 1}`) ? `; an independent test checks a figure for this: give the pipeline that delivers it a figure naming checks ${refOf(x.ref)}#${i + 1}` : ''}`) };
    })).slice(0, 20_000) };
  });
}
export type TypeDraft = z.infer<typeof TYPE>;
export type LinkDraft = z.infer<typeof LINK>;
type Draft = z.infer<typeof DRAFT>;
export type AppDraft = z.infer<typeof APP>;
export type ActionDraft = z.infer<typeof ACTION>;
export type CronDraft = z.infer<typeof CRON>;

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

/** ENG-626: a use case made before the contract: its objective proposed for its person to confirm, and it waits for them. */
async function askFirst(r: RoleContext, u: FdeUseCase): Promise<boolean> {
  return tx(r, async (db) => {
    if (await ensureRequirements(db, u, r.principal)) return true;
    await fdeUseCaseRepo.update(db, u.id, { status: 'asking' });
    return false;
  });
}

/** ENG-627: a figure the build worked out, and the requirement criterion it decides (where it decides one). */
export interface BuiltFigure {
  piece: string; measure: string; value: number | string | boolean | null; checks?: string | undefined; requirementId: string | null; criterion: number | null;
}
type RawFigure = Omit<BuiltFigure, 'requirementId' | 'criterion'>;

/** REQ-001, or REQ-001#2 (its second criterion). */
export const parseChecks = (s: string): { ref: number; criterion?: number } | undefined => {
  const m = /^\s*REQ[-\s]?0*(\d{1,3})\s*(?:#\s*(\d{1,2}))?\s*$/i.exec(s);
  return m === null ? undefined : { ref: Number(m[1]), ...(m[2] === undefined ? {} : { criterion: Number(m[2]) }) };
};

/**
 * Each figure tied to the criterion it decides: the one it names (REQ-001#2); else, of the requirement it names or
 * that its pipeline delivers, the first not yet decided that a figure decides or an independent test checks.
 */
async function assignFigures(db: Queryable, u: FdeUseCase, round: number, figures: readonly RawFigure[], already: readonly BuiltFigure[] = []): Promise<BuiltFigure[]> {
  const live = (await fdeRequirementRepo.listForUseCase(db, u.id)).filter((x) => isActive(x.status) && x.status !== 'proposed');
  const latest = new Map((await fdeRequirementVersionRepo.latestForUseCase(db, u.id)).map((v) => [v.requirementId, v]));
  const links = (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.round === round);
  const tested = new Set((await currentTests(db, u.id)).map((t) => `${t.requirementId}:${t.criterion}`));
  const used = new Set(already.filter((f) => f.requirementId !== null).map((f) => `${f.requirementId}:${f.criterion}`));
  const decides = (pieceName: string, checks: string | undefined): { requirementId: string; criterion: number } | null => {
    const named = checks === undefined ? undefined : parseChecks(checks);
    if (named?.criterion !== undefined) {
      const x = live.find((y) => y.ref === named.ref);
      if (x !== undefined && named.criterion <= criteriaOf(latest.get(x.id)!).length && !used.has(`${x.id}:${named.criterion}`)) {
        used.add(`${x.id}:${named.criterion}`);
        return { requirementId: x.id, criterion: named.criterion };
      }
    }
    const candidates = named !== undefined ? live.filter((x) => x.ref === named.ref) : live.filter((x) => links.some((l) => l.requirementId === x.id && l.piece === pieceName));
    for (const x of candidates) {
      const i = criteriaOf(latest.get(x.id)!).findIndex((c, n) => (c.check === 'figure' || tested.has(`${x.id}:${n + 1}`)) && !used.has(`${x.id}:${n + 1}`));
      if (i >= 0) {
        used.add(`${x.id}:${i + 1}`);
        return { requirementId: x.id, criterion: i + 1 };
      }
    }
    return null;
  };
  return figures.map((f) => {
    const decided = decides(f.piece, f.checks);
    return { ...f, requirementId: decided?.requirementId ?? null, criterion: decided?.criterion ?? null };
  });
}

/**
 * The confirming round (ENG-626): each figure put to a person, tied to the criterion it decides; and, for each criterion
 * a person decides, "does what was built do this?", where something was built for it. How many were asked.
 */
async function askConfirming(db: Queryable, u: FdeUseCase, round: number, pieces: readonly Piece[], figures: readonly BuiltFigure[]): Promise<number> {
  const live = (await fdeRequirementRepo.listForUseCase(db, u.id)).filter((x) => isActive(x.status) && x.status !== 'proposed');
  const latest = new Map((await fdeRequirementVersionRepo.latestForUseCase(db, u.id)).map((v) => [v.requirementId, v]));
  const links = (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.round === round);
  const byName = new Map(pieces.map((p) => [p.name, p]));
  let ordinal = await fdeUseCaseQuestionRepo.nextOrdinal(db, u.id);
  let asked = 0;
  for (const f of figures) {
    if (byName.get(f.piece)?.status !== 'verified') continue;
    await fdeUseCaseQuestionRepo.insert(db, {
      id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ordinal: ordinal++, phase: 'figure', askedOf: u.requestedBy,
      question: `${f.piece}: Silo works out ${f.measure} as ${f.value === null ? 'nothing (empty)' : String(f.value)}. Is that right?`.slice(0, 1000),
      purpose: 'Confirming a figure you know is how the pipeline is checked against the business before it is proposed. If it is wrong, say what it should be or how it is worked out.',
      answerKind: 'yes_no', options: [] as never, figure: { pipeline: f.piece, measure: f.measure, value: f.value, round } as never, required: true,
      round, requirementId: f.requirementId, criterion: f.criterion,
    });
    asked++;
  }
  for (const x of live) {
    const made = [...new Set(links.filter((l) => l.requirementId === x.id).map((l) => l.piece!))].map((n) => byName.get(n)).filter((p): p is Piece => p?.status === 'verified');
    if (made.length === 0) continue;
    const v = latest.get(x.id)!;
    const built = made.map((p) => `${p.name}${p.summary ? ` (${p.summary})` : p.kind === 'pipeline' ? ` (a pipeline giving ${p.rows ?? 0} rows)` : ''}`).join('; ');
    for (const [i, c] of criteriaOf(v).entries()) {
      if (c.check !== 'person') continue;
      await fdeUseCaseQuestionRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ordinal: ordinal++, phase: 'acceptance', askedOf: u.requestedBy,
        question: `${refOf(x.ref)}: ${c.criterion} Does what Silo built do this?`.slice(0, 1000),
        purpose: `${v.statement} Built for it: ${built}. If it does not, say what is missing or wrong.`.slice(0, 1000),
        answerKind: 'yes_no', options: [] as never, figure: null, required: true, round, requirementId: x.id, criterion: i + 1,
      });
      asked++;
    }
  }
  return asked;
}

/** After the independent checks: the confirming round, and what the platform found; to the gate if no one is asked. */
async function afterChecks(db: Queryable, r: RoleContext, u: FdeUseCase, round: number, pieces: readonly Piece[], figures: readonly BuiltFigure[]): Promise<void> {
  const asked = await askConfirming(db, u, round, pieces, figures);
  await settle(db, u, round, pieces);
  if (asked === 0) {
    await fdeUseCaseRepo.update(db, u.id, { status: 'presenting' });
    await queueUseCaseTask(db, r.e, u.id, 'present_use_case');
    return;
  }
  await fdeUseCaseRepo.update(db, u.id, { status: 'confirming' });
  const verified = pieces.filter((p) => p.status === 'verified').length;
  await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_use_case_question_asked', engagementId: r.e.id,
    actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
    detail: { questions: asked, phase: 'figure', verified, failed: pieces.length - verified } });
}

/** A pipeline's figures, worked out by the pipeline itself (its row count where it names none). */
async function figuresOf(r: RoleContext, piece: Piece, draft: Draft): Promise<RawFigure[]> {
  const asked: RawFigure[] = [];
  for (const f of draft.figures) {
    const value = await figureOf(r, piece.document!, f);
    if (value !== undefined) asked.push({ piece: piece.name, measure: f.measure, value, checks: f.checks });
  }
  return asked.length > 0 ? asked : [{ piece: piece.name, measure: 'rows it gives', value: piece.rows }];
}

const answerText = (q: FdeUseCaseQuestion): string => (q.answer === null ? '' : typeof q.answer === 'string' ? q.answer : JSON.stringify(q.answer));

async function buildUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'building') return { proposals: [] };
  // ENG-626: a use case made before the contract has its objective put to its person first.
  if (!await askFirst(r, u)) return { proposals: [] };
  const manifest = await readManifest(r);
  const questions = await tx(r, (db) => fdeUseCaseQuestionRepo.listForUseCase(db, u.id));
  const plan = u.plan as Plan;
  const documentation = [
    { title: 'The use case', text: u.description },
    { title: 'The plan', text: JSON.stringify({ summary: plan.summary, blocks: plan.blocks, gaps: plan.gaps }).slice(0, 20_000) },
    await requirementsDocumentation(r, u.id),
    // Answers are the people's statements; a figure question's own value never goes to the model, only what the person said of it.
    ...questions.filter((q) => q.status === 'answered').slice(0, 90).map((q) => ({
      title: q.phase === 'figure' ? `A person on the figure "${(q.figure as { measure: string }).measure}"` : `Asked: ${q.question}`.slice(0, 200),
      text: q.phase === 'figure' ? (q.answer === true ? 'They confirmed it.' : `They said it is wrong. In their words: ${answerText(q)}`) : `Answered: ${answerText(q)}`,
    })),
  ];
  // ENG-612: what connected systems hold that no object type reads, by name and structure only, for the types the use case may need.
  const unmodelled = await unmodelledOf(r, manifest);
  if (unmodelled.length > 0) documentation.push({ title: 'Records not yet in the organisation model', text: JSON.stringify(unmodelled.map(sayUnmodelled)).slice(0, 20_000) });
  // ENG-622: what the organisation has registered, to reuse.
  documentation.push(...blocksDocumentation(await registeredBlocks(r)));
  let use: ModelUse | undefined;
  const first = await ask(r, { instructions: BUILD_INSTRUCTIONS, question: 'Build this use case.', documentation, manifest, name: 'use_case_build', schema: BUILD_OUTPUT });
  use = sumUse(use, first.modelUse);
  let output = whole(first.output);
  let checked = await checkAll(r, output, manifest, unmodelled);
  if (checked.correctable) {
    // Once, the drafts back to the model with why each failed (51.1: what still fails is reported, not proposed).
    // An Action its system cannot yet write is not the model's to correct: it is reported as it is.
    const why = checked.pieces.map((p) => `${p.name}: ${p.status === 'failed' ? p.failure : p.kind === 'pipeline' ? 'ran' : 'checked'}`).join('\n');
    const again = await ask(r, {
      instructions: `${BUILD_INSTRUCTIONS}\nSome of what you drafted failed its checks (the last documentation entry says how). Return everything again, corrected.`,
      question: 'Correct what failed.', documentation: [...documentation, { title: 'What failed', text: why.slice(0, 20_000) }],
      manifest, name: 'use_case_build', schema: BUILD_OUTPUT,
    });
    use = sumUse(use, again.modelUse);
    output = whole(again.output);
    checked = await checkAll(r, output, manifest, unmodelled);
  }
  const pieces = checked.pieces;
  // Each figure computed by the pipeline itself; ENG-627: each pipeline's draft kept with it, for a repair.
  const figures: RawFigure[] = [];
  for (const [i, draft] of output.pipelines.entries()) {
    const piece = pieces[i]!;
    piece.payload = { draft };
    if (piece.status !== 'verified') continue;
    figures.push(...await figuresOf(r, piece, draft));
  }
  // Each build is a round: only this round's figures decide whether it is presented.
  const round = ((u.build as { round?: number }).round ?? 0) + 1;
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'building') return;
    // ENG-626: what was made for each requirement, and each criterion Silo's own checks decide.
    await recordBuild(db, fresh, round, pieces, implementsOf(output, pieces));
    const verified = pieces.filter((p) => p.status === 'verified');
    if (verified.length === 0) {
      await settle(db, fresh, round, pieces);
      await fdeUseCaseRepo.update(db, u.id, {
        build: { pieces, round } as never, status: 'failed',
        failure: (pieces.length === 0 ? 'the build drafted nothing to build'
          : `nothing built could be verified: ${pieces.map((p) => `${p.name}: ${p.failure}`).join('; ')}`).slice(0, 2000),
      });
      return;
    }
    // ENG-627: the independent tests run on what was built before anyone is asked.
    const assigned = await assignFigures(db, fresh, round, figures);
    await fdeUseCaseRepo.update(db, u.id, { build: { pieces, round, figures: assigned, repairs: 0, failures: [] } as never, status: 'verifying' });
    await queueUseCaseTask(db, r.e, u.id, 'verify_use_case', 'assurance');
  });
  return { proposals: [], modelUse: use };
}

// ----------------------------------------------------------------------------- independent assurance (ENG-627)

/** At most this many repairs in a build round; a repeated identical failure is a blocker before then. */
export const MAX_REPAIRS = 2;

const ASSURE_INSTRUCTIONS = [
  'You are Silo\'s assurance engineer, independent of the engineer who builds this use case: you never build anything, and you never see what they build.',
  'From the person\'s own words (the question), their answers, and the requirements they confirmed (the documentation entry "The requirements"), write',
  'acceptance tests. Each test is your own computation of an answer from the records, which what is built must then match: for a requirement\'s criterion',
  'you can test this way, give the requirement (REQ-001), the criterion\'s number, a statement of what it checks in the business\'s words, and the',
  'computation: inputs (object types and the properties needed, by name, as in a pipeline), steps (Silo\'s pipeline steps exactly as the schema gives',
  'them) and a measure (count, sum, avg, min or max, of a column; none for a count) giving one value, with a tolerance where rounding may differ (relative',
  'for a share of the answer). Work it out from what the person said and answered, never from how you imagine it would be built. Only a criterion about',
  'a figure, a count, a total or a set of records can be tested so; leave the rest, which people check. Never test a requirement marked tested.',
];
const DEPTH_INSTRUCTIONS = [
  'Before anything is built, also review the requirements for depth, along each dimension: functional_depth, operational_depth, exception_handling,',
  'integration, data_integrity, user_experience, autonomy, resilience, maintainability and business_value. For each, say whether the requirements are deep',
  'enough there for what the person asked (adequate) and why, in a sentence. Where the use case would fail without something they do not say (what',
  'happens when a record is missing or wrong, or a system is unavailable; who is told; what must never happen), give up to three missing requirements',
  'for that dimension, each with its kind, statement, mandatory or optional, concern and acceptance criteria, as the requirements have them. Never add',
  'what the person would not need.',
];
// ENG-628: where the cell runs a browser, the assurance FDE also writes app tests: an app operated as a person who uses it
// would, by what they see, and one who must not see it refused.
const APP_TEST_INSTRUCTIONS = [
  'This cell can operate an app in a browser as a person would. Where a requirement is met by something a person opens (a list, a dashboard, a',
  'screen: an app), also write app tests for it: who opens it (one of the organisation\'s roles, by name, from the documentation entry "The roles";',
  'never one marked as approving), the steps such a person takes there by what they would see (text on the page; a button by its name; a field by',
  'its label), and what must follow: shown (everything they look for is there) or refused (someone who must not see it is refused). Write a refused',
  'test only where the person said who must not see it. Never guess how the app is laid out: look for what the person said they need to see.',
];
const APP_TEST = z.object({
  requirement: z.string().min(1).max(20), criterion: z.int().min(1).max(10), statement: z.string().min(1).max(1000),
  role: z.string().min(1).max(200), steps: z.array(appTestStep).max(20), expect: z.enum(['shown', 'refused']),
});
/** An app test as kept (fde_assurance_tests.reference, kind app): who operates it, the steps and what must follow. */
export interface AppTestReference { role: { id: string; name: string }; label: string; steps: AppTest['steps']; expect: 'shown' | 'refused' }
/** A role's name as a test identity's label. */
const labelOf = (role: string): string => `${/^[a-z]/.test(role.toLowerCase()) ? '' : 'r_'}${role.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`.slice(0, 40) || 'tester';

const MISSING = z.object({
  kind: z.enum(REQUIREMENT_KINDS), statement: z.string().min(1).max(2000), priority: z.enum(REQUIREMENT_PRIORITIES),
  concern: z.enum(['business', 'security', 'administration', 'regulatory']), acceptance: z.array(acceptanceCriterion).max(5),
});
const TEST = z.object({
  requirement: z.string().min(1).max(20), criterion: z.int().min(1).max(10), statement: z.string().min(1).max(1000),
  inputs: DRAFT.shape.inputs, steps: z.array(pipelineStep).max(30),
  measure: z.object({ fn: z.enum(['count', 'sum', 'avg', 'min', 'max']), column: z.string().min(1).max(100).optional() }),
  tolerance: z.number().min(0).optional(), relative: z.boolean().optional(),
});
// Each part optional, as the gateway checks the reply against the schema itself.
const ASSURE_OUTPUT = z.object({
  depth: z.array(z.object({ dimension: z.enum(DEPTH_DIMENSIONS), adequate: z.boolean(), note: z.string().min(1).max(500), missing: z.array(MISSING).max(3).optional() }))
    .max(10).optional(),
  tests: z.array(TEST).max(30).optional(),
  appTests: z.array(APP_TEST).max(20).optional(),
});

/**
 * The assurance FDE before a build: the contract's depth reviewed once (what is missing raised as requirements for the
 * owner, and nothing built until they are confirmed or withdrawn), and tests written for every requirement that has
 * none for its current words. Then the build.
 */
async function assureUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'assuring') return { proposals: [] };
  if (!await askFirst(r, u)) return { proposals: [] };
  const state = await tx(r, async (db) => ({
    requirements: await fdeRequirementRepo.listForUseCase(db, u.id),
    latest: new Map((await fdeRequirementVersionRepo.latestForUseCase(db, u.id)).map((v) => [v.requirementId, v])),
    tests: await currentTests(db, u.id),
    reviewed: (await fdeDepthReviewRepo.latestFor(db, u.id)) !== undefined,
    questions: await fdeUseCaseQuestionRepo.listForUseCase(db, u.id),
    // ENG-628: who an app test may be run as, where the cell runs a browser.
    roles: r.deps.browser === undefined ? [] : await testMemberRepo.rolesForTests(db),
  }));
  const live = state.requirements.filter((x) => isActive(x.status) && x.status !== 'proposed');
  const tested = new Set(state.tests.map((t) => t.requirementId));
  const untested = live.filter((x) => !tested.has(x.id));
  let use: ModelUse | undefined;
  // Asked again only while a requirement that must be met has no test for its current words (an optional one is
  // tested where it can be, when the model is asked anyway).
  const accepted: { requirementId: string; test: z.infer<typeof TEST>; document: Document }[] = [];
  const acceptedApps: { requirementId: string; test: z.infer<typeof APP_TEST>; reference: AppTestReference }[] = [];
  const browser = r.deps.browser !== undefined && r.deps.appTests !== undefined;
  const dropped: string[] = [];
  let depth: z.infer<typeof ASSURE_OUTPUT>['depth'];
  if (!state.reviewed || untested.some((x) => x.priority === 'mandatory')) {
    const manifest = await readManifest(r);
    const documentation = [
      { title: 'The requirements', text: JSON.stringify(live.map((x) => {
        const v = state.latest.get(x.id)!;
        return { ref: refOf(x.ref), kind: x.kind, priority: x.priority, statement: v.statement, tested: tested.has(x.id),
          acceptance: criteriaOf(v).map((c, i) => `${i + 1}. ${c.criterion}`) };
      })).slice(0, 20_000) },
      // The people's own words: their answers before the build, and what they said of a figure they said is wrong (never
      // the figure itself); never the engineering FDE's plan, drafts or figures.
      ...state.questions.filter((q) => q.status === 'answered' && (q.phase === 'before_build' || (q.phase === 'figure' && q.answer !== true))).slice(0, 60)
        .map((q) => (q.phase === 'figure'
          ? { title: `A person on a figure for "${(q.figure as { measure: string }).measure}"`, text: `They said it is wrong. In their words: ${answerText(q)}` }
          : { title: `Asked: ${q.question}`.slice(0, 200), text: `Answered: ${answerText(q)}` })),
      ...(browser ? [{ title: 'The roles', text: state.roles.map((ro) => `${ro.name}${ro.authorises ? ' (approving: never tested as)' : ''}`).join('\n').slice(0, 4_000) }] : []),
    ];
    const { output, modelUse } = await ask(r, {
      instructions: [...ASSURE_INSTRUCTIONS, ...(state.reviewed ? [] : DEPTH_INSTRUCTIONS), ...(browser ? APP_TEST_INSTRUCTIONS : [])].join('\n'),
      question: u.description.slice(0, 2000), documentation, manifest, name: 'use_case_assurance', schema: ASSURE_OUTPUT,
    });
    use = modelUse;
    depth = output.depth;
    for (const t of output.tests ?? []) {
      const named = refNumber(t.requirement);
      const x = untested.find((y) => y.ref === named);
      const say = (why: string) => dropped.push(`${t.requirement}#${t.criterion}: ${why}`);
      if (x === undefined) { say('not a requirement without a test'); continue; }
      if (t.criterion > criteriaOf(state.latest.get(x.id)!).length) { say('no such criterion'); continue; }
      if (t.measure.fn !== 'count' && t.measure.column === undefined) { say('its measure names no column'); continue; }
      const resolved = resolveDraft({ name: 'test', purpose: 'test', inputs: t.inputs, steps: t.steps, figures: [] }, manifest);
      if ('failure' in resolved) { say(resolved.failure); continue; }
      const measure = { as: 'answer', fn: t.measure.fn, ...(t.measure.fn === 'count' ? {} : { column: t.measure.column }) };
      const parsed = pipelineDocument.safeParse({ ...resolved.document, steps: [...resolved.document.steps, { op: 'aggregate', by: [], measures: [measure] }] });
      if (!parsed.success) { say('its computation is not a valid pipeline'); continue; }
      // A test is kept only if it runs: its own answer, worked out as the Assurance principal.
      const out = await preview(r, parsed.data).catch(() => undefined);
      if (out === undefined || out.failedStep !== null || out.rows.length !== 1) { say('its computation does not run to one value'); continue; }
      accepted.push({ requirementId: x.id, test: t, document: parsed.data });
    }
    // ENG-628: app tests, each as a role a test identity may hold; never one that approves.
    for (const t of browser ? output.appTests ?? [] : []) {
      const say = (why: string) => dropped.push(`${t.requirement}#${t.criterion} (app): ${why}`);
      const x = live.find((y) => y.ref === refNumber(t.requirement));
      if (x === undefined) { say('not a requirement'); continue; }
      if (t.criterion > criteriaOf(state.latest.get(x.id)!).length) { say('no such criterion'); continue; }
      const role = state.roles.find((ro) => ro.name.trim().toLowerCase() === t.role.trim().toLowerCase());
      if (role === undefined) { say(`no role is called "${t.role}"`); continue; }
      if (role.authorises) { say(`${role.name} approves, and a test identity never holds such a role`); continue; }
      acceptedApps.push({ requirementId: x.id, test: t, reference: { role: { id: role.id, name: role.name }, label: labelOf(role.name), steps: t.steps, expect: t.expect } });
    }
  }
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'assuring') return;
    const content = await fdeRequirementVersionRepo.contentVersionsForUseCase(db, u.id);
    for (const a of accepted) {
      await fdeAssuranceTestRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, requirementId: a.requirementId, requirementVersion: content.get(a.requirementId)!,
        criterion: a.test.criterion, kind: 'known_answer', statement: a.test.statement, reference: a.document as never,
        tolerance: String(a.test.tolerance ?? 0), toleranceKind: a.test.relative === true ? 'relative' : 'absolute', authorPrincipal: r.principal,
      });
    }
    for (const a of acceptedApps) {
      await fdeAssuranceTestRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, requirementId: a.requirementId, requirementVersion: content.get(a.requirementId)!,
        criterion: a.test.criterion, kind: 'app', statement: a.test.statement, reference: a.reference as never, authorPrincipal: r.principal,
      });
    }
    let raised: string[] = [];
    if (!state.reviewed) {
      const missing: CheckedRequirement[] = (depth ?? []).filter((d) => !d.adequate).flatMap((d) => d.missing ?? []).slice(0, 10).map((m) => ({
        kind: m.kind, statement: m.statement.trim().slice(0, 2000), source: 'assumed', quote: null, priority: m.priority, concern: m.concern,
        acceptance: m.acceptance.length > 0 ? m.acceptance : [{ criterion: 'A person confirms what is built does this', check: 'person' }], decidedBy: [],
      }));
      raised = (await proposeRequirements(db, fresh, r.principal, missing, [])).map((x) => x.id);
      const said = new Map((depth ?? []).map((d) => [d.dimension, d]));
      await fdeDepthReviewRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, authorPrincipal: r.principal, raised,
        dimensions: DEPTH_DIMENSIONS.map((dimension) => {
          const d = said.get(dimension);
          return d === undefined ? { dimension, adequate: true, note: 'Nothing missing was found here.' } : { dimension, adequate: d.adequate, note: d.note };
        }) as never,
      });
      await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_depth_reviewed', engagementId: r.e.id,
        actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
        detail: { shallow: (depth ?? []).filter((d) => !d.adequate).length, raised: raised.length } });
    }
    await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_assurance_tests_written', engagementId: r.e.id,
      actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
      detail: { written: accepted.length, app_tests: acceptedApps.length, dropped: dropped.length } });
    if (raised.length > 0) {
      // What the review found missing is the owner's to confirm or withdraw before anything is built.
      await fdeUseCaseRepo.update(db, u.id, { status: 'asking' });
      return;
    }
    await fdeUseCaseRepo.update(db, u.id, { status: 'building' });
    await queueUseCaseTask(db, r.e, u.id, 'build_use_case');
  });
  return { proposals: [], modelUse: use };
}

const agrees = (actual: unknown, expected: unknown, tolerance: number, relative: boolean): boolean => {
  const a = typeof actual === 'string' && actual.trim() !== '' ? Number(actual) : actual;
  const e = typeof expected === 'string' && expected.trim() !== '' ? Number(expected) : expected;
  if (typeof a === 'number' && typeof e === 'number' && Number.isFinite(a) && Number.isFinite(e)) {
    return Math.abs(a - e) <= (relative ? tolerance * Math.abs(e) : tolerance) + 1e-9;
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
};

interface Built { pieces: Piece[]; round: number; figures?: BuiltFigure[]; repairs?: number; failures?: string[]; repairing?: Repairing[] }
/** A failure to repair; why, in words, for an app test's (what operating the app showed). */
interface Repairing { requirementId: string; criterion: number; class: 'design' | 'implementation'; piece: string | null; why?: string }

interface AppVerdict {
  testId: string; requirementId: string; criterion: number; cls: string | null; failure: string | null; statement: string; piece: string | null; runId: string | null;
}

/**
 * An app test's failure as the builder is told it: what kind of thing went wrong, never what the test looked for or
 * entered (ENG-627: the builder never sees the test or its answer).
 */
const APP_REPAIR_WORDS: Record<string, string> = {
  not_shown: 'someone who uses it did not find on it what the person said they need to see',
  not_found: 'something a person needs to use on it is not there',
  disabled: 'a control a person needs on it cannot be used',
  page_error: 'the page failed while it was used',
  no_effect: 'what it submits reaches no Action',
  wrong_effect: 'what it submits does not carry what was entered',
  left_app: 'using it took the person away from it',
};

/** An app test's failure, as the classes every assurance test has: what the builder can mend, and what it cannot. */
const appClassOf = (failure: string | null): string | null =>
  failure === null ? null : failure === 'not_refused' ? 'permission' : failure === 'unavailable' ? 'infrastructure' : 'implementation';

/** ENG-628: a run's screenshots and trace kept in the organisation's object storage, under browser-runs/<run>; false where none is. */
async function keepEvidence(r: RoleContext, runId: string, result: { screenshots: { name: string; bytes: Buffer }[]; trace: Buffer | null }): Promise<boolean> {
  const objects = r.deps.objects;
  if (objects === undefined || (result.screenshots.length === 0 && result.trace === null)) return false;
  try {
    for (const shot of result.screenshots) await objects.put('files', objectKey.organisation(r.e.organisationId, 'browser-runs', runId, shot.name), shot.bytes, 'image/jpeg');
    if (result.trace !== null) await objects.put('files', objectKey.organisation(r.e.organisationId, 'browser-runs', runId, 'trace.zip'), result.trace, 'application/zip');
    return true;
  } catch (error) {
    r.deps.logger.failure('an app test\'s evidence could not be kept', error, { event: 'fde.browser_evidence_failed' });
    return false;
  }
}

/**
 * ENG-628: the assurance FDE's app tests, run in the cell's browser. Each app piece built for a requirement a test is
 * written for is made as a copy for the test (no one has accepted it yet), operated as test identities holding the
 * tests' roles, its evidence kept against that exact definition, and the copy archived; the identities end with the run.
 * A test whose requirement has no app built for it is a design failure; a browser that cannot be had says nothing of the
 * app (infrastructure).
 */
async function appVerdicts(r: RoleContext, u: FdeUseCase, built: Built, tests: readonly FdeAssuranceTest[], live: ReadonlySet<string>)
  : Promise<{ verdicts: AppVerdict[]; runs: NewFdeBrowserRun[] }> {
  const mine = tests.filter((t) => t.kind === 'app' && live.has(t.requirementId));
  const verdicts: AppVerdict[] = [];
  const runs: NewFdeBrowserRun[] = [];
  if (mine.length === 0) return { verdicts, runs };
  const links = await tx(r, (db) => fdeRequirementLinkRepo.listForUseCase(db, u.id));
  const apps = new Map(built.pieces.filter((p) => p.kind === 'app' && p.status === 'verified').map((p) => [p.name, p]));
  const byPiece = new Map<string, FdeAssuranceTest[]>();
  for (const t of mine) {
    const pieces = links.filter((l) => l.kind === 'implemented_by' && l.round === built.round && l.requirementId === t.requirementId && l.pieceKind === 'app'
      && l.piece !== null && apps.has(l.piece)).map((l) => l.piece!);
    if (pieces.length === 0) {
      verdicts.push({ testId: t.id, requirementId: t.requirementId, criterion: t.criterion, cls: 'design', failure: null, piece: null, runId: null,
        statement: 'Nothing a person opens was built for it, so the app test had nothing to operate.' });
      continue;
    }
    for (const name of new Set(pieces)) byPiece.set(name, [...(byPiece.get(name) ?? []), t]);
  }
  for (const [name, tested] of byPiece) {
    const definition = (apps.get(name)!.payload as { definition?: Record<string, unknown> } | null)?.definition;
    const failAll = (cls: string, statement: string) => tested.forEach((t) => verdicts.push({
      testId: t.id, requirementId: t.requirementId, criterion: t.criterion, cls, failure: null, statement, piece: name, runId: null,
    }));
    if (definition === undefined || r.deps.appTests === undefined) {
      failAll(definition === undefined ? 'design' : 'infrastructure', definition === undefined ? 'What was built has no app to open.' : 'The cell runs no browser to operate the app.');
      continue;
    }
    const started = new Date().toISOString();
    let fixture: { appId: string; version: number } | undefined;
    try {
      try {
        const made = await r.deps.services.call(createAppTestFixture, { body: { name: `${name} (test)`.slice(0, 200), definition: definition as never, ownerMembershipId: r.e.engagingMembershipId } }, as(r));
        fixture = { appId: made.appId, version: made.version };
      } catch (error) {
        failAll('implementation', `The app does not validate as Studio has it now: ${(error as Error).message}`.slice(0, 1000));
        continue;
      }
      const hash = sha256(canonicalJsonBytes(definition)).toString('hex');
      const ran = await r.deps.appTests({
        organisationId: u.organisationId, startedBy: r.e.engagingMembershipId, runId: uuidv7(), app: fixture, correlationId: r.correlationId, minutes: 20,
        tests: tested.map((t) => {
          const ref = t.reference as unknown as AppTestReference;
          return { as: { label: ref.label, roleIds: [ref.role.id] }, steps: ref.steps, expect: { kind: ref.expect } };
        }),
      });
      for (const [i, result] of ran.results.entries()) {
        const t = tested[i]!;
        const id = uuidv7();
        const kept = await keepEvidence(r, id, result);
        runs.push({
          id, organisationId: u.organisationId, useCaseId: u.id, testId: t.id, round: built.round, piece: name, appId: fixture.appId, appVersion: fixture.version,
          definitionHash: hash, identity: result.label, roleIds: result.roleIds, runner: ran.runner,
          outcome: result.outcome === 'passed' ? 'passed' : result.failureClass === 'unavailable' ? 'unavailable' : 'failed', failureClass: result.failureClass,
          statement: result.statement.slice(0, 1000), steps: result.steps as never, consoleErrors: result.consoleErrors.slice(0, 50) as never,
          mutationIds: result.mutationIds, refusedHosts: ran.refusedHosts.slice(0, 50), evidenceKept: kept, startedAt: started,
        });
        verdicts.push({ testId: t.id, requirementId: t.requirementId, criterion: t.criterion, cls: appClassOf(result.failureClass), failure: result.failureClass,
          statement: result.statement, piece: name, runId: id });
      }
    } catch (error) {
      failAll('infrastructure', `The app could not be operated in the cell's browser: ${(error as Error).message}`.slice(0, 1000));
    } finally {
      if (fixture !== undefined) await r.deps.services.call(archiveAppTestFixture, { params: { appId: fixture.appId } }, as(r)).catch(() => undefined);
    }
  }
  return { verdicts, runs };
}

/**
 * The assurance FDE's tests run on what was built, as the Assurance principal: each its own answer against the build's
 * figure for the same criterion. A failure is classed; a design or implementation failure not seen before goes back to
 * be repaired, at most MAX_REPAIRS times in a round. Then the confirming round.
 */
async function verifyUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'verifying') return { proposals: [] };
  const built = u.build as unknown as Built;
  const figures = built.figures ?? [];
  const byName = new Map(built.pieces.map((p) => [p.name, p]));
  const { tests, live } = await tx(r, async (db) => ({
    tests: await currentTests(db, u.id),
    live: new Map((await fdeRequirementRepo.listForUseCase(db, u.id)).filter((x) => isActive(x.status) && x.status !== 'proposed').map((x) => [x.id, x])),
  }));
  const results: { testId: string; requirementId: string; criterion: number; cls: string | null; expected: unknown; actual: unknown; piece: string | null;
    app?: { failure: string | null; statement: string; runId: string | null } }[] = [];
  for (const t of tests) {
    if (!live.has(t.requirementId) || t.kind !== 'known_answer') continue;
    let cls: string | null = null;
    let expected: unknown = null;
    const out = await preview(r, t.reference as unknown as Document).catch(() => undefined);
    if (out === undefined) cls = 'infrastructure';
    else if (out.inputs.some((i) => (i as { refused?: unknown }).refused)) cls = 'permission';
    else if (out.failedStep !== null || out.rows.length !== 1) cls = 'infrastructure';
    else expected = out.rows[0]![0];
    const figure = figures.find((f) => f.requirementId === t.requirementId && f.criterion === t.criterion && byName.get(f.piece)?.status === 'verified');
    if (cls === null && figure === undefined) cls = 'design';
    else if (cls === null && !agrees(figure!.value, expected, Number(t.tolerance), t.toleranceKind === 'relative')) cls = 'implementation';
    results.push({ testId: t.id, requirementId: t.requirementId, criterion: t.criterion, cls, expected, actual: figure?.value ?? null, piece: figure?.piece ?? null });
  }
  // ENG-628: the app tests, in the cell's browser.
  const operated = await appVerdicts(r, u, built, tests, new Set(live.keys()));
  for (const v of operated.verdicts) {
    results.push({ testId: v.testId, requirementId: v.requirementId, criterion: v.criterion, cls: v.cls, expected: null, actual: v.failure, piece: v.piece,
      app: { failure: v.failure, statement: v.statement, runId: v.runId } });
  }
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'verifying') return;
    for (const run of operated.runs) await fdeBrowserRunRepo.insert(db, run);
    for (const x of results) {
      await fdeVerificationRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, requirementId: x.requirementId, requirementVersion: live.get(x.requirementId)!.version,
        criterion: x.criterion, method: 'test', round: built.round, result: x.cls === null ? 'passed' : 'failed',
        detail: (x.app === undefined ? { class: x.cls, expected: x.expected, actual: x.actual, piece: x.piece }
          : { class: x.cls, piece: x.piece, failure: x.app.failure, statement: x.app.statement, run: x.app.runId }) as never,
        questionId: null, decidedBy: null, testId: x.testId,
      });
    }
    await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_assurance_verified', engagementId: r.e.id,
      actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id },
      detail: { tests: results.length, failed: results.filter((x) => x.cls !== null).length, round: built.round, app_runs: operated.runs.length } });
    // Only what the engineering FDE can mend goes back to it; the same failure again is a blocker, not a retry.
    const signature = (x: (typeof results)[number]) => `${x.testId}:${x.cls}:${JSON.stringify(x.actual)}`;
    const failing = results.filter((x) => x.cls === 'design' || x.cls === 'implementation');
    const seen = new Set(built.failures ?? []);
    const repairable = failing.filter((x) => !seen.has(signature(x)));
    const repairs = built.repairs ?? 0;
    if (repairable.length > 0 && repairs < MAX_REPAIRS) {
      await fdeUseCaseRepo.update(db, u.id, {
        status: 'repairing',
        build: { ...built, repairs: repairs + 1, failures: failing.map(signature),
          repairing: repairable.map((x): Repairing => ({ requirementId: x.requirementId, criterion: x.criterion, class: x.cls as Repairing['class'], piece: x.piece,
            ...(x.app === undefined ? {} : { why: APP_REPAIR_WORDS[x.app.failure ?? ''] ?? 'nothing a person opens does what was asked' }) })) } as never,
      });
      await queueUseCaseTask(db, r.e, u.id, 'repair_use_case');
      await recordEvent(db, { organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_repair_requested', engagementId: r.e.id,
        actor: { servicePrincipalId: r.principal }, resource: { type: 'fde_use_case', id: u.id }, detail: { failures: repairable.length, attempt: repairs + 1 } });
      return;
    }
    await afterChecks(db, r, fresh, built.round, built.pieces, figures);
  });
  return { proposals: [] };
}

const REPAIR_INSTRUCTIONS = [
  BUILD_INSTRUCTIONS,
  'Independent tests of what you built failed (the documentation entry "What failed" says which requirement criteria, and why). Repair only the',
  'pipelines named under "Pipelines to repair" and the apps named under "Apps to repair", whose drafts are given: return only those, under the same',
  'names, each corrected so it does what the person asked (a pipeline giving the figure named; an app showing a person what they need, as the',
  'failure says a person did not see it). Change nothing else, and draft nothing else.',
].join('\n');

/** The engineering FDE repairs only the failing pipelines, from what failed (never the test or its answer); then verified again. */
async function repairUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'repairing') return { proposals: [] };
  const built = u.build as unknown as Built;
  const state = await tx(r, async (db) => ({
    requirements: await fdeRequirementRepo.listForUseCase(db, u.id),
    latest: new Map((await fdeRequirementVersionRepo.latestForUseCase(db, u.id)).map((v) => [v.requirementId, v])),
    links: (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.round === built.round),
  }));
  const byId = new Map(state.requirements.map((x) => [x.id, x]));
  const failing = new Set<string>();
  for (const f of built.repairing ?? []) {
    if (f.piece !== null) failing.add(f.piece);
    else for (const l of state.links.filter((x) => x.requirementId === f.requirementId && x.pieceKind === 'pipeline')) failing.add(l.piece!);
  }
  const pieces = built.pieces.filter((p) => failing.has(p.name) && p.kind === 'pipeline' && (p.payload as { draft?: Draft } | null | undefined)?.draft !== undefined);
  // ENG-628: an app an app test operated and found wanting.
  const appPieces = built.pieces.filter((p) => failing.has(p.name) && p.kind === 'app' && (p.payload as { draft?: AppDraft } | null | undefined)?.draft !== undefined);
  let use: ModelUse | undefined;
  const repaired = new Map<string, { piece: Piece; figures: RawFigure[] }>();
  if (pieces.length > 0 || appPieces.length > 0) {
    const manifest = await readManifest(r);
    const why = (built.repairing ?? []).map((f) => {
      const x = byId.get(f.requirementId)!;
      const c = criteriaOf(state.latest.get(x.id)!)[f.criterion - 1];
      if (f.why !== undefined) {
        return `${refOf(x.ref)} criterion ${f.criterion} ("${c?.criterion ?? ''}"): ${f.piece ?? 'its app'} was opened in a browser as a person would, and: ${f.why}`;
      }
      return `${refOf(x.ref)} criterion ${f.criterion} ("${c?.criterion ?? ''}"): ${f.class === 'implementation'
        ? `${f.piece ?? 'its pipeline'} gives a figure for it that does not match an independent computation from the same records; work out again what the person asked for`
        : `nothing built gives a figure for it; give the pipeline that delivers it a figure naming checks ${refOf(x.ref)}#${f.criterion}`}`;
    });
    const documentation = [
      { title: 'The use case', text: u.description },
      await requirementsDocumentation(r, u.id),
      { title: 'What failed', text: why.join('\n').slice(0, 20_000) },
      { title: 'Pipelines to repair', text: JSON.stringify(pieces.map((p) => (p.payload as { draft: Draft }).draft)).slice(0, 40_000) },
      ...(appPieces.length === 0 ? [] : [{ title: 'Apps to repair', text: JSON.stringify(appPieces.map((p) => (p.payload as { draft: AppDraft }).draft)).slice(0, 20_000) }]),
    ];
    const { output, modelUse } = await ask(r, { instructions: REPAIR_INSTRUCTIONS, question: 'Repair what failed.', documentation, manifest, name: 'use_case_build', schema: BUILD_OUTPUT });
    use = modelUse;
    for (const draft of whole(output).pipelines) {
      const was = pieces.find((p) => p.name === draft.name);
      if (was === undefined || repaired.has(draft.name)) continue;
      const checked = await verify(r, draft, manifest);
      const piece: Piece = { ...was, ...checked, payload: { draft } };
      repaired.set(draft.name, { piece, figures: piece.status === 'verified' ? await figuresOf(r, piece, draft) : [] });
    }
    if (appPieces.length > 0) {
      const actions = new Map(built.pieces.filter((p) => p.kind === 'action' && p.status === 'verified')
        .map((p) => [p.name, String((p.payload as { draft?: { objectType?: string } } | null)?.draft?.objectType ?? '')]));
      for (const draft of whole(output).apps) {
        if (!appPieces.some((p) => p.name === draft.name) || repaired.has(draft.name)) continue;
        repaired.set(draft.name, { piece: await verifyApp(r, draft, manifest, actions), figures: [] });
      }
    }
  }
  await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'repairing') return;
    const now = built.pieces.map((p) => repaired.get(p.name)?.piece ?? p);
    const kept = (built.figures ?? []).filter((f) => !repaired.has(f.piece));
    const again = await assignFigures(db, fresh, built.round, [...repaired.values()].flatMap((x) => x.figures), kept);
    await recordBuild(db, fresh, built.round, now, undefined);
    await fdeUseCaseRepo.update(db, u.id, { status: 'verifying', build: { ...built, pieces: now, figures: [...kept, ...again], repairing: [] } as never });
    await queueUseCaseTask(db, r.e, u.id, 'verify_use_case', 'assurance');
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

// ----------------------------------------------------------------------------- apps and Actions (D416)

/** A system a type is stored on, as an Action could write it: the connection, its name and owner, and the source object. */
export type ActionSource = WritableSource & { name: string; owningScopeId: string };

type Resolved = { payload: Record<string, unknown>; objectTypeIds: string[]; connectionIds: string[]; propertyIds: string[]; summary: string };
type Unresolved = { failure: string; fixable: boolean };

const listing = (xs: readonly string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** A fixed value as CEL, and whether the property takes it (a listed value one of its values; a number for a number). */
function literalFor(p: ObjectTypeView['properties'][number], value: string | number | boolean): { cel: string } | { failure: string } {
  const listed = listedValues(p);
  const codes = [...new Set(p.mappings.flatMap((m) => Object.keys(m.valueMap ?? {})))];
  switch (p.dataType) {
    case 'enum':
      if (typeof value !== 'string' || (listed.length > 0 && !listed.includes(value) && !codes.includes(value))) {
        return { failure: `${JSON.stringify(value)} is not one of ${p.apiName}'s values${listed.length > 0 ? ` (${listing(listed)})` : ''}` };
      }
      return { cel: JSON.stringify(value) };
    case 'string':
      return typeof value === 'string' ? { cel: JSON.stringify(value) } : { failure: `${p.apiName} is text, so its value is written as text` };
    case 'integer':
    case 'decimal':
      return typeof value === 'number' && Number.isFinite(value) && (p.dataType === 'decimal' || Number.isInteger(value))
        ? { cel: p.dataType === 'decimal' && Number.isInteger(value) ? `${value}.0` : String(value) } : { failure: `${p.apiName} is a number, so its value is a number` };
    case 'boolean':
      return typeof value === 'boolean' ? { cel: String(value) } : { failure: `${p.apiName} is yes or no, so its value is true or false` };
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? { cel: JSON.stringify(value) } : { failure: `${p.apiName} is a date, written YYYY-MM-DD` };
    default:
      return { failure: `${p.apiName} is set by a person when they run it, not to one fixed value` };
  }
}

/**
 * An Action draft checked as its own checks would take it (pure): the type and each property it sets are the
 * ontology's; each property is stored on a system that has earned writes, writes over a transport that writes and
 * declares an update; a fixed value is one the property takes. Then the Action type's definition, validated.
 */
export function resolveAction(draft: ActionDraft, manifest: Pick<Manifest, 'objectTypes' | 'version'>, sources: readonly ActionSource[]): Resolved | Unresolved {
  const type = manifest.objectTypes.find((t) => t.apiName === draft.objectType && t.status === 'active');
  if (type === undefined) return { failure: `the Action ${draft.name} acts on ${draft.objectType}, which the ontology does not have`, fixable: true };
  const own = sources.filter((s) => type.contributingObjects.some((c) => c.connectionId === s.connection.id && c.sourceObject === s.object.name));
  const writable = own.filter((s) => s.connection.writesEnabled && (WRITING_PROTOCOLS as readonly string[]).includes(s.protocol)
    && s.object.writes?.update !== undefined && s.object.identifier.length === 1);
  if (writable.length === 0) {
    const names = [...new Set(own.map((s) => s.name))];
    const notEarned = [...new Set(own.filter((s) => !s.connection.writesEnabled).map((s) => s.name))];
    const why = own.length === 0 ? 'Silo cannot reach the system it is stored on'
      : notEarned.length > 0 ? `${listing(notEarned)} ${notEarned.length === 1 ? 'has' : 'have'} not earned writes yet (a person runs the write check on the connection, which writes a test record, checks it and undoes it)`
        : `${listing(names)} ${names.length === 1 ? 'does' : 'do'} not take updates to ${type.pluralName.toLowerCase()} through Silo`;
    return { failure: `Silo cannot change ${type.pluralName.toLowerCase()} yet: ${why}. The Action is not proposed until it can.`, fixable: false };
  }
  const parameters: Record<string, unknown>[] = [];
  const rules: Record<string, unknown>[] = [];
  const said: string[] = [];
  const propertyIds: string[] = [];
  const connections = new Set<string>();
  for (const set of draft.sets) {
    const p = type.properties.find((x) => x.apiName === set.property && x.status === 'active');
    if (p === undefined) return { failure: `the Action ${draft.name} sets ${set.property}, which ${type.apiName} does not have`, fixable: true };
    if (p.identityId === type.primaryKeyPropertyIdentityId || p.computedFunctionVersionId !== null || PARAMETER_OF[p.dataType] === undefined) {
      return { failure: `${p.apiName} is not set by an Action (${p.identityId === type.primaryKeyPropertyIdentityId ? 'it identifies the record' : p.computedFunctionVersionId !== null ? 'Silo works it out' : 'its kind is set by a person in the record'})`, fixable: true };
    }
    const on = writable.filter((s) => p.mappings.some((m) => m.connectionId === s.connection.id && m.sourceObject === s.object.name && s.object.fields.some((f) => f.name === m.fieldPath)));
    if (on.length === 0) return { failure: `${p.displayName} is not stored on a system Silo can write`, fixable: true };
    for (const s of on) connections.add(s.connection.id);
    propertyIds.push(p.identityId);
    if (set.from === 'fixed') {
      if (set.value === undefined) return { failure: `the Action ${draft.name} fixes ${p.apiName} without saying to what`, fixable: true };
      const literal = literalFor(p, set.value);
      if ('failure' in literal) return { failure: literal.failure, fixable: true };
      rules.push({ kind: 'set_property', property: p.apiName, value: { cel: literal.cel } });
      said.push(`${p.displayName} to ${String(set.value)}`);
    } else {
      const listed = listedValues(p);
      parameters.push(p.dataType === 'enum' && listed.length > 0
        ? { name: p.apiName, type: 'enumeration', enumValues: listed, required: true }
        : { name: p.apiName, type: PARAMETER_OF[p.dataType], required: true });
      rules.push({ kind: 'set_property', property: p.apiName, value: { parameter: p.apiName } });
      said.push(`${p.displayName} to what the person gives`);
    }
  }
  const permitted = [...connections];
  const definition = versionDefinition.safeParse({
    ontologyVersionId: manifest.version.id, objectTypeId: type.id, properties: draft.sets.map((x) => x.property), parameters, rules,
    permittedConnections: permitted, riskClass: writable.some((s) => permitted.includes(s.connection.id) && s.object.writes!.risk === 'physical') ? 'physical' : 'data',
    sideEffects: draft.tell ? [{ kind: 'notification', recipients: ['proposer', 'approvers'], channels: ['home'] }] : [],
    description: draft.purpose.slice(0, 2000),
  });
  if (!definition.success) {
    return { failure: `the Action is not valid: ${definition.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`, fixable: true };
  }
  const owner = writable.find((s) => permitted.includes(s.connection.id))!;
  return {
    payload: { objectTypeId: type.id, apiName: draft.name, displayName: draft.displayName.slice(0, 200), owningScopeId: owner.owningScopeId, definition: definition.data },
    objectTypeIds: [type.id], connectionIds: permitted, propertyIds,
    summary: `Sets ${listing(said)} on ${type.pluralName.toLowerCase()}, staged for approval${draft.tell ? '; the people concerned are told' : ''}.`,
  };
}

/** An app draft's names resolved (pure): a monitor over the type, its title first, then the columns, and a numeric measure. */
export function resolveApp(draft: AppDraft, manifest: Pick<Manifest, 'objectTypes'>)
  : { objectTypeId: string; bindings: Record<string, unknown>; summary: string } | Unresolved {
  const type = manifest.objectTypes.find((t) => t.apiName === draft.objectType && t.status === 'active');
  if (type === undefined) return { failure: `the app ${draft.name} tracks ${draft.objectType}, which the ontology does not have`, fixable: true };
  const columns = draft.columns.map((name) => type.properties.find((p) => p.apiName === name && p.status === 'active'));
  const missing = draft.columns.filter((_, i) => columns[i] === undefined);
  if (missing.length > 0) return { failure: `the app ${draft.name} shows ${missing.join(', ')}, which ${type.apiName} does not have`, fixable: true };
  const measure = draft.measure === undefined ? undefined : type.properties.find((p) => p.apiName === draft.measure && p.status === 'active');
  if (draft.measure !== undefined && (measure === undefined || !['integer', 'decimal', 'money'].includes(measure.dataType))) {
    return { failure: `the app ${draft.name} measures ${draft.measure}, which is not a number of ${type.apiName}`, fixable: true };
  }
  const properties = [...new Set([type.titlePropertyIdentityId, ...columns.map((p) => p!.identityId)])].slice(0, 6);
  const shown = properties.map((id) => type.properties.find((p) => p.identityId === id)?.displayName).filter((n): n is string => n !== undefined);
  return {
    objectTypeId: type.id, bindings: { objectTypeId: type.id, properties, ...(measure === undefined ? {} : { measurePropertyId: measure.identityId }) },
    summary: `Tracks ${type.pluralName.toLowerCase()}: ${listing(shown)}${measure === undefined ? '' : `, measured by ${measure.displayName}`}.`,
  };
}

const COMPARE = { equal: '==', not_equal: '!=', below: '<', at_most: '<=', above: '>', at_least: '>=' } as const;
const SAID = { equal: 'is', not_equal: 'is not', below: 'is below', at_most: 'is at most', above: 'is above', at_least: 'is at least' } as const;
/** ENG-610: when a Cron looks, in the organisation's time zone: every morning, or Monday mornings (above any plan's minimum interval). */
export const CRON_CADENCE = { daily: '0 7 * * *', weekly: '0 8 * * 1' } as const;

export interface ResolvedCron {
  objectTypeId: string;
  /** The object set it watches: a filter over the type, as saved (CEL over object.<property>). */
  definition: { kind: 'filter'; base: { objectTypeId: string }; predicate: { cel: string; properties: string[] } };
  /** The same conditions as a pipeline filter (CEL over the columns), to count what matches now. */
  filter: string;
  propertyIds: string[];
  schedule: string;
  condition: { kind: 'result'; operator: 'returned_rows' | 'differs_from_previous' };
  summary: string;
}

/**
 * ENG-610: a Cron draft checked (pure): the type and each property it watches are the ontology's, each value one the
 * property takes (an order only for numbers and dates); its conditions written as Silo writes them, never by the model.
 */
export function resolveCron(draft: CronDraft, manifest: Pick<Manifest, 'objectTypes'>): ResolvedCron | Unresolved {
  const type = manifest.objectTypes.find((t) => t.apiName === draft.objectType && t.status === 'active');
  if (type === undefined) return { failure: `the Cron ${draft.name} watches ${draft.objectType}, which the ontology does not have`, fixable: true };
  const parts: { set: string; filter: string; said: string; id: string }[] = [];
  for (const w of draft.when) {
    const p = type.properties.find((x) => x.apiName === w.property && x.status === 'active');
    if (p === undefined) return { failure: `the Cron ${draft.name} watches ${w.property}, which ${type.apiName} does not have`, fixable: true };
    if (!['equal', 'not_equal'].includes(w.is) && !['integer', 'decimal', 'money', 'date', 'timestamp'].includes(p.dataType)) {
      return { failure: `${p.apiName} is not a number or a date, so it is equal or not equal to a value, never above or below one`, fixable: true };
    }
    const literal = literalFor(p, w.value);
    if ('failure' in literal) return { failure: literal.failure, fixable: true };
    parts.push({ set: `object.${p.apiName} ${COMPARE[w.is]} ${literal.cel}`, filter: `${p.apiName} ${COMPARE[w.is]} ${literal.cel}`, said: `${p.displayName.toLowerCase()} ${SAID[w.is]} ${String(w.value)}`, id: p.identityId });
  }
  const propertyIds = [...new Set(parts.map((x) => x.id))];
  return {
    objectTypeId: type.id, propertyIds, schedule: CRON_CADENCE[draft.cadence], filter: parts.map((x) => x.filter).join(' && '),
    definition: { kind: 'filter', base: { objectTypeId: type.id }, predicate: { cel: parts.map((x) => x.set).join(' && '), properties: propertyIds } },
    condition: { kind: 'result', operator: draft.tell === 'any' ? 'returned_rows' : 'differs_from_previous' },
    summary: `${draft.cadence === 'daily' ? 'Every morning' : 'Every Monday morning'}, looks for ${type.pluralName.toLowerCase()} where ${listing(parts.map((x) => x.said))}, `
      + `and tells you ${draft.tell === 'any' ? 'when there are any' : 'when they change'}. It never changes a record.`,
  };
}

/** ENG-611: the days a Cron is replayed over: the start of each of the last 30 days (each the end of the day before), and now. */
export const REPLAY_DAYS = 30;
export function replayInstants(now: Date): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return [...Array.from({ length: REPLAY_DAYS }, (_, k) => new Date(today - (REPLAY_DAYS - 1 - k) * 86_400_000).toISOString()), now.toISOString()];
}

export type Replay = { outcome: 'replayed'; days: number; met: number } | { outcome: 'unavailable'; reason: string };

/** ENG-611: a Cron replayed against the history Silo holds (the Warehouse's), as the principal: on how many days it would have told people. */
async function replayOf(r: RoleContext, cron: ResolvedCron): Promise<Replay> {
  try {
    const out = await r.deps.services.call(replayWatch, { body: { definition: cron.definition as never, condition: cron.condition, at: replayInstants(new Date()) } }, as(r));
    if (out.outcome === 'unavailable') return { outcome: 'unavailable', reason: out.reason };
    // The first instant replayed is a start: a day counts where the Cron's look that morning would have found it (each one after).
    return { outcome: 'replayed', days: Math.max(0, out.points.length - 1), met: out.points.slice(1).filter((p) => p.met).length };
  } catch (error) {
    return { outcome: 'unavailable', reason: (error as Error).message.slice(0, 300) };
  }
}

/** A replay in words, after a Cron's summary. */
export function replaySaid(replay: Replay): string {
  return replay.outcome === 'replayed'
    ? ` Replayed over ${replay.days === REPLAY_DAYS ? `the last ${replay.days} days` : `the ${replay.days} ${replay.days === 1 ? 'day' : 'days'} Silo holds history for`}, it would have told you on ${replay.met === 0 ? 'none of them' : `${replay.met} ${replay.met === 1 ? 'day' : 'days'}`}.`
    : ' It was not replayed against history: Silo holds none of it to replay it against.';
}

/** ENG-610: a Cron draft resolved, and what it would find now counted as the principal (a pipeline's filter and a count, previewed). */
async function verifyCron(r: RoleContext, draft: CronDraft, manifest: Manifest): Promise<Piece> {
  const base = { name: draft.name, purpose: draft.purpose, kind: 'cron' as const, proposalId: null, document: null };
  const resolved = resolveCron(draft, manifest);
  if ('failure' in resolved) return { ...base, status: 'failed', rows: null, failure: resolved.failure, objectTypeIds: [], summary: null, payload: { draft, fixable: resolved.fixable } };
  const document = pipelineDocument.safeParse({ schemaVersion: '1', inputs: [{ id: 'watched', objectTypeId: resolved.objectTypeId, propertyIds: resolved.propertyIds, limit: 50_000 }],
    steps: [{ op: 'filter', cel: resolved.filter }, { op: 'aggregate', by: [], measures: [{ as: 'records', fn: 'count' }] }] });
  if (!document.success) return { ...base, status: 'failed', rows: null, failure: 'its conditions could not be written as a filter', objectTypeIds: [resolved.objectTypeId], summary: resolved.summary, payload: { draft, fixable: true } };
  let now: number | null = null;
  try {
    const out = await preview(r, document.data);
    if (out.failedStep !== null) {
      return { ...base, status: 'failed', rows: null, failure: `its conditions could not be checked: ${out.failedStep.message}`.slice(0, 500), objectTypeIds: [resolved.objectTypeId], summary: resolved.summary, payload: { draft, fixable: true } };
    }
    const refused = out.inputs.find((i) => i.refused !== null);
    if (refused !== undefined) return { ...base, status: 'failed', rows: null, failure: `the records it watches could not be read: ${refused.refused}`, objectTypeIds: [resolved.objectTypeId], summary: resolved.summary, payload: { draft, fixable: false } };
    now = Number(out.rows[0]?.[0] ?? 0);
  } catch (error) {
    return { ...base, status: 'failed', rows: null, failure: (error as Error).message.slice(0, 500), objectTypeIds: [resolved.objectTypeId], summary: resolved.summary, payload: { draft, fixable: false } };
  }
  // ENG-611: and replayed against the history Silo holds, as evidence (never a gate: where none is held, it says so).
  const replay = await replayOf(r, resolved);
  return {
    ...base, status: 'verified', rows: now, failure: null, objectTypeIds: [resolved.objectTypeId], summary: `${resolved.summary}${replaySaid(replay)}`,
    payload: { draft, cron: resolved, replay },
  };
}

/** The systems the named types are stored on, as the principal reads them; one it cannot read is left out. */
async function sourcesFor(r: RoleContext, manifest: Manifest, typeNames: readonly string[]): Promise<ActionSource[]> {
  const out: ActionSource[] = [];
  const read = new Map<string, Awaited<ReturnType<typeof loadConnection>> | null>();
  for (const t of manifest.objectTypes.filter((x) => typeNames.includes(x.apiName))) {
    for (const c of t.contributingObjects) {
      if (!read.has(c.connectionId)) read.set(c.connectionId, await loadConnection(r, c.connectionId).catch(() => null));
      const loaded = read.get(c.connectionId);
      const object = loaded?.document.objects.find((o) => o.name === c.sourceObject);
      if (loaded == null || object === undefined) continue;
      out.push({ connection: loaded.connection, protocol: loaded.document.protocol.kind, object, name: loaded.connection.name, owningScopeId: loaded.connection.owningScopeId });
    }
  }
  return out;
}

async function loadConnection(r: RoleContext, connectionId: string) {
  const connection = await r.deps.services.call(getConnection, { params: { connectionId } }, as(r));
  const version = await r.deps.services.call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, as(r));
  const document = manifestSchema.parse(version.document);
  return { connection, document };
}

/** An app draft resolved and previewed in Studio as the principal: proposed only with no finding and rendering. */
async function verifyApp(r: RoleContext, draft: AppDraft, manifest: Manifest, actions: ReadonlyMap<string, string>): Promise<Piece> {
  const base = { name: draft.name, purpose: draft.purpose, kind: 'app' as const, rows: null, proposalId: null, document: null };
  const resolved = resolveApp(draft, manifest);
  if ('failure' in resolved) return { ...base, status: 'failed', failure: resolved.failure, objectTypeIds: [], summary: null, payload: { draft, fixable: resolved.fixable } };
  const preview = await r.deps.services.call(previewApp, { body: { name: draft.name, template: { name: 'monitor', bindings: resolved.bindings as never } } }, as(r));
  if (preview.findings.length > 0 || preview.rendered === null) {
    const failure = preview.findings.length > 0 ? `Studio refused it: ${[...new Set(preview.findings.map((f) => f.code))].join(', ')}` : 'it does not render under the AI FDE\'s permissions';
    return { ...base, status: 'failed', failure, objectTypeIds: [resolved.objectTypeId], summary: resolved.summary, payload: { draft, fixable: true } };
  }
  // Its Action's button, where an Action drafted on the same type was verified with it.
  const action = draft.action !== undefined && actions.get(draft.action) === draft.objectType ? draft.action : undefined;
  return {
    ...base, status: 'verified', failure: null, objectTypeIds: [resolved.objectTypeId],
    summary: `${resolved.summary}${action === undefined ? '' : ` With the ${action.replace(/_/g, ' ')} button once that Action is accepted.`}`,
    payload: {
      draft, template: 'monitor', bindings: resolved.bindings, definition: preview.definition, ontologyVersion: manifest.version.sequence,
      ...(action === undefined ? {} : { actionPiece: action }), widgets: preview.rendered.widgets.length,
      available: preview.rendered.widgets.filter((w) => w.status === 'available').length, markings: preview.markings,
    },
  };
}

/** Everything a build drafted, checked: pipelines run, Actions resolved, apps previewed; whether a failure is the model's to correct. */
async function checkAll(r: RoleContext, output: Build, manifest: Manifest, unmodelled: readonly Unmodelled[]): Promise<{ pieces: Piece[]; correctable: boolean }> {
  const pipelines = await Promise.all(output.pipelines.map((d) => verify(r, d, manifest)));
  const sources = output.actions.length === 0 ? [] : await sourcesFor(r, manifest, output.actions.map((a) => a.objectType));
  const actions = output.actions.map((draft) => ({ draft, out: resolveAction(draft, manifest, sources) }));
  const verifiedActions = new Map(actions.filter((a) => !('failure' in a.out)).map((a) => [a.draft.name, a.draft.objectType]));
  const apps = await Promise.all(output.apps.map((d) => verifyApp(r, d, manifest, verifiedActions)));
  const crons = await Promise.all(output.crons.map((d) => verifyCron(r, d, manifest)));
  const pieces: Piece[] = [
    ...pipelines.map((c, i): Piece => ({
      name: output.pipelines[i]!.name, purpose: output.pipelines[i]!.purpose, kind: 'pipeline', status: c.status, rows: c.rows, failure: c.failure,
      proposalId: null, document: c.document, objectTypeIds: c.objectTypeIds,
    })),
    ...actions.map(({ draft, out }): Piece => ('failure' in out
      ? { name: draft.name, purpose: draft.purpose, kind: 'action', status: 'failed', rows: null, failure: out.failure, proposalId: null, document: null, objectTypeIds: [], summary: null, payload: { draft, fixable: out.fixable } }
      : { name: draft.name, purpose: draft.purpose, kind: 'action', status: 'verified', rows: null, failure: null, proposalId: null, document: null, objectTypeIds: out.objectTypeIds, summary: out.summary, payload: { draft } })),
    ...apps,
    ...crons,
    // ENG-612: the types and links drafted, one piece: the model change a person accepts as one.
    ...(output.types.length + output.links.length === 0 ? [] : [modelPiece(output.types, output.links, manifest, unmodelled)]),
  ];
  // Names are the pieces' keys: one used twice is told apart by its kind.
  const seen = new Set<string>();
  for (const p of pieces) {
    if (seen.has(p.name)) p.name = `${p.name} (${p.kind === 'action' ? 'Action' : p.kind === 'cron' ? 'Cron' : p.kind})`.slice(0, 200);
    seen.add(p.name);
  }
  const correctable = pieces.some((p) => p.status === 'failed' && (p.kind === 'pipeline' || (p.payload as { fixable?: boolean } | null | undefined)?.fixable === true));
  return { pieces, correctable };
}

// ----------------------------------------------------------------------------- the organisation model (ENG-612)

/** Records a connected system holds that no object type reads: structure only (its fields, identifier and declared keys). */
export interface Unmodelled {
  connectionId: string; system: string; records: string; identifier: string[];
  fields: { name: string; type: string }[];
  keys: { field: string; records: string; references: string }[];
}

const sayUnmodelled = (u: Unmodelled) => ({
  system: u.system, records: u.records, identifier: u.identifier, fields: u.fields.map((f) => `${f.name} (${f.type})`),
  keys: u.keys.map((k) => `${k.field} names ${k.records}.${k.references}`),
});

/** What each active connection the principal reads holds that no type contributes from: names only, never a record. */
async function unmodelledOf(r: RoleContext, manifest: Manifest): Promise<Unmodelled[]> {
  const read = new Set(manifest.objectTypes.flatMap((t) => t.contributingObjects.map((c) => `${c.connectionId}\u0000${c.sourceObject}`)));
  const listed = await r.deps.services.call(listConnections, { query: { limit: 200 } }, as(r)).catch(() => ({ connections: [] as { id: string; status: string }[] }));
  const out: Unmodelled[] = [];
  for (const c of listed.connections.filter((x) => x.status === 'active').slice(0, 30)) {
    const loaded = await loadConnection(r, c.id).catch(() => null);
    if (loaded === null) continue;
    for (const o of loaded.document.objects) {
      if (read.has(`${c.id}\u0000${o.name}`) || out.length >= 20) continue;
      out.push({
        connectionId: c.id, system: loaded.connection.name, records: o.name, identifier: [...o.identifier],
        fields: o.fields.slice(0, 60).map((f) => ({ name: f.name, type: f.type })),
        keys: (o.relationships ?? []).filter((x) => x.kind === 'foreign_key').map((x) => ({ field: x.field, records: x.targetObject, references: x.targetField })),
      });
    }
  }
  return out;
}

/** A property's data type from the field the system declares: never the model's guess. */
const DATA_TYPE_OF: Record<string, string> = { string: 'string', integer: 'integer', number: 'decimal', boolean: 'boolean', date: 'date', 'date-time': 'timestamp' };

export interface ResolvedModel {
  types: { apiName: string; body: Record<string, unknown>; connectionId: string }[];
  links: { apiName: string; body: Record<string, unknown> }[];
  summary: string;
}

/**
 * ENG-612: the types and links drafted, checked (pure): each type new, from records the model lacks, its properties' fields
 * the system's and their data types the fields'; its identifier held (single-source); each link by a key the system
 * declares, between types drafted or already in the model. Written as the ontology's definitions, for it to validate.
 */
export function resolveModel(types: readonly TypeDraft[], links: readonly LinkDraft[], manifest: Pick<Manifest, 'objectTypes'>, unmodelled: readonly Unmodelled[])
  : ResolvedModel | Unresolved {
  const out: ResolvedModel = { types: [], links: [], summary: '' };
  const made = new Map<string, { draft: TypeDraft; source: Unmodelled }>();
  for (const t of types) {
    if (manifest.objectTypes.some((x) => x.apiName === t.apiName)) return { failure: `${t.apiName} is already in the organisation model`, fixable: true };
    const source = unmodelled.find((u) => u.system === t.system && u.records === t.records);
    if (source === undefined) return { failure: `${t.system} has no records ${t.records} that the model does not read already`, fixable: true };
    if (source.identifier.length !== 1) return { failure: `${t.system}'s ${t.records} are not told apart by one field, so they are not made a type here`, fixable: false };
    const id = source.identifier[0]!;
    const properties = [];
    for (const p of t.properties) {
      const field = source.fields.find((f) => f.name === p.field);
      if (field === undefined) return { failure: `${t.system}'s ${t.records} have no field ${p.field}`, fixable: true };
      const dataType = DATA_TYPE_OF[field.type];
      if (dataType === undefined) return { failure: `${p.field} (${field.type}) is not read as a property here`, fixable: true };
      properties.push({ apiName: p.apiName, displayName: p.displayName, dataType, mappings: [{ connectionId: source.connectionId, sourceObject: source.records, fieldPath: field.name }] });
    }
    if (new Set(properties.map((p) => p.apiName)).size !== properties.length) return { failure: `${t.apiName} names a property twice`, fixable: true };
    // The identifier is a property (the type's primary key), added where the draft left it out.
    let key = properties.find((p) => p.mappings[0]!.fieldPath === id);
    if (key === undefined) {
      const idField = source.fields.find((f) => f.name === id)!;
      key = { apiName: properties.some((p) => p.apiName === `${t.apiName}_id`) ? `${t.apiName}_ref` : `${t.apiName}_id`, displayName: 'Reference', dataType: DATA_TYPE_OF[idField.type] ?? 'string',
        mappings: [{ connectionId: source.connectionId, sourceObject: source.records, fieldPath: id }] };
      properties.unshift(key);
    }
    if (!properties.some((p) => p.apiName === t.title)) return { failure: `${t.apiName}'s title ${t.title} is not one of its properties`, fixable: true };
    made.set(t.apiName, { draft: t, source });
    out.types.push({ apiName: t.apiName, connectionId: source.connectionId, body: {
      displayName: t.displayName, pluralName: t.pluralName, contributingObjects: [{ connectionId: source.connectionId, sourceObject: source.records, identifierFieldPath: id }],
      properties, primaryKey: key.apiName, title: t.title,
    } });
  }
  for (const l of links) {
    const many = made.get(l.many);
    if (many === undefined) return { failure: `the link ${l.apiName} starts from ${l.many}, which is not a type drafted here`, fixable: true };
    const declared = many.source.keys.find((k) => k.field === l.key);
    if (declared === undefined) return { failure: `${many.source.system}'s ${many.source.records} declare no key ${l.key}`, fixable: true };
    const one = made.get(l.one);
    const existing = manifest.objectTypes.find((x) => x.apiName === l.one);
    const target = one !== undefined ? one.source.records === declared.records && one.source.connectionId === many.source.connectionId
      : existing?.contributingObjects.some((c) => c.connectionId === many.source.connectionId && c.sourceObject === declared.records) === true;
    if (!target) return { failure: `${l.key} names ${declared.records}, which ${l.one} is not read from`, fixable: true };
    out.links.push({ apiName: l.apiName, body: {
      forwardName: l.forwardName, reverseName: l.reverseName, from: l.one, to: l.many, cardinality: 'one_to_many',
      routes: [{ connectionId: many.source.connectionId, sourceObject: many.source.records, foreignKeyField: l.key, referencedField: declared.references, origin: 'declared_fk' }],
      defaultRoute: 0,
    } });
  }
  const typeWords = types.map((t) => `${t.pluralName} (${t.system}'s ${t.records})`);
  out.summary = `Adds ${listing(typeWords)} to the organisation model${links.length === 0 ? '' : `, linking ${listing(links.map((l) => `${l.one} to its ${made.get(l.many)?.draft.pluralName.toLowerCase() ?? l.many}`))}`}.`
    + ' Accepted, the next build can use them.';
  return out;
}

/** ENG-612: the model change as one piece: checked now, put on a branch and proposed by the ontology principal when presented. */
function modelPiece(types: readonly TypeDraft[], links: readonly LinkDraft[], manifest: Manifest, unmodelled: readonly Unmodelled[]): Piece {
  const base = { name: 'The organisation model', purpose: 'The records this use case needs that the model does not have yet', kind: 'model' as const, rows: null, proposalId: null, document: null };
  const resolved = resolveModel(types, links, manifest, unmodelled);
  if ('failure' in resolved) return { ...base, status: 'failed', failure: resolved.failure, objectTypeIds: [], summary: null, payload: { types, links, fixable: resolved.fixable } };
  return { ...base, status: 'verified', failure: null, objectTypeIds: [], summary: resolved.summary, payload: { types, links } };
}

/**
 * ENG-612, as the ontology principal (49.3: types are its to propose, and a service principal proposes through derivation):
 * the model change checked again against the model and the systems now; each system it reads derived (from its declared
 * structure), and the derivation's decision for each type and link the use case drafted proposed to people, corrected to
 * what was drafted (its names, properties and title; a type keeps the name the derivation gave it). Accepted, each is the
 * decision confirmed and merged as the person deciding, who holds ontology.confirm.
 */
async function proposeUseCaseModel(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'presenting' && u.status !== 'presented') return { proposals: [] };
  const piece = ((u.build as { pieces?: Piece[] }).pieces ?? []).find((p) => p.kind === 'model' && p.status === 'verified' && p.proposalId === null);
  if (piece === undefined) return { proposals: [] };
  const { types, links } = piece.payload as { types: TypeDraft[]; links: LinkDraft[] };
  const manifest = await readManifest(r);
  const resolved = resolveModel(types, links, manifest, await unmodelledOf(r, manifest));
  const refuse = async (why: string) => {
    await tx(r, (db) => failModel(db, u.id, why));
    return { proposals: [] };
  };
  if ('failure' in resolved) return refuse(resolved.failure);
  const derived = new Map<string, Awaited<ReturnType<typeof startDerivation.response.parse>>>();
  for (const connectionId of [...new Set(resolved.types.map((t) => t.connectionId))]) {
    derived.set(connectionId, await r.deps.services.call(startDerivation, { body: { connectionId, profile: false, overlap: false } },
      as(r, { idempotencyKey: `fde.${u.id}.derive.${connectionId}` })));
  }
  const questions = await tx(r, (db) => fdeUseCaseQuestionRepo.listForUseCase(db, u.id));
  const statement: Evidence = { type: 'organisation_statement', useCaseId: u.id, questionIds: questions.filter((q) => q.status === 'answered' && q.phase === 'before_build').map((q) => q.id), figuresConfirmed: [] };
  const markings = await markingsOf(r, { connections: [...derived.keys()] });
  const proposals: NewProposal[] = [];
  const named = new Map<string, string>();
  for (const t of resolved.types) {
    const proposal = derived.get(t.connectionId)!;
    const source = (t.body['contributingObjects'] as { sourceObject: string }[])[0]!.sourceObject;
    const d = proposal.decisions.find((x) => x.kind === 'object_type' && x.status === 'undecided'
      && x.definition.contributingObjects.some((c) => c.connectionId === t.connectionId && c.sourceObject === source));
    if (d === undefined) return refuse(`the organisation model would not draft a type from ${source}: it may be decided already, or not derivable`);
    named.set(t.apiName, d.apiName);
    proposals.push({
      kind: 'object_type', payload: { useCaseId: u.id, pieceName: piece.name, ontologyProposalId: proposal.id, decisionId: d.id, apiName: d.apiName, definition: t.body as never },
      evidence: [statement, { type: 'documentation', detail: `drafted for the use case from ${source}; derived from the system's declared structure, corrected to the draft` }],
      confidence: 0.65, verification: { derivation_proposal_id: proposal.id, branch_id: proposal.branchId }, markings,
    });
  }
  for (const l of resolved.links) {
    const route = (l.body['routes'] as { connectionId: string; sourceObject: string; foreignKeyField: string }[])[0]!;
    const proposal = derived.get(route.connectionId)!;
    const d = proposal.decisions.find((x) => x.kind === 'link_type' && x.status === 'undecided'
      && x.definition.routes.some((rt) => rt.sourceObject === route.sourceObject && rt.foreignKeyField === route.foreignKeyField));
    if (d === undefined) return refuse(`the organisation model would not draft a link by ${route.sourceObject}.${route.foreignKeyField}`);
    const from = named.get(String(l.body['from'])) ?? String(l.body['from']);
    const to = named.get(String(l.body['to'])) ?? String(l.body['to']);
    proposals.push({
      kind: 'link_type', payload: { useCaseId: u.id, pieceName: piece.name, ontologyProposalId: proposal.id, decisionId: d.id, apiName: d.apiName, definition: { ...l.body, from, to } as never },
      evidence: [statement, { type: 'foreign_key', detail: `${route.sourceObject}.${route.foreignKeyField}, a key the system declares` }],
      confidence: 0.7, verification: { derivation_proposal_id: proposal.id, branch_id: proposal.branchId }, markings,
    });
  }
  return { proposals };
}

/** ENG-612: the model change could not be proposed: its piece says why; a use case with nothing else to decide stops. */
async function failModel(db: Queryable, useCaseId: string, why: string): Promise<void> {
  const u = await fdeUseCaseRepo.findForUpdate(db, useCaseId);
  if (u === undefined) return;
  const pieces = ((u.build as { pieces?: Piece[] }).pieces ?? []).map((p) => (p.kind === 'model' ? { ...p, status: 'failed' as const, failure: why } : p));
  const other = pieces.some((p) => p.kind !== 'model' && p.proposalId !== null);
  await fdeUseCaseRepo.update(db, useCaseId, { build: { ...(u.build as object), pieces } as never,
    ...(u.status === 'presenting' ? (other ? { status: 'presented' as const } : { status: 'failed' as const, failure: why.slice(0, 2000) }) : {}) });
}

/** ENG-612: after the ontology principal's proposal exists: the model piece knows it, and the use case is presented. */
export async function markModelPresented(db: Queryable, useCaseId: string, proposals: { id: string }[]): Promise<void> {
  const u = await fdeUseCaseRepo.findForUpdate(db, useCaseId);
  if (u === undefined || proposals.length === 0) return;
  const pieces = ((u.build as { pieces?: Piece[] }).pieces ?? []).map((p) => (p.kind === 'model' && p.proposalId === null ? { ...p, proposalId: proposals[0]!.id } : p));
  await fdeUseCaseRepo.update(db, useCaseId, { build: { ...(u.build as object), pieces } as never, ...(u.status === 'presenting' ? { status: 'presented' as const } : {}) });
}

// ----------------------------------------------------------------------------- present

async function presentUseCase(r: RoleContext): Promise<TaskOutcome> {
  const u = await useCaseOf(r);
  if (u.status !== 'presenting') return { proposals: [] };
  if (!await askFirst(r, u)) return { proposals: [] };
  const questions = await tx(r, (db) => fdeUseCaseQuestionRepo.listForUseCase(db, u.id));
  const pieces = ((u.build as { pieces?: Piece[] }).pieces ?? []);
  const proposals: NewProposal[] = [];
  // ENG-626: the pieces that still hold now, checked again; the rest failed, for the gate.
  const held = new Set(pieces.filter((p) => p.kind === 'model' && p.status === 'verified').map((p) => p.name));
  const answered = questions.filter((q) => q.status === 'answered');
  for (const piece of pieces.filter((p) => p.status === 'verified' && (p.kind ?? 'pipeline') === 'pipeline' && p.document !== null)) {
    // Run again: what is proposed is what the data supports now.
    const out = await preview(r, piece.document!);
    if (out.failedStep !== null) continue;
    held.add(piece.name);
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
  // D416: Actions and apps, each checked again against the ontology and the systems as they are now.
  const statement: Evidence = { type: 'organisation_statement', useCaseId: u.id, questionIds: answered.filter((q) => q.phase === 'before_build').map((q) => q.id), figuresConfirmed: [] };
  const later = pieces.filter((p) => p.status === 'verified' && (p.kind === 'action' || p.kind === 'app' || p.kind === 'cron'));
  if (later.length > 0) {
    const manifest = await readManifest(r);
    const actionDrafts = later.filter((p) => p.kind === 'action').map((p) => (p.payload as { draft: ActionDraft }).draft);
    const sources = actionDrafts.length === 0 ? [] : await sourcesFor(r, manifest, actionDrafts.map((d) => d.objectType));
    const proposed = new Map<string, string>();
    for (const piece of later.filter((p) => p.kind === 'action')) {
      const draft = (piece.payload as { draft: ActionDraft }).draft;
      const out = resolveAction(draft, manifest, sources);
      if ('failure' in out) continue;
      held.add(piece.name);
      proposed.set(draft.name, draft.objectType);
      const names = [...new Set(sources.filter((s) => out.connectionIds.includes(s.connection.id)).map((s) => s.name))];
      proposals.push({
        kind: 'action_type', payload: { ...out.payload, useCaseId: u.id, pieceName: piece.name },
        evidence: [statement, { type: 'documentation', detail: `writes earned on ${listing(names)}; every run is staged for approval and can be undone` }],
        confidence: 0.7, verification: { writes_enabled: names.join(', '), properties: out.propertyIds.length, tells: draft.tell },
        markings: await markingsOf(r, { connections: out.connectionIds, objectTypes: out.objectTypeIds, properties: out.propertyIds }),
      });
    }
    // ENG-610: each Cron checked again, and what it would find now counted, over systems still live (51.9).
    for (const piece of later.filter((p) => p.kind === 'cron')) {
      const draft = (piece.payload as { draft: CronDraft }).draft;
      const again = await verifyCron(r, draft, manifest);
      if (again.status !== 'verified') continue;
      const { cron, replay } = again.payload as { cron: ResolvedCron; replay: Replay };
      const type = manifest.objectTypes.find((t) => t.id === cron.objectTypeId)!;
      const connections = [...new Set(type.contributingObjects.map((c) => c.connectionId))];
      const live = await Promise.all(connections.map((connectionId) => r.deps.services.call(getConnection, { params: { connectionId } }, as(r)).then((c) => c.status === 'active', () => false)));
      if (live.some((x) => !x)) continue;
      held.add(piece.name);
      proposals.push({
        kind: 'cron_notify',
        payload: {
          objectSet: cron.definition, objectTypeId: cron.objectTypeId, name: draft.name.slice(0, 200), schedule: cron.schedule, condition: cron.condition, recipients: [],
          useCaseId: u.id, pieceName: piece.name,
        },
        evidence: [statement, { type: 'probe', detail: `${again.rows ?? 0} ${type.pluralName.toLowerCase()} match its conditions now; notify only, never a mutate action` },
          // ENG-611: replayed against the history Silo holds.
          { type: 'history', ...(replay.outcome === 'replayed'
            ? { days: replay.days, would_have_told: replay.met, detail: `replayed over the last ${replay.days} days: it would have told people on ${replay.met}` }
            : { detail: `not replayed: ${replay.reason}`.slice(0, 400) }) }],
        confidence: replay.outcome === 'replayed' ? 0.75 : 0.7,
        verification: { matching_now: again.rows ?? 0, mode: 'notify', sources_active: connections.length,
          ...(replay.outcome === 'replayed' ? { replay_days: replay.days, replay_would_have_told: replay.met } : { replay: 'unavailable' }) },
        markings: await markingsOf(r, { connections, objectTypes: [cron.objectTypeId], properties: cron.propertyIds }),
      });
    }
    for (const piece of later.filter((p) => p.kind === 'app')) {
      const draft = (piece.payload as { draft: AppDraft }).draft;
      const again = await verifyApp(r, draft, manifest, proposed);
      if (again.status !== 'verified') continue;
      held.add(piece.name);
      const built = again.payload as { template: string; bindings: Record<string, unknown>; definition: unknown; ontologyVersion: number; actionPiece?: string; widgets: number; available: number; markings: string[] };
      proposals.push({
        kind: 'studio_app',
        payload: {
          objectTypeId: again.objectTypeIds[0], name: draft.name.slice(0, 200), template: built.template, bindings: built.bindings, definition: built.definition,
          ontologyVersion: built.ontologyVersion, useCaseId: u.id, pieceName: piece.name, ...(built.actionPiece === undefined ? {} : { actionPiece: built.actionPiece }),
        },
        evidence: [statement, { type: 'probe', detail: `Studio validated the monitor against ontology version ${built.ontologyVersion} with no finding; ${built.available} of ${built.widgets} widgets render` }],
        confidence: 0.7, verification: { findings: 0, widgets: built.widgets, available: built.available },
        markings: [...new Set([...await markingsOf(r, { objectTypes: again.objectTypeIds }), ...built.markings])],
      });
    }
  }
  // ENG-626: the release gate, over the contract as it stands and the pieces as they are now. Refused, nothing is
  // proposed and the use case is blocked, saying by what.
  const round = (u.build as { round?: number }).round ?? 1;
  const now = pieces.map((p): Piece => (p.status === 'verified' && !held.has(p.name)
    ? { ...p, status: 'failed', failure: 'it no longer held on the data and systems when it came to be proposed' } : p));
  const passed = await tx(r, async (db) => {
    const fresh = await fdeUseCaseRepo.findForUpdate(db, u.id);
    if (fresh?.status !== 'presenting') return false;
    await recordBuild(db, fresh, round, now, undefined);
    await settle(db, fresh, round, now);
    const gate = await computeGate(db, fresh, round, now, (g, blockers) => recordEvent(db, {
      organisationId: u.organisationId, correlationId: r.task.id, event: 'fde_release_gate_evaluated', engagementId: r.e.id, actor: 'orchestrator',
      resource: { type: 'fde_use_case', id: u.id }, detail: { outcome: g.outcome, round, blockers },
    }));
    if (gate.outcome !== 'passed') return false;
    // ENG-612: the model change is the ontology principal's to put on a branch and propose (49.3): queued for it.
    if (pieces.some((p) => p.kind === 'model' && p.status === 'verified')) await queueUseCaseTask(db, r.e, u.id, 'propose_use_case_model', 'ontology');
    return true;
  });
  return { proposals: passed ? proposals : [] };
}

export const USE_CASE_TASK_RUNNERS: Readonly<Record<string, (r: RoleContext) => Promise<TaskOutcome>>> = {
  compile_use_case: compileUseCase,
  build_use_case: buildUseCase,
  present_use_case: presentUseCase,
  propose_use_case_model: proposeUseCaseModel,
  // ENG-627.
  assure_use_case: assureUseCase,
  verify_use_case: verifyUseCase,
  repair_use_case: repairUseCase,
};

/** After present_use_case's proposals exist: each piece knows its proposal, and the use case is presented. */
export async function markPresented(db: Queryable, useCaseId: string, proposals: { id: string; payload: unknown }[]): Promise<void> {
  const u = await fdeUseCaseRepo.findForUpdate(db, useCaseId);
  if (u === undefined || u.status !== 'presenting') return;
  // ENG-612: a model change still to be proposed by the ontology principal: presented when it is.
  const awaitingModel = ((u.build as { pieces?: Piece[] }).pieces ?? []).some((p) => p.kind === 'model' && p.status === 'verified' && p.proposalId === null);
  if (proposals.length === 0 && awaitingModel) return;
  if (proposals.length === 0) {
    await fdeUseCaseRepo.update(db, useCaseId, { status: 'failed', failure: 'when it came to be proposed, nothing it built held on the data and systems any more: build it again' });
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
