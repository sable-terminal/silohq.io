// What Ask makes (D418): each answer opened beside the conversation as a thing of its own, a table, a chart or a
// document, edited by its owner (and from D419 by asking), each edit a new version and none lost. Undo and redo move
// which version is shown; an edit appends after the newest. Kept, it becomes a Studio report.
//
// It keeps Ask's rule (36.8): a version's outline holds references only (each answer's turn and plan, and how it is
// shown); its words (title, headings, paragraphs) are record values, sealed bound to the version's row and opened for
// its owner alone. An answer block names a turn of the same thread, answered with the plan it names: a person cannot
// place another plan or another's values in what they edit. Like its thread, it is private to its owner.

import { ARTIFACT_CHANGES, artifactOutline, artifactTexts, MAX_ARTIFACT_VERSIONS, type ArtifactChange, type ArtifactOutline, type ArtifactTexts, type ArtifactView } from '../../contracts/ask/artifact.contract.ts';
import { copyPlanBinding } from '../../contracts/compile/compile.contract.ts';
import { writeAskReport, type ReportDocument } from '../../contracts/workspace/report.contract.ts';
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

/** The outline of what one answer makes: the answer, shown as its shape chooses. */
const answerOutline = (sequence: number, manifestId: string): ArtifactOutline =>
  ({ schemaVersion: '1', blocks: [{ id: `answer-${sequence}`, kind: 'answer', sequence, manifestId, archetype: null, representation: null }] });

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
export async function makeForTurn(db: Queryable, me: Member, correlationId: string, thread: AskThread, turn: AskTurn, prepared: PreparedArtifact): Promise<void> {
  if (turn.outcome !== 'answer' || turn.manifestId === null) return;
  await askArtifactRepo.insert(db, {
    id: prepared.artifactId, organisationId: me.organisationId, threadId: thread.id, ownerMembershipId: me.membershipId, madeAtSequence: turn.sequence,
  });
  await askArtifactVersionRepo.insert(db, {
    id: prepared.versionId, organisationId: me.organisationId, artifactId: prepared.artifactId, version: 1, parentVersion: null,
    madeBy: 'ask', turnSequence: turn.sequence, change: 'made', outline: answerOutline(turn.sequence, turn.manifestId) as never,
    texts: prepared.texts, textsPurgedAt: prepared.texts === null ? new Date().toISOString() : null,
  });
  await recordEvent(db, me, correlationId, 'ask_artifact_made', { type: 'ask_thread', id: thread.id }, { artifact_id: prepared.artifactId, sequence: turn.sequence });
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
    keptReportId: a.keptReportId, updatedAt: a.updatedAt, lockVersion: a.lockVersion,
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
          answers, texts: outline.success ? outline.data.blocks.length - answers : 0, keptReportId: a.keptReportId, updatedAt: a.updatedAt, lockVersion: a.lockVersion,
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
    throw new AppError('bounds', `it has ${MAX_ARTIFACT_VERSIONS} versions, the most one keeps: keep it as a report and go on there`, { code: 'ask.artifact_versions_limit' });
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

/** The report's blocks: its title a heading, then each block, every answer over a binding of the report's own. */
async function reportDocumentOf(deps: AskDeps, ctx: Context, view: ArtifactView): Promise<ReportDocument> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const blocks: ReportDocument['blocks'] = [{ id: 'title', kind: 'heading', text: (view.title ?? 'What Ask made').slice(0, 200), level: 1 }];
  const turns = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const sequences = [...new Set(view.blocks.flatMap((b) => (b.kind === 'answer' ? [b.sequence] : [])))];
    return new Map((await Promise.all(sequences.map((s) => askTurnRepo.findBySequence(db, view.threadId, s)))).flatMap((t) => (t === undefined ? [] : [[t.sequence, t] as const])));
  }, { readOnly: true });
  for (const b of view.blocks) {
    if (b.kind === 'text') {
      const text = b.text ?? '';
      if (b.style === 'heading') { if (text.trim() !== '') blocks.push({ id: b.id, kind: 'heading', text: text.trim().slice(0, 200), level: 2 }); }
      else blocks.push({ id: b.id, kind: 'text', text: text.slice(0, 10_000) });
      continue;
    }
    const turn = turns.get(b.sequence);
    if (turn === undefined) continue;
    // The turn's values under a binding of the report's own (a plan with none has no binding: nothing to copy).
    const bindingId = uuidv7();
    try {
      await deps.services.call(copyPlanBinding, { params: { bindingId: turn.id }, body: { toBindingId: bindingId } }, options);
    } catch (error) {
      if (!(isAppError(error) && error.category === 'not_found')) throw error;
    }
    blocks.push({ id: b.id, kind: 'answer', planId: b.manifestId, bindingId, archetype: b.archetype, representation: b.representation });
  }
  return { schemaVersion: '1', blocks: blocks.slice(0, 100) };
}

export async function keep(deps: AskDeps, ctx: Context, artifactId: string, input: { name?: string | undefined; asNew: boolean }): Promise<{ artifact: ArtifactView; reportId: string }> {
  const me = member(ctx);
  const view = await read(deps, ctx, artifactId);
  const artifact = await inTransaction(deps.databases.pool('control'), me.request, (db) => owned(db, me, artifactId, false), { readOnly: true });
  const name = (input.name ?? view.title ?? 'What Ask made').slice(0, 200);
  const document = await reportDocumentOf(deps, ctx, view);
  const into = !input.asNew && artifact.keptReportId !== null && artifact.keptReportLock !== null ? { id: artifact.keptReportId, lockVersion: artifact.keptReportLock } : undefined;
  let report;
  try {
    report = await deps.services.call(writeAskReport, { body: { ...(into === undefined ? {} : { report: into }), name, document } },
      { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `ask.keep.${artifactId}.${view.version}.${ctx.idempotencyKey ?? uuidv7()}` });
  } catch (error) {
    if (into !== undefined && isAppError(error) && (error.code === 'workspace.report_stale' || error.code === 'workspace.report_archived' || error.code === 'workspace.report_not_found')) {
      throw new AppError('conflict', 'the report it was kept as has been changed in Studio since: keep it as a new report, or edit the report there', { code: 'ask.artifact_report_changed' });
    }
    throw error;
  }
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const a = await owned(db, me, artifactId, true);
    const saved = (await askArtifactRepo.update(db, a.id, { keptReportId: report.id, keptReportLock: report.lockVersion, lockVersion: a.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, 'ask_artifact_kept', { type: 'ask_thread', id: a.threadId }, {
      artifact_id: a.id, version: a.currentVersion, report_id: report.id, again: into !== undefined,
    });
    return { artifact: await viewOf(deps, db, me, saved), reportId: report.id };
  });
}
