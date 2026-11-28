// Files' text (D313): thin, over services/siloes-import/fileText.service.ts.

import type * as c from '../../contracts/siloes/fileText.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { matchFileTexts, readFileText, readFileTextPassages, type TextDeps } from '../../services/siloes-import/fileText.service.ts';

export function fileTextController(deps: TextDeps): {
  matchFileTexts: RouteHandlers<typeof c.matchFileTexts>;
  readFileTextPassages: RouteHandlers<typeof c.readFileTextPassages>;
  readFileText: RouteHandlers<typeof c.readFileText>;
} {
  return {
    matchFileTexts: { handle: (input, ctx) => matchFileTexts(deps, ctx, input.body.query, input.body.match) },
    readFileTextPassages: { handle: (input, ctx) => readFileTextPassages(deps, ctx, input.body) },
    readFileText: { handle: (input, ctx) => readFileText(deps, ctx, input.params.siloFileId, input.query) },
  };
}
