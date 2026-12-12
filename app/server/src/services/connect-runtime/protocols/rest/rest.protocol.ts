// The REST protocol engine (spec 14.4, 14.5). Generic: the manifest says where an object is
// read, how the records sit in a response (JSONata), how a field is found in a record, how
// pushdown changes the request (CEL patches), how a page leads to the next (CEL), and what
// a failure means. The engine sends each request through the credential service, which
// places the secret; it never sees one.
//
// A published file (CSV, XML, NDJSON, fixed width, zipped or gzipped; D306) is read the same
// way once feed.protocol.ts has decoded its body.
//
// Paging stops when the expression returns null, or refuses when it would go past the
// manifest's page bound. Rows past the step's bound are refused, never truncated. A token
// that expired is refreshed once, under the OAuth engine's lock, and the request retried.
//
// D362, request chains: one request may depend on another's answer. Setup steps run first and
// keep a value each (who the connection is, its tenant, an export once it is ready) for the
// requests after them; each steps ask about every record a page gave (its details, or its
// children over pages of their own) and merge the answer in. Every request still goes through
// the credential service, on the manifest's host only, within its rate limits.
//
// D363, code: for what neither says, sandboxed code turns a page's records into the object's
// records and may ask for further requests, which the engine sends as it sends its own. The code
// reaches nothing itself: no network, file, secret or clock but the read's.

import { createHash } from 'node:crypto';
import type { PreparedRequest } from '../../../../contracts/credential/connectionCredential.contract.ts';
import type { z } from 'zod';
import {
  codeOutput, type CelExpression, type codeRequest, type EachStep, type ErrorMeaning, type ManifestField, type ManifestObject, type RequestPatch, type RequestTemplate,
  type SetupStep, type SourceCode,
} from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit } from '../../../../contracts/connect/step.contract.ts';
import { AppError, isAppError } from '../../../../utils/errors.util.ts';
import { runSandboxed } from '../../../../utils/sandbox.util.ts';
import { sleep } from '../../../../utils/time.util.ts';
import { parseLinkHeader } from '../../../expression-evaluator/library.service.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import { restPatches } from '../../../pushdown-compiler/compile.service.ts';
import {
  checkDeadline, classify, coerce, getPath, limited, rowsBound, SourceError, withRetries, type ErrorInput, type ProtocolEngine, type ReadContext, type Row,
} from '../../engine.service.ts';
import { decodeFeed, isFeed } from './feed.protocol.ts';
import { providerWords } from '../../../../utils/signInFault.util.ts';

/** HTTP's own meanings, after the manifest's rules (spec 14.5 errors.defaults: http_standard). */
const RATE_LIMIT_WORDS = /rate[\s_-]?limit|ratelimit|quota exceeded|too many requests/i;

export function httpStandard(input: ErrorInput): ErrorMeaning | undefined {
  const { status } = input;
  if (status >= 200 && status < 300) return undefined;
  // A 403 that says it is a rate or quota limit is one (Google's rateLimitExceeded, GitHub's "API rate limit exceeded"):
  // waited out and retried, never taken for a refused sign-in.
  if (status === 403 && (input.headers['x-ratelimit-remaining'] === '0' || RATE_LIMIT_WORDS.test(input.text ?? ''))) return 'rate_limit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 409 || status === 412) return 'conflict';
  if (status === 413 || status === 414) return 'bounds';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'upstream';
  if (status >= 400) return 'validation';
  return 'upstream'; // 1xx and 3xx: redirects are never followed
}

export interface Request {
  method: PreparedRequest['method'];
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  /** D437: a plain body instead of JSON (an import job's CSV). */
  text?: NonNullable<PreparedRequest['text']> | undefined;
}

/** D362: what a chained request's path may also name: the setup steps' values, and the record an each step asks about. */
export interface ChainScope { vars?: Record<string, unknown>; record?: unknown }

export const expandPath = (path: string, params: Record<string, string>, chain?: ChainScope): string =>
  path.replace(/\{params\.([a-z][a-z0-9_]*)\}/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new AppError('validation', 'the connection is missing a parameter the request needs', { code: 'connection.parameter_missing', details: { parameter: name } });
    }
    return encodeURIComponent(value);
  }).replace(/\{(vars|record)\.([^{}]+)\}/g, (whole, scope: 'vars' | 'record', at: string) => {
    if (chain === undefined) return whole;
    const value = getPath(scope === 'vars' ? chain.vars : chain.record, at);
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new AppError('validation', `the request needs ${scope}.${at}, which is missing or not a single value`, {
        code: 'connect.chain_value_missing', details: { value: `${scope}.${at}` },
      });
    }
    return encodeURIComponent(String(value));
  });

const queryText = (value: string | number | boolean): string => String(value);

export function applyPatch(request: Request, patch: RequestPatch, params: Record<string, string>, chain?: ChainScope): Request {
  const next: Request = { ...request, query: { ...request.query }, headers: { ...request.headers } };
  if (patch.path !== undefined) next.path = expandPath(patch.path, params, chain);
  for (const [key, value] of Object.entries(patch.query ?? {})) {
    if (value === null) delete next.query[key];
    else next.query[key] = queryText(value);
  }
  for (const [key, value] of Object.entries(patch.headers ?? {})) {
    if (value === null) delete next.headers[key.toLowerCase()];
    else next.headers[key.toLowerCase()] = value;
  }
  if (patch.body !== undefined) {
    const base = typeof next.body === 'object' && next.body !== null && !Array.isArray(next.body) ? next.body as Record<string, unknown> : {};
    next.body = { ...base, ...patch.body };
  }
  return next;
}

function initial(request: RequestTemplate, params: Record<string, string>, chain?: ChainScope): Request {
  return {
    method: request.method,
    path: expandPath(request.path, params, chain),
    query: Object.fromEntries(Object.entries(request.query).map(([k, v]) => [k, queryText(v)])),
    headers: Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v])),
    body: request.body,
  };
}

/** D362: a chained request from its template and its patch, the patch evaluated over params, vars and the record. */
async function chained(ctx: ReadContext, template: RequestTemplate, patch: CelExpression | undefined, chain: ChainScope): Promise<Request> {
  const request = initial(template, ctx.params, chain);
  if (patch === undefined) return request;
  const change = await compileExpression('chain.patch', 'cel', patch.cel)
    .evaluate({ params: ctx.params, vars: chain.vars ?? {}, record: chain.record ?? null }, ctx.now) as RequestPatch;
  return applyPatch(request, change, ctx.params, chain);
}

const responseView = (r: { status: number; headers: Record<string, string>; body: unknown }) => ({ status: r.status, headers: r.headers, body: r.body });
const requestView = (r: Request) => ({ method: r.method, path: r.path, query: r.query, headers: r.headers, body: r.body ?? null });

function tooManyPages(limit: number): AppError {
  return new AppError('bounds', 'the source has more pages than the manifest allows one read; refused rather than returned in part', {
    code: 'connect.max_pages', details: { bound: 'max_pages', limit },
  });
}

/**
 * D362: the setup steps in order, each value kept for the steps and requests after it. A step
 * with until is asked again, waiting its interval, until the source says it is ready; one never
 * ready within its attempts, or past the read's wall time, is refused.
 */
async function runSetup(ctx: ReadContext, steps: readonly SetupStep[]): Promise<Record<string, unknown>> {
  const vars: Record<string, unknown> = {};
  for (const step of steps) {
    const request = await chained(ctx, step.request, step.patch, { vars });
    const ask = async () => {
      const r = await withRetries(ctx, () => sendOnce(ctx, request));
      ctx.stats.pages += 1;
      return r;
    };
    let response = await ask();
    if (step.until !== undefined) {
      const ready = compileExpression('chain.until', 'cel', step.until.ready.cel);
      for (let attempt = 1; ; attempt++) {
        if (await ready.evaluate({ response: responseView(response), attempt, params: ctx.params, vars }, ctx.now) === true) break;
        if (attempt >= step.until.maxAttempts) {
          throw new AppError('bounds', `the source was not ready after ${attempt} attempts`, {
            code: 'connect.setup_not_ready', details: { step: step.name, attempts: attempt },
          });
        }
        const wait = step.until.intervalSeconds * 1000;
        if (performance.now() + wait >= ctx.deadline) checkDeadline({ ...ctx, deadline: 0 });
        await sleep(wait, ctx.signal);
        response = await ask();
      }
    }
    vars[step.name] = await compileExpression('chain.value', 'jsonata', step.value.jsonata)
      .evaluate({ input: response.body, headers: response.headers, params: ctx.params, vars }, ctx.now) ?? null;
  }
  return vars;
}

/** One record through an each step: its record (details merged), its records (children, over pages), or none. */
async function eachRecord(ctx: ReadContext, step: EachStep, record: unknown, vars: Record<string, unknown>): Promise<unknown[]> {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new AppError('validation', 'an each step asks about records that are objects', { code: 'connect.each_record_shape' });
  }
  const chain = { vars, record };
  let request = await chained(ctx, step.request, step.patch, chain);
  const merge = compileExpression('chain.merge', 'jsonata', step.merge.jsonata);
  const next = step.paging === undefined ? undefined : compileExpression('paging.next', 'cel', step.paging.next.cel);
  const out: unknown[] = [];
  for (let page = 1; ; page++) {
    let response;
    try {
      response = await withRetries(ctx, () => sendOnce(ctx, request));
    } catch (error) {
      // Gone between the list and this request: dropped, as the manifest says.
      if (error instanceof SourceError && error.meaning === 'not_found' && step.onMissing === 'drop' && page === 1) return [];
      throw error;
    }
    ctx.stats.pages += 1;
    const merged = await merge.evaluate({ input: response.body, record, headers: response.headers, params: ctx.params, vars }, ctx.now);
    const found = Array.isArray(merged) ? merged : merged === null ? [] : [merged];
    out.push(...found);
    if (out.length > ctx.maxRows) throw rowsBound(ctx);
    if (next === undefined) return out;
    const patch = await next.evaluate({
      request: requestView(request), response: responseView(response),
      page: { number: page, records: found.length, received: out.length },
      links: response.headers['link'] === undefined ? {} : parseLinkHeader(response.headers['link']),
      params: ctx.params, vars, record,
    }, ctx.now) as RequestPatch | null;
    if (patch === null) return out;
    if (page >= step.paging!.maxPages) throw tooManyPages(step.paging!.maxPages);
    request = applyPatch(request, patch, ctx.params, chain);
  }
}

/** Items through fn, at most width at once, in order; after a failure no more are started. */
async function mapBounded<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let at = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (!failed && at < items.length) {
      const i = at++;
      try {
        out[i] = await fn(items[i]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  return out;
}

/** D363: a request the code asked for, sent as any other; a refusal the source gives is the code's to read, not the read's failure. */
async function codeAsk(ctx: ReadContext, asked: z.output<typeof codeRequest>): Promise<{ request: ReturnType<typeof requestView>; status: number; headers: Record<string, string>; body: unknown }> {
  const request: Request = {
    method: asked.method, path: expandPath(asked.path, ctx.params),
    query: Object.fromEntries(Object.entries(asked.query).map(([k, v]) => [k, queryText(v)])),
    headers: Object.fromEntries(Object.entries(asked.headers).map(([k, v]) => [k.toLowerCase(), v])),
    body: asked.body,
  };
  try {
    const response = await withRetries(ctx, () => sendOnce(ctx, request));
    ctx.stats.pages += 1;
    return { request: requestView(request), ...responseView(response) };
  } catch (error) {
    if (error instanceof SourceError && CODE_READS.has(error.meaning)) {
      ctx.stats.pages += 1;
      return { request: requestView(request), status: Number(error.details['status'] ?? 0), headers: {}, body: null };
    }
    throw error;
  }
}

// D363: what the code is told rather than the read refused: the source has no such record, refused one request, or found it in conflict.
const CODE_READS = new Set<ErrorMeaning>(['not_found', 'validation', 'conflict', 'bounds']);

/**
 * D363: a page through the connection's code: called with the page's records, then again with
 * the answers to the requests it asked for, until it asks for none; every round's records are
 * the page's. Its state is kept across rounds and pages. Its failures name their kind and line,
 * never its message, which could quote a value.
 */
async function throughCode(ctx: ReadContext, code: SourceCode, page: { request: Request; response: { status: number; headers: Record<string, string>; body: unknown }; records: unknown[] },
  vars: Record<string, unknown>, memory: { state: unknown }): Promise<unknown[]> {
  const width = Math.max(1, Math.min(ctx.manifest.limits.maxConcurrent ?? 4, 8));
  const out: unknown[] = [];
  let responses: unknown[] = [];
  for (let round = 1; ; round++) {
    checkDeadline(ctx);
    const result = await runSandboxed(code.language, code.source, {
      round, page: { request: requestView(page.request), response: responseView(page.response), records: page.records },
      responses, state: memory.state, params: ctx.params, vars,
    }, {
      now: ctx.now.getTime(),
      limits: { memoryBytes: 128 << 20, timeMs: Math.max(100, Math.min(5_000, Math.floor(ctx.deadline - performance.now()))), outputBytes: 32 << 20, logBytes: 16 << 10 },
    });
    if (!result.ok) {
      throw new AppError('upstream', `the connection's code failed (${result.kind}${result.line === undefined ? '' : `, line ${result.line}`})`, {
        code: 'connect.code_failed', details: { kind: result.kind, ...(result.line === undefined ? {} : { line: result.line }) },
      });
    }
    const parsed = codeOutput.safeParse(result.value);
    if (!parsed.success) {
      throw new AppError('upstream', 'the connection\'s code returned the wrong shape', {
        code: 'connect.code_output', details: { at: parsed.error.issues[0]?.path.join('.') ?? '', issue: parsed.error.issues[0]?.code ?? '' },
      });
    }
    const { records, requests, state } = parsed.data;
    if (state !== undefined) memory.state = state;
    out.push(...records);
    if (out.length > ctx.maxRows) throw rowsBound(ctx);
    if (requests.length === 0) return out;
    if (round >= code.maxRounds || requests.length > code.maxRequests) {
      throw new AppError('bounds', 'the connection\'s code asked for more requests than its manifest allows', {
        code: 'connect.code_requests', details: { bound: round >= code.maxRounds ? 'max_rounds' : 'max_requests', limit: round >= code.maxRounds ? code.maxRounds : code.maxRequests },
      });
    }
    responses = await mapBounded(requests, width, (r) => codeAsk(ctx, r));
  }
}

/**
 * D362: a page's records through the each steps, a few records at a time (the manifest's
 * concurrency, at most 8), stopping once the read has the rows it wants: a list of a thousand
 * identifiers read with a limit of ten asks for ten records' details, not a thousand.
 */
async function expandRecords(ctx: ReadContext, steps: readonly EachStep[], records: readonly unknown[], vars: Record<string, unknown>, wanted: number | null): Promise<unknown[]> {
  const width = Math.max(1, Math.min(ctx.manifest.limits.maxConcurrent ?? 4, 8));
  const out: unknown[] = [];
  for (let i = 0; i < records.length;) {
    // A page of many records is checked against the read's wall time between its batches, not only between pages.
    checkDeadline(ctx);
    // No more records than the rows still wanted: a record gives at least one, or is dropped.
    const take = wanted === null ? width : Math.max(1, Math.min(width, wanted - out.length));
    let batch: unknown[] = records.slice(i, i + take);
    i += take;
    for (const [n, step] of steps.entries()) {
      batch = (await mapBounded(batch, width, (record) => eachRecord(ctx, step, record, vars))).flat();
      // Between chained steps too (parents, their children, each child's details), no more rows
      // carried on than the read still wants, with room for a later step dropping some: a sample
      // of twenty neighbourhoods asks for twenty or forty neighbourhoods' details, not every one
      // of every force's (the UI walkthrough: data.police.uk).
      if (wanted !== null && n < steps.length - 1) batch = batch.slice(0, Math.max(1, (wanted - out.length) * 2));
    }
    out.push(...batch);
    if (out.length > ctx.maxRows) throw rowsBound(ctx);
    if (wanted !== null && out.length >= wanted) break;
  }
  return out;
}

export async function sendOnce(ctx: ReadContext, request: Request, options: { file?: true; conditional?: true } = {})
  : Promise<{ status: number; headers: Record<string, string>; body: unknown; bytes?: Buffer }> {
  const prepared: PreparedRequest = {
    method: request.method, path: request.path, query: request.query, headers: request.headers,
    ...(request.text !== undefined ? { text: request.text } : request.body === undefined ? {} : { body: request.body as never }),
    // A file (D306): its bytes come back whole, decoded by the feed reader, not parsed as JSON here.
    ...(options.file === true ? { binary: true as const } : {}),
  };
  let refreshed = false;
  for (;;) {
    checkDeadline(ctx);
    let response;
    try {
      response = await limited(ctx, () => ctx.send(prepared));
    } catch (error) {
      // The credential service saw the token expire before sending: refresh once.
      if (isAppError(error) && error.code === 'credential.token_expired' && !refreshed) {
        refreshed = true;
        await ctx.refresh();
        continue;
      }
      throw error;
    }
    let body: unknown = null;
    const bytes = options.file === true ? Buffer.from(response.body, response.encoding === 'base64' ? 'base64' : 'utf8') : undefined;
    const text = (bytes === undefined ? response.body : bytes.toString('utf8')).trim();
    if (text !== '' && (bytes === undefined || response.status < 200 || response.status >= 300)) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
        if (bytes === undefined && response.status >= 200 && response.status < 300) {
          throw new SourceError('upstream', { reason: 'response_not_json', status: response.status });
        }
      }
    }
    // D312: a conditional read of a file the server says has not changed.
    if (options.conditional === true && response.status === 304) return { status: 304, headers: response.headers, body: null, bytes: Buffer.alloc(0) };
    const error = await classify(ctx.manifest, { status: response.status, headers: response.headers, body, text, sqlstate: '' }, httpStandard, ctx.now);
    if (error === undefined) return { status: response.status, headers: response.headers, body, ...(bytes === undefined ? {} : { bytes }) };
    // A provider that rejects an expired token (not yet past its recorded expiry): refresh once.
    if (error.meaning === 'auth' && !refreshed && ctx.manifest.auth.strategy.startsWith('oauth2_')) {
      refreshed = true;
      await ctx.refresh();
      continue;
    }
    // D431: a refused sign-in carries what the system said, kept short and safe, for whose it is to put right.
    const said = error.meaning === 'auth' ? providerWords(body ?? text) : undefined;
    throw new SourceError(error.meaning, { status: response.status, ...(said === undefined ? {} : { said }) }, error.retryAfterMs);
  }
}

async function toRows(ctx: ReadContext, records: unknown[], fields: readonly ManifestField[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const record of records) {
    const row: Row = {};
    for (const field of fields) {
      const raw = field.value === undefined ? getPath(record, field.path ?? field.name)
        : await compileExpression('field', 'jsonata', field.value.jsonata).evaluate({ input: record, params: ctx.params }, ctx.now);
      row[field.name] = coerce(raw, field.type, ctx.stats);
    }
    rows.push(row);
  }
  return rows;
}

export const restEngine: ProtocolEngine = {
  async read(ctx, object: ManifestObject, native: PushdownSplit['native'], fields) {
    if (object.source.kind !== 'rest') throw new AppError('integrity', 'a REST object has a REST source', { code: 'manifest.source_kind' });
    const source = object.source;
    // D362: the values the read's requests need, read first.
    const vars = source.setup.length === 0 ? {} : await runSetup(ctx, source.setup);
    // D363: the code's state, across its rounds and the read's pages.
    const memory = { state: null as unknown };
    let request = await chained(ctx, source.request, source.patch, { vars });
    for (const patch of await restPatches(object, native, ctx.params, ctx.now)) request = applyPatch(request, patch, ctx.params, { vars });
    const records = compileExpression('records', 'jsonata', source.records.jsonata);
    const next = source.paging === undefined ? undefined : compileExpression('paging.next', 'cel', source.paging.next.cel);
    const maxPages = source.paging?.maxPages ?? 1;
    const limit = native.limit;
    const rows: Row[] = [];

    const file = isFeed(source);
    // D312: a published file read before is asked for only if it changed (If-None-Match, If-Modified-Since).
    const conditional = file ? ctx.conditional : undefined;
    if (conditional !== undefined) {
      request = { ...request, headers: { ...request.headers,
        ...(conditional.etag === undefined ? {} : { 'if-none-match': conditional.etag }),
        ...(conditional.lastModified === undefined ? {} : { 'if-modified-since': conditional.lastModified }) } };
    }
    for (let page = 1; ; page++) {
      const response = await withRetries(ctx, () => sendOnce(ctx, request, file ? { file: true, ...(page === 1 && conditional !== undefined ? { conditional: true as const } : {}) } : {}));
      ctx.stats.pages += 1;
      if (file && page === 1) {
        // Not modified, or the same bytes again from a server that keeps no validator: nothing changed, nothing parsed.
        const sha256 = response.status === 304 ? conditional?.sha256 ?? '' : createHash('sha256').update(response.bytes ?? Buffer.alloc(0)).digest('hex');
        const unchanged = response.status === 304 || (conditional?.sha256 !== undefined && conditional.sha256 === sha256);
        ctx.fetched = {
          etag: response.headers['etag'] ?? conditional?.etag ?? null, lastModified: response.headers['last-modified'] ?? conditional?.lastModified ?? null, sha256, unchanged,
        };
        if (unchanged) return [];
      }
      // A published file (D306): decoded into rows or a tree for the records expression.
      if (file) response.body = await decodeFeed(source, response.bytes ?? Buffer.alloc(0));
      const found = await records.evaluate({ input: response.body, headers: response.headers, params: ctx.params, vars }, ctx.now);
      const listed = Array.isArray(found) ? found : found === null ? [] : [found];
      // D362: each record's details or children, asked for only as far as the read needs.
      const expanded = source.each.length === 0 ? listed : await expandRecords(ctx, source.each, listed, vars, limit === null ? null : limit - rows.length);
      // D363: the connection's code, where declarations could not say it.
      const list = source.code === undefined ? expanded : await throughCode(ctx, source.code, { request, response, records: expanded }, vars, memory);
      ctx.stats.sourceRows += list.length;
      rows.push(...await toRows(ctx, list, fields));
      if (limit !== null && rows.length >= limit) return rows.slice(0, limit);
      if (rows.length > ctx.maxRows) throw rowsBound(ctx);
      if (next === undefined) return rows;
      const patch = await next.evaluate({
        request: requestView(request), response: responseView(response),
        page: { number: page, records: listed.length, received: rows.length },
        links: response.headers['link'] === undefined ? {} : parseLinkHeader(response.headers['link']),
        params: ctx.params, vars, record: null,
      }, ctx.now) as RequestPatch | null;
      if (patch === null) return rows;
      if (page >= maxPages) throw tooManyPages(maxPages);
      request = applyPatch(request, patch, ctx.params, { vars });
    }
  },
};
