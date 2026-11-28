// Clause libraries (D314): the standard clauses of one kind of document (a supply agreement, a
// non-disclosure agreement), in the organisation's own wording, which clause comparison aligns a
// contract's clauses to. Written by recognition.configure; saved whole, against the version read,
// so a run's finding names the version it compared against.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;
export const MAX_STANDARD_CLAUSES = 500;

export const standardClause = z.strictObject({
  /** What findings name: lower case, digits and underscores, unique in the library. */
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'a key is lower case letters, digits and underscores, starting with a letter'),
  title: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(50_000),
  /** A contract without it is raised; an optional clause missing is not. */
  required: z.boolean().default(true),
});

export const clauseLibraryView = z.object({
  id: z.uuid(),
  name: z.string(),
  documentKind: z.string(),
  description: z.string(),
  clauses: z.array(standardClause),
  createdBy: z.uuid(),
  lockVersion: z.int().min(1),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ClauseLibraryView = z.infer<typeof clauseLibraryView>;

const body = z.strictObject({
  name: z.string().trim().min(1).max(200),
  documentKind: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2_000).default(''),
  clauses: z.array(standardClause).min(1).max(MAX_STANDARD_CLAUSES)
    .refine((cs) => new Set(cs.map((c) => c.key)).size === cs.length, 'each clause has its own key'),
});
const byLibrary = z.strictObject({ libraryId: z.uuid() });

export const listClauseLibraries = defineContract({
  service: 'recognition', name: 'listClauseLibraries', method: 'GET', path: '/v1/recognition/clause-libraries', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ archived: z.enum(['true', 'false']).default('false') }),
  response: z.object({ libraries: z.array(clauseLibraryView) }),
});

export const getClauseLibrary = defineContract({
  service: 'recognition', name: 'getClauseLibrary', method: 'GET', path: '/v1/recognition/clause-libraries/:libraryId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byLibrary, response: clauseLibraryView,
});

export const createClauseLibrary = defineContract({
  service: 'recognition', name: 'createClauseLibrary', method: 'POST', path: '/v1/recognition/clause-libraries', callers: CALLERS,
  // Not keyed (recognition keeps no idempotency store, as lenses): a retry finds the name taken, never a second library.
  context: 'organisation', idempotency: 'none', body, response: clauseLibraryView, status: 201,
});

/** Saved whole: its clauses replaced, against the version read. */
export const saveClauseLibrary = defineContract({
  service: 'recognition', name: 'saveClauseLibrary', method: 'PUT', path: '/v1/recognition/clause-libraries/:libraryId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byLibrary, body: body.extend({ lockVersion: z.int().min(1) }), response: clauseLibraryView,
});

export const archiveClauseLibrary = defineContract({
  service: 'recognition', name: 'archiveClauseLibrary', method: 'POST', path: '/v1/recognition/clause-libraries/:libraryId/archive', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byLibrary, response: clauseLibraryView,
});
