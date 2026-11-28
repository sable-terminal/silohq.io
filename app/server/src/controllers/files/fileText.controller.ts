// Files by their text (D313): thin, over services/files/fileText.service.ts.

import type * as c from '../../contracts/files/fileText.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { FilesDeps } from '../../services/files/deps.service.ts';
import { getFileText, getMediaItemText, searchFileText } from '../../services/files/fileText.service.ts';

export function fileTextController(deps: FilesDeps): {
  searchFileText: RouteHandlers<typeof c.searchFileText>;
  getFileText: RouteHandlers<typeof c.getFileText>;
  getMediaItemText: RouteHandlers<typeof c.getMediaItemText>;
} {
  return {
    searchFileText: { handle: (input, ctx) => searchFileText(deps, ctx, input.query) },
    getFileText: { handle: (input, ctx) => getFileText(deps, ctx, input.params.fileId, input.query) },
    getMediaItemText: { handle: (input, ctx) => getMediaItemText(deps, ctx, input.params.mediaSetId, input.params.itemId, input.query) },
  };
}
