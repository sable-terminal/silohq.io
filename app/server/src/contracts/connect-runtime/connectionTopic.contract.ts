// A Kafka connection's topic, for a stream into the organisation's Data Silo (ENG-688; Tommy, 22 December 2026, D-1):
// what the topic gives (its fields and their types), its partitions' first and next offsets, and its messages from offsets
// Silo keeps, decoded as any read of the topic is. The topic is one of the connection's objects; the credential service
// holds the login and connects to the brokers itself, so the Data Silo's engine never reaches them. warehouse-access asks
// only after checking the stream's owner may read the connection.
//
// A record's values are record values in flight: never logged, never in an error.

import { z } from 'zod';
import { FIELD_TYPES } from '../connect/manifest.contract.ts';
import { KAFKA_MAX_FETCH_BYTES, KAFKA_MAX_MESSAGES } from '../credential/connectionCredential.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

const offset = z.string().regex(/^\d{1,19}$/);
export const topicOffsets = z.array(z.strictObject({ partition: z.int().min(0).max(100_000), offset })).max(1_000);
export type TopicOffsets = z.output<typeof topicOffsets>;

export const topicOperation = z.discriminatedUnion('op', [
  /** The connection's topics (or the one named), each with the fields its records have. */
  z.strictObject({ op: z.literal('describe') }),
  z.strictObject({ op: z.literal('offsets') }),
  /**
   * Messages from the offsets given, before those in until where given (a range read again exactly), at most
   * maxMessages and maxBytes of values. A message that does not decode is rejected, said by its partition and offset.
   */
  z.strictObject({
    op: z.literal('read'), from: topicOffsets.min(1), until: topicOffsets.optional(),
    maxMessages: z.int().min(1).max(KAFKA_MAX_MESSAGES), maxBytes: z.int().min(1).max(KAFKA_MAX_FETCH_BYTES),
    waitMs: z.int().min(0).max(30_000).default(1_000),
  }),
]);
export type TopicOperation = z.input<typeof topicOperation>;

export const topicAnswer = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('describe'),
    topics: z.array(z.object({ object: z.string(), label: z.string(), topic: z.string(), fields: z.array(z.object({ name: z.string(), type: z.enum(FIELD_TYPES) })) })),
  }),
  z.object({ op: z.literal('offsets'), partitions: z.array(z.object({ partition: z.int(), low: offset, high: offset })) }),
  z.object({
    op: z.literal('read'),
    /** Messages read, records made or not. */
    messages: z.int().min(0),
    /** Each record by its message, its fields as decode gave them, untyped: the table it is loaded into types them. */
    records: z.array(z.object({ partition: z.int(), offset, row: recordValue(z.record(z.string(), z.unknown())) })),
    rejected: z.array(z.object({ partition: z.int(), offset, reason: z.enum(['not_json', 'not_text', 'decode_failed']) })),
    next: z.array(z.object({ partition: z.int(), offset })),
    /** Partitions read from their first offset because the one asked for had gone (the topic's retention). */
    expired: z.array(z.object({ partition: z.int(), from: offset, low: offset })),
  }),
]);
export type TopicAnswer = z.output<typeof topicAnswer>;

export const readConnectionTopic = defineContract({
  service: 'connect-runtime', name: 'readConnectionTopic', method: 'POST', path: '/v1/connection-topics/:connectionId',
  callers: ['warehouse-access'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 150_000,
  params: z.strictObject({ connectionId: z.uuid() }),
  /** The connection's object that is the topic: needed but to describe them all. */
  body: z.strictObject({ object: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).optional(), operation: topicOperation }),
  response: topicAnswer,
  maxBodyBytes: 256 * 1024,
});
