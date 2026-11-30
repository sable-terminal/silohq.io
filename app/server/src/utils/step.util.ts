// STEP physical files (ISO 10303-21), as IFC is written (D356): the header's schema and the data
// section's instances, each read only when asked for, and values written back as the standard
// spells them. Pure: no I/O.
//
// A file is split into its instances in one pass (#id = TYPE(...); strings and comments kept
// apart), and an instance's parameters are parsed the first time it is read: an IFC model of a
// million instances is read without parsing the half it never touches. Values: $ (unset) as null,
// * (derived) as DERIVED, integers and reals as numbers, strings decoded (\X\, \X2\, \X4\, \S\ and
// '' for a quote), enumerations (.T.), references (#12), lists, binary ("0F"), and typed values
// (IFCLABEL('x')). A complex instance (#1=(A(...)B(...));) is read as its parts.

export class StepError extends Error {}

export const DERIVED: unique symbol = Symbol('derived');
export class Ref { readonly id: number; constructor(id: number) { this.id = id; } }
export class Enum { readonly value: string; constructor(value: string) { this.value = value; } }
export class Typed { readonly type: string; readonly value: StepValue; constructor(type: string, value: StepValue) { this.type = type; this.value = value; } }
export class Binary { readonly hex: string; constructor(hex: string) { this.hex = hex; } }
export type StepValue = null | typeof DERIVED | number | string | Ref | Enum | Typed | Binary | StepValue[];

export interface StepInstance { id: number; type: string; args: StepValue[]; parts?: { type: string; args: StepValue[] }[] }

export interface StepHeader { description: string[]; name: string; timeStamp: string; schemas: string[]; originatingSystem: string }

// ----------------------------------------------------------------------------- strings

/** A STEP string's characters: '' a quote, \\ a backslash, \X\hh, \X2\...\X0\, \X4\...\X0\ and \S\c decoded; \P.\ ignored. */
export function decodeStepString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "'" && raw[i + 1] === "'") { out += "'"; i++; continue; }
    if (ch !== '\\') { out += ch; continue; }
    const rest = raw.slice(i);
    let m: RegExpExecArray | null;
    if (rest.startsWith('\\\\')) { out += '\\'; i += 1; continue; }
    if ((m = /^\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\/.exec(rest)) !== null) {
      for (let k = 0; k < m[1]!.length; k += 4) out += String.fromCharCode(parseInt(m[1]!.slice(k, k + 4), 16));
      i += m[0].length - 1;
      continue;
    }
    if ((m = /^\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/.exec(rest)) !== null) {
      for (let k = 0; k < m[1]!.length; k += 8) out += String.fromCodePoint(parseInt(m[1]!.slice(k, k + 8), 16));
      i += m[0].length - 1;
      continue;
    }
    if ((m = /^\\X\\([0-9A-Fa-f]{2})/.exec(rest)) !== null) { out += String.fromCharCode(parseInt(m[1]!, 16)); i += 4; continue; }
    if ((m = /^\\S\\(.)/s.exec(rest)) !== null) { out += String.fromCharCode(m[1]!.charCodeAt(0) + 128); i += 3; continue; }
    if ((m = /^\\P[A-I]\\/.exec(rest)) !== null) { i += 3; continue; }
    out += ch;
  }
  return out;
}

/** A string as STEP writes it: quoted, a quote doubled, a backslash doubled, anything past ASCII as \X2\...\X0\ (or \X4\). */
export function stepString(s: string): string {
  let out = "'";
  let wide = '';
  const flush = () => { if (wide !== '') { out += `\\X2\\${wide}\\X0\\`; wide = ''; } };
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === "'" ? "''" : ch === '\\' ? '\\\\' : ch;
    } else if (code > 0xffff) {
      flush();
      out += `\\X4\\${code.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`;
    } else if (code >= 0x20) {
      wide += code.toString(16).toUpperCase().padStart(4, '0');
    }
  }
  flush();
  return `${out}'`;
}

/** A real as STEP writes it: always with its point (1. , 0.25, 1.E-07). */
export function stepReal(n: number): string {
  if (!Number.isFinite(n)) return '0.';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return `${n}.`;
  const s = String(Number(n.toPrecision(15)));
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(s);
  if (m === null) return s;
  const [, sign, whole, fraction, exponent] = m;
  return `${sign}${whole}.${fraction ?? ''}${exponent === undefined ? '' : `E${Number(exponent) < 0 ? '-' : ''}${String(Math.abs(Number(exponent))).padStart(2, '0')}`}`;
}

// ----------------------------------------------------------------------------- parameters

class Scanner {
  i = 0;
  readonly s: string;
  constructor(s: string) { this.s = s; }
  skip(): void {
    for (;;) {
      const c = this.s.charCodeAt(this.i);
      if (c === 32 || c === 9 || c === 10 || c === 13) { this.i++; continue; }
      if (c === 47 && this.s.charCodeAt(this.i + 1) === 42) {
        const end = this.s.indexOf('*/', this.i + 2);
        this.i = end < 0 ? this.s.length : end + 2;
        continue;
      }
      return;
    }
  }
  fail(what: string): never {
    throw new StepError(`${what} at character ${this.i}`);
  }
  value(): StepValue {
    this.skip();
    const s = this.s;
    const c = s[this.i];
    if (c === '$') { this.i++; return null; }
    if (c === '*') { this.i++; return DERIVED; }
    if (c === '#') {
      const m = /^#(\d+)/.exec(s.slice(this.i, this.i + 24));
      if (m === null) this.fail('a reference with no number');
      this.i += m[0].length;
      return new Ref(Number(m[1]));
    }
    if (c === "'") {
      let j = this.i + 1;
      for (;;) {
        const q = s.indexOf("'", j);
        if (q < 0) this.fail('a string with no end');
        if (s[q + 1] === "'") { j = q + 2; continue; }
        const raw = s.slice(this.i + 1, q);
        this.i = q + 1;
        return decodeStepString(raw);
      }
    }
    if (c === '"') {
      const q = s.indexOf('"', this.i + 1);
      if (q < 0) this.fail('binary with no end');
      const hex = s.slice(this.i + 1, q);
      this.i = q + 1;
      return new Binary(hex);
    }
    if (c === '.') {
      const q = s.indexOf('.', this.i + 1);
      if (q < 0) this.fail('an enumeration with no end');
      const value = s.slice(this.i + 1, q);
      this.i = q + 1;
      return new Enum(value);
    }
    if (c === '(') {
      this.i++;
      return this.list();
    }
    const number = /^[+-]?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?/.exec(s.slice(this.i, this.i + 64));
    if (number !== null && number[0] !== '') {
      this.i += number[0].length;
      return Number(number[0].endsWith('.') ? number[0].slice(0, -1) : number[0]);
    }
    const keyword = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(this.i, this.i + 128));
    if (keyword !== null) {
      this.i += keyword[0].length;
      this.skip();
      if (s[this.i] !== '(') this.fail(`a typed value ${keyword[0]} with no parameter`);
      this.i++;
      const inner = this.list();
      return new Typed(keyword[0].toUpperCase(), inner.length === 1 ? inner[0]! : inner);
    }
    return this.fail('a value Silo cannot read');
  }
  /** The values up to the closing parenthesis, which it consumes. */
  list(): StepValue[] {
    const out: StepValue[] = [];
    this.skip();
    if (this.s[this.i] === ')') { this.i++; return out; }
    for (;;) {
      out.push(this.value());
      this.skip();
      const c = this.s[this.i];
      if (c === ',') { this.i++; continue; }
      if (c === ')') { this.i++; return out; }
      this.fail('a list that does not close');
    }
  }
}

// ----------------------------------------------------------------------------- the file

export interface StepFile {
  header: StepHeader;
  /** Every instance id, in the file's order. */
  ids: number[];
  /** An instance's type, without parsing it. */
  typeOf(id: number): string | undefined;
  /** An instance, parsed the first time it is asked for. */
  get(id: number): StepInstance | undefined;
  /** The ids of instances of a type (upper case), in the file's order. */
  ofType(type: string): number[];
  /** The text of an instance as the file has it (for writing it back unchanged). */
  text(id: number): string | undefined;
  /** The highest instance id. */
  maxId: number;
}

/** Splits a STEP file into its header and instances. */
export function readStep(source: string): StepFile {
  const text = source.replace(/^﻿/, '');
  if (!/^\s*ISO-10303-21\s*;/.test(text)) throw new StepError('not a STEP file: it does not begin ISO-10303-21;');
  const headerAt = text.search(/\bHEADER\s*;/);
  const dataAt = text.search(/\bDATA\b[^;]*;/);
  if (headerAt < 0 || dataAt < 0) throw new StepError('not a STEP file: it has no header or no data section');
  const header = readHeader(text.slice(headerAt, dataAt));
  const spans = new Map<number, { type: string; start: number; end: number }>();
  const byType = new Map<string, number[]>();
  const ids: number[] = [];
  let maxId = 0;
  let i = text.indexOf(';', dataAt) + 1;
  const n = text.length;
  while (i < n) {
    // To the next instance: skip blanks and comments.
    let c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue; }
    if (c === 47 && text.charCodeAt(i + 1) === 42) { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c !== 35) {
      if (text.startsWith('ENDSEC', i)) break;
      throw new StepError(`an instance expected at character ${i}`);
    }
    const eq = text.indexOf('=', i);
    const id = Number(text.slice(i + 1, eq).trim());
    if (!Number.isInteger(id)) throw new StepError(`an instance with no number at character ${i}`);
    let j = eq + 1;
    while (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 9 || text.charCodeAt(j) === 10 || text.charCodeAt(j) === 13) j++;
    const typeStart = j;
    let type: string;
    if (text[j] === '(') type = 'COMPLEX';
    else {
      while (j < n && /[A-Za-z0-9_]/.test(text[j]!)) j++;
      type = text.slice(typeStart, j).toUpperCase();
    }
    // To the instance's end: a semicolon outside strings, binary and comments.
    let k = j;
    for (; k < n; k++) {
      c = text.charCodeAt(k);
      if (c === 39) {
        for (k++; k < n; k++) {
          if (text.charCodeAt(k) === 39) { if (text.charCodeAt(k + 1) === 39) { k++; continue; } break; }
        }
      } else if (c === 34) {
        k = text.indexOf('"', k + 1);
        if (k < 0) k = n;
      } else if (c === 47 && text.charCodeAt(k + 1) === 42) {
        const e = text.indexOf('*/', k + 2);
        k = e < 0 ? n : e + 1;
      } else if (c === 59) break;
    }
    if (k >= n) throw new StepError(`instance #${id} has no end`);
    spans.set(id, { type, start: typeStart, end: k });
    ids.push(id);
    const list = byType.get(type);
    if (list === undefined) byType.set(type, [id]); else list.push(id);
    if (id > maxId) maxId = id;
    i = k + 1;
  }
  const cache = new Map<number, StepInstance>();
  return {
    header, ids, maxId,
    typeOf: (id) => spans.get(id)?.type,
    ofType: (type) => byType.get(type.toUpperCase()) ?? [],
    text: (id) => { const s = spans.get(id); return s === undefined ? undefined : text.slice(s.start, s.end); },
    get(id) {
      const hit = cache.get(id);
      if (hit !== undefined) return hit;
      const span = spans.get(id);
      if (span === undefined) return undefined;
      const scanner = new Scanner(text.slice(span.start, span.end));
      let instance: StepInstance;
      try {
        if (span.type === 'COMPLEX') {
          scanner.i = 1;
          const parts: { type: string; args: StepValue[] }[] = [];
          for (;;) {
            scanner.skip();
            if (scanner.s[scanner.i] === ')') break;
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(scanner.s.slice(scanner.i, scanner.i + 128));
            if (m === null) return scanner.fail('a part of a complex instance');
            scanner.i += m[0].length;
            scanner.skip();
            scanner.i++;
            parts.push({ type: m[0].toUpperCase(), args: scanner.list() });
          }
          instance = { id, type: 'COMPLEX', args: [], parts };
        } else {
          scanner.i = span.type.length;
          scanner.skip();
          if (scanner.s[scanner.i] !== '(') scanner.fail(`instance #${id} has no parameters`);
          scanner.i++;
          instance = { id, type: span.type, args: scanner.list() };
        }
      } catch (error) {
        if (error instanceof StepError) throw new StepError(`instance #${id}: ${error.message}`);
        throw error;
      }
      cache.set(id, instance);
      return instance;
    },
  };
}

function readHeader(section: string): StepHeader {
  const entity = (name: string): StepValue[] => {
    const at = section.search(new RegExp(`\\b${name}\\s*\\(`));
    if (at < 0) return [];
    const scanner = new Scanner(section);
    scanner.i = section.indexOf('(', at) + 1;
    try {
      return scanner.list();
    } catch {
      return [];
    }
  };
  const strings = (v: StepValue | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);
  const description = entity('FILE_DESCRIPTION');
  const name = entity('FILE_NAME');
  const schema = entity('FILE_SCHEMA');
  return {
    description: strings(description[0]), name: typeof name[0] === 'string' ? name[0] : '', timeStamp: typeof name[1] === 'string' ? name[1] : '',
    originatingSystem: typeof name[5] === 'string' ? name[5] : '', schemas: strings(schema[0]).map((s) => s.toUpperCase()),
  };
}

// ----------------------------------------------------------------------------- reading values

export const ref = (v: StepValue | undefined): number | undefined => (v instanceof Ref ? v.id : undefined);
export const refs = (v: StepValue | undefined): number[] => (Array.isArray(v) ? v.flatMap((x) => (x instanceof Ref ? [x.id] : [])) : []);
export const str = (v: StepValue | undefined): string | undefined => (typeof v === 'string' ? v : v instanceof Typed && typeof v.value === 'string' ? v.value : undefined);
export const num = (v: StepValue | undefined): number | undefined => (typeof v === 'number' ? v : v instanceof Typed && typeof v.value === 'number' ? v.value : undefined);
export const nums = (v: StepValue | undefined): number[] => (Array.isArray(v) ? v.flatMap((x) => { const n = num(x); return n === undefined ? [] : [n]; }) : []);
export const enumOf = (v: StepValue | undefined): string | undefined => (v instanceof Enum ? v.value : undefined);

/** A typed or plain value as JSON holds it: a boolean from .T./.F., a number, a string; null where unset or unknown (.U.). */
export function plainValue(v: StepValue | undefined): string | number | boolean | null {
  if (v === undefined || v === null || v === DERIVED) return null;
  if (v instanceof Typed) return plainValue(v.value);
  if (v instanceof Enum) return v.value === 'T' ? true : v.value === 'F' ? false : v.value === 'U' ? null : v.value;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(plainValue).filter((x) => x !== null).join(', ') || null;
  return null;
}
