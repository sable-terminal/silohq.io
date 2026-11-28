// Clause libraries and clause findings explained (D314): thin, over services/recognition/clauseLibrary.service.ts and clauses.service.ts.

import type * as c from '../../contracts/recognition/clauseLibrary.contract.ts';
import type { explainClauseFinding } from '../../contracts/recognition/finding.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import * as libraries from '../../services/recognition/clauseLibrary.service.ts';
import { explainClauses } from '../../services/recognition/clauses.service.ts';
import type { RecognitionDeps } from '../../services/recognition/deps.service.ts';

export function clausesController(deps: RecognitionDeps): {
  listClauseLibraries: RouteHandlers<typeof c.listClauseLibraries>;
  getClauseLibrary: RouteHandlers<typeof c.getClauseLibrary>;
  createClauseLibrary: RouteHandlers<typeof c.createClauseLibrary>;
  saveClauseLibrary: RouteHandlers<typeof c.saveClauseLibrary>;
  archiveClauseLibrary: RouteHandlers<typeof c.archiveClauseLibrary>;
  explainClauseFinding: RouteHandlers<typeof explainClauseFinding>;
} {
  return {
    listClauseLibraries: { handle: (input, ctx) => libraries.listClauseLibraries(deps, ctx, input.query.archived === 'true') },
    getClauseLibrary: { handle: (input, ctx) => libraries.getClauseLibrary(deps, ctx, input.params.libraryId) },
    createClauseLibrary: { handle: (input, ctx) => libraries.createClauseLibrary(deps, ctx, input.body) },
    saveClauseLibrary: { handle: (input, ctx) => libraries.saveClauseLibrary(deps, ctx, input.params.libraryId, input.body) },
    archiveClauseLibrary: { handle: (input, ctx) => libraries.archiveClauseLibrary(deps, ctx, input.params.libraryId) },
    explainClauseFinding: { handle: (input, ctx) => explainClauses(deps, ctx, input.params.findingId) },
  };
}
