// What Ask makes (D418): each answer opened beside the conversation as a thing of its own, a table, a chart or a
// document, edited by its owner (and from D419 by asking), each edit a new version and none lost. Undo and redo move
// which version is shown; an edit appends after the newest. Kept, it becomes a Studio report.
//
// It keeps Ask's rule (36.8): a version's outline holds references only (each answer's turn and plan, and how it is
// shown); its words (title, headings, paragraphs) are record values, sealed bound to the version's row and opened for
// its owner alone. An answer block names a turn of the same thread, answered with the plan it names: a person cannot
// place another plan or another's values in what they edit. Like its thread, it is private to its owner.

import { ARTIFACT_CHANGES, artifactOutline, artifactTexts, MAX_ARTIFACT_BLOCKS, MAX_ARTIFACT_VERSIONS, type ArtifactBlock, type ArtifactChange, type ArtifactOutline, type ArtifactTexts, type ArtifactView } from '../../contracts/ask/artifact.contract.ts';
import { copyPlanBinding, getCompiledPlan, runCompiledPlan, type EditOp, type OpenThingInput } from '../../contracts/compile/compile.contract.ts';
import { createExport, previewExportMarkings } from '../../contracts/files/file.contract.ts';
import { listConnections } from '../../contracts/connect-registry/connection.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { drawingOf, namesOf, pictureSvg } from '../render/chart.service.ts';
import { rasterSize } from '../../utils/spatialAsset.util.ts';
import { writeAskReport, type ReportDocument } from '../../contracts/workspace/report.contract.ts';
import { writeAskWorkbook } from '../../contracts/workspace/workbook.contract.ts';
import { writeAskNotebook } from '../../contracts/workspace/notebook.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { AskArtifact } from '../../models/workspace/askArtifact.model.ts';
import type { AskArtifactVersion } from '../../models/workspace/askArtifactVersion.model.ts';
import type { AskThread } from '../../models/workspace/askThread.model.ts';
import type { AskTurn } from '../../models/workspace/askTurn.model.ts';
import { askArtifactRepo, askArtifactVersionRepo, askTurnRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { member, ownThread, recordEvent, type AskDeps, type Context, type Member } from './ask.service.ts';

const notFound = (): AppError => new AppError('not_found', 'no such thing Ask made', { code: 'ask.artifact_not_found' });
/** The version shown moved since it was read (another tab, or Ask): the edit is refused, nothing lost. */
const moved = (): AppError => new AppError('conflict', 'it changed since you opened it: open it again to see the newest', { code: 'ask.artifact_moved' });

/** What Ask names a thing it made before a person names it: the model's words for what the answer was about. */
const titleFor = (subject: string | undefined, sequence: number): string => (subject?.trim() || `Answer ${sequence}`).slice(0, 200);

/** D419: how a new answer is first shown, as compile decided it from the question and the plan; absent, its table. */
export type Presentation = 'chart' | 'table' | 'summary' | undefined;
const REPRESENTATION_OF: Readonly<Record<NonNullable<Presentation>, 'view' | 'data' | 'prose'>> = { chart: 'view', table: 'data', summary: 'prose' };

/** The outline of what one answer makes: the answer, shown as asked (or as its shape chooses). */
const answerOutline = (sequence: number, manifestId: string, presentation?: Presentation): ArtifactOutline => ({
  schemaVersion: '1',
  blocks: [{
    id: `answer-${sequence}`, kind: 'answer', sequence, manifestId, archetype: null, representation: presentation === undefined ? null : REPRESENTATION_OF[presentation],
    columns: null, sort: null,
  }],
});

/** The words, sealed bound to the version (null when this build keeps no record values). */
async function sealed(deps: AskDeps, me: Member, versionId: string, texts: ArtifactTexts): Promise<Buffer | null> {
  return deps.vault.sealTexts({ organisationId: me.organisationId, versionId, texts: JSON.stringify(texts) });
}

/** Words prepared before the transaction that records the version: sealing is a call to the credential service. */
export interface PreparedArtifact { artifactId: string; versionId: string; texts: Buffer | null }

/** A new answer's artifact, its words sealed: made when the turn is recorded (makeForTurn). Named by what it was about, else by its question. */
export async function prepareForAnswer(deps: AskDeps, me: Member, subject: string | undefined, question: string): Promise<PreparedArtifact> {
  const artifactId = uuidv7();
  const versionId = uuidv7();
  const title = (subject?.trim() || question.trim() || 'Answer').slice(0, 200);
  return { artifactId, versionId, texts: await sealed(deps, me, versionId, { title, blocks: {} }) };
}

/** Recorded with its turn, in the turn's transaction: the artifact and its first version. */
export async function makeForTurn(db: Queryable, me: Member, correlationId: string, thread: AskThread, turn: AskTurn, prepared: PreparedArtifact, presentation?: Presentation): Promise<void> {
  if (turn.outcome !== 'answer' || turn.manifestId === null) return;
  await askArtifactRepo.insert(db, {
    id: prepared.artifactId, organisationId: me.organisationId, threadId: thread.id, ownerMembershipId: me.membershipId, madeAtSequence: turn.sequence,
  });
  await askArtifactVersionRepo.insert(db, {
    id: prepared.versionId, organisationId: me.organisationId, artifactId: prepared.artifactId, version: 1, parentVersion: null,
    madeBy: 'ask', turnSequence: turn.sequence, change: 'made', outline: answerOutline(turn.sequence, turn.manifestId, presentation) as never,
    texts: prepared.texts, textsPurgedAt: prepared.texts === null ? new Date().toISOString() : null,
  });
  await recordEvent(db, me, correlationId, 'ask_artifact_made', { type: 'ask_thread', id: thread.id }, { artifact_id: prepared.artifactId, sequence: turn.sequence });
}

/**
 * ENG-827: a document Ask wrote from several questions' answers: under its title, each part's heading, then its answer
 * (the part's turn, run as the reader) or, where it was not answered, why. Its words are sealed as any version's are; it is
 * made at the turn that asked for it.
 */
export async function makeDocument(deps: AskDeps, me: Member, correlationId: string, threadId: string, sequence: number, title: string,
  sections: readonly { heading: string; answer?: { sequence: number; manifestId: string } | undefined; unanswered?: string | undefined }[]): Promise<string | undefined> {
  const blocks: ArtifactBlock[] = [];
  const words: Record<string, string> = {};
  sections.forEach((s, i) => {
    blocks.push({ id: `part-${i + 1}`, kind: 'text', style: 'heading' });
    words[`part-${i + 1}`] = s.heading.slice(0, 2_000);
    if (s.answer !== undefined) {
      blocks.push({ id: `answer-${s.answer.sequence}`, kind: 'answer', sequence: s.answer.sequence, manifestId: s.answer.manifestId, archetype: null, representation: null, columns: null, sort: null });
    } else {
      blocks.push({ id: `part-${i + 1}-note`, kind: 'text', style: 'paragraph' });
      words[`part-${i + 1}-note`] = (s.unanswered ?? 'Silo could not answer this part from your records.').slice(0, 2_000);
    }
  });
  const outline = artifactOutline.safeParse({ schemaVersion: '1', blocks: blocks.slice(0, MAX_ARTIFACT_BLOCKS) });
  if (!outline.success) return undefined;
  const artifactId = uuidv7();
  const versionId = uuidv7();
  const texts = await sealed(deps, me, versionId, { title: title.trim().slice(0, 200) || 'Document', blocks: words });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    await askArtifactRepo.insert(db, { id: artifactId, organisationId: me.organisationId, threadId: thread.id, ownerMembershipId: me.membershipId, madeAtSequence: sequence });
    await askArtifactVersionRepo.insert(db, {
      id: versionId, organisationId: me.organisationId, artifactId, version: 1, parentVersion: null,
      madeBy: 'ask', turnSequence: sequence, change: 'made', outline: outline.data as never,
      texts, textsPurgedAt: texts === null ? new Date().toISOString() : null,
    });
    await recordEvent(db, me, correlationId, 'ask_artifact_made', { type: 'ask_thread', id: thread.id }, { artifact_id: artifactId, sequence });
    return artifactId;
  });
}

/** The artifact, its owner's, and its thread, or not found: an artifact is as private as its thread. */
async function owned(db: Queryable, me: Member, artifactId: string, lock: boolean): Promise<AskArtifact> {
  const a = lock ? await askArtifactRepo.findForUpdate(db, artifactId) : await askArtifactRepo.findById(db, artifactId);
  if (a === undefined || a.ownerMembershipId !== me.membershipId) throw notFound();
  return a;
}

/** Undo: the version the shown one was made from. Redo: the newest made from the shown one. */
function steps(versions: readonly AskArtifactVersion[], shown: number): { undo: number | null; redo: number | null } {
  const current = versions.find((v) => v.version === shown);
  const after = versions.filter((v) => v.parentVersion === shown).map((v) => v.version);
  return { undo: current?.parentVersion ?? null, redo: after.length === 0 ? null : Math.max(...after) };
}

async function viewOf(deps: AskDeps, db: Queryable, me: Member, a: AskArtifact): Promise<ArtifactView> {
  const versions = await askArtifactVersionRepo.listByArtifact(db, a.id);
  const current = versions.find((v) => v.version === a.currentVersion);
  if (current === undefined) throw new AppError('integrity', 'an artifact without its shown version', { code: 'ask.artifact_version_missing' });
  const outline = artifactOutline.parse(current.outline);
  const [opened] = await deps.vault.openTexts(me.organisationId, [{ versionId: current.id, sealed: current.texts }]);
  const texts = opened === null || opened === undefined ? null : artifactTexts.parse(JSON.parse(opened));
  const sequences = [...new Set(outline.blocks.flatMap((b) => (b.kind === 'answer' ? [b.sequence] : [])))];
  const turns = new Map((await Promise.all(sequences.map((s) => askTurnRepo.findBySequence(db, a.threadId, s)))).flatMap((t) => (t === undefined ? [] : [[t.sequence, t] as const])));
  const answers = outline.blocks.filter((b) => b.kind === 'answer').length;
  return {
    id: a.id, threadId: a.threadId, madeAtSequence: a.madeAtSequence, title: texts?.title ?? null,
    version: a.currentVersion, lastVersion: a.lastVersion, answers, texts: outline.blocks.length - answers,
    keptReportId: a.keptReportId, keptWorkbookId: a.keptWorkbookId, keptNotebookId: a.keptNotebookId, updatedAt: a.updatedAt, lockVersion: a.lockVersion,
    blocks: outline.blocks.map((b) => (b.kind === 'answer'
      ? { ...b, resultRef: turns.get(b.sequence)?.resultRef ?? null }
      : { ...b, text: texts === null ? null : texts.blocks[b.id] ?? '' })),
    versions: versions.map((v) => ({
      version: v.version, parentVersion: v.parentVersion, madeBy: v.madeBy, sequence: v.turnSequence,
      change: (ARTIFACT_CHANGES as readonly string[]).includes(v.change) ? v.change as ArtifactChange : 'made', createdAt: v.createdAt,
    })),
    ...steps(versions, a.currentVersion),
  };
}

export async function list(deps: AskDeps, ctx: Context, threadId: string) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const thread = await ownThread(db, me, threadId, false);
    const artifacts = await askArtifactRepo.listByThread(db, thread.id);
    const current = new Map((await askArtifactVersionRepo.listCurrent(db, thread.id)).map((v) => [v.artifactId, v]));
    const opened = await deps.vault.openTexts(me.organisationId, artifacts.map((a) => ({ versionId: current.get(a.id)?.id ?? a.id, sealed: current.get(a.id)?.texts ?? null })));
    return {
      artifacts: artifacts.map((a, i) => {
        const outline = artifactOutline.safeParse(current.get(a.id)?.outline);
        const answers = outline.success ? outline.data.blocks.filter((b) => b.kind === 'answer').length : 0;
        const title = opened[i] === null || opened[i] === undefined ? null : artifactTexts.safeParse(JSON.parse(opened[i]!)).data?.title ?? null;
        return {
          id: a.id, threadId: a.threadId, madeAtSequence: a.madeAtSequence, title, version: a.currentVersion, lastVersion: a.lastVersion,
          answers, texts: outline.success ? outline.data.blocks.length - answers : 0, keptReportId: a.keptReportId, keptWorkbookId: a.keptWorkbookId, keptNotebookId: a.keptNotebookId, updatedAt: a.updatedAt, lockVersion: a.lockVersion,
        };
      }),
    };
  }, { readOnly: true });
}

export async function read(deps: AskDeps, ctx: Context, artifactId: string): Promise<ArtifactView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => viewOf(deps, db, me, await owned(db, me, artifactId, false)), { readOnly: true });
}

/** An answered turn's artifact: the one it made, or one made now (a turn answered before D418), titled by its question. */
export async function make(deps: AskDeps, ctx: Context, input: { threadId: string; sequence: number }): Promise<ArtifactView> {
  const me = member(ctx);
  const pool = deps.databases.pool('control');
  const found = await inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, input.threadId, false);
    const existing = await askArtifactRepo.findByThreadIdAndMadeAtSequence(db, { organisationId: me.organisationId, threadId: thread.id, madeAtSequence: input.sequence });
    if (existing !== undefined) return { view: await viewOf(deps, db, me, existing) };
    const turn = await askTurnRepo.findBySequence(db, thread.id, input.sequence);
    if (turn === undefined) throw new AppError('not_found', 'no such turn', { code: 'ask.turn_not_found' });
    if (turn.outcome !== 'answer' || turn.manifestId === null) throw new AppError('conflict', 'only an answer makes something to open', { code: 'ask.turn_not_answer' });
    return { turn };
  }, { readOnly: true });
  if ('view' in found) return found.view;
  const turn = found.turn;
  // Its question, opened for its asker, is the best name it has; else what Ask calls an answer.
  const [question] = await deps.vault.open(me.organisationId, [{ turnId: turn.id, column: 'question', sealed: turn.question }]);
  const versionId = uuidv7();
  const texts = await sealed(deps, me, versionId, { title: titleFor(question ?? undefined, turn.sequence), blocks: {} });
  return inTransaction(pool, me.request, async (db) => {
    const thread = await ownThread(db, me, input.threadId, true);
    // Made meanwhile (a second tab): that one.
    const raced = await askArtifactRepo.findByThreadIdAndMadeAtSequence(db, { organisationId: me.organisationId, threadId: thread.id, madeAtSequence: turn.sequence });
    if (raced !== undefined) return viewOf(deps, db, me, raced);
    const prepared = { artifactId: uuidv7(), versionId, texts };
    await makeForTurn(db, me, ctx.correlationId, thread, turn, prepared);
    return viewOf(deps, db, me, (await askArtifactRepo.findById(db, prepared.artifactId))!);
  });
}

/** Every answer block names an answered turn of this thread, with the plan that turn answered with. */
async function checkAnswers(db: Queryable, threadId: string, outline: ArtifactOutline): Promise<void> {
  for (const b of outline.blocks) {
    if (b.kind !== 'answer') continue;
    const turn = await askTurnRepo.findBySequence(db, threadId, b.sequence);
    if (turn === undefined || turn.outcome !== 'answer' || turn.manifestId !== b.manifestId) {
      throw new AppError('validation', 'an answer in it is not one of this thread\'s', { code: 'ask.artifact_answer_unknown' });
    }
  }
}

/** The words match the blocks: one per text block, none for a block it does not have. */
function checkTexts(outline: ArtifactOutline, texts: ArtifactTexts): void {
  const ids = new Set(outline.blocks.flatMap((b) => (b.kind === 'text' ? [b.id] : [])));
  if (Object.keys(texts.blocks).some((k) => !ids.has(k)) || [...ids].some((id) => !(id in texts.blocks))) {
    throw new AppError('validation', 'each text block has its words, and only those', { code: 'ask.artifact_texts_mismatch' });
  }
}

/** A version appended after the newest, made from the one shown, and shown. */
async function append(deps: AskDeps, db: Queryable, me: Member, a: AskArtifact, input: {
  versionId: string; madeBy: 'ask' | 'person'; sequence: number | null; change: ArtifactChange; outline: ArtifactOutline; texts: Buffer | null;
}): Promise<AskArtifact> {
  if (a.lastVersion >= MAX_ARTIFACT_VERSIONS) {
    throw new AppError('bounds', `it has ${MAX_ARTIFACT_VERSIONS} versions, the most allowed: keep it as a report`, { code: 'ask.artifact_versions_limit' });
  }
  const version = a.lastVersion + 1;
  await askArtifactVersionRepo.insert(db, {
    id: input.versionId, organisationId: me.organisationId, artifactId: a.id, version, parentVersion: a.currentVersion,
    madeBy: input.madeBy, turnSequence: input.sequence, change: input.change, outline: input.outline as never,
    texts: input.texts, textsPurgedAt: input.texts === null ? new Date().toISOString() : null,
  });
  return (await askArtifactRepo.update(db, a.id, { currentVersion: version, lastVersion: version, lockVersion: a.lockVersion + 1 }))!;
}

export async function edit(deps: AskDeps, ctx: Context, artifactId: string, input: {
  from: number; change: ArtifactChange; outline: ArtifactOutline; texts: ArtifactTexts;
}): Promise<ArtifactView> {
  const me = member(ctx);
  checkTexts(input.outline, input.texts);
  const versionId = uuidv7();
  const texts = await sealed(deps, me, versionId, input.texts);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const a = await owned(db, me, artifactId, true);
    await ownThread(db, me, a.threadId, false);
    if (a.currentVersion !== input.from) throw moved();
    await checkAnswers(db, a.threadId, input.outline);
    const saved = await append(deps, db, me, a, { versionId, madeBy: 'person', sequence: null, change: input.change, outline: input.outline, texts });
    await recordEvent(db, me, ctx.correlationId, 'ask_artifact_edited', { type: 'ask_thread', id: a.threadId }, {
      artifact_id: a.id, version: saved.currentVersion, change: input.change, blocks: input.outline.blocks.length,
    });
    return viewOf(deps, db, me, saved);
  });
}

/** Undo, redo, or an earlier version shown again: only which is shown moves. */
export async function show(deps: AskDeps, ctx: Context, artifactId: string, input: { version: number; lockVersion: number }): Promise<ArtifactView> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const a = await owned(db, me, artifactId, true);
    if (a.lockVersion !== input.lockVersion) throw moved();
    if (input.version > a.lastVersion) throw new AppError('not_found', 'no such version', { code: 'ask.artifact_version_not_found' });
    if (input.version === a.currentVersion) return viewOf(deps, db, me, a);
    const saved = (await askArtifactRepo.update(db, a.id, { currentVersion: input.version, lockVersion: a.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_artifact_shown', { type: 'ask_thread', id: a.threadId }, { artifact_id: a.id, version: input.version, from: a.currentVersion });
    return viewOf(deps, db, me, saved);
  });
}

/** Each answer's turn's values copied under a binding of the kept document's own (a plan with none has no binding: nothing to copy). */
async function bindingsFor(deps: AskDeps, ctx: Context, view: ArtifactView): Promise<Map<string, { planId: string; bindingId: string }>> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const turns = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const sequences = [...new Set(view.blocks.flatMap((b) => (b.kind === 'answer' ? [b.sequence] : [])))];
    return new Map((await Promise.all(sequences.map((s) => askTurnRepo.findBySequence(db, view.threadId, s)))).flatMap((t) => (t === undefined ? [] : [[t.sequence, t] as const])));
  }, { readOnly: true });
  const out = new Map<string, { planId: string; bindingId: string }>();
  for (const b of view.blocks) {
    if (b.kind !== 'answer') continue;
    const turn = turns.get(b.sequence);
    if (turn === undefined) continue;
    const bindingId = uuidv7();
    try {
      await deps.services.call(copyPlanBinding, { params: { bindingId: turn.id }, body: { toBindingId: bindingId } }, options);
    } catch (error) {
      if (!(isAppError(error) && error.category === 'not_found')) throw error;
    }
    out.set(b.id, { planId: b.manifestId, bindingId });
  }
  return out;
}

/** The report's blocks: its title a heading, then each block, every answer over a binding of the report's own. */
function reportDocumentOf(view: ArtifactView, bound: ReadonlyMap<string, { planId: string; bindingId: string }>): ReportDocument {
  const blocks: ReportDocument['blocks'] = [{ id: 'title', kind: 'heading', text: (view.title ?? 'What Ask made').slice(0, 200), level: 1 }];
  for (const b of view.blocks) {
    if (b.kind === 'text') {
      const text = b.text ?? '';
      if (b.style === 'heading') { if (text.trim() !== '') blocks.push({ id: b.id, kind: 'heading', text: text.trim().slice(0, 200), level: 2 }); }
      else blocks.push({ id: b.id, kind: 'text', text: text.slice(0, 10_000) });
      continue;
    }
    const kept = bound.get(b.id);
    if (kept !== undefined) blocks.push({ id: b.id, kind: 'answer', planId: kept.planId, bindingId: kept.bindingId, archetype: b.archetype, representation: b.representation });
  }
  return { schemaVersion: '1', blocks: blocks.slice(0, 100) };
}

/**
 * D420: the workbook's items, in order: words as cells (a reference to an answer, which a cell cannot draw, pointing to
 * it above or below) and each answer over a binding of the workbook's own.
 */
function workbookItemsOf(view: ArtifactView, bound: ReadonlyMap<string, { planId: string; bindingId: string }>) {
  const at = new Map(view.blocks.map((b, i) => [b.id, i]));
  const items: ({ kind: 'text'; text: string } | { kind: 'answer'; id: string; planId: string; bindingId: string })[] = [{ kind: 'text', text: (view.title ?? 'What Ask made').slice(0, 200) }];
  view.blocks.forEach((b, i) => {
    if (b.kind === 'text') {
      const text = (b.text ?? '').replace(/\{\{([a-z0-9-]{1,40})\}\}/g, (_, id: string) => ((at.get(id) ?? i) > i ? '(the answer below)' : '(the answer above)'));
      items.push({ kind: 'text', text: text.slice(0, 10_000) });
      return;
    }
    const kept = bound.get(b.id);
    if (kept !== undefined) items.push({ kind: 'answer', id: b.id, ...kept });
  });
  return items.slice(0, 60);
}

/**
 * D421: the notebook's cells, in order: its title and words as text cells (a reference to an answer pointing to its table
 * by name), each answer a question cell over a binding of the notebook's own, labelled by the heading above it or the title.
 */
function notebookCellsOf(view: ArtifactView, bound: ReadonlyMap<string, { planId: string; bindingId: string }>) {
  const tables = new Map(view.blocks.filter((b) => b.kind === 'answer').map((b, i) => [b.id, `answer_${i + 1}`]));
  const cells: ({ id: string; kind: 'text'; text: string } | { id: string; kind: 'question'; name: string; label: string; planId: string; bindingId: string })[] = [
    { id: 'title', kind: 'text', text: (view.title ?? 'What Ask made').slice(0, 200) },
  ];
  let heading: string | undefined;
  for (const b of view.blocks) {
    if (b.kind === 'text') {
      const text = (b.text ?? '').replace(/\{\{([a-z0-9-]{1,40})\}\}/g, (_, id: string) => (tables.has(id) ? `(the table ${tables.get(id)})` : '(an answer)'));
      if (b.style === 'heading' && text.trim() !== '') heading = text.trim();
      cells.push({ id: b.id, kind: 'text', text: text.slice(0, 20_000) });
      continue;
    }
    const kept = bound.get(b.id);
    if (kept === undefined) continue;
    cells.push({ id: b.id, kind: 'question', name: tables.get(b.id)!, label: (heading ?? view.title ?? 'An answer from Ask').slice(0, 200), ...kept });
    heading = undefined;
  }
  return cells.slice(0, 60);
}

/** Kept again where it was kept, unless that was changed in Studio since; otherwise a new one. */
const keptChanged = (kind: 'report' | 'workbook' | 'notebook') => new AppError('conflict', `this ${kind} was changed in Studio: keep it as a new ${kind}, or edit it there`, { code: 'ask.artifact_kept_changed', details: { kind } });
const STALE = new Set([
  'workspace.report_stale', 'workspace.report_archived', 'workspace.report_not_found', 'workspace.workbook_stale', 'workspace.workbook_archived', 'workspace.workbook_not_found',
  'workspace.notebook_stale', 'workspace.notebook_archived', 'workspace.notebook_not_found',
]);

export async function keep(deps: AskDeps, ctx: Context, artifactId: string, input: { name?: string | undefined; asNew: boolean; as: 'report' | 'workbook' | 'notebook' }): Promise<{ artifact: ArtifactView; kept: { kind: 'report' | 'workbook' | 'notebook'; id: string } }> {
  const me = member(ctx);
  const view = await read(deps, ctx, artifactId);
  const artifact = await inTransaction(deps.databases.pool('control'), me.request, (db) => owned(db, me, artifactId, false), { readOnly: true });
  const name = (input.name ?? view.title ?? 'What Ask made').slice(0, 200);
  const bound = await bindingsFor(deps, ctx, view);
  const options = { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `ask.keep.${input.as}.${artifactId}.${view.version}.${ctx.idempotencyKey ?? uuidv7()}` };
  const earlier = input.as === 'report' ? { id: artifact.keptReportId, lockVersion: artifact.keptReportLock }
    : input.as === 'workbook' ? { id: artifact.keptWorkbookId, lockVersion: artifact.keptWorkbookLock } : { id: artifact.keptNotebookId, lockVersion: artifact.keptNotebookLock };
  const into = !input.asNew && earlier.id !== null && earlier.lockVersion !== null ? { id: earlier.id, lockVersion: earlier.lockVersion } : undefined;
  let written: { id: string; lockVersion: number };
  try {
    written = input.as === 'report'
      ? await deps.services.call(writeAskReport, { body: { ...(into === undefined ? {} : { report: into }), name, document: reportDocumentOf(view, bound) } }, options)
      : input.as === 'workbook'
        ? await deps.services.call(writeAskWorkbook, { body: { ...(into === undefined ? {} : { workbook: into }), name, items: workbookItemsOf(view, bound) } }, options)
        : await deps.services.call(writeAskNotebook, { body: { ...(into === undefined ? {} : { notebook: into }), name, cells: notebookCellsOf(view, bound) } }, options);
  } catch (error) {
    if (into !== undefined && isAppError(error) && STALE.has(error.code)) throw keptChanged(input.as);
    throw error;
  }
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const a = await owned(db, me, artifactId, true);
    const saved = (await askArtifactRepo.update(db, a.id, {
      ...(input.as === 'report' ? { keptReportId: written.id, keptReportLock: written.lockVersion }
        : input.as === 'workbook' ? { keptWorkbookId: written.id, keptWorkbookLock: written.lockVersion } : { keptNotebookId: written.id, keptNotebookLock: written.lockVersion }),
      lockVersion: a.lockVersion + 1,
    }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_artifact_kept', { type: 'ask_thread', id: a.threadId }, {
      artifact_id: a.id, version: a.currentVersion, kind: input.as, kept_id: written.id, again: into !== undefined,
    });
    return { artifact: await viewOf(deps, db, me, saved), kept: { kind: input.as, id: written.id } };
  });
}

// ----------------------------------------------------------------------------- D419: changed by asking

/** What is open beside the conversation, as compile is told it: its blocks, each answer by its plan. References only. */
export function openThingOf(outline: ArtifactOutline): OpenThingInput {
  return {
    blocks: outline.blocks.map((b) => (b.kind === 'answer' ? { id: b.id, kind: 'answer' as const, planId: b.manifestId } : { id: b.id, kind: b.style })),
  };
}

/** The open artifact a question is asked about: its owner's, in this thread, as it is shown now. */
export async function openFor(deps: AskDeps, db: Queryable, me: Member, threadId: string, artifactId: string) {
  const a = await owned(db, me, artifactId, false);
  if (a.threadId !== threadId) throw notFound();
  const current = await askArtifactVersionRepo.findByArtifactIdAndVersion(db, { organisationId: me.organisationId, artifactId: a.id, version: a.currentVersion });
  if (current === undefined) throw new AppError('integrity', 'an artifact without its shown version', { code: 'ask.artifact_version_missing' });
  return { artifact: a, current, outline: artifactOutline.parse(current.outline) };
}
export type OpenArtifact = Awaited<ReturnType<typeof openFor>>;

const SHOWN: Readonly<Record<EditOp extends infer O ? O extends { op: 'show'; as: infer A } ? A & string : never : never, { archetype: ArtifactBlock extends infer B ? B extends { kind: 'answer'; archetype: infer T } ? T : never : never; representation: 'view' | 'data' | 'prose' }>> = {
  table: { archetype: null, representation: 'data' }, chart: { archetype: null, representation: 'view' }, summary: { archetype: null, representation: 'prose' },
  ranking: { archetype: 'ranking', representation: 'view' }, series: { archetype: 'series', representation: 'view' },
  distribution: { archetype: 'distribution', representation: 'view' }, composition: { archetype: 'composition', representation: 'view' },
  comparison: { archetype: 'comparison', representation: 'view' },
};

/**
 * An edit's operations applied in order to the version shown: each names blocks by id (compile checked them), new words
 * get ids of their own, and nothing ever leaves it empty. Pure.
 */
export function applyOps(outline: ArtifactOutline, texts: ArtifactTexts, ops: readonly EditOp[]): { outline: ArtifactOutline; texts: ArtifactTexts } {
  let blocks = [...outline.blocks];
  const words: Record<string, string> = { ...texts.blocks };
  let title = texts.title;
  // Words added after the same block keep the order they were given in.
  const lastAfter = new Map<string, string>();
  const fresh = (prefix: string) => {
    for (let n = 1; ; n++) if (!blocks.some((b) => b.id === `${prefix}-${n}`)) return `${prefix}-${n}`;
  };
  for (const op of ops) {
    switch (op.op) {
      case 'show':
        blocks = blocks.map((b) => (b.id === op.block && b.kind === 'answer' ? { ...b, ...SHOWN[op.as] } : b));
        break;
      case 'rename':
        title = op.title.trim().slice(0, 200) || title;
        break;
      case 'add': {
        const id = fresh(op.style);
        const anchor = op.after === undefined ? undefined : lastAfter.get(op.after) ?? op.after;
        const at = anchor === undefined ? blocks.length : blocks.findIndex((b) => b.id === anchor) + 1;
        blocks.splice(at <= 0 ? blocks.length : at, 0, { id, kind: 'text', style: op.style });
        words[id] = op.text.slice(0, 20_000);
        if (op.after !== undefined) lastAfter.set(op.after, id);
        break;
      }
      case 'reword':
        if (blocks.some((b) => b.id === op.block && b.kind === 'text')) words[op.block] = op.text.slice(0, 20_000);
        break;
      case 'remove':
        if (blocks.length > 1) {
          blocks = blocks.filter((b) => b.id !== op.block);
          delete words[op.block];
        }
        break;
      case 'move': {
        const block = blocks.find((b) => b.id === op.block);
        if (block === undefined || op.before === op.block) break;
        blocks = blocks.filter((b) => b.id !== op.block);
        const at = op.before === undefined ? blocks.length : blocks.findIndex((b) => b.id === op.before);
        blocks.splice(at < 0 ? blocks.length : at, 0, block);
        break;
      }
    }
  }
  return { outline: { schemaVersion: '1', blocks: blocks.slice(0, MAX_ARTIFACT_BLOCKS) }, texts: { title, blocks: Object.fromEntries(Object.entries(words).filter(([id]) => blocks.some((b) => b.id === id))) } };
}

/** What an edit did, in Silo's words for the conversation: the kinds of change, never the words written. */
export function describeOps(ops: readonly EditOp[]): string {
  const count = (op: EditOp['op'], style?: 'heading' | 'paragraph') => ops.filter((o) => o.op === op && (style === undefined || (o.op === 'add' && o.style === style))).length;
  const n = (k: number, one: string, many: string) => (k === 1 ? `a ${one}` : `${k} ${many}`);
  const shown = ops.filter((o): o is Extract<EditOp, { op: 'show' }> => o.op === 'show');
  const parts = [
    ...shown.map((o) => `shown as ${o.as === 'summary' ? 'a summary' : o.as === 'table' ? 'a table' : o.as === 'chart' ? 'a chart' : `a ${o.as}`}`),
    ...(count('rename') > 0 ? ['renamed'] : []),
    ...(count('add', 'heading') > 0 ? [`${n(count('add', 'heading'), 'heading', 'headings')} added`] : []),
    ...(count('add', 'paragraph') > 0 ? [`${n(count('add', 'paragraph'), 'paragraph', 'paragraphs')} added`] : []),
    ...(count('reword') > 0 ? [`${n(count('reword'), 'block', 'blocks')} reworded`] : []),
    ...(count('remove') > 0 ? [`${n(count('remove'), 'block', 'blocks')} removed`] : []),
    ...(count('move') > 0 ? [`${n(count('move'), 'block', 'blocks')} moved`] : []),
  ];
  const said = parts.join('; ');
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

/** A version Ask makes, its words sealed before the turn's transaction (sealing is a call to the credential service). */
export interface PreparedChange { versionId: string; from: number; outline?: ArtifactOutline | undefined; texts: Buffer | null }

/** An edit's version, prepared: the shown version's words opened, the operations applied, the new words sealed. */
export async function prepareEdit(deps: AskDeps, me: Member, open: OpenArtifact, ops: readonly EditOp[]): Promise<PreparedChange> {
  const [opened] = await deps.vault.openTexts(me.organisationId, [{ versionId: open.current.id, sealed: open.current.texts }]);
  const texts = opened === null || opened === undefined ? { title: 'What Ask made', blocks: {} } : artifactTexts.parse(JSON.parse(opened));
  // Words no longer kept (purged) are kept as empty: the blocks stay, saying their words are gone.
  for (const b of open.outline.blocks) if (b.kind === 'text' && !(b.id in texts.blocks)) texts.blocks[b.id] = '';
  const applied = applyOps(open.outline, texts, ops);
  const versionId = uuidv7();
  return { versionId, from: open.artifact.currentVersion, outline: applied.outline, texts: await sealed(deps, me, versionId, applied.texts) };
}

/** A replacing answer's version, prepared: the shown version's words carried over, sealed for the new version. */
export async function prepareReplace(deps: AskDeps, me: Member, open: OpenArtifact): Promise<PreparedChange> {
  const [opened] = await deps.vault.openTexts(me.organisationId, [{ versionId: open.current.id, sealed: open.current.texts }]);
  const versionId = uuidv7();
  const texts = opened === null || opened === undefined ? null : await deps.vault.sealTexts({ organisationId: me.organisationId, versionId, texts: opened });
  return { versionId, from: open.artifact.currentVersion, texts };
}

/** The outline with one answer replaced by a new turn's: shown as before, unless the new answer's shape no longer fits its picture. */
export function replaced(outline: ArtifactOutline, blockId: string, sequence: number, manifestId: string): ArtifactOutline {
  // Its columns and sort were the old answer's: the new one is shown whole, as it comes.
  return { ...outline, blocks: outline.blocks.map((b) => (b.id === blockId && b.kind === 'answer' ? { ...b, sequence, manifestId, archetype: null, columns: null, sort: null } : b)) };
}

/** Recorded with the turn that asked for it: a version made by Ask from the one it was asked about, shown. */
export async function appendAsked(deps: AskDeps, db: Queryable, me: Member, correlationId: string, artifactId: string, prepared: PreparedChange & { outline: ArtifactOutline }, sequence: number): Promise<{ artifactId: string; version: number }> {
  const a = await owned(db, me, artifactId, true);
  if (a.lastVersion >= MAX_ARTIFACT_VERSIONS) {
    throw new AppError('bounds', `it has ${MAX_ARTIFACT_VERSIONS} versions, the most allowed: keep it as a report`, { code: 'ask.artifact_versions_limit' });
  }
  const version = a.lastVersion + 1;
  await askArtifactVersionRepo.insert(db, {
    id: prepared.versionId, organisationId: me.organisationId, artifactId: a.id, version, parentVersion: Math.min(prepared.from, a.lastVersion),
    madeBy: 'ask', turnSequence: sequence, change: 'asked', outline: prepared.outline as never,
    texts: prepared.texts, textsPurgedAt: prepared.texts === null ? new Date().toISOString() : null,
  });
  await askArtifactRepo.update(db, a.id, { currentVersion: version, lastVersion: version, lockVersion: a.lockVersion + 1 });
  await recordEvent(db, me, correlationId, 'ask_artifact_edited', { type: 'ask_thread', id: a.threadId }, {
    artifact_id: a.id, version, change: 'asked', blocks: prepared.outline.blocks.length, sequence,
  });
  return { artifactId: a.id, version };
}

/** What Ask made or changed at each turn of a thread: the turn's sequence to the artifact and the version. */
export async function madeAt(db: Queryable, threadId: string): Promise<Map<number, { artifactId: string; version: number; change: 'made' | 'asked' }>> {
  const rows = await askArtifactVersionRepo.listAskedForThread(db, threadId);
  return new Map(rows.map((r) => [r.turnSequence, { artifactId: r.artifactId, version: r.version, change: r.change === 'made' ? 'made' as const : 'asked' as const }]));
}

// ----------------------------------------------------------------------------- D422: replays kept as videos

/** What an answer of the artifact reads, as the caller now: the export's inputs (types and connections) and its run. */
async function replayInputs(deps: AskDeps, ctx: Context, artifactId: string, blockId: string, keeping = 'a replay') {
  const me = member(ctx);
  const view = await read(deps, ctx, artifactId);
  const block = view.blocks.find((b) => b.id === blockId);
  if (block === undefined || block.kind !== 'answer') throw new AppError('not_found', 'no such answer in it', { code: 'ask.artifact_block_not_found' });
  const turn = await inTransaction(deps.databases.pool('control'), me.request, (db) => askTurnRepo.findBySequence(db, view.threadId, block.sequence), { readOnly: true });
  if (turn === undefined) throw new AppError('not_found', 'its answer is no longer on the thread', { code: 'ask.turn_not_found' });
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const ran = await deps.services.call(runCompiledPlan, { params: { planId: block.manifestId }, body: { trigger: 'saved_view_run', bindingId: turn.id } }, options);
  if (ran.outcome === 'refusal') throw new AppError('forbidden', `its answer could not be read for you: ${ran.refusal.reason}`, { code: 'ask.replay_refused' });
  const plan = await deps.services.call(getCompiledPlan, { params: { planId: block.manifestId } }, options).catch(() => undefined);
  const inputs = new Map<string, { node: { kind: 'object_type_version' | 'connection'; refId: string; version: string }; relation: 'exported_from' }>();
  const connections = new Set<string>();
  for (const column of ran.result.lineage) {
    const typeId = plan?.plan.nodes[column.node]?.objectTypeId;
    if (typeId !== undefined) inputs.set(`t${column.objectTypeVersionId}`, { node: { kind: 'object_type_version', refId: typeId, version: column.objectTypeVersionId }, relation: 'exported_from' });
    for (const s of column.sources) {
      inputs.set(`c${s.connectionId}${s.connectorVersion}`, { node: { kind: 'connection', refId: s.connectionId, version: s.connectorVersion }, relation: 'exported_from' });
      connections.add(s.connectionId);
    }
  }
  if (inputs.size === 0) throw new AppError('validation', `its answer read nothing to keep ${keeping} of`, { code: 'ask.replay_empty' });
  return { view, block, result: ran.result, inputs: [...inputs.values()], connections: [...connections], runReference: ran.result.queryId };
}

export async function replayMarkings(deps: AskDeps, ctx: Context, artifactId: string, blockId: string) {
  const { inputs } = await replayInputs(deps, ctx, artifactId, blockId);
  return deps.services.call(previewExportMarkings, { body: { inputs } }, { request: ctx.request, correlationId: ctx.correlationId });
}

export async function keepReplay(deps: AskDeps, ctx: Context, artifactId: string, input: { blockId: string; content: string; printedMarkingIds: string[] }) {
  const me = member(ctx);
  const { view, inputs, connections, runReference } = await replayInputs(deps, ctx, artifactId, input.blockId);
  const name = `${(view.title ?? 'What Ask made').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 180) || 'Replay'}, replay.webm`;
  const file = await deps.services.call(createExport, {
    body: {
      name, contentType: 'video/webm', content: input.content, source: { kind: 'ask_artifact', artifactId: view.id }, runReference,
      inputs, printedMarkingIds: input.printedMarkingIds, fieldPolicies: [], connectionIds: connections,
    },
  }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `ask.replay.${artifactId}.${ctx.idempotencyKey ?? uuidv7()}` });
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, 'ask_artifact_replay_kept', { type: 'ask_thread', id: view.threadId }, {
    artifact_id: view.id, file_id: file.id, bytes: Buffer.from(input.content, 'base64').length, markings: input.printedMarkingIds.length,
  }));
  return { file };
}

// ----------------------------------------------------------------------------- ENG-861: pictures of an answer's chart

const NOT_DRAWN = 'This answer is a table, not a chart.';
const fileName = (title: string | null) => (title ?? 'What Ask made').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/[.\s]+$/, '').trim().slice(0, 180) || 'Chart';

/**
 * An answer of the artifact drawn as its chart and framed as a picture, read as the caller now (structure.service.ts chooses
 * the chart as the web client does): its markings at head and foot, its name, when it was read and from which systems.
 */
async function picture(deps: AskDeps, ctx: Context, artifactId: string, blockId: string) {
  const got = await replayInputs(deps, ctx, artifactId, blockId, 'a picture');
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const [manifest, { markings }] = await Promise.all([
    deps.services.call(getManifest, { query: {} }, options).catch(() => undefined),
    deps.services.call(previewExportMarkings, { body: { inputs: got.inputs } }, options),
  ]);
  const block = got.block as Extract<typeof got.block, { kind: 'answer' }>;
  // As the answer's Visual draws it: a list with nothing else to draw, counted by the column that groups it.
  const drawing = drawingOf(got.result, block.archetype, manifest === undefined ? {} : namesOf(manifest), { counted: true });
  if (drawing === undefined) return { ...got, markings, drawn: undefined };
  const sources = await deps.services.call(listConnections, { query: { limit: 500 } }, options)
    .then((r) => r.connections.filter((c) => got.connections.includes(c.id)).map((c) => c.name)).catch(() => []);
  const drawn = pictureSvg(drawing, { name: got.view.title ?? 'What Ask made', markings: markings.map((m) => m.name), computedAt: got.result.computedAt, sources });
  return { ...got, markings, drawn };
}

export async function drawPicture(deps: AskDeps, ctx: Context, artifactId: string, blockId: string) {
  const p = await picture(deps, ctx, artifactId, blockId);
  if (p.drawn === undefined) return { outcome: 'not_drawn' as const, reason: NOT_DRAWN };
  return { outcome: 'drawn' as const, svg: p.drawn.svg, width: p.drawn.width, height: p.drawn.height, markings: p.markings.map((m) => ({ id: m.id, name: m.name })) };
}

export async function keepPicture(deps: AskDeps, ctx: Context, artifactId: string,
  input: { blockId: string; format: 'svg' | 'png'; content?: string | undefined; printedMarkingIds?: string[] | undefined }) {
  const me = member(ctx);
  const p = await picture(deps, ctx, artifactId, input.blockId);
  if (p.drawn === undefined) throw new AppError('validation', NOT_DRAWN, { code: 'ask.picture_not_drawn' });
  let content: string;
  let printed: string[];
  if (input.format === 'svg') {
    content = Buffer.from(p.drawn.svg, 'utf8').toString('base64');
    printed = p.markings.map((m) => m.id);
  } else {
    // The browser's drawing of the picture, at up to four times its size: a PNG, nothing else.
    const size = rasterSize(Buffer.from(input.content!, 'base64'));
    if (size?.format !== 'png' || size.width > p.drawn.width * 4 + 8 || size.height > p.drawn.height * 4 + 8) {
      throw new AppError('validation', "that isn't a PNG of this picture", { code: 'ask.picture_invalid' });
    }
    content = input.content!;
    printed = input.printedMarkingIds!;
  }
  // createExport refuses a picture whose printed markings are not the answer's now (a marking changed: draw it again).
  const file = await deps.services.call(createExport, {
    body: {
      name: `${fileName(p.view.title)}.${input.format}`, contentType: input.format === 'svg' ? 'image/svg+xml' : 'image/png', content,
      source: { kind: 'ask_artifact', artifactId: p.view.id }, runReference: p.runReference, inputs: p.inputs, printedMarkingIds: printed,
      fieldPolicies: [], connectionIds: p.connections,
    },
  }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `ask.picture.${artifactId}.${ctx.idempotencyKey ?? uuidv7()}` });
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, 'ask_artifact_picture_kept', { type: 'ask_thread', id: p.view.threadId }, {
    artifact_id: p.view.id, file_id: file.id, format: input.format, markings: printed.length,
  }));
  return { file };
}
