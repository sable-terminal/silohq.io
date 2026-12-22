// Kafka through the single mediator (ENG-688; Tommy, 22 December 2026, D-1; spec 61.3): the credential service opens the
// connection's SASL login and connects to its brokers itself, so the login never leaves it; the cell asks for a topic's
// offsets, or its messages from offsets it gives, and decodes them.
//
// - The brokers are the manifest's; every socket the client opens (the brokers a broker names included) is made under the
//   cell's egress rules (egress.infra kafkaSockets): public addresses, or a private one inside the organisation's link.
//   TLS unless the manifest says the brokers do not speak it.
// - The login: a username and a password, sent as SASL PLAIN or SCRAM as the manifest says; kafkajs takes them as strings,
//   the one place a secret becomes a JavaScript string, inside this process and for this request only.
// - Stateless: a client per request, connected, used and disconnected. Silo keeps the offsets itself, so nothing is
//   committed to the brokers: a fetch reads under a group of its own that is never committed to and is gone once it leaves.
// - Bounded: at most maxMessages messages and maxBytes of values; more read than that is left for the next fetch. With
//   until, each partition stops before its offset there, so a range recorded once is read again exactly.
// - An offset the topic no longer holds (its retention removed the messages before Silo read them) is never jumped past
//   in silence: the partition is read from its first offset, and the gap is said in expired.
//   Every use is an unwrap on the ledger, as for any opened login.

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { z } from 'zod';
import type { sendKafkaRequest } from '../../contracts/credential/connectionCredential.contract.ts';
import type { TcpEgress } from '../../infra/egress.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { Caller, ConnectionCredentials, ConnectionUnwrapReason } from './connectionCredential.service.ts';

// kafkajs is CommonJS.
const { Kafka, logLevel } = createRequire(import.meta.url)('kafkajs') as typeof import('kafkajs');

type Operation = z.output<typeof sendKafkaRequest.body>['operation'];
type Reply = z.output<typeof sendKafkaRequest.response>;
type Login = { mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512'; username: string; password: string } | undefined;

/** Kafka's own refusals, in words that say what to do; the client's text is never passed on (it can quote the request). */
function refusal(error: unknown): AppError {
  const name = (error as { name?: string }).name ?? '';
  const message = String((error as { message?: string }).message ?? '');
  if (/SASL|Authentication/i.test(name) || /SASL|authentication/i.test(message)) {
    return new AppError('unauthenticated', 'the Kafka brokers refused the login: check the connection\'s username and password, and its SASL mechanism', { code: 'kafka.login_refused' });
  }
  if (/private address|EgressRefused/i.test(message) || (error as { cause?: unknown }).cause instanceof Error && /private address/.test(String((error as { cause: Error }).cause.message))) {
    return new AppError('forbidden', 'a Kafka broker is at an address Silo does not reach: a private address is reached only inside the organisation\'s private link', { code: 'egress.private_address' });
  }
  if (/UNKNOWN_TOPIC_OR_PARTITION|does not host this topic-partition|This server does not host/i.test(message)) {
    return new AppError('not_found', 'there is no such topic on the brokers', { code: 'kafka.topic_not_found' });
  }
  if (/TOPIC_AUTHORIZATION_FAILED|GROUP_AUTHORIZATION_FAILED|Not authorized/i.test(message)) {
    return new AppError('forbidden', 'the login may not read that topic: the brokers must allow it to read the topic and to use a consumer group', { code: 'kafka.not_authorised' });
  }
  return new AppError('source_unreachable', 'the Kafka brokers could not be reached', { code: 'kafka.unreachable', retryable: true });
}

export function createKafkaMediator(deps: { credentials: ConnectionCredentials; tcp: TcpEgress; timeoutMs?: number }) {
  const timeoutMs = deps.timeoutMs ?? 30_000;

  async function withClient<T>(brokers: readonly string[], tls: boolean, login: Login, privateLinks: readonly string[] | undefined,
    use: (kafka: InstanceType<typeof Kafka>) => Promise<T>): Promise<T> {
    const kafka = new Kafka({
      clientId: 'silo', brokers: [...brokers], ssl: tls, connectionTimeout: timeoutMs, requestTimeout: timeoutMs,
      socketFactory: deps.tcp.kafkaSockets(privateLinks) as never,
      ...(login === undefined ? {} : { sasl: login as never }),
      retry: { retries: 2 }, logLevel: logLevel.NOTHING,
    });
    try {
      return await use(kafka);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw refusal(error);
    }
  }

  async function offsets(kafka: InstanceType<typeof Kafka>, topic: string): Promise<Reply> {
    const admin = kafka.admin();
    await admin.connect();
    try {
      const found = await admin.fetchTopicOffsets(topic);
      return { kind: 'offsets', partitions: found.map((p) => ({ partition: p.partition, low: p.low, high: p.high })).sort((a, b) => a.partition - b.partition) };
    } finally {
      await admin.disconnect().catch(() => undefined);
    }
  }

  async function fetch(kafka: InstanceType<typeof Kafka>, operation: Extract<Operation, { kind: 'fetch' }>): Promise<Reply> {
    const consumer = kafka.consumer({ groupId: `silo-read-${randomUUID()}`, allowAutoTopicCreation: false, maxBytes: operation.maxBytes });
    const next = new Map(operation.from.map((f) => [f.partition, BigInt(f.offset)]));
    const until = new Map((operation.until ?? []).map((u) => [u.partition, BigInt(u.offset)]));
    const wanted = new Set(next.keys());
    const messages: Extract<Reply, { kind: 'fetch' }>['messages'] = [];
    const expired: Extract<Reply, { kind: 'fetch' }>['expired'] = [];
    let bytes = 0;
    let full = false;
    /** Each partition's end as the brokers last said: once every partition is read to it, there is nothing to wait for. */
    const ends = new Map<number, bigint>();
    const stopOf = (p: number): bigint => {
      const end = ends.get(p)!;
      const bound = until.get(p);
      return bound !== undefined && bound < end ? bound : end;
    };
    const answer = (): Reply => ({ kind: 'fetch', messages, next: [...next].map(([partition, offset]) => ({ partition, offset: String(offset) })), expired });
    // The partitions' first and next offsets first: where nothing new has arrived, nothing is read and no group is joined.
    const admin = kafka.admin();
    await admin.connect();
    try {
      for (const p of await admin.fetchTopicOffsets(operation.topic)) {
        ends.set(p.partition, BigInt(p.high));
        const from = next.get(p.partition);
        if (from !== undefined && from < BigInt(p.low)) {
          expired.push({ partition: p.partition, from: String(from), low: p.low });
          next.set(p.partition, BigInt(p.low));
        }
      }
    } finally {
      await admin.disconnect().catch(() => undefined);
    }
    for (const p of wanted) {
      if (!ends.has(p)) throw new AppError('not_found', `the topic has no partition ${p}`, { code: 'kafka.partition_not_found' });
    }
    if ([...wanted].every((p) => next.get(p)! >= stopOf(p))) return answer();
    await consumer.connect();
    try {
      await consumer.subscribe({ topic: operation.topic, fromBeginning: false });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, operation.waitMs);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        consumer.run({
          autoCommit: false,
          eachBatchAutoResolve: false,
          eachBatch: async ({ batch }) => {
            if (full || !wanted.has(batch.partition)) return;
            const bound = until.get(batch.partition);
            for (const m of batch.messages) {
              const offset = BigInt(m.offset);
              if (offset < next.get(batch.partition)!) continue;
              if (bound !== undefined && offset >= bound) {
                // Nothing more of the range: a gap before the bound is one the topic compacted away.
                next.set(batch.partition, bound);
                break;
              }
              const size = m.value?.length ?? 0;
              if (messages.length >= operation.maxMessages || (bytes + size > operation.maxBytes && messages.length > 0)) {
                full = true;
                break;
              }
              messages.push({
                partition: batch.partition, offset: m.offset, timestamp: new Date(Number(m.timestamp)).toISOString(),
                key: m.key === null ? null : m.key.toString('utf8'), valueBase64: m.value === null ? null : m.value.toString('base64'),
              });
              bytes += size;
              next.set(batch.partition, offset + 1n);
            }
            ends.set(batch.partition, BigInt(batch.highWatermark));
            if (full || [...wanted].every((p) => next.get(p)! >= stopOf(p))) done();
          },
        }).catch(reject);
        // Each partition read from the offset Silo kept, never the group's.
        for (const [partition, offset] of next) consumer.seek({ topic: operation.topic, partition, offset: String(offset) });
      });
    } finally {
      await consumer.disconnect().catch(() => undefined);
    }
    return answer();
  }

  return {
    async request(caller: Caller, connectionId: string, reason: ConnectionUnwrapReason, operation: Operation): Promise<Reply> {
      const loaded = await deps.credentials.load(caller, connectionId);
      deps.credentials.usable(loaded, reason);
      const { manifest } = loaded;
      if (manifest.protocol.kind !== 'kafka' || manifest.transport.viaAgent) {
        throw new AppError('validation', 'this connection is not reached over Kafka from the cell', { code: 'connection.not_kafka' });
      }
      const { brokers, tls, sasl } = manifest.protocol;
      const run = (login: Login) => withClient(brokers, tls, login, loaded.privateLinks,
        (kafka) => (operation.kind === 'offsets' ? offsets(kafka, operation.topic) : fetch(kafka, operation)));
      if (sasl === 'none') return run(undefined);
      const roleOf = new Map(manifest.auth.fields.map((f) => [f.name, f.role]));
      const needed = loaded.rows.filter((r) => r.custody === 'cell' && roleOf.has(r.fieldName));
      return deps.credentials.open(caller, needed, reason, async (values) => {
        const byRole = (role: string) => [...values].find(([name]) => roleOf.get(name) === role)?.[1];
        const username = byRole('username');
        const password = byRole('password');
        if (username === undefined || password === undefined) {
          throw new AppError('unauthenticated', 'the connection has no Kafka login; connect it', { code: 'credential.missing', details: { field: username === undefined ? 'username' : 'password' } });
        }
        return run({ mechanism: sasl, username: username.toString('utf8'), password: password.toString('utf8') });
      });
    },
  };
}

export type KafkaMediator = ReturnType<typeof createKafkaMediator>;
