// ENG-831: which system decides where a type's systems disagree, worked out from its objects as the person asking.

import type { suggestFieldAuthorities } from '../../contracts/recognition/authority.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { suggest } from '../../services/recognition/authorities.service.ts';
import type { RecognitionDeps } from '../../services/recognition/deps.service.ts';

export function authoritiesController(deps: RecognitionDeps): { suggestFieldAuthorities: RouteHandlers<typeof suggestFieldAuthorities> } {
  return {
    suggestFieldAuthorities: { handle: ({ body }, ctx) => suggest(deps, ctx, body.objectTypeId) },
  };
}
