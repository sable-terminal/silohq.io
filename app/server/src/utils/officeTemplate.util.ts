// A person's own Word or Excel template, filled exactly (8 Dec 2026; docs/siloWorkProgramme.doc.md J1). Pure: no I/O,
// no model. The template is the person's file; only its placeholders change, and every other byte of every part is left
// as it was (its styles, fonts, tables, headers, logos), so the deliverable looks exactly as the template does.
//
// Placeholders:
//   {{field}}          one value: replaced where it stands, in the text of a document or a cell of a sheet.
//   {{list.field}}     one value of each item of a list: the table row (Word: the row of a table; Excel: the sheet's
//                      row) or, outside a table in Word, the paragraph that holds it is repeated once per item, in
//                      order, and an empty list removes it.
// Names are lower case letters, digits and underscores; spaces inside the braces are allowed. A placeholder may be split
// across runs of text by Word (spelling marks, formatting): it is found whole.
//
// Word: the document, its headers, footers, footnotes and endnotes. A value's line breaks become line breaks; text is
// escaped. Excel: every sheet. A cell holding only a placeholder whose value is a number or a yes/no becomes that type;
// otherwise the cell holds the text (an inline string, never a formula). A row repeated shifts every row below it, with
// the references that point at them: cells, merged ranges, formulas on the sheet, conditional formats, validations,
// hyperlinks, tables and print ranges. Excel works the formulas out again when the file is opened.
//
// What the template asks for and the filling gives must agree: a placeholder with no value given is refused (said by
// name), never left in the file or filled with nothing.

import { AppError } from './errors.util.ts';
import { zipFiles } from './zipWrite.util.ts';
import { inflateRawSync } from 'node:zlib';

export type TemplateValue = string | number | boolean | null;
export interface TemplateFilling {
  values: Readonly<Record<string, TemplateValue>>;
  lists: Readonly<Record<string, readonly Readonly<Record<string, TemplateValue>>[]>>;
}
export interface TemplateFields {
  kind: 'docx' | 'xlsx';
  /** One-value placeholders, by name, in the order they first appear. */
  values: string[];
  /** Each list and the fields its repeated row or paragraph names. */
  lists: Record<string, string[]>;
}

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,63})(?:\.([a-z][a-z0-9_]{0,63}))?\s*\}\}/g;
/** Whether a text holds a placeholder (not global: no state between calls). */
const holds = (text: string): boolean => new RegExp(PLACEHOLDER.source).test(text);
const MAX_PART = 128 * 1024 * 1024;
const refuse = (code: string, message: string) => new AppError('validation', message, { code });

// ----------------------------------------------------------------------------- the package

/** The parts of a zip in their order, inflated. */
function unzip(bytes: Buffer): [string, Buffer][] {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw refuse('template.unreadable', 'the template is not a Word or Excel file');
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const out: [string, Buffer][] = [];
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw refuse('template.unreadable', 'the template\'s directory is damaged');
    const method = bytes.readUInt16LE(at + 10);
    const compressed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + compressed);
    if (method === 0) out.push([name, Buffer.from(data)]);
    else if (method === 8) {
      try {
        out.push([name, inflateRawSync(data, { maxOutputLength: MAX_PART })]);
      } catch {
        throw refuse('template.unreadable', 'a part of the template does not open');
      }
    } else throw refuse('template.unreadable', 'the template is packed in a way Silo does not read');
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

function kindOf(parts: readonly [string, Buffer][]): 'docx' | 'xlsx' {
  const names = new Set(parts.map(([n]) => n));
  if (names.has('word/document.xml')) return 'docx';
  if (names.has('xl/workbook.xml')) return 'xlsx';
  throw refuse('template.unreadable', 'the template is not a Word (.docx) or Excel (.xlsx) file');
}

const escape = (text: string): string => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const unescape = (text: string): string => text
  .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&');

const shown = (v: TemplateValue): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

function collect(text: string, fields: TemplateFields): void {
  for (const m of text.matchAll(PLACEHOLDER)) {
    if (m[2] === undefined) {
      if (!fields.values.includes(m[1]!)) fields.values.push(m[1]!);
    } else {
      const list = (fields.lists[m[1]!] ??= []);
      if (!list.includes(m[2])) list.push(m[2]);
    }
  }
}

/** The value a placeholder names, or refused by name. */
function valueOf(filling: TemplateFilling, name: string, item?: Readonly<Record<string, TemplateValue>>, list?: string): TemplateValue {
  if (list !== undefined) {
    if (item === undefined || !(name in item)) throw refuse('template.value_missing', `the template names ${list}.${name}, and no value was given for it`);
    return item[name]!;
  }
  if (!(name in filling.values)) throw refuse('template.value_missing', `the template names ${name}, and no value was given for it`);
  return filling.values[name]!;
}

// ----------------------------------------------------------------------------- Word

const WORD_PARTS = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;

/** Every element of a tag as ranges [start, end), nested ones included, found by matching opening and closing tags. */
function ranges(xml: string, tag: string): [number, number][] {
  const out: [number, number][] = [];
  const stack: number[] = [];
  const pattern = new RegExp(`<(/?)${tag}(?=[\\s>/])[^>]*?(/?)>`, 'g');
  for (const m of xml.matchAll(pattern)) {
    if (m[1] === '/') {
      const start = stack.pop();
      if (start !== undefined) out.push([start, m.index + m[0].length]);
    } else if (m[2] === '/') out.push([m.index, m.index + m[0].length]);
    else stack.push(m.index);
  }
  return out;
}

/** The innermost range holding a position. */
const innermost = (all: readonly [number, number][], at: number): [number, number] | undefined =>
  all.filter(([s, e]) => s <= at && at < e).sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]))[0];

/**
 * Each paragraph's placeholders made whole in one run of text: where Word split one across runs, its text is moved
 * into the run where it starts and taken from the others, their formatting untouched.
 */
function joinRuns(xml: string): string {
  return xml.replace(/<w:p\b[^>]*?(?:\/>|>[\s\S]*?<\/w:p>)/g, (paragraph) => {
    const texts = [...paragraph.matchAll(/(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g)];
    if (texts.length < 2) return paragraph;
    const plain = texts.map((t) => unescape(t[2]!));
    const whole = plain.join('');
    if (!whole.includes('{{')) return paragraph;
    // Where each run's text begins in the paragraph's text.
    const starts: number[] = [];
    plain.reduce((at, t) => { starts.push(at); return at + t.length; }, 0);
    const runAt = (position: number) => { let i = 0; while (i + 1 < starts.length && starts[i + 1]! <= position) i += 1; return i; };
    const next = [...plain];
    // Last first: what is cut from a run for a later placeholder leaves the offsets of an earlier one as they were.
    for (const m of [...whole.matchAll(/\{\{[^{}]*\}\}/g)].reverse()) {
      const first = runAt(m.index);
      const last = runAt(m.index + m[0].length - 1);
      if (first === last) continue;
      // The placeholder's text into its first run; the parts of it in the runs after, taken out.
      const startOffset = m.index - starts[first]!;
      next[first] = `${next[first]!.slice(0, startOffset)}${m[0]}`;
      for (let i = first + 1; i < last; i += 1) next[i] = '';
      const endOffset = m.index + m[0].length - starts[last]!;
      next[last] = next[last]!.slice(endOffset);
      // What followed the placeholder in its first run, before it was split, stays in the last run's remainder.
    }
    let i = 0;
    return paragraph.replace(/(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g, (_all, open: string, _text: string, close: string) => {
      const text = next[i++]!;
      const preserving = /xml:space="preserve"/.test(open) ? open : open.replace('<w:t', '<w:t xml:space="preserve"');
      return `${preserving}${escape(text)}${close}`;
    });
  });
}

/** One text run's placeholders replaced: escaped, line breaks as Word's breaks. */
function fillWordText(xml: string, value: (name: string, field: string | undefined) => TemplateValue): string {
  return xml.replace(/(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)/g, (whole, open: string, inner: string, close: string) => {
    const text = unescape(inner);
    if (!holds(text)) return whole;
    const filled = text.replace(PLACEHOLDER, (_m, a: string, b: string | undefined) => shown(value(a, b)));
    const preserving = /xml:space="preserve"/.test(open) ? open : open.replace('<w:t', '<w:t xml:space="preserve"');
    return filled.split(/\r?\n/).map((line) => `${preserving}${escape(line)}${close}`).join('<w:br/>');
  });
}

function fillWord(xml: string, filling: TemplateFilling): string {
  let out = joinRuns(xml);
  // Repeated rows and paragraphs, last first, so earlier positions hold.
  const rows = ranges(out, 'w:tr');
  const paragraphs = ranges(out, 'w:p');
  const repeats = new Map<string, { range: [number, number]; list: string }>();
  for (const m of out.matchAll(PLACEHOLDER)) {
    if (m[2] === undefined) continue;
    const range = innermost(rows, m.index) ?? innermost(paragraphs, m.index);
    if (range === undefined) continue;
    const key = `${range[0]}:${range[1]}`;
    const found = repeats.get(key);
    if (found !== undefined && found.list !== m[1]) throw refuse('template.mixed_lists', `one repeated row names two lists: ${found.list} and ${m[1]}`);
    repeats.set(key, { range, list: m[1]! });
  }
  // Last first, so the positions of those before hold.
  const ordered = [...repeats.values()].sort((a, b) => b.range[0] - a.range[0]);
  for (const { range, list } of ordered) {
    const items = filling.lists[list];
    if (items === undefined) throw refuse('template.value_missing', `the template repeats a row for ${list}, and no ${list} were given`);
    const template = out.slice(range[0], range[1]);
    const copies = items.map((item) => fillWordText(template, (name, field) => (field === undefined ? valueOf(filling, name) : name === list ? valueOf(filling, field, item, list)
      : (() => { throw refuse('template.mixed_lists', `one repeated row names two lists: ${list} and ${name}`); })())));
    out = `${out.slice(0, range[0])}${copies.join('')}${out.slice(range[1])}`;
  }
  return fillWordText(out, (name, field) => {
    if (field !== undefined) throw refuse('template.list_outside_row', `${name}.${field} is not in a row or paragraph Silo can repeat`);
    return valueOf(filling, name);
  });
}

// ----------------------------------------------------------------------------- Excel

const cellRef = /^(\$?)([A-Z]{1,3})(\$?)(\d+)$/;

/** A reference's row moved: below the repeated row by delta; the repeated row itself to its copy. */
function shiftRef(ref: string, row: number, delta: number, copy = 0): string {
  const m = cellRef.exec(ref);
  if (m === null) return ref;
  const r = Number(m[4]);
  const next = r === row ? r + copy : r > row ? r + delta : r;
  return `${m[1]}${m[2]}${m[3]}${next}`;
}

/** A range or list of ranges (A1:C9 D4) moved: one that spans the repeated row grows with it. */
function shiftRanges(sqref: string, row: number, delta: number): string {
  return sqref.split(/\s+/).map((part) => {
    const [a, b] = part.split(':');
    if (b === undefined) return shiftRef(a!, row, delta);
    const ra = Number(cellRef.exec(a!)?.[4] ?? NaN);
    const rb = Number(cellRef.exec(b)?.[4] ?? NaN);
    const start = ra === row ? a! : shiftRef(a!, row, delta);
    const end = rb === row && ra < row ? shiftRef(b, row, delta, delta) : rb >= row && ra <= row ? shiftRef(b, row, delta, delta) : shiftRef(b, row, delta);
    return `${start}:${end}`;
  }).join(' ');
}

/**
 * A formula's references to this sheet moved, its quoted text and other sheets' references left alone. In a copy of the
 * repeated row, a reference to that row is to the copy's own row. Elsewhere a range ending on the repeated row grows to
 * its last copy, so a total over the rows counts every one.
 */
function shiftFormula(formula: string, row: number, delta: number, copy?: number): string {
  const ref = String.raw`\$?[A-Z]{1,3}\$?\d+`;
  return formula.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 === 1 ? part
    : part.replace(new RegExp(String.raw`(^|[^A-Za-z0-9_!.$'])(${ref})(?::(${ref}))?(?![A-Za-z0-9_(!])`, 'g'), (_m, before: string, a: string, b: string | undefined) => {
      if (copy !== undefined) return `${before}${shiftRef(a, row, delta, copy)}${b === undefined ? '' : `:${shiftRef(b, row, delta, copy)}`}`;
      return `${before}${b === undefined ? shiftRef(a, row, delta) : shiftRanges(`${a}:${b}`, row, delta)}`;
    }))).join('');
}

interface Cell { ref: string; attrs: string; inner: string | undefined }
interface Row { r: number; attrs: string; cells: Cell[] }

function parseRows(sheetData: string): Row[] {
  return [...sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)].map((m) => ({
    r: Number(/\br="(\d+)"/.exec(m[1]!)?.[1] ?? 0), attrs: m[1]!,
    cells: [...(m[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => ({ ref: /\br="([A-Z]+\d+)"/.exec(c[1]!)?.[1] ?? '', attrs: c[1]!, inner: c[2] })),
  }));
}

const writeRows = (rows: readonly Row[]): string => rows.map((row) => {
  const cells = row.cells.map((c) => (c.inner === undefined ? `<c${c.attrs}/>` : `<c${c.attrs}>${c.inner}</c>`)).join('');
  return cells === '' && !/spans=/.test(row.attrs) ? `<row${row.attrs}/>` : `<row${row.attrs}>${cells}</row>`;
}).join('');

const withAttr = (attrs: string, name: string, value: string): string =>
  (new RegExp(`\\b${name}="[^"]*"`).test(attrs) ? attrs.replace(new RegExp(`\\b${name}="[^"]*"`), `${name}="${value}"`) : `${attrs} ${name}="${value}"`);
const withoutAttr = (attrs: string, name: string): string => attrs.replace(new RegExp(`\\s${name}="[^"]*"`), '');

/** A cell's own text, from the shared strings or inline. */
function cellText(cell: Cell, shared: readonly string[]): string | undefined {
  const type = /\bt="([a-zA-Z]+)"/.exec(cell.attrs)?.[1];
  if (type === 's') return shared[Number(/<v>(\d+)<\/v>/.exec(cell.inner ?? '')?.[1] ?? -1)];
  if (type === 'inlineStr' || type === 'str') return [...(cell.inner ?? '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1]!)).join('');
  return undefined;
}

/** A cell filled: a whole number or yes/no placeholder as that type, otherwise its text with each value put in. */
function fillCell(cell: Cell, text: string, value: (name: string, field: string | undefined) => TemplateValue): Cell {
  const only = /^\s*\{\{\s*([a-z][a-z0-9_]*)(?:\.([a-z][a-z0-9_]*))?\s*\}\}\s*$/.exec(text);
  const base = withoutAttr(withoutAttr(cell.attrs, 't'), 'cm');
  if (only !== null) {
    const v = value(only[1]!, only[2]);
    if (typeof v === 'number' && Number.isFinite(v)) return { ...cell, attrs: base, inner: `<v>${v}</v>` };
    if (typeof v === 'boolean') return { ...cell, attrs: `${base} t="b"`, inner: `<v>${v ? 1 : 0}</v>` };
    if (v === null || v === '') return { ...cell, attrs: base, inner: undefined };
  }
  const filled = text.replace(PLACEHOLDER, (_m, a: string, b: string | undefined) => shown(value(a, b)));
  return { ...cell, attrs: `${base} t="inlineStr"`, inner: `<is><t xml:space="preserve">${escape(filled)}</t></is>` };
}

function fillSheet(xml: string, shared: readonly string[], filling: TemplateFilling, sheetIndex: number, workbook: { xml: string }, tables: Map<string, string>, tableTargets: readonly string[]): string {
  const dataMatch = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  if (dataMatch === null) return xml;
  let rows = parseRows(dataMatch[1] ?? '');
  let rest = xml;
  // Repeated rows, lowest first is wrong: highest row first, so the rows above keep their numbers.
  const repeated = rows.map((row) => {
    const lists = new Set<string>();
    for (const c of row.cells) {
      const text = cellText(c, shared);
      if (text === undefined) continue;
      for (const m of text.matchAll(PLACEHOLDER)) if (m[2] !== undefined) lists.add(m[1]!);
    }
    if (lists.size > 1) throw refuse('template.mixed_lists', `row ${row.r} names more than one list: ${[...lists].join(', ')}`);
    return { r: row.r, list: [...lists][0] };
  }).filter((x): x is { r: number; list: string } => x.list !== undefined).sort((a, b) => b.r - a.r);

  for (const { r, list } of repeated) {
    const items = filling.lists[list];
    if (items === undefined) throw refuse('template.value_missing', `the template repeats row ${r} for ${list}, and no ${list} were given`);
    const delta = items.length - 1;
    const template = rows.find((x) => x.r === r)!;
    const copies: Row[] = items.map((item, i) => ({
      r: r + i, attrs: withAttr(template.attrs, 'r', String(r + i)),
      cells: template.cells.map((c) => {
        const ref = c.ref.replace(/\d+$/, String(r + i));
        const moved: Cell = { ref, attrs: withAttr(c.attrs, 'r', ref), inner: c.inner?.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/g, (_m, fa: string, f: string) => `<f${fa}>${escape(shiftFormula(unescape(f), r, delta, i))}</f>`) };
        const text = cellText(c, shared);
        return text !== undefined && holds(text) ? fillCell(moved, text, (name, field) => (field === undefined ? valueOf(filling, name) : valueOf(filling, field, item, name))) : moved;
      }),
    }));
    const shiftRow = (row: Row): Row => (row.r <= r ? row : {
      r: row.r + delta, attrs: withAttr(row.attrs, 'r', String(row.r + delta)),
      cells: row.cells.map((c) => {
        const ref = shiftRef(c.ref, r, delta);
        return { ref, attrs: withAttr(c.attrs, 'r', ref), inner: c.inner?.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/g, (_m, fa: string, f: string) => `<f${fa.replace(/\bref="([^"]+)"/, (_x, rr: string) => `ref="${shiftRanges(rr, r, delta)}"`)}>${escape(shiftFormula(unescape(f), r, delta))}</f>`) };
      }),
    });
    // Formulas above the repeated row that point below it move too.
    const above = (row: Row): Row => (row.r >= r ? row : { ...row, cells: row.cells.map((c) => ({ ...c, inner: c.inner?.replace(/<f\b([^>]*)>([\s\S]*?)<\/f>/g, (_m, fa: string, f: string) => `<f${fa}>${escape(shiftFormula(unescape(f), r, delta))}</f>`) })) });
    rows = [...rows.filter((x) => x.r < r).map(above), ...copies, ...rows.filter((x) => x.r > r).map(shiftRow)];
    // The sheet's other references to its rows: merged ranges (a merge within the row copied for each item),
    // conditional formats, validations, hyperlinks, the used range.
    rest = rest.replace(/(?<!<mergeCell\s)\b(sqref|ref)="([^"]+)"/g, (whole, attr: string, value: string, offset: number) => {
      // Cells' own refs are rewritten with the rows; here only the sheet's ranges outside sheetData.
      const inData = offset > rest.indexOf('<sheetData') && offset < rest.indexOf('</sheetData>');
      return inData ? whole : `${attr}="${shiftRanges(value, r, delta)}"`;
    });
    rest = rest.replace(/<mergeCell ref="([^"]+)"\/>/g, (_m, ref: string) => {
      const [a, b] = ref.split(':');
      const ra = Number(cellRef.exec(a!)?.[4]);
      const rb = Number(cellRef.exec(b ?? a!)?.[4]);
      if (ra === r && rb === r) return items.map((_x, i) => `<mergeCell ref="${shiftRef(a!, r, delta, i)}:${shiftRef(b ?? a!, r, delta, i)}"/>`).join('');
      return `<mergeCell ref="${shiftRanges(ref, r, delta)}"/>`;
    });
    rest = rest.replace(/<mergeCells count="\d+"/, `<mergeCells count="${(rest.match(/<mergeCell ref=/g) ?? []).length}"`);
    // Tables on the sheet, and print ranges naming it.
    for (const target of tableTargets) {
      const table = tables.get(target);
      if (table !== undefined) tables.set(target, table.replace(/(<table\b[^>]*\bref=")([^"]+)(")/, (_m, a: string, ref: string, c: string) => `${a}${shiftRanges(ref, r, delta)}${c}`)
        .replace(/(<autoFilter\b[^>]*\bref=")([^"]+)(")/, (_m, a: string, ref: string, c: string) => `${a}${shiftRanges(ref, r, delta)}${c}`));
    }
    workbook.xml = workbook.xml.replace(/(<definedName\b[^>]*\blocalSheetId=")(\d+)("[^>]*>)([\s\S]*?)(<\/definedName>)/g,
      (whole, a: string, id: string, b: string, value: string, c: string) => (Number(id) !== sheetIndex ? whole
        : `${a}${id}${b}${escape(unescape(value).replace(/(?<=[!:])(\$?[A-Z]{1,3}\$?)(\d+)/g, (_m, col: string, n: string) => `${col}${shiftRef(`A${n}`, r, delta).slice(1)}`))}${c}`));
  }

  // One-value placeholders anywhere on the sheet.
  rows = rows.map((row) => ({
    ...row,
    cells: row.cells.map((c) => {
      const text = cellText(c, shared);
      if (text === undefined || !holds(text)) return c;
      return fillCell(c, text, (name, field) => {
        if (field !== undefined) throw refuse('template.list_outside_row', `${name}.${field} is in a row Silo was not asked to repeat`);
        return valueOf(filling, name);
      });
    }),
  }));
  const last = rows.reduce((n, row) => Math.max(n, row.r), 0);
  rest = rest.replace(/<dimension ref="([A-Z]+\d+):([A-Z]+)(\d+)"\/>/, (_m, a: string, col: string, n: string) => `<dimension ref="${a}:${col}${Math.max(Number(n), last)}"/>`);
  const at = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(rest)!;
  return `${rest.slice(0, at.index)}<sheetData>${writeRows(rows)}</sheetData>${rest.slice(at.index + at[0].length)}`;
}

function excelParts(parts: [string, Buffer][], filling: TemplateFilling | undefined, fields: TemplateFields): [string, Buffer][] {
  const text = (name: string) => parts.find(([n]) => n === name)?.[1].toString('utf8');
  const shared = [...(text('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => [...m[1]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unescape(t[1]!)).join(''));
  const workbook = { xml: text('xl/workbook.xml') ?? '' };
  const rels = text('xl/_rels/workbook.xml.rels') ?? '';
  const sheets = [...workbook.xml.matchAll(/<sheet\b[^>]*\br:id="([^"]+)"/g)].map((m) => {
    const target = /Target="([^"]+)"/.exec([...rels.matchAll(/<Relationship\b([^>]*)\/?>/g)].map((x) => x[1]!).find((a) => a.includes(`Id="${m[1]}"`)) ?? '')?.[1] ?? '';
    return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  });
  if (filling === undefined) {
    for (const sheet of sheets) {
      for (const row of parseRows(/<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(text(sheet) ?? '')?.[1] ?? '')) {
        for (const c of row.cells) collect(cellText(c, shared) ?? '', fields);
      }
    }
    return parts;
  }
  const tables = new Map(parts.filter(([n]) => /^xl\/tables\/[^/]+\.xml$/.test(n)).map(([n, b]) => [n, b.toString('utf8')]));
  const filled = new Map<string, string>();
  sheets.forEach((sheet, index) => {
    const xml = text(sheet);
    if (xml === undefined) return;
    const sheetRels = text(sheet.replace(/([^/]+)$/, '_rels/$1.rels')) ?? '';
    const tableTargets = [...sheetRels.matchAll(/<Relationship\b[^>]*Type="[^"]*\/table"[^>]*Target="([^"]+)"/g)]
      .map((m) => `xl/tables/${m[1]!.replace(/^.*\//, '')}`);
    filled.set(sheet, fillSheet(xml, shared, filling, index, workbook, tables, tableTargets));
  });
  // Excel works every formula out again on opening; the calculation chain of the template no longer holds.
  workbook.xml = /<calcPr\b/.test(workbook.xml) ? workbook.xml.replace(/<calcPr\b([^>]*?)\/>/, (_m, a: string) => `<calcPr${withAttr(a, 'fullCalcOnLoad', '1')}/>`)
    : workbook.xml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  return parts.filter(([n]) => n !== 'xl/calcChain.xml').map(([n, b]): [string, Buffer] => {
    if (filled.has(n)) return [n, Buffer.from(filled.get(n)!, 'utf8')];
    if (tables.has(n)) return [n, Buffer.from(tables.get(n)!, 'utf8')];
    if (n === 'xl/workbook.xml') return [n, Buffer.from(workbook.xml, 'utf8')];
    if (n === 'xl/_rels/workbook.xml.rels') return [n, Buffer.from(b.toString('utf8').replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, ''), 'utf8')];
    if (n === '[Content_Types].xml') return [n, Buffer.from(b.toString('utf8').replace(/<Override\b[^>]*calcChain[^>]*\/>/, ''), 'utf8')];
    return [n, b];
  });
}

// ----------------------------------------------------------------------------- reading and filling

/** What a template asks for: its one-value placeholders and its lists with their fields. */
export function readTemplate(bytes: Buffer): TemplateFields {
  const parts = unzip(bytes);
  const kind = kindOf(parts);
  const fields: TemplateFields = { kind, values: [], lists: {} };
  if (kind === 'docx') {
    for (const [name, body] of parts) if (WORD_PARTS.test(name)) collect(joinRuns(body.toString('utf8')).replace(/<[^>]+>/g, ''), fields);
  } else excelParts(parts, undefined, fields);
  return fields;
}

/** The template filled exactly with the values given; refused, by name, where a placeholder has none. */
export function fillTemplate(bytes: Buffer, filling: TemplateFilling): Buffer {
  const parts = unzip(bytes);
  if (kindOf(parts) === 'docx') {
    return zipFiles(parts.map(([name, body]): [string, Buffer] => (WORD_PARTS.test(name) ? [name, Buffer.from(fillWord(body.toString('utf8'), filling), 'utf8')] : [name, body])));
  }
  return zipFiles(excelParts(parts, filling, { kind: 'xlsx', values: [], lists: {} }));
}
