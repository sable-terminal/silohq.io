// Each person's own model (docs/siloPersonalModel.doc.md; 4 Dec 2026): their own names, and administrators' reads.

import type { readMemberModel, readMyModel, removeMyName, setMyName } from '../../contracts/compile/personalModel.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { CompileDeps } from '../../services/compile/compile.service.ts';
import { readMemberModelNow, readMyModelNow, removeMyNameNow, setMyNameNow } from '../../services/compile/personalModel.service.ts';

export function personalModelController(deps: CompileDeps): {
  readMyModel: RouteHandlers<typeof readMyModel>;
  setMyName: RouteHandlers<typeof setMyName>;
  removeMyName: RouteHandlers<typeof removeMyName>;
  readMemberModel: RouteHandlers<typeof readMemberModel>;
} {
  return {
    readMyModel: { handle: (_input, ctx) => readMyModelNow(deps, ctx) },
    setMyName: { handle: ({ body }, ctx) => setMyNameNow(deps, ctx, body) },
    removeMyName: { handle: ({ params }, ctx) => removeMyNameNow(deps, ctx, params.nameId) },
    readMemberModel: { handle: ({ params }, ctx) => readMemberModelNow(deps, ctx, params.membershipId) },
  };
}
