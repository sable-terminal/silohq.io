// The generic engine's shared parts (spec 14.5): what a protocol engine is given to read
// with, error meanings, field values, the residual computed after the source, and the
// per-connection rate limits. Nothing here knows a provider; a protocol engine knows its
// protocol and nothing above it.

import type { EgressResponse, PreparedRequest, sendKafkaRequest, sendSftpRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import type { z } from 'zod';
import { SFTP_HOST_KEY_PARAMETER, type ErrorMeaning, type FieldType, type Manifest, type ManifestField, type ManifestObject } from '../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit, StepAggregate, StepFilter, StepSort } from '../../contracts/connect/step.contract.ts';
import { AppError, isAppError, type ErrorCategory } from '../../utils/errors.util.ts';
import { hasWords } from '../executor/values.service.ts';
import { sleep } from '../../utils/time.util.ts';
import { compileExpression } from '../expression-evaluator/evaluator.service.ts';
import { HOST_KEY, sftpTarget } from '../../utils/sftpTarget.util.ts';
import type { AgentChannel } from './agent.service.ts';
import type { SiloStoreChannel } from './siloStore.service.ts';
import type { SeriesStoreChannel } from './seriesStore.service.ts';
import { spatialMatch, spatialOperand } from '../../utils/spatialFilter.util.ts';
import { fixedWindow, instantOf } from '../../utils/timeSeries.util.ts';

export type Row = Record<string, unknown>;

export interface ReadStats {
  pages: number;
  sourceRows: number;
  typeMismatches: number;
  retries: number;
}

/** What a protocol engine reads with. It never sees a secret. */
export interface ReadContext {
  manifest: Manifest;
  connection: { id: string; organisationId: string; agentPoolId: string | null };
  /** Connection parameters: public, never secret. */
  params: Record<string, string>;
  /** Fixed for the request: the only clock an expression sees. */
  now: Date;
  /** performance.now() past which the read is refused. */
  deadline: number;
  signal: AbortSignal;
  /** Rows the source may return for this step before it is refused (spec 7.10). */
  maxRows: number;
  /** Sends a request through the credential service, which places the secret. */
  send(request: PreparedRequest): Promise<EgressResponse>;
  /** Industrial (20.1): the connection's active broker or server, reached by the agent. */
  industrial?: {
    id: string; plugin: string; endpointUrl: string; securityPolicy: string;
    /** A signed OPC UA policy's application certificate (PEM) and the server certificate the owner pinned. */
    appCertificatePem: string | null; serverCertificateThumbprint: string | null;
  } | undefined;
  /**
   * Files (14.4): a directory's names or a file's bytes; for SFTP through the credential service,
   * which runs the session, and for a file share through the Silo Agent on its host.
   */
  files(operation: z.input<typeof sendSftpRequest.body>['operation']): Promise<z.output<typeof sendSftpRequest.response>>;
  /**
   * Kafka (ENG-688, D-1): a topic's offsets or messages, through the credential service, which holds the login and
   * connects to the brokers itself. Set where a read may reach a Kafka connection.
   */
  kafka?: ((operation: z.input<typeof sendKafkaRequest.body>['operation']) => Promise<z.output<typeof sendKafkaRequest.response>>) | undefined;
  /** Asks the OAuth engine to refresh the connection's token, under its lock. */
  refresh(): Promise<void>;
  agent: AgentChannel;
  /** Silo's own store (66.5), for a manifest whose transport names it. */
  siloStore: SiloStoreChannel;
  /**
   * D326: the customer's connection a Silo is kept in, as a context of its own: a Silo source whose
   * store names a connection runs its statements there, through that connection's agent or API.
   */
  keptIn?: ((connectionId: string) => Promise<ReadContext>) | undefined;
  /** D326, stage 3: a Silo's lake (its files store): its row files listed by prefix and read. */
  lakeFiles?: ((siloId: string) => { list(prefix: string): Promise<string[]>; get(path: string): Promise<Buffer> }) | undefined;
  /** A series Silo's files (D311), for a series manifest. */
  seriesStore: SeriesStoreChannel;
  /**
   * D312: a published file's validators from the last read (its ETag, Last-Modified and content
   * hash), so a feed that has not changed is not read again; and, set by the engine, what this
   * read found.
   */
  conditional?: FeedValidators | undefined;
  fetched?: { etag: string | null; lastModified: string | null; sha256: string; unchanged: boolean } | undefined;
  stats: ReadStats;
}

export interface FeedValidators { etag?: string | undefined; lastModified?: string | undefined; sha256?: string | undefined }

export interface ProtocolEngine {
  /** Rows keyed by field name, the native part of the step applied at the source. */
  read(ctx: ReadContext, object: ManifestObject, native: PushdownSplit['native'], fields: readonly ManifestField[]): Promise<Row[]>;
}

type FileOperation = z.input<typeof sendSftpRequest.body>['operation'];
type FileAnswer = z.output<typeof sendSftpRequest.response>;

/** A file share's root on the agent's host, from the manifest's file:/// base: an absolute path, a drive letter's kept. */
export function fileShareRoot(baseUrl: string): string {
  const path = decodeURIComponent(new URL(baseUrl).pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

/**
 * Where an engine's files come from (14.4): SFTP's through the credential service, which runs
 * the session; a file share's through the connection's Silo Agent, on its host.
 */
export function filesFor(input: {
  manifest: Manifest; connection: { id: string; organisationId: string; agentPoolId: string | null; parameters?: Record<string, string> | undefined };
  agent: AgentChannel; deadline: number; signal: AbortSignal; sftp: (operation: FileOperation) => Promise<FileAnswer>;
}): (operation: FileOperation) => Promise<FileAnswer> {
  const { manifest } = input;
  const throughAgent = manifest.protocol.kind === 'file_share' || (manifest.protocol.kind === 'sftp' && manifest.transport.viaAgent);
  if (!throughAgent) return input.sftp;
  return async (operation) => {
    if (operation.kind === 'write' || operation.kind === 'remove') return agentFileWrite(input, operation);
    // D326: a Silo's own files are written through the agent only as statements on a grant (siloFiles.service), never here.
    if (operation.kind === 'replace' || operation.kind === 'unlink' || operation.kind === 'part' || operation.kind === 'commit') {
      throw new AppError('validation', 'a Silo\'s files are written through the agent on a grant, not by a read', { code: 'silo_files.write_needs_grant' });
    }
    const { agentPoolId } = input.connection;
    const timeoutMs = Math.max(1_000, Math.floor(input.deadline - performance.now()));
    if (agentPoolId === null) throw new AppError('source_unreachable', 'this connection is read by its Silo Agent, and none is set', { code: 'agent.unavailable' });
    if (manifest.protocol.kind === 'file_share') {
      if (input.agent.files === undefined) throw new AppError('source_unreachable', 'no Silo Agent of the connection\'s pool reads file shares', { code: 'agent.unavailable' });
      return input.agent.files({
        organisationId: input.connection.organisationId, connectionId: input.connection.id, agentPoolId, root: fileShareRoot(manifest.transport.baseUrl!),
        operation, timeoutMs, signal: input.signal,
      });
    }
    // SFTP through the agent (14.4): the address from the manifest and the parameters, the host key the connection pins.
    const params = input.connection.parameters ?? {};
    const pinned = params[SFTP_HOST_KEY_PARAMETER];
    if (pinned === undefined || !HOST_KEY.test(pinned)) {
      throw new AppError('validation', `the connection pins no host key: set ${SFTP_HOST_KEY_PARAMETER} to the server's SHA256 fingerprint`, { code: 'sftp.host_key_missing' });
    }
    if (input.agent.sftp === undefined) throw new AppError('source_unreachable', 'no Silo Agent of the connection\'s pool reaches SFTP servers', { code: 'agent.unavailable' });
    const target = sftpTarget(manifest.transport.baseUrl!, params);
    return input.agent.sftp({
      organisationId: input.connection.organisationId, connectionId: input.connection.id, agentPoolId, host: target.host, port: target.port, basePath: target.basePath,
      hostKeySha256: pinned, operation, timeoutMs, signal: input.signal,
    });
  };
}

/**
 * A file written or removed through the connection's Silo Agent (D350) goes only on a grant signed
 * for exactly its statements (write.service: files.write, sftp.write), never through a read channel.
 */
async function agentFileWrite(_input: Parameters<typeof filesFor>[0], _operation: Extract<FileOperation, { kind: 'write' | 'remove' }>): Promise<FileAnswer> {
  throw new AppError('integrity', 'a file is written through the Silo Agent only on its grant', { code: 'agent.file_write_unsigned' });
}

// ----------------------------------------------------------------------------- errors

const MEANING: Readonly<Record<ErrorMeaning, { category: ErrorCategory; message: string; retryable: boolean }>> = {
  auth: { category: 'unauthenticated', message: 'the source refused the connection\'s credentials; reconnect it', retryable: false },
  rate_limit: { category: 'rate_limited', message: 'the source is limiting requests', retryable: true },
  not_found: { category: 'not_found', message: 'the source has no such object', retryable: false },
  upstream: { category: 'upstream', message: 'the source failed', retryable: true },
  bounds: { category: 'bounds', message: 'the source refused the request as too large', retryable: false },
  conflict: { category: 'conflict', message: 'the source reported a conflict', retryable: false },
  validation: { category: 'validation', message: 'the source refused the request', retryable: false },
};

export class SourceError extends AppError {
  readonly meaning: ErrorMeaning;
  readonly retryAfterMs: number | undefined;

  constructor(meaning: ErrorMeaning, details: Record<string, string | number | boolean>, retryAfterMs?: number) {
    const m = MEANING[meaning];
    super(m.category, m.message, {
      code: `source.${meaning}`, details: { meaning, ...details }, retryable: m.retryable,
      ...(retryAfterMs === undefined ? {} : { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) }),
    });
    this.meaning = meaning;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ErrorInput {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  /** The reply as text, where it came as text (a word in it, whatever its form); made from body where not given. */
  text?: string;
  sqlstate: string;
}

/** How much of a reply an error rule sees as text. */
const ERROR_TEXT_CHARS = 65_536;

/**
 * The manifest's rules in order, then the protocol's standard meaning (spec 14.5). Returns
 * the meaning and the delay before a retry, or undefined when the response is not an error.
 *
 * A rule that cannot be evaluated on this reply (the UI walkthrough: Gmail's `body.contains(…)`
 * on a 403 whose body is JSON, not text) does not match it: the next rule, then the standard
 * meaning, says what the reply is, rather than the read failing as the connector's expression.
 */
export async function classify(manifest: Manifest, input: ErrorInput, standard: (input: ErrorInput) => ErrorMeaning | undefined, now: Date)
  : Promise<{ meaning: ErrorMeaning; retryAfterMs: number | undefined } | undefined> {
  const text = (input.text ?? (typeof input.body === 'string' ? input.body : input.body === null || input.body === undefined ? '' : JSON.stringify(input.body)))
    .slice(0, ERROR_TEXT_CHARS);
  const scope = { status: input.status, headers: input.headers, body: input.body, text, sqlstate: input.sqlstate };
  for (const rule of manifest.errors.classify) {
    let matched = false;
    try {
      matched = await compileExpression('errors.when', 'cel', rule.when.cel).evaluate({ ...scope }, now) === true;
    } catch (error) {
      if (!isAppError(error) || !error.code.startsWith('expression.')) throw error;
    }
    if (!matched) continue;
    let seconds: number | undefined;
    try {
      seconds = rule.retryAfter === undefined ? undefined : await compileExpression('errors.retryAfter', 'cel', rule.retryAfter.cel).evaluate({ ...scope }, now) as number;
    } catch (error) {
      if (!isAppError(error) || !error.code.startsWith('expression.')) throw error;
    }
    return { meaning: rule.meaning, retryAfterMs: seconds === undefined ? retryAfterHeader(input.headers, now) : seconds * 1000 };
  }
  const meaning = standard({ ...input, text });
  return meaning === undefined ? undefined : { meaning, retryAfterMs: retryAfterHeader(input.headers, now) };
}

/** RFC 9110 Retry-After: seconds, or an HTTP date. */
export function retryAfterHeader(headers: Record<string, string>, now: Date): number | undefined {
  const value = headers['retry-after'];
  if (value === undefined) return undefined;
  if (/^\d{1,6}$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now.getTime());
}

/** Tries a read gives a source that keeps saying to slow down, within its deadline. */
const RATE_LIMIT_ATTEMPTS = 6;
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Runs an attempt, retrying a rate-limited or failing source up to the manifest's attempts,
 * waiting as the source asks (or backing off), never past the read's deadline.
 */
export async function withRetries<T>(ctx: ReadContext, attempt: () => Promise<T>): Promise<T> {
  const attempts = ctx.manifest.limits.maxAttempts;
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      const slowDown = error instanceof SourceError && error.meaning === 'rate_limit';
      // A request the system held past its timeout is a read's to ask again (reads change nothing).
      const retryable = slowDown || (error instanceof SourceError ? error.meaning === 'upstream'
        : error instanceof AppError && (error.category === 'source_unreachable' || error.code === 'egress.timeout'));
      // A source that says to slow down is obeyed until the read's deadline (a few more times than a
      // failing one is retried), waiting a second and doubling where it does not say how long: many
      // public APIs rate-limit without a Retry-After (the UI walkthrough: data.police.uk).
      if (!retryable || n >= (slowDown ? Math.max(attempts, RATE_LIMIT_ATTEMPTS) : attempts)) throw error;
      const asked = error instanceof SourceError ? error.retryAfterMs : undefined;
      const delay = Math.min(asked ?? (slowDown ? 1000 : 200) * 2 ** (n - 1), MAX_RETRY_DELAY_MS);
      if (performance.now() + delay >= ctx.deadline) throw error;
      ctx.stats.retries += 1;
      await sleep(delay, ctx.signal);
    }
  }
}

export function checkDeadline(ctx: ReadContext): void {
  if (performance.now() > ctx.deadline || ctx.signal.aborted) {
    throw new AppError('bounds', 'the read ran past its wall time; refused rather than returned in part', {
      code: 'connect.wall_time', details: { bound: 'wall_time' },
    });
  }
}

export function rowsBound(ctx: ReadContext): AppError {
  return new AppError('bounds', 'the source returned more rows than one step may read; narrow the question', {
    code: 'connect.rows_per_source_step', details: { bound: 'rows_per_source_step', limit: ctx.maxRows },
  });
}

// ----------------------------------------------------------------------------- values

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
// A moment at midnight UTC: how a database whose dates carry a time (Oracle's DATE) gives a date.
// ENG-801: as databases and their APIs write a date with its midnight (2009-01-01 00:00:00, with T or a space, with no zone or
// UTC's): the date it says. Midnight at another offset is another day in UTC, so stays a mismatch.
const MIDNIGHT = /^\d{4}-\d{2}-\d{2}[T ]00:00:00(\.0+)?(Z|[+-]00:?00)?$/;

/** A source value as its declared type; a value that does not fit is null and counted. */
export function coerce(value: unknown, type: FieldType, stats: ReadStats): unknown {
  if (value === null || value === undefined) return null;
  const mismatch = () => {
    stats.typeMismatches += 1;
    return null;
  };
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : mismatch();
    case 'integer': {
      if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : mismatch();
      const n = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d{1,16}$/.test(value.trim()) ? Number(value) : NaN;
      return Number.isSafeInteger(n) ? n : mismatch();
    }
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      return Number.isFinite(n) ? n : mismatch();
    }
    case 'boolean':
      // Databases without a boolean type keep one as 1 or 0 (MySQL's TINYINT(1), Oracle's NUMBER(1)).
      return typeof value === 'boolean' ? value : value === 'true' || value === 1 ? true : value === 'false' || value === 0 ? false : mismatch();
    case 'date':
      if (value instanceof Date) return value.toISOString().slice(0, 10);
      if (typeof value === 'string' && MIDNIGHT.test(value)) return value.slice(0, 10);
      return typeof value === 'string' && DATE.test(value) ? value : mismatch();
    case 'date-time':
      if (value instanceof Date) return value.toISOString();
      // ENG-801: a moment written as its day alone (a database's DATETIME holding 2018-05-06) is that day's start, as written.
      return typeof value === 'string' && (DATE_TIME.test(value) || DATE.test(value)) ? value : mismatch();
    case 'json':
      return value;
  }
}

export function getPath(record: unknown, path: string): unknown {
  let current = record;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

// ----------------------------------------------------------------------------- residual

const comparable = (v: unknown): number | string | boolean | null =>
  v === null || v === undefined ? null : typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : JSON.stringify(v);

// Two moments compare as instants, whatever offset each was written with; one without an offset
// is UTC, as Silo reads a timestamp without a zone everywhere (D311).
const MOMENT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

function compare(a: unknown, b: unknown): number {
  const x = comparable(a);
  const y = comparable(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  if (typeof x === 'string' && typeof y === 'string' && MOMENT.test(x) && MOMENT.test(y)) {
    const tx = instantOf(x);
    const ty = instantOf(y);
    if (tx !== undefined && ty !== undefined) return tx - ty;
  }
  const sx = String(x);
  const sy = String(y);
  return sx < sy ? -1 : sx > sy ? 1 : 0;
}

function matches(row: Row, filter: StepFilter): boolean {
  const v = row[filter.field];
  switch (filter.op) {
    case 'is_null': return v === null || v === undefined;
    case 'is_not_null': return v !== null && v !== undefined;
    case 'eq': return v !== null && v !== undefined && compare(v, filter.value) === 0;
    case 'ne': return v !== null && v !== undefined && compare(v, filter.value) !== 0;
    case 'lt': return v !== null && v !== undefined && compare(v, filter.value) < 0;
    case 'lte': return v !== null && v !== undefined && compare(v, filter.value) <= 0;
    case 'gt': return v !== null && v !== undefined && compare(v, filter.value) > 0;
    case 'gte': return v !== null && v !== undefined && compare(v, filter.value) >= 0;
    case 'in': return v !== null && v !== undefined && (filter.value as unknown[]).some((item) => compare(v, item) === 0);
    // D399: a list is any of its alternatives.
    case 'contains': return typeof v === 'string' && (Array.isArray(filter.value) ? filter.value : [filter.value]).some((o) => v.includes(String(o)));
    case 'search': return (Array.isArray(filter.value) ? filter.value : [filter.value]).some((o) => hasWords(v, o));
    case 'starts_with': return typeof v === 'string' && (Array.isArray(filter.value) ? filter.value : [filter.value]).some((o) => v.startsWith(String(o)));
    // D310: where things are, with the same meaning a source computes it with.
    case 'within_distance': case 'within': case 'intersects': case 'in_bbox': {
      const operand = spatialOperand(filter.op, filter.value);
      return typeof operand !== 'string' && spatialMatch(v, operand);
    }
  }
}

export function sortRows(rows: Row[], sort: readonly StepSort[]): Row[] {
  if (sort.length === 0) return rows;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const s of sort) {
        const c = compare(a.row[s.field], b.row[s.field]);
        if (c !== 0) return s.direction === 'desc' ? -c : c;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

/** D311: the start of the window a record's time falls in, epoch milliseconds; null where it has no readable time. */
function windowStart(row: Row, window: NonNullable<StepAggregate['window']>): number | null {
  const t = instantOf(row[window.field]);
  if (t === undefined) return null;
  const { width, origin } = fixedWindow(window.every, window.unit);
  return Math.floor((t - origin) / width) * width + origin;
}

export function aggregateRows(rows: Row[], aggregate: StepAggregate): Row[] {
  const groups = new Map<string, { key: Row; rows: Row[] }>();
  const window = aggregate.window;
  for (const row of rows) {
    const key = Object.fromEntries(aggregate.groupBy.map((g) => [g, row[g] ?? null]));
    if (window !== undefined) key[window.as] = windowStart(row, window);
    const id = JSON.stringify([...aggregate.groupBy.map((g) => row[g] ?? null), ...(window === undefined ? [] : [key[window.as]])]);
    const group = groups.get(id) ?? { key, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  if (groups.size === 0 && aggregate.groupBy.length === 0 && window === undefined) groups.set('[]', { key: {}, rows: [] });
  return [...groups.values()].map(({ key, rows: members }) => {
    const out: Row = { ...key };
    for (const m of aggregate.measures) {
      const values = m.field === undefined ? [] : members.map((r) => r[m.field!]).filter((v) => v !== null && v !== undefined);
      const numbers = values.filter((v): v is number => typeof v === 'number');
      switch (m.fn) {
        case 'count': out[m.as] = m.field === undefined ? members.length : values.length; break;
        case 'sum': out[m.as] = numbers.length === 0 ? null : numbers.reduce((a, b) => a + b, 0); break;
        case 'avg': out[m.as] = numbers.length === 0 ? null : numbers.reduce((a, b) => a + b, 0) / numbers.length; break;
        case 'min': out[m.as] = values.length === 0 ? null : values.reduce((a, b) => (compare(a, b) <= 0 ? a : b)); break;
        case 'max': out[m.as] = values.length === 0 ? null : values.reduce((a, b) => (compare(a, b) >= 0 ? a : b)); break;
      }
    }
    return out;
  });
}

/** The residual part of a step, in order: filter, aggregate, sort, limit. */
export function applyResidual(rows: Row[], residual: PushdownSplit['residual']): Row[] {
  let out = residual.filters.length === 0 ? rows : rows.filter((row) => residual.filters.every((f) => matches(row, f)));
  if (residual.aggregate !== null) out = aggregateRows(out, residual.aggregate);
  out = sortRows(out, residual.sort);
  if (residual.limit !== null) out = out.slice(0, residual.limit);
  return out;
}

// ----------------------------------------------------------------------------- limits

interface Limiter {
  tokens: number;
  updatedAt: number;
  active: number;
  waiting: (() => void)[];
  /** The rate the system's refusals have taught, requests a second, until slowUntil; then eased back. */
  learnedRps: number | undefined;
  slowUntil: number;
}

const limiters = new Map<string, Limiter>();
/** Requests in flight to one connection's system at once, where its connector states no limit. */
export const DEFAULT_MAX_CONCURRENT = 6;
/** Where a system first says to slow down and no rate is known, the rate Silo drops to, then halves from. */
const FIRST_SLOW_RPS = 8;
/** How long a taught rate holds before Silo tries a little faster again. */
const SLOW_HOLD_MS = 60_000;

/** A refusal to keep up (429, or a request held until it timed out): half the rate, for a minute. */
function slowDown(limiter: Limiter, declared: number | undefined): void {
  const current = limiter.learnedRps ?? declared ?? FIRST_SLOW_RPS * 2;
  limiter.learnedRps = Math.max(0.5, current / 2);
  limiter.slowUntil = performance.now() + SLOW_HOLD_MS;
  limiter.tokens = Math.min(limiter.tokens, 1);
}

/** The rate to keep to now: the connector's, or what the system taught, eased back half as fast again each quiet minute. */
function rateOf(limiter: Limiter, declared: number | undefined): number | undefined {
  if (limiter.learnedRps !== undefined && performance.now() >= limiter.slowUntil) {
    const eased = limiter.learnedRps * 1.5;
    if (declared === undefined ? eased >= FIRST_SLOW_RPS * 4 : eased >= declared) limiter.learnedRps = undefined;
    else {
      limiter.learnedRps = eased;
      limiter.slowUntil = performance.now() + SLOW_HOLD_MS;
    }
  }
  if (limiter.learnedRps === undefined) return declared;
  return declared === undefined ? limiter.learnedRps : Math.min(declared, limiter.learnedRps);
}

/**
 * The manifest's per-connection limits (spec 14.3 rate_limits): a token bucket at
 * requestsPerSecond and at most maxConcurrent requests in flight, in this process. The bucket
 * holds at least one token, so a rate under one a second still sends, one request at a time.
 * And what the system teaches (the UI walkthrough): when it says to slow down, or holds a request
 * until it times out, every read of the connection keeps to half the rate for a minute, not only
 * the refused request, so a burst of reads stops being refused together.
 */
export async function limited<T>(ctx: ReadContext, work: () => Promise<T>): Promise<T> {
  const declared = ctx.manifest.limits.requestsPerSecond;
  // Where the connector states no limit, Silo is still a polite client: a few requests in flight
  // to one system at once. Many public APIs answer a burst by refusing (429) or by holding
  // requests until they time out (data.police.uk held them for 30 seconds).
  const maxConcurrent = ctx.manifest.limits.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const limiter = limiters.get(ctx.connection.id)
    ?? { tokens: Math.max(1, declared ?? 1), updatedAt: performance.now(), active: 0, waiting: [], learnedRps: undefined, slowUntil: 0 };
  limiters.set(ctx.connection.id, limiter);
  while (limiter.active >= maxConcurrent) {
    if (performance.now() >= ctx.deadline) checkDeadline({ ...ctx, deadline: 0 });
    await new Promise<void>((resolve) => limiter.waiting.push(resolve));
  }
  limiter.active += 1;
  try {
    for (;;) {
      const rate = rateOf(limiter, declared);
      if (rate === undefined) break;
      const capacity = Math.max(1, rate);
      const now = performance.now();
      limiter.tokens = Math.min(capacity, limiter.tokens + ((now - limiter.updatedAt) / 1000) * rate);
      limiter.updatedAt = now;
      if (limiter.tokens >= 1) {
        limiter.tokens -= 1;
        break;
      }
      const wait = ((1 - limiter.tokens) / rate) * 1000;
      if (now + wait >= ctx.deadline) checkDeadline({ ...ctx, deadline: 0 });
      await sleep(wait, ctx.signal);
    }
    try {
      return await work();
    } catch (error) {
      if ((error instanceof SourceError && error.meaning === 'rate_limit') || (error instanceof AppError && error.code === 'egress.timeout')) slowDown(limiter, declared);
      throw error;
    }
  } finally {
    limiter.active -= 1;
    limiter.waiting.shift()?.();
  }
}
