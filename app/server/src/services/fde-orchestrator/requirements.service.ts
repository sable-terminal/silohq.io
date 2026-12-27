// The requirements contract (ENG-626): what a use case must do, kept as the source of truth for what is built from it,
// and the release gate computed from it. See contracts/fde-orchestrator/useCase.contract.ts for who may do what.
//
// The database holds the rules that matter most (fde_requirement_versions, fde_release_gates): the AI FDE only
// proposes; a person confirms, withdraws or waives; the platform alone records what building and checking found; a
// gate is over every requirement at its current version; a use case is presented only once a gate passed in the round
// being presented. This file is the platform's side: requirements proposed from a compile, what a build made for each
// and how each acceptance criterion was decided, the status that follows, and the gate.
//
// ENG-627: a criterion is decided by its own method and by every assurance test written for it (the assurance FDE's
// own computation of the answer, against the requirement's current words), and a requirement is verified only with at
// least one independent check passed: an assurance test, or a person's confirmation. Silo's own checks of what it
// built are necessary, never enough.

import { createHash } from 'node:crypto';
import type { RequirementView, UseCaseView } from '../../contracts/fde-orchestrator/useCase.contract.ts';
import type { Queryable } from '../../infra/postgres.infra.ts';
import type {
  FdeAssuranceTest, FdeBrowserRun, FdeReleaseGate, FdeRequirement, FdeRequirementLink, FdeRequirementVersion, FdeUseCase, FdeVerification,
} from '../../models/fde/index.model.ts';
import {
  fdeAssuranceTestRepo, fdeBrowserRunRepo, fdeDepthReviewRepo, fdePrincipalRepo, fdeReleaseGateRepo, fdeRequirementLinkRepo, fdeRequirementRepo,
  fdeRequirementVersionRepo, fdeUseCaseQuestionRepo, fdeUseCaseRepo, fdeVerificationRepo,
} from '../../repos/fde/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Piece } from './useCaseTasks.service.ts';
import { sendForReview } from './aiEngineer.service.ts';

export interface Criterion { criterion: string; check: 'build' | 'figure' | 'person' }
type Version = FdeRequirementVersion;
type Status = FdeRequirement['status'];

/** REQ-001. */
export const refOf = (n: number): string => `REQ-${String(n).padStart(3, '0')}`;
/** A reference the model wrote (REQ-001, REQ-1, req 1), as its number. */
export const refNumber = (s: string): number | undefined => {
  const m = /^\s*REQ[-\s]?0*(\d{1,3})\s*$/i.exec(s);
  return m === null ? undefined : Number(m[1]);
};
export const isActive = (status: Status): boolean => status !== 'withdrawn' && status !== 'waived';
export const criteriaOf = (v: Pick<Version, 'acceptance'>): Criterion[] => v.acceptance as unknown as Criterion[];
// ENG-627: decided by a person, as Silo's own checks of what it built are never enough on their own.
const DEFAULT_CRITERION: Criterion = { criterion: 'A person confirms what is built does what was asked', check: 'person' };
const roundOf = (u: FdeUseCase): number | undefined => (u.build as { round?: number }).round;
const piecesOf = (u: FdeUseCase): Piece[] => (u.build as { pieces?: Piece[] }).pieces ?? [];

// ----------------------------------------------------------------------------- proposed from a compile

/** What the model drafted, before the platform checks it. */
export interface RequirementDraft {
  kind: Version['kind']; statement: string; source: Version['source']; quote?: string | undefined; priority: Version['priority'];
  concern: Exclude<Version['concern'], 'platform_control'>; acceptance: Criterion[];
  /** The numbers (from 1) of the compile's questions whose answers decide it. */
  decidedBy?: number[] | undefined;
}
export interface CheckedRequirement {
  kind: Version['kind']; statement: string; source: Version['source']; quote: string | null; priority: Version['priority'];
  concern: Version['concern']; acceptance: Criterion[]; decidedBy: number[];
}

const plain = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The model's requirements, checked: a quote counts only if the person's own words hold it (else the requirement is an
 * assumption, said as one); every requirement has a criterion; there is always an objective (the person's own words,
 * where the model gave none).
 */
export function checkRequirements(drafts: readonly RequirementDraft[], description: string): CheckedRequirement[] {
  const said = plain(description);
  const checked = drafts.slice(0, 30).map((d): CheckedRequirement => {
    const quote = d.source === 'quoted' && d.quote !== undefined && plain(d.quote) !== '' && said.includes(plain(d.quote)) ? d.quote.trim().slice(0, 2000) : null;
    const acceptance = d.acceptance.filter((c) => c.criterion.trim() !== '').slice(0, 10).map((c) => ({ criterion: c.criterion.trim().slice(0, 500), check: c.check }));
    return {
      kind: d.kind, statement: d.statement.trim().slice(0, 2000), source: d.source === 'quoted' && quote === null ? 'assumed' : d.source, quote,
      priority: d.priority, concern: d.concern, acceptance: acceptance.length > 0 ? acceptance : [DEFAULT_CRITERION], decidedBy: d.decidedBy ?? [],
    };
  }).filter((r) => r.statement !== '');
  if (!checked.some((r) => r.kind === 'objective')) {
    const words = description.trim().slice(0, 2000);
    checked.unshift({ kind: 'objective', statement: words, source: 'quoted', quote: words, priority: 'mandatory', concern: 'business', acceptance: [DEFAULT_CRITERION], decidedBy: [] });
  }
  return checked;
}

/** Inserted as the AI FDE proposed them, each at version 1, with the questions they rest on. */
export async function proposeRequirements(db: Queryable, u: FdeUseCase, principal: string, requirements: readonly CheckedRequirement[],
  questionIds: readonly string[]): Promise<FdeRequirement[]> {
  let ref = await fdeRequirementRepo.nextRef(db, u.id);
  const made: FdeRequirement[] = [];
  for (const d of requirements) {
    const r = await fdeRequirementRepo.insert(db, {
      id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, ref: ref++, kind: d.kind, priority: d.priority, concern: d.concern, status: 'proposed',
    });
    await fdeRequirementVersionRepo.insert(db, {
      organisationId: u.organisationId, requirementId: r.id, version: 1, kind: d.kind, priority: d.priority, concern: d.concern, status: 'proposed',
      statement: d.statement, source: d.source, quote: d.quote, acceptance: d.acceptance as never, change: 'proposed', reason: null,
      actor: 'fde', changedBy: null, changedByPrincipal: principal, round: null,
    });
    for (const n of new Set(d.decidedBy)) {
      const questionId = questionIds[n - 1];
      if (questionId === undefined) continue;
      await fdeRequirementLinkRepo.insert(db, { id: uuidv7(), organisationId: u.organisationId, requirementId: r.id, requirementVersion: 1, kind: 'decision', questionId });
    }
    made.push(r);
  }
  // ENG-763: a regulatory requirement goes to the compliance officer, where the organisation sends them there.
  await sendForReview(db, u, made, u.id);
  return made;
}

/** A use case made before the contract: its objective, the person's own words, proposed for them to confirm. */
export async function ensureRequirements(db: Queryable, u: FdeUseCase, principal: string): Promise<boolean> {
  if ((await fdeRequirementRepo.listForUseCase(db, u.id)).length > 0) return true;
  await proposeRequirements(db, u, principal, checkRequirements([], u.description), []);
  return false;
}

// ----------------------------------------------------------------------------- versions

type Changes = Partial<Pick<Version, 'kind' | 'priority' | 'concern' | 'statement' | 'source' | 'quote'>> & { acceptance?: Criterion[] }
  & Pick<Version, 'status' | 'change' | 'actor'> & Partial<Pick<Version, 'reason' | 'changedBy' | 'changedByPrincipal' | 'round'>>;

/** The next version of a requirement: what it says now, with these changes. The database makes it the current one. */
export function addVersion(db: Queryable, latest: Version, next: Changes): Promise<Version> {
  return fdeRequirementVersionRepo.insert(db, {
    organisationId: latest.organisationId, requirementId: latest.requirementId, version: latest.version + 1,
    kind: next.kind ?? latest.kind, priority: next.priority ?? latest.priority, concern: next.concern ?? latest.concern,
    statement: next.statement ?? latest.statement, source: next.source ?? latest.source, quote: next.quote === undefined ? latest.quote : next.quote,
    acceptance: (next.acceptance ?? latest.acceptance) as never, status: next.status, change: next.change, reason: next.reason ?? null, actor: next.actor,
    changedBy: next.changedBy ?? null, changedByPrincipal: next.changedByPrincipal ?? null, round: next.round ?? null,
  });
}

interface Contract { requirements: FdeRequirement[]; latest: Map<string, Version> }
async function contractOf(db: Queryable, useCaseId: string): Promise<Contract> {
  const requirements = await fdeRequirementRepo.listForUseCase(db, useCaseId);
  const latest = new Map((await fdeRequirementVersionRepo.latestForUseCase(db, useCaseId)).map((v) => [v.requirementId, v]));
  return { requirements, latest };
}

// ----------------------------------------------------------------------------- what a build made, and how it was checked

/**
 * A build's pieces linked to the requirements they deliver (each piece names them; one that names none delivers the
 * objectives), and each criterion decided by Silo's own checks recorded: passed only where something delivers the
 * requirement and every piece that does passed its checks. Run again when the pieces are checked again before they are
 * proposed (the later verification is the one that counts).
 */
export async function recordBuild(db: Queryable, u: FdeUseCase, round: number, pieces: readonly Piece[],
  implementsOf: ReadonlyMap<string, readonly string[]> | undefined): Promise<void> {
  const { requirements, latest } = await contractOf(db, u.id);
  const live = requirements.filter((r) => isActive(r.status) && r.status !== 'proposed');
  if (implementsOf !== undefined) {
    const byNumber = new Map(live.map((r) => [r.ref, r]));
    const objectives = live.filter((r) => r.kind === 'objective');
    for (const p of pieces) {
      const named = (implementsOf.get(p.name) ?? []).map(refNumber).map((n) => (n === undefined ? undefined : byNumber.get(n))).filter((r): r is FdeRequirement => r !== undefined);
      for (const r of new Set(named.length > 0 ? named : objectives)) {
        await fdeRequirementLinkRepo.insert(db, {
          id: uuidv7(), organisationId: u.organisationId, requirementId: r.id, requirementVersion: r.version, kind: 'implemented_by', round, piece: p.name, pieceKind: p.kind,
        });
      }
    }
  }
  const links = (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.round === round);
  const byName = new Map(pieces.map((p) => [p.name, p]));
  for (const r of live) {
    const made = links.filter((l) => l.requirementId === r.id).map((l) => byName.get(l.piece!));
    const passed = made.length > 0 && made.every((p) => p !== undefined && p.status === 'verified');
    const v = latest.get(r.id)!;
    for (const [i, c] of criteriaOf(v).entries()) {
      if (c.check !== 'build') continue;
      await fdeVerificationRepo.insert(db, {
        id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, requirementId: r.id, requirementVersion: v.version, criterion: i + 1, method: 'build', round,
        result: passed ? 'passed' : 'failed',
        detail: { pieces: made.map((p) => (p === undefined ? { name: null, status: 'missing' } : { name: p.name, kind: p.kind, status: p.status })) } as never,
        questionId: null, decidedBy: null,
      });
    }
  }
}

/** A person's answer to a figure or acceptance question, recorded as how its criterion was decided. */
export async function recordAnswer(db: Queryable, u: FdeUseCase, q: { id: string; requirementId: string | null; criterion: number | null; round: number | null; phase: string },
  answer: unknown, membershipId: string): Promise<void> {
  if (q.requirementId === null || q.criterion === null || q.round === null) return;
  const r = await fdeRequirementRepo.findById(db, q.requirementId);
  if (r === undefined) return;
  await fdeVerificationRepo.insert(db, {
    id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, requirementId: r.id, requirementVersion: r.version, criterion: q.criterion,
    method: q.phase === 'figure' ? 'figure' : 'person', round: q.round, result: answer === true ? 'passed' : 'failed',
    detail: { question: q.id } as never, questionId: q.id, decidedBy: membershipId,
  });
}

/**
 * ENG-627: the assurance tests that apply now: those written for each requirement's current words and criteria, and
 * since a person last said a figure for that criterion is wrong (what they said is new to the test's author).
 */
export async function currentTests(db: Queryable, useCaseId: string): Promise<FdeAssuranceTest[]> {
  const content = await fdeRequirementVersionRepo.contentVersionsForUseCase(db, useCaseId);
  const corrected = new Map<string, string>();
  for (const q of await fdeUseCaseQuestionRepo.listForUseCase(db, useCaseId)) {
    if (q.phase !== 'figure' || q.status !== 'answered' || q.answer === true || q.requirementId === null || q.answeredAt === null) continue;
    const key = `${q.requirementId}:${q.criterion}`;
    if ((corrected.get(key) ?? '') < q.answeredAt) corrected.set(key, q.answeredAt);
  }
  return (await fdeAssuranceTestRepo.listForUseCase(db, useCaseId)).filter((t) => content.get(t.requirementId) === t.requirementVersion
    && Date.parse(t.createdAt) > Date.parse(corrected.get(`${t.requirementId}:${t.criterion}`) ?? '1970-01-01T00:00:00Z'));
}

/** Each criterion's latest decision by each method (and each assurance test) in a round. */
function decisionsOf(verifications: readonly FdeVerification[], requirementId: string): Map<string, FdeVerification> {
  const out = new Map<string, FdeVerification>();
  for (const v of verifications) if (v.requirementId === requirementId) out.set(`${v.criterion}:${v.method}:${v.testId ?? ''}`, v);
  return out;
}

type CriterionState = { state: 'passed' | 'failed' | 'waiting'; why: string | null; independent: boolean };

/** A criterion: decided by its own method and by every current assurance test written for it; failed if any said no. */
function criterionState(c: Criterion, i: number, got: ReadonlyMap<string, FdeVerification>, tests: readonly FdeAssuranceTest[]): CriterionState {
  const own = got.get(`${i}:${c.check}:`);
  const mine = tests.filter((t) => t.criterion === i);
  const verdicts = mine.map((t) => ({ t, v: got.get(`${i}:test:${t.id}`) }));
  const failedTest = verdicts.find((x) => x.v?.result === 'failed');
  if (own?.result === 'failed') return { state: 'failed', why: `Criterion ${i} was not met: ${METHOD_FAILED[c.check]}.`, independent: false };
  if (failedTest !== undefined) {
    const cls = (failedTest.v!.detail as { class?: string }).class;
    return { state: 'failed', why: `Criterion ${i} was not met: the independent test "${failedTest.t.statement}" failed${cls ? ` (${CLASS_WORDS[cls] ?? cls})` : ''}.`, independent: false };
  }
  if (own === undefined) return { state: 'waiting', why: `Criterion ${i} is not decided yet: ${METHOD_WAITING[c.check]}.`, independent: false };
  if (verdicts.some((x) => x.v === undefined)) return { state: 'waiting', why: `Criterion ${i} is not decided yet: its independent test has not run.`, independent: false };
  return { state: 'passed', why: null, independent: c.check !== 'build' || verdicts.length > 0 };
}

const CLASS_WORDS: Record<string, string> = {
  understanding: 'what was asked for was understood differently', design: 'what was built gives no figure for it',
  implementation: 'its figure does not match an independent computation from the same records', data: 'the records it needs could not be read',
  permission: 'the independent check may not read the records it needs', infrastructure: 'the independent computation could not run',
};

const PIECE_WORD: Record<Piece['kind'], string> = { pipeline: 'pipeline', app: 'app', action: 'Action', cron: 'Cron', model: 'model change' };
const METHOD_FAILED: Record<Criterion['check'], string> = {
  build: 'what was built for it did not pass Silo\'s checks', figure: 'a person said the figure is wrong', person: 'a person said what was built does not do it',
};
const METHOD_WAITING: Record<Criterion['check'], string> = {
  build: 'Silo\'s checks have not run', figure: 'no figure for it has been confirmed', person: 'no one has said whether what was built does it',
};

/**
 * What the platform found for each live requirement in a round, from what was built for it and how each criterion was
 * decided: nothing built (blocked); something built failed, or a criterion not met (failed); built but a criterion
 * undecided (implemented); every criterion passed (verified). A new version only where that changed.
 */
export async function settle(db: Queryable, u: FdeUseCase, round: number, pieces: readonly Piece[]): Promise<void> {
  const { requirements, latest } = await contractOf(db, u.id);
  const links = (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.round === round);
  const verifications = await fdeVerificationRepo.listForRound(db, u.id, round);
  const tests = await currentTests(db, u.id);
  const byName = new Map(pieces.map((p) => [p.name, p]));
  for (const r of requirements) {
    if (!isActive(r.status) || r.status === 'proposed') continue;
    const v = latest.get(r.id)!;
    const made = [...new Set(links.filter((l) => l.requirementId === r.id).map((l) => l.piece!))].map((name) => byName.get(name) ?? { name, kind: 'pipeline' as const, status: 'failed' as const, failure: 'it is no longer part of the build' });
    let status: 'implemented' | 'verified' | 'failed' | 'blocked';
    let reason: string | null = null;
    if (made.length === 0) {
      status = 'blocked';
      reason = 'Nothing built in this round delivers it.';
    } else if (made.some((p) => p.status !== 'verified')) {
      const failed = made.filter((p) => p.status !== 'verified');
      status = 'failed';
      reason = `${failed.length < made.length ? 'Only partly delivered: ' : ''}${failed.map((p) => `the ${PIECE_WORD[p.kind]} ${p.name} failed${p.failure ? ` (${p.failure})` : ''}`).join('; ')}`;
    } else {
      const got = decisionsOf(verifications, r.id);
      const states = criteriaOf(v).map((c, i) => criterionState(c, i + 1, got, tests.filter((t) => t.requirementId === r.id)));
      const failed = states.filter((x) => x.state === 'failed');
      const waiting = states.filter((x) => x.state === 'waiting');
      if (failed.length > 0) {
        status = 'failed';
        reason = failed.map((x) => x.why).join(' ');
      } else if (waiting.length > 0) {
        status = 'implemented';
        reason = waiting.map((x) => x.why).join(' ');
      } else if (!states.some((x) => x.independent)) {
        // ENG-627: Silo's own checks of what it built are never enough on their own.
        status = 'implemented';
        reason = 'No independent check covers it yet: an assurance test, or a person confirming a figure or what was built.';
      } else {
        status = 'verified';
      }
    }
    reason = reason === null ? null : reason.slice(0, 2000);
    if (v.status === status && v.round === round && v.reason === reason) continue;
    await addVersion(db, v, { status, change: status, actor: 'platform', round, reason });
  }
}

// ----------------------------------------------------------------------------- delivered

const ARTEFACT_OF: Readonly<Record<string, NonNullable<FdeRequirementLink['artefactKind']>>> = {
  pipelineId: 'pipeline', appId: 'app', actionTypeId: 'action_type', automationId: 'cron', objectTypeId: 'object_type', linkTypeId: 'link_type',
};

/**
 * A use case's piece accepted (its proposal names the use case and the piece): the artefact it became, at its version, is
 * what delivers the requirements that piece was built for in the use case's latest round. How many it delivers.
 */
export async function recordDelivered(db: Queryable, proposal: { id: string; payload: unknown }, applied: { column: string; id: string; version?: number | undefined }): Promise<number> {
  const payload = proposal.payload as Record<string, unknown>;
  const useCaseId = payload['useCaseId'];
  const piece = payload['pieceName'];
  const artefactKind = ARTEFACT_OF[applied.column];
  if (typeof useCaseId !== 'string' || typeof piece !== 'string' || artefactKind === undefined) return 0;
  const u = await fdeUseCaseRepo.findById(db, useCaseId);
  if (u === undefined) return 0;
  const round = roundOf(u);
  const made = (await fdeRequirementLinkRepo.listForUseCase(db, u.id)).filter((l) => l.kind === 'implemented_by' && l.piece === piece && l.round === round);
  const requirements = [...new Set(made.map((l) => l.requirementId))];
  for (const requirementId of requirements) {
    const r = (await fdeRequirementRepo.findById(db, requirementId))!;
    await fdeRequirementLinkRepo.insert(db, {
      id: uuidv7(), organisationId: u.organisationId, requirementId, requirementVersion: r.version, kind: 'applied_as', round: round ?? null, piece,
      pieceKind: made.find((l) => l.requirementId === requirementId)!.pieceKind, proposalId: proposal.id, artefactKind, artefactId: applied.id,
      artefactVersion: applied.version ?? null,
    });
  }
  return requirements.length;
}

// ----------------------------------------------------------------------------- the gate

interface GateEntry { id: string; ref: string; version: number; priority: string; status: Status; satisfied: boolean; why: string | null }

function whyNot(r: FdeRequirement, v: Version, round: number): string {
  switch (r.status) {
    case 'proposed': return 'Not yet confirmed by a person.';
    case 'confirmed': return 'Nothing has been built for it since it was confirmed.';
    case 'verified': return v.round === round ? '' : 'Verified in an earlier build, not this one.';
    case 'implemented': return v.reason ?? 'Built, but not every acceptance criterion has been decided.';
    default: return v.reason ?? `It is ${r.status}.`;
  }
}

/**
 * The release gate for a round, computed over every requirement at its current version, with what was built and
 * checked: passed only if every mandatory requirement is verified in this round, withdrawn or waived. Recorded, and the
 * use case points to it; refused, the use case is blocked.
 */
export async function computeGate(db: Queryable, u: FdeUseCase, round: number, pieces: readonly Piece[],
  record: (gate: FdeReleaseGate, blockers: number) => Promise<void>): Promise<FdeReleaseGate> {
  const { requirements, latest } = await contractOf(db, u.id);
  const entries: GateEntry[] = requirements.map((r) => {
    const v = latest.get(r.id)!;
    const satisfied = r.status === 'withdrawn' || r.status === 'waived' || (r.status === 'verified' && v.round === round);
    return { id: r.id, ref: refOf(r.ref), version: r.version, priority: r.priority, status: r.status, satisfied, why: satisfied ? null : whyNot(r, v, round) };
  });
  const refused = entries.some((e) => e.priority === 'mandatory' && !e.satisfied);
  const verifications = (await fdeVerificationRepo.listForRound(db, u.id, round)).map((v) => v.id);
  const digest = (p: Piece) => createHash('sha256').update(JSON.stringify(p.document ?? p.payload ?? null)).digest('hex');
  const gate = await fdeReleaseGateRepo.insert(db, {
    id: uuidv7(), organisationId: u.organisationId, useCaseId: u.id, round, outcome: refused ? 'refused' : 'passed', requirements: entries as never,
    pieces: pieces.map((p) => ({ name: p.name, kind: p.kind, status: p.status, rows: p.rows, digest: digest(p) })) as never, verifications,
  });
  await fdeUseCaseRepo.update(db, u.id, { gateId: gate.id, ...(refused ? { status: 'blocked' as const } : {}) });
  await record(gate, entries.filter((e) => e.priority === 'mandatory' && !e.satisfied).length);
  return gate;
}

/** Whether a gate would pass now, without recording one: a withdrawal or waiver may be all a blocked use case waited on. */
export async function wouldPass(db: Queryable, u: FdeUseCase): Promise<boolean> {
  const round = roundOf(u);
  if (round === undefined) return false;
  const { requirements, latest } = await contractOf(db, u.id);
  return requirements.length > 0 && requirements.every((r) => r.priority !== 'mandatory' || r.status === 'withdrawn' || r.status === 'waived'
    || (r.status === 'verified' && latest.get(r.id)!.round === round));
}

/** Whether every requirement has been put to a person: one still proposed keeps a use case asking. */
export async function awaitingConfirmation(db: Queryable, useCaseId: string): Promise<boolean> {
  return (await fdeRequirementRepo.listForUseCase(db, useCaseId)).some((r) => r.status === 'proposed');
}

// ----------------------------------------------------------------------------- as people read it

const gateBlockers = (g: FdeReleaseGate): UseCaseView['gate'] => ({
  id: g.id, round: g.round, outcome: g.outcome, evaluatedAt: g.evaluatedAt,
  blockers: (g.requirements as unknown as GateEntry[]).filter((e) => e.priority === 'mandatory' && !e.satisfied)
    .map((e) => ({ requirementId: e.id, ref: e.ref, status: e.status, why: e.why ?? '' })),
});

export function requirementViewOf(r: FdeRequirement, v: Version, links: readonly FdeRequirementLink[], verifications: readonly FdeVerification[],
  round: number | undefined, tests: readonly FdeAssuranceTest[] = [], raisedBy: RequirementView['raisedBy'] = 'engineering',
  ordinals: ReadonlyMap<string, number> = new Map(), runs: readonly FdeBrowserRun[] = []): RequirementView {
  const got = round === undefined ? new Map<string, FdeVerification>() : decisionsOf(verifications.filter((x) => x.round === round), r.id);
  const made = links.filter((l) => l.requirementId === r.id && l.kind === 'implemented_by' && l.round === round);
  const mine = tests.filter((t) => t.requirementId === r.id);
  const fresh = r.status !== 'proposed' && r.status !== 'confirmed';
  return {
    id: r.id, useCaseId: r.useCaseId, ref: refOf(r.ref), version: r.version, kind: r.kind, statement: v.statement, source: v.source, quote: v.quote,
    priority: r.priority, concern: r.concern, status: r.status, reason: v.reason, raisedBy,
    acceptance: criteriaOf(v).map((c, i) => {
      if (!fresh) return { ...c, result: null };
      const s = criterionState(c, i + 1, got, mine);
      return { ...c, result: s.state === 'waiting' ? null : s.state };
    }),
    tests: mine.map((t) => {
      const verdict = fresh ? got.get(`${t.criterion}:test:${t.id}`) : undefined;
      const detail = verdict?.detail as { class?: string; statement?: string } | undefined;
      const cls = detail?.class;
      // ENG-628: an app test's latest run in this round, newest first.
      const run = t.kind === 'app' && fresh ? runs.find((x) => x.testId === t.id && x.round === round) : undefined;
      return {
        id: t.id, criterion: t.criterion, statement: t.statement, result: verdict?.result ?? null, kind: t.kind,
        why: verdict?.result === 'failed' ? detail?.statement ?? (cls ? CLASS_WORDS[cls] ?? cls : null) : null,
        run: run === undefined ? null : {
          outcome: run.outcome, statement: run.statement, role: (t.reference as { role?: { name?: string } }).role?.name ?? null, piece: run.piece,
          steps: (run.steps as unknown as { did: string; outcome: 'done' | 'failed' | 'refused' | 'skipped'; detail: string | null }[])
            .map((x) => ({ did: x.did, outcome: x.outcome, detail: x.detail })),
          consoleErrors: (run.consoleErrors as unknown as unknown[]).length, evidence: run.evidenceKept, at: run.endedAt,
        },
      };
    }),
    // In the order the questions were asked.
    decisions: links.filter((l) => l.requirementId === r.id && l.kind === 'decision').map((l) => l.questionId!)
      .sort((a, b) => (ordinals.get(a) ?? 0) - (ordinals.get(b) ?? 0)),
    implementedBy: [...new Map(made.map((l) => [l.piece!, { piece: l.piece!, kind: l.pieceKind! }])).values()],
    changedAt: v.createdAt,
  };
}

/** ENG-627: who raised each requirement: the person, the engineering FDE (compiling it) or the assurance FDE (its depth review). */
export async function raisedByOf(db: Queryable, u: FdeUseCase): Promise<Map<string, RequirementView['raisedBy']>> {
  const assurance = new Set((await fdePrincipalRepo.listForEngagement(db, u.engagementId)).filter((p) => p.role === 'assurance').map((p) => p.servicePrincipalId));
  return new Map((await fdeRequirementVersionRepo.firstForUseCase(db, u.id)).map((v) => [v.requirementId,
    v.actor === 'person' ? 'person' : v.changedByPrincipal !== null && assurance.has(v.changedByPrincipal) ? 'assurance' : 'engineering']));
}

/** A use case's contract, its latest gate and its depth review, as its view shows them. */
export async function contractView(db: Queryable, u: FdeUseCase): Promise<Pick<UseCaseView, 'requirements' | 'gate' | 'depth'>> {
  const { requirements, latest } = await contractOf(db, u.id);
  if (requirements.length === 0) return { requirements: [], gate: null, depth: null };
  const round = roundOf(u);
  const links = await fdeRequirementLinkRepo.listForUseCase(db, u.id);
  const verifications = round === undefined ? [] : await fdeVerificationRepo.listForRound(db, u.id, round);
  const gate = u.gateId === null ? undefined : await fdeReleaseGateRepo.findById(db, u.gateId);
  const tests = await currentTests(db, u.id);
  const raised = await raisedByOf(db, u);
  const review = await fdeDepthReviewRepo.latestFor(db, u.id);
  const refs = new Map(requirements.map((r) => [r.id, refOf(r.ref)]));
  const ordinals = new Map((await fdeUseCaseQuestionRepo.listForUseCase(db, u.id)).map((q) => [q.id, q.ordinal]));
  const runs = await fdeBrowserRunRepo.listForUseCase(db, u.id);
  return {
    requirements: requirements.map((r) => requirementViewOf(r, latest.get(r.id)!, links, verifications, round, tests, raised.get(r.id) ?? 'engineering', ordinals, runs)),
    gate: gate === undefined ? null : gateBlockers(gate),
    depth: review === undefined ? null : {
      dimensions: review.dimensions as unknown as NonNullable<UseCaseView['depth']>['dimensions'],
      raised: review.raised.map((id) => refs.get(id)).filter((x): x is string => x !== undefined),
      reviewedAt: review.createdAt,
    },
  };
}

/** The pieces of a use case's latest build, as settle and the gate read them. */
export const builtPieces = piecesOf;
