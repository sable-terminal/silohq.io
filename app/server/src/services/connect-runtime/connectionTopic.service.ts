// A Kafka connection's topic, for a stream into the Data Silo (ENG-688; Tommy, 22 December 2026, D-1;
// contracts/connect-runtime/connectionTopic.contract.ts). The caller (warehouse-access) has checked the stream's owner may
// read the connection; the request goes out as any read of the topic does, through the credential service, which holds
// the login, and is decoded here with the manifest's own decode.

import type { KafkaSource } from '../../contracts/connect/manifest.contract.ts';
import type { TopicAnswer, TopicOperation } from '../../contracts/connect-runtime/connectionTopic.contract.ts';
import { topicOperation } from '../../contracts/connect-runtime/connectionTopic.contract.ts';
import { sendKafkaRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { parametersOf } from '../../contracts/connect/parameters.contract.ts';
import { decodeKafkaMessages, type KafkaOperation } from './protocols/kafka/kafka.protocol.ts';
import type { RuntimeDeps } from './read.service.ts';
import { load, type Caller } from './write.service.ts';

export async function readConnectionTopic(deps: RuntimeDeps, caller: Caller, connectionId: string, objectName: string | undefined, asked: TopicOperation): Promise<TopicAnswer> {
  const operation = topicOperation.parse(asked);
  const { connection, manifest } = await load(deps, caller, connectionId, false);
  if (manifest.protocol.kind !== 'kafka') {
    throw new AppError('validation', 'a stream reads a Kafka connection\'s topic', { code: 'topic.not_kafka' });
  }
  const topics = manifest.objects.filter((o) => o.source.kind === 'kafka' && (objectName === undefined || o.name === objectName));
  if (operation.op === 'describe') {
    return {
      op: 'describe',
      topics: topics.map((o) => ({ object: o.name, label: o.label ?? o.name, topic: (o.source as KafkaSource).topic, fields: o.fields.map((f) => ({ name: f.name, type: f.type })) })),
    };
  }
  const object = objectName === undefined ? undefined : topics[0];
  if (object === undefined) throw new AppError('not_found', 'the connection has no such topic', { code: 'topic.not_found' });
  const source = object.source as KafkaSource;
  const call = (kafka: KafkaOperation) => deps.services.call(sendKafkaRequest, { body: { connectionId: connection.id, reason: 'query', operation: kafka } },
    { request: caller.request, correlationId: caller.correlationId, signal: caller.signal });
  switch (operation.op) {
    case 'offsets': {
      const answer = await call({ kind: 'offsets', topic: source.topic });
      if (answer.kind !== 'offsets') throw new AppError('integrity', 'the mediator answered offsets with messages', { code: 'kafka.reply_unexpected' });
      return { op: 'offsets', partitions: answer.partitions };
    }
    case 'read': {
      const answer = await call({
        kind: 'fetch', topic: source.topic, from: operation.from, ...(operation.until === undefined ? {} : { until: operation.until }),
        maxMessages: operation.maxMessages, maxBytes: operation.maxBytes, waitMs: operation.waitMs,
      });
      if (answer.kind !== 'fetch') throw new AppError('integrity', 'the mediator answered a fetch with offsets', { code: 'kafka.reply_unexpected' });
      const decoded = await decodeKafkaMessages({
        source, fields: object.fields, messages: answer.messages, params: parametersOf(connection.parameters), now: new Date(), typed: false,
        stats: { pages: 1, sourceRows: 0, typeMismatches: 0, retries: 0 },
      });
      return { op: 'read', messages: answer.messages.length, records: decoded.records, rejected: decoded.rejected, next: answer.next, expired: answer.expired };
    }
  }
}
