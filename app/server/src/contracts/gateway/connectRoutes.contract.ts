// Connect in the product (spec 14.9, 15.6, 16.6): browsing the catalogue, building a
// private connector and its versions, creating a connection, and registering the
// organisation's own OAuth client.
//
// Each route's permission is the one the forwarded service starts from; the service then
// applies its finer rules (connector.edit for a later version, the owner's rights over a
// connection). Routes whose rule is "the owner, or a permission at the owning scope"
// (parameters, secrets, status moves, conformance runs, OAuth) are in
// connectionRoutes.contract.ts, where the service decides.

import { browseCatalogue, getConnectorShare, getConnectorSharing, setConnectorSharing, withdrawConnectorShare } from '../catalogue/catalogue.contract.ts';
import { createConnection as create, getPlanRoom as room, readConnectionTeam as team } from '../connect-registry/connection.contract.ts';
import { createConnector as build, createManifestVersion as version } from '../connect-registry/connector.contract.ts';
import { discoverOAuthProvider as discover, listOAuthClients as listClients, registerOAuthClient as register, revokeOAuthClient as revokeClient } from '../oauth/oauth.contract.ts';
import { definePublicRoute } from './publicRoute.contract.ts';

export const browseConnectorCatalogue = definePublicRoute({
  name: 'browseConnectorCatalogue', method: 'GET', path: '/connect/catalogue', session: 'complete',
  // The catalogue is what a connection is made from (spec 14.9): whoever may create one may browse it.
  permission: { permission: 'connection.create' },
  query: browseCatalogue.query,
  response: browseCatalogue.response,
  forwards: browseCatalogue,
  call: (input) => ({ query: input.query }),
  reply: (output) => output,
});

export const createConnector = definePublicRoute({
  name: 'createConnector', method: 'POST', path: '/connect/connectors', session: 'complete',
  permission: { permission: 'connector.build' },
  body: build.body,
  response: build.response,
  status: 201,
  forwards: build,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const createManifestVersion = definePublicRoute({
  name: 'createManifestVersion', method: 'POST', path: '/connect/connectors/:connectorId/versions', session: 'complete',
  permission: { permission: 'connector.build' },
  params: version.params,
  body: version.body,
  response: version.response,
  status: 201,
  forwards: version,
  call: (input) => ({ params: input.params, body: input.body }),
  reply: (output) => output,
});

export const createConnection = definePublicRoute({
  name: 'createConnection', method: 'POST', path: '/connect/connections', session: 'complete',
  permission: { permission: 'connection.create', scopeId: (input) => input.body.owningScopeId },
  body: create.body,
  response: create.response,
  status: 201,
  forwards: create,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const registerOAuthClient = definePublicRoute({
  name: 'registerOAuthClient', method: 'POST', path: '/connect/oauth-clients', session: 'complete',
  permission: { permission: 'oauth_client.manage' },
  body: register.body,
  response: register.response,
  status: 201,
  forwards: register,
  call: (input) => ({ body: input.body }),
  reply: (output) => output,
});

export const revokeOAuthClient = definePublicRoute({
  name: 'revokeOAuthClient', method: 'DELETE', path: '/connect/oauth-clients/:clientId', session: 'complete',
  permission: { permission: 'oauth_client.manage' },
  params: revokeClient.params, response: revokeClient.response, forwards: revokeClient,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

export const listOAuthClients = definePublicRoute({
  name: 'listOAuthClients', method: 'GET', path: '/connect/oauth-clients', session: 'complete',
  permission: { permission: 'oauth_client.manage' },
  query: listClients.query, response: listClients.response, forwards: listClients,
  call: (input) => ({ query: input.query }), reply: (output) => output,
});

export const discoverOAuthProvider = definePublicRoute({
  name: 'discoverOAuthProvider', method: 'POST', path: '/connect/oauth-discovery', session: 'complete',
  permission: { permission: 'oauth_client.manage' },
  body: discover.body, response: discover.response, forwards: discover,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

/** ENG-762: the team a new connection will belong to, and the others its maker may give it; connect-registry decides. */
export const readConnectionTeam = definePublicRoute({
  name: 'readConnectionTeam', method: 'GET', path: '/connect/connection-team', session: 'complete',
  decidedByService: 'anyone may ask; the teams offered follow the organisation\'s rule, which the policy service applies',
  response: team.response, forwards: team,
  call: () => ({}), reply: (output) => output,
});

/** D405: what the plan allows for connecting, said before a form: whoever may connect a system reads it. */
export const readPlanRoom = definePublicRoute({
  name: 'readPlanRoom', method: 'GET', path: '/connect/plan-room', session: 'complete', permission: { permission: 'connection.create' },
  response: room.response, forwards: room,
  call: () => ({}), reply: (output) => output,
});

/** D406: whether one of the organisation's connectors is shared with the catalogue, for its page. */
export const readConnectorShare = definePublicRoute({
  name: 'readConnectorShare', method: 'GET', path: '/connect/connectors/:connectorId/share', session: 'complete', permission: { permission: 'connection.create' },
  params: getConnectorShare.params, response: getConnectorShare.response, forwards: getConnectorShare,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D406: stops offering one of the organisation's connectors (a super admin's; catalogue decides it again). */
export const withdrawConnectorShareRoute = definePublicRoute({
  name: 'withdrawConnectorShare', method: 'POST', path: '/connect/connectors/:connectorId/share/withdrawal', session: 'complete', permission: { permission: 'connection.policy_authority' },
  params: withdrawConnectorShare.params, response: withdrawConnectorShare.response, forwards: withdrawConnectorShare,
  call: (input) => ({ params: input.params }), reply: (output) => output,
});

/** D406: the organisation's switch for sharing the connectors it builds. */
export const readConnectorSharing = definePublicRoute({
  name: 'readConnectorSharing', method: 'GET', path: '/connect/sharing', session: 'complete', permission: { permission: 'connection.create' },
  response: getConnectorSharing.response, forwards: getConnectorSharing,
  call: () => ({}), reply: (output) => output,
});

export const setConnectorSharingRoute = definePublicRoute({
  name: 'setConnectorSharing', method: 'PUT', path: '/connect/sharing', session: 'complete', permission: { permission: 'connection.policy_authority' },
  body: setConnectorSharing.body, response: setConnectorSharing.response, forwards: setConnectorSharing,
  call: (input) => ({ body: input.body }), reply: (output) => output,
});

export const CONNECT_ROUTES = [
  readPlanRoom, readConnectorShare, withdrawConnectorShareRoute, readConnectorSharing, setConnectorSharingRoute,
  browseConnectorCatalogue, createConnector, createManifestVersion, createConnection, readConnectionTeam, registerOAuthClient, revokeOAuthClient, listOAuthClients, discoverOAuthProvider,
] as const;
