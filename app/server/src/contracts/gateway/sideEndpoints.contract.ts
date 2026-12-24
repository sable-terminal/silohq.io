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
/** Silo's CLI (DM8, ENG-729): CLI_PATH lists the builds this Silo serves; <CLI_PATH>/<platform> is one. */
export const CLI_PATH = `${API_PREFIX}/cli`;

/** The platforms Silo's CLI is built for (npm run cli:build), each a file silo-<platform>, with .exe on Windows. */
export const CLI_PLATFORMS = [
  { platform: 'darwin-arm64', name: 'macOS (Apple silicon)' },
  { platform: 'darwin-amd64', name: 'macOS (Intel)' },
  { platform: 'linux-amd64', name: 'Linux (x86-64)' },
  { platform: 'linux-arm64', name: 'Linux (Arm)' },
  { platform: 'windows-amd64', name: 'Windows (x86-64)' },
] as const;
export type CliPlatform = (typeof CLI_PLATFORMS)[number]['platform'];
/** A build's file name in the folder it is served from. */
export const cliFile = (platform: CliPlatform): string => `silo-${platform}${platform.startsWith('windows') ? '.exe' : ''}`;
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
