// Model routing for model-gateway (spec 7.8, 62.7). Routes are Fleet configuration
// (spec 11.1), delivered as a JSON file, and "never leave the residency".
//
// Commercial cells use zero-retention endpoints only: "the gateway refuses any endpoint
// not registered as zero-retention". The sovereign cell uses a self-hosted open-weight
// model on UK infrastructure: no model call leaves the cell.

import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseSection, read, zPositiveInt, type Env } from './env.config.ts';

// The callers of model-gateway (spec 7.5) and the request types (spec 62.3, 62.5).
export const MODEL_ROLES = ['compile', 'compile_advanced', 'resolution', 'recognition', 'fde', 'connector_generation', 'document_extraction', 'embedding', 'transcription'] as const;

export const DOCUMENT_MEDIA_TYPES = ['text/plain', 'application/pdf', 'image/png', 'image/jpeg'] as const;

/** D318: what a piece of a recording is sent as (utils/audioChunks.util.ts). */
export const TRANSCRIPTION_MEDIA_TYPES = ['audio/mp4', 'audio/ogg', 'audio/flac', 'audio/wav', 'audio/mpeg'] as const;

// How the gateway authenticates to the endpoint. workload_identity: an access token from
// the cell's metadata server (Vertex AI on GKE). bearer_file: a token read from a mounted
// file (a self-hosted model). api_key_file: an Anthropic API key read from a file (D387).
// none: the endpoint is reachable only inside the cell.
const routeAuth = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('workload_identity') }),
  z.object({ kind: z.literal('bearer_file'), file: z.string().min(1) }),
  z.object({ kind: z.literal('api_key_file'), file: z.string().min(1) }),
]);

/**
 * D387, where a route's model runs: Gemini on Vertex AI; a self-hosted open-weight model (an OpenAI-compatible server);
 * Claude through Anthropic's own API; Claude on Vertex AI; Claude through Google Cloud, run by Anthropic (ENG-868: billed
 * to the Google Cloud project, with its Google credentials and a Claude workspace). Claude routes generate only: no
 * embeddings, no transcription.
 */
export const MODEL_PROVIDERS = ['vertex_ai', 'self_hosted', 'anthropic', 'vertex_claude', 'google_cloud_claude'] as const;
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

const money = z.string().regex(/^\d{1,6}(\.\d{1,6})?$/);
/** BCP-47, as Speech-to-Text takes it (en-GB); auto lets the model tell. */
const language = z.string().regex(/^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2})$/);

const route = z.object({
  role: z.enum(MODEL_ROLES),
  provider: z.enum(MODEL_PROVIDERS),
  endpoint: z.url(),
  model: z.string().min(1).max(200),
  region: z.string().min(1),
  zeroRetention: z.boolean(),
  /**
   * D387: a route for trying Silo on one machine (npm run try): it may keep what it is sent (an endpoint without zero
   * retention, such as Anthropic's API on a personal key). Refused in production.
   */
  localTesting: z.boolean().default(false),
  /** Claude routes: how much the model thinks (its own default where absent). */
  effort: z.enum(CLAUDE_EFFORTS).optional(),
  /** The Fleet route name recorded with every call (platform.model_calls.model_route). Default: the role. */
  name: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/).optional(),
  /** Vertex AI: the Google Cloud project that holds the endpoint; Claude through Google Cloud: the project billed. */
  project: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/).optional(),
  /** Claude through Google Cloud (ENG-868): the Claude workspace its calls go to (wrkspc_…, from the Claude Console). */
  workspaceId: z.string().regex(/^wrkspc_[A-Za-z0-9]{1,80}$/).optional(),
  auth: routeAuth.default({ kind: 'none' }),
  /** A CA bundle for an endpoint signed by the cell's own CA. */
  caFile: z.string().min(1).optional(),
  /** Per call; below HTTP_REQUEST_TIMEOUT_MS, which the service checks at start. */
  timeoutMs: zPositiveInt(10 * 60_000).default(25_000),
  /**
   * D399, Claude routes: a request that has sent nothing back this long (a provider's request stalling, as one in a few
   * hundred does) is sent again beside it, and whichever answers first is taken; the other is let go. 0: never.
   */
  hedgeAfterMs: z.int().min(0).max(120_000).default(10_000),
  /** The most output tokens a caller may ask for on this route. */
  maxOutputTokens: zPositiveInt(1_000_000).default(8192),
  /** document_extraction: the file types this route's model reads. */
  documentMediaTypes: z.array(z.enum(DOCUMENT_MEDIA_TYPES)).min(1).default(['text/plain']),
  /** embedding: the length of each vector (the cell's pgvector column holds 1536), asked of the model and checked on every reply. */
  dimensions: zPositiveInt(8192).default(1536),
  /** embedding: texts in one request to the endpoint (some models take one at a time). */
  embedBatch: zPositiveInt(250).default(1),
  /**
   * transcription (D318): the length of each piece of a recording sent, and how much pieces
   * overlap so a word cut at an edge is whole in the next. Default: 55 s on Vertex AI (its
   * synchronous recognize takes up to a minute), ten minutes on a self-hosted server.
   */
  chunkSeconds: z.int().min(2).max(3600).optional(),
  overlapSeconds: z.number().min(0).max(30).default(2),
  /** transcription: the largest piece in bytes (Speech-to-Text takes 10 MB; OpenAI-compatible servers 25 MB by default). */
  maxChunkBytes: zPositiveInt(64 * 1024 * 1024).optional(),
  /** transcription: the languages spoken (Speech-to-Text's languageCodes; a self-hosted server is told the first, unless auto). */
  languages: z.array(language).min(1).max(3).default(['en-GB']),
  /** transcription on Vertex AI: the recognizer (_ for the request's own settings). */
  recognizer: z.string().regex(/^(_|[a-z][a-z0-9-]{3,62})$/).default('_'),
  /**
   * What the provider charges on this route: in pounds per million tokens, input and output
   * (thinking is charged as output); for transcription, in pounds per minute of audio. Recorded
   * per call (platform.model_calls.provider_cost) for the margin calculator and the engagement
   * cost report; without it a call is unpriced. ENG-663: input read from or written to the
   * route's prompt cache at its own prices where named; otherwise as any input.
   */
  pricing: z.union([
    z.strictObject({ inputPerMillion: money, outputPerMillion: money, cacheReadPerMillion: money.optional(), cacheWritePerMillion: money.optional() }),
    z.strictObject({ perAudioMinute: money }),
  ]).optional(),
}).superRefine((r, ctx) => {
  const claude = r.provider === 'anthropic' || r.provider === 'vertex_claude' || r.provider === 'google_cloud_claude';
  if (claude && (r.role === 'embedding' || r.role === 'transcription')) {
    ctx.addIssue({ code: 'custom', path: ['provider'], message: 'Claude generates: embedding and transcription are routed to another model' });
  }
  if (r.provider === 'anthropic' && r.auth.kind !== 'api_key_file') {
    ctx.addIssue({ code: 'custom', path: ['auth'], message: 'Anthropic\'s API is reached with an API key read from a file (api_key_file)' });
  }
  if (r.provider === 'vertex_claude' && r.project === undefined) {
    ctx.addIssue({ code: 'custom', path: ['project'], message: 'a Vertex AI route names its project' });
  }
  if (r.provider === 'google_cloud_claude' && (r.project === undefined || r.workspaceId === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['workspaceId'], message: 'a route to Claude through Google Cloud names its project and Claude workspace' });
  }
  if (r.provider === 'google_cloud_claude' && r.auth.kind !== 'workload_identity') {
    ctx.addIssue({ code: 'custom', path: ['auth'], message: 'Claude through Google Cloud is reached with the Google credentials (workload_identity)' });
  }
  if (r.workspaceId !== undefined && r.provider !== 'google_cloud_claude') {
    ctx.addIssue({ code: 'custom', path: ['workspaceId'], message: 'a Claude workspace is for routes to Claude through Google Cloud' });
  }
  if (r.effort !== undefined && !claude) ctx.addIssue({ code: 'custom', path: ['effort'], message: 'effort is for Claude routes' });
  const audio = r.pricing !== undefined && 'perAudioMinute' in r.pricing;
  if (r.pricing !== undefined && audio !== (r.role === 'transcription')) {
    ctx.addIssue({ code: 'custom', path: ['pricing'], message: r.role === 'transcription' ? 'a transcription route is priced per audio minute' : 'only a transcription route is priced per audio minute' });
  }
  if (r.role === 'transcription' && r.provider === 'vertex_ai' && (r.chunkSeconds ?? 55) > 59) {
    ctx.addIssue({ code: 'custom', path: ['chunkSeconds'], message: 'Speech-to-Text recognizes at most a minute in one request' });
  }
  if (r.overlapSeconds * 2 >= (r.chunkSeconds ?? (r.provider === 'vertex_ai' ? 55 : 600))) {
    ctx.addIssue({ code: 'custom', path: ['overlapSeconds'], message: 'pieces overlap by less than half their length' });
  }
}).transform((r) => ({
  ...r,
  name: r.name ?? r.role,
  chunkSeconds: r.chunkSeconds ?? (r.provider === 'vertex_ai' ? 55 : 600),
  maxChunkBytes: r.maxChunkBytes ?? (r.provider === 'vertex_ai' ? 10 * 1024 * 1024 : 25 * 1024 * 1024),
}));

const schema = z.object({
  routes: z.array(route).min(1).superRefine((routes, ctx) => {
    const roles = routes.map((r) => r.role);
    if (new Set(roles).size !== roles.length) ctx.addIssue({ code: 'custom', message: 'each role has exactly one route' });
    const names = routes.map((r) => r.name);
    if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', message: 'route names are unique' });
  }),
  maxRequestBytes: zPositiveInt().default(256 * 1024),
  /** document_extraction: the largest document sent to a model. */
  maxDocumentBytes: zPositiveInt(64 * 1024 * 1024).default(10 * 1024 * 1024),
  perOrganisationConcurrency: zPositiveInt(1000).default(8),
  /** Model calls in flight across every gateway replica of the cell. */
  cellConcurrency: zPositiveInt(10_000).default(64),
  /**
   * ENG-825: how long a call finding every slot taken waits its turn (with back-off) before it is refused, in milliseconds:
   * many systems connected at once read their text in the background, and a burst waits rather than fails.
   */
  slotWaitMs: z.coerce.number().int().min(0).max(120_000).default(20_000),
  /** The metadata server that issues workload identity tokens (GCE_METADATA_HOST). */
  metadataHost: z.string().regex(/^[A-Za-z0-9.-]+(:\d{1,5})?$/).default('metadata.google.internal'),
});

export type ModelRole = (typeof MODEL_ROLES)[number];
export type DocumentMediaType = (typeof DOCUMENT_MEDIA_TYPES)[number];
export type TranscriptionMediaType = (typeof TRANSCRIPTION_MEDIA_TYPES)[number];
export type ModelRoute = z.output<typeof route>;
export type ModelConfig = z.output<typeof schema>;

export function loadModelConfig(env: Env, problems: string[]): ModelConfig | undefined {
  const file = read(env, 'MODEL_ROUTES_FILE');
  if (file === undefined) return undefined;
  let routes: unknown;
  try {
    routes = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    problems.push('MODEL_ROUTES_FILE: cannot read the file as JSON');
    return undefined;
  }
  return parseSection(schema, {
    routes,
    maxRequestBytes: read(env, 'MODEL_MAX_REQUEST_BYTES'),
    maxDocumentBytes: read(env, 'MODEL_MAX_DOCUMENT_BYTES'),
    perOrganisationConcurrency: read(env, 'MODEL_PER_ORGANISATION_CONCURRENCY'),
    cellConcurrency: read(env, 'MODEL_CELL_CONCURRENCY'),
    slotWaitMs: read(env, 'MODEL_SLOT_WAIT_MS'),
    metadataHost: read(env, 'GCE_METADATA_HOST'),
  }, {
    routes: 'MODEL_ROUTES_FILE', maxRequestBytes: 'MODEL_MAX_REQUEST_BYTES', maxDocumentBytes: 'MODEL_MAX_DOCUMENT_BYTES',
    perOrganisationConcurrency: 'MODEL_PER_ORGANISATION_CONCURRENCY', cellConcurrency: 'MODEL_CELL_CONCURRENCY', slotWaitMs: 'MODEL_SLOT_WAIT_MS',
    metadataHost: 'GCE_METADATA_HOST',
  }, problems);
}
