// Reading findings, and the organisation disposition that tunes thresholds (spec 38.3, 38.5,
// 38.9 to 38.11).
//
// Visibility: a finding is shown only to a reader who can see its object type and every
// property it names (with no field policy), and who satisfies every marking on it (spec
// 38.11). Findings the reader cannot see are counted, never described.
//
// Tuning (38.5): only organisation dispositions count. After a disposition, each threshold
// the finding was raised under weighs the dispositions recorded since it last moved: from
// five on, mostly dismissed raises it and mostly confirmed lowers it, by at most a quarter.
// Every movement is audited with its evidence. Lens dispositions never count.
//
// A person's own decisions (each person's own model, stage 3; docs/siloPersonalModel.doc.md): their decision on each
// finding is theirs wherever findings are shown to them (yourDisposition), and a dismissal silences the finding for them
// alone. Their Lenses are carried into these the first time they read findings (carry.service.ts). Never counted.

import { accessToLens } from './lensAccess.service.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { credibleInterval } from '../../utils/bayes.util.ts';
import type { DISPOSITIONS, FindingView, scanFindingView } from '../../contracts/recognition/finding.contract.ts';
import { runObjectSet } from '../../contracts/executor/result.contract.ts';
import type { z } from 'zod';
import { SCAN_DETECTORS } from './scan.service.ts';
import type { OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Finding } from '../../models/recognition/finding.model.ts';
import {
  detectorConfigurationRepo, detectorRepo, detectorRunRepo, detectorThresholdRepo, findingConnectionRepo, findingLinkRepo, findingMarkingRepo, findingObjectRepo, findingRepo,
  findingReturnRepo, findingScoreRepo, lensDispositionRepo, lensRepo, personalDispositionRepo,
} from '../../repos/recognition/index.repo.ts';
import { carryLenses } from './carry.service.ts';
import { putOffNow } from './decisions.service.ts';
import { AppError } from '../../utils/errors.util.ts';
import { access, demand, member, readManifest, recordEvent, actor, type Context, type RecognitionDeps } from './deps.service.ts';
import { CEILING, isFederated, PER_PROPERTY, tunedThreshold } from './detectors.service.ts';

type Disposition = (typeof DISPOSITIONS)[number];

const notFound = (): AppError => new AppError('not_found', 'no such finding', { code: 'recognition.finding_not_found' });

interface Assembled { finding: Finding; view: FindingView; propertyIds: string[] }

/** Every part of each finding, in one read. */
/** How often findings of this detector on this type proved useful, where the organisation turned inference on (D73). */
async function usefulnessOf(db: Queryable, findings: readonly Finding[]): Promise<Map<string, FindingView['usefulness']>> {
  const out = new Map<string, FindingView['usefulness']>();
  if (findings.length === 0) return out;
  const organisation = await organisationRepo.findById(db, findings[0]!.organisationId);
  if (organisation?.inferenceFindings !== true) return out;
  for (const key of new Set(findings.map((f) => `${f.detectorId}/${f.objectTypeId}`))) {
    const [detectorId, objectTypeId] = key.split('/') as [string, string];
    const { confirmed, dismissed } = await findingRepo.dispositionsSince(db, detectorId, objectTypeId, null, '1970-01-01T00:00:00Z');
    const decided = confirmed + dismissed;
    const round = (x: number) => Math.round(x * 10_000) / 10_000;
    const [lo, hi] = credibleInterval(confirmed, decided);
    out.set(key, {
      probability: round((confirmed + 1) / (decided + 2)), interval: [round(lo), round(hi)], confirmed, dismissed,
      statement: `Inferred from your organisation's dispositions of this detector's findings on this type: ${confirmed} confirmed, ${dismissed} dismissed. `
        + 'The finding is a computed fact; this is how often such findings proved useful.',
    });
  }
  return out;
}

export async function assemble(db: Queryable, findings: readonly Finding[], manifest: OntologyManifest, lensId: string | undefined, membershipId?: string)
  : Promise<Assembled[]> {
  const ids = findings.map((f) => f.id);
  const usefulness = await usefulnessOf(db, findings);
  const [objects, connections, markings, scores, links, runs, registry, lens, mine, returns] = await Promise.all([
    findingObjectRepo.listFor(db, ids), findingConnectionRepo.listFor(db, ids), findingMarkingRepo.listFor(db, ids), findingScoreRepo.listFor(db, ids),
    findingLinkRepo.listFor(db, ids), detectorRunRepo.listByIds(db, [...new Set(findings.map((f) => f.detectorRunId))]), detectorRepo.listActive(db),
    lensId === undefined ? Promise.resolve([]) : lensDispositionRepo.listFor(db, lensId, ids),
    membershipId === undefined ? Promise.resolve([]) : personalDispositionRepo.listFor(db, membershipId, ids),
    findingReturnRepo.listFor(db, ids, membershipId),
  ]);
  const group = <T extends { findingId: string }>(rows: readonly T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.findingId, [...(map.get(row.findingId) ?? []), row]);
    return map;
  };
  const objectsOf = group(objects);
  const connectionsOf = group(connections);
  const markingsOf = group(markings);
  const linksOf = group(links);
  return findings.map((f) => {
    const type = manifest.objectTypes.find((t) => t.id === f.objectTypeId);
    const propertyIds = f.properties.map((name) => type?.properties.find((p) => p.apiName === name)?.identityId ?? '');
    const run = runs.find((r) => r.id === f.detectorRunId);
    const computation = f.computation as FindingView['computation'];
    const yours = mine.find((d) => d.findingId === f.id);
    // ENG-609: what came back with it, each only while not decided again (the organisation's, or the reader's own).
    const returned = returns.filter((r) => r.findingId === f.id && (r.membershipId === null ? f.orgDisposition === null : yours === undefined))
      .map((r) => ({
        forYou: r.membershipId !== null, disposition: r.disposition, decidedBy: r.decidedBy, decidedAt: r.decidedAt, why: r.why,
        scoreThen: r.scoreThen === null ? null : Number(r.scoreThen), scoreNow: Number(r.scoreNow), deferUntil: r.deferUntil,
      }));
    return {
      finding: f, propertyIds,
      view: {
        id: f.id, detector: registry.find((d) => d.id === f.detectorId)?.key ?? 'retired', detectorVersion: run?.detectorVersion ?? '',
        runId: f.detectorRunId, objectTypeId: f.objectTypeId, objectIds: (objectsOf.get(f.id) ?? []).map((o) => o.objectKey),
        properties: f.properties, connectionIds: (connectionsOf.get(f.id) ?? []).map((c) => c.connectionId),
        markingIds: (markingsOf.get(f.id) ?? []).map((m) => m.markingId), computation, coverage: f.coverage as FindingView['coverage'],
        score: Number(scores.find((s) => s.findingId === f.id)?.score ?? 0),
        links: (linksOf.get(f.id) ?? []).map((l) => ({ findingId: l.linkedFindingId, sharedObjects: l.sharedRefsCount })),
        orgDisposition: f.orgDisposition, lensDisposition: lens.find((d) => d.findingId === f.id)?.disposition ?? null,
        yourDisposition: yours?.disposition ?? null,
        orgDecided: f.orgDisposition === null || f.orgDispositionBy === null || f.orgDispositionAt === null ? null : {
          by: f.orgDispositionBy, at: f.orgDispositionAt, deferUntil: f.orgDeferUntil, orWorse: f.orgDeferOrWorse === true, carried: f.orgDispositionCarriedFrom !== null,
        },
        yourDecided: yours === undefined ? null : { at: yours.recordedAt, deferUntil: yours.deferUntil, orWorse: yours.deferOrWorse === true },
        returned,
        usefulness: usefulness.get(`${f.detectorId}/${f.objectTypeId}`) ?? null,
        current: f.supersededAt === null, raisedAt: f.raisedAt, supersededAt: f.supersededAt, version: f.version,
      },
    };
  });
}

/** Keeps what the reader may see (38.11): one policy decision for the batch. */
export async function visibleTo(deps: RecognitionDeps, ctx: Context, assembled: readonly Assembled[], asMembershipId?: string)
  : Promise<{ visible: Assembled[]; withheld: number }> {
  if (assembled.length === 0) return { visible: [], withheld: 0 };
  const decision = await access(deps, ctx, {
    objectTypes: assembled.map((a) => a.finding.objectTypeId),
    properties: assembled.flatMap((a) => a.propertyIds.filter((id) => id !== '')),
    markings: assembled.flatMap((a) => a.view.markingIds),
  }, asMembershipId);
  const visible = assembled.filter((a) => decision.allowed && decision.typeVisible(a.finding.objectTypeId)
    && a.propertyIds.every((id) => id !== '' && decision.propertyClear(id)) && a.view.markingIds.every((m) => decision.markingSatisfied(m)));
  return { visible, withheld: assembled.length - visible.length };
}

/** A Lens applied by its owner, or by a member it is shared with to use or copy (38.9); otherwise not found. */
async function ownLens(db: Queryable, membershipId: string, lensId: string): Promise<void> {
  const lens = await lensRepo.findById(db, lensId);
  const held = lens === undefined ? undefined : await accessToLens(db, lens, membershipId);
  if (held === undefined || held === 'view') {
    throw new AppError('not_found', 'no such Lens', { code: 'recognition.lens_not_found' });
  }
}

/** A person's Lenses, carried into their own model once (carry.service.ts); nothing for a service principal. */
export async function carryFor(deps: RecognitionDeps, who: { organisationId: string; membershipId?: string | undefined; request: Context['request'] }): Promise<void> {
  if (who.membershipId === undefined) return;
  const membershipId = who.membershipId;
  await inTransaction(deps.databases.pool('control'), who.request, (db) => carryLenses(db, who.organisationId, membershipId));
}

export async function listFindings(deps: RecognitionDeps, ctx: Context, query: {
  objectTypeId?: string | undefined; detector?: string | undefined; detectorId?: string | undefined; includeSuperseded: boolean;
  lensId?: string | undefined; limit: number;
  /** Their own model: findings they dismissed too (to change their mind). */
  includeDismissedByYou?: boolean | undefined;
  /** Their own model: findings on these types first (those they use most), across every finding. */
  firstTypeIds?: readonly string[] | undefined;
}): Promise<{ findings: FindingView[]; withheld: number; silenced: number }> {
  const who = actor(ctx);
  if (query.lensId !== undefined) member(ctx);
  await carryFor(deps, who);
  const manifest = await readManifest(deps, ctx);
  const assembled = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    if (query.lensId !== undefined) await ownLens(db, who.membershipId!, query.lensId);
    const byKey = query.detector === undefined ? undefined : (await detectorRepo.findByKey(db, query.detector))?.id;
    if (query.detector !== undefined && (byKey === undefined || (query.detectorId !== undefined && byKey !== query.detectorId))) return [];
    const detectorId = byKey ?? query.detectorId;
    const rows = await findingRepo.list(db, {
      ...(query.objectTypeId === undefined ? {} : { objectTypeId: query.objectTypeId }), ...(detectorId === undefined ? {} : { detectorId }),
      includeSuperseded: query.includeSuperseded, limit: query.limit, ...(query.firstTypeIds === undefined ? {} : { firstTypeIds: query.firstTypeIds }),
    });
    return assemble(db, rows, manifest, query.lensId, who.membershipId);
  }, { readOnly: true });
  const { visible, withheld } = await visibleTo(deps, ctx, assembled);
  // A dismissal in the reader's Lens, or their own, silences the finding for them only (38.9).
  const shown = visible.filter((a) => a.view.lensDisposition !== 'dismissed' && (query.includeDismissedByYou === true || a.view.yourDisposition !== 'dismissed'));
  return { findings: shown.map((a) => a.view), withheld, silenced: visible.length - shown.length };
}

/** Home's new findings (spec 33.7): raised since a moment on these types, as the reader may see them, newest first. */
export async function listFindingsRaisedSince(deps: RecognitionDeps, ctx: Context, input: { since: string; objectTypeIds: string[]; limit: number }) {
  const who = member(ctx);
  const manifest = await readManifest(deps, ctx);
  const { assembled, names, more } = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const now = new Date().toISOString();
    const rows = (await findingRepo.list(db, { objectTypeIds: input.objectTypeIds, raisedSince: input.since, includeSuperseded: false, limit: input.limit + 1 }))
      .filter((f) => f.orgDisposition !== 'dismissed' && !putOffNow({ disposition: f.orgDisposition, deferUntil: f.orgDeferUntil }, now));
    const registry = await detectorRepo.listActive(db);
    return {
      assembled: (await assemble(db, rows.slice(0, input.limit), manifest, undefined, who.membershipId))
        .filter((a) => a.view.yourDisposition !== 'dismissed' && !putOffNow({ disposition: a.view.yourDisposition, deferUntil: a.view.yourDecided?.deferUntil ?? null }, now)),
      names: new Map(registry.map((d) => [d.key, d.name])), more: rows.length > input.limit,
    };
  }, { readOnly: true });
  const { visible, withheld } = await visibleTo(deps, ctx, assembled);
  return {
    findings: visible.map(({ view }) => {
      const type = manifest.objectTypes.find((t) => t.id === view.objectTypeId);
      return { finding: view, detectorName: names.get(view.detector) ?? view.detector, objectTypeName: type?.displayName ?? 'object', objectTypePlural: type?.pluralName ?? 'objects' };
    }),
    more, withheld,
  };
}

export async function getFinding(deps: RecognitionDeps, ctx: Context, findingId: string, lensId: string | undefined): Promise<FindingView> {
  const who = actor(ctx);
  if (lensId !== undefined) member(ctx);
  const manifest = await readManifest(deps, ctx);
  const assembled = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    if (lensId !== undefined) await ownLens(db, who.membershipId!, lensId);
    const finding = await findingRepo.findById(db, findingId);
    return finding === undefined ? [] : assemble(db, [finding], manifest, lensId, who.membershipId);
  }, { readOnly: true });
  const { visible } = await visibleTo(deps, ctx, assembled);
  if (visible.length === 0) throw notFound();
  return visible[0]!.view;
}

/** The findings panel of an object (38.10). */
export async function listObjectFindings(deps: RecognitionDeps, ctx: Context, objectTypeId: string, objectId: string, lensId: string | undefined)
  : Promise<{ findings: FindingView[]; withheld: number }> {
  const who = actor(ctx);
  if (lensId !== undefined) member(ctx);
  await carryFor(deps, who);
  const manifest = await readManifest(deps, ctx);
  const assembled = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    if (lensId !== undefined) await ownLens(db, who.membershipId!, lensId);
    const ids = await findingObjectRepo.currentFindingsOn(db, objectTypeId, objectId, 200);
    return assemble(db, await findingRepo.list(db, { ids, includeSuperseded: false, limit: 200 }), manifest, lensId, who.membershipId);
  }, { readOnly: true });
  const { visible, withheld } = await visibleTo(deps, ctx, assembled);
  return { findings: visible.map((a) => a.view), withheld };
}

/** finding.disposition (38.5, 38.11), with the tuning it may cause. */
export async function dispositionFinding(deps: RecognitionDeps, ctx: Context, findingId: string,
  input: { disposition: Disposition; version: number; until?: string | undefined; orWorse?: boolean | undefined })
  : Promise<{ finding: FindingView; tuned: { from: number; to: number } | null }> {
  const who = member(ctx);
  // Visible first: a reviewer never dispositions what they cannot see.
  const seen = await getFinding(deps, ctx, findingId, undefined);
  await demand(deps, ctx, 'finding.disposition', { type: 'object_type', id: seen.objectTypeId });
  const manifest = await readManifest(deps, ctx);
  const at = new Date().toISOString();
  laterThanNow(input.until, at);
  const { finding, tuned } = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    // ENG-609: with what is at stake now, so a dismissal holds until it grows by more than a quarter.
    const updated = await findingRepo.dispositionAtVersion(db, findingId, input.version, {
      disposition: input.disposition, by: who.membershipId, at, score: seen.score, deferUntil: input.until, orWorse: input.orWorse,
    });
    if (updated === undefined) {
      throw new AppError('conflict', 'the finding changed since you read it', { code: 'recognition.finding_stale' });
    }
    await recordEvent(db, who, ctx.correlationId, {
      event: 'finding_dispositioned', resource: { type: 'finding', id: findingId },
      detail: { disposition: input.disposition, detector: seen.detector },
    });
    const movement = await tune(db, who, ctx.correlationId, seen.detector, updated);
    return { finding: (await assemble(db, [updated], manifest, undefined, who.membershipId))[0]!.view, tuned: movement };
  });
  return { finding, tuned };
}

/** Spec 38.5: tune each threshold the finding was raised under, from the evidence since it last moved. */
async function tune(db: Queryable, who: Parameters<typeof recordEvent>[1], correlationId: string, detectorKey: string, finding: Finding)
  : Promise<{ from: number; to: number } | null> {
  if (!isFederated(detectorKey)) return null;
  const properties: (string | null)[] = PER_PROPERTY[detectorKey] ? finding.properties : [null];
  let moved: { from: number; to: number } | null = null;
  for (const property of properties) {
    const threshold = await detectorThresholdRepo.findByDetectorIdAndObjectTypeIdAndProperty(db, {
      organisationId: finding.organisationId, detectorId: finding.detectorId, objectTypeId: finding.objectTypeId, property,
    });
    if (threshold === undefined) continue;
    const evidence = await findingRepo.dispositionsSince(db, finding.detectorId, finding.objectTypeId, property, threshold.updatedAt);
    const from = Number(threshold.value);
    const to = tunedThreshold(from, evidence, CEILING[detectorKey]);
    if (to === undefined) continue;
    const updated = await detectorThresholdRepo.tuneAtVersion(db, threshold.id, threshold.version, String(to));
    if (updated === undefined) {
      throw new AppError('conflict', 'the threshold was tuned at the same moment; record the disposition again', { code: 'recognition.threshold_stale' });
    }
    await recordEvent(db, who, correlationId, {
      event: 'threshold_tuned', resource: { type: 'detector_threshold', id: threshold.id },
      detail: {
        detector: detectorKey, object_type_id: finding.objectTypeId, property, from, to, origin_was: threshold.origin,
        confirmed: evidence.confirmed, dismissed: evidence.dismissed, deferred: evidence.deferred, since: threshold.updatedAt,
      },
    });
    moved = { from, to };
  }
  return moved;
}

/**
 * D414: what the scan found, most at stake first: every scan detector's current findings the reader may see (single
 * sources aside: a list, not an alarm), none the organisation dismissed. What each is about is named by its title as
 * the reader may see it, read as a set of those objects (a query, never an opening).
 */
export async function listScanFindings(deps: RecognitionDeps, ctx: Context, limit: number)
  : Promise<{ findings: z.infer<typeof scanFindingView>[]; withheld: number; checksOn: number }> {
  const { names, checksOn } = await inTransaction(deps.databases.pool('control'), actor(ctx).request, async (db) => ({
    names: new Map((await detectorRepo.listActive(db)).map((d) => [d.key, d.name])),
    // ENG-778: how many checks are switched on across the organisation, so an empty list can say why it is empty.
    checksOn: await detectorConfigurationRepo.countEnabled(db),
  }), { readOnly: true });
  const found: FindingView[] = [];
  let withheld = 0;
  for (const detector of SCAN_DETECTORS.filter((d) => d !== 'single_source')) {
    const out = await listFindings(deps, ctx, { detector, includeSuperseded: false, limit: 100 });
    // ENG-609: nor what the organisation or the reader put off, until it comes back.
    const now = new Date().toISOString();
    found.push(...out.findings.filter((f) => f.orgDisposition !== 'dismissed' && !putOffNow({ disposition: f.orgDisposition, deferUntil: f.orgDecided?.deferUntil ?? null }, now)
      && !putOffNow({ disposition: f.yourDisposition, deferUntil: f.yourDecided?.deferUntil ?? null }, now)));
    withheld += out.withheld;
  }
  const atStake = (f: FindingView) => f.computation.scan?.figures['atStake'] ?? f.score;
  // One finding per thing: the same pattern about the same object (a price rise seen on deliveries and on orders) is said
  // once, the most at stake kept. The same records by supplier and by part are both said: who to talk to, and what.
  const seen = new Set<string>();
  const ranked = found.sort((a, b) => atStake(b) - atStake(a)).filter((f) => {
    const about = f.computation.scan?.about?.objectId;
    if (about === undefined) return true;
    if (seen.has(`${f.detector}@${about}`)) return false;
    seen.add(`${f.detector}@${about}`);
    return true;
  }).slice(0, limit);
  // The objects they are about, by type, read once each as an explicit set, as the reader may see them. The ontology is
  // read only where there is something to name (Home asks on every visit, and mostly there is nothing).
  const manifest = ranked.length === 0 ? { objectTypes: [] } as unknown as Awaited<ReturnType<typeof readManifest>> : await readManifest(deps, ctx);
  const titles = new Map<string, string>();
  const byType = new Map<string, Set<string>>();
  for (const f of ranked) {
    const about = f.computation.scan?.about;
    if (about !== undefined) byType.set(about.objectTypeId, (byType.get(about.objectTypeId) ?? new Set()).add(about.objectId));
  }
  for (const [objectTypeId, ids] of byType) {
    const type = manifest.objectTypes.find((t) => t.id === objectTypeId);
    const title = type?.properties.find((p) => p.identityId === type.titlePropertyIdentityId);
    if (title === undefined) continue;
    try {
      const out = await deps.services.call(runObjectSet, {
        body: { definition: { kind: 'explicit', objectTypeId, ids: [...ids] }, select: [title.identityId], trigger: 'structured' },
      }, { request: ctx.request, correlationId: ctx.correlationId });
      if (out.outcome !== 'answer') {
        deps.logger.warn('the scan\'s subjects could not be named', { event: 'recognition.scan_titles_refused', errorCode: out.refusal.code, objectTypeId });
        continue;
      }
      for (const o of out.result.page.objects) {
        const value = o.masked.includes(title.apiName) || o.redacted.includes(title.apiName) ? undefined : o.values[title.apiName];
        if ((typeof value === 'string' && value !== '') || typeof value === 'number') titles.set(o.id, String(value));
      }
    } catch (error) {
      // Not named, where the reader may not see them or the system does not answer.
      deps.logger.warn('the scan\'s subjects could not be named', { event: 'recognition.scan_titles_unread', errorCode: (error as { code?: string }).code ?? 'unknown', objectTypeId });
    }
  }
  return {
    findings: ranked.map((f) => {
      const type = manifest.objectTypes.find((t) => t.id === f.objectTypeId);
      const about = f.computation.scan?.about;
      const aboutType = about === undefined ? undefined : manifest.objectTypes.find((t) => t.id === about.objectTypeId);
      const groupedBy = f.computation.scan === undefined ? null : type?.properties.find((p) => p.apiName === f.computation.scan!.groupBy)?.displayName ?? null;
      return {
        findingId: f.id, subject: f.computation.scan?.subject ?? null, returned: f.returned, detector: f.detector, detectorName: names.get(f.detector) ?? f.detector, objectTypeId: f.objectTypeId, objectTypePlural: type?.pluralName ?? 'records',
        records: f.objectIds.length,
        about: about === undefined || aboutType === undefined ? null : { ...about, typeName: aboutType.displayName, title: titles.get(about.objectId) ?? null },
        groupedBy: about === undefined ? groupedBy : null, value: f.computation.value, figures: f.computation.scan?.figures ?? {},
        currency: f.computation.scan?.currency ?? null,
        // problem_reach: its counts by type and by party property, named as the reader names them.
        reached: Object.entries(f.computation.scan?.figures ?? {}).flatMap(([k, v]) => {
          const reachedType = k.startsWith('reached_') ? manifest.objectTypes.find((t) => t.id === k.slice(8)) : undefined;
          return reachedType === undefined || v === null ? [] : [{ name: reachedType.pluralName, count: v }];
        }),
        parties: Object.entries(f.computation.scan?.figures ?? {}).flatMap(([k, v]) => {
          if (!k.startsWith('distinct_') || v === null) return [];
          const p = manifest.objectTypes.flatMap((t) => t.properties).find((x) => x.identityId === k.slice(9));
          return p === undefined ? [] : [{ name: p.displayName, count: v }];
        }),
        raisedAt: f.raisedAt,
      };
    }),
    withheld,
    checksOn,
  };
}

/**
 * A person's own decision on a finding they may see (their own model, stage 3): theirs alone, wherever findings are shown
 * to them; a dismissal silences it for them, and none counts toward a threshold. Needs nothing beyond seeing the finding.
 */
export async function recordMyDisposition(deps: RecognitionDeps, ctx: Context, findingId: string,
  input: { disposition: Disposition; until?: string | undefined; orWorse?: boolean | undefined })
  : Promise<{ findingId: string; disposition: Disposition; recordedAt: string; deferUntil: string | null; orWorse: boolean }> {
  const who = member(ctx);
  // A finding the person cannot see is not found (38.11).
  const seen = await getFinding(deps, ctx, findingId, undefined);
  const at = new Date().toISOString();
  laterThanNow(input.until, at);
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    // ENG-609: with what is at stake now, and when one put off comes back.
    const row = (await personalDispositionRepo.record(db, {
      organisationId: who.organisationId, membershipId: who.membershipId, findingId, disposition: input.disposition, recordedAt: at,
      score: seen.score, deferUntil: input.until, orWorse: input.disposition === 'deferred' ? input.orWorse === true : undefined,
    }))!;
    return { findingId, disposition: row.disposition, recordedAt: row.recordedAt, deferUntil: row.deferUntil, orWorse: row.deferOrWorse === true };
  });
}

/** ENG-609: a finding put off until a moment already past would come straight back: refused, saying so. */
function laterThanNow(until: string | undefined, now: string): void {
  if (until !== undefined && Date.parse(until) <= Date.parse(now)) {
    throw new AppError('validation', 'a finding put off comes back later than now: choose a date to come', { code: 'recognition.defer_in_past' });
  }
}

export async function removeMyDisposition(deps: RecognitionDeps, ctx: Context, findingId: string): Promise<{ removed: boolean }> {
  const who = member(ctx);
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => ({
    removed: await personalDispositionRepo.remove(db, { organisationId: who.organisationId, membershipId: who.membershipId, findingId }),
  }));
}
