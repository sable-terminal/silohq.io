// catalogue's endpoints: parsed input to the catalogue service and back.

import type {
  browseCatalogue, getConnectorShare, getConnectorSharing, installCatalogueRelease, installConceptTemplates, installSchemaPacks, setConnectorSharing, shareConnector, withdrawConnectorShare,
} from '../../contracts/catalogue/catalogue.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { Catalogue } from '../../services/catalogue/catalogue.service.ts';

export function catalogueController(catalogue: Catalogue) {
  return {
    browse: {
      handle: async ({ query }, ctx) => ({ connectors: await catalogue.browse(ctx, query) }),
    } satisfies RouteHandlers<typeof browseCatalogue>,
    install: {
      handle: ({ body }) => catalogue.install(body.release, body.signature, body.keyId),
    } satisfies RouteHandlers<typeof installCatalogueRelease>,
    installTemplates: {
      handle: ({ body }, ctx) => catalogue.installConceptTemplates(body.set, body.signatures, ctx.correlationId),
    } satisfies RouteHandlers<typeof installConceptTemplates>,
    installPacks: {
      handle: ({ body }) => catalogue.installSchemaPacks(body.set, body.signatures),
    } satisfies RouteHandlers<typeof installSchemaPacks>,
    // D406: connectors organisations build, shared with a commercial cell's catalogue.
    share: { handle: ({ body }, ctx) => catalogue.share(ctx, body.connectorId) } satisfies RouteHandlers<typeof shareConnector>,
    shareOf: { handle: ({ params }, ctx) => catalogue.shareOf(ctx, params.connectorId) } satisfies RouteHandlers<typeof getConnectorShare>,
    withdrawShare: { handle: ({ params }, ctx) => catalogue.withdrawShare(ctx, params.connectorId) } satisfies RouteHandlers<typeof withdrawConnectorShare>,
    sharing: { handle: (_input, ctx) => catalogue.sharing(ctx) } satisfies RouteHandlers<typeof getConnectorSharing>,
    setSharing: { handle: ({ body }, ctx) => catalogue.setSharing(ctx, body.enabled) } satisfies RouteHandlers<typeof setConnectorSharing>,
  };
}
