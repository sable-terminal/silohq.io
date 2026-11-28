// HL7 version 2 (D308): ER7 read and written with its escapes, fields by path, messages built
// from a header, acknowledgements read, and MLLP framing.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ackFor, DEFAULT_ENCODING, escapeText, frame, get, getAll, Hl7Error, newMessage, parseMessage, parsePath, readAck, serialise, set, unescapeText, unframe,
} from '../../src/utils/hl7.util.ts';

const ADT = [
  'MSH|^~\\&|PAS|RXH|SILO|RXH|20261127090000||ADT^A08^ADT_A01|MSG00001|P|2.5.1',
  'EVN|A08|20261127090000',
  'PID|1||9434765919^^^NHS^NH~MRN123^^^RXH^MR||SMITH^JOHN^PAUL^^MR||19700201|M|||1 HIGH STREET^^BRIGHTON^^BN1 1AA',
  'PV1|1|I|THEATRE1^^^RXH',
].join('\r');

describe('reading HL7 v2 (D308)', () => {
  test('segments, fields, repetitions and components by path, MSH counted from its separator', () => {
    const m = parseMessage(ADT);
    assert.deepEqual(m.segments.map((s) => s.id), ['MSH', 'EVN', 'PID', 'PV1']);
    assert.equal(get(m, 'MSH-1'), '|');
    assert.equal(get(m, 'MSH-2'), '^~\\&');
    assert.equal(get(m, 'MSH-9.1'), 'ADT');
    assert.equal(get(m, 'MSH-9.2'), 'A08');
    assert.equal(get(m, 'MSH-10'), 'MSG00001');
    assert.equal(get(m, 'PID-3.1'), '9434765919');
    assert.equal(get(m, 'PID-3[2].1'), 'MRN123');
    assert.deepEqual(getAll(m, 'PID-3.1'), ['9434765919', 'MRN123']);
    assert.equal(get(m, 'PID-5.1'), 'SMITH');
    assert.equal(get(m, 'PID-5.2'), 'JOHN');
    assert.equal(get(m, 'PID-7'), '19700201');
    assert.equal(get(m, 'PID-2'), '');
    assert.equal(get(m, 'PID-99'), undefined);
    assert.equal(get(m, 'OBX-5'), undefined);
  });

  test('a message using other encoding characters is read by its own, and line endings vary', () => {
    const m = parseMessage('MSH#*~\\%#PAS#RXH\nPID#1##123*456%789');
    assert.equal(get(m, 'PID-3.1'), '123');
    assert.equal(get(m, 'PID-3.2.2'), '789');
  });

  test('escapes: the delimiters, a line break and hex', () => {
    assert.equal(unescapeText('Smith \\T\\ Sons\\F\\Ltd\\.br\\Line \\X41\\', DEFAULT_ENCODING), 'Smith & Sons|Ltd\nLine A');
    assert.equal(escapeText('A|B^C&D~E\\F', DEFAULT_ENCODING), 'A\\F\\B\\S\\C\\T\\D\\R\\E\\E\\F');
  });

  test('paths are HL7\'s, and a bad one is refused', () => {
    assert.deepEqual(parsePath('OBX[2]-5[3].4.1'), { segment: 'OBX', segmentIndex: 2, field: 5, repetition: 3, component: 4, subcomponent: 1 });
    assert.throws(() => parsePath('pid.5'), Hl7Error);
    assert.throws(() => parseMessage('PID|1'), (e: Hl7Error) => e.reason === 'no_header');
  });
});

describe('writing HL7 v2 (D308)', () => {
  test('a booking built from its header and fields by path round-trips, escaping what it carries', () => {
    const m = newMessage({
      sendingApplication: 'SILO', sendingFacility: 'RXH', receivingApplication: 'THEATRES', receivingFacility: 'RXH', messageType: 'SIU^S12^SIU_S12',
      controlId: 'SILO-1', processingId: 'P', version: '2.5.1', at: new Date('2026-11-27T09:30:00Z'),
    });
    set(m, 'SCH-1.1', 'APPT-77');
    set(m, 'SCH-11.4', '202611271400');
    set(m, 'PID-3.1', '9434765919');
    set(m, 'PID-3.4', 'NHS');
    set(m, 'PID-5.1', "O'BRIEN & SONS|X");
    set(m, 'AIL-3.1', 'THEATRE1');
    const text = serialise(m);
    assert.equal(text.split('\r')[0], 'MSH|^~\\&|SILO|RXH|THEATRES|RXH|20261127093000+0000||SIU^S12^SIU_S12|SILO-1|P|2.5.1');
    assert.ok(text.includes('PID|||9434765919^^^NHS||O\'BRIEN \\T\\ SONS\\F\\X'));
    const back = parseMessage(text);
    assert.equal(get(back, 'PID-5.1'), "O'BRIEN & SONS|X");
    assert.equal(get(back, 'SCH-11.4'), '202611271400');
    assert.equal(get(back, 'AIL-3.1'), 'THEATRE1');
    assert.throws(() => set(m, 'MSH-2', 'x'), Hl7Error);
  });
});

describe('acknowledgements and MLLP (D308)', () => {
  test('a receiver\'s acknowledgement is read for its verdict and the message it answers', () => {
    const received = parseMessage(ADT);
    const ok = readAck(ackFor(received, 'AA', 'ACK-1', new Date()));
    assert.deepEqual([ok.code, ok.accepted, ok.controlId], ['AA', true, 'MSG00001']);
    const bad = readAck(ackFor(received, 'AE', 'ACK-2', new Date(), 'Unknown patient'));
    assert.deepEqual([bad.code, bad.accepted, bad.text], ['AE', false, 'Unknown patient']);
    assert.throws(() => readAck(ADT), (e: Hl7Error) => e.reason === 'not_ack');
  });

  test('frames: a message wrapped, a stream split into whole frames with the unfinished kept', () => {
    const a = frame('MSH|^~\\&|A');
    const b = frame('MSH|^~\\&|B');
    assert.equal(a[0], 0x0b);
    const { messages, rest } = unframe(Buffer.concat([a, b, b.subarray(0, 5)]));
    assert.deepEqual(messages, ['MSH|^~\\&|A', 'MSH|^~\\&|B']);
    assert.equal(rest.length, 5);
  });
});
