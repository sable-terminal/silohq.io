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

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { pipelineDocument } from '../workspace/pipeline.contract.ts';
import { PROPOSAL_STATUSES } from './engagement.contract.ts';

const CALLERS = ['gateway'] as const;

export const USE_CASE_STATUSES = ['compiling', 'asking', 'ready', 'building', 'confirming', 'presenting', 'presented', 'failed', 'abandoned'] as const;
/** The building blocks a use case is made of: never a feature for one scenario. */
export const BUILDING_BLOCKS = [
  'pipeline', 'series', 'window', 'as_of_join', 'traverse', 'what_if', 'optimise', 'code', 'version_match', 'aggregate', 'join', 'action', 'cron', 'app',
  // D383: values read from text by Silo's AI.
  'extract',
  // ENG-622: one of the organisation's registered blocks, reused.
  'block',
] as const;
export const ANSWER_KINDS = ['text', 'number', 'choice', 'yes_no'] as const;

export const useCaseQuestionView = z.object({
  id: z.uuid(),
  useCaseId: z.uuid(),
  ordinal: z.int(),
  /** Asked before anything is built, or of a figure the build computed. */
  phase: z.enum(['before_build', 'figure']),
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
