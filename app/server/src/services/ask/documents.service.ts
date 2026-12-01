// Ask's document context (D313): the asker's own files whose text speaks to the question, found
// by Files under the asker's access (their own, shared to download, or an item of a media set
// they see; every marking held), at least half the question's words with common ones dropped.
// Shown below the answer, cited by file and page, never mixed into figures and never sent to a
// model. Nothing leaves the cell, so unlike web context it needs no policy; a Files that cannot
// be reached is stated as unavailable, and the answer stands either way.

import { searchFileText, type FileTextHit } from '../../contracts/files/fileText.contract.ts';
import type { TurnView } from '../../contracts/ask/thread.contract.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import type { RequestContext } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { isAppError } from '../../utils/errors.util.ts';

/** Files of the asker's that speak to a question. */
export interface DocumentSearch {
  search(question: string, call: { request: RequestContext; correlationId: string }): Promise<FileTextHit[]>;
}

/** Documents cited beside one answer, at most. */
export const DOCUMENTS_PER_TURN = 5;

/** Through Files, as the asker. */
export function filesDocuments(services: ServiceClient): DocumentSearch {
  return {
    async search(question, call) {
      const out = await services.call(searchFileText, { query: { q: question.slice(0, 500), match: 'most', limit: DOCUMENTS_PER_TURN } }, { ...call, timeoutMs: 15_000 });
      return out.results;
    },
  };
}

export type DocumentContext = NonNullable<TurnView['documentContext']>;

/** The context for a turn: null where there is no search or nothing speaks to the question. */
export async function documentContextFor(deps: { documents?: DocumentSearch | undefined; logger: Logger }, question: string,
  call: { request: RequestContext; correlationId: string }): Promise<DocumentContext | null> {
  if (deps.documents === undefined) return null;
  try {
    const hits = await deps.documents.search(question, call);
    if (hits.length === 0) return null;
    return {
      status: 'ok',
      results: hits.map((h) => ({
        fileId: h.fileId, name: h.name, mediaSetId: h.mediaSetId, mediaItemId: h.mediaItemId, method: h.method,
        where: [...new Set(h.passages.map((p) => p.label))], passages: h.passages,
      })),
    };
  } catch (error) {
    // Siloes switched off: there are no documents to search, which is not a failure to say (the UI walkthrough:
    // every answer said "Your documents could not be searched just now" in an organisation that had none).
    if (isAppError(error) && error.code === 'siloes.disabled') return null;
    deps.logger.warn('documents could not be searched for an answer', { event: 'ask.documents_unavailable', ...(isAppError(error) ? { errorCode: error.code } : {}) });
    return { status: 'unavailable', results: [] };
  }
}

/** As the turn keeps it: references only, never a passage. */
export const keptDocuments = (c: DocumentContext): DocumentContext => ({ status: c.status, results: c.results.map((r) => ({ ...r, passages: [] })) });
