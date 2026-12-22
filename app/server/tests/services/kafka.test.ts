// ENG-688 (Tommy, 22 December 2026, D-1): Kafka read by Silo. The credential service's mediator against a real broker
// (npm run streams:up; skipped when it is not running): a topic's offsets, its messages from offsets Silo keeps and
// before an end where one is given, offsets the topic's retention removed said rather than passed over, and every
// broker socket under the cell's egress rules. The cell's Kafka engine, on the mediator's answers: a topic's latest
// messages decoded with the manifest's JSONata, more than a step may read refused, a message that does not parse refused
// by its place in the topic.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createConnection as tcp } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { ManifestObject } from '../../src/contracts/connect/manifest.contract.ts';
import { createTcpEgress } from '../../src/infra/egress.infra.ts';
import { kafkaEngine, type KafkaAnswer, type KafkaOperation } from '../../src/services/connect-runtime/protocols/kafka/kafka.protocol.ts';
import type { ReadContext } from '../../src/services/connect-runtime/engine.service.ts';
import { createKafkaMediator } from '../../src/services/credential/kafka.service.ts';

const BROKER = process.env['KAFKA_TEST_BROKER'] ?? '127.0.0.1:59092';
const kafkaUp = await new Promise<boolean>((resolve) => {
  const socket = tcp({ host: BROKER.split(':')[0]!, port: Number(BROKER.split(':')[1]) }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});

const { Kafka, logLevel } = createRequire(import.meta.url)('kafkajs') as typeof import('kafkajs');

describe('the Kafka mediator, against a broker', { skip: kafkaUp ? false : `no Kafka broker on ${BROKER} (npm run streams:up)` }, () => {
  const topic = `silo_mediator_${Date.now().toString(36)}`;
  const kafka = new Kafka({ clientId: 'silo-test', brokers: [BROKER], logLevel: logLevel.NOTHING });
  const admin = kafka.admin();
  // A connection as the credential service loads it: the brokers, no TLS and no login, as the local broker has.
  const manifest = { protocol: { kind: 'kafka', brokers: [BROKER], tls: false, sasl: 'none' }, transport: { viaAgent: false }, auth: { strategy: 'none', fields: [] } };
  const credentials = { load: async () => ({ manifest, privateLinks: [], rows: [] }), usable: () => undefined, open: async () => { throw new Error('no login here'); } };
  const mediator = (allowPrivate: boolean) => createKafkaMediator({
    credentials: credentials as never, tcp: createTcpEgress({ egressAllowPrivate: allowPrivate, egressTimeoutMs: 5_000, cellNetworks: [] } as never),
  });
  const ask = (operation: KafkaOperation, allowPrivate = true) => mediator(allowPrivate).request({} as never, 'connection', 'query', operation as never);
  const places = (answer: KafkaAnswer) => (answer.kind === 'fetch' ? answer.messages.map((m) => [m.partition, m.offset]).sort() : []);

  before(async () => {
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 2 }], waitForLeaders: true });
    const producer = kafka.producer();
    await producer.connect();
    // Six messages in each partition, by key.
    await producer.send({ topic, messages: Array.from({ length: 12 }, (_, i) => ({ key: String(i % 2), value: JSON.stringify({ n: i }) })) });
    await producer.disconnect();
    await admin.fetchTopicMetadata({ topics: [topic] });
  });

  after(async () => {
    await admin.deleteTopics({ topics: [topic] }).catch(() => undefined);
    await admin.disconnect();
  });

  test('a topic\'s offsets, and its messages from the offsets given, with where to read from next', async () => {
    const offsets = await ask({ kind: 'offsets', topic });
    assert.deepEqual(offsets, { kind: 'offsets', partitions: [{ partition: 0, low: '0', high: '6' }, { partition: 1, low: '0', high: '6' }] });
    const read = await ask({ kind: 'fetch', topic, from: [{ partition: 0, offset: '2' }, { partition: 1, offset: '0' }], maxMessages: 50, maxBytes: 65_536, waitMs: 3_000 });
    assert.equal(read.kind, 'fetch');
    assert.deepEqual(places(read), [[0, '2'], [0, '3'], [0, '4'], [0, '5'], [1, '0'], [1, '1'], [1, '2'], [1, '3'], [1, '4'], [1, '5']]);
    assert.deepEqual(read.kind === 'fetch' ? [read.next, read.expired] : [], [[{ partition: 0, offset: '6' }, { partition: 1, offset: '6' }], []]);
    const message = read.kind === 'fetch' ? read.messages.find((m) => m.partition === 0 && m.offset === '2')! : undefined;
    assert.deepEqual(JSON.parse(Buffer.from(message!.valueBase64!, 'base64').toString('utf8')), { n: 4 });
    // Caught up: nothing is read, and no group is joined.
    const none = await ask({ kind: 'fetch', topic, from: [{ partition: 0, offset: '6' }], maxMessages: 50, maxBytes: 65_536, waitMs: 3_000 });
    assert.deepEqual(places(none), []);
  });

  test('a range is read again exactly, before the end given; at most the messages asked for', async () => {
    const range = await ask({
      kind: 'fetch', topic, from: [{ partition: 0, offset: '0' }, { partition: 1, offset: '0' }], until: [{ partition: 0, offset: '3' }, { partition: 1, offset: '2' }],
      maxMessages: 50, maxBytes: 65_536, waitMs: 3_000,
    });
    assert.deepEqual(places(range), [[0, '0'], [0, '1'], [0, '2'], [1, '0'], [1, '1']]);
    assert.deepEqual(range.kind === 'fetch' ? range.next : [], [{ partition: 0, offset: '3' }, { partition: 1, offset: '2' }]);
    const few = await ask({ kind: 'fetch', topic, from: [{ partition: 1, offset: '0' }], maxMessages: 2, maxBytes: 65_536, waitMs: 3_000 });
    assert.deepEqual([places(few), few.kind === 'fetch' ? few.next : []], [[[1, '0'], [1, '1']], [{ partition: 1, offset: '2' }]]);
  });

  test('offsets the topic\'s retention removed are said, and the partition read from its first', async () => {
    await admin.deleteTopicRecords({ topic, partitions: [{ partition: 0, offset: '4' }] });
    const read = await ask({ kind: 'fetch', topic, from: [{ partition: 0, offset: '1' }], maxMessages: 50, maxBytes: 65_536, waitMs: 3_000 });
    assert.deepEqual(places(read), [[0, '4'], [0, '5']]);
    assert.deepEqual(read.kind === 'fetch' ? read.expired : [], [{ partition: 0, from: '1', low: '4' }]);
  });

  test('a broker at a private address is refused unless the cell reaches it (its private link)', async () => {
    await assert.rejects(ask({ kind: 'offsets', topic }, false), { code: 'egress.private_address' });
  });
});

describe('the Kafka engine, on the mediator\'s answers', () => {
  const object = {
    name: 'readings', fields: [{ name: 'sensor', type: 'string' }, { name: 'celsius', type: 'number' }, { name: 'part', type: 'integer' }],
    source: { kind: 'kafka', topic: 'readings', payload: 'json', latest: 2, decode: { jsonata: 'value.skip ? null : { "sensor": value.s, "celsius": value.c, "part": partition }' } },
  } as unknown as ManifestObject;
  const value = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64');
  function context(messages: Record<number, unknown[]>, maxRows = 100): { ctx: ReadContext; asked: KafkaOperation[] } {
    const asked: KafkaOperation[] = [];
    const ctx = {
      params: {}, now: new Date(), deadline: performance.now() + 30_000, maxRows, stats: { pages: 0, sourceRows: 0, typeMismatches: 0, retries: 0 },
      async kafka(operation: KafkaOperation): Promise<KafkaAnswer> {
        asked.push(operation);
        if (operation.kind === 'offsets') {
          return { kind: 'offsets', partitions: Object.entries(messages).map(([p, list]) => ({ partition: Number(p), low: '0', high: String(list.length) })) };
        }
        const until = new Map((operation.until ?? []).map((u) => [u.partition, Number(u.offset)]));
        const out: Extract<KafkaAnswer, { kind: 'fetch' }>['messages'] = [];
        const next = operation.from.map((f) => {
          let at = Number(f.offset);
          for (; at < (until.get(f.partition) ?? messages[f.partition]!.length); at += 1) {
            out.push({ partition: f.partition, offset: String(at), timestamp: new Date(0).toISOString(), key: null, valueBase64: value(messages[f.partition]![at]) });
          }
          return { partition: f.partition, offset: String(at) };
        });
        return { kind: 'fetch', messages: out, next, expired: [] };
      },
    } as unknown as ReadContext;
    return { ctx, asked };
  }

  test('a read is each partition\'s latest messages, decoded; decode may skip one', async () => {
    const { ctx, asked } = context({ 0: [{ s: 'a', c: 1 }, { s: 'b', c: 2 }, { s: 'c', c: 3 }], 1: [{ skip: true }, { s: 'd', c: '4.5' }] });
    const rows = await kafkaEngine.read(ctx, object, { filters: [], sort: [], limit: null, aggregate: null } as never, object.fields);
    assert.deepEqual(rows, [{ sensor: 'b', celsius: 2, part: 0 }, { sensor: 'c', celsius: 3, part: 0 }, { sensor: 'd', celsius: 4.5, part: 1 }]);
    assert.deepEqual(asked[1], { kind: 'fetch', topic: 'readings', from: [{ partition: 0, offset: '1' }, { partition: 1, offset: '0' }],
      until: [{ partition: 0, offset: '3' }, { partition: 1, offset: '2' }], maxMessages: 101, maxBytes: 4 * 1024 * 1024, waitMs: 1_000 });
  });

  test('more messages than a step may read are refused, never cut short; a message that is not JSON is refused by its place', async () => {
    const many = context({ 0: [{ s: 'a' }, { s: 'b' }], 1: [{ s: 'c' }, { s: 'd' }] }, 3);
    await assert.rejects(kafkaEngine.read(many.ctx, object, {} as never, object.fields), { code: 'connect.rows_per_source_step' });
    const bad = context({ 0: ['not json'] });
    await assert.rejects(kafkaEngine.read(bad.ctx, object, {} as never, object.fields),
      (e: { code?: string; message?: string }) => e.code === 'kafka.message_invalid' && e.message === 'the message at offset 0 of partition 0 is not JSON');
  });
});
