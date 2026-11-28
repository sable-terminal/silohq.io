// HL7 v2 as a protocol (D308), without a cell: the manifest's rules, a feed's messages viewed and
// decoded into deltas, messages built from a custom action's body, and the agent's answers read.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { manifestSchema, type Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { draftsFromHl7, type CapturedHl7 } from '../../src/services/change-stream/cdc.service.ts';
import type { ConnectionSources } from '../../src/services/change-stream/sources.service.ts';
import type { ReadContext } from '../../src/services/connect-runtime/engine.service.ts';
import { decodeBytes, messageView } from '../../src/services/connect-runtime/protocols/hl7v2/view.protocol.ts';
import { controlIdFor, hl7Outcomes, hl7Statements, receiverOf } from '../../src/services/connect-runtime/protocols/hl7v2/write.protocol.ts';
import { get, parseMessage } from '../../src/utils/hl7.util.ts';

const CONNECTION = '01a1e000-0000-7000-8000-0000000000c1';

const document = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: '1', identity: { name: 'Theatres', provider: 'Royal Example Hospital', version: '1.0.0' },
  transport: { viaAgent: true, baseUrl: 'mllp://{params.host}:2575' }, protocol: { kind: 'hl7v2', version: '2.5.1' }, auth: { strategy: 'none' },
  params: [{ name: 'host', label: 'Receiver host' }],
  objects: [{
    name: 'patients', identifier: ['nhs_number'],
    fields: [
      { name: 'nhs_number', type: 'string' }, { name: 'family_name', type: 'string', nullable: true }, { name: 'given_name', type: 'string', nullable: true },
      { name: 'born_on', type: 'string', nullable: true }, { name: 'ward', type: 'string', nullable: true },
    ],
    source: {
      kind: 'hl7v2', events: ['ADT^A01', 'ADT^A08', 'ADT^A23'], deletes: ['ADT^A23'],
      decode: { jsonata: '{ "nhs_number": segments[id = "PID"].fields.$lookup($, "3.1"), "family_name": fields.`PID-5.1`, "given_name": fields.`PID-5.2`, "born_on": $hl7Time(fields.`PID-7`), "ward": fields.`PV1-3.1` }' },
    },
  }, {
    name: 'results', identifier: ['id'],
    fields: [{ name: 'id', type: 'string' }, { name: 'code', type: 'string' }, { name: 'value', type: 'string' }],
    source: {
      kind: 'hl7v2', events: ['ORU^R01'],
      decode: { jsonata: '$map(segments[id = "OBX"], function($s) { { "id": $$.controlId & "-" & $lookup($s.fields, "1"), "code": $lookup($s.fields, "3.1"), "value": $lookup($s.fields, "5") } })' },
    },
  }, {
    name: 'bookings', identifier: ['appointment_id'],
    fields: [{ name: 'appointment_id', type: 'string' }],
    source: { kind: 'hl7v2', events: ['SIU^S12'], decode: { jsonata: '{ "appointment_id": fields.`SCH-1.1` }' } },
    writes: {
      bounds: { maxRows: 50 },
      custom: [{
        name: 'book', label: 'Book a theatre slot',
        hl7: { messageType: 'SIU^S12^SIU_S12', segments: ['SCH', 'PID', 'AIL'], receivingApplication: 'THEATRES', receivingFacility: 'RXH', sendingFacility: 'RXH' },
        body: { jsonata: '{ "SCH-1.1": $identifier, "SCH-11.4": starts, "PID-3.1": nhs_number, "PID-3.4": "NHS", "PID-5.1": surname, "AIL-3.1": theatre, "AIL[2]-3.1": recovery }' },
      }, {
        name: 'cancel', hl7: { messageType: 'SIU^S15^SIU_S12', segments: ['SCH'], acknowledgement: 'enhanced' }, body: { jsonata: '[{ "path": "SCH-1.1", "value": $identifier }]' },
      }],
    },
  }],
  changeStream: { objects: [{ object: 'patients', sources: [{ kind: 'hl7v2' }] }, { object: 'results', sources: [{ kind: 'hl7v2' }] }] },
  ...overrides,
});

const parsed = (overrides: Record<string, unknown> = {}) => manifestSchema.safeParse(document(overrides));
const manifest = manifestSchema.parse(document());

const ADT = [
  'MSH|^~\\&|PAS|RXH|SILO|RXH|20261127090000+0000||ADT^A08^ADT_A01|MSG00001|P|2.5.1',
  'EVN|A08|20261127090000',
  'PID|1||9434765919^^^NHS^NH~MRN123^^^RXH^MR||SMITH^JOHN^PAUL^^MR||19700201|M',
  'PV1|1|I|THEATRE1^^^RXH',
].join('\r');

const ORU = [
  'MSH|^~\\&|LAB|RXH|SILO|RXH|20261127100000||ORU^R01^ORU_R01|LAB77|P|2.5.1',
  'PID|1||9434765919^^^NHS^NH',
  'OBR|1||ORD1|CBC',
  'OBX|1|NM|HB^Haemoglobin||132|g/L',
  'OBX|2|NM|WBC^White cells||6.1|10*9/L',
].join('\r');

describe('the manifest\'s rules for HL7 v2 (D308)', () => {
  test('a feed and messages through the agent, to an mllp receiver, with no login', () => {
    assert.ok(parsed().success, JSON.stringify(parsed().error?.issues));
    const issues = (o: Record<string, unknown>) => (parsed(o).error?.issues ?? []).map((i) => i.message);
    assert.ok(issues({ transport: { viaAgent: false, baseUrl: 'mllp://pas.rxh.nhs.uk:2575' } }).some((m) => m.includes('by the Silo Agent')));
    assert.ok(issues({ transport: { viaAgent: true, baseUrl: 'https://pas.rxh.nhs.uk' } }).some((m) => m.includes('mllp://host:port')));
    assert.ok(issues({ auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Token', role: 'token' }] } }).some((m) => m.includes('MLLP carries no login')));
    assert.ok(issues({ transport: { viaAgent: true } }).some((m) => m.includes('names its receiver')), 'an HL7 connection that sends names its receiver');
  });

  test('a message names its segments, has a body, changes no field, and never writes MSH', () => {
    const withCustom = (custom: Record<string, unknown>) => {
      const d = document();
      (d.objects[2] as { writes: { custom: unknown[] } }).writes.custom = [custom];
      return manifestSchema.safeParse(d).error?.issues.map((i) => i.message) ?? [];
    };
    assert.ok(withCustom({ name: 'book', hl7: { messageType: 'SIU^S12', segments: ['SCH'] } }).some((m) => m.includes('fields are the body')));
    assert.ok(withCustom({ name: 'book', hl7: { messageType: 'SIU^S12', segments: ['MSH', 'SCH'] }, body: { jsonata: '{}' } }).some((m) => m.includes('MSH is the header')));
    assert.ok(withCustom({ name: 'book', hl7: { messageType: 'SIU^S12', segments: ['SCH'] }, body: { jsonata: '{}' }, changes: ['appointment_id'] })
      .some((m) => m.includes('verified by its acknowledgement')));
    assert.ok(withCustom({ name: 'book', request: { method: 'POST', path: '/x' }, changes: ['appointment_id'] }).some((m) => m.includes('names the message it sends')));
    assert.ok(!manifestSchema.safeParse({ ...document(), objects: [{ ...document().objects[0], source: { kind: 'hl7v2', events: ['ADT A01'], decode: { jsonata: '{}' } } }] }).success);
  });

  test('a delete event is one of the object\'s events, and only an HL7 object streams from the feed', () => {
    const d = document();
    (d.objects[0] as { source: { deletes: string[] } }).source.deletes = ['ADT^A11'];
    assert.ok(manifestSchema.safeParse(d).error?.issues.some((i) => i.message.includes('list it in events')));
    const rest = { ...document(), protocol: { kind: 'rest' }, transport: { viaAgent: false, baseUrl: 'https://api.example.com' }, params: [] };
    const restObject = { name: 'things', identifier: ['id'], fields: [{ name: 'id', type: 'string' }], source: { kind: 'rest', request: { method: 'GET', path: '/things', query: {} }, records: { jsonata: '$' } } };
    const streamed = manifestSchema.safeParse({ ...rest, objects: [restObject], changeStream: { objects: [{ object: 'things', sources: [{ kind: 'hl7v2' }] }] } });
    assert.ok(streamed.error?.issues.some((i) => i.message.includes('only an HL7 object')));
  });
});

describe('a feed\'s messages (D308)', () => {
  test('the view: header, every value by path (repetitions, components), and segments in order', () => {
    const view = messageView(ADT, '2026-11-27T09:00:02.000Z');
    assert.deepEqual([view.type, view.event, view.structure, view.controlId, view.version, view.sentAt, view.sendingApplication],
      ['ADT', 'A08', 'ADT_A01', 'MSG00001', '2.5.1', '2026-11-27T09:00:00+00:00', 'PAS']);
    assert.equal(view.fields['PID-3.1'], '9434765919');
    assert.equal(view.fields['PID-3'], '9434765919');
    assert.equal(view.fields['PID-3[2].1'], 'MRN123');
    assert.equal(view.fields['PID-5.2'], 'JOHN');
    assert.equal(view.fields['PID-2'], undefined, 'an empty value is absent');
    assert.equal(view.fields['MSH-1'], undefined, 'the encoding is not a value');
    assert.deepEqual(view.segments.map((s) => s.id), ['MSH', 'EVN', 'PID', 'PV1']);
    assert.equal(view.segments[3]!.fields['3.1'], 'THEATRE1');
  });

  test('bytes are read in the character set MSH-18 names', () => {
    const latin = Buffer.from('MSH|^~\\&|PAS|RXH|||2026||ADT^A08|M1|P|2.5.1||||||8859/1\rPID|1||1||M\xdcLLER', 'latin1');
    assert.equal(get(parseMessage(decodeBytes(latin)), 'PID-5.1'), 'MÜLLER');
    const utf8 = Buffer.from('MSH|^~\\&|PAS|RXH|||2026||ADT^A08|M1|P|2.5.1\rPID|1||1||MÜLLER', 'utf8');
    assert.equal(get(parseMessage(decodeBytes(utf8)), 'PID-5.1'), 'MÜLLER');
  });

  const sources: ConnectionSources = {
    connection: { id: CONNECTION, parameters: {} } as never,
    manifest,
    streamed: new Map(manifest.changeStream!.objects.map((stream) => [stream.object, {
      object: manifest.objects.find((o) => o.name === stream.object)!, stream, kinds: stream.sources.map((s) => s.kind),
    }])),
  };
  const captured = (message: string, position = '0/1'): CapturedHl7 => ({ position, receivedAt: '2026-11-27T09:00:02.000Z', message: Buffer.from(message).toString('base64') });

  test('a message becomes a delta of each object whose events name it, decoded by its decode', async () => {
    const out = await draftsFromHl7(sources, captured(ADT, '0/2A'));
    assert.equal(out.drafts.length, 1);
    const [delta] = out.drafts;
    assert.deepEqual([delta!.object, delta!.entityRef, delta!.operation, delta!.sourceSeq, delta!.sourceAt], ['patients', '9434765919', 'update', '0/2A', '2026-11-27T09:00:00.000Z']);
    assert.deepEqual(delta!.changed, { nhs_number: '9434765919', family_name: 'SMITH', given_name: 'JOHN', born_on: '1970-02-01T00:00:00', ward: 'THEATRE1' });
  });

  test('a repeating group gives a record each; a delete event deletes; others are discarded and counted', async () => {
    const results = await draftsFromHl7(sources, captured(ORU));
    assert.deepEqual(results.drafts.map((d) => [d.entityRef, (d.changed as Record<string, unknown>)['code'], (d.changed as Record<string, unknown>)['value']]),
      [['LAB77-1', 'HB', '132'], ['LAB77-2', 'WBC', '6.1']]);
    // No offset on MSH-7: the time the agent received it.
    assert.equal(results.drafts[0]!.sourceAt, '2026-11-27T09:00:02.000Z');
    const deleted = await draftsFromHl7(sources, captured(ADT.replace('ADT^A08^ADT_A01', 'ADT^A23^ADT_A21')));
    assert.deepEqual(deleted.drafts.map((d) => [d.operation, d.entityRef, d.changed]), [['delete', '9434765919', {}]]);
    const other = await draftsFromHl7(sources, captured(ADT.replace('ADT^A08^ADT_A01', 'ADT^A40^ADT_A39')));
    assert.deepEqual([other.drafts.length, other.unmatched, other.unread], [0, 1, false]);
    const junk = await draftsFromHl7(sources, captured('PID|1'));
    assert.deepEqual([junk.drafts.length, junk.unmatched, junk.unread], [0, 1, true]);
  });
});

describe('messages sent (D308)', () => {
  const ctx = { manifest, params: { host: 'theatres.rxh.nhs.uk' }, connection: { id: CONNECTION, organisationId: CONNECTION, agentPoolId: CONNECTION } } as unknown as ReadContext;
  const object = manifest.objects.find((o) => o.name === 'bookings')!;
  const at = new Date('2026-11-27T09:30:00Z');
  const book = (values: Record<string, unknown>, key = 'k1') => ({ key, identifier: 'APPT-77', customAction: 'book', values });

  test('a booking: the header from the manifest, a control id from the operation, fields by path in the declared order, escaped', async () => {
    const [statement] = await hl7Statements(ctx, { id: CONNECTION }, object, [book({ starts: '202611271400', nhs_number: '9434765919', surname: "O'BRIEN & SONS", theatre: 'THEATRE1', recovery: 'RECOVERY2' })],
      { at, sandbox: false });
    assert.equal(statement!.controlId, controlIdFor(CONNECTION, 'k1'));
    assert.equal(statement!.controlId.length, 20);
    const lines = statement!.message.split('\r');
    assert.equal(lines[0], `MSH|^~\\&|SILO|RXH|THEATRES|RXH|20261127093000+0000||SIU^S12^SIU_S12|${statement!.controlId}|P|2.5.1`);
    assert.deepEqual(lines.map((l) => l.slice(0, 3)), ['MSH', 'SCH', 'PID', 'AIL', 'AIL']);
    assert.equal(lines[2], 'PID|||9434765919^^^NHS||O\'BRIEN \\T\\ SONS');
    assert.equal(get(parseMessage(statement!.message), 'AIL[2]-3.1'), 'RECOVERY2');
    // The same operation again: the same message, so a grant prepared for it covers it.
    const [again] = await hl7Statements(ctx, { id: CONNECTION }, object, [book({ starts: '202611271400', nhs_number: '9434765919', surname: "O'BRIEN & SONS", theatre: 'THEATRE1', recovery: 'RECOVERY2' })],
      { at, sandbox: false });
    assert.equal(again!.message, statement!.message);
  });

  test('a training message while verified; enhanced acknowledgement asked; UTF-8 declared where it is needed', async () => {
    const [training] = await hl7Statements(ctx, { id: CONNECTION }, object, [book({ surname: 'MÜLLER' })], { at, sandbox: true });
    const message = parseMessage(training!.message);
    assert.deepEqual([get(message, 'MSH-11'), get(message, 'MSH-18')], ['T', 'UNICODE UTF-8']);
    const [cancel] = await hl7Statements(ctx, { id: CONNECTION }, object, [{ key: 'k2', identifier: 'APPT-77', customAction: 'cancel', values: {} }], { at, sandbox: false });
    const c = parseMessage(cancel!.message);
    assert.deepEqual([get(c, 'MSH-9.2'), get(c, 'MSH-15'), get(c, 'MSH-16'), get(c, 'SCH-1.1')], ['S15', 'AL', 'NE', 'APPT-77']);
  });

  test('a path into an undeclared segment, or not a path, or an object for a value, is refused', async () => {
    const withBody = (jsonata: string) => {
      const d = document();
      ((d.objects[2] as { writes: { custom: { body: { jsonata: string } }[] } }).writes.custom[0]!).body = { jsonata };
      const m = manifestSchema.parse(d);
      return hl7Statements({ ...ctx, manifest: m } as ReadContext, { id: CONNECTION }, m.objects[2]!, [book({})], { at, sandbox: false });
    };
    await assert.rejects(withBody('{ "OBX-5": "x" }'), { code: 'write.hl7_segment' });
    await assert.rejects(withBody('{ "pid.5": "x" }'), { code: 'write.hl7_path' });
    await assert.rejects(withBody('{ "PID-5": { "a": 1 } }'), { code: 'write.hl7_value' });
    await assert.rejects(withBody('"text"'), { code: 'write.hl7_body' });
  });

  test('the receiver is the base with its parameters; a parameter that is not a host is refused', () => {
    assert.equal(receiverOf(ctx), 'mllp://theatres.rxh.nhs.uk:2575');
    assert.throws(() => receiverOf({ ...ctx, params: { host: 'evil.example/x' } } as ReadContext), { code: 'connection.parameter_invalid' });
  });

  test('the agent\'s answers: acknowledged, rejected with its code, unanswered, not sent', () => {
    const ops = ['a', 'b', 'c', 'd'].map((key) => ({ key, identifier: `APPT-${key}` }));
    const out = hl7Outcomes(ops, [
      { key: 'a', outcome: 'applied', reason: 'AA' }, { key: 'b', outcome: 'rejected', reason: 'AE:204' },
      { key: 'c', outcome: 'unknown', reason: 'no_acknowledgement' }, { key: 'd', outcome: 'not_attempted' },
    ]);
    assert.deepEqual(out.map((r) => [r.outcome, r.error?.code ?? null, r.acknowledgement ?? null]), [
      ['applied', null, { code: 'AA' }],
      ['failed', 'hl7.rejected', { code: 'AE', errorCode: '204' }],
      ['failed', 'hl7.no_acknowledgement', null],
      ['not_attempted', null, null],
    ]);
  });
});

void (null as unknown as Manifest);
