// Model endpoints for model-gateway (spec 7.8, 62.7): one interface over the two route
// kinds a cell may configure. Vertex AI zero-retention endpoints in the cell's region
// (commercial) and a self-hosted open-weight model inside the cell (sovereign), reached
// through the OpenAI-compatible chat API that self-hosted servers (vLLM, TGI, llama.cpp)
// expose. Which one a route uses is deployment configuration, like KMS and storage, so
// the choice lives here and nowhere in service code.
//
// Only model-gateway imports this file: "No other service holds model credentials or
// egress to a model endpoint."
//
// Prompts, documents and outputs pass through and are never logged, never put in an
// error message and never kept. An endpoint's error body is dropped unread, because it
// may echo the prompt.

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as plainRequest, type IncomingHttpHeaders } from 'node:http';
import { request as tlsRequest } from 'node:https';
import { z } from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicVertex } from '@anthropic-ai/vertex-sdk';
import { AnthropicGoogleCloud } from '@anthropic-ai/google-cloud-sdk';
import type { DocumentMediaType, ModelRoute, TranscriptionMediaType } from '../config/model.config.ts';
import { AppError, isAppError } from '../utils/errors.util.ts';

/** ENG-830: the seed every generation is asked with, so a repeated request is answered the same way as nearly as the model allows. */
export const MODEL_SEED = 20_261_230;
import type { TimedSegment, TimedWord } from '../utils/transcript.util.ts';

export interface ModelUsage {
  /** Every input token, cached or not (what plan limits count). */
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  /** ENG-663: of the input, the tokens read from the route's cache, and those written to it; 0 where it caches nothing. */
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
}

export interface ModelRequest {
  /** The task: the caller's instructions and the output contract. */
  system: string;
  /** The vocabulary and the question, as the gateway rendered them. */
  user: string;
  /** document_extraction only: the file, sent as its own part (spec 62.5). */
  document?: { mediaType: DocumentMediaType; data: Buffer } | undefined;
  /** The JSON Schema the output must match, sent as the endpoint's structured output. */
  output: { name: string; schema: Record<string, unknown> };
  maxOutputTokens: number;
  /** How hard the model works on it, where the route takes an effort (Claude's); absent, the route's own. */
  effort?: 'low' | 'medium' | 'high' | undefined;
  /**
   * ENG-663: where the user text is cut into parts a route that caches marks for its cache (offsets; the parts joined are
   * the text unchanged). Empty: nothing marked. Absent: the part before the question (D399).
   */
  cacheAt?: readonly number[] | undefined;
  /** The caller's request; the route's own timeout is added here. */
  signal: AbortSignal;
}

export type FinishReason = 'stop' | 'length' | 'filtered' | 'other';

export interface ModelReply {
  /** The model's output. Never logged. */
  text: string;
  /** The model version the endpoint reports, or the route's model. */
  model: string;
  usage: ModelUsage;
  finish: FinishReason;
}

export interface EmbedRequest {
  /** Metadata only (names and descriptions), screened by the gateway first. */
  texts: readonly string[];
  /** document: kept for retrieval; query: what it is retrieved by. */
  task: 'document' | 'query';
  signal: AbortSignal;
}

export interface EmbedReply {
  /** One per text, in order, each of the route's dimensions. Never logged. */
  vectors: number[][];
  model: string;
  usage: ModelUsage;
}

export interface TranscribeRequest {
  /** One piece of a recording (audioChunks.util.ts). Record values: never logged, hashed or kept. */
  audio: Buffer;
  mediaType: TranscriptionMediaType;
  signal: AbortSignal;
}

export interface TranscribeReply {
  /** Times from the piece's start. Never logged. */
  segments: TimedSegment[];
  /** The language the endpoint heard, where it says. */
  language: string | undefined;
  model: string;
}

export interface ModelProvider {
  readonly route: ModelRoute;
  generate(request: ModelRequest): Promise<ModelReply>;
  embed(request: EmbedRequest): Promise<EmbedReply>;
  transcribe(request: TranscribeRequest): Promise<TranscribeReply>;
}


/**
 * ENG-663: the user text cut at the offsets given, each part but the last marked for Claude's cache (pure). The parts
 * joined are the text unchanged; offsets outside it, or not increasing, are left out; at most four marks, Claude's limit.
 */
export function cacheParts(user: string, at: readonly number[]): { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[] {
  const cuts = [...new Set(at)].filter((x) => x > 0 && x < user.length).sort((a, b) => a - b).slice(0, 4);
  const parts: { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[] = [];
  let from = 0;
  for (const cut of cuts) {
    parts.push({ type: 'text', text: user.slice(from, cut), cache_control: { type: 'ephemeral' } });
    from = cut;
  }
  parts.push({ type: 'text', text: user.slice(from) });
  return parts;
}

/**
 * The audio codecs each route kind is sent: Speech-to-Text decodes AAC in MP4, Opus in Ogg, FLAC,
 * 16-bit, mu-law and A-law PCM in WAV, and MP3; a self-hosted server (FFmpeg behind it) decodes
 * every codec the splitter puts in a piece.
 */
export const TRANSCRIPTION_CODECS: Readonly<Record<ModelRoute['provider'], readonly string[]>> = {
  vertex_ai: ['aac', 'opus', 'flac', 'pcm_s16le', 'pcm_mulaw', 'pcm_alaw', 'mp3'],
  self_hosted: ['aac', 'alac', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8', 'pcm_mulaw', 'pcm_alaw', 'mp3'],
  // D387: Claude does not transcribe (config refuses a Claude transcription route).
  anthropic: [], vertex_claude: [], google_cloud_claude: [],
};

/** Vectors as the route promises them: one per text, each of its dimensions; anything else is refused, never padded. */
function checkedVectors(vectors: number[][], route: ModelRoute, count: number): number[][] {
  if (vectors.length !== count || vectors.some((v) => v.length !== route.dimensions || v.some((x) => !Number.isFinite(x)))) {
    throw new AppError('upstream', 'the embedding endpoint answered with vectors of the wrong number or length', {
      code: 'model.embedding_dimensions', details: { expected: route.dimensions },
    });
  }
  return vectors;
}

export interface ModelProviderOptions {
  /** Where workload identity tokens come from (GCE_METADATA_HOST). */
  metadataHost: string;
  /** Largest endpoint response read; a larger one is refused. */
  maxResponseBytes?: number;
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
// A model version as an endpoint may report it; anything else is replaced by the route's model.
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\/@+-]{0,199}$/;
const modelOf = (reported: string | undefined, route: ModelRoute): string =>
  reported !== undefined && MODEL_ID.test(reported) ? reported : route.model;

export function createModelProvider(route: ModelRoute, options: ModelProviderOptions): ModelProvider {
  const auth = authFor(route, options);
  const ca = route.caFile === undefined ? undefined : readFileSync(route.caFile);
  const post: PostOptions = { ca, auth, timeoutMs: route.timeoutMs, maxResponseBytes: options.maxResponseBytes ?? MAX_RESPONSE_BYTES };
  const http: Http = (url, body, signal) => postJson(url, body, signal, post);
  const form: Form = (url, parts, signal) => postForm(url, parts, signal, post);
  switch (route.provider) {
    case 'vertex_ai':
      return vertexAi(route, http);
    case 'self_hosted':
      return chatCompletions(route, http, form);
    case 'anthropic':
    case 'vertex_claude':
    case 'google_cloud_claude':
      return claudeProvider(route, auth);
  }
}

const notTranscription = (route: ModelRoute) => async (): Promise<never> => {
  throw new AppError('configuration', `model route ${route.name} is not a transcription route`, { code: 'model.not_transcription' });
};

// ----------------------------------------------------------------------------- Vertex AI

const vertexReply = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })).optional() }).optional(),
    finishReason: z.string().optional(),
  })).optional(),
  usageMetadata: z.object({
    promptTokenCount: z.int().min(0).optional(),
    candidatesTokenCount: z.int().min(0).optional(),
    thoughtsTokenCount: z.int().min(0).optional(),
    /** ENG-840: of the prompt's tokens, those read from Vertex's cache (counted in promptTokenCount too). */
    cachedContentTokenCount: z.int().min(0).optional(),
  }).optional(),
  modelVersion: z.string().optional(),
});

/**
 * ENG-840: how hard Gemini thinks, at the caller's effort (Ask's, as the person set it): Low thinks little, High fully;
 * Medium, or none given, leaves the model its own (pure). Gemini 2.x takes a budget of thinking tokens, Gemini 3 a level.
 */
export function geminiThinking(model: string, effort: 'low' | 'medium' | 'high' | undefined): Record<string, unknown> | undefined {
  if (effort === undefined || effort === 'medium') return undefined;
  if (/^gemini-2\./.test(model)) return effort === 'low' ? { thinkingBudget: 1024 } : { thinkingBudget: -1 };
  if (/^gemini-\d/.test(model)) return { thinkingLevel: effort };
  return undefined;
}

const VERTEX_FINISH: Readonly<Record<string, FinishReason>> = {
  STOP: 'stop', MAX_TOKENS: 'length', SAFETY: 'filtered', RECITATION: 'filtered', BLOCKLIST: 'filtered',
  PROHIBITED_CONTENT: 'filtered', SPII: 'filtered',
};

const vertexEmbeddings = z.object({
  predictions: z.array(z.object({
    embeddings: z.object({ values: z.array(z.number()), statistics: z.object({ token_count: z.number().optional() }).optional() }),
  })),
});

// Speech-to-Text v2 recognize: one result per stretch of speech, its words timed when asked.
const speechReply = z.object({
  results: z.array(z.object({
    alternatives: z.array(z.object({
      transcript: z.string().optional(),
      words: z.array(z.object({ startOffset: z.string().optional(), endOffset: z.string().optional(), word: z.string().optional() })).optional(),
    })).optional(),
    resultEndOffset: z.string().optional(),
    languageCode: z.string().optional(),
  })).optional(),
});

/** A protobuf Duration as JSON ("1.500s") in milliseconds. */
export function durationMs(text: string | undefined): number | undefined {
  const m = text === undefined ? null : /^(\d{1,9})(?:\.(\d{1,9}))?s$/.exec(text);
  return m === null ? undefined : Number(m[1]) * 1000 + Math.round(Number(`0.${m[2] ?? '0'}`) * 1000);
}

function speechSegments(reply: z.infer<typeof speechReply>): { segments: TimedSegment[]; language: string | undefined } {
  const segments: TimedSegment[] = [];
  let previousEnd = 0;
  let language: string | undefined;
  for (const result of reply.results ?? []) {
    const best = result.alternatives?.[0];
    const end = durationMs(result.resultEndOffset) ?? previousEnd;
    language ??= result.languageCode;
    const words: TimedWord[] = (best?.words ?? []).flatMap((w) => {
      const startMs = durationMs(w.startOffset);
      const endMs = durationMs(w.endOffset);
      return w.word === undefined || startMs === undefined ? [] : [{ startMs, endMs: endMs ?? startMs, text: w.word }];
    });
    const text = (best?.transcript ?? '').trim();
    if (text !== '' || words.length > 0) {
      segments.push({ startMs: words[0]?.startMs ?? previousEnd, endMs: words.at(-1)?.endMs ?? end, text, ...(words.length > 0 ? { words } : {}) });
    }
    previousEnd = end;
  }
  return { segments, language };
}

/**
 * The output schema as Vertex AI takes it: without maxItems, which it refuses ("invalid argument")
 * in a schema of a manifest's size (found 2026-11-30, D364). Nothing is lost: the gateway checks
 * every reply against the caller's full schema, bounds and all, before anyone uses it.
 *
 * And a const as a one-value enum: Gemini honours enum but not const, so a union's discriminator
 * (outcome: "plan" | "unanswerable" | …) was not held, and it answered outcome "reason" (the UI
 * walkthrough: "whats in my gmail" refused twice as output that did not match).
 */
export function vertexSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(vertexSchema);
  if (schema === null || typeof schema !== 'object') return schema;
  const entries = Object.entries(schema).filter(([key]) => key !== 'maxItems').flatMap(([key, value]): [string, unknown][] => {
    if (key === 'const') return 'enum' in schema ? [] : [['enum', [value]]];
    return [[key, key === 'properties' || key === '$defs'
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, s]) => [name, vertexSchema(s)])) : vertexSchema(value)]];
  });
  return Object.fromEntries(entries);
}

function vertexAi(route: ModelRoute, http: Http): ModelProvider {
  if (route.project === undefined) {
    throw new AppError('configuration', `model route ${route.name}: a Vertex AI route names its project`, { code: 'config.model.project' });
  }
  const base = route.endpoint.replace(/\/+$/, '');
  const url = new URL(`${base}/v1/projects/${route.project}/locations/${route.region}/publishers/google/models/${route.model}:generateContent`);
  const predict = new URL(`${base}/v1/projects/${route.project}/locations/${route.region}/publishers/google/models/${route.model}:predict`);
  // Speech-to-Text v2 on its regional endpoint (https://<region>-speech.googleapis.com).
  const recognize = new URL(`${base}/v2/projects/${route.project}/locations/${route.region}/recognizers/${route.recognizer}:recognize`);
  return {
    route,
    transcribe: route.role !== 'transcription' ? notTranscription(route) : async (request) => {
      const reply = await http(recognize, {
        config: {
          autoDecodingConfig: {}, model: route.model, languageCodes: route.languages,
          features: { enableWordTimeOffsets: true, enableAutomaticPunctuation: true },
        },
        content: request.audio.toString('base64'),
      }, request.signal);
      const parsed = speechReply.safeParse(reply.json);
      if (!parsed.success) throw invalidReply();
      return { ...speechSegments(parsed.data), model: route.model };
    },
    async embed(request) {
      const vectors: number[][] = [];
      let tokens = 0;
      for (let i = 0; i < request.texts.length; i += route.embedBatch) {
        const reply = await http(predict, {
          instances: request.texts.slice(i, i + route.embedBatch).map((content) => ({
            content, task_type: request.task === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
          })),
          parameters: { outputDimensionality: route.dimensions, autoTruncate: false },
        }, request.signal);
        const parsed = vertexEmbeddings.safeParse(reply.json);
        if (!parsed.success) throw invalidReply();
        for (const p of parsed.data.predictions) {
          vectors.push(p.embeddings.values);
          tokens += Math.round(p.embeddings.statistics?.token_count ?? 0);
        }
      }
      return { vectors: checkedVectors(vectors, route, request.texts.length), model: route.model, usage: { inputTokens: tokens, outputTokens: 0, thinkingTokens: 0 } };
    },
    async generate(request) {
      const thinking = geminiThinking(route.model, request.effort);
      const parts: unknown[] = [{ text: request.user }];
      if (request.document) parts.push({ inlineData: { mimeType: request.document.mediaType, data: request.document.data.toString('base64') } });
      const reply = await http(url, {
        systemInstruction: { parts: [{ text: request.system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          candidateCount: 1,
          temperature: 0,
          // ENG-830: a fixed seed, so the same request is answered the same way as nearly as the model allows (temperature 0
          // alone does not hold a thinking model to one answer).
          seed: MODEL_SEED,
          maxOutputTokens: request.maxOutputTokens,
          responseMimeType: 'application/json',
          responseJsonSchema: vertexSchema(request.output.schema),
          ...(thinking === undefined ? {} : { thinkingConfig: thinking }),
        },
      }, request.signal);
      const parsed = vertexReply.safeParse(reply.json);
      if (!parsed.success) throw invalidReply();
      const candidate = parsed.data.candidates?.[0];
      const usage = parsed.data.usageMetadata;
      return {
        text: (candidate?.content?.parts ?? []).filter((p) => p.thought !== true).map((p) => p.text ?? '').join(''),
        model: modelOf(parsed.data.modelVersion, route),
        usage: {
          inputTokens: usage?.promptTokenCount ?? 0,
          outputTokens: usage?.candidatesTokenCount ?? 0,
          thinkingTokens: usage?.thoughtsTokenCount ?? 0,
          ...(usage?.cachedContentTokenCount === undefined || usage.cachedContentTokenCount === 0 ? {} : { cacheReadTokens: usage.cachedContentTokenCount }),
        },
        finish: VERTEX_FINISH[candidate?.finishReason ?? ''] ?? 'other',
      };
    },
  };
}

// ----------------------------------------------------------------------------- Claude (D387)

/** Words Claude's structured outputs do not take: the gateway checks every reply against the caller's full schema anyway. */
const CLAUDE_UNSUPPORTED = new Set([
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'pattern', 'minItems', 'maxItems',
  'uniqueItems', 'minProperties', 'maxProperties', 'propertyNames', 'default', '$schema', 'contentEncoding', 'contentMediaType',
]);
const CLAUDE_FORMATS = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid']);
const CLAUDE_INEXPRESSIBLE = new Set(['not', 'if', 'then', 'else', 'patternProperties', 'dependentSchemas', 'dependentRequired', 'prefixItems', 'contains']);

/**
 * The output schema as Claude's structured outputs take it (constraints it does not take removed, every object closed),
 * or undefined where it cannot be said that way (a map of any keys, a schema that refers to itself): then the schema is
 * given in the instructions instead, and the reply checked as every reply is.
 */
export function claudeSchema(schema: unknown): Record<string, unknown> | undefined {
  let expressible = true;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const n = node as Record<string, unknown>;
    if (n['additionalProperties'] !== undefined && n['additionalProperties'] !== false) expressible = false;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(n)) {
      if (CLAUDE_UNSUPPORTED.has(key)) continue;
      if (key === 'format' && (typeof value !== 'string' || !CLAUDE_FORMATS.has(value))) continue;
      // Words it has no form for: said in the instructions instead.
      if (CLAUDE_INEXPRESSIBLE.has(key)) expressible = false;
      // A discriminated union (Zod writes oneOf): its branches exclude one another by their discriminator, so anyOf says the same.
      const as = key === 'oneOf' ? 'anyOf' : key;
      out[as] = key === 'properties' || key === '$defs' || key === 'definitions'
        ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, s]) => [name, walk(s)])) : walk(value);
    }
    if (out['type'] === 'object' || out['properties'] !== undefined) out['additionalProperties'] = false;
    return out;
  };
  const converted = walk(schema) as Record<string, unknown>;
  // A definition that refers to itself, directly or through others, is recursive.
  const defs = (converted['$defs'] ?? converted['definitions'] ?? {}) as Record<string, unknown>;
  const refsOf = (node: unknown): string[] => {
    const text = JSON.stringify(node);
    return [...text.matchAll(/"\$ref":"#\/(?:\$defs|definitions)\/([^"]+)"/g)].map((m) => m[1]!);
  };
  const recursive = (name: string, seen: Set<string>): boolean => {
    if (seen.has(name)) return true;
    const next = new Set(seen).add(name);
    return refsOf(defs[name]).some((r) => recursive(r, next));
  };
  if (Object.keys(defs).some((name) => recursive(name, new Set()))) expressible = false;
  if (JSON.stringify(converted).includes('"$ref":"#"')) expressible = false;
  return expressible ? converted : undefined;
}

const CLAUDE_FINISH: Readonly<Record<string, FinishReason>> = { end_turn: 'stop', max_tokens: 'length', refusal: 'filtered', model_context_window_exceeded: 'length' };

/** A reply's JSON, where the model wrote it as text (a schema given in the instructions): fences and words around it dropped. */
function jsonText(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  const start = body.search(/[{[]/);
  return start <= 0 ? body : body.slice(start);
}

/**
 * Claude, through Anthropic's official SDK (D387): Anthropic's own API with a key read from a file, Claude on Vertex AI
 * with the cell's workload identity (the same token the Gemini routes use), or Claude through Google Cloud run by
 * Anthropic with that token and a Claude workspace (ENG-868). The task as the system prompt, the vocabulary
 * and question (and a document, where one is sent) as the message; the caller's schema as structured output where it can
 * be said that way. Thinking is the model's own, at the caller's effort where it gives one, else the route's. On Anthropic's API a refusal is answered by the
 * fallback model Anthropic chooses (server-side fallbacks); a refusal that stands is a filtered reply, as on any route.
 */
function claudeProvider(route: ModelRoute, auth: Auth): ModelProvider {
  const firstParty = route.provider === 'anthropic';
  const apiKey = firstParty ? (route.auth as { kind: 'api_key_file'; file: string }).file : undefined;
  let key: string | undefined;
  if (apiKey !== undefined) {
    try {
      key = readFileSync(apiKey, 'utf8').trim();
    } catch {
      throw new AppError('configuration', `model route ${route.name}: cannot read its API key file`, { code: 'config.model.token_file' });
    }
    if (key === '') throw new AppError('configuration', `model route ${route.name}: its API key file is empty`, { code: 'config.model.token_file' });
  }
  const options = { timeout: route.timeoutMs, maxRetries: 1 };
  const firstPartyClient = firstParty ? new Anthropic({ apiKey: key!, baseURL: route.endpoint, ...options }) : undefined;
  const vertexClient = async () => {
    const token = await auth();
    return new AnthropicVertex({ projectId: route.project!, region: route.region, accessToken: token ?? null, ...options });
  };
  // ENG-868: Claude through Google Cloud, run by Anthropic: the same Google token, asked for on each request.
  const googleCloudClient = route.provider === 'google_cloud_claude' ? new AnthropicGoogleCloud({
    project: route.project!, workspaceId: route.workspaceId!, ...options,
    bearerTokenProvider: async () => {
      const token = await auth();
      if (token === undefined) throw new AppError('configuration', `model route ${route.name}: no Google credentials`, { code: 'config.model.token_file' });
      return token;
    },
  }) : undefined;
  // Schemas Anthropic refused as structured output (too many optional or union fields for it to compile): from then on in the instructions.
  const refusedSchemas = new Set<string>();
  const unsupported = (what: string) => async (): Promise<never> => {
    throw new AppError('configuration', `model route ${route.name}: Claude does not ${what}`, { code: 'config.model.role' });
  };
  return {
    route,
    embed: unsupported('make embeddings'),
    transcribe: unsupported('transcribe'),
    async generate(request) {
      const converted = claudeSchema(request.output.schema);
      const schemaKey = converted === undefined ? '' : createHash('sha256').update(JSON.stringify(converted)).digest('hex');
      const inInstructions = `${request.system}\n\nAnswer with one JSON value matching this JSON Schema, and nothing else:\n${JSON.stringify(request.output.schema)}`;
      const content: Anthropic.ContentBlockParam[] = [];
      const doc = request.document;
      if (doc?.mediaType === 'application/pdf') {
        content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: doc.data.toString('base64') } });
      } else if (doc?.mediaType === 'image/png' || doc?.mediaType === 'image/jpeg') {
        content.push({ type: 'image', source: { type: 'base64', media_type: doc.mediaType, data: doc.data.toString('base64') } });
      }
      // D399: what precedes the question (the vocabulary, the calendar) is the same from one question to the next for a reader:
      // cached by Claude (with the instructions before it), so a question is not read from the start each time.
      // ENG-663: or where the caller said a later call repeats it, or nowhere for a call sent once. The text is the same.
      if (request.cacheAt !== undefined) {
        content.push(...cacheParts(request.user, request.cacheAt));
      } else {
        const asked = request.user.lastIndexOf('\n\nQuestion:\n');
        if (asked > 0) {
          content.push({ type: 'text', text: request.user.slice(0, asked), cache_control: { type: 'ephemeral' } });
          content.push({ type: 'text', text: request.user.slice(asked + 2) });
        } else {
          content.push({ type: 'text', text: request.user });
        }
      }
      if (doc?.mediaType === 'text/plain') content.push({ type: 'text', text: `The document:\n${doc.data.toString('utf8')}` });
      // The route's own time, told apart from the caller going away.
      const timer = new AbortController();
      const limit = setTimeout(() => timer.abort(new TimedOut(route.timeoutMs)), route.timeoutMs);
      const signal = AbortSignal.any([request.signal, timer.signal]);
      // The caller's effort (Ask's, as the person set it) before the route's own.
      const effort = request.effort ?? route.effort;
      const bodyFor = (schema: Record<string, unknown> | undefined) => ({
        model: route.model, max_tokens: request.maxOutputTokens, system: schema === undefined ? inInstructions : request.system,
        messages: [{ role: 'user' as const, content }],
        ...(schema !== undefined || effort !== undefined
          ? { output_config: { ...(effort === undefined ? {} : { effort }), ...(schema === undefined ? {} : { format: { type: 'json_schema' as const, schema } }) } } : {}),
      });
      // A stream, its first event (or failure) awaited apart from its end, so a stalled request can be told apart.
      const open = async (schema: Record<string, unknown> | undefined) => {
        const own = new AbortController();
        const sig = AbortSignal.any([signal, own.signal]);
        const stream = firstPartyClient !== undefined
          ? firstPartyClient.beta.messages.stream({ ...bodyFor(schema), betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal: sig })
          : googleCloudClient !== undefined
            ? googleCloudClient.messages.stream(bodyFor(schema), { signal: sig })
            : (await vertexClient()).messages.stream(bodyFor(schema), { signal: sig });
        // Both stream kinds emit these; typed apart, they are told as one.
        const events = stream as unknown as { once(event: 'streamEvent' | 'error', listener: (value: unknown) => void): unknown; on(event: 'error', listener: (value: unknown) => void): unknown };
        // A stream let go (the other answered first) ends in an error nobody is waiting for: heard, and ignored.
        events.on('error', () => undefined);
        const started = new Promise<void>((resolve, reject) => {
          events.once('streamEvent', () => resolve());
          events.once('error', (error: unknown) => reject(error));
        });
        started.catch(() => undefined);
        return {
          stream, started,
          // Let go: its end, an abort nobody waits for, heard and ignored.
          abort: () => {
            (stream.finalMessage() as Promise<unknown>).catch(() => undefined);
            own.abort(new DOMException('hedged', 'AbortError'));
          },
        };
      };
      // D399: nothing back by route.hedgeAfterMs, the same request again beside it; the first to answer is taken.
      const send = async (schema: Record<string, unknown> | undefined): Promise<Anthropic.Message | Anthropic.Beta.BetaMessage> => {
        const first = await open(schema);
        const hedge = route.hedgeAfterMs;
        if (hedge <= 0) return first.stream.finalMessage() as Promise<Anthropic.Message | Anthropic.Beta.BetaMessage>;
        let wait: NodeJS.Timeout | undefined;
        const slow = new Promise<'slow'>((resolve) => { wait = setTimeout(() => resolve('slow'), hedge); });
        const early = await Promise.race([first.started.then(() => 'started' as const), slow]).finally(() => clearTimeout(wait));
        if (early === 'started') return first.stream.finalMessage() as Promise<Anthropic.Message | Anthropic.Beta.BetaMessage>;
        const second = await open(schema);
        const winner = await Promise.race([first.started.then(() => first), second.started.then(() => second)]);
        (winner === first ? second : first).abort();
        return winner.stream.finalMessage() as Promise<Anthropic.Message | Anthropic.Beta.BetaMessage>;
      };
      let schema = converted !== undefined && !refusedSchemas.has(schemaKey) ? converted : undefined;
      let message: Anthropic.Message | Anthropic.Beta.BetaMessage;
      try {
        try {
          message = await send(schema);
        } catch (error) {
          // A schema Anthropic will not compile as structured output is refused before anything is generated: sent again
          // in the instructions, and so from now on.
          if (schema === undefined || !(error instanceof Anthropic.BadRequestError)) throw error;
          refusedSchemas.add(schemaKey);
          schema = undefined;
          message = await send(undefined);
        }
      } catch (error) {
        throw claudeError(error, signal);
      } finally {
        clearTimeout(limit);
      }
      const text = (message.content as { type: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
      const usage = message.usage as { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
      return {
        text: schema !== undefined ? text : jsonText(text),
        model: modelOf(message.model, route),
        usage: {
          inputTokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
          outputTokens: usage.output_tokens, thinkingTokens: 0,
          cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
        },
        finish: CLAUDE_FINISH[message.stop_reason ?? ''] ?? 'other',
      };
    },
  };
}

/** The SDK's failure as the gateway's, by its typed class: never a body or a message read into the error. */
function claudeError(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return abortError(signal);
  if (isAppError(error)) return error;
  if (error instanceof Anthropic.RateLimitError) {
    return new AppError('capacity', 'the model endpoint is at capacity', { code: 'model.provider_capacity', details: { status: 429 }, retryAfterSeconds: 2 });
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new AppError('configuration', 'the model endpoint refused the gateway\'s credentials', { code: 'model.provider_auth', details: { status: error.status } });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new AppError('unavailable', 'the model endpoint could not be reached', { code: 'model.provider_unreachable', cause: error });
  }
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    return error.status >= 500
      ? new AppError('upstream', `the model endpoint failed (${error.status})`, { code: 'model.provider_error', details: { status: error.status }, retryable: true })
      : new AppError('upstream', `the model endpoint rejected the request (${error.status})`, { code: 'model.provider_rejected', details: { status: error.status } });
  }
  return new AppError('unavailable', 'the model endpoint could not be reached', { code: 'model.provider_unreachable', cause: error });
}

// ----------------------------------------------------------------------------- self-hosted

const chatReply = z.object({
  model: z.string().optional(),
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullable().optional() }).optional(),
    finish_reason: z.string().nullable().optional(),
  })).optional(),
  usage: z.object({
    prompt_tokens: z.int().min(0).optional(),
    completion_tokens: z.int().min(0).optional(),
    completion_tokens_details: z.object({ reasoning_tokens: z.int().min(0).optional() }).nullable().optional(),
  }).nullable().optional(),
});

const CHAT_FINISH: Readonly<Record<string, FinishReason>> = { stop: 'stop', length: 'length', content_filter: 'filtered' };

const openAiEmbeddings = z.object({
  data: z.array(z.object({ index: z.int().min(0), embedding: z.array(z.number()) })),
  model: z.string().optional(),
  usage: z.object({ prompt_tokens: z.int().min(0).optional() }).optional(),
});

// The OpenAI-compatible transcription answer (verbose_json): segments, and words where asked.
const verboseTranscription = z.object({
  language: z.string().optional(),
  text: z.string().optional(),
  segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })).optional(),
  words: z.array(z.object({ start: z.number(), end: z.number(), word: z.string() })).optional(),
});

const EXTENSIONS: Readonly<Record<TranscriptionMediaType, string>> = {
  'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/wav': 'wav', 'audio/mpeg': 'mp3',
};

function whisperSegments(reply: z.infer<typeof verboseTranscription>): TimedSegment[] {
  const ms = (seconds: number) => Math.max(0, Math.round(seconds * 1000));
  const words = (reply.words ?? []).map((w) => ({ startMs: ms(w.start), endMs: ms(w.end), text: w.word.trim() })).filter((w) => w.text !== '');
  const segments: TimedSegment[] = (reply.segments ?? []).map((s) => ({ startMs: ms(s.start), endMs: ms(s.end), text: s.text.trim() }));
  if (segments.length === 0 && (reply.text ?? '').trim() !== '') segments.push({ startMs: 0, endMs: words.at(-1)?.endMs ?? 0, text: reply.text!.trim() });
  if (words.length === 0) return segments;
  // Words are given for the whole piece: each to the segment its middle falls in (the nearest otherwise).
  const into = segments.map((s) => ({ ...s, words: [] as TimedWord[] }));
  for (const w of words) {
    const middle = (w.startMs + w.endMs) / 2;
    let best = 0;
    let distance = Number.POSITIVE_INFINITY;
    into.forEach((s, i) => {
      const d = middle < s.startMs ? s.startMs - middle : middle > s.endMs ? middle - s.endMs : 0;
      if (d < distance) { distance = d; best = i; }
    });
    into[best]?.words.push(w);
  }
  return into.map((s) => (s.words.length === 0 ? { startMs: s.startMs, endMs: s.endMs, text: s.text } : s));
}

function chatCompletions(route: ModelRoute, http: Http, form: Form): ModelProvider {
  // The chat API carries images as data URLs and plain text as text; it has no PDF part.
  if (route.documentMediaTypes.includes('application/pdf')) {
    throw new AppError('configuration', `model route ${route.name}: a self-hosted route cannot read application/pdf`, {
      code: 'config.model.media_type',
    });
  }
  const url = new URL(`${route.endpoint.replace(/\/+$/, '')}/v1/chat/completions`);
  const embeddings = new URL(`${route.endpoint.replace(/\/+$/, '')}/v1/embeddings`);
  const transcriptions = new URL(`${route.endpoint.replace(/\/+$/, '')}/v1/audio/transcriptions`);
  // A self-hosted server is told the language where one is named (its primary subtag: en), else it tells.
  const spoken = route.languages.length === 1 && route.languages[0] !== 'auto' ? route.languages[0]!.split('-')[0]! : undefined;
  return {
    route,
    transcribe: route.role !== 'transcription' ? notTranscription(route) : async (request) => {
      const reply = await form(transcriptions, [
        { name: 'file', filename: `piece.${EXTENSIONS[request.mediaType]}`, contentType: request.mediaType, data: request.audio },
        { name: 'model', data: route.model },
        { name: 'response_format', data: 'verbose_json' },
        { name: 'timestamp_granularities[]', data: 'segment' },
        { name: 'timestamp_granularities[]', data: 'word' },
        { name: 'temperature', data: '0' },
        ...(spoken === undefined ? [] : [{ name: 'language', data: spoken }]),
      ], request.signal);
      const parsed = verboseTranscription.safeParse(reply.json);
      if (!parsed.success) throw invalidReply();
      return { segments: whisperSegments(parsed.data), language: parsed.data.language, model: route.model };
    },
    async embed(request) {
      const vectors: number[][] = [];
      let tokens = 0;
      let model: string | undefined;
      for (let i = 0; i < request.texts.length; i += route.embedBatch) {
        const reply = await http(embeddings, { model: route.model, input: request.texts.slice(i, i + route.embedBatch) }, request.signal);
        const parsed = openAiEmbeddings.safeParse(reply.json);
        if (!parsed.success) throw invalidReply();
        vectors.push(...[...parsed.data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding));
        tokens += parsed.data.usage?.prompt_tokens ?? 0;
        model = parsed.data.model;
      }
      return { vectors: checkedVectors(vectors, route, request.texts.length), model: modelOf(model, route), usage: { inputTokens: tokens, outputTokens: 0, thinkingTokens: 0 } };
    },
    async generate(request) {
      let content: unknown = request.user;
      if (request.document) {
        const { mediaType, data } = request.document;
        content = [
          { type: 'text', text: request.user },
          mediaType === 'text/plain'
            ? { type: 'text', text: data.toString('utf8') }
            : { type: 'image_url', image_url: { url: `data:${mediaType};base64,${data.toString('base64')}` } },
        ];
      }
      const reply = await http(url, {
        model: route.model,
        messages: [{ role: 'system', content: request.system }, { role: 'user', content }],
        n: 1,
        temperature: 0,
        // ENG-830: a fixed seed, as Vertex's.
        seed: MODEL_SEED,
        max_tokens: request.maxOutputTokens,
        response_format: { type: 'json_schema', json_schema: { name: request.output.name, schema: request.output.schema, strict: true } },
      }, request.signal);
      const parsed = chatReply.safeParse(reply.json);
      if (!parsed.success) throw invalidReply();
      const choice = parsed.data.choices?.[0];
      const usage = parsed.data.usage;
      const thinking = usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      return {
        text: choice?.message?.content ?? '',
        model: modelOf(parsed.data.model, route),
        usage: {
          inputTokens: usage?.prompt_tokens ?? 0,
          // Completion tokens include reasoning tokens here; the ledger keeps them apart.
          outputTokens: Math.max(0, (usage?.completion_tokens ?? 0) - thinking),
          thinkingTokens: thinking,
        },
        finish: CHAT_FINISH[choice?.finish_reason ?? ''] ?? 'other',
      };
    },
  };
}

// ----------------------------------------------------------------------------- authentication

type Auth = () => Promise<string | undefined>;

function authFor(route: ModelRoute, options: ModelProviderOptions): Auth {
  const { auth } = route;
  if (auth.kind === 'bearer_file') {
    let token: string;
    try {
      token = readFileSync(auth.file, 'utf8').trim();
    } catch {
      throw new AppError('configuration', `model route ${route.name}: cannot read its token file`, { code: 'config.model.token_file' });
    }
    if (token === '') throw new AppError('configuration', `model route ${route.name}: its token file is empty`, { code: 'config.model.token_file' });
    return async () => token;
  }
  if (auth.kind === 'workload_identity') return metadataToken(options.metadataHost);
  return async () => undefined;
}

const tokenReply = z.object({ access_token: z.string().min(1), expires_in: z.int().min(1) });

// An access token for the pod's service account from the metadata server, kept until a
// minute before it expires. One fetch at a time.
function metadataToken(host: string): Auth {
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  const url = new URL(`http://${host}/computeMetadata/v1/instance/service-accounts/default/token`);
  return async () => {
    if (cached && cached.until > Date.now()) return cached.token;
    pending ??= (async () => {
      try {
        const reply = await getJson(url, { 'metadata-flavor': 'Google' }, AbortSignal.timeout(5_000));
        const parsed = tokenReply.safeParse(reply.json);
        if (reply.status !== 200 || !parsed.success) {
          throw new AppError('unavailable', 'the metadata server did not issue a token', { code: 'model.credentials_unavailable' });
        }
        cached = { token: parsed.data.access_token, until: Date.now() + (parsed.data.expires_in - 60) * 1000 };
        return parsed.data.access_token;
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  };
}

// ----------------------------------------------------------------------------- HTTP

interface JsonReply {
  status: number;
  headers: IncomingHttpHeaders;
  json: unknown;
}

type Http = (url: URL, body: unknown, signal: AbortSignal) => Promise<JsonReply>;

interface FormPart { name: string; data: Buffer | string; filename?: string; contentType?: string }
type Form = (url: URL, parts: readonly FormPart[], signal: AbortSignal) => Promise<JsonReply>;

const invalidReply = (): AppError =>
  new AppError('upstream', 'the model endpoint answered with a body the gateway cannot read', { code: 'model.provider_reply_invalid' });

// The route's timeout, told apart from the caller going away.
class TimedOut extends Error {
  readonly limitMs: number;

  constructor(limitMs: number) {
    super('timed out');
    this.limitMs = limitMs;
  }
}

interface PostOptions {
  ca: Buffer | undefined;
  auth: Auth;
  timeoutMs: number;
  maxResponseBytes: number;
}

/** ENG-783: the most times a busy or failing endpoint is asked again, and the longest wait between, within the call's limit. */
const PROVIDER_RETRIES = 2;
const PROVIDER_RETRY_WAIT_MS = 5_000;

async function postJson(url: URL, body: unknown, callerSignal: AbortSignal, options: PostOptions): Promise<JsonReply> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new TimedOut(options.timeoutMs)), options.timeoutMs);
  const signal = AbortSignal.any([callerSignal, timeout.signal]);
  try {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    for (let attempt = 0; ; attempt++) {
      const token = await options.auth();
      const reply = await send(url, 'POST', {
        'content-type': 'application/json', accept: 'application/json', 'content-length': String(payload.length),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      }, payload, signal, options.ca, options.maxResponseBytes);
      if (reply.status >= 200 && reply.status < 300) return reply;
      const error = statusError(reply);
      // A busy endpoint (it says how long to wait) or one that failed is asked again, as nothing was done or charged.
      const again = (error.code === 'model.provider_capacity' || error.code === 'model.provider_error') && attempt < PROVIDER_RETRIES && !signal.aborted;
      if (!again) throw error;
      const waitMs = Math.min(PROVIDER_RETRY_WAIT_MS, (error.retryAfterSeconds ?? 1) * 1_000);
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, waitMs); signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true }); });
      if (signal.aborted) throw error;
    }
  } finally {
    clearTimeout(timer);
  }
}

// multipart/form-data (RFC 7578), as the OpenAI-compatible transcription API takes a file.
async function postForm(url: URL, parts: readonly FormPart[], callerSignal: AbortSignal, options: PostOptions): Promise<JsonReply> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new TimedOut(options.timeoutMs)), options.timeoutMs);
  const signal = AbortSignal.any([callerSignal, timeout.signal]);
  try {
    const token = await options.auth();
    const boundary = `----silo${randomBytes(12).toString('hex')}`;
    const chunks: Buffer[] = [];
    for (const part of parts) {
      const disposition = `form-data; name="${part.name}"${part.filename === undefined ? '' : `; filename="${part.filename}"`}`;
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n${part.contentType === undefined ? '' : `Content-Type: ${part.contentType}\r\n`}\r\n`, 'utf8'));
      chunks.push(typeof part.data === 'string' ? Buffer.from(part.data, 'utf8') : part.data, Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    const payload = Buffer.concat(chunks);
    const reply = await send(url, 'POST', {
      'content-type': `multipart/form-data; boundary=${boundary}`, accept: 'application/json', 'content-length': String(payload.length),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    }, payload, signal, options.ca, options.maxResponseBytes);
    if (reply.status >= 200 && reply.status < 300) return reply;
    throw statusError(reply);
  } finally {
    clearTimeout(timer);
  }
}

const getJson = (url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<JsonReply> =>
  send(url, 'GET', { accept: 'application/json', ...headers }, undefined, signal, undefined, 64 * 1024);

// The endpoint's status as a category. Its body is not read into the error.
function statusError(reply: JsonReply): AppError {
  const { status } = reply;
  const details = { status };
  if (status === 429) {
    const header = reply.headers['retry-after'];
    const retryAfterSeconds = typeof header === 'string' && /^\d{1,4}$/.test(header) ? Number(header) : 2;
    return new AppError('capacity', 'the model endpoint is at capacity', { code: 'model.provider_capacity', details, retryAfterSeconds });
  }
  if (status === 401 || status === 403) {
    return new AppError('configuration', 'the model endpoint refused the gateway\'s credentials', { code: 'model.provider_auth', details });
  }
  if (status >= 500) return new AppError('upstream', `the model endpoint failed (${status})`, { code: 'model.provider_error', details, retryable: true });
  return new AppError('upstream', `the model endpoint rejected the request (${status})`, { code: 'model.provider_rejected', details });
}

function send(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, signal: AbortSignal,
  ca: Buffer | undefined, maxResponseBytes: number): Promise<JsonReply> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const secure = url.protocol === 'https:';
    const req = (secure ? tlsRequest : plainRequest)(url, {
      method, headers, signal, ...(secure && ca ? { ca } : {}), ...(secure ? { minVersion: 'TLSv1.2' as const } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxResponseBytes) {
          req.destroy(new AppError('upstream', `the model endpoint's answer exceeded ${maxResponseBytes} bytes`, {
            code: 'model.provider_reply_too_large', details: { limit: maxResponseBytes },
          }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        let json: unknown;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
      });
      res.on('error', (error) => reject(transportError(error, signal)));
    });
    req.on('error', (error) => reject(transportError(error, signal)));
    req.end(body);
  });
}

function abortError(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason;
  if (reason instanceof TimedOut) {
    return new AppError('timeout', `the model endpoint did not answer within ${reason.limitMs} ms`, {
      code: 'model.timeout', details: { limit: reason.limitMs }, retryable: true,
    });
  }
  return reason;
}

function transportError(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted) return abortError(signal);
  if (isAppError(error)) return error;
  return new AppError('unavailable', 'the model endpoint could not be reached', { code: 'model.provider_unreachable', cause: error });
}
