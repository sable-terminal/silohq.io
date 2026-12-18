// The candidate scorer per organisation (C.H.A.O.S stage 7, ENG-643; v1.2 item 5, CH-33). The base is fitted offline on
// synthetic companies only (linkScorerBase.service.ts); an organisation's own labels move it, the base's precision held as
// the prior (utils/linkScorer.util.ts). Its labels are independent outcomes only:
//   - a person's confirmation (true) or rejection (false);
//   - the engine's verdict: validated (true) or rejected on its test (false). A link whose values hold but whose meaning
//     is not established is no label: its values hold either way.
// Its features are what discovery saw before any test (the first discovery evidence), so a label never explains itself.
// Labels into one key count once between them. It is fitted again after background tests and people's decisions.
//
// It orders what is tested (background tests take the links it is least sure of first) and it is shown as an estimate,
// labelled as one. It never decides whether a link is used: only a validated or confirmed link is fact (D441).

import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { RelationshipPattern } from '../../models/ontology/relationshipPattern.model.ts';
import { fieldFingerprintRepo, relationshipEvidenceRepo, relationshipPatternRepo, relationshipScorerRepo } from '../../repos/ontology/index.repo.ts';
import { calibration, featuresOf, fit, keyWeights, predict, type Candidate } from '../../utils/linkScorer.util.ts';
import { affinity, meaningOf, namesKey } from '../../utils/linkMeaning.util.ts';
import type { Context, OntologyDeps } from './deps.service.ts';
import { BASE_SCORER } from './linkScorerBase.service.ts';

/** The labels one fit reads, at most (the newest). */
export const SCORER_LABELS = 5_000;

/** A pattern as the scorer reads it (pure): what discovery saw (or nothing, for a join written down), and its names. */
export function candidateOf(p: Pick<RelationshipPattern, 'holderConnectionId' | 'holderObject' | 'holderField' | 'targetConnectionId' | 'targetObject' | 'targetField' | 'origin'>,
  discovered: { tested: number; matched: number } | undefined): Candidate {
  const meaning = meaningOf({
    holder: { connectionId: p.holderConnectionId, object: p.holderObject, field: p.holderField },
    target: { connectionId: p.targetConnectionId, object: p.targetObject, field: p.targetField },
  }, 'value_overlap', false);
  return {
    tested: discovered?.tested ?? 0, matched: discovered?.matched ?? 0,
    named: affinity(p.holderField, p.targetObject, p.targetField), namesKey: namesKey(p.holderField, p.targetField),
    role: meaning.says === 'role', sameSystem: p.holderConnectionId === p.targetConnectionId,
  };
}

/** A pattern's label (pure): true, false, or none. */
export function labelOf(p: Pick<RelationshipPattern, 'state' | 'confirmedAt' | 'stale'>, meaningEstablished: boolean): 0 | 1 | undefined {
  if (p.state === 'confirmed' && p.confirmedAt !== null) return 1;
  if (p.state === 'rejected') return 0;
  if (p.state === 'validated' && !p.stale) return meaningEstablished ? 1 : undefined;
  return undefined;
}

/** The organisation's weights: its own fit, or the base before it has one. */
export async function weightsOf(db: Queryable, organisationId: string): Promise<{ weights: readonly number[]; version: string }> {
  const own = await relationshipScorerRepo.findByOrganisationId(db, organisationId);
  return own === undefined ? { weights: BASE_SCORER.weights, version: BASE_SCORER.version } : { weights: own.weights as number[], version: `${own.baseVersion}+${own.version}` };
}

/** How likely each pattern is a true join, by the organisation's scorer (an estimate that orders tests, never use). */
export async function scoresOf(db: Queryable, organisationId: string, patterns: readonly RelationshipPattern[]): Promise<Map<string, number>> {
  if (patterns.length === 0) return new Map();
  const { weights } = await weightsOf(db, organisationId);
  const first = new Map((await relationshipEvidenceRepo.firstDiscoveries(db, patterns.map((p) => p.id))).map((d) => [d.patternId, d]));
  return new Map(patterns.map((p) => [p.id, predict(weights, featuresOf(candidateOf(p, first.get(p.id))))]));
}

/**
 * The organisation's scorer fitted again from its labels, the base's precision as the prior; a new version kept with what
 * it was fitted on and how it fits them. Best effort: a fit that cannot be made leaves the last one.
 */
/**
 * Stage 9 (ENG-645): copies counted once (pure). Of labels on links to the same key whose holding fields hold the same
 * values (the same digest of their fingerprints) and that came out the same, the first is kept; a label whose holding
 * field is not indexed is kept, as nothing shows it is a copy.
 */
export function labelsOnce<T extends { p: Pick<RelationshipPattern, 'targetConnectionId' | 'targetObject' | 'targetField'>; y: 0 | 1 }>(
  labels: readonly T[], digestOf: (l: T) => string | undefined): T[] {
  const seen = new Set<string>();
  return labels.filter((l) => {
    const digest = digestOf(l);
    if (digest === undefined) return true;
    const k = `${l.p.targetConnectionId}/${l.p.targetObject}/${l.p.targetField}|${digest}|${l.y}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function refitScorer(deps: OntologyDeps, ctx: Context, established: (p: RelationshipPattern) => boolean): Promise<void> {
  const organisationId = ctx.request.organisationId!;
  try {
    await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const decided = await relationshipPatternRepo.decided(db, SCORER_LABELS);
      const first = new Map((await relationshipEvidenceRepo.firstDiscoveries(db, decided.map((p) => p.id))).map((d) => [d.patternId, d]));
      const all = decided.flatMap((p) => {
        const y = labelOf(p, established(p));
        return y === undefined ? [] : [{ p, y, x: featuresOf(candidateOf(p, first.get(p.id))) }];
      });
      // Stage 9 (ENG-645): copies counted once. Links to the same key whose holding fields hold the same values (one a
      // copy of the other, by the fingerprint index), with the same outcome, are one label, not several.
      const digests = new Map((await fieldFingerprintRepo.digests(db, all.map((l) => ({ connectionId: l.p.holderConnectionId, object: l.p.holderObject, field: l.p.holderField }))))
        .map((d) => [`${d.connectionId}/${d.object}/${d.field}`, d.digest]));
      const labelled = labelsOnce(all, (l) => digests.get(`${l.p.holderConnectionId}/${l.p.holderObject}/${l.p.holderField}`));
      if (labelled.length === 0) return;
      const w = keyWeights(labelled.map((l) => `${l.p.targetConnectionId}/${l.p.targetObject}/${l.p.targetField}`));
      const fitted = fit(labelled.map((l) => l.x), labelled.map((l) => l.y), w, BASE_SCORER.weights, BASE_SCORER.precision as unknown as number[][]);
      const scored = calibration(labelled.map((l) => predict(fitted.weights, l.x)), labelled.map((l) => l.y));
      const base = calibration(labelled.map((l) => predict(BASE_SCORER.weights, l.x)), labelled.map((l) => l.y));
      await relationshipScorerRepo.save(db, {
        organisationId, baseVersion: BASE_SCORER.version, weights: fitted.weights.map((x) => Math.round(x * 1e6) / 1e6),
        fit: {
          labels: labelled.length, true: labelled.filter((l) => l.y === 1).length, wrong: labelled.filter((l) => l.y === 0).length,
          // On its own labels: how the fit and the base each match them (the fit is not held out from them).
          brier: scored.brier, log_loss: scored.logLoss, base_brier: base.brier, base_log_loss: base.logLoss, iterations: fitted.iterations,
        },
      });
    });
  } catch (error) {
    deps.logger.failure('the candidate scorer could not be fitted again', error, { event: 'ontology.scorer_unfitted', resourceType: 'organisation', resourceId: organisationId });
  }
}
