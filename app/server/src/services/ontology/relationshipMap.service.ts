// The relationship map (C.H.A.O.S, ENG-636, D441; docs/siloChaos.doc.md). Discover probabilistically, validate
// deterministically, learn continuously, evolve safely.
//
// - Discovery records what it finds as patterns (recordDiscovered): credible ones Inferred, the rest Discovered, with
//   the values it read fingerprinted so they are never counted again.
// - Every inferred route a plan crosses stands here first (standRoutes): Confirmed, or Validated within its scope and
//   not stale, is used as fact; anything else is tested now by the engine (relationshipValidation.service.ts) when the
//   caller asks, and refused, saying why, when it fails or cannot be tested.
// - A route the map has not seen is entered as the ontology holds it: a declared key or a person's link Confirmed, a link
//   inferred before C.H.A.O.S held as Inferred until tested (D441).
// - Every change writes its evidence and its history (CH-76). Counts and words, never a value.

import { z } from 'zod';
import {
  type ChainView, type LinkMeaningView, type listRelationshipChains as listChainsContract, type recordRelationshipChains as recordChainsContract, type getRelationship as getContract, type listRelationships as listContract, type markRelationshipsStale as markStaleContract,
  type PatternView, type RouteEnds, type RouteStanding, type standRoutes as standRoutesContract,
  type answerRelationshipQuestion as answerQuestionContract, type listRelationshipQuestions as listQuestionsContract, type RelationshipQuestion,
  type StandingAnswerView, type LessonView,
} from '../../contracts/ontology/relationshipMap.contract.ts';
import type { StandingNameAnswer } from '../../models/ontology/standingNameAnswer.model.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import type { RelationshipEvidence } from '../../models/ontology/relationshipEvidence.model.ts';
import type { AsOf, OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import type { KeyTransform } from '../../utils/keyFormat.util.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import { MAX_CHANGED_LINKS, relationshipsChanged as pipelineRelationshipsChanged } from '../../contracts/workspace/pipeline.contract.ts';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import {
  contributingObjectRepo, fieldProfileRepo, ontologyBranchRepo, ontologyDependencyRepo, relationshipChainRepo, relationshipEvidenceRepo, relationshipPatternEventRepo,
  relationshipPatternRepo, standingNameAnswerRepo,
} from '../../repos/ontology/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hierarchyOf } from '../../utils/hierarchy.util.ts';
import { containment, meaningOf, noun, valueNotKey, type BehaviourMeaning, type LessonMeaning } from '../../utils/linkMeaning.util.ts';
import { askFirst, type AskCandidate } from '../../utils/chaosAsk.util.ts';
import { relationshipLessonRepo } from '../../repos/ontology/relationshipLesson.repo.ts';
import type { RelationshipLesson } from '../../models/ontology/relationshipLesson.model.ts';
import { detectDates, observeBehaviour, type OtherPath, type Sibling } from './linkBehaviour.service.ts';
import { createSourceSchemas } from './sourceSchema.service.ts';
import { refitScorer, scoresOf } from './linkScorer.service.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { demand, person, recordEvent, type Acting, type Context, type OntologyDeps } from './deps.service.ts';
import { needsStanding, routeEndsOf } from '../planner/routeEnds.service.ts';
import { READ_ROWS } from './linksAcross.service.ts';
import { readContent } from './store.service.ts';
import { asOfOf, conditionsOf, extraKeyFieldsOf, hierarchyRuleOf, transformOf, type ExtraKeyFields, type HierarchyRule } from './relationshipRule.service.ts';
import { insertEvidence, mapReader, readChanged, type MapReader } from './relationshipAccess.service.ts';
import {
  confidenceOf, fingerprintsOf, groupOwnKey, judge, observe, VALIDATION_METHOD, type Judgement, type Observed, type PatternEnds, type TestEnds, type Unread,
} from './relationshipValidation.service.ts';

type Origin = RelationshipPattern['origin'];
type State = RelationshipPattern['state'];

export { asOfOf, conditionsOf, extraKeyFieldsOf, hierarchyRuleOf, transformOf };

const LATEST_EVIDENCE = 5;

/** Who acted, for the evidence and the history: the person, or the service principal. */
function actorOf(ctx: Context): { membershipId: string | null; servicePrincipalId: string | null } {
  return { membershipId: ctx.request.membershipId ?? null, servicePrincipalId: ctx.request.servicePrincipalId ?? null };
}

const endsKey = (organisationId: string, ends: PatternEnds) => ({
  organisationId,
  holderConnectionId: ends.holder.connectionId, holderObject: ends.holder.object, holderField: ends.holder.field,
  targetConnectionId: ends.target.connectionId, targetObject: ends.target.object, targetField: ends.target.field,
});

const fingerprintBytes = (fingerprints: readonly string[]) => Buffer.from([...new Set(fingerprints)].sort().join(''), 'hex');

async function event(db: Queryable, p: RelationshipPattern, change: { from: State | null; to: State; stale: boolean; before: number | null; after: number; cause: string; evidenceId?: string | null },
  membershipId: string | null): Promise<void> {
  await relationshipPatternEventRepo.insert(db, {
    id: uuidv7(), organisationId: p.organisationId, patternId: p.id, fromState: change.from, toState: change.to, stale: change.stale,
    confidenceBefore: change.before === null ? null : change.before.toFixed(4), confidenceAfter: change.after.toFixed(4),
    cause: change.cause.slice(0, 500), evidenceId: change.evidenceId ?? null, membershipId,
  });
}

const findByEnds = (db: Queryable, organisationId: string, ends: PatternEnds) =>
  relationshipPatternRepo.findByHolderConnectionIdAndHolderObjectAndHolderFieldAndTargetConnectionIdAndTargetObjectAndTargetField(db, endsKey(organisationId, ends));

/** A route the map has not seen, entered as the ontology holds it (D441); another question's entry if it got there first. */
async function enter(db: Queryable, organisationId: string, ends: RouteEnds, membershipId: string | null): Promise<RelationshipPattern> {
  const declared = ends.origin !== 'inferred';
  const origin: Origin = ends.origin === 'declared_fk' ? 'declared_key' : ends.origin === 'person_declared' ? 'person_declared' : 'earlier_inference';
  const state: State = declared ? 'confirmed' : 'inferred';
  const confidence = declared ? 1 : confidenceOf(0, 0);
  const p = await relationshipPatternRepo.insertUnlessPresent(db, {
    id: uuidv7(), ...endsKey(organisationId, ends), expectedCardinality: ends.cardinality, state, confidence: confidence.toFixed(4),
    confidenceMethod: declared ? 'declared' : VALIDATION_METHOD as 'containment_beta_v1', origin, linkTypeId: ends.linkTypeId, routeId: ends.routeId,
    ...(ruleOf({ transform: ends.keyTransform, extraKeyFields: ends.extraKeyFields, asOf: ends.asOf }) === undefined ? {}
      : { rule: ruleOf({ transform: ends.keyTransform, extraKeyFields: ends.extraKeyFields, asOf: ends.asOf }) as never }),
  });
  if (p === undefined) return (await findByEnds(db, organisationId, ends))!;
  await event(db, p, {
    from: null, to: state, stale: false, before: null, after: confidence,
    cause: declared ? 'declared: a key the source declares, or a link a person declared' : 'a link inferred before C.H.A.O.S, held as inferred until tested (D441)',
  }, membershipId);
  return p;
}

/**
 * The pattern for a route, entered if the map has not seen it, and tied to the route if it was not yet. A link found on
 * the map that a plan carries is never entered or tied to a route: undefined where the map does not hold it as named.
 */
async function patternFor(db: Queryable, organisationId: string, ends: RouteEnds, membershipId: string | null): Promise<RelationshipPattern | undefined> {
  const found = await findByEnds(db, organisationId, ends);
  // A found link is followed as the map learned it: a key converted any other way is not that link (CH-78).
  if (ends.found === true) {
    const same = JSON.stringify(transformOf(found?.rule) ?? null) === JSON.stringify(ends.keyTransform ?? null)
      && JSON.stringify(extraKeyFieldsOf(found?.rule) ?? null) === JSON.stringify(ends.extraKeyFields ?? null)
      && JSON.stringify(asOfOf(found?.rule) ?? null) === JSON.stringify(ends.asOf ?? null);
    return found !== undefined && found.id === ends.routeId && same ? found : undefined;
  }
  if (found === undefined) return enter(db, organisationId, ends, membershipId);
  if (found.routeId === null) return (await relationshipPatternRepo.update(db, found.id, { linkTypeId: ends.linkTypeId, routeId: ends.routeId }))!;
  return found;
}

/** A found link a plan names that the map does not hold: never used. */
const notOnTheMap = (ends: RouteEnds): RouteStanding => ({
  routeId: ends.routeId, patternId: ends.routeId, state: 'discovered', stale: false, usable: false, confidence: 0,
  refusal: { outcome: 'unchecked', statement: 'it is not a link Silo found, so it is not used' },
});

/** Where a pattern stands for a route read through these connector versions now. */
async function standingOf(db: Queryable, p: RelationshipPattern, ends: RouteEnds): Promise<RouteStanding> {
  const conditions = conditionsOf(p.rule);
  const h = hierarchyRuleOf(p.rule);
  // ENG-641: a usable link carries the groups of records keyed in another field, for the reader to apply, and its
  // hierarchy where it is one.
  // Stage 6 (ENG-642): what it means, and on whose authority; a link whose meaning nothing establishes is not fact.
  const meaning = patternMeaning(p);
  const base = {
    routeId: ends.routeId, patternId: p.id, state: p.state, stale: p.stale, confidence: Number(p.confidence), meaning,
    ...(conditions === undefined ? {} : { keyConditions: conditions }),
    ...(h === undefined ? {} : { hierarchy: { levels: h.levels, deeper: h.deeper, cycles: h.cycles } }),
  };
  // Stage 9 (ENG-645; CH-15 to 17): a copy (the Warehouse's) may stand on this proof only where it is of a time from which
  // the link has stood unbroken: since it last became proven again after being rejected or made stale, or since the map
  // first saw it.
  const coveredFrom = async () => (await relationshipPatternEventRepo.standingSince(db, p.id)) ?? p.createdAt;
  if (p.state === 'confirmed' && !p.stale) return { ...base, usable: true, coveredFrom: await coveredFrom() };
  const evidence = await relationshipEvidenceRepo.forPattern(db, p.id, LATEST_EVIDENCE);
  if (p.state === 'validated' && !p.stale && p.validationId !== null) {
    const v = evidence.find((e) => e.id === p.validationId) ?? await relationshipEvidenceRepo.findById(db, p.validationId);
    const scope = (v?.scope ?? {}) as Record<string, unknown>;
    // Within scope: read through the connector versions it was validated through (CH-52; staleness proper is stage 3).
    const inScope = scope['holder_connector_version'] === ends.holder.connectorVersion && scope['target_connector_version'] === ends.target.connectorVersion;
    const validation = { id: p.validationId, at: p.validatedAt!, statement: v?.statement ?? 'validated against its source records' };
    // Stage 9 (ENG-645): what Silo may read in either system changed since (how it signs in, the scopes it was connected
    // without), so the proof is no longer in scope: tested again, as after a connector version change.
    const readNow = inScope ? await readChanged(db, p, scope) : undefined;
    if (readNow !== undefined) {
      return { ...base, usable: false, validation, refusal: { outcome: 'unchecked', statement: `what Silo may read in ${readNow} changed since it was tested, so it is tested again` } };
    }
    if (inScope && !meaning.established) return { ...base, usable: false, validation, refusal: { outcome: 'meaning', statement: unestablished(p, meaning) } };
    if (inScope) return { ...base, usable: true, validation, coveredFrom: await coveredFrom() };
    return { ...base, usable: false, validation, refusal: { outcome: 'unchecked', statement: 'validated through other versions of its systems\' connectors, so it is tested again' } };
  }
  const latest = evidence[0];
  if (p.state === 'rejected') {
    const why = evidence.find((e) => e.outcome === 'fail' || e.outcome === 'rejected');
    return { ...base, usable: false, refusal: { outcome: 'rejected', statement: why?.statement ?? 'found not to hold' } };
  }
  if (p.stale) return { ...base, usable: false, refusal: { outcome: 'unchecked', statement: p.staleCause ?? 'its systems changed since it was tested' } };
  return {
    ...base, usable: false,
    refusal: latest !== undefined && latest.kind === 'validation' && latest.outcome !== 'pass'
      ? { outcome: latest.outcome === 'fail' ? 'fail' : 'insufficient', statement: latest.statement }
      : { outcome: 'unchecked', statement: 'not yet tested against its source records' },
  };
}

/**
 * One read's evidence written against the pattern, under its lock: only values never tested before count (CH-34), the
 * verdict changes the state, and the history records why.
 */
async function apply(db: Queryable, patternId: string, ends: PatternEnds, observed: Observed, kind: 'discovery' | 'validation',
  actor: { membershipId: string | null; servicePrincipalId: string | null }, discovery?: { state: State; statement: string })
  : Promise<{ pattern: RelationshipPattern; judgement: Judgement; devalidated: boolean; holds: boolean }> {
  const p = (await relationshipPatternRepo.lock(db, patternId))!;
  const prior = await relationshipEvidenceRepo.fingerprintsOf(db, p.id);
  // The verdict stands on everything this read found now: its test (an exact lookup in the target, uniqueness, chance) is
  // not discovery's, so values discovery saw are tested again, not repeated. Only values never tested before change
  // confidence (CH-34). ENG-640 found the earlier rule (a first validation on new values only) left a link from a large
  // table to a few hundred keys unprovable: discovery had already seen every value there was.
  const judgement = judge(observed, prior, { tested: p.tested, matched: p.matched }, ends, 'all');
  // Discovery supports; it never validates or rejects (CH-12, CH-30).
  const outcome = kind === 'discovery' ? 'supports' : judgement.outcome;
  const evidence = await insertEvidence(db, p, {
    id: uuidv7(), organisationId: p.organisationId, patternId: p.id, kind, outcome, method: VALIDATION_METHOD,
    tested: judgement.tested, matched: judgement.matched, ambiguous: judgement.ambiguous, newTested: judgement.newTested, newMatched: judgement.newMatched,
    complete: observed.complete, tests: (kind === 'discovery' ? [] : judgement.tests) as never, scope: observed.scope as never,
    statement: (discovery?.statement ?? judgement.statement).slice(0, 1000),
    fingerprints: observed.observations.length === 0 ? null : fingerprintBytes(observed.observations.map((o) => o.fingerprint)),
    hmacKeyVersionId: observed.observations.length === 0 ? null : observed.hmacKeyVersionId,
    membershipId: actor.membershipId, servicePrincipalId: actor.servicePrincipalId,
  });
  const before = Number(p.confidence);
  let state: State = p.state;
  let stale = p.stale;
  let staleCause = p.staleCause;
  const changes: Parameters<typeof relationshipPatternRepo.update>[2] = {
    tested: judgement.totalTested, matched: judgement.totalMatched, confidence: judgement.confidence.toFixed(4), confidenceMethod: 'containment_beta_v1',
  };
  if (kind === 'discovery') {
    // A stronger discovery raises a Discovered pattern to Inferred; it never moves one past it.
    if (discovery !== undefined && p.state === 'discovered' && discovery.state === 'inferred') state = 'inferred';
    if (p.state === 'confirmed' || (p.origin === 'declared_key' || p.origin === 'person_declared')) {
      // Declared: deterministic; its confidence is not the values' (CH-21).
      delete changes.confidence;
      delete changes.confidenceMethod;
    }
  } else if (judgement.outcome === 'pass') {
    if (p.state === 'discovered' || p.state === 'inferred' || p.state === 'validated') {
      state = 'validated';
      changes.validationId = evidence.id;
      changes.validatedAt = new Date().toISOString();
    }
    if (p.stale) {
      stale = false;
      staleCause = null;
    }
    // CH-74: a link that holds except for one group keeps that exception in its rule (the field and counts only); one
    // that holds throughout has none.
    const { exceptions: _was, conditions, ...rule } = (p.rule ?? {}) as Record<string, unknown>;
    // ENG-641: a group's own key stands only while that group's records still fail the link's own field.
    changes.rule = (judgement.exception === undefined ? rule
      : { ...rule, exceptions: [judgement.exception], ...(conditions === undefined ? {} : { conditions }) }) as never;
  } else if (judgement.outcome === 'fail') {
    if (p.state === 'discovered' || p.state === 'inferred') state = 'rejected';
    else if (p.state === 'validated' || p.state === 'confirmed') {
      // A proven link that begins to fail, with no shared cause found, is marked stale, not erased (CH-11, CH-73).
      stale = true;
      staleCause = `a later test failed: ${judgement.statement}`.slice(0, 500);
    }
  }
  if (p.state === 'confirmed' && (p.origin === 'declared_key' || p.origin === 'person_declared')) {
    delete changes.confidence;
    delete changes.confidenceMethod;
  }
  const updated = (await relationshipPatternRepo.update(db, p.id, {
    ...changes, state, stale, staleCause, staleAt: stale ? (p.staleAt ?? new Date().toISOString()) : null,
  }))!;
  if (state !== p.state || stale !== p.stale || Number(updated.confidence) !== before) {
    await event(db, updated, {
      from: p.state, to: state, stale, before, after: Number(updated.confidence), evidenceId: evidence.id,
      cause: kind === 'discovery' ? 'discovered from the values' : `tested against its source records: ${judgement.outcome}`,
    }, actor.membershipId);
  }
  // CH-75: a link that was proven or confirmed and no longer holds; what uses it is flagged after the transaction.
  const devalidated = (p.state === 'validated' || p.state === 'confirmed') && !p.stale && (stale || state === 'rejected');
  // Stage 10 (D442): a link that stands as fact now and did not before (its values hold and its meaning is established,
  // or a person confirmed it): the pipelines it could improve or correct are looked at. Values alone are not enough (ENG-648).
  const holds = !standsNow(p) && standsNow(updated);
  return { pattern: updated, judgement, devalidated, holds };
}

/** A holder field with at most this many values is a group its failures may share (a site, a supplier, a status). */
export const GROUP_FIELD_MAX = 50;
/** The holder's grouping fields examined, at most (the fewest values first). */
export const GROUP_FIELDS = 3;

/**
 * CH-75: the owners of what uses links that were proven and no longer hold are told (apps, saved views, sets, Crons,
 * scenarios, lenses). Best effort: a notice that cannot be raised never undoes what was found.
 */
async function tellOwners(deps: OntologyDeps, ctx: Context, patterns: readonly RelationshipPattern[]): Promise<void> {
  // Stage 10 (D442): the pipelines whose version in use joined on one, found by workspace, which tells their owners.
  await tellWorkspace(deps, ctx, { broke: patterns.map((p) => p.id) });
  for (const p of patterns) {
    if (p.linkTypeId === null) continue;
    try {
      const owners = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => ontologyDependencyRepo.ownersOf(db, [p.linkTypeId!]), { readOnly: true });
      for (const recipientMembershipId of owners) {
        await deps.services.call(raiseNotification, {
          body: { recipientMembershipId, kind: 'relationship_devalidated', source: { ontologyElementId: p.linkTypeId } },
        }, { request: ctx.request, correlationId: ctx.correlationId });
      }
    } catch (error) {
      deps.logger.failure('the owners of what uses a link that no longer holds could not be told', error, {
        event: 'ontology.relationship_owners_untold', resourceType: 'relationship_pattern', resourceId: p.id,
      });
    }
  }
}

/**
 * Stage 10 (D442; CH-80 to 87): workspace told which links now hold (the pipelines they could improve or correct are
 * looked at in the background) and which stopped (the owners of pipelines whose version in use joined on one are told).
 * Best effort, after the transaction: what was found stands whether or not it could be told.
 */
async function tellWorkspace(deps: OntologyDeps, ctx: Context, change: { holds?: readonly RelationshipPattern[]; broke?: readonly string[] }): Promise<void> {
  const holds = [...new Map((change.holds ?? []).map((p) => [p.id, {
    patternId: p.id, holder: { connectionId: p.holderConnectionId, object: p.holderObject }, target: { connectionId: p.targetConnectionId, object: p.targetObject },
  }])).values()].slice(0, MAX_CHANGED_LINKS);
  const broke = [...new Set(change.broke ?? [])].slice(0, MAX_CHANGED_LINKS);
  if (holds.length === 0 && broke.length === 0) return;
  try {
    await deps.services.call(pipelineRelationshipsChanged, { body: { holds, broke } }, { request: ctx.request, correlationId: ctx.correlationId });
  } catch (error) {
    deps.logger.failure('the pipelines a link\'s change touches could not be told of it', error, {
      event: 'ontology.relationship_pipelines_untold', resourceType: 'relationship_pattern', resourceId: holds[0]?.patternId ?? broke[0]!,
    });
  }
}

/**
 * A hierarchy (ENG-641): a link from a kind of record to records of its own kind, as a bill of materials holds it (this
 * link and a partner from the same records into the same key: a component beside its assembly) or a record naming its
 * parent of the same kind. Its pairs are read (within the engine's row bound) and measured: the deepest path, and the
 * loops. Kept in the pattern's rule, in counts; best effort.
 */
async function learnHierarchy(deps: OntologyDeps, ctx: Context, patternId: string, ends: TestEnds): Promise<void> {
  const actor = actorOf(ctx);
  try {
    const self = ends.holder.connectionId === ends.target.connectionId && ends.holder.object === ends.target.object;
    const partner = self ? undefined : await inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
      (await relationshipPatternRepo.onEnd(db, ends.holder.connectionId, ends.holder.object, null)).find((p) => p.id !== patternId
        && p.holderConnectionId === ends.holder.connectionId && p.holderObject === ends.holder.object && p.holderField !== ends.holder.field
        && p.targetConnectionId === ends.target.connectionId && p.targetObject === ends.target.object && p.targetField === ends.target.field
        && transformOf(p.rule) === undefined && extraKeyFieldsOf(p.rule) === undefined), { readOnly: true });
    // Stage 6 (ENG-642): two fields of one record naming the same kind are records within each other only where their
    // names say so (a parent and a child); otherwise they are two roles of the holding record, never a hierarchy.
    if (!self && (partner === undefined || !containment(partner.holderField, ends.holder.field))) return;
    // A record and its parent, or a pair's two ends: from the one this link's other end names to the one it holds.
    const fields = self ? [ends.target.field, ends.holder.field] : [partner!.holderField, ends.holder.field];
    const out = await deps.services.call(readObject, {
      body: { connectionId: ends.holder.connectionId, reason: 'query', step: { object: ends.holder.object, fields, limit: READ_ROWS } },
    }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 60_000 });
    const pairs = (out.rows as Record<string, unknown>[]).flatMap((r) => {
      const [a, b] = fields.map((f) => r[f]);
      return a === null || a === undefined || b === null || b === undefined || String(a).trim() === '' || String(b).trim() === '' ? [] : [[String(a).trim(), String(b).trim()] as const];
    });
    if (pairs.length === 0) return;
    const measured = hierarchyOf(pairs);
    const hierarchy: HierarchyRule = {
      via: self ? 'self' : 'pairs', partnerField: partner?.holderField ?? null, levels: measured.levels, deeper: measured.deeper,
      cycles: measured.cycles, records: measured.records, whole: out.rows.length < READ_ROWS,
    };
    const statement = `${ends.target.object} within ${ends.target.object}: ${measured.deeper ? `more than ${measured.levels}` : measured.levels} level${measured.levels === 1 ? '' : 's'} deep at most, `
      + `${measured.cycles === 0 ? 'no loops' : `${measured.cycles} loop${measured.cycles === 1 ? '' : 's'}`}, across ${measured.records} records${hierarchy.whole ? '' : ` (in the ${READ_ROWS} read)`}`;
    await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const p = (await relationshipPatternRepo.lock(db, patternId))!;
      if (JSON.stringify(hierarchyRuleOf(p.rule) ?? null) === JSON.stringify(hierarchy)) return;
      const updated = (await relationshipPatternRepo.update(db, p.id, { rule: { ...(p.rule as object ?? {}), hierarchy } as never }))!;
      await insertEvidence(db, updated, {
        id: uuidv7(), organisationId: p.organisationId, patternId, kind: 'validation', outcome: 'pass', method: VALIDATION_METHOD,
        tests: [{ test: 'hierarchy', outcome: 'pass', detail: statement }] as never,
        scope: { holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion, hierarchy: true, read_at: new Date().toISOString() } as never,
        statement: `A hierarchy: ${statement}`.slice(0, 1000), membershipId: actor.membershipId, servicePrincipalId: actor.servicePrincipalId,
      });
      await event(db, p, { from: p.state, to: p.state, stale: p.stale, before: Number(p.confidence), after: Number(p.confidence), cause: `a hierarchy: ${statement}`.slice(0, 500) }, actor.membershipId);
    });
  } catch (error) {
    deps.logger.failure('a hierarchy could not be measured', error, { event: 'ontology.relationship_hierarchy_unread', resourceType: 'relationship_pattern', resourceId: patternId });
  }
}

/** The holder's fields a group's own key is looked for in, at most. */
export const GROUP_KEY_FIELDS = 20;

/**
 * An excepted group's own key (ENG-641): the holder's other profiled fields read for that group's records and judged
 * against the target's keys (relationshipValidation.groupOwnKey). Found, the pattern's rule keeps it as a condition (the
 * group's value is held in the model, as a code's meaning is) and the evidence says what was found, in counts; not
 * found, any condition for that group is dropped. Best effort: what cannot be read or written leaves the link as tested.
 */
async function learnGroupKey(deps: OntologyDeps, ctx: Context, patternId: string, ends: TestEnds, group: { field: string; value: string }): Promise<void> {
  const actor = actorOf(ctx);
  try {
    const candidates = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
      [...new Set((await fieldProfileRepo.latestForConnection(db, ends.holder.connectionId)).filter((f) => f.sourceObject === ends.holder.object).map((f) => f.fieldPath))]
        .slice(0, GROUP_KEY_FIELDS), { readOnly: true });
    const own = await groupOwnKey(deps, ctx, ends, group, candidates);
    await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const p = (await relationshipPatternRepo.lock(db, patternId))!;
      const before = conditionsOf(p.rule) ?? [];
      const others = before.filter((c) => !(c.whenField === group.field && c.values.includes(group.value)));
      const conditions = own === undefined ? others
        : [...others, { whenField: own.whenField, values: [own.value], field: own.field, ...(own.transform === undefined ? {} : { keyTransform: own.transform }) }];
      if (JSON.stringify(conditions) === JSON.stringify(before)) return;
      const { conditions: _was, ...rule } = (p.rule ?? {}) as Record<string, unknown>;
      const updated = (await relationshipPatternRepo.update(db, p.id, { rule: (conditions.length === 0 ? rule : { ...rule, conditions }) as never }))!;
      const statement = own === undefined
        ? `the records of ${ends.holder.object} in the group of ${group.field} it no longer holds for hold no other field of ${ends.target.object} keys`
        : `the records of ${ends.holder.object} in one group of ${group.field} hold ${ends.target.object}.${ends.target.field} keys in ${own.field}${own.transform === undefined ? '' : ', written differently'}: ${own.matched} of ${own.tested} values`;
      await insertEvidence(db, updated, {
        id: uuidv7(), organisationId: p.organisationId, patternId, kind: 'validation', outcome: own === undefined ? 'insufficient' : 'pass', method: VALIDATION_METHOD,
        tested: own?.tested ?? 0, matched: own?.matched ?? 0,
        tests: [{ test: 'exceptions', outcome: own === undefined ? 'insufficient' : 'pass', detail: statement }] as never,
        scope: { holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion, group_key: true, read_at: new Date().toISOString() } as never,
        statement: statement.slice(0, 1000), membershipId: actor.membershipId, servicePrincipalId: actor.servicePrincipalId,
      });
      await event(db, p, {
        from: p.state, to: p.state, stale: p.stale, before: Number(p.confidence), after: Number(p.confidence),
        cause: own === undefined ? 'a group keyed elsewhere no longer found' : `a group keyed elsewhere: ${statement}`,
      }, actor.membershipId);
    });
  } catch (error) {
    deps.logger.failure('a group\'s own key could not be looked for', error, { event: 'ontology.relationship_group_key_unread', resourceType: 'relationship_pattern', resourceId: patternId });
  }
}

/**
 * Stage 6 (ENG-642; v1.2 item 1): the meaning test. First the typed ends: a link into a field that is not its records'
 * declared key, which Silo reads as a date, time, amount or flag, cannot be a reference, whatever its values do (each is
 * different by chance). Then whether its meaning is established, said in the evidence; that never changes the verdict on
 * the values, only whether the link is used as fact. Best effort: an ontology that cannot be read leaves it to the values.
 */
async function meaningTest(deps: OntologyDeps, ctx: Context, patternId: string, ends: TestEnds, asOf: AsOf | undefined)
  : Promise<{ conflict?: string | undefined; meaning: { established: boolean; detail: string } }> {
  const organisationId = ctx.request.organisationId!;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = (await relationshipPatternRepo.findById(db, patternId))!;
    const m = patternMeaning(p);
    const target = noun(ends.target.object);
    const holder = `${ends.holder.object}.${ends.holder.field}`;
    const detail = m.authority === 'declared' ? 'declared by the source, or by a person through the ontology'
      : m.authority === 'person' ? `confirmed by a person${m.words === null ? '' : `: ${m.words.slice(0, 100)}`}`
        : m.authority === 'documented' ? `documented: ${(m.documented ?? '').slice(0, 200)}`
        : m.authority === 'ai' ? `read by Silo's AI as ${m.role} (${(m.reasons ?? '').slice(0, 160)}); a person may say it is wrong`
        : m.authority === 'behaviour' ? `its records behave as references to the ${target} named (${(m.reasons ?? '').slice(0, 160)}); a person may say it is wrong`
        : m.authority === 'learned' ? `learned from a person's answer about fields of this name (${(m.reasons ?? '').slice(0, 160)}); a person may say it is wrong here`
        : m.says === 'replacement' ? `${holder} is named for a ${target} replacing another`
          : m.says === 'target' ? `${holder} is named for the ${target} it refers to`
            : `${holder} is named "${m.role}": nothing says what it names is a ${target}`;
    const meaning = { established: m.established, detail: detail.slice(0, 280) };
    // A key of several fields, or one held once per period, is the target's by its whole key, not one field.
    if ((ends.extraKeyFields ?? []).length > 0 || asOf !== undefined || m.authority === 'declared') return { meaning };
    try {
      const main = await ontologyBranchRepo.findMain(db);
      if (main?.headVersionId === null || main?.headVersionId === undefined) return { meaning };
      const content = await readContent(db, organisationId, main.headVersionId);
      const at = (c: { connectionId: string; sourceObject: string }) => c.connectionId === ends.target.connectionId && c.sourceObject === ends.target.object;
      const type = content.objectTypes.find((t) => t.status === 'active' && t.contributingObjects.some(at));
      const property = type?.properties.find((x) => x.status !== 'retired' && x.mappings.some((mm) => at(mm) && mm.fieldPath === ends.target.field));
      let declaredKey = type?.contributingObjects.find(at)?.identifierFieldPath === ends.target.field;
      if (!declaredKey) {
        try {
          const o = await createSourceSchemas(db).object(ends.target.connectionId, ends.target.object);
          declaredKey = (o.identifier.length === 1 && o.identifier[0] === ends.target.field) || (o.uniqueKeys ?? []).some((k) => k.length === 1 && k[0] === ends.target.field);
        } catch {
          // A connection whose manifest cannot be read: its identifier is the contributing object's, read above.
        }
      }
      const params = (property?.typeParams ?? {}) as Record<string, unknown>;
      const conflict = valueNotKey({
        object: ends.target.object, field: ends.target.field, declaredKey, dataType: property?.dataType,
        money: params['currency'] !== undefined || params['currencyProperty'] !== undefined,
      });
      return { conflict, meaning };
    } catch {
      return { meaning };
    }
  }, { readOnly: true });
}

// One test per pattern at a time in this process: a second question waits for the first's verdict.
const inFlight = new Map<string, Promise<void>>();

/** Tests a pattern now against its source records and writes what it found. */
async function validate(deps: OntologyDeps, ctx: Context, patternId: string, ends: TestEnds): Promise<void> {
  const key = `${ctx.request.organisationId}:${patternId}`;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const work = (async () => {
    const actor = actorOf(ctx);
    // The holder's low-cardinality fields, from its latest profile, by which failures are examined (CH-73).
    const groupFields = ends.groupFields ?? await inTransaction(deps.databases.pool('control'), ctx.request, async (db) =>
      (await fieldProfileRepo.latestForConnection(db, ends.holder.connectionId))
        .filter((f) => f.sourceObject === ends.holder.object && f.fieldPath !== ends.holder.field && f.distinctCount !== null
          && Number(f.distinctCount) >= 2 && Number(f.distinctCount) <= GROUP_FIELD_MAX)
        .sort((a, b) => Number(a.distinctCount) - Number(b.distinctCount)).slice(0, GROUP_FIELDS).map((f) => f.fieldPath), { readOnly: true });
    // CH-78: a key written differently on the two sides is looked up as the target writes it.
    // ENG-641: a key of several fields is read and looked up as tuples.
    const stored = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => relationshipPatternRepo.findById(db, patternId), { readOnly: true });
    const rule = stored?.rule;
    // ENG-802: chosen by Silo's AI among the kinds its whole numbers fit: tested as named for it.
    const namedByAi = stored !== undefined && chosenOf(stored.meaning) !== undefined;
    const transform = ends.transform ?? transformOf(rule);
    const extraKeyFields = ends.extraKeyFields ?? extraKeyFieldsOf(rule);
    const asOf = ends.asOf ?? asOfOf(rule);
    // Stage 6: the meaning test. A link into a value, not a key, fails without reading a record.
    const meant = await meaningTest(deps, ctx, patternId, { ...ends, ...(extraKeyFields === undefined ? {} : { extraKeyFields }) }, asOf);
    const read: Observed | Unread = meant.conflict !== undefined
      ? {
        kind: 'observed', observations: [], complete: false, integers: false, distinctive: false, named: false, hmacKeyVersionId: '', meaningConflict: meant.conflict,
        scope: { holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion, method: 'meaning', read_at: new Date().toISOString() },
      }
      : await observe(deps, ctx, {
        ...ends, groupFields, ...(transform === undefined ? {} : { transform }), ...(extraKeyFields === undefined ? {} : { extraKeyFields }), ...(asOf === undefined ? {} : { asOf }),
        ...(namedByAi ? { namedByAi } : {}),
      });
    const observed: Observed | Unread = read.kind === 'observed' && meant.conflict === undefined ? { ...read, meaning: meant.meaning } : read;
    let devalidated: RelationshipPattern | undefined;
    let held: RelationshipPattern | undefined;
    const judged = await inTransaction(deps.databases.pool('control'), ctx.request, async (db): Promise<Judgement | undefined> => {
      if (observed.kind === 'unread') {
        // A source that cannot be read is not evidence against the link (CH-98): said, nothing else changes.
        const p = (await relationshipPatternRepo.lock(db, patternId))!;
        await insertEvidence(db, p, {
          id: uuidv7(), organisationId: p.organisationId, patternId, kind: 'validation', outcome: 'insufficient', method: VALIDATION_METHOD,
          tests: [{ test: observed.test, outcome: 'insufficient', detail: observed.statement }] as never,
          scope: { holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion, read_at: new Date().toISOString() } as never,
          statement: observed.statement.slice(0, 1000), membershipId: actor.membershipId, servicePrincipalId: actor.servicePrincipalId,
        });
        return undefined;
      }
      const applied = await apply(db, patternId, extraKeyFields === undefined ? ends : { ...ends, extraKeyFields }, observed, 'validation', actor);
      if (applied.devalidated) devalidated = applied.pattern;
      if (applied.holds) held = applied.pattern;
      return applied.judgement;
    });
    if (devalidated !== undefined) await tellOwners(deps, ctx, [devalidated]);
    if (held !== undefined) await tellWorkspace(deps, ctx, { holds: [held] });
    // ENG-641: a link between records of the same kind (a bill of materials) is measured as a hierarchy when it holds.
    if (judged?.outcome === 'pass' && transform === undefined && extraKeyFields === undefined && asOf === undefined) await learnHierarchy(deps, ctx, patternId, ends);
    // ENG-641: the link holds except for one group of records: that group's own key is looked for, its records read.
    if (judged?.exception !== undefined && judged.exceptionGroup !== undefined && observed.kind === 'observed' && extraKeyFields === undefined) {
      const at = (observed.groupFields ?? []).indexOf(judged.exception.field);
      const value = at < 0 ? undefined : observed.groupValues?.[at]?.[judged.exceptionGroup];
      if (value !== undefined && value !== '') await learnGroupKey(deps, ctx, patternId, { ...ends, ...(transform === undefined ? {} : { transform }) }, { field: judged.exception.field, value });
    }
    deps.logger.info('a relationship was tested against its source records', {
      event: 'ontology.relationship_tested', resourceType: 'relationship_pattern', resourceId: patternId, outcome: judged?.outcome ?? 'unread',
    });
    // CH-95: every test is audited, in counts.
    await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordEvent(db, auditActor(ctx), ctx.correlationId, {
      event: 'relationship_tested', resource: { type: 'relationship_pattern', id: patternId },
      detail: { outcome: judged?.outcome ?? 'unread', tested: judged?.tested ?? 0, matched: judged?.matched ?? 0, new_tested: judged?.newTested ?? 0 },
    }));
    // D-53: values proven, meaning unsaid: an answer standing for later systems is applied before anyone is asked.
    if (judged?.outcome === 'pass') await applyStandingAnswers(deps, ctx, undefined, [patternId]);
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/**
 * Stage 8: a pattern tested now against its source records, read through the connector versions its objects are typed
 * through now; the evidence that test wrote, or undefined where its objects are no longer typed (nothing to read through).
 */
export async function testPatternNow(deps: OntologyDeps, ctx: Context, patternId: string): Promise<RelationshipEvidence | undefined> {
  const ends = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await relationshipPatternRepo.findById(db, patternId);
    if (p === undefined) return undefined;
    const holderVersion = await contributingObjectRepo.connectorVersionOf(db, p.holderConnectionId, p.holderObject);
    const targetVersion = await contributingObjectRepo.connectorVersionOf(db, p.targetConnectionId, p.targetObject);
    if (holderVersion === undefined || targetVersion === undefined) return undefined;
    return {
      cardinality: p.expectedCardinality,
      holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField, connectorVersion: holderVersion },
      target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField, connectorVersion: targetVersion },
    } satisfies TestEnds;
  }, { readOnly: true });
  if (ends === undefined) return undefined;
  await validate(deps, ctx, patternId, ends);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await relationshipEvidenceRepo.forPattern(db, patternId, 1))[0], { readOnly: true });
}

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function standRoutes(deps: OntologyDeps, ctx: Context, body: z.output<typeof standRoutesContract.body>): Promise<{ routes: RouteStanding[] }> {
  const organisationId = ctx.request.organisationId!;
  const { membershipId } = actorOf(ctx);
  // Where each stands now, in one transaction; then the tests the caller asked for; then those routes read again.
  const offMap = new Set<number>();
  const rows: (RelationshipPattern | undefined)[] = [];
  const out = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const standings: RouteStanding[] = [];
    for (const [i, ends] of body.routes.entries()) {
      const p = await patternFor(db, organisationId, ends, membershipId);
      if (p === undefined) offMap.add(i);
      rows.push(p);
      standings.push(p === undefined ? notOnTheMap(ends) : await standingOf(db, p, ends));
    }
    return standings;
  });
  const tested = body.validate ? out.map((s, i) => (!s.usable && s.state !== 'rejected' && !offMap.has(i) ? i : -1)).filter((i) => i >= 0) : [];
  for (const i of tested) await validate(deps, ctx, out[i]!.patternId, body.routes[i]!);
  if (tested.length > 0) {
    await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      for (const i of tested) {
        rows[i] = (await relationshipPatternRepo.findById(db, out[i]!.patternId))!;
        out[i] = await standingOf(db, rows[i], body.routes[i]!);
      }
    }, { readOnly: true });
  }
  // Stage 12 (ENG-649): a task needed a link whose meaning only a person can give: its question is asked first.
  const wanted = ctx.caller === 'executor' ? out.flatMap((s, i) => (s.refusal?.outcome === 'meaning' && rows[i] !== undefined ? [rows[i]!.id] : [])) : [];
  if (wanted.length > 0) await inTransaction(deps.databases.pool('control'), ctx.request, (db) => relationshipPatternRepo.markWanted(db, wanted));
  // Stage 9 (ENG-645): what a test found is told only to one who may see what it read; whether the link stands is not
  // changed by who asks.
  const reader = await mapReader(deps, ctx, rows.filter((p): p is RelationshipPattern => p !== undefined));
  return { routes: out.map((s, i) => (rows[i] === undefined || reader.seesEvidence(rows[i]) ? s : withheldStanding(s))) };
}

const WITHHELD_FOUND = 'what its tests found is not shown to you, as they read fields you may not see plainly or markings you do not hold';

/** A standing with what its tests found left out, for one who may not see what they read (stage 9). */
function withheldStanding(s: RouteStanding): RouteStanding {
  return {
    ...s,
    ...(s.validation === undefined ? {} : { validation: { ...s.validation, statement: `proven against its source records; ${WITHHELD_FOUND}` } }),
    ...(s.refusal === undefined ? {} : { refusal: { ...s.refusal, statement: WITHHELD_FOUND } }),
  };
}

/** A link discovery found: its ends, how it was found, what its values showed, and the state its score earns. */
export interface Discovered {
  ends: PatternEnds;
  origin: 'value_overlap' | 'naming';
  state: 'discovered' | 'inferred';
  confidence: number;
  statement: string;
  /** The holder's values read, each with whether the target's keys held it. Fingerprinted here, then dropped. */
  values?: readonly { value: string; held: boolean }[] | undefined;
  complete?: boolean | undefined;
  /** CH-78: the key written differently on the two sides; kept in the pattern's rule, so tests and answers convert it. */
  transform?: KeyTransform | undefined;
  /** ENG-641: a key of several fields: the pairs beyond the first, kept in the pattern's rule. */
  extraKeyFields?: ExtraKeyFields | undefined;
  /** Stage 6: the target holds the key once per period; kept in the pattern's rule, so tests and answers resolve it at a date. */
  asOf?: AsOf | undefined;
  /** Stage 7: found by the fingerprint index: its fingerprints, made under that key version, in place of values. */
  fingerprints?: { keyVersionId: string; observed: readonly { fingerprint: string; held: boolean }[] } | undefined;
  /** ENG-802: whole numbers fitting several kinds of record, this one chosen by Silo's AI from the field's name; kept on its meaning. */
  chosen?: { reasons: string; among: number } | undefined;
}


/** The rule a pattern starts with: exact, converted (CH-78) or a key of several fields (ENG-641); held once per period or not (stage 6). */
const ruleOf = (m: { transform?: KeyTransform | undefined; extraKeyFields?: ExtraKeyFields | undefined; asOf?: AsOf | undefined }): Record<string, unknown> | undefined => {
  const compare = m.transform !== undefined ? { compare: 'transform', transform: m.transform }
    : m.extraKeyFields !== undefined ? { compare: 'composite', extraKeyFields: m.extraKeyFields } : undefined;
  return m.asOf === undefined ? compare : { ...(compare ?? { compare: 'exact' }), asOf: m.asOf };
};


/** What documentation says a link's field is (stage 7: a dictionary's description, a vendor pack's meaning). */
const documentedOf = (meaning: unknown): string | null => {
  const documented = ((meaning ?? {}) as { documented?: unknown }).documented;
  return typeof documented === 'string' && documented.trim() !== '' ? documented.trim() : null;
};

/**
 * ENG-788: what Silo's AI read a field named for a role to name, where it said the field names the record its values match.
 * Not once a person rejected the link: their word is final until they undo it.
 */
const aiOf = (meaning: unknown, state: string): { role: string; reasons: string } | null => {
  const ai = ((meaning ?? {}) as { ai?: { names?: unknown; sure?: unknown; role?: unknown; reasons?: unknown } }).ai;
  // Only a sure reading settles it; an unsure one is shown to the person asked, never used as fact.
  if (state === 'rejected' || ai === undefined || ai.names !== true || ai.sure !== true || typeof ai.role !== 'string' || typeof ai.reasons !== 'string') return null;
  return { role: ai.role, reasons: ai.reasons };
};

/** A person's own words for a link, where they gave them when confirming it (stage 6). */
const wordsOf = (meaning: unknown): string | null => {
  const words = ((meaning ?? {}) as { words?: unknown }).words;
  return typeof words === 'string' && words.trim() !== '' ? words.trim() : null;
};

/**
 * Stage 6 (ENG-642; v1.2 item 1): a pattern's meaning, from its names, its origin and a person's confirmation
 * (utils/linkMeaning.util.ts). Confirmed by a person is their word for it; a declared link is the source's own.
 */
export function patternMeaning(p: RelationshipPattern): LinkMeaningView {
  const extra = (extraKeyFieldsOf(p.rule) ?? []).map((k) => ({ holderField: k.foreignKeyField, targetField: k.referencedField }));
  return meaningOf({
    holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField },
    target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField },
  }, p.origin, p.state === 'confirmed' && p.confirmedAt !== null, wordsOf(p.meaning), extra, documentedOf(p.meaning), aiOf(p.meaning, p.state),
  p.state === 'rejected' ? null : behaviourOf(p.meaning), p.state === 'rejected' ? null : lessonOf(p.meaning));
}

/** ENG-802: Silo's AI's choice of this kind of record among those a whole-number field's values fit, where it made one. */
export const chosenOf = (meaning: unknown): { reasons: string; among: number } | undefined => {
  const c = ((meaning ?? {}) as { chosen?: { reasons?: unknown; among?: unknown } }).chosen;
  return c !== undefined && c !== null && typeof c.reasons === 'string' && typeof c.among === 'number' ? { reasons: c.reasons, among: c.among } : undefined;
};

/** ENG-800: the lesson applied to a link (from a person's answer about others), where one is. */
export const lessonOf = (meaning: unknown): LessonMeaning | null => {
  const l = ((meaning ?? {}) as { lesson?: { answer?: unknown; role?: unknown; system?: unknown; words?: unknown } }).lesson;
  if (l === undefined || l === null) return null;
  return {
    ...(l.answer === 'yes' || l.answer === 'no' ? { answer: l.answer } : {}), ...(typeof l.role === 'string' ? { role: l.role } : {}),
    ...(l.system === true ? { system: true } : {}), ...(typeof l.words === 'string' ? { words: l.words } : {}),
  };
};

/** ENG-790: what the link's records showed (verdict and words), where they were read. */
export const behaviourOf = (meaning: unknown): BehaviourMeaning | null => {
  const b = ((meaning ?? {}) as { behaviour?: { verdict?: unknown; words?: unknown; checked?: unknown } }).behaviour;
  return b !== undefined && (b.verdict === 'supports' || b.verdict === 'contradicts' || b.verdict === 'insufficient') && typeof b.words === 'string'
    ? { verdict: b.verdict, words: b.words, ...(typeof b.checked === 'boolean' ? { checked: b.checked } : {}) } : null;
};

/** Why a link whose values hold is not used: its name says it is something else, and nothing says that is the record it matches. */
function unestablished(p: RelationshipPattern, m: LinkMeaningView): string {
  const target = noun(p.targetObject);
  return `its values hold, but ${p.holderObject}.${p.holderField} is named "${m.role}", not for a ${target}, and nothing says what it names is one, `
    + 'so a person who may confirm the model decides whether it is a link';
}


/**
 * Discovery's findings entered on the map (CH-20): new patterns at the state their score earns, existing ones given the
 * values not seen before. Best effort: a map that cannot be written never stops a derivation.
 */
export async function recordDiscovered(deps: OntologyDeps, ctx: Context, found: readonly Discovered[]): Promise<void> {
  const organisationId = ctx.request.organisationId!;
  const actor = actorOf(ctx);
  for (const f of found) {
    try {
      const values = f.values ?? [];
      const hashed = values.length === 0 ? { keyVersionId: f.fingerprints?.keyVersionId ?? '', fingerprints: [] as string[] } : await fingerprintsOf(deps, ctx, values.map((v) => v.value));
      // Stage 7: the index's fingerprints are the evidence as they are; nothing is hashed again.
      const observations = values.length > 0 ? values.map((v, i) => ({ fingerprint: hashed.fingerprints[i]!, held: v.held, ambiguous: false }))
        : (f.fingerprints?.observed ?? []).map((o) => ({ fingerprint: o.fingerprint, held: o.held, ambiguous: false }));
      const observed: Observed = {
        kind: 'observed', complete: f.complete === true, integers: false, distinctive: false, named: true, hmacKeyVersionId: hashed.keyVersionId,
        observations,
        scope: { order: 'source', values: values.length, read_at: new Date().toISOString() },
      };
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        let p = await findByEnds(db, organisationId, f.ends);
        if (p === undefined) {
          const confidence = values.length === 0 ? f.confidence : confidenceOf(0, 0);
          const entered = await relationshipPatternRepo.insertUnlessPresent(db, {
            id: uuidv7(), ...endsKey(organisationId, f.ends), expectedCardinality: f.ends.cardinality, state: 'discovered', confidence: confidence.toFixed(4),
            confidenceMethod: 'containment_beta_v1', origin: f.origin, discoveredBy: actor.membershipId,
            ...(ruleOf(f) === undefined ? {} : { rule: ruleOf(f) as never }),
          });
          if (entered !== undefined) {
            await event(db, entered, { from: null, to: 'discovered', stale: false, before: null, after: confidence, cause: `discovered: ${f.statement}` }, actor.membershipId);
          }
          p = entered ?? (await findByEnds(db, organisationId, f.ends))!;
        }
        // CH-78: a key found written differently where it was compared as written: the map learns how it converts.
        if (f.transform !== undefined && transformOf(p.rule) === undefined) {
          p = (await relationshipPatternRepo.update(db, p.id, { rule: { ...(p.rule as object ?? {}), compare: 'transform', transform: f.transform } as never }))!;
        }
        // ENG-802: chosen by Silo's AI among the kinds its whole numbers fit: kept, so its values are tested as named for it.
        if (f.chosen !== undefined && chosenOf(p.meaning) === undefined) {
          p = (await relationshipPatternRepo.update(db, p.id, { meaning: { ...((p.meaning ?? {}) as object), chosen: { ...f.chosen, at: new Date().toISOString() } } as never }))!;
        }
        // Stage 6: a key found held once per period: the map learns the dates it is followed at.
        if (f.asOf !== undefined && asOfOf(p.rule) === undefined) {
          p = (await relationshipPatternRepo.update(db, p.id, { rule: { ...(p.rule as object ?? {}), asOf: f.asOf } as never }))!;
        }
        if (observations.length > 0) await apply(db, p.id, f.ends, observed, 'discovery', actor, { state: f.state, statement: f.statement });
        else if (f.state === 'inferred' && p.state === 'discovered') {
          const updated = (await relationshipPatternRepo.update(db, p.id, { state: 'inferred' }))!;
          await event(db, updated, { from: 'discovered', to: 'inferred', stale: false, before: Number(p.confidence), after: Number(p.confidence), cause: `discovered: ${f.statement}` }, actor.membershipId);
        }
      });
    } catch (error) {
      deps.logger.failure('a discovered relationship could not be entered on the map', error, {
        event: 'ontology.relationship_unrecorded', resourceType: 'connection', resourceId: f.ends.holder.connectionId,
      });
    }
  }
}

/** Who acted, for the audit log: the person, the service principal, or the service itself in the organisation. */
function auditActor(ctx: Context): Acting {
  return { organisationId: ctx.request.organisationId!, membershipId: ctx.request.membershipId, servicePrincipalId: ctx.request.servicePrincipalId };
}

// ------------------------------------------------------------------------------------- tested in the background (CH-23)

export const RELATIONSHIP_TESTS = 'relationship_tests';
/** The most patterns one background job tests, the strongest first. */
export const BACKGROUND_TESTS = 50;

/** Queues the tests of a connection's links not yet proven, as the person who connected it, so most stand before anyone asks. */
export async function queueRelationshipTests(deps: OntologyDeps, ctx: Context, connectionId: string, recheck = false): Promise<boolean> {
  if (deps.backgroundTests === false) return false;
  try {
    const queued = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      if ((await relationshipPatternRepo.candidatesFor(db, connectionId, recheck, 1)).length === 0) return false;
      await enqueueJob(db, ctx.request, { kind: RELATIONSHIP_TESTS, service: 'ontology', subject: { connectionId, recheck } });
      return true;
    });
    if (queued) deps.wakeJobs?.();
    return queued;
  } catch (error) {
    deps.logger.failure('the relationship tests could not be queued', error, { event: 'ontology.relationship_tests_unqueued', resourceType: 'connection', resourceId: connectionId });
    return false;
  }
}

/**
 * What to test next in the background (pure; CH-36, CH-72, decided idea 8): a stale link first, as answers wait on it;
 * then where a test teaches most, the most uncertain and the least tested, with a link like one already proven (the same
 * key, or the same field name) brought forward. Use never enters it, and confidence is not changed by it. The order of a
 * question's own tests stays highest confidence first (CH-31).
 */
export function testPriority(p: { stale: boolean; confidence: number; tested: number }, similar: boolean, needed = false): number {
  // A stale link first of all: above anything else (at most 3).
  if (p.stale) return 4.5;
  const uncertainty = 4 * p.confidence * (1 - p.confidence);
  const unexplored = 1 / Math.sqrt(1 + p.tested);
  // Stage 8 (v1.2 item 7): a link something already depends on is tested before anyone asks, ahead of the rest (every
  // other part of the priority is at most 1.5), and in order among them by what a test teaches.
  return (needed ? 1.5 : 0) + 0.5 * uncertainty + 0.5 * unexplored + (similar ? 0.5 : 0);
}

/**
 * Each inferred route in main tied to its pattern on the map, where it was not yet: a link applied after discovery is the
 * map's pattern followed through the ontology, never a second, unrelated link.
 */
export async function tieRoutes(db: Queryable, organisationId: string): Promise<void> {
  const main = await ontologyBranchRepo.findMain(db);
  if (main?.headVersionId === null || main?.headVersionId === undefined) return;
  const content = await readContent(db, organisationId, main.headVersionId);
  // Content carries what routeEndsOf reads of a manifest: the types' contributing objects and the links' routes.
  const manifest = content as unknown as OntologyManifest;
  for (const l of content.linkTypes.filter((x) => x.status === 'active')) {
    for (const r of l.routes.filter(needsStanding)) {
      const ends = routeEndsOf(manifest, l, r);
      if (ends === undefined) continue;
      const p = await findByEnds(db, organisationId, ends);
      if (p !== undefined && p.routeId === null) await relationshipPatternRepo.update(db, p.id, { linkTypeId: l.id, routeId: r.id });
    }
  }
}

/**
 * ENG-799: how long each follow-up pass of the readings waits: a backlog is read again after a minute; after a failure,
 * from minutes to a day; then no more. Logged each time.
 */
const READINGS_RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 8 * 3_600_000, 24 * 3_600_000];

async function followUpReadings(deps: OntologyDeps, ctx: Context, connectionId: string, tries: number, ...done: ReadingsDone[]): Promise<void> {
  const failed = done.reduce((n, d) => n + d.failed, 0);
  const remaining = done.reduce((n, d) => n + d.remaining, 0);
  if (failed === 0 && remaining === 0) return;
  const delays = deps.readingsRetryMs ?? READINGS_RETRY_MS;
  // A backlog alone is read again at the first delay, without counting as a try; a failure counts.
  const next = failed > 0 ? tries + 1 : tries;
  if (next >= delays.length) {
    deps.logger.warn('Silo stopped trying to read what some links mean', { event: 'ontology.readings_given_up', resourceType: 'connection', resourceId: connectionId, count: failed + remaining, attempt: tries });
    return;
  }
  const wait = delays[failed > 0 ? next : 0]!;
  try {
    const { sessionId: _session, ...request } = ctx.request;
    await inTransaction(deps.databases.pool('control'), request, async (db) => {
      // One waiting follow-up for the organisation at a time.
      if (await backgroundJobRepo.queuedWith(db, RELATIONSHIP_TESTS, 'ontology', 'readings', 'true')) return;
      // As the person who connected the system, outside their session: it may run after they have signed out.
      await enqueueJob(db, request, {
        kind: RELATIONSHIP_TESTS, service: 'ontology', subject: { connectionId, readings: true, tries: next }, notBefore: new Date(Date.now() + wait),
      });
    });
    deps.logger.info('Silo will read what some links mean again', { event: 'ontology.readings_follow_up', resourceType: 'connection', resourceId: connectionId, count: failed + remaining, attempt: next, durationMs: wait });
  } catch (error) {
    deps.logger.failure('a follow-up of Silo\'s readings could not be queued', error, { event: 'ontology.readings_follow_up_unqueued', resourceType: 'connection', resourceId: connectionId });
  }
}

/** The background job: each link the connection holds or is referred to by, still to be tested, tested now. */
export function relationshipTestsJob(deps: OntologyDeps,
  settle?: (deps: OntologyDeps, ctx: Context, connectionId: string) => Promise<number>): JobHandler {
  return {
    kind: RELATIONSHIP_TESTS,
    notify: false,
    async run(run) {
      const subject = run.job.subject as { connectionId?: string; recheck?: boolean; readings?: boolean; tries?: number } | null;
      const connectionId = String(subject?.connectionId);
      const recheck = subject?.recheck === true;
      // ENG-799: a follow-up pass asked for later reads what the last one left; it tests nothing new.
      const followUp = subject?.readings === true;
      // The job runs in the ontology service, as the person who connected the system.
      const ctx: Context = { request: run.ctx.request, correlationId: run.ctx.correlationId, caller: 'ontology' };
      await inTransaction(deps.databases.pool('control'), ctx.request, (db) => tieRoutes(db, ctx.request.organisationId!));
      const todo = followUp ? [] : await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        const out: { id: string; ends: TestEnds }[] = [];
        const proven = await relationshipPatternRepo.provenEnds(db, 2_000);
        const similar = (p: RelationshipPattern) => proven.some((x) => (x.targetConnectionId === p.targetConnectionId && x.targetObject === p.targetObject
          && x.targetField === p.targetField) || x.holderField.toLowerCase() === p.holderField.toLowerCase());
        // Stage 7: the organisation's scorer's estimate, where it has one, in place of the values' confidence alone: the
        // links it is least sure of are tested first (an estimate orders tests; it never decides use).
        const candidates = await relationshipPatternRepo.candidatesFor(db, connectionId, recheck, 500);
        const scores = await scoresOf(db, ctx.request.organisationId!, candidates);
        // Stage 8 (v1.2 item 7): what something depends on is tested first: a link an app, saved view, set, Cron or Action
        // type uses (the artefacts implementing a use case's requirements among them, ENG-626), or one in a route proven
        // end to end.
        const used = new Set((await ontologyDependencyRepo.liveForElements(db, [...new Set(candidates.flatMap((p) => (p.linkTypeId === null ? [] : [p.linkTypeId])))]))
          .map((d) => d.elementRef));
        const chained = new Set((await relationshipChainRepo.recent(db, 200)).flatMap((c) => (c.hops as { linkTypeId: string; routeId: string }[]).flatMap((h) => [h.linkTypeId, h.routeId])));
        const needed = (p: RelationshipPattern) => (p.linkTypeId !== null && used.has(p.linkTypeId)) || chained.has(p.id) || (p.routeId !== null && chained.has(p.routeId));
        const ranked = candidates
          .map((p) => ({ p, priority: testPriority({ stale: p.stale, confidence: scores.get(p.id) ?? Number(p.confidence), tested: p.tested }, p.state !== 'validated' && p.state !== 'confirmed' && similar(p), needed(p)) }))
          .sort((a, b) => b.priority - a.priority).slice(0, BACKGROUND_TESTS).map((x) => x.p);
        for (const p of ranked) {
          // Read through the connector versions its objects are typed through now; an object no type is fed by yet waits.
          const holderVersion = await contributingObjectRepo.connectorVersionOf(db, p.holderConnectionId, p.holderObject);
          const targetVersion = await contributingObjectRepo.connectorVersionOf(db, p.targetConnectionId, p.targetObject);
          if (holderVersion === undefined || targetVersion === undefined) continue;
          out.push({
            id: p.id,
            ends: {
              cardinality: p.expectedCardinality,
              holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField, connectorVersion: holderVersion },
              target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField, connectorVersion: targetVersion },
            },
          });
        }
        return out;
      }, { readOnly: true });
      let done = 0;
      await run.stage('testing_links');
      for (const t of todo) {
        if (run.signal.aborted) break;
        await validate(deps, ctx, t.id, t.ends);
        done += 1;
      }
      // Stage 7: the scorer learns from what these tests found.
      if (done > 0) await refitScorer(deps, ctx, (p) => patternMeaning(p).established);
      // D-53: links now waiting on a person's word that an answer standing for later systems covers, decided under it.
      const answered = done > 0 ? await applyStandingAnswers(deps, ctx, connectionId) : 0;
      // ENG-800: what Silo learned from people's answers, applied to the links these tests proved.
      if (done > 0) await applyLessons(deps, ctx).catch((error: unknown) => deps.logger.warn('what Silo learned could not be applied', {
        event: 'ontology.lessons_unapplied', resourceType: 'connection', resourceId: connectionId, reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
      }));
      // ENG-808: links left for a person when the types were made, on their names alone, settled where these tests proved them.
      const settled = done > 0 && settle !== undefined ? await settle(deps, ctx, connectionId).catch((error: unknown) => {
        deps.logger.warn('proven links could not be settled', {
          event: 'ontology.proven_links_unsettled', resourceType: 'connection', resourceId: connectionId, reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
        });
        return 0;
      }) : 0;
      // ENG-790: how the records of links still waiting behave (and of those only the AI's reading settles), read first.
      const failedWhole: ReadingsDone = { read: 0, failed: 1, remaining: 0 };
      const behaviour = await readLinkBehaviour(deps, ctx).catch((error: unknown) => {
        deps.logger.warn('how some links\' records behave could not be read', {
          event: 'ontology.behaviour_unread', resourceType: 'connection', resourceId: connectionId, reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
        });
        return failedWhole;
      });
      // ENG-788: and what is still waiting, read by Silo's AI (a person may say it is wrong at any time), whether these tests
      // proved it or a task did.
      const meanings = await readLinkMeanings(deps, ctx).catch((error: unknown) => {
        deps.logger.warn('Silo\'s AI could not read what links mean', {
          event: 'ontology.meaning_unread', resourceType: 'connection', resourceId: connectionId, reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
        });
        return failedWhole;
      });
      // ENG-799: readings that failed, or were left for another pass, are read later without waiting on another connection.
      await followUpReadings(deps, ctx, connectionId, subject?.tries ?? 0, behaviour, meanings);
      return { connectionId, tested: done, answered, settled };
    },
  };
}

// ---------------------------------------------------------------------------------------------- people (CH-13, CH-111)

function viewOf(p: RelationshipPattern, statement: string | null, score: number | null = null, shown = true): PatternView {
  const view: PatternView = {
    id: p.id, state: p.state, stale: p.stale, staleCause: p.staleCause, confidence: Number(p.confidence), tested: p.tested, matched: p.matched,
    origin: p.origin, expectedCardinality: p.expectedCardinality,
    holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField },
    target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField },
    linkTypeId: p.linkTypeId, routeId: p.routeId, keyTransform: transformOf(p.rule) ?? null, extraKeyFields: extraKeyFieldsOf(p.rule) ?? null,
    keyConditions: conditionsOf(p.rule) ?? null, hierarchy: hierarchyRuleOf(p.rule) ?? null, meaning: patternMeaning(p), asOf: asOfOf(p.rule) ?? null,
    score: score === null ? null : Math.round(score * 1000) / 1000,
    validatedAt: p.validatedAt, confirmedAt: p.confirmedAt, statement, updatedAt: p.updatedAt, evidenceWithheld: false,
  };
  // Stage 9 (ENG-645): what its evidence found (confidence, counts, words, the scorer's estimate, the values that pick out
  // the groups keyed elsewhere, a hierarchy's measures) only for one who may see what it read; its state and ends stay.
  return shown ? view : {
    ...view, confidence: null, tested: null, matched: null, score: null, statement: null, keyConditions: null, hierarchy: null,
    staleCause: p.stale ? `out of date; ${WITHHELD_FOUND}` : null, evidenceWithheld: true,
  };
}

const notFound = () => new AppError('not_found', 'no such link on the map', { code: 'ontology.relationship_not_found' });

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function listRelationships(deps: OntologyDeps, ctx: Context, query: z.output<typeof listContract.query>): Promise<{ patterns: PatternView[]; withheld: number }> {
  // Stage 10: workspace reads as a pipeline's owner or its schedule's principal, who need not hold ontology.view to have
  // their pipeline's joins checked; the map still shows each only the links they may know of (stage 9).
  if (ctx.caller !== 'workspace') await demand(deps, ctx, 'ontology.view');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const all = await relationshipPatternRepo.listWithStatement(db, { state: query.state, connectionId: query.connectionId }, query.limit);
    // Stage 9 (ENG-645): only the links the reader may know of; the rest are counted, never named.
    const reader = await mapReader(deps, ctx, all);
    const patterns = all.filter((p) => reader.sees(p));
    // Stage 7: the scorer's estimate for each found link.
    const scores = await scoresOf(db, ctx.request.organisationId!, patterns.filter((p) => p.origin !== 'declared_key' && p.origin !== 'person_declared'));
    return {
      patterns: patterns.map((p) => viewOf(p, p.statement, scores.get(p.id) ?? null, reader.seesEvidence(p))),
      withheld: all.length - patterns.length,
    };
  }, { readOnly: true });
}

/**
 * Stage 9 (ENG-645): the pattern as the reader may know it, or no such link (the same answer as for one that does not
 * exist, so nothing is learned from asking); with whether they may see what its evidence found.
 */
async function seenPattern(deps: OntologyDeps, ctx: Context, patternId: string): Promise<{ p: RelationshipPattern; reader: MapReader }> {
  const p = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => relationshipPatternRepo.findById(db, patternId), { readOnly: true });
  if (p === undefined) throw notFound();
  const reader = await mapReader(deps, ctx, [p]);
  if (!reader.sees(p)) throw notFound();
  return { p, reader };
}

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function getRelationship(deps: OntologyDeps, ctx: Context, patternId: string): Promise<z.output<typeof getContract.response>> {
  if (ctx.caller !== 'workspace') await demand(deps, ctx, 'ontology.view');
  const { reader } = await seenPattern(deps, ctx, patternId);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await relationshipPatternRepo.findById(db, patternId);
    if (p === undefined) throw notFound();
    // Stage 9: what its evidence found and how its confidence moved, only for one who may see what it read.
    const shown = reader.seesEvidence(p);
    const evidence = shown ? await relationshipEvidenceRepo.forPattern(db, p.id, 20) : [];
    const history = shown ? await relationshipPatternEventRepo.forPattern(db, p.id, 20) : [];
    const usedBy = new Map<string, number>();
    if (p.linkTypeId !== null) for (const d of await ontologyDependencyRepo.liveForElements(db, [p.linkTypeId])) usedBy.set(d.dependantKind, (usedBy.get(d.dependantKind) ?? 0) + 1);
    return {
      usedBy: [...usedBy].map(([kind, count]) => ({ kind, count })),
      undoable: await (async () => {
        const latest = history[0] ?? (await relationshipPatternEventRepo.forPattern(db, p.id, 1))[0];
        return latest !== undefined && latest.membershipId !== null && PERSON_DECISION.test(latest.cause) && latest.fromState !== null;
      })(),
      pattern: viewOf(p, evidence[0]?.statement ?? null, p.origin === 'declared_key' || p.origin === 'person_declared' ? null
        : (await scoresOf(db, p.organisationId, [p])).get(p.id) ?? null, shown),
      evidence: evidence.map((e) => ({
        id: e.id, kind: e.kind, outcome: e.outcome, tested: e.tested, matched: e.matched, newTested: e.newTested, complete: e.complete, statement: e.statement,
        tests: (e.tests as { test: string; outcome: string; detail: string }[]), by: e.kind === 'person' ? 'person' as const : 'silo' as const, createdAt: e.createdAt,
      })),
      history: history.map((h) => ({
        fromState: h.fromState, toState: h.toState, stale: h.stale, confidenceBefore: h.confidenceBefore === null ? null : Number(h.confidenceBefore),
        confidenceAfter: Number(h.confidenceAfter), cause: h.cause, createdAt: h.createdAt,
      })),
    };
  }, { readOnly: true });
}

/** A person disputes a found link: stale until tested again (CH-77, CH-111). */
export async function disputeRelationship(deps: OntologyDeps, ctx: Context, patternId: string, reason: string): Promise<{ pattern: PatternView }> {
  const actor = person(ctx, 'disputing a link');
  await demand(deps, ctx, 'ontology.view');
  const { reader } = await seenPattern(deps, ctx, patternId);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await relationshipPatternRepo.lock(db, patternId);
    if (p === undefined) throw notFound();
    if (p.origin === 'declared_key' || p.origin === 'person_declared') {
      throw new AppError('conflict', 'this link is declared, not found: change it in the ontology', { code: 'ontology.relationship_declared' });
    }
    if (p.state === 'rejected') throw new AppError('conflict', 'this link is already rejected', { code: 'ontology.relationship_rejected' });
    const cause = `disputed by a person: ${reason}`.slice(0, 500);
    const updated = (await relationshipPatternRepo.update(db, p.id, { stale: true, staleCause: cause, staleAt: new Date().toISOString() }))!;
    await event(db, updated, { from: p.state, to: p.state, stale: true, before: Number(p.confidence), after: Number(p.confidence), cause }, actor.membershipId);
    await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_disputed', resource: { type: 'relationship_pattern', id: p.id }, detail: { state: p.state } });
    return { pattern: viewOf(updated, cause, null, reader.seesEvidence(updated)) };
  });
}

type Decided = { pattern: PatternView; devalidated: RelationshipPattern | undefined; holds: RelationshipPattern | undefined };

/** One link decided by a person, in one transaction: their decision is its evidence (CH-13, CH-34). */
async function decideOne(deps: OntologyDeps, ctx: Context, actor: ReturnType<typeof person>, reader: MapReader, patternId: string,
  decision: 'confirm' | 'reject', reason?: string, meaning?: string, still?: (p: RelationshipPattern) => boolean): Promise<Decided | undefined> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await relationshipPatternRepo.lock(db, patternId);
    if (p === undefined) throw notFound();
    // Stage 12: a link decided by an answer for its name only while it still waits on that very question.
    if (still !== undefined && !still(p)) return undefined;
    if (p.origin === 'declared_key' || p.origin === 'person_declared') {
      throw new AppError('conflict', 'this link is declared, not found: change it in the ontology', { code: 'ontology.relationship_declared' });
    }
    const to = decision === 'confirm' ? 'confirmed' as const : 'rejected' as const;
    if (p.state === to) throw new AppError('conflict', `this link is already ${to}`, { code: 'ontology.relationship_decided' });
    // Stage 6: confirming, the person may say what the link is in their own words; it is then told in those words.
    const words = decision === 'confirm' && meaning !== undefined ? meaning.trim() : undefined;
    const statement = `${decision === 'confirm' ? 'Confirmed' : 'Rejected'} by a person${words === undefined ? '' : `, as ${words}`}${reason ? `: ${reason}` : ''}`.slice(0, 1000);
    const evidence = await insertEvidence(db, p, {
      id: uuidv7(), organisationId: p.organisationId, patternId: p.id, kind: 'person', outcome: to, method: 'person', statement,
      membershipId: actor.membershipId,
    });
    const now = new Date().toISOString();
    const updated = (await relationshipPatternRepo.update(db, p.id, decision === 'confirm'
      ? { state: 'confirmed', confirmedBy: actor.membershipId, confirmedAt: now, stale: false, staleCause: null, staleAt: null, ...(words === undefined ? {} : { meaning: { ...(p.meaning as object ?? {}), words } as never }) }
      : { state: 'rejected', confirmedBy: null, confirmedAt: null }))!;
    await event(db, updated, {
      from: p.state, to, stale: updated.stale, before: Number(p.confidence), after: Number(updated.confidence), evidenceId: evidence.id,
      cause: statement,
    }, actor.membershipId);
    await recordEvent(db, actor, ctx.correlationId, {
      event: decision === 'confirm' ? 'relationship_confirmed' : 'relationship_rejected', resource: { type: 'relationship_pattern', id: p.id }, detail: { from: p.state },
    });
    return {
      pattern: viewOf(updated, statement, null, reader.seesEvidence(updated)),
      devalidated: decision === 'reject' && (p.state === 'validated' || p.state === 'confirmed') ? updated : undefined,
      // ENG-648: a link whose values held but whose meaning only a person could give stands once they confirm it.
      holds: decision === 'confirm' && !standsNow(p) ? updated : undefined,
    };
  });
}

/** After people's decisions: what used a link rejected is told, what could follow one now standing is looked at. */
async function afterDecisions(deps: OntologyDeps, ctx: Context, decided: readonly Decided[]): Promise<void> {
  const devalidated = decided.flatMap((d) => (d.devalidated === undefined ? [] : [d.devalidated]));
  const holds = decided.flatMap((d) => (d.holds === undefined ? [] : [d.holds]));
  if (devalidated.length > 0) await tellOwners(deps, ctx, devalidated);
  if (holds.length > 0) await tellWorkspace(deps, ctx, { holds });
  // Stage 7: a person's decision is a label the scorer learns from.
  if (decided.length > 0) await refitScorer(deps, ctx, (p) => patternMeaning(p).established);
}

/** A person with ontology.confirm confirms or rejects a link: their decision is the evidence (CH-13, CH-34). */
export async function decideRelationship(deps: OntologyDeps, ctx: Context, patternId: string, decision: 'confirm' | 'reject', reason?: string, meaning?: string)
  : Promise<{ pattern: PatternView }> {
  const actor = person(ctx, 'confirming a link');
  await demand(deps, ctx, 'ontology.confirm');
  const { reader } = await seenPattern(deps, ctx, patternId);
  const out = (await decideOne(deps, ctx, actor, reader, patternId, decision, reason, meaning))!;
  await afterDecisions(deps, ctx, [out]);
  return { pattern: out.pattern };
}

// ---------------------------------------------------------------------------- questions about links (stage 12)

/** How soon a name is asked: one a task needed first, then one something depends on, then the rest. */
const rank = (n: { wantedAt: string | null; needed: boolean }) => (n.wantedAt !== null ? 0 : n.needed ? 1 : 2);

/** A link whose values hold and whose meaning only a person can give: found, tested, not stale, named for a role. */
export const waitsOnMeaning = (p: RelationshipPattern) => p.state === 'validated' && !p.stale && p.origin !== 'declared_key'
  && p.origin !== 'person_declared' && !patternMeaning(p).established;
/** ENG-788: a link whose values hold and whose meaning Silo's AI read, used now until a person says right or wrong. */
export const readByAi = (p: RelationshipPattern) => p.state === 'validated' && !p.stale && p.origin !== 'declared_key'
  && p.origin !== 'person_declared' && patternMeaning(p).authority === 'ai';
/**
 * ENG-790: a link whose values hold and whose meaning Silo settled without a person, from how its records behave or its
 * AI's reading: used now, listed for a person to say right or wrong.
 */
export const settledBySilo = (p: RelationshipPattern) => p.state === 'validated' && !p.stale && p.origin !== 'declared_key'
  && p.origin !== 'person_declared' && ['ai', 'behaviour', 'names', 'learned'].includes(patternMeaning(p).authority);
/** ENG-796: a link settled by its name alone, which its records are read to check. */
const namedOnly = (p: RelationshipPattern) => p.state === 'validated' && !p.stale && p.origin !== 'declared_key'
  && p.origin !== 'person_declared' && patternMeaning(p).authority === 'names';
/** ENG-788: what Silo's AI read a pattern's field to mean, as asked (whether it names the record, and why), or null. */
export const aiReadOf = (meaning: unknown): { names: boolean; sure: boolean; role: string; reasons: string } | null => {
  const ai = ((meaning ?? {}) as { ai?: { names?: unknown; sure?: unknown; role?: unknown; reasons?: unknown } }).ai;
  return ai !== undefined && typeof ai.names === 'boolean' && typeof ai.role === 'string' && typeof ai.reasons === 'string'
    ? { names: ai.names, sure: ai.sure === true, role: ai.role, reasons: ai.reasons } : null;
};
/** The most links looked at for questions, at once. */
const QUESTION_LINKS = 5_000;

/**
 * See contracts/ontology/relationshipMap.contract.ts (stage 12, ENG-649): the links waiting on a person's word about
 * their meaning, grouped by the key they hold and the name their field is written under, so one answer covers a name.
 */
export async function listRelationshipQuestions(deps: OntologyDeps, ctx: Context): Promise<z.output<typeof listQuestionsContract.response>> {
  await demand(deps, ctx, 'ontology.view');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const validated = await relationshipPatternRepo.listWithStatement(db, { state: 'validated' }, QUESTION_LINKS);
    const all = validated.filter((p) => waitsOnMeaning(p) || settledBySilo(p));
    // Stage 9: only the links the reader may know of; the rest are counted, never named.
    const reader = await mapReader(deps, ctx, all);
    const seen = all.filter((p) => reader.sees(p));
    // Operational relevance first (Tommy, 19 December 2026): a name a task needed and was refused for, then one something
    // depends on (an app, saved view, set, Cron, Action type or proven route uses its link), then the rest, the most
    // fields first. Nothing is chased: the rest wait until evidence or a task calls for them.
    const used = new Set((await ontologyDependencyRepo.liveForElements(db, [...new Set(seen.flatMap((p) => (p.linkTypeId === null ? [] : [p.linkTypeId])))]))
      .map((d) => d.elementRef));
    const chained = new Set((await relationshipChainRepo.recent(db, 200)).flatMap((c) => (c.hops as { linkTypeId: string; routeId: string }[]).flatMap((h) => [h.linkTypeId, h.routeId])));
    const grouped = (patterns: readonly RelationshipPattern[]): RelationshipQuestion[] => {
      const byTarget = new Map<string, RelationshipQuestion>();
      const byId = new Map(patterns.map((p) => [p.id, p]));
      for (const p of [...patterns].sort((a, b) => `${a.holderObject}.${a.holderField}`.localeCompare(`${b.holderObject}.${b.holderField}`))) {
        const key = `${p.targetConnectionId}|${p.targetObject}|${p.targetField}`;
        const q = byTarget.get(key) ?? { target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField }, names: [] };
        byTarget.set(key, q);
        const name = q.names.find((n) => n.name.toLowerCase() === p.holderField.toLowerCase()) ?? { name: p.holderField, links: [], wantedAt: null, needed: false };
        if (!q.names.includes(name)) q.names.push(name);
        name.links.push({ patternId: p.id, holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField } });
        // ENG-788: what Silo's AI read the name to mean, where it has.
        const ai = aiReadOf(p.meaning);
        if (ai !== null && name.ai === undefined) name.ai = ai;
        // ENG-790: what its records showed, where they showed something either way.
        const behaviour = behaviourOf(p.meaning);
        if (behaviour !== null && behaviour.verdict !== 'insufficient' && name.behaviour === undefined) name.behaviour = { verdict: behaviour.verdict, words: behaviour.words };
        // ENG-796: how Silo settled it without a person, and whether anything in the records could have said otherwise.
        const m = patternMeaning(p);
        if (m.established && (m.authority === 'names' || m.authority === 'ai' || m.authority === 'behaviour' || m.authority === 'learned') && name.basis === undefined) {
          name.basis = m.authority;
          name.checked = behaviour?.checked === true || behaviour?.verdict === 'supports';
        }
      }
      for (const q of byTarget.values()) {
        for (const n of q.names) {
          const ps = n.links.map((l) => byId.get(l.patternId)!);
          n.wantedAt = ps.map((p) => p.wantedAt).filter((w): w is string => w !== null).sort().at(-1) ?? null;
          n.needed = ps.some((p) => (p.linkTypeId !== null && used.has(p.linkTypeId)) || chained.has(p.id) || (p.routeId !== null && chained.has(p.routeId)));
        }
        q.names.sort((a, b) => rank(a) - rank(b) || (b.wantedAt ?? '').localeCompare(a.wantedAt ?? '') || b.links.length - a.links.length || a.name.localeCompare(b.name));
      }
      return [...byTarget.values()].sort((a, b) => rank(a.names[0]!) - rank(b.names[0]!) || a.target.object.localeCompare(b.target.object));
    };
    const questions = grouped(seen.filter(waitsOnMeaning));
    const read = grouped(seen.filter(settledBySilo));
    // ENG-800: the few Silo asks first, across what waits and what it settled itself, by what their answer teaches it.
    const byId = new Map(seen.map((p) => [p.id, p]));
    const entries = [...questions.map((q) => ({ q, waiting: true })), ...read.map((q) => ({ q, waiting: false }))]
      .flatMap(({ q, waiting }) => q.names.map((n) => ({ q, n, waiting })));
    const candidates: AskCandidate[] = entries.map(({ q, n, waiting }) => ({
      target: `${q.target.connectionId}|${q.target.object}|${q.target.field}`, name: n.name, links: n.links.length,
      holders: [...new Set(n.links.map((l) => l.holder.connectionId))], waiting, basis: n.basis, checked: n.checked,
      ...(n.ai === undefined ? {} : { ai: { names: n.ai.names, sure: n.ai.sure } }),
      contradicted: n.links.some((l) => behaviourOf(byId.get(l.patternId)?.meaning)?.verdict === 'contradicts'),
    }));
    for (const [i, rank] of askFirst(candidates)) entries[i]!.n.ask = rank;
    // The lessons in force, about the systems the reader may know of.
    const connections = new Set(seen.flatMap((p) => [p.holderConnectionId, p.targetConnectionId]));
    const lessons = (await relationshipLessonRepo.listOpen(db)).filter((l) => connections.has(l.targetConnectionId ?? l.holderConnectionId ?? ''));
    // Withheld: the links waiting on a person's word that the reader may not know of (what is settled is not asked).
    return {
      questions, read, withheld: all.filter(waitsOnMeaning).length - seen.filter(waitsOnMeaning).length, lessons: lessons.map(lessonViewOf),
    };
  }, { readOnly: true });
}

/** See contracts/ontology/relationshipMap.contract.ts: one person's answer for one name, deciding each link listed under it. */
export async function answerRelationshipQuestion(deps: OntologyDeps, ctx: Context, body: z.output<typeof answerQuestionContract.body>)
  : Promise<{ decided: number; skipped: number; standingAnswerId: string | null }> {
  const actor = person(ctx, 'answering a question about links');
  await demand(deps, ctx, 'ontology.confirm');
  const ids = [...new Set(body.patternIds)];
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => relationshipPatternRepo.findByIds(db, ids), { readOnly: true });
  const reader = await mapReader(deps, ctx, found);
  // ENG-788: a name Silo's AI read is answered the same way: a person's word on it stands over the AI's.
  const asked = (p: RelationshipPattern) => (waitsOnMeaning(p) || settledBySilo(p)) && reader.sees(p) && p.targetConnectionId === body.target.connectionId
    && p.targetObject === body.target.object && p.targetField === body.target.field && p.holderField.toLowerCase() === body.name.toLowerCase();
  const reason = `answered once for every field named ${body.name} holding ${body.target.object}.${body.target.field}`;
  const decided: Decided[] = [];
  for (const p of found.filter(asked)) {
    const out = await decideOne(deps, ctx, actor, reader, p.id, body.answer === 'yes' ? 'confirm' : 'reject', reason, body.meaning, asked);
    if (out !== undefined) decided.push(out);
  }
  await afterDecisions(deps, ctx, decided);
  // D-53: chosen by the person, the answer stands for fields of this name holding this key in systems connected later. A
  // new answer for the same key and name takes the place of one standing (withdrawn by its maker's successor, said so).
  let standingAnswerId: string | null = null;
  if (body.standing === true) {
    standingAnswerId = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const before = await standingNameAnswerRepo.lockOpenFor(db, body.target, body.name);
      if (before !== undefined) await standingNameAnswerRepo.update(db, before.id, { withdrawnBy: actor.membershipId, withdrawnAt: new Date().toISOString() });
      const row = await standingNameAnswerRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, targetConnectionId: body.target.connectionId, targetObject: body.target.object,
        targetField: body.target.field, name: body.name, answer: body.answer, meaning: body.answer === 'yes' ? body.meaning ?? null : null, decidedBy: actor.membershipId,
      });
      await recordEvent(db, actor, ctx.correlationId, {
        event: 'relationship_standing_answer_made', resource: { type: 'standing_name_answer', id: row.id },
        detail: { answer: body.answer, replaced: before?.id ?? null },
      });
      return row.id;
    });
  }
  // ENG-800: Silo learns from the answer (unless it was about some of a name's fields only) and applies it to the rest now.
  if (body.learn !== false && decided.length > 0) {
    const holders = [...new Set(found.filter(asked).map((p) => p.holderConnectionId))];
    await learnFromAnswer(deps, ctx, actor, { target: body.target, name: body.name, answer: body.answer, meaning: body.answer === 'yes' ? body.meaning ?? null : null, holders, from: decided[0]!.pattern.id });
    await applyLessons(deps, ctx);
  }
  return { decided: decided.length, skipped: ids.length - decided.length, standingAnswerId };
}

// ------------------------------------------------------------- what Silo learns from a few answers (ENG-800)

const lessonViewOf = (l: RelationshipLesson) => ({
  id: l.id, kind: l.kind,
  target: l.targetConnectionId === null ? null : { connectionId: l.targetConnectionId, object: l.targetObject!, field: l.targetField! },
  name: l.name, answer: l.answer, meaning: l.meaning, holderConnectionId: l.holderConnectionId, learnedBy: l.learnedBy, learnedAt: l.learnedAt, uses: l.uses,
});

/**
 * ENG-800: what Silo learns from a person's answer about a name: fields of that name holding that key mean (or do not
 * mean) that record, in systems connected now and later; and, from a No, that each system holding them keeps other
 * parties' look-alike codes. A new answer for the same name takes the place of the lesson before; recorded and audited.
 */
async function learnFromAnswer(deps: OntologyDeps, ctx: Context, actor: Acting,
  a: { target: { connectionId: string; object: string; field: string }; name: string; answer: 'yes' | 'no'; meaning: string | null; holders: readonly string[]; from: string }): Promise<void> {
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const now = new Date().toISOString();
    const before = await relationshipLessonRepo.lockOpenName(db, a.target, a.name);
    if (before === undefined || before.answer !== a.answer || before.meaning !== a.meaning) {
      if (before !== undefined) await relationshipLessonRepo.update(db, before.id, { forgottenBy: actor.membershipId!, forgottenAt: now });
      const row = await relationshipLessonRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, kind: 'name', targetConnectionId: a.target.connectionId, targetObject: a.target.object,
        targetField: a.target.field, name: a.name, answer: a.answer, meaning: a.meaning, learnedFrom: a.from, learnedBy: actor.membershipId!,
      });
      await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_lesson_learned', resource: { type: 'relationship_lesson', id: row.id }, detail: { kind: 'name', answer: a.answer, replaced: before?.id ?? null } });
    }
    if (a.answer !== 'no') return;
    for (const holder of a.holders) {
      if (await relationshipLessonRepo.lockOpenSystem(db, holder) !== undefined) continue;
      const row = await relationshipLessonRepo.insert(db, {
        id: uuidv7(), organisationId: ctx.request.organisationId!, kind: 'system', holderConnectionId: holder, learnedFrom: a.from, learnedBy: actor.membershipId!,
      });
      await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_lesson_learned', resource: { type: 'relationship_lesson', id: row.id }, detail: { kind: 'system' } });
    }
  });
}

/**
 * ENG-800: the lessons in force applied to every link they speak of, kept on each link's meaning as a reading (never a
 * person's decision): a name lesson to fields of that name holding that key, a system lesson to links its system holds.
 * A link a person decided is left as they decided it. Each lesson's uses counted, the change audited in counts.
 */
export async function applyLessons(deps: OntologyDeps, ctx: Context): Promise<number> {
  const control = deps.databases.pool('control');
  const holds: RelationshipPattern[] = [];
  const changed = await inTransaction(control, ctx.request, async (db) => {
    const lessons = await relationshipLessonRepo.listOpen(db);
    const patterns = await relationshipPatternRepo.listWithStatement(db, { state: 'validated' }, QUESTION_LINKS);
    const names = new Map(lessons.filter((l) => l.kind === 'name').map((l) => [`${l.targetConnectionId}|${l.targetObject}|${l.targetField}|${l.name!.toLowerCase()}`, l]));
    const systems = new Map(lessons.filter((l) => l.kind === 'system').map((l) => [l.holderConnectionId!, l]));
    const uses = new Map<string, number>();
    let count = 0;
    for (const p of patterns) {
      if (p.stale || p.origin === 'declared_key' || p.origin === 'person_declared') continue;
      const name = names.get(`${p.targetConnectionId}|${p.targetObject}|${p.targetField}|${p.holderField.toLowerCase()}`);
      const system = systems.get(p.holderConnectionId);
      const lesson = name === undefined && system === undefined ? undefined : {
        ...(name === undefined ? {} : {
          answer: name.answer, ...(name.meaning === null ? {} : { role: name.meaning }), lessonId: name.id,
          words: name.answer === 'yes' ? `a person said fields named ${name.name} mean ${noun(p.targetObject)}` : `a person said fields named ${name.name} are not ${noun(p.targetObject)}`,
        }),
        ...(system === undefined ? {} : { system: true, systemLessonId: system.id }),
      };
      const was = ((p.meaning ?? {}) as { lesson?: unknown }).lesson;
      if (JSON.stringify(was ?? null) === JSON.stringify(lesson ?? null)) continue;
      const before = patternMeaning(p).established;
      const { lesson: _old, ...rest } = (p.meaning ?? {}) as Record<string, unknown>;
      const updated = (await relationshipPatternRepo.update(db, p.id, { meaning: (lesson === undefined ? rest : { ...rest, lesson }) as never }))!;
      if (!before && patternMeaning(updated).established) holds.push(updated);
      for (const id of [name?.id, system?.id]) if (id !== undefined) uses.set(id, (uses.get(id) ?? 0) + 1);
      count += 1;
    }
    for (const [id, n] of uses) await relationshipLessonRepo.recordUses(db, id, n);
    if (count > 0) {
      await recordEvent(db, auditActor(ctx), ctx.correlationId, { event: 'relationship_lesson_applied', resource: { type: 'relationship_pattern', id: patterns[0]!.id }, detail: { links: count, lessons: uses.size } });
    }
    return count;
  });
  if (holds.length > 0) await tellWorkspace(deps, ctx, { holds });
  return changed;
}

/** See contracts/ontology/relationshipMap.contract.ts: a lesson forgotten; the links it spoke of are read afresh. */
export async function forgetRelationshipLesson(deps: OntologyDeps, ctx: Context, lessonId: string): Promise<{ lesson: LessonView; released: number }> {
  const actor = person(ctx, 'forgetting what Silo learned');
  await demand(deps, ctx, 'ontology.confirm');
  const lesson = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const l = await relationshipLessonRepo.findById(db, lessonId);
    if (l === undefined || l.forgottenAt !== null) throw new AppError('not_found', 'no lesson in force by that id', { code: 'ontology.lesson_not_found' });
    const forgotten = (await relationshipLessonRepo.update(db, l.id, { forgottenBy: actor.membershipId!, forgottenAt: new Date().toISOString() }))!;
    await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_lesson_forgotten', resource: { type: 'relationship_lesson', id: l.id }, detail: { kind: l.kind, uses: l.uses } });
    return forgotten;
  });
  const released = await applyLessons(deps, ctx);
  return { lesson: lessonViewOf(lesson), released };
}

// ---------------------------------------------------------------- Silo's AI reads what a field named for a role names (ENG-788)

/** The most names read in one call to Silo's AI, and the calls made in one pass. */
const AI_NAMES_PER_CALL = 40;
const AI_CALLS_PER_PASS = 5;

const meaningRead = z.object({
  judgements: z.array(z.object({
    index: z.int().min(0).max(AI_NAMES_PER_CALL - 1),
    names: z.boolean(),
    /** Sure: the name has no other sensible reading in that kind of record. Only a sure reading is used as fact. */
    sure: z.boolean(),
    role: z.string().min(1).max(60),
    reasons: z.string().min(1).max(240),
  })).max(AI_NAMES_PER_CALL),
});

// Written for any organisation's systems (never a benchmark's own names or codes).
const AI_MEANING_INSTRUCTIONS = [
  'Silo connected an organisation\'s systems and found fields whose every value it checked is the key of another kind of record, but whose',
  'names do not say they refer to that kind of record. For each numbered field below, say whether a field of that name, in the records it',
  'sits in, plausibly refers to the kind of record its values match: the part that record plays for it (who approved it, the carrier',
  'that moved it, the site it is based at). Or whether its values only look like those keys: a code of another kind that happens to be',
  'written the same way (a workstation code that looks like a shop code, a batch number that looks like an order number).',
  'Judge by what the words mean in an organisation\'s records: the kind of record holding the field, the field\'s name, and the kind of',
  'record its values match. names: true only where the name plausibly means that kind of record; where it could as well mean something else,',
  'false. sure: true only where the name has no other sensible reading in that kind of record: a role such a record plays (who approved it,',
  'where it is based) or that kind of record by another name. Where the field is named for a thing of its own (a locker, a seat, a token)',
  'that such records might or might not include, sure is false. role: what the field calls that record, in two or three plain words',
  '(approver, carrier, home site). reasons: one short sentence.',
  'Give one judgement for every numbered field, by its number.',
].join('\n');

/**
 * ENG-788 (Tommy, 27 December 2026: "we need to let a user fix it if its wrong make the fix easy and not treat it as 100%
 * unchangable fact"): the links whose values hold but whose meaning nothing settles, read by Silo's AI, once each, grouped
 * by the key they hold and their field's name as the questions are. Names only reach the model: the field's, the kinds of
 * record on each side and the key's, never a record value. Read as naming the record, a link is used (its authority
 * `ai`) only where it is sure (the name has no other sensible reading); otherwise it waits for a person, with the AI's reading shown. Either way each link's evidence says so, a
 * person's answer stands over it (right or wrong, one click for every field of the name), and a rejection is undone as any.
 */
/** What a pass of Silo's readings did (ENG-799): read, failed (a call or read that did not come back), left for another pass. */
export interface ReadingsDone { read: number; failed: number; remaining: number }

export async function readLinkMeanings(deps: OntologyDeps, ctx: Context, patternIds?: readonly string[]): Promise<ReadingsDone> {
  const control = deps.databases.pool('control');
  const waiting = await inTransaction(control, ctx.request, async (db) => {
    const candidates = patternIds === undefined ? await relationshipPatternRepo.listWithStatement(db, { state: 'validated' }, QUESTION_LINKS)
      : await relationshipPatternRepo.findByIds(db, [...patternIds]);
    return candidates.filter((p) => waitsOnMeaning(p) && aiReadOf(p.meaning) === null);
  }, { readOnly: true });
  if (waiting.length === 0) return { read: 0, failed: 0, remaining: 0 };
  const groups = new Map<string, RelationshipPattern[]>();
  for (const p of waiting) {
    const key = `${p.targetConnectionId}|${p.targetObject}|${p.targetField}|${p.holderField.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const list = [...groups.values()].slice(0, AI_NAMES_PER_CALL * AI_CALLS_PER_PASS);
  const holds: RelationshipPattern[] = [];
  let read = 0;
  let failed = 0;
  for (let start = 0; start < list.length; start += AI_NAMES_PER_CALL) {
    const batch = list.slice(start, start + AI_NAMES_PER_CALL);
    const text = batch.map((ps, index) => {
      const p = ps[0]!;
      const holders = [...new Set(ps.map((x) => noun(x.holderObject)))].slice(0, 10);
      return `${index}. a field named "${p.holderField}" in ${holders.join(', ')} records: every value checked is the ${p.targetField} of ${noun(p.targetObject)} records`;
    }).join('\n');
    let judged: z.output<typeof meaningRead>;
    try {
      const reply = await deps.services.call(callModel, {
        body: { role: 'compile_advanced', instructions: AI_MEANING_INSTRUCTIONS, vocabulary: { documentation: [{ title: 'Fields to read', text: text.slice(0, 20_000) }] },
          output: outputSpec('LinkMeanings', meaningRead), cache: 'none' },
      }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 180_000 });
      judged = parseOutput(meaningRead, reply.output);
    } catch (error) {
      failed += batch.length;
      deps.logger.warn('Silo\'s AI could not read what some links mean', {
        event: 'ontology.meaning_unread', resourceType: 'relationship_pattern', resourceId: batch[0]![0]!.id, reason: error instanceof Error ? error.message.slice(0, 200) : 'failed',
      });
      continue;
    }
    await inTransaction(control, ctx.request, async (db) => {
      let saidNames = 0;
      let saidNot = 0;
      for (const j of judged.judgements) {
        const ps = batch[j.index];
        if (ps === undefined) continue;
        if (j.names) saidNames += 1; else saidNot += 1;
        for (const p of ps) {
          const fresh = await relationshipPatternRepo.findById(db, p.id);
          if (fresh === undefined || !waitsOnMeaning(fresh) || aiReadOf(fresh.meaning) !== null) continue;
          const ai = { names: j.names, sure: j.sure, role: j.role.trim(), reasons: j.reasons.trim(), at: new Date().toISOString() };
          const updated = (await relationshipPatternRepo.update(db, p.id, { meaning: { ...((fresh.meaning ?? {}) as object), ai } as never }))!;
          await insertEvidence(db, updated, {
            id: uuidv7(), organisationId: p.organisationId, patternId: p.id, kind: 'ai', outcome: j.names && j.sure ? 'supports' : 'insufficient', method: 'ai_meaning',
            statement: `Silo's AI read ${p.holderField} as ${j.names ? `the ${ai.role}, ${noun(p.targetObject)}${j.sure ? '' : ', but not surely'}` : `not naming ${noun(p.targetObject)}`}: ${ai.reasons}`.slice(0, 1000),
          });
          // ENG-794: used only where its records could check it; otherwise it waits, ready for a person to confirm.
          if (patternMeaning(updated).established) { holds.push(updated); read += 1; }
        }
      }
      // Counted, never the names or values (CH-95).
      await recordEvent(db, auditActor(ctx), ctx.correlationId, {
        event: 'relationship_meaning_read', resource: { type: 'relationship_pattern', id: batch[0]![0]!.id },
        detail: { names: batch.length, said_names: saidNames, said_not: saidNot },
      });
    });
  }
  // What could follow a link now standing is looked at, as after a person's answer.
  if (holds.length > 0) await tellWorkspace(deps, ctx, { holds });
  return { read, failed, remaining: groups.size - list.length };
}

/** ENG-790: the most links whose records are read in one pass (each a few bounded reads). */
const BEHAVIOUR_PER_PASS = 20;
/**
 * A link the behaviour tests read: one field holding one key, at any time; ENG-798: written the same way or differently
 * on the two sides (converted as validation converts it). A key of several fields, or one held once per period, is the
 * target's by its whole key or its date, and is not read.
 */
const plainLink = (p: RelationshipPattern) => extraKeyFieldsOf(p.rule) === undefined && asOfOf(p.rule) === undefined;
/** Links whose keys are written the same way on both sides, the only ones another path's agreement is compared for. */
const sameKeyLink = (p: RelationshipPattern) => plainLink(p) && transformOf(p.rule) === undefined;

const endOf = (q: RelationshipPattern, end: 'holder' | 'target') => (end === 'holder'
  ? { connectionId: q.holderConnectionId, object: q.holderObject, field: q.holderField }
  : { connectionId: q.targetConnectionId, object: q.targetObject, field: q.targetField });
const sameObject = (a: { connectionId: string; object: string }, b: { connectionId: string; object: string }) => a.connectionId === b.connectionId && a.object === b.object;
/**
 * ENG-790: the other paths from a link's records to the record it names, through established links only (never itself):
 * through another of the holder's links and on to the record named, or back from the record named to that link's record.
 */
function pathsOf(p: RelationshipPattern, established: readonly RelationshipPattern[]): OtherPath[] {
  const paths: OtherPath[] = [];
  for (const m of established.filter((x) => x.id !== p.id && sameObject(endOf(x, 'holder'), endOf(p, 'holder')) && x.holderField !== p.holderField)) {
    for (const n of established.filter((x) => x.id !== p.id && sameObject(endOf(x, 'holder'), endOf(m, 'target')) && sameObject(endOf(x, 'target'), endOf(p, 'target')) && x.targetField === p.targetField)) {
      paths.push({ first: { holderField: m.holderField, target: endOf(m, 'target') }, second: { holder: endOf(n, 'holder'), target: endOf(n, 'target'), closes: 'named' } });
    }
    for (const k of established.filter((x) => x.id !== p.id && sameObject(endOf(x, 'holder'), endOf(p, 'target')) && sameObject(endOf(x, 'target'), endOf(m, 'target')) && x.targetField === m.targetField)) {
      paths.push({ first: { holderField: m.holderField, target: endOf(m, 'target') }, second: { holder: endOf(k, 'holder'), target: endOf(k, 'target'), closes: 'first' } });
    }
  }
  return paths;
}
/** How many other paths there were when a link's records were last read. */
const pathsReadOf = (meaning: unknown): number => {
  const n = ((meaning ?? {}) as { behaviour?: { paths?: unknown } }).behaviour?.paths;
  return typeof n === 'number' ? n : 0;
};
/**
 * ENG-801: the holder's other fields named, as this link's is, for the record its key names (not for a role), and linked to
 * the same key: if both were that record they would agree.
 */
function siblingsOf(p: RelationshipPattern, linked: readonly RelationshipPattern[]): Sibling[] {
  if (patternMeaning(p).says !== 'target') return [];
  return linked.filter((x) => x.id !== p.id && x.holderField !== p.holderField && sameObject(endOf(x, 'holder'), endOf(p, 'holder'))
    && sameObject(endOf(x, 'target'), endOf(p, 'target')) && x.targetField === p.targetField && plainLink(x) && patternMeaning(x).says === 'target')
    .map((x) => ({ holderField: x.holderField, transform: transformOf(x.rule) }));
}
/** How many such fields there were when a link's records were last read. */
const siblingsReadOf = (meaning: unknown): number => {
  const n = ((meaning ?? {}) as { behaviour?: { siblings?: unknown } }).behaviour?.siblings;
  return typeof n === 'number' ? n : 0;
};
/**
 * ENG-801: the readings a link's records were last read with; one read before the copied details and the fields claiming
 * one record were read, and showing nothing, is read again.
 */
const BEHAVIOUR_READING = 2;
const readingOf = (meaning: unknown): number => {
  const n = ((meaning ?? {}) as { behaviour?: { reading?: unknown } }).behaviour?.reading;
  return typeof n === 'number' ? n : 1;
};

/**
 * ENG-790: how the records of links whose values hold, but whose meaning nothing settles, behave: by time (each record names
 * something that existed on its date) and by agreement (another path of established links reaches the same record). What
 * they support is used (its authority `behaviour`), listed with what Silo's AI read for a person to say right or wrong;
 * what they contradict waits for a person, and Silo's AI's reading cannot settle it. Links only the AI's reading settles are
 * read too, so records contradicting a reading stop it being used. Read once each; values never leave the reads.
 */
export async function readLinkBehaviour(deps: OntologyDeps, ctx: Context): Promise<ReadingsDone> {
  const control = deps.databases.pool('control');
  const { todo, remaining, established, linked, dates } = await inTransaction(control, ctx.request, async (db) => {
    const validated = await relationshipPatternRepo.listWithStatement(db, { state: 'validated' }, QUESTION_LINKS);
    const confirmed = await relationshipPatternRepo.listWithStatement(db, { state: 'confirmed' }, QUESTION_LINKS);
    const established = [...validated, ...confirmed].filter((p) => !p.stale && sameKeyLink(p) && patternMeaning(p).established);
    // Read once; one that showed nothing is read again when more paths to the same record are established than when it was.
    // ENG-794: one read before checking was recorded is read again, so its AI reading is settled only where it can be.
    // ENG-796: links settled by their names are read too, after those waiting and those the AI's reading settles.
    const order = (p: RelationshipPattern) => (waitsOnMeaning(p) ? 0 : readByAi(p) ? 1 : 2);
    // ENG-801: and one that showed nothing is read again once another field claiming the same record is linked, or where it
    // was read before copied details were.
    const linked = validated.concat(confirmed).filter((p) => !p.stale);
    const due = validated.filter((p) => (waitsOnMeaning(p) || readByAi(p) || namedOnly(p)) && plainLink(p) && (behaviourOf(p.meaning) === null
      || behaviourOf(p.meaning)!.checked === undefined
      || (behaviourOf(p.meaning)!.verdict === 'insufficient' && (pathsOf(p, established).length > pathsReadOf(p.meaning)
        || siblingsOf(p, linked).length > siblingsReadOf(p.meaning) || readingOf(p.meaning) < BEHAVIOUR_READING))))
      .sort((a, b) => order(a) - order(b));
    const todo = due.slice(0, BEHAVIOUR_PER_PASS);
    const remaining = due.length - todo.length;
    // Each object's dated fields, from its connector's manifest, for the objects these links join.
    const schemas = createSourceSchemas(db);
    // Each object's fields typed as dates, and (ENG-797) its other plain fields, among which a sample finds the dates a
    // system writes as text or numbers.
    // ENG-801: and its keys (its identifier, and fields it declares unique), the only fields copied details may vouch for.
    const dates = new Map<string, { typed: string[]; untyped: string[]; keys: string[] }>();
    for (const p of todo) {
      for (const [connectionId, object] of [[p.holderConnectionId, p.holderObject], [p.targetConnectionId, p.targetObject]] as const) {
        const key = `${connectionId}|${object}`;
        if (dates.has(key)) continue;
        try {
          const o = await schemas.object(connectionId, object);
          dates.set(key, {
            typed: o.fields.filter((f) => f.type === 'date' || f.type === 'date-time').map((f) => f.name),
            untyped: o.fields.filter((f) => (f.type === 'string' || f.type === 'integer' || f.type === 'number') && !o.identifier.includes(f.name)).map((f) => f.name),
            keys: [...(o.identifier.length === 1 ? o.identifier : []), ...(o.uniqueKeys ?? []).filter((k) => k.length === 1).map((k) => k[0]!)],
          });
        } catch {
          dates.set(key, { typed: [], untyped: [], keys: [] });
        }
      }
    }
    return { todo, remaining, established, linked, dates };
  }, { readOnly: true });
  if (todo.length === 0) return { read: 0, failed: 0, remaining: 0 };
  const detected = new Map<string, Promise<string[]>>();
  const datesOf = async (connectionId: string, object: string) => {
    const key = `${connectionId}|${object}`;
    const known = dates.get(key) ?? { typed: [], untyped: [], keys: [] };
    if (!detected.has(key)) detected.set(key, detectDates(deps, ctx, { connectionId, object }, known.untyped));
    return [...known.typed, ...await detected.get(key)!];
  };
  // ENG-801: each object's plain fields, for the details its records copy.
  const fieldsOf = async (connectionId: string, object: string) => (dates.get(`${connectionId}|${object}`) ?? { untyped: [] as string[] }).untyped;
  const holds: RelationshipPattern[] = [];
  const counts = { read: 0, supports: 0, contradicts: 0 };
  for (const p of todo) {
    const paths = pathsOf(p, established);
    const siblings = siblingsOf(p, linked);
    const was = behaviourOf(p.meaning);
    // ENG-801: copied details vouch only for a link into the record's key (declared, or codes): see observeBehaviour.
    const intoKey = (dates.get(`${p.targetConnectionId}|${p.targetObject}`)?.keys ?? []).includes(p.targetField);
    const seen = await observeBehaviour(deps, ctx, p, datesOf, paths, { fieldsOf, intoKey, siblings });
    counts.read += 1;
    if (seen.verdict === 'supports') counts.supports += 1;
    if (seen.verdict === 'contradicts') counts.contradicts += 1;
    await inTransaction(control, ctx.request, async (db) => {
      const fresh = await relationshipPatternRepo.findById(db, p.id);
      // Unless another pass read it meanwhile.
      if (fresh === undefined || fresh.state !== 'validated' || JSON.stringify(behaviourOf(fresh.meaning)) !== JSON.stringify(was)) return;
      const before = patternMeaning(fresh).established;
      const behaviour = {
        verdict: seen.verdict, test: seen.test, words: seen.words.slice(0, 400), checked: seen.checked, paths: paths.length, siblings: siblings.length,
        reading: BEHAVIOUR_READING, at: new Date().toISOString(),
      };
      const updated = (await relationshipPatternRepo.update(db, p.id, { meaning: { ...((fresh.meaning ?? {}) as object), behaviour } as never }))!;
      const statement = seen.verdict === 'supports' ? `Its records behave as references to the ${noun(p.targetObject)} named: ${seen.words}`
        : seen.verdict === 'contradicts' ? `Its records suggest not: ${seen.words}` : `Its records show nothing either way: ${seen.words}`;
      await insertEvidence(db, updated, {
        id: uuidv7(), organisationId: p.organisationId, patternId: p.id, kind: 'behaviour', outcome: seen.verdict === 'supports' ? 'supports' : 'insufficient',
        method: `behaviour_${seen.test}`, statement: statement.slice(0, 1000),
      });
      if (!before && patternMeaning(updated).established) holds.push(updated);
    });
  }
  // Counted, never the names or values (CH-95).
  await inTransaction(control, ctx.request, (db) => recordEvent(db, auditActor(ctx), ctx.correlationId, {
    event: 'relationship_behaviour_read', resource: { type: 'relationship_pattern', id: todo[0]!.id }, detail: counts,
  }));
  if (holds.length > 0) await tellWorkspace(deps, ctx, { holds });
  return { read: counts.read, failed: 0, remaining };
}

// ------------------------------------------------------------- answers that stand for systems connected later (D-53)

/** A standing answer as its key's readers see it. */
const standingViewOf = (a: StandingNameAnswer): StandingAnswerView => ({
  id: a.id, target: { connectionId: a.targetConnectionId, object: a.targetObject, field: a.targetField }, name: a.name, answer: a.answer,
  meaning: a.meaning, decidedBy: a.decidedBy, decidedAt: a.decidedAt, uses: a.uses, lastUsedAt: a.lastUsedAt,
});
/** The key an answer is about, as the map reader judges a link's ends (stage 9: one who may not know of it is not shown it). */
const keyEnds = (a: StandingNameAnswer) => ({
  holderConnectionId: a.targetConnectionId, holderField: a.targetField, targetConnectionId: a.targetConnectionId, targetField: a.targetField,
  rule: null, linkTypeId: null, markingIds: [] as string[],
});

/** See contracts/ontology/relationshipMap.contract.ts: the answers standing now, as the reader may know of their keys. */
export async function listStandingAnswers(deps: OntologyDeps, ctx: Context): Promise<{ answers: StandingAnswerView[]; withheld: number }> {
  await demand(deps, ctx, 'ontology.view');
  const open = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => standingNameAnswerRepo.listOpen(db), { readOnly: true });
  const reader = await mapReader(deps, ctx, open.map(keyEnds) as never);
  const seen = open.filter((a) => reader.sees(keyEnds(a) as never));
  return { answers: seen.map(standingViewOf), withheld: open.length - seen.length };
}

/** See contracts/ontology/relationshipMap.contract.ts: withdrawn at any time, by its maker or one who may confirm the model. */
export async function withdrawStandingAnswer(deps: OntologyDeps, ctx: Context, answerId: string): Promise<{ answer: StandingAnswerView }> {
  const actor = person(ctx, 'withdrawing a standing answer');
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const a = await standingNameAnswerRepo.findById(db, answerId);
    if (a === undefined || a.withdrawnAt !== null) throw new AppError('not_found', 'no answer stands by that id', { code: 'ontology.standing_answer_not_found' });
    // Its maker may always take it back; anyone else needs what making it needed.
    if (a.decidedBy !== actor.membershipId) await demand(deps, ctx, 'ontology.confirm');
    const row = (await standingNameAnswerRepo.update(db, a.id, { withdrawnBy: actor.membershipId, withdrawnAt: new Date().toISOString() }))!;
    await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_standing_answer_withdrawn', resource: { type: 'standing_name_answer', id: a.id }, detail: { uses: a.uses } });
    return { answer: standingViewOf(row) };
  });
}

/**
 * D-53 (invariant 9, D-52): the links waiting on a person's word whose key and field name an answer stands for, decided
 * under it. Silo acts with the maker's authority and nothing more: as them, only while they still may confirm the model
 * (the current owner), only on links whose values were proven and that they may know of (stage 9). Each link is decided
 * in their name, its evidence and audit naming the standing answer, undoable as any person's decision; the use is
 * counted on the answer and its maker told. `connectionId`, where given, limits it to links on that system.
 */
export async function applyStandingAnswers(deps: OntologyDeps, ctx: Context, connectionId?: string, patternIds?: readonly string[]): Promise<number> {
  const organisationId = ctx.request.organisationId!;
  const { answers, waiting } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const open = await standingNameAnswerRepo.listOpen(db);
    if (open.length === 0) return { answers: open, waiting: [] };
    const candidates = patternIds === undefined ? await relationshipPatternRepo.listWithStatement(db, { state: 'validated' }, QUESTION_LINKS)
      : await relationshipPatternRepo.findByIds(db, [...patternIds]);
    return {
      answers: open,
      waiting: candidates.filter(waitsOnMeaning)
        .filter((p) => connectionId === undefined || p.holderConnectionId === connectionId || p.targetConnectionId === connectionId),
    };
  }, { readOnly: true });
  let decidedAll = 0;
  for (const a of answers) {
    const matching = waiting.filter((p) => p.targetConnectionId === a.targetConnectionId && p.targetObject === a.targetObject
      && p.targetField === a.targetField && p.holderField.toLowerCase() === a.name.toLowerCase());
    if (matching.length === 0) continue;
    // As its maker alone: nothing of whoever started this work (their session, their sign-in) is carried over.
    const as: Context = { ...ctx, request: { organisationId, membershipId: a.decidedBy }, absent: true };
    try {
      await demand(deps, as, 'ontology.confirm');
    } catch (error) {
      deps.logger.warn('a standing answer was not applied: its maker may not confirm the model now', {
        event: 'ontology.standing_answer_maker_cannot', resourceType: 'standing_name_answer', resourceId: a.id, reason: error instanceof Error ? error.message.slice(0, 200) : 'refused',
      });
      continue;
    }
    try {
      const actor = person(as, 'a standing answer');
      const reader = await mapReader(deps, as, matching);
      const still = (p: RelationshipPattern) => waitsOnMeaning(p) && reader.sees(p) && p.targetConnectionId === a.targetConnectionId
        && p.targetObject === a.targetObject && p.targetField === a.targetField && p.holderField.toLowerCase() === a.name.toLowerCase();
      const reason = `under a standing answer (${a.id}) for every field named ${a.name} holding ${a.targetObject}.${a.targetField}, in systems connected later`;
      const decided: Decided[] = [];
      for (const p of matching.filter((x) => reader.sees(x))) {
        const out = await decideOne(deps, as, actor, reader, p.id, a.answer === 'yes' ? 'confirm' : 'reject', reason, a.meaning ?? undefined, still);
        if (out !== undefined) decided.push(out);
      }
      if (decided.length === 0) continue;
      await inTransaction(deps.databases.pool('control'), as.request, async (db) => {
        await standingNameAnswerRepo.recordUses(db, a.id, decided.length);
        await recordEvent(db, actor, ctx.correlationId, {
          event: 'relationship_standing_answer_used', resource: { type: 'standing_name_answer', id: a.id },
          detail: { decided: decided.length, connection_id: connectionId ?? null },
        });
      });
      await afterDecisions(deps, as, decided);
      decidedAll += decided.length;
      try {
        await deps.services.call(raiseNotification, {
          body: { recipientMembershipId: a.decidedBy, kind: 'standing_answer_used', source: { standingNameAnswerId: a.id } },
        }, { request: as.request, correlationId: ctx.correlationId });
      } catch (error) {
        deps.logger.failure('the maker of a standing answer could not be told it was used', error, {
          event: 'ontology.standing_answer_untold', resourceType: 'standing_name_answer', resourceId: a.id,
        });
      }
    } catch (error) {
      deps.logger.failure('a standing answer could not be applied', error, { event: 'ontology.standing_answer_unapplied', resourceType: 'standing_name_answer', resourceId: a.id });
    }
  }
  return decidedAll;
}

/** A change a person made, which they (or one who may confirm the model) may undo (CH-76). */
const PERSON_DECISION = /^(Confirmed by a person|Rejected by a person|disputed by a person)/;

/** See contracts/ontology/relationshipMap.contract.ts: the latest person's decision undone; the evidence stays. */
export async function undoRelationshipChange(deps: OntologyDeps, ctx: Context, patternId: string): Promise<{ pattern: PatternView }> {
  const actor = person(ctx, 'undoing a decision on a link');
  const { reader } = await seenPattern(deps, ctx, patternId);
  const out = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const p = await relationshipPatternRepo.lock(db, patternId);
    if (p === undefined) throw notFound();
    const [latest, previous] = await relationshipPatternEventRepo.forPattern(db, p.id, 2);
    if (latest === undefined || latest.membershipId === null || latest.fromState === null || !PERSON_DECISION.test(latest.cause)) {
      throw new AppError('conflict', 'the latest change to this link is not a person\'s decision, so there is nothing to undo', { code: 'ontology.relationship_nothing_to_undo' });
    }
    // A person may take back their own dispute; anything else is for one who may confirm the model.
    if (!(latest.cause.startsWith('disputed by a person') && latest.membershipId === actor.membershipId)) await demand(deps, ctx, 'ontology.confirm');
    const to = latest.fromState;
    const stale = previous?.stale ?? false;
    // Back to confirmed: on the word of whoever confirmed it last.
    const confirmation = to === 'confirmed'
      ? (await relationshipEvidenceRepo.forPattern(db, p.id, 50)).find((e) => e.kind === 'person' && e.outcome === 'confirmed') : undefined;
    if (to === 'confirmed' && confirmation === undefined) {
      throw new AppError('conflict', 'no confirmation to go back to', { code: 'ontology.relationship_nothing_to_undo' });
    }
    const cause = `undone: ${latest.cause}`.slice(0, 500);
    const updated = (await relationshipPatternRepo.update(db, p.id, {
      state: to, stale, staleCause: stale ? (previous?.cause ?? 'out of date') : null, staleAt: stale ? (p.staleAt ?? new Date().toISOString()) : null,
      confirmedBy: confirmation?.membershipId ?? null, confirmedAt: confirmation?.createdAt ?? null,
    }))!;
    await event(db, updated, { from: p.state, to, stale, before: Number(p.confidence), after: Number(updated.confidence), cause }, actor.membershipId);
    await recordEvent(db, actor, ctx.correlationId, { event: 'relationship_undone', resource: { type: 'relationship_pattern', id: p.id }, detail: { to } });
    const was = standsNow(p);
    const now = standsNow(updated);
    return { pattern: viewOf(updated, cause, null, reader.seesEvidence(updated)), updated, was, now };
  });
  // Stage 10 (D442): an undo may make a link hold again, or stop holding.
  if (out.now && !out.was) await tellWorkspace(deps, ctx, { holds: [out.updated] });
  if (out.was && !out.now) await tellWorkspace(deps, ctx, { broke: [out.updated.id] });
  return { pattern: out.pattern };
}

const SOURCE_CHANGE_WORDS = { object_removed: 'was removed', type_changed: 'changed type', rename: 'was renamed', meaning_changed: 'changed meaning' } as const;

/** See contracts/ontology/relationshipMap.contract.ts: the source changed, so the evidence about it is out of date (CH-77). */
export async function markRelationshipsStale(deps: OntologyDeps, ctx: Context, body: z.output<typeof markStaleContract.body>): Promise<{ staled: number; queued: boolean }> {
  const membershipId = ctx.request.membershipId ?? null;
  const devalidated: RelationshipPattern[] = [];
  let staled = 0;
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    for (const c of body.changes) {
      for (const found of await relationshipPatternRepo.onEnd(db, body.connectionId, c.object, c.field)) {
        // A declared key is the source's own: it is not tested, so it is not made stale here (CH-21).
        if (found.stale || found.origin === 'declared_key' || found.origin === 'person_declared') continue;
        const p = (await relationshipPatternRepo.lock(db, found.id))!;
        if (p.stale) continue;
        const cause = `the source changed: ${c.object}${c.field === null ? '' : `.${c.field}`} ${SOURCE_CHANGE_WORDS[c.kind]}`;
        const updated = (await relationshipPatternRepo.update(db, p.id, { stale: true, staleCause: cause, staleAt: new Date().toISOString() }))!;
        await event(db, updated, { from: p.state, to: p.state, stale: true, before: Number(p.confidence), after: Number(p.confidence), cause }, membershipId);
        staled += 1;
        if (p.state === 'validated' || p.state === 'confirmed') devalidated.push(updated);
      }
    }
    if (staled > 0) {
      await recordEvent(db, auditActor(ctx), ctx.correlationId, {
        event: 'relationship_source_changed', resource: { type: 'connection', id: body.connectionId }, detail: { staled, changes: body.changes.length },
      });
    }
  });
  await tellOwners(deps, ctx, devalidated);
  return { staled, queued: await queueRelationshipTests(deps, ctx, body.connectionId, body.recheck) };
}

// ------------------------------------------------------------------------------------------- proven chains (CH-79)

/** Whether a pattern stands as fact now: confirmed, or validated, and not stale. */
const standsNow = (p: RelationshipPattern) => (p.state === 'confirmed' || (p.state === 'validated' && patternMeaning(p).established)) && !p.stale;

/** See contracts/ontology/relationshipMap.contract.ts: the chains an answer crossed, each use counted (CH-79). */
export async function recordRelationshipChains(deps: OntologyDeps, ctx: Context, body: z.output<typeof recordChainsContract.body>): Promise<{ recorded: number }> {
  const organisationId = ctx.request.organisationId!;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    for (const c of body.chains) {
      const hops = c.hops.map(({ multiplies: _m, ...h }) => h);
      const signature = hops.map((h) => `${h.fromTypeId}>${h.linkTypeId}/${h.routeId}>${h.toTypeId}`).join('|');
      await relationshipChainRepo.prove(db, { id: uuidv7(), organisationId, hops: hops as never, signature, multiplies: c.hops.some((h) => h.multiplies) });
    }
    return { recorded: body.chains.length };
  });
}

/**
 * See contracts/ontology/relationshipMap.contract.ts. Each chain with whether every link in it stands now: a declared
 * link always; an inferred or found one while its pattern is confirmed, or validated and not stale. Each record is still
 * checked when the chain is followed, and the executor tests a link again where its systems' connectors changed.
 */
export async function listRelationshipChains(deps: OntologyDeps, ctx: Context, query: z.output<typeof listChainsContract.query>): Promise<{ chains: ChainView[]; withheld: number }> {
  await demand(deps, ctx, 'ontology.view');
  const organisationId = ctx.request.organisationId!;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const chains = await relationshipChainRepo.recent(db, query.limit);
    if (chains.length === 0) return { chains: [], withheld: 0 };
    const main = await ontologyBranchRepo.findMain(db);
    const content = main?.headVersionId === null || main?.headVersionId === undefined ? undefined : await readContent(db, organisationId, main.headVersionId);
    const manifest = content as unknown as OntologyManifest | undefined;
    const known = new Map<string, boolean>();
    const stands = async (hop: { linkTypeId: string; routeId: string }): Promise<boolean> => {
      if (known.has(hop.routeId)) return known.get(hop.routeId)!;
      let ok = false;
      const link = content?.linkTypes.find((l) => l.id === hop.linkTypeId && l.status === 'active');
      if (link === undefined) {
        // A link found on the map, not in the ontology: its id is the pattern's.
        const p = await relationshipPatternRepo.findById(db, hop.routeId);
        ok = p !== undefined && standsNow(p);
      } else {
        const route = link.routes.find((r) => r.id === hop.routeId);
        const ends = route === undefined || manifest === undefined ? undefined : routeEndsOf(manifest, link, route);
        const p = ends === undefined ? undefined : await findByEnds(db, organisationId, ends);
        ok = route !== undefined && (!needsStanding(route) || (p !== undefined && standsNow(p)));
      }
      known.set(hop.routeId, ok);
      return ok;
    };
    const out: ChainView[] = [];
    for (const c of chains) {
      const hops = c.hops as ChainView['hops'];
      let all = true;
      for (const h of hops) if (!(await stands(h))) all = false;
      out.push({ id: c.id, hops, multiplies: c.multiplies, uses: c.uses, lastProvenAt: c.lastProvenAt, stands: all });
    }
    // Stage 9 (ENG-645): a chain only for one who sees every type and link along it; a link found on the map (not in
    // the ontology) only where they may know of it.
    const isOntologyLink = (id: string) => content?.linkTypes.some((l) => l.id === id) === true;
    const foundIds = [...new Set(out.flatMap((c) => c.hops.filter((h) => !isOntologyLink(h.linkTypeId)).map((h) => h.routeId)))];
    const found = (await Promise.all(foundIds.map((id) => relationshipPatternRepo.findById(db, id)))).filter((p): p is RelationshipPattern => p !== undefined);
    const reader = await mapReader(deps, ctx, found, {
      objectTypes: out.flatMap((c) => c.hops.flatMap((h) => [h.fromTypeId, h.toTypeId])),
      linkTypes: out.flatMap((c) => c.hops.filter((h) => isOntologyLink(h.linkTypeId)).map((h) => h.linkTypeId)),
    });
    const seen = out.filter((c) => reader.seesTypes(c.hops.flatMap((h) => [h.fromTypeId, h.toTypeId]), c.hops.filter((h) => isOntologyLink(h.linkTypeId)).map((h) => h.linkTypeId))
      && c.hops.filter((h) => !isOntologyLink(h.linkTypeId)).every((h) => {
        const p = found.find((x) => x.id === h.routeId);
        return p !== undefined && reader.sees(p);
      }));
    return { chains: seen, withheld: out.length - seen.length };
  }, { readOnly: true });
}
