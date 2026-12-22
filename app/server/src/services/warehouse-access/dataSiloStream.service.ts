// warehouse-access: Kafka topics streamed into the organisation's own tables in its Data Silo, batch by batch (ENG-688;
// Tommy, 22 December 2026, D-1: "Silo reads the topic"; docs/siloDataSilo.doc.md).
//
// - A stream names one of the organisation's Kafka connections and its topic, and a table its owner may write: one that
//   exists (its columns matched to the topic's fields by name) or a new one made from the topic's fields when the stream
//   is made. The owner must be able to read the connection, which must not be marked (its marking could not be kept in
//   the organisation's databases). A table is filled by one stream at a time.
// - Silo reads the topic through connect-runtime and the credential service, which holds the login: the engine never
//   reaches the brokers. The offsets are Silo's, kept with the stream; nothing is committed to the brokers. A stream
//   starts from the topic's first messages or from those that arrive after it is made.
// - Each batch's range is recorded before it is loaded, with the label its load carries. The engine takes a label once,
//   so a batch tried again after a failure or a restart reads the same messages and lands at most once. A batch lands
//   whole or not at all, as its owner's own engine user with their access at the time (strict: a value its column cannot
//   hold rejects the row, within the share of rows the owner allowed). A message that does not decode is rejected the
//   same way, said by its place in the topic.
// - Before each batch, as for any load: its owner still active and allowed to write the table and read the connection,
//   and compute left in the allowance (D-16). While the allowance is used the stream pauses, and runs again by itself once
//   there is compute. A batch that cannot be loaded, or an owner who may no longer load it, pauses the stream and tells
//   its owner; they (or someone with data_silo.manage) resume it, to try again or to go on past that batch's messages.
//   Brokers that cannot be reached are tried again a minute later, the problem shown on the stream meanwhile.
// - Messages the topic's retention removed before Silo read them are counted and shown, never passed over in silence.
// - A message's bytes and rows are record values in flight: never logged, never in an error.

import { readConnectionTopic, type TopicAnswer, type TopicOperation } from '../../contracts/connect-runtime/connectionTopic.contract.ts';
import type { FieldType } from '../../contracts/connect/manifest.contract.ts';
import { KAFKA_MAX_FETCH_BYTES, KAFKA_MAX_MESSAGES } from '../../contracts/credential/connectionCredential.contract.ts';
import { raiseNotification } from '../../contracts/notify/notification.contract.ts';
import type { DataSiloStreamBatchView, DataSiloStreamView, StreamPreview } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type RequestContext } from '../../infra/postgres.infra.ts';
import type { DataSiloStream, DataSiloStreamBatch } from '../../models/siloes/index.model.ts';
import { membershipRepo } from '../../repos/iam/membership.repo.ts';
import {
  dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloStreamBatchRepo, dataSiloStreamRepo, warehouseProjectRepo,
} from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { createLoadedTable, dropOwnTable, listOwnColumns, listOwnTables, type LoadedType } from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { availability, bringIntoLine, ensurePersonUser, holds, MANAGE, mustBeAvailable, mustBeEngineTables, person } from './dataSilo.service.ts';
import { mustHaveCompute, recordComputeUsed } from './dataSiloCompute.service.ts';
import { mayReadConnection, mustBeKey, writable } from './dataSiloLoad.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;
type Offsets = { partition: number; offset: string }[];
type Read = Extract<TopicAnswer, { op: 'read' }>;
/** Each table column, the topic's field that fills it, and the column's type where its values are written for it. */
type Mapped = { field: string; column: string; type: 'timestamp' | null };

/** A batch, at most: under a service reply's bound once decoded. */
const BATCH_MESSAGES = 5_000;
const BATCH_BYTES = 2 * 1024 * 1024;
/** How long a worker holds a stream while it reads and loads a batch: past it, another may take it. */
export const STREAM_HOLD_SECONDS = 300;
/** While the compute allowance is used, how often a stream paused for it looks again. */
const COMPUTE_AGAIN_MS = 5 * 60_000;
/** After a problem it tries again past (brokers unreachable, the engine busy), how long it waits. */
const PROBLEM_AGAIN_MS = 60_000;
/** A preview's records, at most. */
const SAMPLE_ROWS = 10;

/** A new table's column for each of the topic's field types. */
const COLUMN_OF_FIELD: Record<FieldType, LoadedType> = {
  string: 'string', integer: 'integer', number: 'double', boolean: 'boolean', date: 'date', 'date-time': 'timestamp', json: 'json', geometry: 'json',
};

const now = (): string => new Date().toISOString();
const later = (ms: number): string => new Date(Date.now() + ms).toISOString();
const sentence = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? '' : '.'}`;

// ----------------------------------------------------------------------------- views

function batchView(b: DataSiloStreamBatch): DataSiloStreamBatchView {
  return {
    sequence: Number(b.sequence), status: b.status, messages: b.messages,
    rowsLoaded: b.rowsLoaded === null ? null : Number(b.rowsLoaded), rowsRejected: b.rowsRejected === null ? null : Number(b.rowsRejected),
    messagesExpired: Number(b.messagesExpired), reasons: b.reasons as string[], failureCode: b.failureCode, failureMessage: b.failureMessage,
    attempts: b.attempts, startedAt: b.startedAt, finishedAt: b.finishedAt,
  };
}

function streamView(s: DataSiloStream, mine: boolean, batches?: DataSiloStreamBatch[]): DataSiloStreamView {
  return {
    id: s.id, databaseId: s.databaseId, table: s.tableName, newTable: s.newTable, connectionId: s.connectionId, object: s.objectName,
    mapping: (s.mapping as Mapped[]).map((m) => ({ field: m.field, column: m.column })), key: s.keyColumns, maxRejectedPercent: s.maxRejectedPercent,
    startFrom: s.startFrom, everySeconds: s.everySeconds, status: s.status, pausedBy: s.pausedBy, mine,
    batchesLoaded: Number(s.batchesLoaded), rowsLoaded: Number(s.rowsLoaded), rowsRejected: Number(s.rowsRejected),
    messagesExpired: Number(s.messagesExpired), messagesSkipped: Number(s.messagesSkipped),
    failureCode: s.failureCode, failureMessage: s.failureMessage, lastBatchAt: s.lastBatchAt, createdAt: s.createdAt, stoppedAt: s.stoppedAt,
    ...(batches === undefined ? {} : { batches: batches.map(batchView) }),
  };
}

// ----------------------------------------------------------------------------- the topic

/** The topic, as the person (or the stream's owner) reads it through connect-runtime. */
function topicOf(deps: AccessDeps, ctx: Context, connectionId: string, object?: string) {
  return (operation: TopicOperation) => deps.services.call(readConnectionTopic, {
    params: { connectionId }, body: { ...(object === undefined ? {} : { object }), operation },
  }, { request: ctx.request, correlationId: ctx.correlationId });
}

/** Each partition's offset in a, moved on to b's where b names it. */
function merged(a: Offsets, b: Offsets): Offsets {
  const at = new Map(a.map((o) => [o.partition, o.offset]));
  for (const o of b) at.set(o.partition, o.offset);
  return [...at].map(([partition, offset]) => ({ partition, offset })).sort((x, y) => x.partition - y.partition);
}

/** Messages between two sets of offsets. */
function between(from: Offsets, until: Offsets): number {
  const start = new Map(from.map((o) => [o.partition, BigInt(o.offset)]));
  let n = 0n;
  for (const u of until) {
    const s = start.get(u.partition);
    if (s !== undefined && BigInt(u.offset) > s) n += BigInt(u.offset) - s;
  }
  return Number(n);
}

const expiredCount = (read: Read): number => read.expired.reduce((n, e) => n + Number(BigInt(e.low) - BigInt(e.from)), 0);

const REJECTED: Record<Read['rejected'][number]['reason'], string> = {
  not_json: 'is not JSON', not_text: 'is not UTF-8 text', decode_failed: 'could not be decoded by the connection\'s decode expression',
};
const rejectedWords = (r: Read['rejected'][number]): string => `The message at offset ${r.offset} of partition ${r.partition} ${REJECTED[r.reason]}.`;

const ISO_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * A value as the table's column takes it. A date and time written as ISO 8601 (2026-12-22T10:15:00.123456+01:00) is
 * written as the engine reads one: in UTC where it names its zone, as written where it does not, to the microsecond.
 */
export function engineValue(value: unknown, type: Mapped['type']): unknown {
  if (type !== 'timestamp' || typeof value !== 'string') return value;
  const m = ISO_TIME.exec(value);
  if (m === null) return value;
  const fraction = m[3] === undefined ? '' : `.${m[3].slice(0, 6)}`;
  if (m[4] === undefined) return `${m[1]} ${m[2]}${fraction}`;
  const whole = Date.parse(`${m[1]}T${m[2]}${m[4]}`);
  if (Number.isNaN(whole)) return value;
  return `${new Date(whole).toISOString().slice(0, 19).replace('T', ' ')}${fraction}`;
}

/** A table's columns and their engine types, as the person's own engine user sees them; undefined where there is none. */
async function columnsOf(deps: AccessDeps, user: string, database: string, table: string): Promise<{ name: string; columns: Map<string, { name: string; type: string }> } | undefined> {
  const engine = dataSiloOf(deps);
  const [tables, columns] = await engine.runAs({ user, password: engine.passwordOf(user) }, [listOwnTables(database), listOwnColumns(database)]);
  const found = tables!.rows.find((t) => String(t['table_name']).toLowerCase() === table.toLowerCase());
  if (found === undefined) return undefined;
  const name = String(found['table_name']);
  const byLower = new Map<string, { name: string; type: string }>();
  for (const c of columns!.rows.filter((r) => String(r['table_name']) === name)) {
    byLower.set(String(c['column_name']).toLowerCase(), { name: String(c['column_name']), type: String(c['column_type']).toLowerCase() });
  }
  return { name, columns: byLower };
}

// ----------------------------------------------------------------------------- the page

/** The connection's topics, and for the one chosen its partitions, the messages it holds and its latest records. */
export async function previewStream(deps: AccessDeps, ctx: Context, input: { connectionId: string; object?: string | undefined }): Promise<StreamPreview> {
  person(ctx);
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
  }, { readOnly: true });
  await mayReadConnection(deps, ctx, input.connectionId);
  const described = await topicOf(deps, ctx, input.connectionId, input.object)({ op: 'describe' });
  if (described.op !== 'describe') throw new AppError('integrity', 'connect-runtime answered a description with something else', { code: 'data_silo.stream_reply' });
  if (described.topics.length === 0) {
    throw new AppError('validation', input.object === undefined ? 'that connection has no Kafka topics: a stream reads a Kafka connection\'s topic' : 'the connection has no such topic', { code: 'data_silo.stream_no_topic' });
  }
  const topics = described.topics.map((t) => ({ ...t, fields: t.fields.map((f) => ({ name: f.name, type: COLUMN_OF_FIELD[f.type] })) }));
  if (input.object === undefined) return { topics, sample: null };
  const topic = topicOf(deps, ctx, input.connectionId, input.object);
  const offsets = await topic({ op: 'offsets' });
  if (offsets.op !== 'offsets') throw new AppError('integrity', 'connect-runtime answered offsets with something else', { code: 'data_silo.stream_reply' });
  const from: Offsets = [];
  const until: Offsets = [];
  let held = 0n;
  for (const p of offsets.partitions) {
    const low = BigInt(p.low);
    const high = BigInt(p.high);
    held += high - low;
    const start = high - BigInt(SAMPLE_ROWS) > low ? high - BigInt(SAMPLE_ROWS) : low;
    if (start < high) {
      from.push({ partition: p.partition, offset: String(start) });
      until.push({ partition: p.partition, offset: p.high });
    }
  }
  const fields = topics[0]!.fields.map((f) => f.name);
  let rows: (string | null)[][] = [];
  let rejected: string[] = [];
  if (from.length > 0) {
    const read = await topic({ op: 'read', from, until, maxMessages: Math.min(KAFKA_MAX_MESSAGES, SAMPLE_ROWS * from.length), maxBytes: 1024 * 1024, waitMs: 1_000 });
    if (read.op !== 'read') throw new AppError('integrity', 'connect-runtime answered a read with something else', { code: 'data_silo.stream_reply' });
    rows = read.records.slice(-SAMPLE_ROWS).map((r) => fields.map((f) => {
      const v = r.row[f];
      return v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v);
    }));
    rejected = read.rejected.slice(0, 5).map(rejectedWords);
  }
  return { topics, sample: { partitions: offsets.partitions.length, messagesHeld: Number(held), columns: fields, rows, rejected } };
}

export interface CreateStreamInput {
  databaseId: string;
  connectionId: string;
  object: string;
  table: { kind: 'existing' | 'new'; name: string };
  mapping?: { field: string; column: string }[] | undefined;
  key?: string[] | undefined;
  maxRejectedPercent?: number | undefined;
  startFrom: 'earliest' | 'latest';
  everySeconds?: number | undefined;
}

export async function createStream(deps: AccessDeps, ctx: Context, input: CreateStreamInput): Promise<DataSiloStreamView> {
  const membershipId = person(ctx);
  const { project, database } = await writable(deps, ctx, membershipId, input.databaseId);
  mustBeEngineTables(database, 'Streaming into');
  const pool = deps.databases.pool('control');
  // D-16: none once the organisation's compute allowance is used.
  await inTransaction(pool, ctx.request, (db) => mustHaveCompute(deps, db), { readOnly: true });
  if (dataSiloOf(deps).loadFileAs === undefined) throw new AppError('configuration', 'streams need the Data Silo engine\'s HTTP port (DATA_SILO_HTTP_PORT)', { code: 'config.data_silo_load_port' });
  await mayReadConnection(deps, ctx, input.connectionId);
  const topic = topicOf(deps, ctx, input.connectionId, input.object);
  const described = await topic({ op: 'describe' });
  const found = described.op === 'describe' ? described.topics[0] : undefined;
  if (found === undefined) throw new AppError('not_found', 'the connection has no such topic', { code: 'data_silo.stream_no_topic' });
  const fieldType = new Map(found.fields.map((f) => [f.name, COLUMN_OF_FIELD[f.type]]));

  const user = await ensurePersonUser(deps, ctx, project, membershipId);
  await bringIntoLine(deps, ctx, membershipId, user);
  const existing = await columnsOf(deps, user, database.engineName, input.table.name);
  // Each field into the column of its name, unless the person chose: into a table that exists, the fields it has columns for.
  const asked = input.mapping ?? found.fields
    .filter((f) => input.table.kind === 'new' || existing?.columns.has(f.name))
    .map((f) => ({ field: f.name, column: f.name }));
  if (asked.length === 0) {
    throw new AppError('validation', input.table.kind === 'new' ? 'the topic has no fields to make columns from' : 'none of the topic\'s fields has a column of its name in that table: choose which fills which', { code: 'data_silo.stream_mapping' });
  }
  const columns = new Set<string>();
  const filled = new Set<string>();
  for (const m of asked) {
    if (!fieldType.has(m.field)) throw new AppError('validation', `the topic has no field ${m.field}`, { code: 'data_silo.stream_mapping' });
    if (columns.has(m.column.toLowerCase())) throw new AppError('validation', `${m.column} is filled twice`, { code: 'data_silo.stream_mapping' });
    if (filled.has(m.field)) throw new AppError('validation', `the topic's field ${m.field} fills one column at most`, { code: 'data_silo.stream_mapping' });
    columns.add(m.column.toLowerCase());
    filled.add(m.field);
  }
  const key = mustBeKey({ table: input.table, mapping: asked.map((m) => ({ source: m.field, target: m.column, type: fieldType.get(m.field) })), key: input.key });
  let mapping: Mapped[];
  let tableName: string;
  if (input.table.kind === 'new') {
    if (existing !== undefined) throw new AppError('conflict', 'that table already exists: stream into it, or choose another name', { code: 'data_silo.load_table_exists' });
    mapping = asked.map((m) => ({ ...m, type: fieldType.get(m.field) === 'timestamp' ? 'timestamp' : null }));
    tableName = input.table.name;
  } else {
    if (existing === undefined) throw new AppError('not_found', 'there is no such table in that database', { code: 'data_silo.load_no_table' });
    mapping = asked.map((m) => {
      const column = existing.columns.get(m.column.toLowerCase());
      if (column === undefined) throw new AppError('validation', `the table has no column ${m.column}`, { code: 'data_silo.stream_mapping' });
      return { field: m.field, column: column.name, type: column.type.startsWith('datetime') ? 'timestamp' : null };
    });
    tableName = existing.name;
  }
  const taken = await inTransaction(pool, ctx.request, (db) => dataSiloStreamRepo.fillsTable(db, database.id, tableName), { readOnly: true });
  if (taken) throw new AppError('conflict', 'another stream already fills that table: stop it first, or choose another table', { code: 'data_silo.stream_table_taken' });

  // Where it starts: the topic's first messages, or its end now. Read now, so a topic that cannot be reached is said now.
  const offsets = await topic({ op: 'offsets' });
  if (offsets.op !== 'offsets') throw new AppError('integrity', 'connect-runtime answered offsets with something else', { code: 'data_silo.stream_reply' });
  const start: Offsets = offsets.partitions.map((p) => ({ partition: p.partition, offset: input.startFrom === 'earliest' ? p.low : p.high }));

  const who = { user, password: dataSiloOf(deps).passwordOf(user) };
  if (input.table.kind === 'new') {
    await dataSiloOf(deps).runAs(who, [createLoadedTable(database.engineName, tableName, mapping.map((m) => ({ name: m.column, type: fieldType.get(m.field)! })), key)]);
  }
  const id = uuidv7();
  try {
    const row = await inTransaction(pool, ctx.request, async (db) => {
      const row = await dataSiloStreamRepo.insert(db, {
        id, organisationId: ctx.request.organisationId!, membershipId, databaseId: database.id, tableName, newTable: input.table.kind === 'new',
        connectionId: input.connectionId, objectName: input.object, mapping: mapping as never, keyColumns: key,
        maxRejectedPercent: input.maxRejectedPercent ?? 0, startFrom: input.startFrom, everySeconds: input.everySeconds ?? 10, offsets: start as never,
      });
      await recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_stream_created', resource: { type: 'data_silo_stream', id },
        detail: { database_id: database.id, table: tableName, connection_id: input.connectionId, new_table: input.table.kind === 'new', start_from: input.startFrom },
        service: 'warehouse-access',
      });
      return row;
    });
    return streamView(row, true);
  } catch (error) {
    // The table it made goes again: nothing is left of a stream not made.
    if (input.table.kind === 'new') await dataSiloOf(deps).runAs(who, [dropOwnTable(database.engineName, tableName)]).catch(() => undefined);
    throw error;
  }
}

/** The person's own streams; everyone's for a person with data_silo.manage. */
export async function listStreams(deps: AccessDeps, ctx: Context, limit: number | undefined): Promise<{ streams: DataSiloStreamView[]; mayManage: boolean }> {
  const membershipId = person(ctx);
  const mayManage = await holds(deps, ctx, MANAGE);
  const streams = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => dataSiloStreamRepo.list(db, mayManage ? null : membershipId, limit ?? 100), { readOnly: true });
  return { streams: streams.map((s) => streamView(s, s.membershipId === membershipId)), mayManage };
}

/** One stream its owner, or a person with data_silo.manage, may see and change. */
async function visible(deps: AccessDeps, ctx: Context, streamId: string): Promise<{ stream: DataSiloStream; mine: boolean }> {
  const membershipId = person(ctx);
  const stream = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloStreamRepo.findById(db, streamId), { readOnly: true });
  const mine = stream?.membershipId === membershipId;
  if (stream === undefined || (!mine && !(await holds(deps, ctx, MANAGE)))) {
    throw new AppError('not_found', 'no such stream, or it is not yours', { code: 'data_silo.stream_not_found' });
  }
  return { stream, mine };
}

export async function readStream(deps: AccessDeps, ctx: Context, streamId: string): Promise<DataSiloStreamView> {
  const { stream, mine } = await visible(deps, ctx, streamId);
  const batches = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloStreamBatchRepo.recent(db, stream.id, 20), { readOnly: true });
  return streamView(stream, mine, batches);
}

export async function pauseStream(deps: AccessDeps, ctx: Context, streamId: string): Promise<DataSiloStreamView> {
  const { stream, mine } = await visible(deps, ctx, streamId);
  if (stream.status === 'stopped') throw new AppError('conflict', 'the stream has stopped', { code: 'data_silo.stream_stopped' });
  const paused = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const paused = await dataSiloStreamRepo.pause(db, stream.id, 'person', now());
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_stream_paused', resource: { type: 'data_silo_stream', id: stream.id }, detail: { by: 'person' }, service: 'warehouse-access',
    });
    return paused;
  });
  return streamView(paused ?? stream, mine);
}

export async function resumeStream(deps: AccessDeps, ctx: Context, streamId: string, input: { pastFailedBatch?: boolean | undefined; maxRejectedPercent?: number | undefined }): Promise<DataSiloStreamView> {
  const { stream, mine } = await visible(deps, ctx, streamId);
  if (stream.status !== 'paused') throw new AppError('conflict', stream.status === 'stopped' ? 'the stream has stopped' : 'the stream is running', { code: 'data_silo.stream_not_paused' });
  const resumed = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (input.maxRejectedPercent !== undefined) await dataSiloStreamRepo.update(db, stream.id, { maxRejectedPercent: input.maxRejectedPercent });
    let resumed: DataSiloStream | undefined;
    let skipped = 0;
    if (input.pastFailedBatch === true) {
      const last = (await dataSiloStreamBatchRepo.recent(db, stream.id, 1))[0];
      if (stream.pausedBy !== 'failure' || last === undefined || last.status !== 'failed') {
        throw new AppError('conflict', 'there is no batch that could not be loaded to go on past', { code: 'data_silo.stream_no_failed_batch' });
      }
      skipped = between(last.fromOffsets as Offsets, last.untilOffsets as Offsets);
      resumed = await dataSiloStreamRepo.resumePast(db, stream.id, merged((stream.offsets ?? []) as Offsets, last.untilOffsets as Offsets), skipped);
    } else {
      resumed = await dataSiloStreamRepo.resume(db, stream.id);
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_stream_resumed', resource: { type: 'data_silo_stream', id: stream.id },
      detail: { by: 'person', past_failed_batch: input.pastFailedBatch === true, messages_skipped: skipped, ...(input.maxRejectedPercent === undefined ? {} : { max_rejected_percent: input.maxRejectedPercent }) },
      service: 'warehouse-access',
    });
    return resumed;
  });
  return streamView(resumed ?? stream, mine);
}

export async function stopStream(deps: AccessDeps, ctx: Context, streamId: string): Promise<DataSiloStreamView> {
  const { stream, mine } = await visible(deps, ctx, streamId);
  if (stream.status === 'stopped') return streamView(stream, mine);
  const stopped = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const stopped = await dataSiloStreamRepo.stop(db, stream.id);
    // A batch left loading by a worker no longer holding the stream ends: nothing more of it is loaded.
    const loading = await dataSiloStreamBatchRepo.loadingOf(db, stream.id);
    if (loading !== undefined && (stream.claimedUntil === null || Date.parse(stream.claimedUntil) < Date.now())) {
      await dataSiloStreamBatchRepo.finish(db, loading.id, {
        status: 'failed', failureCode: 'data_silo.stream_stopped', failureMessage: 'The stream was stopped before this batch was loaded.', rowsLoaded: 0, rowsRejected: 0, reasons: [],
      });
    }
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_stream_stopped', resource: { type: 'data_silo_stream', id: stream.id }, detail: {}, service: 'warehouse-access',
    });
    return stopped;
  });
  return streamView(stopped ?? stream, mine);
}

// ----------------------------------------------------------------------------- the worker

export type BatchOutcome = 'loaded' | 'idle' | 'paused' | 'again' | 'gone';

/** Problems tried again past: the brokers, connect-runtime or the engine not answering for now. */
function passing(error: unknown): boolean {
  if (!isAppError(error)) return true;
  return error.retryable || ['unavailable', 'timeout', 'capacity', 'source_unreachable', 'upstream', 'rate_limited'].includes(error.category);
}

/**
 * One batch of a stream a worker holds: checked, read, recorded, loaded, and the offsets moved on, or the stream paused
 * saying why. Each step's outcome is kept before the next, so a worker lost part way leaves nothing another cannot finish.
 */
export async function runStreamBatch(deps: AccessDeps, ref: { organisationId: string; id: string }, correlationId: string): Promise<BatchOutcome> {
  const pool = deps.databases.pool('control');
  const org: RequestContext = { organisationId: ref.organisationId };
  const found = await inTransaction(pool, org, async (db) => {
    const stream = await dataSiloStreamRepo.findById(db, ref.id);
    if (stream === undefined) return undefined;
    const computeLeft = await mustHaveCompute(deps, db).then(() => null, (error: unknown) => {
      if (isAppError(error) && error.code === 'data_silo.compute_used') return error.message;
      throw error;
    });
    return {
      stream, computeLeft,
      member: await membershipRepo.findById(db, stream.membershipId),
      project: await warehouseProjectRepo.findByOrganisationId(db, ref.organisationId),
      database: await dataSiloDatabaseRepo.findById(db, stream.databaseId),
      level: (await dataSiloDatabaseAccessRepo.accessOf(db, stream.membershipId)).find((a) => a.databaseId === stream.databaseId)?.level,
      loading: await dataSiloStreamBatchRepo.loadingOf(db, stream.id),
      sequence: await dataSiloStreamBatchRepo.nextSequence(db, stream.id),
    };
  }, { readOnly: true });
  if (found === undefined) return 'gone';
  const { stream, computeLeft, member, project, database, level } = found;
  if (stream.status === 'stopped' || (stream.status === 'paused' && stream.pausedBy !== 'compute')) {
    await inTransaction(pool, org, (db) => dataSiloStreamRepo.release(db, stream.id, stream.nextRunAt));
    return 'gone';
  }
  const event = (db: Parameters<typeof recordEvent>[0], name: 'data_silo_stream_paused' | 'data_silo_stream_resumed', detail: Record<string, string | number | boolean | null>) =>
    recordEvent(db, org, correlationId, { event: name, resource: { type: 'data_silo_stream', id: stream.id }, detail, service: 'warehouse-access' });

  // D-16: paused while the allowance is used; running again by itself once there is compute.
  if (computeLeft !== null) {
    await inTransaction(pool, org, async (db) => {
      if (stream.status === 'running') {
        await dataSiloStreamRepo.pause(db, stream.id, 'compute', later(COMPUTE_AGAIN_MS), { code: 'data_silo.compute_used', message: computeLeft });
        await event(db, 'data_silo_stream_paused', { by: 'compute' });
      } else {
        await dataSiloStreamRepo.release(db, stream.id, later(COMPUTE_AGAIN_MS));
      }
    });
    return 'paused';
  }
  if (stream.status === 'paused') {
    await inTransaction(pool, org, async (db) => {
      await dataSiloStreamRepo.resume(db, stream.id);
      await dataSiloStreamRepo.update(db, stream.id, { claimedUntil: later(STREAM_HOLD_SECONDS * 1000) });
      await event(db, 'data_silo_stream_resumed', { by: 'compute' });
    });
  }

  /** Paused, saying why, its owner told; a batch that was loading ends failed, or one is kept to say so. */
  const pauseFor = async (code: string, message: string, batch?: DataSiloStreamBatch, counts?: { rowsRejected: number; reasons: string[] }): Promise<BatchOutcome> => {
    const failed = await inTransaction(pool, org, async (db) => {
      const end = { status: 'failed' as const, failureCode: code, failureMessage: message, rowsLoaded: 0, rowsRejected: counts?.rowsRejected ?? 0, reasons: counts?.reasons ?? [] };
      const failed = batch !== undefined
        ? await dataSiloStreamBatchRepo.finish(db, batch.id, end)
        : await dataSiloStreamBatchRepo.insert(db, {
          id: uuidv7(), organisationId: ref.organisationId, streamId: stream.id, sequence: String(found.sequence),
          fromOffsets: (stream.offsets ?? []) as never, untilOffsets: (stream.offsets ?? []) as never,
          loadLabel: `silo_stream_${uuidv7().replaceAll('-', '')}`, messages: 0, status: 'failed', finishedAt: now(),
          failureCode: code, failureMessage: message, rowsLoaded: '0', rowsRejected: '0',
        });
      await dataSiloStreamRepo.pause(db, stream.id, 'failure', now(), { code, message });
      await event(db, 'data_silo_stream_paused', { by: 'failure', failure: code });
      return failed;
    });
    if (failed !== undefined) {
      await deps.services.call(raiseNotification, {
        body: { recipientMembershipId: stream.membershipId, kind: 'data_silo_stream_paused', source: { dataSiloStreamBatchId: failed.id }, channels: ['in_app'] },
      }, { request: org, correlationId }).catch((error: unknown) => {
        deps.logger.failure('the owner of a paused Data Silo stream could not be told', error, { event: 'data_silo.stream_notice_failed', organisationId: ref.organisationId });
      });
    }
    return 'paused';
  };
  /** Tried again a minute later, the problem shown on the stream meanwhile. */
  const again = async (error: unknown): Promise<BatchOutcome> => {
    const problem = isAppError(error) ? { code: error.code, message: sentence(error.message) } : { code: 'data_silo.stream_problem', message: 'Something went wrong reading or loading the topic. It is tried again shortly.' };
    await inTransaction(pool, org, (db) => dataSiloStreamRepo.release(db, stream.id, later(PROBLEM_AGAIN_MS), problem));
    if (!isAppError(error)) deps.logger.failure('a Data Silo stream\'s batch failed; it is tried again', error, { event: 'data_silo.stream_failed', organisationId: ref.organisationId });
    return 'again';
  };

  // Its owner, as any load's: still in the organisation, allowed to write the table and to read the connection.
  if (member === undefined || member.status !== 'active') {
    return pauseFor('data_silo.stream_owner_gone', 'Its owner is no longer an active member of the organisation. Someone who may write the table can make the stream again.', found.loading);
  }
  if (availability(deps, project) !== null) return pauseFor('data_silo.unavailable', 'The organisation has no Data Silo to load into.', found.loading);
  if (database === undefined || database.status !== 'active') return pauseFor('data_silo.database_dropped', 'That database has been dropped.', found.loading);
  if (level !== 'write') return pauseFor('data_silo.load_write_denied', 'Its owner no longer has write access to that database.', found.loading);
  const engine = dataSiloOf(deps);
  if (engine.loadFileAs === undefined) return pauseFor('config.data_silo_load_port', 'Streams are not available in this Silo.', found.loading);
  const owner: Context = { request: { organisationId: ref.organisationId, membershipId: stream.membershipId, userId: member.userId }, correlationId };
  try {
    await mayReadConnection(deps, owner, stream.connectionId, true);
  } catch (error) {
    if (passing(error)) return again(error);
    return pauseFor('data_silo.stream_connection', 'Its owner may no longer read the Kafka connection, or the connection is marked.', found.loading);
  }

  const topic = topicOf(deps, owner, stream.connectionId, stream.objectName);
  const kept = (stream.offsets ?? []) as Offsets;
  let batch = found.loading;
  let read: Read;
  let more = false;
  try {
    if (batch !== undefined) {
      // The batch a failure or a restart left: its own range again, under its own label.
      await inTransaction(pool, org, (db) => dataSiloStreamBatchRepo.attempted(db, batch!.id));
      const answer = await topic({
        op: 'read', from: batch.fromOffsets as Offsets, until: batch.untilOffsets as Offsets,
        maxMessages: KAFKA_MAX_MESSAGES, maxBytes: KAFKA_MAX_FETCH_BYTES, waitMs: 2_000,
      });
      if (answer.op !== 'read') throw new AppError('integrity', 'connect-runtime answered a read with something else', { code: 'data_silo.stream_reply' });
      read = answer;
    } else {
      const offsets = await topic({ op: 'offsets' });
      if (offsets.op !== 'offsets') throw new AppError('integrity', 'connect-runtime answered offsets with something else', { code: 'data_silo.stream_reply' });
      const at = new Map(kept.map((o) => [o.partition, o.offset]));
      const from: Offsets = [];
      const until: Offsets = [];
      for (const p of offsets.partitions) {
        // A partition added since the stream started is read from its first message: every one of them is new.
        const start = at.get(p.partition) ?? p.low;
        if (BigInt(start) < BigInt(p.high)) {
          from.push({ partition: p.partition, offset: start });
          until.push({ partition: p.partition, offset: p.high });
        }
      }
      if (from.length === 0) {
        await inTransaction(pool, org, (db) => dataSiloStreamRepo.progress(db, stream.id, {
          offsets: merged(kept, offsets.partitions.map((p) => ({ partition: p.partition, offset: at.get(p.partition) ?? p.low }))),
          rowsLoaded: 0, rowsRejected: 0, messagesExpired: 0, batchLoaded: false, nextRunAt: later(stream.everySeconds * 1000),
        }));
        return 'idle';
      }
      const answer = await topic({ op: 'read', from, until, maxMessages: BATCH_MESSAGES, maxBytes: BATCH_BYTES, waitMs: 2_000 });
      if (answer.op !== 'read') throw new AppError('integrity', 'connect-runtime answered a read with something else', { code: 'data_silo.stream_reply' });
      read = answer;
      const end = new Map(until.map((u) => [u.partition, BigInt(u.offset)]));
      more = read.next.some((n) => BigInt(n.offset) < (end.get(n.partition) ?? 0n));
      if (read.records.length === 0 && read.rejected.length === 0) {
        // Nothing to load (decode skipped every message, or the range was compacted away): the offsets move on.
        await inTransaction(pool, org, (db) => dataSiloStreamRepo.progress(db, stream.id, {
          offsets: merged(kept, read.next), rowsLoaded: 0, rowsRejected: 0, messagesExpired: expiredCount(read), batchLoaded: false,
          nextRunAt: more ? now() : later(stream.everySeconds * 1000),
        }));
        return 'idle';
      }
      // The range is kept before anything is loaded, with the label its load carries on every attempt.
      const effectiveFrom = merged(from, read.expired.map((e) => ({ partition: e.partition, offset: e.low })));
      const batchId = uuidv7();
      batch = await inTransaction(pool, org, (db) => dataSiloStreamBatchRepo.insert(db, {
        id: batchId, organisationId: ref.organisationId, streamId: stream.id, sequence: String(found.sequence),
        fromOffsets: effectiveFrom as never, untilOffsets: read.next as never, loadLabel: `silo_stream_${batchId.replaceAll('-', '')}`,
        messages: read.messages, messagesExpired: String(expiredCount(read)),
      }));
    }
  } catch (error) {
    if (passing(error)) return again(error);
    return pauseFor(isAppError(error) ? error.code : 'data_silo.stream_failed', isAppError(error) ? sentence(error.message) : 'The topic could not be read.', batch);
  }

  // Messages that do not decode count against the share of rows the owner allowed to be rejected.
  const allowed = Math.floor((read.records.length + read.rejected.length) * stream.maxRejectedPercent / 100);
  const decodeReasons = read.rejected.slice(0, 20).map(rejectedWords);
  if (read.rejected.length > allowed || read.records.length === 0) {
    return pauseFor('data_silo.stream_rejected',
      `${read.rejected.length} of the batch's ${read.records.length + read.rejected.length} messages could not be made rows, more than the ${stream.maxRejectedPercent}% allowed: nothing of the batch was loaded.`,
      batch, { rowsRejected: read.rejected.length, reasons: decodeReasons });
  }
  const mapping = stream.mapping as Mapped[];
  const lines = read.records.map((r) => JSON.stringify(Object.fromEntries(mapping.map((m) => [m.column, engineValue(r.row[m.field] ?? null, m.type)]))));
  const body = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  const engineShare = read.records.length === 0 ? 0 : (allowed - read.rejected.length) / read.records.length;

  const startedAt = now();
  let outcome: Awaited<ReturnType<NonNullable<typeof engine.loadFileAs>>>;
  try {
    const user = await ensurePersonUser(deps, owner, project!, stream.membershipId);
    await bringIntoLine(deps, owner, stream.membershipId, user);
    outcome = await engine.loadFileAs({ user, password: engine.passwordOf(user) }, {
      database: database.engineName, table: stream.tableName, format: 'json', json: { layout: 'lines' },
      columns: mapping.map((m) => m.column), jsonPaths: mapping.map((m) => m.column), maxRejectedShare: Math.max(0, engineShare),
      label: batch.loadLabel, body: { bytes: body.length, read: async function* () { yield body; } },
    });
  } catch (error) {
    if (isAppError(error) && error.code === 'data_silo.denied') {
      return pauseFor('data_silo.load_write_denied', 'The Data Silo refused the batch: its owner may not write that table.', batch);
    }
    if (passing(error)) return again(error);
    return pauseFor(isAppError(error) ? error.code : 'data_silo.stream_failed', 'The batch could not be loaded: nothing of it reached the table.', batch);
  }
  const finishedAt = now();
  const known = outcome.loaded >= 0;
  const named = (r: string) => r.replace(/^Reason:\s*/i, '');
  const reasons = [...decodeReasons, ...outcome.reasons.map(named)].slice(0, 20);
  if (!outcome.ok) {
    const why = outcome.engineMessage !== null
      ? `The Data Silo could not read the batch: ${outcome.engineMessage}`
      : `The batch has more rows whose values do not fit their columns than the ${stream.maxRejectedPercent}% allowed: nothing of it was loaded.`;
    return pauseFor('data_silo.stream_rejected', why, batch, { rowsRejected: read.rejected.length + outcome.rejected, reasons });
  }
  const rowsLoaded = known ? outcome.loaded : 0;
  const rowsRejected = read.rejected.length + (known ? outcome.rejected : 0);
  await inTransaction(pool, org, async (db) => {
    await dataSiloStreamBatchRepo.finish(db, batch!.id, {
      // Null where the engine had taken the batch on an earlier attempt: it does not say again how many rows.
      status: 'loaded', rowsLoaded: known ? outcome.loaded : null, rowsRejected: known ? rowsRejected : null, reasons,
    });
    await recordComputeUsed(db, correlationId, { organisationId: ref.organisationId, kind: 'load', sourceId: batch!.id, membershipId: stream.membershipId, startedAt, finishedAt });
    await dataSiloStreamRepo.progress(db, stream.id, {
      offsets: merged(kept, batch!.untilOffsets as Offsets), rowsLoaded, rowsRejected, messagesExpired: found.loading === undefined ? expiredCount(read) : 0,
      batchLoaded: true, nextRunAt: more ? now() : later(stream.everySeconds * 1000),
    });
  });
  return 'loaded';
}

/** Streams due a batch, taken and run one after another; how many loaded a batch. */
export async function runDueStreams(deps: AccessDeps, correlationId: string, limit = 10): Promise<number> {
  const due = await inTransaction(deps.databases.pool('control'), {}, (db) => dataSiloStreamRepo.claimDue(db, now(), STREAM_HOLD_SECONDS, limit));
  let loaded = 0;
  for (const ref of due) {
    try {
      if ((await runStreamBatch(deps, ref, correlationId)) === 'loaded') loaded += 1;
    } catch (error) {
      deps.logger.failure('a Data Silo stream could not be run; it is tried again once its hold ends', error, { event: 'data_silo.stream_failed', organisationId: ref.organisationId });
    }
  }
  return loaded;
}
