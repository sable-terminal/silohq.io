// Clause comparison's run (D314): each document linked to an object of the configured type,
// compared clause by clause with its clause library (clauses.util.ts); a document that leaves
// out a required clause, changes one or adds one is raised as a finding on the object.
//
// - The documents are the media items linked to each object (D238) in sets the runner may see,
//   their text read by Files under the runner's own access (D313: their set, every marking, the
//   Silo open), as opening them would be. A document whose text is not read yet is counted as
//   waiting, never compared in part. A runner who is not a person (a service principal) cannot
//   open documents: the run is not configured for them.
// - Bounded: at most MAX_OBJECTS objects with documents and MAX_DOCUMENTS documents a run; past
//   either the run is bounded, never compared in part.
// - A finding names the object; its computation names the document (media item and file), the
//   library and its version, and each clause missing, changed or added by the standard's key, the
//   clause's number and page and how alike. Never a word of the contract: the explanation an
//   approver reads is worked out again when asked (explainClauses), under their own access.

import type { OntologyManifest, ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import { clauseSettings, type RunView } from '../../contracts/recognition/detector.contract.ts';
import { getMediaItemText } from '../../contracts/files/fileText.contract.ts';
import { listObjectMedia } from '../../contracts/files/media.contract.ts';
import type { clauseExplanation } from '../../contracts/recognition/finding.contract.ts';
import type { z } from 'zod';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { detectorConfigurationRepo, detectorRepo, type DetectorConfiguration } from '../../repos/recognition/index.repo.ts';
import { compareClauses, splitClauses, type ClauseResult, type StandardClause } from '../../utils/clauses.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { readLibrary } from './clauseLibrary.service.ts';
import { actor, type Actor, type Context, type RecognitionDeps } from './deps.service.ts';
import { getFinding } from './findings.service.ts';
import type { RawFinding } from './detectors.service.ts';
import { readPopulation } from './population.service.ts';
import { coverageOf, persistFindingsRun, recordStateRun, type Plan } from './runs.service.ts';

export const MAX_OBJECTS = 500;
export const MAX_DOCUMENTS = 200;
/** Documents compared for one object at most: the newest linked first. */
const PER_OBJECT = 5;

type Pages = { n: number; label: string; text: string }[];
type Text = Awaited<ReturnType<typeof readText>>;

/** A media item's whole text as the caller may read it: every page, a read at a time; or why not. */
async function readText(deps: RecognitionDeps, ctx: Context, mediaSetId: string, itemId: string): Promise<{ status: 'done'; pages: Pages } | { status: 'waiting' | 'unreadable' | 'refused' }> {
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const pages: Pages = [];
  let from: number | null = 1;
  try {
    while (from !== null) {
      const got: Awaited<ReturnType<typeof deps.services.call<typeof getMediaItemText>>> = await deps.services.call(getMediaItemText, { params: { mediaSetId, itemId }, query: { from, count: 50 } }, call);
      if (got.status === 'pending') return { status: 'waiting' };
      if (got.status !== 'done') return { status: 'unreadable' };
      pages.push(...got.pages.map((p) => ({ n: p.n, label: p.label, text: p.text })));
      from = got.next;
    }
  } catch (error) {
    if (isAppError(error) && (error.category === 'forbidden' || error.category === 'not_found')) return { status: 'refused' };
    throw error;
  }
  return { status: 'done', pages };
}

const standardsOf = (clauses: { key: string; title: string; text: string; required: boolean }[]): StandardClause[] => clauses.map((c) => ({ ...c }));

/** The deviations a run raises: missing and changed always, added where the settings say. */
const raisedOf = (results: ClauseResult[], raiseAdded: boolean) => results.filter((r) => r.kind === 'missing' || r.kind === 'changed' || (raiseAdded && r.kind === 'added'));

export async function runClauses(deps: RecognitionDeps, ctx: Context, who: Actor, plan: Plan, type: ObjectTypeView, config: DetectorConfiguration,
  manifest: OntologyManifest, startedAt: string): Promise<RunView> {
  const state = (s: Exclude<RunView['state'], 'ran'>, detail: Record<string, string | number>) => recordStateRun(deps, who, ctx.correlationId, plan, type, { state: s, detail }, startedAt);
  const settings = clauseSettings.parse(config.settings);
  if (who.membershipId === undefined) return state('not_configured', { missing: 'person_runner' });
  const library = await inTransaction(deps.databases.pool('control'), who.request, (db) => readLibrary(db, settings.libraryId), { readOnly: true });
  if (library === undefined || library.archivedAt !== null) return state('not_configured', { missing: 'clause_library' });
  const population = await readPopulation(deps, ctx, manifest, type.id, []);
  if (population.kind !== 'read') return state(population.kind, population.detail);

  // Each object's linked documents, as the runner sees them.
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const documents: { objectId: string; mediaSetId: string; mediaItemId: string; fileId: string }[] = [];
  let withDocuments = 0;
  for (const o of population.objects) {
    const linked = (await deps.services.call(listObjectMedia, { query: { objectTypeId: type.id, objectId: o.id, limit: 60 } }, call)).items
      .filter((i) => (i.kind === 'document' || i.kind === 'image') && i.canOpen).slice(0, PER_OBJECT);
    if (linked.length === 0) continue;
    withDocuments += 1;
    if (withDocuments > MAX_OBJECTS) return state('bounded', { bound: 'clause_objects', limit: MAX_OBJECTS, observed: withDocuments });
    for (const i of linked) documents.push({ objectId: o.id, mediaSetId: i.mediaSetId, mediaItemId: i.id, fileId: i.fileId });
    if (documents.length > MAX_DOCUMENTS) return state('bounded', { bound: 'clause_documents', limit: MAX_DOCUMENTS, observed: documents.length });
  }

  const standards = standardsOf(library.clauses);
  const raised: RawFinding[] = [];
  let compared = 0;
  for (const d of documents) {
    const text: Text = await readText(deps, ctx, d.mediaSetId, d.mediaItemId);
    if (text.status !== 'done') continue;
    compared += 1;
    const results = compareClauses(splitClauses(text.pages), standards, { changedBelow: settings.changedBelow });
    const deviations = raisedOf(results, settings.raiseAdded);
    if (deviations.length === 0) continue;
    const count = (k: ClauseResult['kind']) => results.filter((r) => r.kind === k).length;
    raised.push({
      objectIds: [d.objectId], properties: [], statistic: 'clause_deviations', value: deviations.length, threshold: 1, thresholdProperty: null,
      sampleSize: standards.length, score: deviations.length,
      extra: {
        clauses: {
          libraryId: library.id, libraryVersion: library.lockVersion, mediaSetId: d.mediaSetId, mediaItemId: d.mediaItemId, fileId: d.fileId,
          missing: count('missing'), changed: count('changed'), added: count('added'), matched: count('matched'),
          results: deviations.map((r) => ({
            key: r.standard?.key ?? null, kind: r.kind as 'missing' | 'changed' | 'added', similarity: r.similarity,
            number: r.clause?.number ?? null, page: r.clause?.pageLabel ?? null,
          })),
        },
      },
    });
  }
  return persistFindingsRun(deps, who, ctx.correlationId, plan, type, startedAt, {
    population: compared, raise: () => raised, coverage: (properties) => coverageOf(population, properties), perProperty: false, derive: () => 1, inputs: [],
  });
}

// ----------------------------------------------------------------------------- explaining a finding

export type ClauseExplanation = z.output<typeof clauseExplanation>;

/** Why a clause finding was raised: the document's text read now as the reader, compared again with the library as it is. Kept nowhere. */
export async function explainClauses(deps: RecognitionDeps, ctx: Context, findingId: string): Promise<ClauseExplanation> {
  const who = actor(ctx);
  const notFound = () => new AppError('not_found', 'no such clause finding', { code: 'recognition.finding_not_found' });
  // The finding as any read of it is gated (38.11).
  const view = await getFinding(deps, ctx, findingId, undefined);
  const detail = view.computation.clauses;
  if (view.detector !== 'clause_comparison' || detail === undefined) throw notFound();
  const library = await inTransaction(deps.databases.pool('control'), who.request, (db) => readLibrary(db, detail.libraryId), { readOnly: true });
  if (library === undefined) throw notFound();
  const text = await readText(deps, ctx, detail.mediaSetId, detail.mediaItemId);
  if (text.status === 'refused') throw new AppError('forbidden', 'you cannot open the document this finding is about', { code: 'recognition.document_not_open' });
  if (text.status !== 'done') throw new AppError('conflict', 'the document\'s text cannot be read now', { code: 'recognition.document_unreadable' });
  const media = (await deps.services.call(listObjectMedia, { query: { objectTypeId: view.objectTypeId, objectId: view.objectIds[0]!, limit: 200 } },
    { request: ctx.request, correlationId: ctx.correlationId })).items.find((i) => i.id === detail.mediaItemId);
  const settings = await inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const detector = await detectorRepo.findByKey(db, 'clause_comparison');
    const config = detector === undefined ? undefined : await detectorConfigurationRepo.find(db, detector.id, view.objectTypeId);
    return config?.settings == null ? undefined : clauseSettings.parse(config.settings);
  }, { readOnly: true });
  const results = compareClauses(splitClauses(text.pages), standardsOf(library.clauses), { changedBelow: settings?.changedBelow ?? 1 });
  return {
    library: { id: library.id, name: library.name, documentKind: library.documentKind, version: library.lockVersion, current: library.lockVersion === detail.libraryVersion },
    document: { fileId: detail.fileId, mediaSetId: detail.mediaSetId, mediaItemId: detail.mediaItemId, name: media?.name ?? 'The document' },
    results: results.map((r) => ({
      kind: r.kind, key: r.standard?.key ?? null, title: r.standard?.title ?? null, standardText: r.standard?.text ?? null,
      number: r.clause?.number ?? null, heading: r.clause?.heading ?? null, page: r.clause?.pageLabel ?? null, similarity: r.similarity, diff: r.diff,
      text: r.kind === 'added' ? r.clause!.text : null,
    })),
  };
}
