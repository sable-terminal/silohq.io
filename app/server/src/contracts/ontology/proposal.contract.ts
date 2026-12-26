// Branches, proposals and derivation (spec 22, 25.3 to 25.6).
//
// open branch -> commit changes -> submit proposal (change classes and impact computed)
// -> approve (ontology.confirm, never the author; ontology.manage too when breaking) ->
// merge (ontology.merge, after a rebase onto main's head, with the impact re-checked) ->
// a new main version.
//
// Derivation proposes from a connection's declared schema onto its own branch. A person
// holding ontology.confirm accepts, corrects or rejects each decision; what they accept is
// committed with them as its confirmer, and merged like any proposal.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { backgroundJobView } from '../workspace/backgroundJob.contract.ts';
import { linkTypeDefinition, objectTypeDefinition, WRITERS } from './element.contract.ts';
import { apiName, READERS, versionView } from './manifest.contract.ts';

export const CHANGE_CLASSES = ['additive', 'compatible', 'breaking'] as const;
export type ChangeClass = (typeof CHANGE_CLASSES)[number];
export const ELEMENT_KINDS = ['object_type', 'link_type', 'shared_property', 'interface', 'function', 'metric'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];
export const IMPACT_EFFECTS = ['unaffected', 'results_may_differ', 'will_fail'] as const;

export const branchView = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(['main', 'working', 'derivation', 'scenario']),
  status: z.enum(['open', 'merged', 'abandoned']),
  baseVersionId: z.uuid().nullable(),
  headVersionId: z.uuid().nullable(),
  ownerMembershipId: z.uuid().nullable(),
  /** The base is no longer main's head: rebase before merge. */
  behindMain: z.boolean(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
});
export type BranchView = z.infer<typeof branchView>;

/** One element the branch changes, with its class (spec 25.5) and what made it so. */
export const changeView = z.object({
  kind: z.enum(ELEMENT_KINDS),
  id: z.uuid(),
  apiName,
  /** retire: the element leaves the vocabulary (a rollback to a version without it, spec 25.8). */
  operation: z.enum(['create', 'change', 'retire']),
  changeClass: z.enum(CHANGE_CLASSES),
  /** Machine codes for the review page: property_added, property_type_changed, route_removed... */
  notes: z.array(z.string()),
});
export type ChangeView = z.infer<typeof changeView>;

/**
 * Dependants of the changed elements and the effect on them (spec 25.6). Counts only: a
 * dependant is named to a reviewer only once its owning service can say the reviewer may
 * see it.
 */
export const impactView = z.object({
  againstVersionId: z.uuid(),
  total: z.int().min(0),
  byEffect: z.record(z.enum(IMPACT_EFFECTS), z.int().min(0)),
  byKind: z.record(z.string(), z.int().min(0)),
  elements: z.array(z.object({ kind: z.enum(ELEMENT_KINDS), id: z.uuid(), effect: z.enum(IMPACT_EFFECTS), dependants: z.int().min(0) })),
});
export type ImpactView = z.infer<typeof impactView>;

export const evidenceView = z.object({
  source: z.enum(['schema', 'declared_fk', 'naming', 'template', 'profile', 'overlap']),
  /** A closed code with schema names (object and field names), never a value. */
  detail: z.string().max(300),
});

const objectTypeProposal = objectTypeDefinition.omit({ expectedHeadVersionId: true });
const linkTypeProposal = linkTypeDefinition.omit({ expectedHeadVersionId: true });

export const decisionView = z.discriminatedUnion('kind', [
  z.object({
    id: z.uuid(), kind: z.literal('object_type'), apiName, confidence: z.number().min(0).max(1), evidence: z.array(evidenceView),
    status: z.enum(['undecided', 'accepted', 'corrected', 'rejected']), definition: objectTypeProposal,
    /** The concept template that named it (spec 22.7), recorded on the type when it is confirmed. */
    templateId: z.uuid().optional(),
    /**
     * ENG-665: a join to a type that exists, waiting: the types made for its records in the meantime, which confirming it
     * retires in the same version so each record feeds one type, and how many things are built on each (saved views,
     * pipelines, sets and the like), which then need the joined type instead. Worked out when the proposal is read.
     */
    replaces: z.array(z.object({ objectTypeId: z.uuid(), apiName, displayName: z.string(), dependants: z.number().int().min(0) })).optional(),
  }),
  z.object({
    id: z.uuid(), kind: z.literal('link_type'), apiName, confidence: z.number().min(0).max(1), evidence: z.array(evidenceView),
    status: z.enum(['undecided', 'accepted', 'corrected', 'rejected']), definition: linkTypeProposal,
  }),
]);
export type DecisionView = z.infer<typeof decisionView>;

export const approvalView = z.object({
  membershipId: z.uuid(),
  permission: z.enum(['ontology.confirm', 'ontology.manage', 'ontology.mark']),
  approvedAt: z.string(),
});

export const proposalView = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  origin: z.enum(['person', 'derivation', 'ai_fde', 'rollback']),
  status: z.enum(['draft', 'in_review', 'approved', 'merged', 'rejected', 'withdrawn']),
  highestChangeClass: z.enum(CHANGE_CLASSES),
  authorMembershipId: z.uuid().nullable(),
  authorServicePrincipalId: z.uuid().nullable(),
  changes: z.array(changeView),
  /** Derivation proposals: each proposed decision, as the confirming person sees it. */
  decisions: z.array(decisionView),
  impact: impactView.nullable(),
  impactComputedAt: z.string().nullable(),
  /** Approvals of this proposal; a changed diff opens a new proposal, so none carry over. */
  approvals: z.array(approvalView),
  /** What merge still needs. */
  requires: z.object({ confirm: z.boolean(), manage: z.boolean() }),
  /** D375: whether a second person must confirm and approve it (types drafted from a system a super admin has set so), and that system. */
  secondReviewer: z.object({ required: z.boolean(), system: z.string().nullable() }),
  /** A derivation's connection, so a page can point at the proposal already waiting for a system. */
  sourceConnectionId: z.uuid().nullable(),
  submittedAt: z.string().nullable(),
  decidedAt: z.string().nullable(),
  mergedBy: z.uuid().nullable(),
  mergedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ProposalView = z.infer<typeof proposalView>;

const branchParam = z.strictObject({ branchId: z.uuid() });
const proposalParam = z.strictObject({ proposalId: z.uuid() });

export const openBranch = defineContract({
  // compile: a person's own metric proposed to the organisation (their own model, stage 6).
  service: 'ontology', name: 'openBranch', method: 'POST', path: '/v1/ontology/branches', callers: [...WRITERS, 'compile'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ name: z.string().trim().min(1).max(100).refine((n) => n.toLowerCase() !== 'main', 'main is reserved') }),
  response: branchView, status: 201, maxBodyBytes: 4096,
});

export const listBranches = defineContract({
  service: 'ontology', name: 'listBranches', method: 'GET', path: '/v1/ontology/branches', callers: READERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ status: z.enum(['open', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(500).default(100) }),
  response: z.object({ branches: z.array(branchView) }),
});

export const getBranch = defineContract({
  service: 'ontology', name: 'getBranch', method: 'GET', path: '/v1/ontology/branches/:branchId', callers: READERS,
  context: 'organisation', idempotency: 'none', params: branchParam, response: branchView,
});

/** What the branch changes against its base, with change classes: the diff a proposal will carry. */
export const getBranchChanges = defineContract({
  service: 'ontology', name: 'getBranchChanges', method: 'GET', path: '/v1/ontology/branches/:branchId/changes', callers: READERS,
  context: 'organisation', idempotency: 'none', params: branchParam,
  response: z.object({ changes: z.array(changeView), highestChangeClass: z.enum(CHANGE_CLASSES).nullable() }),
});

export const abandonBranch = defineContract({
  service: 'ontology', name: 'abandonBranch', method: 'POST', path: '/v1/ontology/branches/:branchId/abandon', callers: WRITERS,
  context: 'organisation', idempotency: 'none', params: branchParam, response: branchView,
});

/**
 * Re-applies the branch's changes onto main's head (spec 25.3). An element changed on both
 * since the base is a conflict: without a resolution for it ('branch' keeps the branch's
 * version, 'main' drops the branch's change) nothing is written and the conflicts are
 * returned.
 */
export const rebaseBranch = defineContract({
  service: 'ontology', name: 'rebaseBranch', method: 'POST', path: '/v1/ontology/branches/:branchId/rebase', callers: WRITERS,
  context: 'organisation', idempotency: 'none', params: branchParam,
  body: z.strictObject({ resolutions: z.record(z.uuid(), z.enum(['branch', 'main'])).default({}) }),
  response: z.object({
    rebased: z.boolean(),
    branch: branchView,
    version: versionView.nullable(),
    conflicts: z.array(z.object({ kind: z.enum(ELEMENT_KINDS), id: z.uuid(), apiName })),
  }),
  maxBodyBytes: 32 * 1024,
});

export const submitProposal = defineContract({
  service: 'ontology', name: 'submitProposal', method: 'POST', path: '/v1/ontology/branches/:branchId/proposals', callers: [...WRITERS, 'compile'],
  context: 'organisation', idempotency: 'keyed', params: branchParam,
  body: z.strictObject({ title: z.string().trim().min(1).max(200), description: z.string().trim().max(4_000).optional() }),
  response: proposalView, status: 201, maxBodyBytes: 8192,
});

export const listProposals = defineContract({
  service: 'ontology', name: 'listProposals', method: 'GET', path: '/v1/ontology/proposals', callers: READERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    status: z.enum(['open', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
  response: z.object({ proposals: z.array(proposalView) }),
});

export const getProposal = defineContract({
  service: 'ontology', name: 'getProposal', method: 'GET', path: '/v1/ontology/proposals/:proposalId', callers: READERS,
  context: 'organisation', idempotency: 'none', params: proposalParam, response: proposalView,
});

export const approveProposal = defineContract({
  service: 'ontology', name: 'approveProposal', method: 'POST', path: '/v1/ontology/proposals/:proposalId/approvals', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: proposalParam,
  body: z.strictObject({ permission: z.enum(['ontology.confirm', 'ontology.manage']) }),
  response: proposalView, maxBodyBytes: 1024,
});

export const rejectProposal = defineContract({
  service: 'ontology', name: 'rejectProposal', method: 'POST', path: '/v1/ontology/proposals/:proposalId/reject', callers: ['gateway'],
  context: 'organisation', idempotency: 'none', params: proposalParam, response: proposalView,
});

export const withdrawProposal = defineContract({
  service: 'ontology', name: 'withdrawProposal', method: 'POST', path: '/v1/ontology/proposals/:proposalId/withdraw', callers: WRITERS,
  context: 'organisation', idempotency: 'none', params: proposalParam, response: proposalView,
});

export const mergeProposal = defineContract({
  // fde-orchestrator merges what a person accepted from an AI FDE proposal, as that person (spec 49.6).
  service: 'ontology', name: 'mergeProposal', method: 'POST', path: '/v1/ontology/proposals/:proposalId/merge', callers: ['gateway', 'fde-orchestrator'],
  context: 'organisation', idempotency: 'keyed', params: proposalParam,
  response: z.object({ proposal: proposalView, version: versionView }),
});

/** Derivation from a connection's declared schema (spec 22.2): proposals on a derivation branch. */
export const startDerivation = defineContract({
  // discovery: a promoted finding's structure enters derivation and confirmation (spec 19.4).
  service: 'ontology', name: 'startDerivation', method: 'POST', path: '/v1/ontology/derivations', callers: [...WRITERS, 'discovery'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    connectionId: z.uuid(),
    /** Profile the connection's fields first (spec 22.2, 22.3); default true. */
    profile: z.boolean().optional(),
    /** Count value overlap with the types other systems feed (spec 22.4); default true. */
    overlap: z.boolean().optional(),
  }),
  response: proposalView, status: 201, maxBodyBytes: 1024,
});

/**
 * D379, the ontology made automatically: a connection's source objects that no type reads yet drafted as types, decided,
 * approved and applied as the person who asks, in one step; left for review, saying why, where a second person is required
 * (D375), the person may not decide and apply, or it changes what exists.
 */
export const deriveAndApply = defineContract({
  service: 'ontology', name: 'deriveAndApply', method: 'POST', path: '/v1/ontology/automatic-derivations',
  // workspace: a table kept by a pipeline made an object type (D385).
  callers: ['gateway', 'connector-builder', 'fde-orchestrator', 'workspace'],
  // A retry finds the objects the first call made types of, and makes nothing again (nothing_new).
  context: 'organisation', idempotency: 'none',
  // ENG-657: making a connection's types reads its values and compares them with up to 30 other systems', live, then
  // every indexed system's through the fingerprint index; past a few dozen systems that is well beyond the default 10
  // seconds. Bounded as the map's own tests are.
  timeoutMs: 125_000,
  body: z.strictObject({
    connectionId: z.uuid(),
    /**
     * The person's own choices where they made them (a connection's object types confirmed when it was connected): per
     * source object, whether it becomes a type at all, what one is called, and the fields that tell one apart. An object
     * not named here is decided as Silo would.
     */
    choices: z.array(z.strictObject({
      object: z.string().min(1).max(200), accept: z.boolean(),
      displayName: z.string().trim().min(1).max(200).optional(), identifier: z.array(z.string().min(1).max(500)).min(1).max(10).optional(),
      /** D401: a field holding the Silo id of the record each row was read from (a table kept from text): it points at that type's objects. */
      readFrom: z.strictObject({ field: z.string().min(1).max(500), objectTypeId: z.uuid() }).optional(),
    })).max(200).optional(),
    /**
     * Their own model, stage 5: the caller's own Import Silo's connection, made kinds of thing as theirs alone (under
     * member.own_data; never joined or linked to the organisation's), called by this name.
     */
    personal: z.strictObject({ displayName: z.string().trim().min(1).max(200) }).optional(),
  }).refine((b) => b.personal === undefined || b.choices === undefined, 'a person\'s own data is named, not chosen among'),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('applied'), proposal: proposalView, version: versionView, followUpProposalId: z.uuid().nullable() }),
    z.object({ outcome: z.literal('nothing_new') }),
    z.object({ outcome: z.literal('awaiting_review'), proposal: proposalView, reason: z.enum(['second_reviewer', 'not_permitted', 'needs_manage']) }),
  ]),
  status: 201, maxBodyBytes: 64 * 1024,
});

/**
 * ENG-657 (background work, 4 Dec 2026): a connection's new source objects made types, as deriveAndApply makes them, after
 * the request returns, as the person who asked: with many systems connected it takes tens of seconds, too long to wait on
 * a button. The job's result names the outcome, its proposal and why it waits. One already making the connection's types is
 * returned, not started again.
 */
export const startDeriveAndApply = defineContract({
  // connect-registry (ENG-751): a connection a person activates is modelled at once, as them, with no step of theirs.
  service: 'ontology', name: 'startDeriveAndApply', method: 'POST', path: '/v1/ontology/automatic-derivation-jobs', callers: ['gateway', 'connect-registry'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    /** ENG-751: started by Silo as a connection goes live, not asked for: its page follows it, so no "finished" notice is sent. */
    automatic: z.boolean().optional(),
  }),
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

/**
 * A confirming person's decisions on a derivation proposal (spec 22.5, 22.6). Accepted and
 * corrected decisions are committed with them as confirmer; decisions left undecided move
 * to a new derivation proposal, so the confident part can merge while the rest waits.
 */
export const confirmDecisions = defineContract({
  service: 'ontology', name: 'confirmDecisions', method: 'POST', path: '/v1/ontology/proposals/:proposalId/decisions', callers: ['gateway', 'fde-orchestrator'],
  context: 'organisation', idempotency: 'keyed', params: proposalParam,
  body: z.strictObject({
    decisions: z.array(z.discriminatedUnion('action', [
      z.strictObject({ decisionId: z.uuid(), action: z.literal('accept') }),
      z.strictObject({ decisionId: z.uuid(), action: z.literal('reject') }),
      z.strictObject({ decisionId: z.uuid(), action: z.literal('correct'), objectType: objectTypeProposal.optional(), linkType: linkTypeProposal.optional() }),
    ])).min(1).max(500),
  }),
  response: z.object({ proposal: proposalView, version: versionView.nullable(), followUpProposalId: z.uuid().nullable() }),
  maxBodyBytes: 1024 * 1024,
});

// ----------------------------------------------------------------------------- from a person's own model

/**
 * Each person's own model: something of theirs proposed to the organisation, as them, by the usual proposal (a working
 * branch and a proposal, decided and merged as any is, under ontology.propose):
 *
 * - property: a calculation of theirs, or a set of conditions on one type, as a computed property of the type. Its
 *   expression is written by Silo from their recipe or their set's condition, never by them, so it is published as a
 *   computed-property function under ontology.propose rather than function.author.
 * - name: their name for a kind of thing, a property, a link or a metric, as the organisation's name for it.
 */
export const proposeOwnElement = defineContract({
  service: 'ontology', name: 'proposeOwnElement', method: 'POST', path: '/v1/ontology/own-proposals', callers: ['compile'],
  context: 'organisation', idempotency: 'none',
  body: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('property'), objectTypeId: z.uuid(), displayName: z.string().trim().min(1).max(200), description: z.string().trim().max(2_000),
      dataType: z.enum(['integer', 'decimal', 'boolean']),
      /** CEL over `object` (the inputs by API name) and `now`, as Silo writes it. */
      expression: z.string().trim().min(1).max(4_000),
      inputs: z.array(apiName).min(1).max(20), costLimit: z.int().min(1).max(100_000),
      title: z.string().trim().min(1).max(200),
    }),
    z.strictObject({
      kind: z.literal('name'), element: z.enum(['object_type', 'property', 'link_type', 'metric']), elementId: z.uuid(), objectTypeId: z.uuid().optional(),
      /** A link's: its name read from its first type; reverseName, from its second. */
      displayName: z.string().trim().min(1).max(200), pluralName: z.string().trim().min(1).max(200).optional(),
      reverseName: z.string().trim().min(1).max(100).optional(),
      title: z.string().trim().min(1).max(200),
    }),
  ]),
  response: z.object({ proposalId: z.uuid(), apiName }),
  maxBodyBytes: 16 * 1024,
});
