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

import type { z } from 'zod';
import type { RouteEnds, RouteStanding, standRoutes as standRoutesContract } from '../../contracts/ontology/relationshipMap.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { relationshipEvidenceRepo, relationshipPatternEventRepo, relationshipPatternRepo } from '../../repos/ontology/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { MIN_DISTINCT } from './linksAcross.service.ts';
import { confidenceOf, fingerprintsOf, judge, observe, VALIDATION_METHOD, type Judgement, type Observed, type PatternEnds } from './relationshipValidation.service.ts';

type Origin = RelationshipPattern['origin'];
type State = RelationshipPattern['state'];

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
  });
  if (p === undefined) return (await findByEnds(db, organisationId, ends))!;
  await event(db, p, {
    from: null, to: state, stale: false, before: null, after: confidence,
    cause: declared ? 'declared: a key the source declares, or a link a person declared' : 'a link inferred before C.H.A.O.S, held as inferred until tested (D441)',
  }, membershipId);
  return p;
}

/** The pattern for a route, entered if the map has not seen it, and tied to the route if it was not yet. */
async function patternFor(db: Queryable, organisationId: string, ends: RouteEnds, membershipId: string | null): Promise<RelationshipPattern> {
  const found = await findByEnds(db, organisationId, ends);
  if (found === undefined) return enter(db, organisationId, ends, membershipId);
  if (found.routeId === null) return (await relationshipPatternRepo.update(db, found.id, { linkTypeId: ends.linkTypeId, routeId: ends.routeId }))!;
  return found;
}

/** Where a pattern stands for a route read through these connector versions now. */
async function standingOf(db: Queryable, p: RelationshipPattern, ends: RouteEnds): Promise<RouteStanding> {
  const base = { routeId: ends.routeId, patternId: p.id, state: p.state, stale: p.stale, confidence: Number(p.confidence) };
  if (p.state === 'confirmed' && !p.stale) return { ...base, usable: true };
  const evidence = await relationshipEvidenceRepo.forPattern(db, p.id, LATEST_EVIDENCE);
  if (p.state === 'validated' && !p.stale && p.validationId !== null) {
    const v = evidence.find((e) => e.id === p.validationId) ?? await relationshipEvidenceRepo.findById(db, p.validationId);
    const scope = (v?.scope ?? {}) as Record<string, unknown>;
    // Within scope: read through the connector versions it was validated through (CH-52; staleness proper is stage 3).
    const inScope = scope['holder_connector_version'] === ends.holder.connectorVersion && scope['target_connector_version'] === ends.target.connectorVersion;
    const validation = { id: p.validationId, at: p.validatedAt!, statement: v?.statement ?? 'validated against its source records' };
    if (inScope) return { ...base, usable: true, validation };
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
  actor: { membershipId: string | null; servicePrincipalId: string | null }, discovery?: { state: State; statement: string }): Promise<{ pattern: RelationshipPattern; judgement: Judgement }> {
  const p = (await relationshipPatternRepo.lock(db, patternId))!;
  const prior = await relationshipEvidenceRepo.fingerprintsOf(db, p.id);
  // A link validated before is re-checked on all it reads now; a first validation on what was never tested (CH-34).
  const judgement = judge(observed, prior, { tested: p.tested, matched: p.matched }, ends, p.validationId === null ? 'new' : 'all');
  // Discovery supports; it never validates or rejects (CH-12, CH-30).
  const outcome = kind === 'discovery' ? 'supports' : judgement.outcome;
  const evidence = await relationshipEvidenceRepo.insert(db, {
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
  } else if (judgement.outcome === 'fail') {
    if (p.state === 'discovered' || p.state === 'inferred') state = 'rejected';
    else if (p.state === 'validated' || p.state === 'confirmed') {
      // A proven link that begins to fail is marked stale, not erased (CH-11, CH-73); stage 3 examines why.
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
  return { pattern: updated, judgement };
}

// One test per pattern at a time in this process: a second question waits for the first's verdict.
const inFlight = new Map<string, Promise<void>>();

/** Tests a pattern now against its source records and writes what it found. */
async function validate(deps: OntologyDeps, ctx: Context, patternId: string, ends: RouteEnds): Promise<void> {
  const key = `${ctx.request.organisationId}:${patternId}`;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const work = (async () => {
    const actor = actorOf(ctx);
    for (const order of ['desc', 'asc'] as const) {
      const observed = await observe(deps, ctx, ends, order);
      const judged = await inTransaction(deps.databases.pool('control'), ctx.request, async (db): Promise<Judgement | undefined> => {
        if (observed.kind === 'unread') {
          // A source that cannot be read is not evidence against the link (CH-98): said, nothing else changes.
          const p = (await relationshipPatternRepo.lock(db, patternId))!;
          await relationshipEvidenceRepo.insert(db, {
            id: uuidv7(), organisationId: p.organisationId, patternId, kind: 'validation', outcome: 'insufficient', method: VALIDATION_METHOD,
            tests: [{ test: observed.test, outcome: 'insufficient', detail: observed.statement }] as never,
            scope: { holder_connector_version: ends.holder.connectorVersion, target_connector_version: ends.target.connectorVersion, read_at: new Date().toISOString() } as never,
            statement: observed.statement.slice(0, 1000), membershipId: actor.membershipId, servicePrincipalId: actor.servicePrincipalId,
          });
          return undefined;
        }
        return (await apply(db, patternId, ends, observed, 'validation', actor)).judgement;
      });
      deps.logger.info('a relationship was tested against its source records', {
        event: 'ontology.relationship_tested', resourceType: 'relationship_pattern', resourceId: patternId, outcome: judged?.outcome ?? 'unread',
      });
      // A sample that mostly repeated what was tested before is read again from the other end, once.
      if (judged === undefined || judged.outcome !== 'insufficient' || judged.newTested >= MIN_DISTINCT || observed.kind !== 'observed' || observed.complete) break;
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/** See contracts/ontology/relationshipMap.contract.ts. */
export async function standRoutes(deps: OntologyDeps, ctx: Context, body: z.output<typeof standRoutesContract.body>): Promise<{ routes: RouteStanding[] }> {
  const organisationId = ctx.request.organisationId!;
  const { membershipId } = actorOf(ctx);
  // Where each stands now, in one transaction; then the tests the caller asked for; then those routes read again.
  const out = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const standings: RouteStanding[] = [];
    for (const ends of body.routes) standings.push(await standingOf(db, await patternFor(db, organisationId, ends, membershipId), ends));
    return standings;
  });
  if (!body.validate) return { routes: out };
  const tested = out.map((s, i) => (!s.usable && s.state !== 'rejected' ? i : -1)).filter((i) => i >= 0);
  if (tested.length === 0) return { routes: out };
  for (const i of tested) await validate(deps, ctx, out[i]!.patternId, body.routes[i]!);
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    for (const i of tested) out[i] = await standingOf(db, (await relationshipPatternRepo.findById(db, out[i]!.patternId))!, body.routes[i]!);
  }, { readOnly: true });
  return { routes: out };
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
      const hashed = values.length === 0 ? { keyVersionId: '', fingerprints: [] as string[] } : await fingerprintsOf(deps, ctx, values.map((v) => v.value));
      const observed: Observed = {
        kind: 'observed', complete: f.complete === true, integers: false, distinctive: false, named: true, hmacKeyVersionId: hashed.keyVersionId,
        observations: values.map((v, i) => ({ fingerprint: hashed.fingerprints[i]!, held: v.held, ambiguous: false })),
        scope: { order: 'source', values: values.length, read_at: new Date().toISOString() },
      };
      await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        let p = await findByEnds(db, organisationId, f.ends);
        if (p === undefined) {
          const confidence = values.length === 0 ? f.confidence : confidenceOf(0, 0);
          const entered = await relationshipPatternRepo.insertUnlessPresent(db, {
            id: uuidv7(), ...endsKey(organisationId, f.ends), expectedCardinality: f.ends.cardinality, state: 'discovered', confidence: confidence.toFixed(4),
            confidenceMethod: 'containment_beta_v1', origin: f.origin, discoveredBy: actor.membershipId,
          });
          if (entered !== undefined) {
            await event(db, entered, { from: null, to: 'discovered', stale: false, before: null, after: confidence, cause: `discovered: ${f.statement}` }, actor.membershipId);
          }
          p = entered ?? (await findByEnds(db, organisationId, f.ends))!;
        }
        if (values.length > 0) await apply(db, p.id, f.ends, observed, 'discovery', actor, { state: f.state, statement: f.statement });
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
