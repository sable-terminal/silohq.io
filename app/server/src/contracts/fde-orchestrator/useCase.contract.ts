// Use cases (D325; Tommy: "The AI needs to physcially ask users questions whilst building to
// ensure it comes out correct"). A person describes a use case in their own words; the AI FDE,
// as its Application principal and within the engagement's budgets, breaks it into the building
// blocks (pipelines and their steps: series, windows, as-of joins, traversals, what-if,
// optimisation, code, version matching), names what the connected data lacks, and asks the
// people who know the business what it cannot know, waiting for their answers. Asked to build,
// it drafts each pipeline from those answers, runs it (a preview, nothing kept), and puts each
// figure it computed to a person ("is this right?"). Once they confirm, each pipeline is a
// proposal in the engagement's queue, its evidence the answers and the figures confirmed;
// accepting it saves the pipeline as the person who accepted it.
//
// Who may do what: describing one is fde.engage or fde.confirm (it spends the engagement's
// budget); reading is fde.view; a question is answered by the person it is asked of or by the
// person who described the use case, who also passes a question to someone who knows, asks for
// the build and abandons it (as may fde.engage).
//
// ENG-626: the requirements contract. Compiling a use case proposes its requirements (REQ-001 …): each an objective,
// a function, a constraint, a non-functional requirement or a success criterion, in the organisation's words, quoted,
// found in the data or assumed, mandatory or optional, with acceptance criteria and how each is decided (Silo's own
// checks of what is built, a figure a person confirms, or a person saying it does this). A person confirms each before
// anything is built, and may add, amend, withdraw or waive one with a reason; none is ever deleted, and every change is
// a version. Who may withdraw, waive or change one depends on whose responsibility it touches (decision 5): the
// business's is the use case's owner's (the person who described it, or fde.engage); security's needs
// fde.requirement_security; administration's needs fde.requirement_administration; a platform security control is
// never withdrawn or waived. A build says which requirements each piece delivers, and the platform records what it
// found (implemented, verified, failed, blocked) round by round. Before anything is proposed, the platform computes the
// release gate: every mandatory requirement verified in this round, withdrawn or waived, else the use case is blocked
// and says by what. An accepted piece is recorded as the artefact version that delivers its requirements, so a change
// months later finds the requirements it affects and the checks to run again.
//
// ENG-627: independent assurance. Asked to build, the assurance FDE (its own principal, which may only test and record
// verdicts) first reviews the contract for depth along ten dimensions (what is missing is put to the owner as
// requirements, before anything is built), then writes acceptance tests from the person's words and the contract,
// never from what the engineering FDE designs: each its own computation of the answer from the records. After the
// build, the platform runs them against what was built; a failure is classed by cause, and only the failing piece goes
// back to the engineering FDE to repair (never the test or its answer), within capped attempts; the same failure twice
// is a blocker. A requirement is verified only with an independent check passed: an assurance test, or a person's
// confirmation. No one changes a test.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { pipelineDocument } from '../workspace/pipeline.contract.ts';
import { PROPOSAL_STATUSES } from './engagement.contract.ts';

const CALLERS = ['gateway'] as const;

export const USE_CASE_STATUSES = [
  'compiling', 'asking', 'ready', 'assuring', 'building', 'verifying', 'repairing', 'confirming', 'presenting', 'presented', 'blocked', 'failed', 'abandoned',
] as const;
/** ENG-627: the ten dimensions the assurance FDE reviews a contract's depth along. */
export const DEPTH_DIMENSIONS = [
  'functional_depth', 'operational_depth', 'exception_handling', 'integration', 'data_integrity', 'user_experience', 'autonomy', 'resilience',
  'maintainability', 'business_value',
] as const;
/** ENG-627: why a check failed, as the repair is decided by it. */
export const FAILURE_CLASSES = ['understanding', 'design', 'implementation', 'data', 'permission', 'infrastructure'] as const;
/** The building blocks a use case is made of: never a feature for one scenario. */
export const BUILDING_BLOCKS = [
  'pipeline', 'series', 'window', 'as_of_join', 'traverse', 'what_if', 'optimise', 'code', 'version_match', 'aggregate', 'join', 'action', 'cron', 'app',
  // D383: values read from text by Silo's AI.
  'extract',
  // ENG-622: one of the organisation's registered blocks, reused.
  'block',
] as const;
export const ANSWER_KINDS = ['text', 'number', 'choice', 'yes_no'] as const;

export const REQUIREMENT_KINDS = ['objective', 'functional', 'constraint', 'non_functional', 'success_criterion'] as const;
export const REQUIREMENT_SOURCES = ['quoted', 'data', 'assumed'] as const;
export const REQUIREMENT_PRIORITIES = ['mandatory', 'optional'] as const;
export const REQUIREMENT_CONCERNS = ['business', 'security', 'administration', 'regulatory', 'platform_control'] as const;
export const REQUIREMENT_STATUSES = ['proposed', 'confirmed', 'implemented', 'verified', 'blocked', 'failed', 'withdrawn', 'waived'] as const;
/** How an acceptance criterion is decided: Silo's own checks of what is built, a figure a person confirms, or a person. */
export const CRITERION_CHECKS = ['build', 'figure', 'person'] as const;
export const ARTEFACT_KINDS = ['pipeline', 'app', 'action_type', 'cron', 'object_type', 'link_type'] as const;

export const acceptanceCriterion = z.object({ criterion: z.string().trim().min(1).max(500), check: z.enum(CRITERION_CHECKS) });

export const requirementView = z.object({
  id: z.uuid(),
  useCaseId: z.uuid(),
  /** REQ-001. */
  ref: z.string(),
  version: z.int(),
  kind: z.enum(REQUIREMENT_KINDS),
  statement: z.string(),
  source: z.enum(REQUIREMENT_SOURCES),
  /** A quoted requirement's own words, as the person wrote them. */
  quote: z.string().nullable(),
  priority: z.enum(REQUIREMENT_PRIORITIES),
  concern: z.enum(REQUIREMENT_CONCERNS),
  status: z.enum(REQUIREMENT_STATUSES),
  /** Why its latest change: a person's reason, or what the platform found. */
  reason: z.string().nullable(),
  /** Each criterion, and how it was decided in the latest build round (null: not yet). */
  acceptance: z.array(acceptanceCriterion.extend({ result: z.enum(['passed', 'failed']).nullable() })),
  /** The questions whose answers decide it. */
  decisions: z.array(z.uuid()),
  /** What the latest build round made for it. */
  implementedBy: z.array(z.object({ piece: z.string(), kind: z.enum(['pipeline', 'app', 'action', 'cron', 'model']) })),
  /** ENG-627: who raised it: the person, the engineering FDE compiling it, or the assurance FDE reviewing its depth. */
  raisedBy: z.enum(['person', 'engineering', 'assurance']),
  /**
   * ENG-627: the assurance FDE's tests of it, and their verdicts in the latest build round. ENG-628: an app test's latest
   * run in the cell's browser, in words: who it ran as (a role), each step and how it ended, and whether screenshots and a
   * trace were kept against the version it operated.
   */
  tests: z.array(z.object({
    id: z.uuid(), criterion: z.int(), statement: z.string(), result: z.enum(['passed', 'failed']).nullable(), why: z.string().nullable(),
    kind: z.enum(['known_answer', 'app']),
    run: z.object({
      outcome: z.enum(['passed', 'failed', 'unavailable']), statement: z.string(), role: z.string().nullable(), piece: z.string(),
      steps: z.array(z.object({ did: z.string(), outcome: z.enum(['done', 'failed', 'refused', 'skipped']), detail: z.string().nullable() })),
      consoleErrors: z.int(), evidence: z.boolean(), at: z.iso.datetime({ offset: true }),
    }).nullable(),
  })),
  changedAt: z.iso.datetime({ offset: true }),
});
export type RequirementView = z.infer<typeof requirementView>;

export const gateView = z.object({
  id: z.uuid(),
  round: z.int(),
  outcome: z.enum(['passed', 'refused']),
  evaluatedAt: z.iso.datetime({ offset: true }),
  /** Each mandatory requirement that held it, and why. */
  blockers: z.array(z.object({ requirementId: z.uuid(), ref: z.string(), status: z.enum(REQUIREMENT_STATUSES), why: z.string() })),
});

export const useCaseQuestionView = z.object({
  id: z.uuid(),
  useCaseId: z.uuid(),
  ordinal: z.int(),
  /** Asked before anything is built, of a figure the build computed, or (ENG-626) whether what was built does what a requirement says. */
  phase: z.enum(['before_build', 'figure', 'acceptance']),
  askedOf: z.uuid(),
  question: z.string(),
  /** What the answer decides in what is built. */
  purpose: z.string(),
  answerKind: z.enum(ANSWER_KINDS),
  options: z.array(z.string()),
  /** A figure question's figure: the pipeline, the measure and the value Silo computed. */
  figure: z.object({ pipeline: z.string(), measure: z.string(), value: recordValue(z.union([z.number(), z.string(), z.boolean(), z.null()])) }).nullable(),
  required: z.boolean(),
  status: z.enum(['open', 'answered', 'withdrawn']),
  answer: recordValue(z.union([z.string(), z.number(), z.boolean()])).nullable(),
  answeredBy: z.uuid().nullable(),
  answeredAt: z.iso.datetime({ offset: true }).nullable(),
  /** ENG-626: the requirement (and its criterion, from 1) the answer decides, where it decides one. */
  requirementId: z.uuid().nullable(),
  criterion: z.int().nullable(),
});

export const useCasePlan = z.object({
  summary: z.string(),
  blocks: z.array(z.object({ block: z.enum(BUILDING_BLOCKS), purpose: z.string(), uses: z.array(z.string()) })),
  gaps: z.array(z.object({ what: z.string(), why: z.string() })),
});

/**
 * What a build makes (D416): pipelines, and what people then do with them: an app that tracks it (a monitor over a
 * type, carrying an Action's button once that Action is accepted) and Actions that fix it (properties set, staged for
 * approval, undone like any change). An app or Action is verified as Studio and the Action's checks would take it.
 * ENG-610: and a Cron that tells people when records meet its conditions (notify only), counted against the data now.
 * ENG-612: and the object types and links for records the model lacks, one change a person accepts as one.
 */
export const PIECE_KINDS = ['pipeline', 'app', 'action', 'cron', 'model'] as const;

export const useCasePiece = z.object({
  name: z.string(),
  purpose: z.string(),
  kind: z.enum(PIECE_KINDS),
  /** An app's or an Action's: what it is, in words (the columns it shows; what it sets, on what). */
  summary: z.string().nullable(),
  status: z.enum(['verified', 'failed']),
  /** The preview's row count, where it ran. */
  rows: z.int().nullable(),
  failure: z.string().nullable(),
  proposalId: z.uuid().nullable(),
  /** ENG-561: where its proposal stands (decided or not), so what is left to do is said where the fix is followed. */
  proposalStatus: z.enum(PROPOSAL_STATUSES).nullable(),
  document: pipelineDocument.nullable(),
});

export const useCaseView = z.object({
  id: z.uuid(),
  engagementId: z.uuid(),
  requestedBy: z.uuid(),
  description: z.string(),
  status: z.enum(USE_CASE_STATUSES),
  failure: z.string().nullable(),
  plan: useCasePlan.nullable(),
  pieces: z.array(useCasePiece),
  questions: z.array(useCaseQuestionView),
  /** ENG-626: its requirements contract, in number order (withdrawn and waived ones included). */
  requirements: z.array(requirementView),
  /** ENG-626: the release gate it was last measured against. */
  gate: gateView.nullable(),
  /** ENG-627: the assurance FDE's review of the contract's depth, and the requirements it raised. */
  depth: z.object({
    dimensions: z.array(z.object({ dimension: z.enum(DEPTH_DIMENSIONS), adequate: z.boolean(), note: z.string() })),
    raised: z.array(z.string()),
    reviewedAt: z.iso.datetime({ offset: true }),
  }).nullable(),
  /** ENG-561: the finding it was asked for from ("Fix it"), where it was. */
  findingId: z.uuid().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type UseCaseView = z.infer<typeof useCaseView>;

const useCaseParam = z.strictObject({ useCaseId: z.uuid() });
const questionParam = z.strictObject({ questionId: z.uuid() });

export const describeUseCase = defineContract({
  service: 'fde-orchestrator', name: 'describeUseCase', method: 'POST', path: '/v1/fde/engagements/:engagementId/use-cases', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params: z.strictObject({ engagementId: z.uuid() }),
  body: z.strictObject({
    description: z.string().trim().min(10).max(4_000),
    /** ENG-561: asked for from a finding ("Fix it"): read as the person (they must see it), and the fix followed from it. */
    findingId: z.uuid().optional(),
  }),
  response: useCaseView, status: 201,
});

/**
 * ENG-561: the fix each finding has, where one was asked for from it: the latest not abandoned, found by what the finding
 * is about (the same from run to run, a run stating its findings afresh) or, for one raised before that was kept, its id.
 */
export const listFindingFixes = defineContract({
  service: 'fde-orchestrator', name: 'listFindingFixes', method: 'POST', path: '/v1/fde/finding-fixes', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ findings: z.array(z.strictObject({ findingId: z.uuid(), subject: z.uuid().nullable() })).min(1).max(100) }),
  response: z.object({ fixes: z.array(z.object({ findingId: z.uuid(), useCase: useCaseView })) }),
  maxBodyBytes: 16_384,
});

export const listUseCases = defineContract({
  service: 'fde-orchestrator', name: 'listUseCases', method: 'GET', path: '/v1/fde/engagements/:engagementId/use-cases', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ engagementId: z.uuid() }),
  response: z.object({ useCases: z.array(useCaseView) }),
});

export const getUseCase = defineContract({
  service: 'fde-orchestrator', name: 'getUseCase', method: 'GET', path: '/v1/fde/use-cases/:useCaseId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: useCaseParam,
  response: useCaseView,
});

/** The questions waiting on the caller, across use cases. */
export const listMyUseCaseQuestions = defineContract({
  service: 'fde-orchestrator', name: 'listMyUseCaseQuestions', method: 'GET', path: '/v1/fde/use-case-questions', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  response: z.object({ questions: z.array(useCaseQuestionView.extend({ description: z.string() })) }),
});

export const answerUseCaseQuestion = defineContract({
  service: 'fde-orchestrator', name: 'answerUseCaseQuestion', method: 'POST', path: '/v1/fde/use-case-questions/:questionId/answer', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: questionParam,
  body: z.strictObject({ answer: z.union([z.string().trim().min(1).max(2_000), z.number(), z.boolean()]) }),
  response: useCaseView,
});

/** A question passed to someone who knows; they are told. */
export const assignUseCaseQuestion = defineContract({
  service: 'fde-orchestrator', name: 'assignUseCaseQuestion', method: 'POST', path: '/v1/fde/use-case-questions/:questionId/assignee', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: questionParam,
  body: z.strictObject({ membershipId: z.uuid() }),
  response: useCaseView,
});

/** The build asked for once every required question is answered (or again, after a figure was said to be wrong). */
export const buildUseCase = defineContract({
  service: 'fde-orchestrator', name: 'buildUseCase', method: 'POST', path: '/v1/fde/use-cases/:useCaseId/builds', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: useCaseParam,
  response: useCaseView,
});

export const abandonUseCase = defineContract({
  service: 'fde-orchestrator', name: 'abandonUseCase', method: 'POST', path: '/v1/fde/use-cases/:useCaseId/abandonment', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: useCaseParam,
  response: useCaseView,
});

// ----------------------------------------------------------------------------- the requirements contract (ENG-626)

const requirementParam = z.strictObject({ requirementId: z.uuid() });
const reason = z.string().trim().min(3).max(2_000);

/** Requirements confirmed as they stand, each at the version the person read; a withdrawn or waived one is reinstated. */
export const confirmUseCaseRequirements = defineContract({
  service: 'fde-orchestrator', name: 'confirmUseCaseRequirements', method: 'POST', path: '/v1/fde/use-cases/:useCaseId/requirement-confirmations', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: useCaseParam,
  body: z.strictObject({ requirements: z.array(z.strictObject({ id: z.uuid(), version: z.int().min(1) })).min(1).max(100) }),
  response: useCaseView,
});

/** A requirement a person adds, in their own words: confirmed as they add it. */
export const addUseCaseRequirement = defineContract({
  service: 'fde-orchestrator', name: 'addUseCaseRequirement', method: 'POST', path: '/v1/fde/use-cases/:useCaseId/requirements', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params: useCaseParam,
  body: z.strictObject({
    kind: z.enum(REQUIREMENT_KINDS), statement: z.string().trim().min(3).max(2_000), priority: z.enum(REQUIREMENT_PRIORITIES),
    concern: z.enum(REQUIREMENT_CONCERNS).exclude(['platform_control']), acceptance: z.array(acceptanceCriterion).min(1).max(10),
  }),
  response: useCaseView, status: 201,
});

/** A requirement changed by a person, from the version they read, with why: confirmed as they change it. */
export const amendUseCaseRequirement = defineContract({
  service: 'fde-orchestrator', name: 'amendUseCaseRequirement', method: 'POST', path: '/v1/fde/requirements/:requirementId/versions', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: requirementParam,
  body: z.strictObject({
    version: z.int().min(1), reason,
    kind: z.enum(REQUIREMENT_KINDS).optional(), statement: z.string().trim().min(3).max(2_000).optional(), priority: z.enum(REQUIREMENT_PRIORITIES).optional(),
    concern: z.enum(REQUIREMENT_CONCERNS).exclude(['platform_control']).optional(), acceptance: z.array(acceptanceCriterion).min(1).max(10).optional(),
  }),
  response: useCaseView,
});

/** No longer wanted: kept, with the person's reason. */
export const withdrawUseCaseRequirement = defineContract({
  service: 'fde-orchestrator', name: 'withdrawUseCaseRequirement', method: 'POST', path: '/v1/fde/requirements/:requirementId/withdrawal', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: requirementParam,
  body: z.strictObject({ version: z.int().min(1), reason }),
  response: useCaseView,
});

/** Still wanted, but released without it: a mandatory requirement only, by someone who may, with their reason. */
export const waiveUseCaseRequirement = defineContract({
  service: 'fde-orchestrator', name: 'waiveUseCaseRequirement', method: 'POST', path: '/v1/fde/requirements/:requirementId/waiver', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: requirementParam,
  body: z.strictObject({ version: z.int().min(1), reason }),
  response: useCaseView,
});

const versionView = z.object({
  version: z.int(), kind: z.enum(REQUIREMENT_KINDS), statement: z.string(), source: z.enum(REQUIREMENT_SOURCES), quote: z.string().nullable(),
  priority: z.enum(REQUIREMENT_PRIORITIES), concern: z.enum(REQUIREMENT_CONCERNS), status: z.enum(REQUIREMENT_STATUSES),
  acceptance: z.array(acceptanceCriterion), change: z.string(), reason: z.string().nullable(), actor: z.enum(['fde', 'person', 'platform']),
  changedBy: z.uuid().nullable(), round: z.int().nullable(), createdAt: z.iso.datetime({ offset: true }),
});
const linkView = z.object({
  kind: z.enum(['decision', 'implemented_by', 'applied_as']), requirementVersion: z.int(), questionId: z.uuid().nullable(), round: z.int().nullable(),
  piece: z.string().nullable(), pieceKind: z.string().nullable(), proposalId: z.uuid().nullable(),
  artefactKind: z.enum(ARTEFACT_KINDS).nullable(), artefactId: z.uuid().nullable(), artefactVersion: z.int().nullable(), createdAt: z.iso.datetime({ offset: true }),
});
const verificationView = z.object({
  id: z.uuid(), requirementVersion: z.int(), criterion: z.int(), method: z.enum([...CRITERION_CHECKS, 'test']), round: z.int(), result: z.enum(['passed', 'failed']),
  questionId: z.uuid().nullable(), decidedBy: z.uuid().nullable(), testId: z.uuid().nullable(), recordedAt: z.iso.datetime({ offset: true }),
});

/** A requirement's whole history: every version, what it rests on and what delivers it, how it was checked, and the gates. */
export const getRequirementTrace = defineContract({
  service: 'fde-orchestrator', name: 'getRequirementTrace', method: 'GET', path: '/v1/fde/requirements/:requirementId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: requirementParam,
  response: z.object({
    requirement: requirementView, versions: z.array(versionView), links: z.array(linkView), verifications: z.array(verificationView),
    gates: z.array(z.object({ id: z.uuid(), round: z.int(), outcome: z.enum(['passed', 'refused']), satisfied: z.boolean(), evaluatedAt: z.iso.datetime({ offset: true }) })),
  }),
});

/**
 * What an artefact was accepted to deliver: the requirements it implements, at the version it was accepted at, and the
 * checks that verified them, to run again after a change.
 */
export const listAffectedRequirements = defineContract({
  // workspace (C.H.A.O.S stage 10): a pipeline delivering a use case's requirements is never updated without its owner.
  service: 'fde-orchestrator', name: 'listAffectedRequirements', method: 'GET', path: '/v1/fde/affected-requirements', callers: [...CALLERS, 'workspace'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ artefactKind: z.enum(ARTEFACT_KINDS), artefactId: z.uuid() }),
  response: z.object({
    requirements: z.array(z.object({
      requirement: requirementView, useCaseId: z.uuid(), description: z.string(), artefactVersion: z.int().nullable(),
      /** The criteria to decide again, and how each was decided when it was accepted. */
      checks: z.array(z.object({ criterion: z.int(), statement: z.string(), check: z.enum(CRITERION_CHECKS), lastResult: z.enum(['passed', 'failed']).nullable() })),
    })),
  }),
});
