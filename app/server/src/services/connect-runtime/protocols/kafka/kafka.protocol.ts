// The Kafka protocol engine (ENG-688; Tommy, 22 December 2026, D-1): the cell's half of the credential service's Kafka
// mediator. The credential service connects to the brokers with the login it holds and returns a topic's offsets or its
// messages; the cell decodes each message with the manifest's JSONata and reads the fields by their paths.
//
// - A read (Ask, a pipeline step) is the latest messages of each partition, as the source declares (latest of each); more
//   than one step may read are refused, never truncated.
// - A message's value is JSON or text as the source declares; a value that does not parse as declared is refused with its
//   partition and offset, never guessed. A message with no value (a deletion marker) gives value null. decode gives the
//   record, or null to skip a message.
// - A Data Silo stream reads the topic itself through readConnectionTopic (connectionTopic.service.ts), batch by batch,
//   with the same decoding, rejecting a message that does not decode instead of refusing the batch.
// - A message's bytes and what decode makes of them are record values: never logged, never in an error.

import type { z } from 'zod';
import type { KafkaSource, ManifestField, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import { KAFKA_MAX_FETCH_BYTES, KAFKA_MAX_MESSAGES, type sendKafkaRequest } from '../../../../contracts/credential/connectionCredential.contract.ts';
import { AppError, isAppError } from '../../../../utils/errors.util.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import { coerce, getPath, rowsBound, type ProtocolEngine, type ReadContext, type ReadStats, type Row } from '../../engine.service.ts';

export type KafkaOperation = z.input<typeof sendKafkaRequest.body>['operation'];
export type KafkaAnswer = z.output<typeof sendKafkaRequest.response>;
export type KafkaMessage = Extract<KafkaAnswer, { kind: 'fetch' }>['messages'][number];
export type KafkaOffsets = { partition: number; offset: string }[];

/** Why a message was not made a record: its value is not what the source declares, or decode failed on it. */
export type KafkaRejection = { partition: number; offset: string; reason: 'not_json' | 'not_text' | 'decode_failed' };

/** A message's value as the source declares it: JSON, text, or null where it has none. */
function valueOf(source: KafkaSource, message: KafkaMessage): { ok: true; value: unknown } | { ok: false; reason: 'not_json' | 'not_text' } {
  if (message.valueBase64 === null) return { ok: true, value: null };
  const bytes = Buffer.from(message.valueBase64, 'base64');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: source.payload === 'json' ? 'not_json' : 'not_text' };
  }
  if (source.payload === 'text') return { ok: true, value: text };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: 'not_json' };
  }
}

/**
 * Messages made records: each decoded from { key, value, partition, offset, timestamp }, its fields read by their paths.
 * typed: each field's value made its declared type (a value that does not fit is null, and counted); otherwise each is
 * passed on as decode gave it, for a load whose table types it strictly.
 */
export async function decodeKafkaMessages(input: {
  source: KafkaSource; fields: readonly ManifestField[]; messages: readonly KafkaMessage[];
  params: Record<string, string>; now: Date; typed: boolean; stats: ReadStats;
}): Promise<{ records: { partition: number; offset: string; row: Row }[]; rejected: KafkaRejection[] }> {
  const decode = compileExpression('source.decode', 'jsonata', input.source.decode.jsonata);
  const records: { partition: number; offset: string; row: Row }[] = [];
  const rejected: KafkaRejection[] = [];
  for (const message of input.messages) {
    const value = valueOf(input.source, message);
    if (!value.ok) {
      rejected.push({ partition: message.partition, offset: message.offset, reason: value.reason });
      continue;
    }
    let record: unknown;
    try {
      record = await decode.evaluate({
        input: { key: message.key, value: value.value, partition: message.partition, offset: message.offset, timestamp: message.timestamp },
        params: input.params,
      }, input.now);
    } catch (error) {
      if (!isAppError(error)) throw error;
      rejected.push({ partition: message.partition, offset: message.offset, reason: 'decode_failed' });
      continue;
    }
    if (record === null || record === undefined) continue;
    input.stats.sourceRows += 1;
    const row: Row = {};
    for (const field of input.fields) {
      const found = getPath(record, field.path ?? field.name);
      row[field.name] = input.typed ? coerce(found, field.type, input.stats) : found ?? null;
    }
    records.push({ partition: message.partition, offset: message.offset, row });
  }
  return { records, rejected };
}

const REJECTED_WORDS: Record<KafkaRejection['reason'], string> = {
  not_json: 'is not JSON', not_text: 'is not UTF-8 text', decode_failed: 'could not be decoded by the connection\'s decode expression',
};

/** A rejection in words for the person: where the message is, never what it holds. */
export function rejectionWords(r: KafkaRejection): string {
  return `the message at offset ${r.offset} of partition ${r.partition} ${REJECTED_WORDS[r.reason]}`;
}

export const kafkaEngine: ProtocolEngine = {
  async read(ctx: ReadContext, object: ManifestObject, _native, fields: readonly ManifestField[]): Promise<Row[]> {
    const source = object.source as KafkaSource;
    if (ctx.kafka === undefined) throw new AppError('configuration', 'a Kafka topic is read through the credential service', { code: 'kafka.unavailable' });
    const offsets = await ctx.kafka({ kind: 'offsets', topic: source.topic });
    if (offsets.kind !== 'offsets') throw new AppError('integrity', 'the mediator answered offsets with messages', { code: 'kafka.reply_unexpected' });
    const latest = BigInt(source.latest);
    // Each partition's latest messages: from the later of its first offset and its end less latest, to its end.
    let from: KafkaOffsets = [];
    const until: KafkaOffsets = [];
    for (const p of offsets.partitions) {
      const low = BigInt(p.low);
      const high = BigInt(p.high);
      const start = high - latest > low ? high - latest : low;
      if (start >= high) continue;
      from.push({ partition: p.partition, offset: String(start) });
      until.push({ partition: p.partition, offset: p.high });
    }
    const messages: KafkaMessage[] = [];
    while (from.length > 0) {
      if (performance.now() > ctx.deadline) throw new AppError('timeout', 'the topic could not be read within the step\'s time', { code: 'kafka.read_timeout' });
      const answer = await ctx.kafka({
        kind: 'fetch', topic: source.topic, from, until,
        maxMessages: Math.min(KAFKA_MAX_MESSAGES, ctx.maxRows + 1 - messages.length), maxBytes: KAFKA_MAX_FETCH_BYTES, waitMs: 1_000,
      });
      if (answer.kind !== 'fetch') throw new AppError('integrity', 'the mediator answered a fetch with offsets', { code: 'kafka.reply_unexpected' });
      ctx.stats.pages += 1;
      messages.push(...answer.messages);
      if (messages.length > ctx.maxRows) throw rowsBound(ctx);
      // A round that read nothing has nothing more to read (the rest of a range compacted away).
      if (answer.messages.length === 0) break;
      const ends = new Map(until.map((u) => [u.partition, BigInt(u.offset)]));
      from = answer.next.filter((n) => BigInt(n.offset) < (ends.get(n.partition) ?? 0n));
    }
    const decoded = await decodeKafkaMessages({ source, fields, messages, params: ctx.params, now: ctx.now, typed: true, stats: ctx.stats });
    const first = decoded.rejected[0];
    if (first !== undefined) {
      throw new AppError('validation', rejectionWords(first), {
        code: 'kafka.message_invalid', details: { partition: first.partition, offset: first.offset, reason: first.reason },
      });
    }
    return decoded.records.map((r) => r.row);
  },
};
