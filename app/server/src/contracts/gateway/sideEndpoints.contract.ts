// The addresses the gateway serves beside the route table (Developer Mode): the OAuth endpoints and documents
// (controllers/gateway/oauth.controller.ts, ENG-723), the MCP server and the typed TypeScript client
// (mcp.controller.ts, D425), and the API's reference documents and SDKs (reference.controller.ts, ENG-724, ENG-728). The OpenAPI document
// (services/gateway/openApi.service.ts) lists them from here.

import { API_PREFIX } from './publicRoute.contract.ts';

export const OAUTH_PATHS = {
  token: `${API_PREFIX}/oauth/token`,
  revoke: `${API_PREFIX}/oauth/revoke`,
  device: `${API_PREFIX}/oauth/device_authorization`,
  register: `${API_PREFIX}/oauth/register`,
  authorise: '/oauth/authorize/',
  devicePage: '/oauth/device/',
  serverMetadata: '/.well-known/oauth-authorization-server',
  resourceMetadata: '/.well-known/oauth-protected-resource',
} as const;

export const MCP_PATH = '/api/mcp';

/** The TypeScript client typed to the organisation's model (D425). */
export const TYPESCRIPT_SDK_PATH = `${API_PREFIX}/developer/typescript-sdk`;

export const OPENAPI_PATH = `${API_PREFIX}/openapi.json`;
/** The SDKs (DM7, ENG-728): <SDKS_PATH>/<language>, a .tar.gz for each of typescript, python, go and rust. */
export const SDKS_PATH = `${API_PREFIX}/sdks`;
export const ERROR_CODES_PATH = `${API_PREFIX}/error-codes.json`;

export interface SideEndpoints {
  token: string;
  revoke: string;
  device: string;
  register: string;
  authorise: string;
  devicePage: string;
  serverMetadata: string;
  resourceMetadata: string;
  mcp: string;
  typescriptSdk: string;
}

export const SIDE_ENDPOINTS: SideEndpoints = { ...OAUTH_PATHS, mcp: MCP_PATH, typescriptSdk: TYPESCRIPT_SDK_PATH };
