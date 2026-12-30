// model-gateway (spec 7.8, 62): every model call in the cell passes through here.
//
// A call goes through these steps, in order:
// 1. the caller may use the role (ROLE_CALLERS), the role has a route, and the ledger can
//    record the caller; otherwise the request is refused before it is a model call;
// 2. the gateway builds the prompt from the typed request and hashes it;
// 3. refusals before sending, each recorded: record_value_field, redaction_match,
//    length_bound, extraction_not_enabled, concurrency_bound;
// 4. the call, under the route's timeout and the caller's request;
// 5. the output is checked against the caller's output schema; output that does not
//    match is refused, never repaired (spec 62.3);
// 6. the call is recorded (ledger, usage, audit) before the output is returned. If it
//    cannot be recorded, the output is not returned.
// Prompts, documents and outputs are never logged: the log carries the call id, route,
// outcome, token count and duration.

import { embedTexts, embedRecords } from '../../contracts/model-gateway/embedding.contract.ts';
import type { transcribeAudio, transcriptionRoute } from '../../contracts/model-gateway/transcription.contract.ts';
import { createHash } from 'node:crypto';
import { aiReadKeys } from '../../infra/keyspaces.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import { canonicalJson } from '../../utils/canonicalJson.util.ts';
import { z } from 'zod';
import type { DocumentMediaType, ModelConfig, ModelRole } from '../../config/model.config.ts';
import { outputSpec, ROLE_CALLERS, type callModel, type modelCallResult } from '../../contracts/model-gateway/call.contract.ts';
import type { extractDocument, extractRecords, narrateResult } from '../../contracts/model-gateway/extraction.contract.ts';
import { resultNarrative, fieldNaming, nameFields } from '../../contracts/model-gateway/extraction.contract.ts';
import { connectionRepo } from '../../repos/connect/index.repo.ts';
import type { ParsedInput } from '../../contracts/endpoint.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { TRANSCRIPTION_CODECS, type EmbedReply, type ModelProvider, type ModelReply, type TranscribeReply } from '../../infra/modelProvider.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import { siloFileRepo, siloRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError, refuse } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { ledgerCaller, recordCall, type CallRecord } from './ledger.service.ts';
import { assemblePrompt, type Prompt } from './prompt.service.ts';
import { findingsRefusal, outputSchemaRefusal, redactionRefusal, type Refusal } from './screen.service.ts';
import type { Slots } from './slots.service.ts';

/**
 * ENG-825: a slot, waiting its turn (with back-off, a little jitter) for up to waitMs where every slot is taken, rather than
 * refused at once: many systems connected together read their text in the background, and a burst waits rather than fails.
 * The bound is still the refusal once the wait is spent.
 */
async function waitForSlot(slots: Slots, organisationId: string, callId: string, leaseMs: number, waitMs: number): ReturnType<Slots['acquire']> {
  const until = Date.now() + waitMs;
  let pause = 200;
  for (;;) {
    const slot = await slots.acquire(organisationId, callId, leaseMs);
    if ('release' in slot || Date.now() + pause > until) return slot;
    await new Promise<void>((resolve) => setTimeout(resolve, pause + Math.floor(Math.random() * (pause / 2))));
    pause = Math.min(pause * 2, 2_000);
  }
}

export type CallResult = z.input<typeof modelCallResult>;

export interface ModelGatewayDeps {
  databases: Databases;
  slots: Slots;
  /** D399: what was read from each text, kept briefly (aiReadKeys); absent, nothing is kept. */
  reads?: RedisStore | undefined;
  /** One endpoint per role that has a route. */
  providers: ReadonlyMap<ModelRole, ModelProvider>;
  config: ModelConfig;
  logger: Logger;
}

export interface ModelGateway {
  call(input: ParsedInput<typeof callModel>['body'], ctx: HandlerContext): Promise<CallResult>;
  extract(input: ParsedInput<typeof extractDocument>['body'], ctx: HandlerContext): Promise<CallResult>;
  extractRecords(input: ParsedInput<typeof extractRecords>['body'], ctx: HandlerContext): Promise<z.input<typeof extractRecords.response>>;
  narrateResult(input: ParsedInput<typeof narrateResult>['body'], ctx: HandlerContext): Promise<z.input<typeof narrateResult.response>>;
  nameFields(input: ParsedInput<typeof nameFields>['body'], ctx: HandlerContext): Promise<z.input<typeof nameFields.response>>;
  embedRecords(input: ParsedInput<typeof embedRecords>['body'], ctx: HandlerContext): Promise<z.input<typeof embedRecords.response>>;
  embed(input: ParsedInput<typeof embedTexts>['body'], ctx: HandlerContext): Promise<z.input<typeof embedTexts.response>>;
  transcriptionRoute(): z.input<typeof transcriptionRoute.response>;
  transcribe(input: ParsedInput<typeof transcribeAudio>['body'], ctx: HandlerContext): Promise<z.input<typeof transcribeAudio.response>>;
}

// A lease outlives the call's timeout, so a slot is never freed while its call can still run.
const LEASE_MARGIN_MS = 5_000;

type Base = Omit<CallRecord, 'outcome' | 'refusalCategory' | 'reasonCode' | 'usage' | 'latencyMs'>;

const sha256Hex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The document a field-naming call reads (D409): each table with its columns, and each coded column's codes with how
 * many of the records read hold each, so the usual state is told from the unusual.
 */
export function fieldNamingDocument(input: { system: string; objects: { name: string; fields: { name: string; type: string }[]; codes: { field: string; values: string[]; records?: number[] | undefined }[] }[] }): string {
  return [`The system: ${input.system}`, ...input.objects.map((o) => [
    '', `Table ${o.name}: ${o.fields.map((f) => `${f.name} (${f.type})`).join(', ')}`,
    ...o.codes.map((c) => `  ${c.field} holds the codes: ${c.values.map((v, i) => (c.records?.[i] === undefined ? v : `${v} (${c.records[i]} records)`)).join(', ')}`),
  ].join('\n'))].join('\n');
}

export function createModelGateway(deps: ModelGatewayDeps): ModelGateway {
  const { config, logger } = deps;

  const providerFor = (role: ModelRole): ModelProvider => {
    const provider = deps.providers.get(role);
    if (provider === undefined) {
      throw new AppError('unavailable', `this cell has no model route for ${role}`, { code: 'model.role_unavailable', details: { role } });
    }
    return provider;
  };

  // The caller's JSON Schema as a check. One the gateway cannot read is the caller's defect.
  const outputCheck = (schema: Record<string, unknown>): z.ZodType => {
    try {
      return z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      throw new AppError('validation', 'the output schema is not a JSON Schema the gateway can check', { code: 'model.output_schema_invalid' });
    }
  };

  const tokensBound = (provider: ModelProvider, asked: number | undefined): { tokens: number; refusal?: Refusal } => {
    const limit = provider.route.maxOutputTokens;
    const tokens = asked ?? limit;
    return tokens <= limit ? { tokens } : { tokens, refusal: { category: 'length_bound', error: refuse.bound('model_output_tokens', limit) } };
  };

  const record = async (base: Base, outcome: Pick<CallRecord, 'outcome' | 'refusalCategory' | 'reasonCode' | 'usage' | 'latencyMs'>)
    : Promise<void> => recordCall(deps.databases, { ...base, ...outcome });

  const refused = async (base: Base, refusal: Refusal, log: Logger): Promise<never> => {
    try {
      await record(base, { outcome: 'refused', refusalCategory: refusal.category, reasonCode: refusal.error.code });
    } catch (error) {
      log.failure('a refused model call could not be recorded', error, { event: 'model.ledger_failed', resourceId: base.callId });
    }
    log.warn('model call refused', {
      event: 'model.call_refused', reason: refusal.category, errorCode: refusal.error.code, resourceType: 'model_call',
      resourceId: base.callId, dependency: base.route.name,
    });
    throw refusal.error;
  };

  const send = async (base: Base, provider: ModelProvider, prompt: Prompt, maxOutputTokens: number, ctx: HandlerContext,
    check: z.ZodType, document?: { mediaType: DocumentMediaType; data: Buffer }, effort?: 'low' | 'medium' | 'high'): Promise<CallResult> => {
    const log = ctx.logger;
    const slot = await waitForSlot(deps.slots, base.request.organisationId!, base.callId, provider.route.timeoutMs + LEASE_MARGIN_MS, deps.config.slotWaitMs ?? 0);
    if (!('release' in slot)) {
      return refused(base, {
        category: 'concurrency_bound',
        error: new AppError('capacity', `refused: the ${slot.bound} bound of ${slot.limit} calls in flight is reached; retry shortly`, {
          code: `bound.${slot.bound}`, details: { bound: slot.bound, limit: slot.limit }, retryAfterSeconds: 1,
        }),
      }, log);
    }

    const started = performance.now();
    let reply: ModelReply | undefined;
    let failure: unknown;
    try {
      reply = await provider.generate({
        system: prompt.system, user: prompt.user, output: { name: prompt.outputName, schema: prompt.outputSchema }, maxOutputTokens,
        signal: ctx.signal, document, effort, ...(prompt.cacheAt === undefined ? {} : { cacheAt: prompt.cacheAt }),
      });
    } catch (error) {
      failure = error;
    }
    const latencyMs = Math.round(performance.now() - started);
    await slot.release().catch((error: unknown) => {
      log.failure('a model call slot could not be released; its lease will expire', error, { event: 'model.slot_release_failed' });
    });

    if (reply === undefined) {
      const error = isAppError(failure) ? failure : new AppError('internal', 'the model call failed', { code: 'model.call_failed', cause: failure });
      try {
        await record(base, { outcome: 'error', reasonCode: error.code, latencyMs });
      } catch (ledgerError) {
        log.failure('a failed model call could not be recorded', ledgerError, { event: 'model.ledger_failed', resourceId: base.callId });
      }
      log.warn('model call failed', {
        event: 'model.call', outcome: 'error', errorCode: error.code, resourceType: 'model_call', resourceId: base.callId,
        dependency: base.route.name, durationMs: latencyMs,
      });
      throw error;
    }

    const recorded = { ...base, model: reply.model };
    const output = parseOutput(reply, check);
    if (output.ok === false) {
      try {
        await record(recorded, { outcome: 'error', reasonCode: 'model.output_invalid', usage: reply.usage, latencyMs });
      } catch (ledgerError) {
        log.failure('a refused model output could not be recorded', ledgerError, { event: 'model.ledger_failed', resourceId: base.callId });
      }
      log.warn('model output refused', {
        // The first issue's place in the schema and kind (field names, never a value), and how many.
        event: 'model.call', outcome: 'output_invalid', reason: `${reply.finish}; ${output.first ?? 'unknown'}`.slice(0, 200), count: output.issues,
        resourceType: 'model_call', resourceId: base.callId, dependency: base.route.name, durationMs: latencyMs,
      });
      throw new AppError('upstream', 'the model\'s output does not match the output schema; it is refused, not repaired', {
        code: 'model.output_invalid', details: { finish: reply.finish, issues: output.issues, first: (output.first ?? 'unknown').slice(0, 200) },
      });
    }

    try {
      await record(recorded, { outcome: 'ok', usage: reply.usage, latencyMs });
    } catch (error) {
      log.failure('a model call could not be recorded; its output is withheld', error, { event: 'model.ledger_failed', resourceId: base.callId });
      throw new AppError('unavailable', 'the model call could not be recorded, so its output is withheld', {
        code: 'model.ledger_unavailable', cause: error,
      });
    }
    log.info('model call', {
      event: 'model.call', outcome: 'ok', resourceType: 'model_call', resourceId: base.callId, dependency: base.route.name,
      durationMs: latencyMs, count: reply.usage.inputTokens + reply.usage.outputTokens + reply.usage.thinkingTokens,
    });
    return { callId: base.callId, output: output.value, model: reply.model, route: base.route.name, usage: reply.usage, latencyMs };
  };

  /**
   * Text embeddings (decision 2026-11-15): screened as a prompt is (a value pattern refuses the
   * whole request), within the request bound, one slot, recorded with counts and the hash of
   * the texts, never the texts or the vectors.
   */
  const embed = async (input: ParsedInput<typeof embedTexts>['body'], ctx: HandlerContext, records = false) => {
    const log = ctx.logger;
    const provider = providerFor('embedding');
    const joined = input.texts.join('\n');
    const base: Base = {
      callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller: ledgerCaller(ctx.caller), role: 'embedding',
      requestType: records ? 'record_embedding' : 'embedding',
      route: provider.route, model: provider.route.model, promptHash: createHash('sha256').update(`${input.task}\n${joined}`, 'utf8').digest(),
      engagementId: undefined, taskId: undefined,
    };
    const bytes = Buffer.byteLength(joined, 'utf8');
    // A record's text is the record's (D389): never screened for value patterns, which it is bound to hold.
    const refusal = (records ? undefined : redactionRefusal({ texts: input.texts }))
      ?? (bytes > config.maxRequestBytes ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes }) } : undefined);
    if (refusal !== undefined) return refused(base, refusal, log);
    const slot = await waitForSlot(deps.slots, base.request.organisationId!, base.callId, provider.route.timeoutMs + LEASE_MARGIN_MS, deps.config.slotWaitMs ?? 0);
    if (!('release' in slot)) {
      return refused(base, {
        category: 'concurrency_bound',
        error: new AppError('capacity', `refused: the ${slot.bound} bound of ${slot.limit} calls in flight is reached; retry shortly`, {
          code: `bound.${slot.bound}`, details: { bound: slot.bound, limit: slot.limit }, retryAfterSeconds: 1,
        }),
      }, log);
    }
    const started = performance.now();
    let reply: EmbedReply | undefined;
    let failure: unknown;
    try {
      reply = await provider.embed({ texts: input.texts, task: input.task, signal: ctx.signal });
    } catch (error) {
      failure = error;
    }
    const latencyMs = Math.round(performance.now() - started);
    await slot.release().catch((error: unknown) => {
      log.failure('a model call slot could not be released; its lease will expire', error, { event: 'model.slot_release_failed' });
    });
    if (reply === undefined) {
      const error = isAppError(failure) ? failure : new AppError('internal', 'the embedding call failed', { code: 'model.call_failed', cause: failure });
      await record(base, { outcome: 'error', reasonCode: error.code, latencyMs }).catch((ledgerError: unknown) => {
        log.failure('a failed embedding call could not be recorded', ledgerError, { event: 'model.ledger_failed', resourceId: base.callId });
      });
      throw error;
    }
    try {
      await record({ ...base, model: reply.model }, { outcome: 'ok', usage: reply.usage, latencyMs });
    } catch (error) {
      throw new AppError('unavailable', 'the embedding call could not be recorded, so its output is withheld', { code: 'model.ledger_unavailable', cause: error });
    }
    log.info('model call', {
      event: 'model.call', outcome: 'ok', resourceType: 'model_call', resourceId: base.callId, dependency: provider.route.name, durationMs: latencyMs,
      count: input.texts.length,
    });
    return { vectors: reply.vectors, model: reply.model, route: provider.route.name, usage: reply.usage, latencyMs };
  };

  /**
   * One piece of a recording (D318): only under the carve-out (62.5), as a document is; within the
   * route's piece bound; one slot; recorded with its audio's length and the carve-out's audit event
   * before the segments are returned. The prompt hash covers the piece's type, size and place in
   * the recording, never its audio.
   */
  const transcribe = async (input: ParsedInput<typeof transcribeAudio>['body'], ctx: HandlerContext) => {
    const log = ctx.logger;
    const caller = ledgerCaller(ctx.caller);
    const provider = providerFor('transcription');
    const { route } = provider;
    const audio = Buffer.from(input.audio.contentBase64, 'base64');
    const base: Base = {
      callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role: 'transcription', requestType: 'transcription',
      route, model: route.model,
      promptHash: createHash('sha256').update(`transcription\n${route.languages.join(',')}\n${input.audio.mediaType}\n${audio.length}\n${input.startMs}\n${input.durationMs}`, 'utf8').digest(),
      engagementId: undefined, taskId: undefined, audioMs: input.durationMs,
      extraction: { siloId: input.siloId, fileId: input.fileId, mediaType: input.audio.mediaType, byteCount: audio.length },
    };
    const refusal = (audio.length > route.maxChunkBytes
      ? { category: 'length_bound' as const, error: refuse.bound('transcription_piece_bytes', route.maxChunkBytes, { bytes: audio.length }) }
      : undefined)
      ?? await carveOutRefusal(deps.databases, ctx.request.organisationId!, input.siloId, input.fileId, 'transcription');
    if (refusal !== undefined) return refused(base, refusal, log);
    const slot = await waitForSlot(deps.slots, base.request.organisationId!, base.callId, route.timeoutMs + LEASE_MARGIN_MS, deps.config.slotWaitMs ?? 0);
    if (!('release' in slot)) {
      return refused(base, {
        category: 'concurrency_bound',
        error: new AppError('capacity', `refused: the ${slot.bound} bound of ${slot.limit} calls in flight is reached; retry shortly`, {
          code: `bound.${slot.bound}`, details: { bound: slot.bound, limit: slot.limit }, retryAfterSeconds: 1,
        }),
      }, log);
    }
    const started = performance.now();
    let reply: TranscribeReply | undefined;
    let failure: unknown;
    try {
      reply = await provider.transcribe({ audio, mediaType: input.audio.mediaType, signal: ctx.signal });
    } catch (error) {
      failure = error;
    }
    const latencyMs = Math.round(performance.now() - started);
    await slot.release().catch((error: unknown) => {
      log.failure('a model call slot could not be released; its lease will expire', error, { event: 'model.slot_release_failed' });
    });
    if (reply === undefined) {
      const error = isAppError(failure) ? failure : new AppError('internal', 'the transcription call failed', { code: 'model.call_failed', cause: failure });
      await record(base, { outcome: 'error', reasonCode: error.code, latencyMs }).catch((ledgerError: unknown) => {
        log.failure('a failed transcription call could not be recorded', ledgerError, { event: 'model.ledger_failed', resourceId: base.callId });
      });
      throw error;
    }
    try {
      await record({ ...base, model: reply.model }, { outcome: 'ok', latencyMs });
    } catch (error) {
      throw new AppError('unavailable', 'the transcription call could not be recorded, so its output is withheld', { code: 'model.ledger_unavailable', cause: error });
    }
    log.info('model call', {
      event: 'model.call', outcome: 'ok', resourceType: 'model_call', resourceId: base.callId, dependency: route.name, durationMs: latencyMs,
      count: reply.segments.length,
    });
    return { callId: base.callId, segments: reply.segments, language: reply.language ?? null, model: reply.model, route: route.name, latencyMs };
  };

  return {
    embed,
    transcribe,
    transcriptionRoute() {
      const route = deps.providers.get('transcription')?.route;
      if (route === undefined) return { configured: false as const };
      return {
        // A transcription route is never Claude's (config refuses it), so its provider is one of these two.
        configured: true as const, route: route.name, provider: route.provider as 'vertex_ai' | 'self_hosted', chunkMs: route.chunkSeconds * 1000, overlapMs: Math.round(route.overlapSeconds * 1000),
        maxChunkBytes: route.maxChunkBytes, codecs: [...TRANSCRIPTION_CODECS[route.provider]], languages: route.languages,
      };
    },
    async call(input, ctx) {
      if (!ROLE_CALLERS[input.role].includes(ctx.caller)) {
        throw new AppError('forbidden', `${ctx.caller} may not use the ${input.role} role`, {
          code: 'model.role_not_permitted', details: { caller: ctx.caller, role: input.role },
        });
      }
      const caller = ledgerCaller(ctx.caller);
      const provider = providerFor(input.role);
      const check = outputCheck(input.output.schema);
      const prompt = assemblePrompt({
        role: input.role, instructions: input.instructions, vocabulary: input.vocabulary, question: input.question,
        context: input.context, findingsSummary: input.findingsSummary, output: input.output, cache: input.cache,
      });
      // ENG-783: a vocabulary holding records' values (held) names where they come from, each letting Silo's AI read its
      // records: checked here, whatever the caller says, and recorded as its own kind of call.
      const holds = (input.vocabulary.objectTypes ?? []).some((t) => t.properties.some((p) => (p.held ?? []).length > 0));
      if (holds && (input.recordValuesFrom === undefined || input.recordValuesFrom.length === 0)) {
        throw new AppError('validation', 'refused: the vocabulary holds records\' values and names no system they come from; nothing was sent', { code: 'model.record_values_undeclared' });
      }
      if (holds) {
        const off = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
          for (const id of input.recordValuesFrom!) if ((await connectionRepo.findById(db, id))?.aiReadsText !== true) return id;
          return undefined;
        }, { readOnly: true });
        if (off !== undefined) {
          throw new AppError('forbidden', 'refused: Silo\'s AI is not to read this system\'s records (its super admin switched it off); nothing was sent', { code: 'model.ai_text_off' });
        }
      }
      const base: Base = {
        callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role: input.role, requestType: holds ? 'planning_values' : 'vocabulary',
        route: provider.route, model: provider.route.model, promptHash: prompt.hash, engagementId: input.engagementId, taskId: input.taskId,
      };
      const tokens = tokensBound(provider, input.maxOutputTokens);
      const refusal = findingsRefusal(input.findingsSummary)
        ?? outputSchemaRefusal(input.output.schema)
        ?? redactionRefusal({
          instructions: input.instructions, vocabulary: input.vocabulary, question: input.question, context: input.context,
          findingsSummary: input.findingsSummary, output: input.output,
        })
        ?? (prompt.bytes > config.maxRequestBytes
          ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes: prompt.bytes }) }
          : undefined)
        ?? tokens.refusal;
      if (refusal) return refused(base, refusal, ctx.logger);
      return send(base, provider, prompt, tokens.tokens, ctx, check, undefined, input.effort);
    },

    async extract(input, ctx) {
      const caller = ledgerCaller(ctx.caller);
      const provider = providerFor('document_extraction');
      const { mediaType } = input.document;
      if (!provider.route.documentMediaTypes.includes(mediaType)) {
        throw new AppError('validation', `this cell's extraction route does not read ${mediaType}`, {
          code: 'model.media_type_unsupported', details: { mediaType },
        });
      }
      const check = outputCheck(input.output.schema);
      const data = Buffer.from(input.document.contentBase64, 'base64');
      const prompt = assemblePrompt({
        role: 'document_extraction', instructions: input.instructions, output: input.output, document: { mediaType, bytes: data.length },
      });
      const base: Base = {
        callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role: 'document_extraction',
        requestType: 'document_extraction', route: provider.route, model: provider.route.model, promptHash: prompt.hash,
        extraction: { siloId: input.siloId, fileId: input.fileId, mediaType, byteCount: data.length },
      };
      const tokens = tokensBound(provider, input.maxOutputTokens);
      const refusal = outputSchemaRefusal(input.output.schema)
        // The document is the carve-out and is not scanned; everything around it is.
        ?? redactionRefusal({ instructions: input.instructions, output: input.output })
        ?? (prompt.bytes > config.maxRequestBytes
          ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes: prompt.bytes }) }
          : undefined)
        ?? (data.length > config.maxDocumentBytes
          ? { category: 'length_bound' as const, error: refuse.bound('model_document_bytes', config.maxDocumentBytes, { bytes: data.length }) }
          : undefined)
        ?? tokens.refusal
        ?? await carveOutRefusal(deps.databases, ctx.request.organisationId!, input.siloId, input.fileId, 'document extraction');
      if (refusal) return refused(base, refusal, ctx.logger);
      return send(base, provider, prompt, tokens.tokens, ctx, check, { mediaType, data });
    },

    /**
     * D381: values read from records' text for a question. The records go as one plain-text document through the
     * extraction route, under its bounds, the output checked and the call recorded as record_extraction; only from
     * connections whose super admin has not switched it off, checked here whatever the caller says.
     */
    /** D389: records' text embedded under the carve-out (see embedRecords); a query as any query is. */
    async embedRecords(input, ctx) {
      if (input.task === 'query') return embed({ texts: input.texts, task: 'query' }, ctx);
      const off = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        for (const id of input.connectionIds) {
          const c = await connectionRepo.findById(db, id);
          if (c === undefined || !c.aiReadsText) return id;
        }
        return undefined;
      }, { readOnly: true });
      if (off !== undefined) {
        throw new AppError('forbidden', 'refused: Silo\'s AI is not to read this system\'s text (its super admin switched it off); nothing was sent', { code: 'model.ai_text_off' });
      }
      return embed({ texts: input.texts, task: 'document' }, ctx, true);
    },

    async extractRecords(input, ctx) {
      const caller = ledgerCaller(ctx.caller);
      const provider = providerFor('document_extraction');
      if (!provider.route.documentMediaTypes.includes('text/plain')) {
        throw new AppError('validation', 'this cell\'s extraction route does not read text', { code: 'model.media_type_unsupported', details: { mediaType: 'text/plain' } });
      }
      // One query at a time: a transaction's client runs one.
      const off = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        for (const id of input.connectionIds) {
          const c = await connectionRepo.findById(db, id);
          if (c === undefined || !c.aiReadsText) return id;
        }
        return undefined;
      }, { readOnly: true });
      if (off !== undefined || input.connectionIds.length === 0) {
        throw new AppError('forbidden', 'refused: Silo\'s AI is not to read this system\'s text (its super admin switched it off); nothing was sent', {
          code: 'model.ai_text_off',
        });
      }
      // D399: a text read with this model for these values while results are kept is not sent again; only the rest go.
      const keyOf = (text: string) => aiReadKeys.key(ctx.request.organisationId!, {
        hash: sha256Hex(canonicalJson({ model: provider.route.model, fields: input.fields, text })),
      });
      const known = new Map<string, Record<string, z.core.util.JSONType>>();
      if (deps.reads !== undefined && !input.fresh) {
        for (const r of input.records) {
          try {
            const held = await deps.reads.read(aiReadKeys, keyOf(r.text));
            if (held !== undefined && input.fields.every((f) => f.name in held)) known.set(r.ref, held as Record<string, z.core.util.JSONType>);
          } catch {
            // Kept reads are a convenience: unreachable, the text is read again.
          }
        }
      }
      const unread = input.records.filter((r) => !known.has(r.ref));
      if (unread.length === 0) {
        return { model: provider.route.model, records: input.records.map((r) => ({ ref: r.ref, values: known.get(r.ref)! })) };
      }
      const nullable = (type: string) => (type === 'integer' ? z.int() : type === 'decimal' ? z.number() : type === 'boolean' ? z.boolean() : z.string().max(1_000)).nullable();
      const schema = z.object({
        records: z.array(z.object({ ref: z.string(), values: z.object(Object.fromEntries(input.fields.map((f) => [f.name, nullable(f.type)]))) })),
      });
      const output = outputSpec('RecordValues', schema);
      const instructions = [
        'These are records from the organisation\'s own systems, each beginning "Record" and its reference, its properties labelled.',
        'For every record, read the values below from that record\'s text alone, and give one entry with its reference.',
        'Give null where the text does not state a value. Never guess, compute, convert or carry a value from one record to another.',
        'Amounts are numbers without a currency sign; dates are written YYYY-MM-DD.',
        'Values:',
        ...input.fields.map((f) => `- ${f.name} (${f.type}): ${f.find}`),
      ].join('\n');
      const data = Buffer.from(unread.map((r) => `Record ${r.ref}\n${r.text}`).join('\n\n---\n\n'), 'utf8');
      const check = outputCheck(output.schema);
      const prompt = assemblePrompt({ role: 'document_extraction', instructions, output, document: { mediaType: 'text/plain', bytes: data.length } });
      const base: Base = {
        callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role: 'document_extraction',
        requestType: 'record_extraction', route: provider.route, model: provider.route.model, promptHash: prompt.hash,
      };
      const tokens = tokensBound(provider, undefined);
      const refusal = (prompt.bytes > config.maxRequestBytes
        ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes: prompt.bytes }) }
        : undefined)
        ?? (data.length > config.maxDocumentBytes
          ? { category: 'length_bound' as const, error: refuse.bound('model_document_bytes', config.maxDocumentBytes, { bytes: data.length }) }
          : undefined)
        ?? tokens.refusal;
      if (refusal) return refused(base, refusal, ctx.logger);
      const result = await send(base, provider, prompt, tokens.tokens, ctx, check, { mediaType: 'text/plain', data });
      const parsed = schema.parse(result.output);
      const refs = new Set(unread.map((r) => r.ref));
      const fresh = parsed.records.filter((r) => refs.has(r.ref)).map((r) => ({ ref: r.ref, values: r.values as Record<string, z.core.util.JSONType> }));
      if (deps.reads !== undefined) {
        for (const r of fresh) {
          const text = unread.find((u) => u.ref === r.ref)!.text;
          try {
            await deps.reads.put(aiReadKeys, keyOf(text), r.values);
          } catch {
            // Not kept: read again next time.
          }
        }
      }
      return { model: result.model, records: [...input.records.filter((r) => known.has(r.ref)).map((r) => ({ ref: r.ref, values: known.get(r.ref)! })), ...fresh] };
    },

    /**
     * An answer put into words for its asker (2026-12-02): its first page as one plain-text document through the extraction
     * route, under its bounds, the output checked and the call recorded as result_narrative; only from connections whose
     * super admin has not switched Silo's AI reading their records off, checked here whatever the caller says.
     */
    async narrateResult(input, ctx) {
      const caller = ledgerCaller(ctx.caller);
      // Reasoning across answers on the strongest route where the cell has one; describing on the extraction route.
      const reasoning = input.mode === 'reason';
      const role: ModelRole = reasoning && deps.providers.has('compile_advanced') ? 'compile_advanced' : 'document_extraction';
      const provider = providerFor(role);
      if (!provider.route.documentMediaTypes.includes('text/plain')) {
        throw new AppError('validation', 'this cell\'s extraction route does not read text', { code: 'model.media_type_unsupported', details: { mediaType: 'text/plain' } });
      }
      const off = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
        for (const id of input.connectionIds) {
          const c = await connectionRepo.findById(db, id);
          if (c === undefined || !c.aiReadsText) return id;
        }
        return undefined;
      }, { readOnly: true });
      if (off !== undefined) {
        throw new AppError('forbidden', 'refused: Silo\'s AI is not to read this system\'s records (its super admin switched it off); nothing was sent', {
          code: 'model.ai_text_off',
        });
      }
      const output = outputSpec('ResultNarrative', resultNarrative);
      const instructions = reasoning ? [
        'These are answers Silo worked out from the organisation\'s own systems: the one a person asked for, then the related ones Silo asked to',
        'look into it, each with its question, the facts Silo computed from its records, and the records. Reason them through together for that',
        'person, as a sharp analyst briefing a leadership team who must decide what to do today. British English, plain words.',
        'headline: the conclusion in one sentence: what is going on and why it matters.',
        'paragraphs: three to five short paragraphs of reasoning. Connect the answers: what in one explains or confirms another; how many and who are',
        'exposed, and what it costs or risks where the answers give amounts; the likely cause, saying how strong the evidence is and that it is',
        'likely, never certain; what would happen if nothing is done. Lead with what matters most.',
        'evidence: four to eight facts the reasoning rests on, each naming the question whose answer it came from.',
        'actions: three to five things to do next, most urgent first, each concrete (who or what, and why).',
        'caveats: one to three things the answers cannot tell, and what would settle each.',
        'observations: up to four further things worth knowing. followUps: three questions to ask Silo next.',
        'Take every count, total, average, share, earliest and latest from the facts Silo computed, word for word in number; never count, add up or',
        'work out a figure yourself, and never invent a figure, a record or a name. Never mention columns, rows, JSON or Silo\'s internals.',
      ].join('\n') : [
        'This is an answer Silo worked out from the organisation\'s own systems for a question one of its people asked: what it is about, its columns and its rows.',
        'Put it into words for that person, so they can discuss it with colleagues: a business reader, not a technical one. British English.',
        'headline: the answer in one sentence, naming the leading figures.',
        'paragraphs: two to four short paragraphs on what the answer shows: how the figures compare (largest and smallest, shares of the total, gaps),',
        'how they change over time where there are dates, what is unusual, and what it may mean for the business. Where you offer a possible reason,',
        'say it is possible, never that it is so.',
        'observations: the three to six things that stand out, one line each.',
        'followUps: three questions the person could ask Silo next about the same data, written as they would ask them.',
        'Use only what the answer states. Silo gives facts it computed from the records first: take every count, total, average, share, earliest and',
        'latest from those facts, word for word in number, and never count, add up or work out a figure yourself. Quote figures exactly as given',
        '(amounts with their currency); never invent a figure, a record or a name. Keep sentences plain: one point each. Where the answer says it',
        'shows only part of the records, say so. Never mention columns, rows, JSON or Silo\'s internals: speak of the things themselves.',
      ].join('\n');
      const data = Buffer.from(`${input.question === undefined ? '' : `The question: ${input.question}\n\n`}${input.answer}`, 'utf8');
      const check = outputCheck(output.schema);
      const prompt = assemblePrompt({ role, instructions, output, document: { mediaType: 'text/plain', bytes: data.length } });
      const base: Base = {
        callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role,
        requestType: 'result_narrative', route: provider.route, model: provider.route.model, promptHash: prompt.hash,
      };
      const tokens = tokensBound(provider, undefined);
      const refusal = (prompt.bytes > config.maxRequestBytes
        ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes: prompt.bytes }) }
        : undefined)
        ?? (data.length > config.maxDocumentBytes
          ? { category: 'length_bound' as const, error: refuse.bound('model_document_bytes', config.maxDocumentBytes, { bytes: data.length }) }
          : undefined)
        ?? tokens.refusal;
      if (refusal) return refused(base, refusal, ctx.logger);
      const result = await send(base, provider, prompt, tokens.tokens, ctx, check, { mediaType: 'text/plain', data });
      return { model: result.model, narrative: resultNarrative.parse(result.output) };
    },

    async nameFields(input, ctx) {
      const caller = ledgerCaller(ctx.caller);
      const role: ModelRole = 'document_extraction';
      const provider = providerFor(role);
      if (!provider.route.documentMediaTypes.includes('text/plain')) {
        throw new AppError('validation', 'this cell\'s extraction route does not read text', { code: 'model.media_type_unsupported', details: { mediaType: 'text/plain' } });
      }
      // Codes are the system's records: only where its super admin has not switched Silo's AI reading them off.
      if (input.objects.some((o) => o.codes.length > 0)) {
        const on = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await connectionRepo.findById(db, input.connectionId))?.aiReadsText === true,
          { readOnly: true });
        if (!on) {
          throw new AppError('forbidden', 'refused: Silo\'s AI is not to read this system\'s records (its super admin switched it off); nothing was sent', { code: 'model.ai_text_off' });
        }
      }
      const output = outputSpec('FieldNaming', fieldNaming);
      // D417: every example here is from a line of business in neither of the benchmark's companies (a hospital, a bank, a
      // carrier, an insurer, a payroll), so a benchmark result is never the prompt's own examples coming back.
      const instructions = [
        'These are the tables and columns of one of an organisation\'s systems, as its database names them, and the codes some columns hold.',
        'Older systems abbreviate (ADM_DT, EMP_NO, CONSGN_WT, POL_PREM) and code (a status A or L, a priority P1 or P2). Say what they mean, for a',
        'business reader, in British English.',
        'record: where the table\'s name is abbreviated or unclear (ADM_EPI, CONSGN, POL_HDR), what one of its records is, singular and plural, in',
        'plain words ("Admission" and "Admissions", "Consignment", "Policy"); leave it out where the table is named plainly.',
        'names: for each column whose name is abbreviated or unclear, its name in plain words, as short as is clear ("Admitted on",',
        '"Employee number", "Consignment weight", "Policy premium"). Leave out columns already named plainly (ward, account_number).',
        'codes: for each column listed with codes, what each code means, in a word or two, lower case unless a proper name ("active", "lapsed",',
        '"urgent", "declined with reasons", "France"). Work it out in this order. First, what the table is for (from its name and all its columns):',
        'a policy, a claim, a consignment, an admission. Then what the column is in that record\'s life: a status, a decision, a severity, a type.',
        'Then each code as a step in that life, read together with the other codes in the same column, and with how many records hold each (the code',
        'most records hold is usually the settled state: settled, delivered, discharged). A policy status holding A and L is active and lapsed; an',
        'underwriting decision ACC, REF and DEC is accepted, referred and declined; a claim\'s status holding REG, ASM and SET is registered, being',
        'assessed and settled (in a claim\'s life ASM is the assessment, not an assembly); a consignment\'s status holding only POD is proof of',
        'delivery. Never read a code by a meaning that belongs to another kind of record than the table\'s.',
        // D417: on an unfamiliar industry's systems it left most codes without a meaning, even plain ones.
        'Read the codes in the light of the organisation\'s line of business, from its and the system\'s names (a bank\'s account types C and S are',
        'current and savings; a carrier\'s shipment statuses DLV and RTS are delivered and returned to sender; a severity or priority 1, 2, 3 runs from',
        'the most severe down). Give the most likely meaning of every code you have a reasonable basis for: a person confirms or corrects each one, so a',
        'likely reading saves them work. Leave out only a code you have no basis for at all. A column whose values are another table\'s keys (account',
        'numbers, branch codes) is not a list of codes: leave it out.',
      ].join('\n');
      const text = fieldNamingDocument(input);
      const data = Buffer.from(text, 'utf8');
      const check = outputCheck(output.schema);
      const prompt = assemblePrompt({ role, instructions, output, document: { mediaType: 'text/plain', bytes: data.length } });
      const base: Base = {
        callId: uuidv7(), correlationId: ctx.correlationId, request: ctx.request, caller, role,
        requestType: 'field_naming', route: provider.route, model: provider.route.model, promptHash: prompt.hash,
      };
      const tokens = tokensBound(provider, undefined);
      const refusal = (prompt.bytes > config.maxRequestBytes
        ? { category: 'length_bound' as const, error: refuse.bound('model_request_bytes', config.maxRequestBytes, { bytes: prompt.bytes }) }
        : undefined) ?? tokens.refusal;
      if (refusal) return refused(base, refusal, ctx.logger);
      const result = await send(base, provider, prompt, tokens.tokens, ctx, check, { mediaType: 'text/plain', data });
      return { model: result.model, naming: fieldNaming.parse(result.output) };
    },
  };
}

// The carve-out applies to a live import Silo (not being purged or disabled; one still
// 'provisioning' takes files before the federated engine can plan against it) whose carve-out
// a holder of silo.enable acknowledged, and to a file imported into it that is not tabular
// (spec 62.5). A recording is sent under it as a document is (D318).
async function carveOutRefusal(databases: Databases, organisationId: string, siloId: string, fileId: string,
  what: 'document extraction' | 'transcription'): Promise<Refusal | undefined> {
  const reason = await inTransaction(databases.pool('control'), { organisationId }, async (db) => {
    const silo = await siloRepo.findById(db, siloId);
    if (silo === undefined || silo.kind !== 'import' || silo.status === 'purging' || silo.status === 'disabled') return 'not_an_active_import_silo';
    if (silo.carveoutAcknowledgedAt === null) return 'carveout_not_acknowledged';
    const file = await siloFileRepo.findById(db, fileId);
    if (file === undefined || file.siloId !== siloId || file.status === 'purged') return 'file_not_in_silo';
    if (file.contentClass === 'tabular') return 'tabular_file';
    return undefined;
  }, { readOnly: true });
  if (reason === undefined) return undefined;
  return {
    category: 'extraction_not_enabled',
    error: new AppError('forbidden', `refused: ${what} is not enabled for this file (${reason}); nothing was sent`, {
      code: 'model.extraction_not_enabled', details: { reason },
    }),
  };
}

type Parsed = { ok: true; value: z.core.util.JSONType } | { ok: false; issues: number; first?: string };

// The output as the endpoint returned it, checked and never repaired.
function parseOutput(reply: ModelReply, check: z.ZodType): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(reply.text);
  } catch {
    return { ok: false, issues: 1, first: reply.finish === 'length' ? 'json: cut off at the length bound' : 'json: not parseable' };
  }
  const checked = check.safeParse(json);
  // The first issue's place in the schema and its kind: field names and positions, never a value.
  if (!checked.success) {
    const issue = checked.error.issues[0];
    return { ok: false, issues: checked.error.issues.length, first: issue === undefined ? 'unknown' : `${issue.path.join('.') || '(root)'}: ${issue.code}` };
  }
  return { ok: true, value: json as z.core.util.JSONType };
}
