// HL7 version 2 messages (D308): read and written in ER7, the pipe-and-hat encoding hospitals'
// systems speak, and framed for MLLP, the transport they speak it over. Pure.
//
// - A message is segments separated by carriage returns; a segment is its three-letter id and
//   fields separated by the field separator (MSH-1, normally |); a field may repeat (~), and holds
//   components (^) which hold subcomponents (&). MSH-2 names the component, repetition, escape
//   and subcomponent characters, so a message using others is read by its own.
// - Escapes in text: \F\ \S\ \T\ \R\ \E\ for the delimiters themselves, \Xhh..\ for bytes as hex,
//   \.br\ for a line break. Reading unescapes; writing escapes every delimiter in a value.
// - Fields are addressed as HL7 writes them: PID-5.1 (the family name), PID-3[2].1 (the second
//   identifier's id), PID-5.1.1 (a subcomponent), OBX[2]-5 (the second OBX's value). Field
//   numbers count from 1 and, in MSH, from the field separator itself (MSH-1 is |, MSH-2 the
//   encoding characters), as the standard counts them.
// - An acknowledgement (ACK, MSA) says AA or CA (accepted), AE or CE (an application error),
//   AR or CR (rejected), with the control id of the message it answers and any error text.
// - MLLP frames a message between a vertical tab (0x0b) and a file separator and carriage return
//   (0x1c 0x0d).

const SEGMENT_ID = /^[A-Z][A-Z0-9]{2}$/;

export interface Encoding { field: string; component: string; repetition: string; escape: string; subcomponent: string }
export const DEFAULT_ENCODING: Encoding = { field: '|', component: '^', repetition: '~', escape: '\\', subcomponent: '&' };

/** A field: its repetitions, each its components, each its subcomponents. Text unescaped. */
export type Field = string[][][];
export interface Segment { id: string; fields: Field[] }
export interface Message { encoding: Encoding; segments: Segment[] }

export class Hl7Error extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

// ----------------------------------------------------------------------------- escaping

export function unescapeText(text: string, e: Encoding): string {
  if (!text.includes(e.escape)) return text;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== e.escape) { out += ch; continue; }
    const end = text.indexOf(e.escape, i + 1);
    if (end < 0) { out += text.slice(i); break; }
    const code = text.slice(i + 1, end);
    i = end;
    if (code === 'F') out += e.field;
    else if (code === 'S') out += e.component;
    else if (code === 'T') out += e.subcomponent;
    else if (code === 'R') out += e.repetition;
    else if (code === 'E') out += e.escape;
    else if (code === '.br') out += '\n';
    else if (/^X([0-9A-Fa-f]{2})+$/.test(code)) out += Buffer.from(code.slice(1), 'hex').toString('latin1');
    // Formatting and character-set escapes (\H\ \N\ \.sp\ \C..\ \M..\) carry no text: dropped.
  }
  return out;
}

export function escapeText(text: string, e: Encoding): string {
  let out = '';
  for (const ch of text) {
    if (ch === e.escape) out += `${e.escape}E${e.escape}`;
    else if (ch === e.field) out += `${e.escape}F${e.escape}`;
    else if (ch === e.component) out += `${e.escape}S${e.escape}`;
    else if (ch === e.subcomponent) out += `${e.escape}T${e.escape}`;
    else if (ch === e.repetition) out += `${e.escape}R${e.escape}`;
    else if (ch === '\r' || ch === '\n') out += `${e.escape}.br${e.escape}`;
    else out += ch;
  }
  return out;
}

// ----------------------------------------------------------------------------- reading

/** A message in ER7 (see the header). Segment separators: \r, \n or \r\n. */
export function parseMessage(text: string): Message {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
  const first = lines[0];
  if (first === undefined || !first.startsWith('MSH') || first.length < 8) throw new Hl7Error('no_header', 'an HL7 message starts with its MSH segment');
  const encoding: Encoding = {
    field: first[3]!, component: first[4]!, repetition: first[5]!, escape: first[6]!, subcomponent: first[7] === first[3] ? '&' : first[7]!,
  };
  const segments: Segment[] = lines.map((line, n) => {
    const id = line.slice(0, 3);
    if (!SEGMENT_ID.test(id) || (line.length > 3 && line[3] !== encoding.field)) throw new Hl7Error('segment', `segment ${n + 1} is not a segment id and its fields`);
    const raw = line.split(encoding.field).slice(1);
    // MSH-1 is the field separator and MSH-2 the encoding characters, taken as they stand.
    const parts = id === 'MSH' ? [encoding.field, raw[0] ?? '', ...raw.slice(1)] : raw;
    const fields: Field[] = parts.map((value, i) => {
      if (id === 'MSH' && i < 2) return [[[value]]];
      return value.split(encoding.repetition).map((rep) => rep.split(encoding.component).map((comp) => comp.split(encoding.subcomponent).map((sub) => unescapeText(sub, encoding))));
    });
    return { id, fields };
  });
  return { encoding, segments };
}

export interface Path { segment: string; segmentIndex: number; field: number; repetition: number; component: number; subcomponent: number }

/** PID-5.1, PID-3[2].1, PID-5.1.1, OBX[2]-5 (see the header); indexes count from 1. */
export function parsePath(path: string): Path {
  const m = /^([A-Z][A-Z0-9]{2})(?:\[(\d+)\])?-(\d+)(?:\[(\d+)\])?(?:\.(\d+))?(?:\.(\d+))?$/.exec(path.trim());
  if (m === null) throw new Hl7Error('path', `${path} is not an HL7 field path such as PID-5.1`);
  return {
    segment: m[1]!, segmentIndex: Number(m[2] ?? 1), field: Number(m[3]), repetition: Number(m[4] ?? 1), component: Number(m[5] ?? 1), subcomponent: Number(m[6] ?? 1),
  };
}

/** The text at a path, or undefined where the message has none. Without a component, a field's first component. */
export function get(message: Message, path: string): string | undefined {
  const p = parsePath(path);
  const segment = message.segments.filter((s) => s.id === p.segment)[p.segmentIndex - 1];
  const field = segment?.fields[p.field - 1];
  return field?.[p.repetition - 1]?.[p.component - 1]?.[p.subcomponent - 1];
}

/** Every repetition's text at a path's component (PID-3.1 gives each identifier's id). */
export function getAll(message: Message, path: string): string[] {
  const p = parsePath(path);
  const segment = message.segments.filter((s) => s.id === p.segment)[p.segmentIndex - 1];
  return (segment?.fields[p.field - 1] ?? []).map((rep) => rep[p.component - 1]?.[p.subcomponent - 1] ?? '').filter((v) => v !== '');
}

// ----------------------------------------------------------------------------- writing

/** Sets the text at a path, growing the segment, field, repetition and component as it needs. */
export function set(message: Message, path: string, value: string): void {
  const p = parsePath(path);
  if (p.segment === 'MSH' && p.field <= 2) throw new Hl7Error('path', 'MSH-1 and MSH-2 are the encoding, set from it');
  let matching = message.segments.filter((s) => s.id === p.segment);
  while (matching.length < p.segmentIndex) {
    message.segments.push({ id: p.segment, fields: [] });
    matching = message.segments.filter((s) => s.id === p.segment);
  }
  const segment = matching[p.segmentIndex - 1]!;
  while (segment.fields.length < p.field) segment.fields.push([[['']]]);
  const field = segment.fields[p.field - 1]!;
  while (field.length < p.repetition) field.push([['']]);
  const rep = field[p.repetition - 1]!;
  while (rep.length < p.component) rep.push(['']);
  const comp = rep[p.component - 1]!;
  while (comp.length < p.subcomponent) comp.push('');
  comp[p.subcomponent - 1] = value;
}

/** The message in ER7, segments separated by carriage returns, trailing empty parts dropped. */
export function serialise(message: Message): string {
  const e = message.encoding;
  const trim = <T>(list: T[], empty: (x: T) => boolean): T[] => {
    let end = list.length;
    while (end > 0 && empty(list[end - 1]!)) end -= 1;
    return list.slice(0, end);
  };
  const sub = (s: string) => escapeText(s, e);
  const comp = (c: string[]) => trim(c, (x) => x === '').map(sub).join(e.subcomponent);
  const rep = (r: string[][]) => trim(r.map(comp), (x) => x === '').join(e.component);
  const field = (f: Field) => trim(f.map(rep), (x) => x === '').join(e.repetition);
  return message.segments.map((s) => {
    if (s.id === 'MSH') {
      const rest = trim(s.fields.slice(2).map(field), (x) => x === '');
      return `MSH${e.field}${e.component}${e.repetition}${e.escape}${e.subcomponent}${rest.length > 0 ? e.field + rest.join(e.field) : ''}`;
    }
    const fields = trim(s.fields.map(field), (x) => x === '');
    return `${s.id}${fields.length > 0 ? e.field + fields.join(e.field) : ''}`;
  }).join('\r');
}

/** HL7's timestamp (YYYY[MM[DD[HH[MM[SS[.S]]]]]][+/-ZZZZ]) as ISO 8601: with its offset where it has one; null where it does not read. */
export function hl7Timestamp(text: string): string | null {
  const m = /^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:\.(\d{1,4}))?([+-]\d{4})?$/.exec(text.trim());
  if (m === null) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', frac, offset] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${frac === undefined ? '' : `.${frac.padEnd(3, '0').slice(0, 3)}`}`;
  if (Number.isNaN(Date.parse(`${iso}Z`))) return null;
  return offset === undefined ? iso : `${iso}${offset.slice(0, 3)}:${offset.slice(3)}`;
}

/** HL7's timestamp: YYYYMMDDHHMMSS, in UTC with its offset. */
export const hl7Time = (at: Date): string => `${at.toISOString().replace(/[-:T]/g, '').slice(0, 14)}+0000`;

export interface Header {
  sendingApplication: string; sendingFacility: string; receivingApplication: string; receivingFacility: string;
  /** MSH-9: the message type and trigger event, as ADT^A08 or SIU^S12, and its structure where it has one. */
  messageType: string;
  /** MSH-10: unique per message; the acknowledgement names it. */
  controlId: string;
  /** MSH-11: P production, T training, D debugging. */
  processingId: 'P' | 'T' | 'D';
  /** MSH-12: 2.3 to 2.8. */
  version: string;
  at: Date;
}

/** A new message with its header: further fields are set by path. */
export function newMessage(h: Header): Message {
  const message: Message = { encoding: DEFAULT_ENCODING, segments: [{ id: 'MSH', fields: [[[['|']]], [[['^~\\&']]]] }] };
  set(message, 'MSH-3', h.sendingApplication);
  set(message, 'MSH-4', h.sendingFacility);
  set(message, 'MSH-5', h.receivingApplication);
  set(message, 'MSH-6', h.receivingFacility);
  set(message, 'MSH-7', hl7Time(h.at));
  const [type, trigger, structure] = h.messageType.split('^');
  set(message, 'MSH-9.1', type ?? '');
  if (trigger !== undefined) set(message, 'MSH-9.2', trigger);
  if (structure !== undefined) set(message, 'MSH-9.3', structure);
  set(message, 'MSH-10', h.controlId);
  set(message, 'MSH-11', h.processingId);
  set(message, 'MSH-12', h.version);
  return message;
}

// ----------------------------------------------------------------------------- acknowledgements

export type AckCode = 'AA' | 'AE' | 'AR' | 'CA' | 'CE' | 'CR';
export interface Ack { code: AckCode; accepted: boolean; controlId: string; text: string | undefined; errorCode: string | undefined }

/** An acknowledgement's verdict (see the header); a message with no MSA is not one. */
export function readAck(text: string): Ack {
  const message = parseMessage(text);
  const code = get(message, 'MSA-1') as AckCode | undefined;
  if (code === undefined || !['AA', 'AE', 'AR', 'CA', 'CE', 'CR'].includes(code)) throw new Hl7Error('not_ack', 'the reply is not an HL7 acknowledgement');
  return {
    code, accepted: code === 'AA' || code === 'CA', controlId: get(message, 'MSA-2') ?? '',
    text: get(message, 'MSA-3') ?? get(message, 'ERR-8') ?? get(message, 'ERR-1.4'), errorCode: get(message, 'ERR-3.1') ?? get(message, 'MSA-6.1'),
  };
}

/** The acknowledgement a receiver sends for a message: AA, or AE or AR with the reason. */
export function ackFor(received: Message, code: AckCode, controlId: string, at: Date, text?: string): string {
  const ack = newMessage({
    sendingApplication: get(received, 'MSH-5') ?? '', sendingFacility: get(received, 'MSH-6') ?? '',
    receivingApplication: get(received, 'MSH-3') ?? '', receivingFacility: get(received, 'MSH-4') ?? '',
    messageType: `ACK^${get(received, 'MSH-9.2') ?? ''}^ACK`, controlId, processingId: (get(received, 'MSH-11') ?? 'P') as 'P', version: get(received, 'MSH-12') ?? '2.5.1', at,
  });
  set(ack, 'MSA-1', code);
  set(ack, 'MSA-2', get(received, 'MSH-10') ?? '');
  if (text !== undefined) set(ack, 'MSA-3', text);
  return serialise(ack);
}

// ----------------------------------------------------------------------------- MLLP

export const MLLP_START = 0x0b;
export const MLLP_END = Buffer.from([0x1c, 0x0d]);

export const frame = (message: string): Buffer => Buffer.concat([Buffer.from([MLLP_START]), Buffer.from(message, 'utf8'), MLLP_END]);

/** Splits a stream's bytes into whole frames; what is left is an unfinished one. */
export function unframe(buffer: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let at = 0;
  for (;;) {
    const start = buffer.indexOf(MLLP_START, at);
    if (start < 0) return { messages, rest: Buffer.alloc(0) };
    const end = buffer.indexOf(MLLP_END, start + 1);
    if (end < 0) return { messages, rest: buffer.subarray(start) };
    messages.push(buffer.subarray(start + 1, end).toString('utf8'));
    at = end + MLLP_END.length;
  }
}
