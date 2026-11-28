// An HL7 v2 message as a feed's decode reads it (D308): JSONata over a plain view, so a
// manifest names fields as HL7 writes them and never parses ER7 itself.
//
// - type, event and structure (MSH-9), controlId (MSH-10), processingId (MSH-11), version
//   (MSH-12); sentAt (MSH-7 as ISO 8601, with its offset where the sender gave one) and
//   receivedAt (when the agent took it); the sending and receiving applications and facilities
//   (MSH-3 to MSH-6, their first component).
// - fields: every value the message carries, by its path as hl7.util reads paths: PID-5.1, the
//   second identifier PID-3[2].1, a subcomponent PID-3.4.2, the second OBX's value OBX[2]-5.
//   A path without a component is the field's first component, as HL7 paths are read. Empty
//   values are absent.
// - segments: each segment in order with its own fields by relative path ("5.1", "3[2].1"), for
//   repeating groups: an ORU's results are segments[id = 'OBX'].
// - Bytes are text in the character set MSH-18 names (8859/1 and the other ISO 8859 parts,
//   UNICODE UTF-8; none is ASCII, read as UTF-8).

import { Hl7Error, hl7Timestamp, parseMessage, type Message } from '../../../../utils/hl7.util.ts';

/** At most this many values in one view: a message larger is refused, never cut. */
export const MAX_VIEW_VALUES = 50_000;

export interface Hl7View {
  type: string;
  event: string;
  structure: string | null;
  controlId: string;
  processingId: string;
  version: string;
  sentAt: string | null;
  receivedAt: string;
  sendingApplication: string;
  sendingFacility: string;
  receivingApplication: string;
  receivingFacility: string;
  fields: Record<string, string>;
  segments: { id: string; fields: Record<string, string> }[];
}

const CHARSETS: Record<string, string> = {
  'ASCII': 'utf-8', 'UNICODE UTF-8': 'utf-8', 'UNICODE': 'utf-8',
  '8859/1': 'iso-8859-1', '8859/2': 'iso-8859-2', '8859/3': 'iso-8859-3', '8859/4': 'iso-8859-4', '8859/5': 'iso-8859-5',
  '8859/6': 'iso-8859-6', '8859/7': 'iso-8859-7', '8859/8': 'iso-8859-8', '8859/9': 'iso-8859-9', '8859/15': 'iso-8859-15',
};

/** A message's bytes as text, in the character set its MSH-18 names. */
export function decodeBytes(bytes: Buffer): string {
  const header = bytes.subarray(0, Math.min(bytes.length, 4_096)).toString('latin1').split(/\r|\n/)[0] ?? '';
  const separator = header[3];
  const charset = separator === undefined ? '' : (header.split(separator)[17] ?? '').split(header[4] ?? '^')[0]!.trim().toUpperCase();
  const label = CHARSETS[charset] ?? 'utf-8';
  return new TextDecoder(label).decode(bytes);
}

function values(message: Message, into: (key: string, relative: string, value: string, segment: number) => void): void {
  const seen = new Map<string, number>();
  message.segments.forEach((segment, at) => {
    const k = (seen.get(segment.id) ?? 0) + 1;
    seen.set(segment.id, k);
    const prefix = k === 1 ? segment.id : `${segment.id}[${k}]`;
    segment.fields.forEach((field, f) => {
      const n = f + 1;
      if (segment.id === 'MSH' && n <= 2) return;
      field.forEach((rep, r) => {
        const repetition = r === 0 ? '' : `[${r + 1}]`;
        rep.forEach((component, c) => {
          component.forEach((sub, s) => {
            if (sub === '') return;
            const relative = `${n}${repetition}`;
            if (c === 0 && s === 0) into(`${prefix}-${relative}`, relative, sub, at);
            if (s === 0) into(`${prefix}-${relative}.${c + 1}`, `${relative}.${c + 1}`, sub, at);
            if (component.length > 1) into(`${prefix}-${relative}.${c + 1}.${s + 1}`, `${relative}.${c + 1}.${s + 1}`, sub, at);
          });
        });
      });
    });
  });
}

/** The view of a message (see the header); refused where it is not one or is too large to view. */
export function messageView(text: string, receivedAt: string): Hl7View {
  const message = parseMessage(text);
  const fields: Record<string, string> = {};
  const segments = message.segments.map((s) => ({ id: s.id, fields: {} as Record<string, string> }));
  let count = 0;
  values(message, (key, relative, value, segment) => {
    count += 1;
    if (count > MAX_VIEW_VALUES) throw new Hl7Error('too_large', 'the message carries more values than a view takes');
    fields[key] = value;
    segments[segment]!.fields[relative] = value;
  });
  const at = (key: string) => fields[key] ?? '';
  return {
    type: at('MSH-9.1'), event: at('MSH-9.2'), structure: fields['MSH-9.3'] ?? null, controlId: at('MSH-10'), processingId: at('MSH-11'), version: at('MSH-12'),
    sentAt: hl7Timestamp(at('MSH-7.1')), receivedAt,
    sendingApplication: at('MSH-3.1'), sendingFacility: at('MSH-4.1'), receivingApplication: at('MSH-5.1'), receivingFacility: at('MSH-6.1'),
    fields, segments,
  };
}
