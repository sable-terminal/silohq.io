// ENG-609: decisions on findings follow the thing they are about from run to run. A run states its findings afresh, each
// with a new id; where it raises one about the same thing as an earlier finding (the same subject: the detector, the type
// and what it is about), the organisation's decision and each person's own come with it, while they still hold:
// - a confirmation always holds;
// - a dismissal holds until the finding gets worse: what is at stake grows by more than a quarter since it was dismissed
//   (Tommy, 15 Dec 2026);
// - a finding put off comes back when the person who put it off said: on a date, sooner if it gets worse, or either.
// One that no longer holds is not carried: the new finding keeps it as a decision that came back, and why
// (recognition.finding_returns), until someone decides it again. A carried organisation decision names the finding it
// came from, so it is never counted again toward the detector's threshold or its usefulness.

import type { Queryable } from '../../infra/postgres.infra.ts';
import type { Finding } from '../../models/recognition/finding.model.ts';
import { findingRepo, findingReturnRepo, findingScoreRepo, personalDispositionRepo } from '../../repos/recognition/index.repo.ts';
import { uuidv7 } from '../../utils/id.util.ts';

/** How much more must be at stake than when it was dismissed for a finding to count as worse: more than a quarter. */
export const WORSE_BY = 1.25;

export type Disposition = 'confirmed' | 'dismissed' | 'deferred';

/** A decision as it is carried: what it was, what was at stake when it was made, and when one put off comes back. */
export interface Held {
  disposition: Disposition;
  score: number | null;
  deferUntil: string | null;
  orWorse: boolean | null;
}

export type Outcome = { holds: true } | { holds: false; why: 'worse' | 'due' };

/** Whether what is at stake now is more than a quarter above what it was. */
export function grewWorse(then: number | null, now: number): boolean {
  if (then === null) return false;
  return then <= 0 ? now > 0 : now > then * WORSE_BY;
}

/** Whether a decision still holds for a finding raised again with this much at stake, at this moment. */
export function stillHolds(decision: Held, scoreNow: number, now: string): Outcome {
  switch (decision.disposition) {
    case 'confirmed': return { holds: true };
    case 'dismissed': return grewWorse(decision.score, scoreNow) ? { holds: false, why: 'worse' } : { holds: true };
    case 'deferred':
      if (decision.deferUntil !== null && Date.parse(decision.deferUntil) <= Date.parse(now)) return { holds: false, why: 'due' };
      if (decision.orWorse === true && grewWorse(decision.score, scoreNow)) return { holds: false, why: 'worse' };
      return { holds: true };
  }
}

/** Between runs: a finding put off until a date that has come is no longer put off, though no run has raised it again yet. */
export function putOffNow(decision: { disposition: Disposition | null; deferUntil: string | null }, now: string): boolean {
  return decision.disposition === 'deferred' && (decision.deferUntil === null || Date.parse(decision.deferUntil) > Date.parse(now));
}

/**
 * Carries the decisions on the latest earlier finding about the same thing to a finding just raised: the organisation's
 * and each person's, each while it holds; one that no longer does is kept with the new finding as one that came back.
 * Decisions that came back earlier and were not decided again are carried as they are. In the run's transaction.
 */
export async function carryDecisions(db: Queryable, finding: Pick<Finding, 'id' | 'organisationId' | 'detectorId' | 'objectTypeId' | 'raisedAt'> & { subject: string },
  scoreNow: number): Promise<{ carried: number; returned: number }> {
  const out = { carried: 0, returned: 0 };
  const previous = await findingRepo.latestWithSubject(db, finding.detectorId, finding.objectTypeId, finding.subject, finding.raisedAt);
  if (previous === undefined) return out;
  const previousScore = Number((await findingScoreRepo.listFor(db, [previous.id]))[0]?.score ?? 0);
  const back = (row: { membershipId: string | null; disposition: 'dismissed' | 'deferred'; decidedBy: string; decidedAt: string; why: 'worse' | 'due';
    scoreThen: number | null; deferUntil: string | null }) => findingReturnRepo.insert(db, {
    id: uuidv7(), organisationId: finding.organisationId, findingId: finding.id, membershipId: row.membershipId, disposition: row.disposition,
    decidedBy: row.decidedBy, decidedAt: row.decidedAt, why: row.why, scoreThen: row.scoreThen === null ? null : String(row.scoreThen),
    scoreNow: String(scoreNow), deferUntil: row.deferUntil,
  });
  const returns = await findingReturnRepo.listForFinding(db, previous.id);

  // The organisation's decision.
  if (previous.orgDisposition !== null) {
    // A decision made before what was at stake was kept with it is measured from the finding it was made on.
    const held: Held = {
      disposition: previous.orgDisposition, score: previous.orgDispositionScore === null ? previousScore : Number(previous.orgDispositionScore),
      deferUntil: previous.orgDeferUntil, orWorse: previous.orgDeferOrWorse,
    };
    const outcome = stillHolds(held, scoreNow, finding.raisedAt);
    if (outcome.holds) {
      await findingRepo.update(db, finding.id, {
        orgDisposition: held.disposition, orgDispositionBy: previous.orgDispositionBy, orgDispositionAt: previous.orgDispositionAt,
        orgDispositionScore: held.score === null ? null : String(held.score), orgDeferUntil: held.deferUntil, orgDeferOrWorse: held.orWorse,
        orgDispositionCarriedFrom: previous.id,
      });
      out.carried += 1;
    } else {
      await back({ membershipId: null, disposition: held.disposition as 'dismissed' | 'deferred', decidedBy: previous.orgDispositionBy!, decidedAt: previous.orgDispositionAt!,
        why: outcome.why, scoreThen: held.score, deferUntil: held.deferUntil });
      out.returned += 1;
    }
  } else {
    const came = returns.find((r) => r.membershipId === null);
    if (came !== undefined) {
      await back({ ...came, scoreThen: came.scoreThen === null ? null : Number(came.scoreThen) });
      out.returned += 1;
    }
  }

  // Each person's own.
  const decided = await personalDispositionRepo.listForFinding(db, previous.id);
  for (const d of decided) {
    const held: Held = { disposition: d.disposition, score: d.score === null ? previousScore : Number(d.score), deferUntil: d.deferUntil, orWorse: d.deferOrWorse };
    const outcome = stillHolds(held, scoreNow, finding.raisedAt);
    if (outcome.holds) {
      await personalDispositionRepo.record(db, {
        organisationId: finding.organisationId, membershipId: d.membershipId, findingId: finding.id, disposition: d.disposition, recordedAt: d.recordedAt,
        score: held.score, deferUntil: held.deferUntil, orWorse: held.orWorse,
      });
      out.carried += 1;
    } else {
      await back({ membershipId: d.membershipId, disposition: d.disposition as 'dismissed' | 'deferred', decidedBy: d.membershipId, decidedAt: d.recordedAt,
        why: outcome.why, scoreThen: held.score, deferUntil: held.deferUntil });
      out.returned += 1;
    }
  }
  for (const came of returns.filter((r) => r.membershipId !== null && !decided.some((d) => d.membershipId === r.membershipId))) {
    await back({ ...came, scoreThen: came.scoreThen === null ? null : Number(came.scoreThen) });
    out.returned += 1;
  }
  return out;
}
