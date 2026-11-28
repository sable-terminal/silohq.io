// Clause libraries (D314): the standard clauses of a kind of document, the organisation's own
// wording, which clause comparison aligns contracts to. recognition.configure writes them (they
// change what every later run raises); saved whole against the version read, so a finding names
// the version it compared against and a lost update is refused.

import type { ClauseLibraryView } from '../../contracts/recognition/clauseLibrary.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { ClauseLibrary } from '../../models/recognition/index.model.ts';
import { clauseLibraryRepo, clauseStandardRepo } from '../../repos/recognition/index.repo.ts';
import { AppError, fromDatabaseError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { demand, member, recordEvent, type Context, type RecognitionDeps } from './deps.service.ts';

type Body = { name: string; documentKind: string; description: string; clauses: { key: string; title: string; text: string; required: boolean }[] };

export const libraryNotFound = (): AppError => new AppError('not_found', 'no such clause library', { code: 'recognition.clause_library_not_found' });

async function viewsOf(db: Queryable, rows: ClauseLibrary[]): Promise<ClauseLibraryView[]> {
  const standards = await clauseStandardRepo.listForLibraries(db, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id, name: r.name, documentKind: r.documentKind, description: r.description, createdBy: r.createdBy, lockVersion: r.lockVersion,
    archivedAt: r.archivedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
    clauses: standards.filter((s) => s.libraryId === r.id).map((s) => ({ key: s.key, title: s.title, text: s.body, required: s.required })),
  }));
}

/** A library as a run or an explanation reads it: anyone the detector runs for. */
export async function readLibrary(db: Queryable, libraryId: string): Promise<ClauseLibraryView | undefined> {
  const row = await clauseLibraryRepo.findById(db, libraryId);
  return row === undefined ? undefined : (await viewsOf(db, [row]))[0];
}

const duplicate = (error: unknown): never => {
  const known = fromDatabaseError(error);
  if (known.category === 'conflict') throw new AppError('conflict', 'a clause library of that name exists', { code: 'recognition.clause_library_name_taken' });
  throw error;
};

export async function listClauseLibraries(deps: RecognitionDeps, ctx: Context, archived: boolean): Promise<{ libraries: ClauseLibraryView[] }> {
  const who = member(ctx);
  await demand(deps, ctx, 'recognition.configure');
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => ({ libraries: await viewsOf(db, await clauseLibraryRepo.list(db, archived)) }), { readOnly: true });
}

export async function getClauseLibrary(deps: RecognitionDeps, ctx: Context, libraryId: string): Promise<ClauseLibraryView> {
  const who = member(ctx);
  await demand(deps, ctx, 'recognition.configure');
  const view = await inTransaction(deps.databases.pool('control'), who.request, (db) => readLibrary(db, libraryId), { readOnly: true });
  if (view === undefined) throw libraryNotFound();
  return view;
}

export async function createClauseLibrary(deps: RecognitionDeps, ctx: Context, body: Body): Promise<ClauseLibraryView> {
  const who = member(ctx);
  await demand(deps, ctx, 'recognition.configure');
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const row = await clauseLibraryRepo.insert(db, {
      id: uuidv7(), organisationId: who.organisationId, name: body.name, documentKind: body.documentKind, description: body.description, createdBy: who.membershipId,
    }).catch(duplicate);
    await clauseStandardRepo.replace(db, who.organisationId, row.id, body.clauses);
    await recordEvent(db, who, ctx.correlationId, { event: 'clause_library_created', resource: { type: 'clause_library', id: row.id }, detail: { clauses: body.clauses.length } });
    return (await viewsOf(db, [row]))[0]!;
  });
}

export async function saveClauseLibrary(deps: RecognitionDeps, ctx: Context, libraryId: string, body: Body & { lockVersion: number }): Promise<ClauseLibraryView> {
  const who = member(ctx);
  await demand(deps, ctx, 'recognition.configure');
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const row = await clauseLibraryRepo.findForUpdate(db, libraryId);
    if (row === undefined) throw libraryNotFound();
    if (row.archivedAt !== null) throw new AppError('conflict', 'the clause library is archived', { code: 'recognition.clause_library_archived' });
    if (row.lockVersion !== body.lockVersion) throw new AppError('conflict', 'the clause library changed since you read it', { code: 'recognition.clause_library_stale' });
    const saved = await clauseLibraryRepo.update(db, libraryId, {
      name: body.name, documentKind: body.documentKind, description: body.description, lockVersion: row.lockVersion + 1,
    }).catch(duplicate);
    await clauseStandardRepo.replace(db, who.organisationId, libraryId, body.clauses);
    await recordEvent(db, who, ctx.correlationId, {
      event: 'clause_library_saved', resource: { type: 'clause_library', id: libraryId }, detail: { clauses: body.clauses.length, version: saved!.lockVersion },
    });
    return (await viewsOf(db, [saved!]))[0]!;
  });
}

export async function archiveClauseLibrary(deps: RecognitionDeps, ctx: Context, libraryId: string): Promise<ClauseLibraryView> {
  const who = member(ctx);
  await demand(deps, ctx, 'recognition.configure');
  return inTransaction(deps.databases.pool('control'), who.request, async (db) => {
    const row = await clauseLibraryRepo.findForUpdate(db, libraryId);
    if (row === undefined) throw libraryNotFound();
    if (row.archivedAt !== null) return (await viewsOf(db, [row]))[0]!;
    const saved = await clauseLibraryRepo.update(db, libraryId, { archivedAt: new Date().toISOString() });
    await recordEvent(db, who, ctx.correlationId, { event: 'clause_library_archived', resource: { type: 'clause_library', id: libraryId } });
    return (await viewsOf(db, [saved!]))[0]!;
  });
}
