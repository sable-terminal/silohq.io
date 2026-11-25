// Fixed-width files for Import (spec 68.2): tabular, read by position, certain, never a model.
// Common where records come from older systems (mainframe and ERP exports): each line a record,
// each field the characters at a position, padded with spaces. Pure: no I/O.
//
// - Encodings: UTF-8, or Windows-1252 (Latin-1's superset), which the layout names; a file that
//   is not text in its layout's encoding is refused, never read as mojibake.
// - Reading: the lines between those skipped above and below, blank lines left out, and, where
//   one file holds several kinds of record, only those whose record type code is the object's.
//   A field's text is its characters at its position (a short line reads empty past its end),
//   its padding trimmed; a decimal may be written without its point (impliedDecimals).
// - Recognising and drafting: a text file is fixed-width when the columns that are blank on every
//   line split it into two or more fields that nearly every line reaches. Each field runs from
//   where its characters begin to where the next field's begin; a first line naming the fields
//   where they stand is a header, giving their names, and is skipped. No model is asked.

import type { DefinitionDocument } from '../../contracts/siloes/import.contract.ts';
import { cellValue, fieldNameOf, IDENTIFYING, inferType } from './tabular.service.ts';

type ImportObject = DefinitionDocument['objects'][number];
type Field = ImportObject['fields'][number];
type Position = Extract<Field['extraction'], { kind: 'position' }>;
type Layout = NonNullable<ImportObject['fixedWidth']>;

export type Encoding = 'utf-8' | 'windows-1252';

/** The file's text in an encoding; undefined when it is not text in that encoding. */
export function decoded(bytes: Buffer, encoding: Encoding): string | undefined {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

/** The file's lines, without line endings or a final empty line. */
export function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** An object's records: the lines between those skipped, blank ones left out, of its record type where it names one. */
export function recordsOf(lines: readonly string[], layout: Pick<Partial<Layout>, 'skipLines' | 'skipTrailingLines' | 'recordType'> | undefined): string[] {
  const skip = layout?.skipLines ?? 0;
  const trailing = layout?.skipTrailingLines ?? 0;
  const body = lines.slice(skip, Math.max(skip, lines.length - trailing));
  const type = layout?.recordType;
  return body.filter((line) => line.trim().length > 0
    && (type === undefined || line.slice(type.start - 1, type.start - 1 + type.width).trimEnd() === type.code));
}

/** A field's characters on a record line, as written (padding included). */
export const textAt = (line: string, p: Position): string => line.slice(p.start - 1, p.start - 1 + p.width);

/** A field's value from its text: padding trimmed (zeros before a number too), an implied decimal point placed; null when blank; undefined when not of its type. */
export function positionedValue(text: string, field: Field): unknown {
  const t = text.trim();
  if (t.length === 0) return null;
  if (field.type === 'string') return t;
  // A number's padding with zeros is padding too: 0004 is 4.
  if (field.type === 'integer') {
    const m = /^([+-]?)0*(\d+)$/.exec(t);
    return m === null ? undefined : `${m[1] === '-' && m[2] !== '0' ? '-' : ''}${m[2]}`;
  }
  const p = field.extraction as Position;
  if (field.type === 'decimal' && p.impliedDecimals !== undefined) {
    const m = /^([+-]?)(\d+)$/.exec(t);
    if (m === null) return undefined;
    const digits = m[2]!.padStart(p.impliedDecimals + 1, '0');
    const whole = digits.slice(0, -p.impliedDecimals).replace(/^0+(?=\d)/, '');
    return `${m[1] === '-' ? '-' : ''}${whole}.${digits.slice(-p.impliedDecimals)}`;
  }
  return cellValue(t, field.type);
}

/** The column spans a fixed-width file's lines share, or undefined when it is not one. */
export function fixedWidthSpans(lines: readonly string[]): { start: number; end: number }[] | undefined {
  const records = lines.filter((l) => l.trim().length > 0);
  if (records.length < 5) return undefined;
  const longest = Math.max(...records.map((l) => l.length));
  const occupied: boolean[] = new Array(longest).fill(false);
  for (const line of records) {
    for (let c = 0; c < line.length; c += 1) if (line[c] !== ' ') occupied[c] = true;
  }
  if (records.some((l) => l.includes('\t'))) return undefined;
  const runs: { start: number; end: number }[] = [];
  for (let c = 0; c < longest; c += 1) {
    if (!occupied[c]) continue;
    const start = c;
    while (c < longest && occupied[c]) c += 1;
    runs.push({ start, end: c });
  }
  if (runs.length < 2) return undefined;
  // Records, not prose: nearly every line reaches the last field.
  const last = runs.at(-1)!;
  const reaching = records.filter((l) => l.trimEnd().length > last.start).length;
  if (reaching < records.length * 0.8) return undefined;
  return runs;
}

/** Whether the first line names the fields: words where the fields stand, over values that are not words alike. */
function isHeader(first: string, bounds: readonly { start: number; end: number }[], rest: readonly string[]): boolean {
  const names = bounds.map((s) => first.slice(s.start, s.end).trim());
  if (names.some((n) => !/^[A-Za-z][A-Za-z0-9 _./#-]*$/.test(n))) return false;
  // A field whose values are numbers under a word: the word is its name.
  return bounds.some((s, i) => {
    const values = rest.map((l) => l.slice(s.start, s.end).trim()).filter((v) => v.length > 0);
    return values.length > 0 && values.every((v) => /^[+-]?[\d.,/:-]+$/.test(v)) && !/\d/.test(names[i]!);
  });
}

/**
 * A field's type from its values: as any table's, except that eight digits which are every one a
 * calendar date from 1900 to 2099 are a date (20261103), as older systems' exports write them.
 */
function typeOf(values: readonly string[]): Field['type'] {
  const present = values.filter((v) => v.length > 0);
  if (present.length > 0 && present.every((v) => /^(19|20)\d{6}$/.test(v) && cellValue(v, 'date') !== undefined)) return 'date';
  return inferType(values);
}

/** Each span widened to where the next begins (the last to the longest line): a field's padding is its own. */
const boundsOf = (spans: readonly { start: number; end: number }[], longest: number) =>
  spans.map((s, i) => ({ start: s.start, end: i + 1 < spans.length ? spans[i + 1]!.start : Math.max(longest, s.end) }));

/**
 * A draft object for a fixed-width file, or undefined when it is not one: a field per span (named
 * from a header line where there is one, else field_1, field_2, ...), typed by its values, read
 * by position; the header skipped. Structure only: names, positions and types, never a value.
 */
export function draftFixedWidth(name: string, text: string, encoding: Encoding = 'utf-8'): ImportObject | undefined {
  const lines = linesOf(text);
  const all = fixedWidthSpans(lines);
  if (all === undefined) return undefined;
  const records = lines.filter((l) => l.trim().length > 0);
  const longest = Math.max(...records.map((l) => l.length));
  // The spans of the records alone, where a header line's words bridge their gaps.
  const body = boundsOf(fixedWidthSpans(records.slice(1)) ?? all, longest);
  const header = isHeader(records[0]!, body, records.slice(1));
  const bounds = header ? body : boundsOf(all, longest);
  const data = header ? records.slice(1) : records;
  const taken = new Set<string>(['row_ref', 'received_at']);
  const fields: Field[] = bounds.map((b, i) => {
    const position: Position = { kind: 'position', start: b.start + 1, width: b.end - b.start };
    const label = header ? records[0]!.slice(b.start, b.end).trim() : `field ${i + 1}`;
    return { name: fieldNameOf(label, taken), type: typeOf(data.map((l) => textAt(l, position).trim())), extraction: position };
  });
  // A field named like a key that never repeats and is never blank identifies a record.
  const identifier = fields.find((f) => IDENTIFYING.test(f.name) && (() => {
    const values = data.map((l) => textAt(l, f.extraction as Position).trim());
    return values.every((v) => v.length > 0) && new Set(values).size === values.length;
  })());
  const skipLines = header ? lines.indexOf(records[0]!) + 1 : 0;
  return {
    name, ...(identifier === undefined ? {} : { identifier: identifier.name }),
    fixedWidth: { ...(encoding === 'utf-8' ? {} : { encoding }), skipLines, skipTrailingLines: 0 } as Layout, fields,
  };
}
