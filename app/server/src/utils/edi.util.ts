// EDI (D352): ANSI X12 and UN/EDIFACT interchanges read into a tree and into rows, and written
// from segments with their envelopes. Pure: no I/O.
//
// Reading
// - X12: the ISA segment is fixed width, so its 4th character is the element separator, its
//   105th the component separator and its 106th the segment terminator (a line break after it is
//   ignored); from 00501, ISA11 is the repetition separator. Groups are GS to GE, transactions ST to SE.
// - EDIFACT: an optional UNA service string advice names the component, element and decimal marks,
//   the release character, the repetition mark and the terminator (UNA:+.? ' by default); a released
//   character is data. UNB to UNZ is the interchange, UNG to UNE a group (optional), UNH to UNT a message.
// - The tree: the interchange's sender, receiver, date and control; its groups; and every
//   transaction (message) with its type, control and segments, each { id, e } where e holds its
//   elements in order, an element with components as an array of them. Each transaction also has
//   fields, its segments flattened: SEGnn the nn-th element of the segment's first occurrence
//   (SEGnn-c a component), SEG[q]nn of the first whose first element is q (N1[ST]02), as rows read them.
// - Rows: a transaction each, or (by a line segment such as PO1 or LIN) each occurrence of it with
//   the segments that follow up to the next one, its fields beside the transaction's.
// - A segment count that does not match, a missing trailer or an unterminated envelope is refused,
//   never guessed past.
//
// Writing
// - Segments as the manifest's expression gives them, each [id, element, element, ...], an element
//   a value or an array of components. The envelope is written here: X12's ISA, GS, ST, SE, GE and
//   IEA (separators * > ~; X12 has no release character, so a value holding one is refused), or
//   EDIFACT's UNA, UNB, UNH, UNT and UNZ (separators :+.? '; a separator in a value released).
//   Control numbers come from the write's own key, so the same write retried is the same interchange.

import { createHash } from 'node:crypto';

export type EdiStandard = 'x12' | 'edifact';
export type EdiElement = string | string[];
export interface EdiSegment { id: string; e: EdiElement[] }
export interface EdiTransaction { type: string; control: string; version: string; segments: EdiSegment[]; fields: Record<string, string> }
export interface EdiInterchange {
  standard: EdiStandard;
  sender: { qualifier: string; id: string };
  receiver: { qualifier: string; id: string };
  date: string;
  control: string;
  groups: { functional: string; control: string; version: string; transactions: EdiTransaction[] }[];
  transactions: EdiTransaction[];
}

export class EdiError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

const refuse = (message: string, code: string): never => {
  throw new EdiError(message, code);
};

/** Which standard the bytes hold, if either. */
export function ediStandardOf(text: string): EdiStandard | undefined {
  const start = text.replace(/^﻿/, '').trimStart();
  if (start.startsWith('ISA')) return 'x12';
  if (start.startsWith('UNA') || start.startsWith('UNB')) return 'edifact';
  return undefined;
}

interface Marks { element: string; component: string; segment: string; release: string | null; repetition: string | null }

/** Splits on a mark, keeping released characters as data. */
function split(text: string, mark: string, release: string | null): string[] {
  if (release === null) return text.split(mark);
  const out: string[] = [];
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === release && i + 1 < text.length) {
      current += ch + text[i + 1]!;
      i += 1;
    } else if (ch === mark) {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

const unrelease = (text: string, release: string | null): string => (release === null ? text : text.replace(new RegExp(`\\${release}(.)`, 'gs'), '$1'));

function segmentsOf(text: string, marks: Marks): EdiSegment[] {
  return split(text, marks.segment, marks.release)
    .map((s) => s.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, ''))
    .filter((s) => s.trim() !== '')
    .map((raw) => {
      const [id, ...elements] = split(raw, marks.element, marks.release);
      return {
        id: unrelease(id!.trim(), marks.release),
        e: elements.map((el) => {
          const parts = split(el, marks.component, marks.release).map((p) => unrelease(p, marks.release));
          return parts.length > 1 ? parts : parts[0]!;
        }),
      };
    });
}

const text = (el: EdiElement | undefined): string => (el === undefined ? '' : Array.isArray(el) ? el.join(':') : el);
const first = (el: EdiElement | undefined): string => (el === undefined ? '' : Array.isArray(el) ? el[0] ?? '' : el);

/** A transaction's segments as fields: SEGnn, SEGnn-c, and SEG[q]nn for a qualified segment. */
export function flatten(segments: readonly EdiSegment[]): Record<string, string> {
  const fields: Record<string, string> = {};
  const put = (prefix: string, s: EdiSegment) => {
    s.e.forEach((el, i) => {
      const n = String(i + 1).padStart(2, '0');
      if (!(`${prefix}${n}` in fields)) fields[`${prefix}${n}`] = text(el);
      if (Array.isArray(el)) el.forEach((c, j) => { if (!(`${prefix}${n}-${j + 1}` in fields)) fields[`${prefix}${n}-${j + 1}`] = c; });
    });
  };
  for (const s of segments) {
    put(s.id, s);
    const qualifier = first(s.e[0]);
    if (qualifier !== '' && /^[A-Za-z0-9]{1,6}$/.test(qualifier)) put(`${s.id}[${qualifier}]`, s);
  }
  return fields;
}

function transaction(type: string, control: string, version: string, segments: EdiSegment[]): EdiTransaction {
  return { type, control, version, segments, fields: flatten(segments) };
}

function readX12(raw: string): EdiInterchange {
  const body = raw.replace(/^﻿/, '').trimStart();
  if (body.length < 106) refuse('the ISA segment is shorter than its 106 characters', 'edi.isa_short');
  const marks: Marks = { element: body[3]!, component: body[104]!, segment: body[105]!, release: null, repetition: null };
  const isaElements = body.slice(0, 105).split(marks.element);
  if (isaElements.length !== 17) refuse('the ISA segment does not hold its 16 elements', 'edi.isa_malformed');
  if (isaElements[12]! >= '00501' && isaElements[11]!.length === 1) marks.repetition = isaElements[11]!;
  const segments = segmentsOf(body, marks);
  const isa = segments[0]!;
  const interchange: EdiInterchange = {
    standard: 'x12', sender: { qualifier: first(isa.e[4]).trim(), id: first(isa.e[5]).trim() }, receiver: { qualifier: first(isa.e[6]).trim(), id: first(isa.e[7]).trim() },
    date: `${first(isa.e[8])}${first(isa.e[9])}`, control: first(isa.e[12]).trim(), groups: [], transactions: [],
  };
  let group: EdiInterchange['groups'][number] | undefined;
  let open: { type: string; control: string; version: string; segments: EdiSegment[] } | undefined;
  let closed = false;
  for (const s of segments.slice(1)) {
    if (s.id === 'GS') {
      group = { functional: first(s.e[0]), control: first(s.e[5]), version: first(s.e[7]), transactions: [] };
      interchange.groups.push(group);
    } else if (s.id === 'ST') {
      if (open !== undefined) refuse(`transaction ${open.control} has no SE`, 'edi.trailer_missing');
      open = { type: first(s.e[0]), control: first(s.e[1]), version: first(s.e[2]) || group?.version || '', segments: [s] };
    } else if (s.id === 'SE') {
      if (open === undefined) refuse('an SE without its ST', 'edi.trailer_unmatched');
      open!.segments.push(s);
      if (Number(first(s.e[0])) !== open!.segments.length) refuse(`transaction ${open!.control} counts ${first(s.e[0])} segments, and holds ${open!.segments.length}`, 'edi.count_mismatch');
      const t = transaction(open!.type, open!.control, open!.version, open!.segments);
      (group ?? (group = { functional: '', control: '', version: '', transactions: [] })).transactions.push(t);
      interchange.transactions.push(t);
      open = undefined;
    } else if (s.id === 'GE' || s.id === 'IEA') {
      if (s.id === 'IEA') closed = true;
    } else if (open !== undefined) {
      open.segments.push(s);
    }
  }
  if (open !== undefined) refuse(`transaction ${open.control} has no SE`, 'edi.trailer_missing');
  if (!closed) refuse('the interchange has no IEA', 'edi.trailer_missing');
  return interchange;
}

function readEdifact(raw: string): EdiInterchange {
  let body = raw.replace(/^﻿/, '').trimStart();
  const marks: Marks = { component: ':', element: '+', release: '?', segment: "'", repetition: '*' };
  if (body.startsWith('UNA')) {
    marks.component = body[3]!;
    marks.element = body[4]!;
    marks.release = body[6] === ' ' ? null : body[6]!;
    marks.repetition = body[7] === ' ' ? null : body[7]!;
    marks.segment = body[8]!;
    body = body.slice(9);
  }
  const segments = segmentsOf(body, marks);
  const unb = segments.find((s) => s.id === 'UNB');
  if (unb === undefined) refuse('the interchange has no UNB', 'edi.unb_missing');
  const party = (el: EdiElement | undefined) => (Array.isArray(el) ? { id: el[0] ?? '', qualifier: el[1] ?? '' } : { id: el ?? '', qualifier: '' });
  const interchange: EdiInterchange = {
    standard: 'edifact', sender: party(unb!.e[1]), receiver: party(unb!.e[2]), date: text(unb!.e[3]).replace(':', ''), control: first(unb!.e[4]),
    groups: [], transactions: [],
  };
  let group: EdiInterchange['groups'][number] | undefined;
  let open: { type: string; control: string; version: string; segments: EdiSegment[] } | undefined;
  let closed = false;
  for (const s of segments) {
    if (s.id === 'UNG') {
      group = { functional: first(s.e[0]), control: first(s.e[4]), version: '', transactions: [] };
      interchange.groups.push(group);
    } else if (s.id === 'UNH') {
      if (open !== undefined) refuse(`message ${open.control} has no UNT`, 'edi.trailer_missing');
      const id = Array.isArray(s.e[1]) ? s.e[1] : [text(s.e[1])];
      open = { type: id[0] ?? '', control: first(s.e[0]), version: id.slice(1, 3).join(':'), segments: [s] };
    } else if (s.id === 'UNT') {
      if (open === undefined) refuse('a UNT without its UNH', 'edi.trailer_unmatched');
      open!.segments.push(s);
      if (Number(first(s.e[0])) !== open!.segments.length) refuse(`message ${open!.control} counts ${first(s.e[0])} segments, and holds ${open!.segments.length}`, 'edi.count_mismatch');
      const t = transaction(open!.type, open!.control, open!.version, open!.segments);
      (group ?? (group = (interchange.groups[0] ?? (interchange.groups.push({ functional: '', control: '', version: '', transactions: [] }), interchange.groups[0]!)))).transactions.push(t);
      interchange.transactions.push(t);
      open = undefined;
    } else if (s.id === 'UNZ') {
      closed = true;
    } else if (open !== undefined) {
      open.segments.push(s);
    }
  }
  if (open !== undefined) refuse(`message ${open.control} has no UNT`, 'edi.trailer_missing');
  if (!closed) refuse('the interchange has no UNZ', 'edi.trailer_missing');
  return interchange;
}

/** An interchange read whole; one that does not hold together is refused. */
export function parseEdi(raw: string): EdiInterchange {
  const standard = ediStandardOf(raw);
  if (standard === undefined) refuse('neither an X12 nor an EDIFACT interchange', 'edi.unrecognised');
  return standard === 'x12' ? readX12(raw) : readEdifact(raw);
}

/**
 * Rows: a transaction each, or each occurrence of the line segment with what follows it, its
 * fields beside the transaction's; with the interchange's sender, receiver and control, and the
 * transaction's type and control.
 */
export function ediRows(interchange: EdiInterchange, lineSegment?: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  for (const t of interchange.transactions) {
    const header = {
      _sender: interchange.sender.id, _receiver: interchange.receiver.id, _interchange: interchange.control, _type: t.type, _control: t.control,
    };
    if (lineSegment === undefined) {
      rows.push({ ...t.fields, ...header });
      continue;
    }
    const starts = t.segments.map((s, i) => (s.id === lineSegment ? i : -1)).filter((i) => i >= 0);
    const outside = flatten(t.segments.slice(0, starts[0] ?? t.segments.length));
    starts.forEach((start, k) => {
      const end = starts[k + 1] ?? t.segments.findIndex((s, i) => i > start && (s.id === 'SE' || s.id === 'UNT' || s.id === 'CTT' || s.id === 'UNS'));
      rows.push({ ...outside, ...flatten(t.segments.slice(start, end === -1 ? undefined : end)), ...header, _line: String(k + 1) });
    });
  }
  return rows;
}

// ----------------------------------------------------------------------------- writing

export interface EdiEnvelope {
  standard: EdiStandard;
  sender: { qualifier: string; id: string };
  receiver: { qualifier: string; id: string };
  /** X12: the transaction set (850); EDIFACT: the message type (ORDERS). */
  type: string;
  /** X12: the version (004010 or 005010); EDIFACT: the directory (D:96A). */
  version: string;
  /** X12: the functional group's code (PO for an 850). */
  functional?: string | undefined;
  /** EDIFACT: the syntax (UNOC:3 by default). */
  syntax?: string | undefined;
  /** X12: P (production) or T (test). */
  usage?: 'P' | 'T' | undefined;
}

/** A control number from the write's own key: digits, the same for the same write. */
export function controlNumber(key: string, digits: number): string {
  const n = BigInt(`0x${createHash('sha256').update(key).digest('hex').slice(0, 15)}`) % (10n ** BigInt(digits) - 1n) + 1n;
  return n.toString().padStart(digits, '0');
}

/** Each value as it is written: X12 refuses its separators in data; EDIFACT releases them. */
function written(standard: EdiStandard, value: unknown): string {
  const raw = value === null || value === undefined ? '' : typeof value === 'number' ? String(value) : typeof value === 'boolean' ? (value ? 'Y' : 'N') : String(value);
  if (/[\r\n]/.test(raw)) refuse('a value holds a line break, which no EDI segment carries', 'edi.value_line_break');
  if (standard === 'x12') {
    if (/[*>~^]/.test(raw)) refuse('an X12 value holds one of its separators (* > ~ ^), which X12 has no way to release', 'edi.value_separator');
    return raw;
  }
  return raw.replace(/([?:+'*])/g, '?$1');
}

function segmentText(standard: EdiStandard, segment: readonly unknown[]): string {
  const [id, ...elements] = segment;
  if (typeof id !== 'string' || !/^[A-Z][A-Z0-9]{1,2}$/.test(id)) refuse('a segment begins with its id: two or three capitals and digits', 'edi.segment_id');
  const [element, component, terminator] = standard === 'x12' ? ['*', '>', '~'] : ['+', ':', "'"];
  const body = elements.map((el) => (Array.isArray(el) ? el.map((c) => written(standard, c)).join(component) : written(standard, el))).join(element);
  return `${id as string}${elements.length > 0 ? element : ''}${body.replace(new RegExp(`\\${element}+$`), '')}${terminator}`;
}

const envelopeSegment = (id: string) => /^(ISA|GS|ST|SE|GE|IEA|UNA|UNB|UNG|UNH|UNT|UNE|UNZ)$/.test(id);

/**
 * An interchange holding a transaction for each record's segments, with the envelope and its
 * control numbers from the key: the same key, the same interchange.
 */
export function writeEdi(envelope: EdiEnvelope, transactions: readonly (readonly unknown[][])[], key: string, at: Date): string {
  if (transactions.length === 0) refuse('an interchange holds at least one transaction', 'edi.empty');
  for (const t of transactions) {
    if (t.length === 0) refuse('a transaction holds at least one segment', 'edi.empty');
    for (const s of t) {
      if (!Array.isArray(s)) refuse('a segment is a list: its id, then its elements', 'edi.segment_shape');
      if (envelopeSegment(String(s[0]))) refuse(`${String(s[0])} is the envelope's, written by Silo`, 'edi.envelope_segment');
    }
  }
  const iso = at.toISOString();
  const yymmdd = iso.slice(2, 10).replaceAll('-', '');
  const ccyymmdd = iso.slice(0, 10).replaceAll('-', '');
  const hhmm = iso.slice(11, 16).replace(':', '');
  if (envelope.standard === 'x12') {
    if (envelope.functional === undefined || !/^[A-Z]{2}$/.test(envelope.functional)) refuse('an X12 interchange names its functional group (PO for an 850)', 'edi.functional_missing');
    const control = controlNumber(key, 9);
    const v5 = envelope.version >= '005010';
    const pad = (s: string, n: number) => written('x12', s).padEnd(n, ' ').slice(0, n);
    const isa = ['ISA', '00', ' '.repeat(10), '00', ' '.repeat(10), pad(envelope.sender.qualifier || 'ZZ', 2), pad(envelope.sender.id, 15),
      pad(envelope.receiver.qualifier || 'ZZ', 2), pad(envelope.receiver.id, 15), yymmdd, hhmm, v5 ? '^' : 'U', v5 ? '00501' : '00401', control, '0', envelope.usage ?? 'P', '>'].join('*') + '~';
    const sets = transactions.map((t, i) => {
      const st = String(i + 1).padStart(4, '0');
      const body = [['ST', envelope.type, st, ...(v5 ? [envelope.version] : [])], ...t];
      return [...body.map((s) => segmentText('x12', s)), segmentText('x12', ['SE', body.length + 1, st])].join('\n');
    });
    const group = Number(control).toString();
    return [isa, segmentText('x12', ['GS', envelope.functional, envelope.sender.id, envelope.receiver.id, ccyymmdd, hhmm, group, 'X', envelope.version]),
      ...sets, segmentText('x12', ['GE', transactions.length, group]), segmentText('x12', ['IEA', 1, control])].join('\n') + '\n';
  }
  const control = controlNumber(key, 9);
  const [message, directory] = [envelope.type, envelope.version.split(':')];
  const unb = segmentText('edifact', ['UNB', (envelope.syntax ?? 'UNOC:3').split(':'), [envelope.sender.id, envelope.sender.qualifier || 'ZZ'],
    [envelope.receiver.id, envelope.receiver.qualifier || 'ZZ'], [yymmdd, hhmm], control]);
  const messages = transactions.map((t, i) => {
    const ref = String(i + 1);
    const body = [['UNH', ref, [message, ...directory, 'UN']], ...t];
    return [...body.map((s) => segmentText('edifact', s)), segmentText('edifact', ['UNT', body.length + 1, ref])].join('\n');
  });
  return ["UNA:+.? '", unb, ...messages, segmentText('edifact', ['UNZ', transactions.length, control])].join('\n') + '\n';
}
