// D327, limit 8: a browser connector written from a system's own pages, for a system with no API,
// database or file. Silo sees the pages through the organisation's Silo Agent (their outlines:
// connect-runtime outlineBrowserPages) and writes from their structure, with no model: the login
// form is the form with a password field; the lists are the tables on the pages its menus lead to;
// each table's records are an object, its fields named from its headers and typed from the shapes
// of a few of its cells (read here, never kept or sent anywhere); its identifier the column that
// names each row once. The person confirms the objects as for any connector Silo writes, then
// tests and reads it as any other.

import type { BrowserStep } from '../../contracts/connect/browserSteps.contract.ts';
import type { PageOutline } from '../../contracts/connect-runtime/browserOutline.contract.ts';
import { displayValue } from '../../utils/displayValue.util.ts';

type Outline = PageOutline & { frame?: string[] };
export type OutlinedPage = PageOutline & { frameOutlines: (PageOutline & { frame: string[] })[] };

const USER = /user|login|logon|e-?mail|account|name|id/i;
const OTP = /otp|one.?time|code|token|2fa|mfa|verif|authenticat|passcode/i;
const LEAVE = /log ?out|sign ?out|log ?off|exit|help|print|about|contact|settings|preferences|password|profile/i;
const IDENTIFIER = /^(#|id|no\.?|num(ber)?|ref(erence)?|code|key)$|\b(id|no|number|ref|reference|code)\b/i;

/** A name for a field or an object: lower case, words joined by _. */
export function snakeOf(text: string, fallback: string): string {
  const s = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  if (s === '') return fallback;
  return /^[0-9]/.test(s) ? `f_${s}` : s;
}

/**
 * A page's path as a step writes it: under the connection's address (its base path taken off), or
 * where the page lies outside that path, its whole address on the same origin.
 */
export function stepPath(baseUrl: string, path: string): string {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/$/, '');
  if (prefix === '') return path;
  if (path === prefix) return '/';
  if (path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`)) return path.slice(prefix.length).replace(/^\?/, '/?');
  return base.origin + path;
}

/** Every outline of a page: its own and its frames' (with the chain of frames each is in). */
function outlinesOf(page: OutlinedPage): Outline[] {
  return [page, ...page.frameOutlines];
}

/** The sign-in, from the page whose form has a password field: its steps, and whether it asks for a one-time code. */
export function signInFrom(pages: readonly OutlinedPage[], baseUrl: string): { steps: BrowserStep[]; otp: boolean } | undefined {
  for (const page of pages) {
    for (const outline of outlinesOf(page)) {
      for (const form of outline.forms) {
        const password = form.fields.find((f) => f.type === 'password' && f.visible);
        if (password === undefined) continue;
        const at = form.fields.indexOf(password);
        // The user's name: the field named as one before the password, else the nearest typed one before it.
        const before = [...form.fields.slice(0, at)].reverse().filter((f) => f.visible && ['text', 'email', 'tel', 'input', ''].includes(f.type));
        const user = before.find((f) => USER.test(f.name) || USER.test(f.label)) ?? before[0];
        const otp = form.fields.find((f) => f !== password && f !== user && f.visible && f.type !== 'checkbox' && (OTP.test(f.name) || OTP.test(f.label)));
        const frame = outline.frame === undefined ? {} : { frame: outline.frame };
        const steps: BrowserStep[] = [{ do: 'goto', url: stepPath(baseUrl, page.path) }];
        if (user !== undefined) steps.push({ do: 'fill', selector: user.selector, login: 'username', ...frame });
        steps.push({ do: 'fill', selector: password.selector, login: 'password', ...frame });
        if (otp !== undefined) steps.push({ do: 'fill', selector: otp.selector, login: 'otp', ...frame });
        const submit = form.submits[0];
        if (submit !== undefined) steps.push({ do: 'click', selector: submit.selector, ...frame });
        else steps.push({ do: 'press', key: 'Enter', ...frame });
        // Signed in: the password field has gone.
        steps.push({ do: 'expect', selector: password.selector, gone: true, timeoutMs: 15_000, ...frame });
        return { steps, otp: otp !== undefined };
      }
    }
  }
  return undefined;
}

/** The pages a signed-in page's menus lead to: its own origin's, not away (signing out, help, settings), at most max. */
export function candidatePages(pages: readonly OutlinedPage[], baseUrl: string, max = 25): { path: string; text: string }[] {
  const seen = new Set<string>();
  const out: { path: string; text: string }[] = [];
  for (const page of pages) {
    seen.add(page.path);
    for (const outline of outlinesOf(page)) {
      for (const link of outline.links) {
        if (!link.href.startsWith('/') || link.href.startsWith('//') || LEAVE.test(link.text) || LEAVE.test(link.href) || seen.has(link.href)) continue;
        seen.add(link.href);
        out.push({ path: stepPath(baseUrl, link.href), text: link.text });
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}

const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ T,]+\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]m)?)?$/i;

/** A column's type, from a few of its cells as the page shows them: the type every one reads as, and the format that reads them. */
export function shapeOf(cells: readonly string[]): { type: 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'date-time'; format?: 'dmy' | 'mdy' | 'decimal_comma' } {
  const values = cells.map((c) => c.trim()).filter((c) => c !== '');
  if (values.length === 0) return { type: 'string' };
  // Whether a cell reads as the type: a figure, a yes or no, or a date as ISO 8601 gives it.
  const reads = (v: string, type: string, format?: string) => {
    const r = displayValue(v, type, format);
    if (type === 'date') return typeof r === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r);
    if (type === 'date-time') return typeof r === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(r);
    return typeof r === (type === 'boolean' ? 'boolean' : 'number');
  };
  const all = (type: string, format?: string) => values.every((v) => reads(v, type, format));
  if (all('integer') && values.every((v) => Number.isInteger(displayValue(v, 'integer')))) return { type: 'integer' };
  if (all('number')) return { type: 'number' };
  if (all('number', 'decimal_comma')) return { type: 'number', format: 'decimal_comma' };
  // Day first or month first: which the cells show (a part over 12), day first where none does.
  const parts = values.map((v) => DMY.exec(v)).filter((m) => m !== null);
  const format: 'dmy' | 'mdy' = parts.some((m) => Number(m![2]) > 12) && !parts.some((m) => Number(m![1]) > 12) ? 'mdy' : 'dmy';
  if (all('date', format)) return parts.length > 0 ? { type: 'date', format } : { type: 'date' };
  if (all('date-time', format)) return parts.length > 0 ? { type: 'date-time', format } : { type: 'date-time' };
  if (all('boolean') && !values.every((v) => /^[01]$/.test(v))) return { type: 'boolean' };
  return { type: 'string' };
}

export interface WrittenObject {
  name: string;
  identifier: string[];
  fields: { name: string; type: string; path: string; format?: string }[];
  source: { kind: 'browser'; steps: BrowserStep[] };
}

/** The objects the pages' tables hold, each table once (by its headers). */
export function objectsFrom(pages: readonly (OutlinedPage & { linkText?: string })[], baseUrl: string): { objects: WrittenObject[]; notes: string[] } {
  const objects: WrittenObject[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const names = new Set<string>();
  for (const page of pages) {
    for (const outline of outlinesOf(page)) {
      outline.tables.forEach((table, t) => {
        const named = table.headers.map((h, i) => ({ header: h, i })).filter((c) => c.header !== '');
        if (named.length < 2 || table.rows === 0) return;
        const key = named.map((c) => c.header.toLowerCase()).join('|');
        if (seen.has(key)) return;
        seen.add(key);
        const base = snakeOf(page.linkText || page.headings[0] || page.title || page.path.split('/').filter(Boolean).pop() || 'records', 'records');
        let name = outline.tables.length > 1 ? `${base}_${t + 1}` : base;
        for (let k = 2; names.has(name); k++) name = `${base}_${k}`;
        names.add(name);
        const fieldNames = new Set<string>();
        const duplicated = new Set(named.filter((c, _, all) => all.filter((x) => x.header.toLowerCase() === c.header.toLowerCase()).length > 1).map((c) => c.header.toLowerCase()));
        const columns = named.map((c) => {
          let field = snakeOf(c.header, `column_${c.i + 1}`);
          for (let k = 2; fieldNames.has(field); k++) field = `${snakeOf(c.header, 'column')}_${k}`;
          fieldNames.add(field);
          const shape = shapeOf(table.sample.map((row) => row[c.i] ?? ''));
          return { field, column: duplicated.has(c.header.toLowerCase()) ? `#${c.i + 1}` : c.header, shape, i: c.i };
        });
        // The identifier: a column named as one whose cells are each different, else the first whose are, else the first.
        const distinct = (i: number) => {
          const v = table.sample.map((row) => (row[i] ?? '').trim());
          return v.length > 0 && v.every((x) => x !== '') && new Set(v).size === v.length;
        };
        const id = columns.find((c) => IDENTIFIER.test(table.headers[c.i]!) && distinct(c.i)) ?? columns.find((c) => distinct(c.i)) ?? columns[0]!;
        if (!distinct(id.i)) notes.push(`${name}: no column names each row once; ${id.field} is taken as its identifier`);
        const frame = outline.frame === undefined ? {} : { frame: outline.frame };
        const steps: BrowserStep[] = [
          { do: 'goto', url: stepPath(baseUrl, page.path) },
          {
            do: 'table', selector: table.selector, ...frame,
            columns: Object.fromEntries(columns.map((c) => [c.field, { column: c.column }])),
            ...(table.next === null ? {} : { next: { selector: table.next.selector } }),
          },
        ];
        objects.push({
          name, identifier: [id.field],
          fields: columns.map((c) => ({ name: c.field, type: c.shape.type, path: c.field, ...(c.shape.format === undefined ? {} : { format: c.shape.format }) })),
          source: { kind: 'browser', steps },
        });
      });
    }
  }
  return { objects, notes };
}

export const LOGIN_FIELDS = [
  { name: 'username', kind: 'public', label: 'User name', role: 'username' },
  { name: 'password', kind: 'secret', label: 'Password', role: 'password' },
  { name: 'otp', kind: 'secret', label: 'Authenticator secret (if its sign-in asks for a code)', role: 'otp_secret' },
] as const;

/** The manifest a pages build is drafted as, before its pages are seen: its address, through the agent, a login to set. */
export function pagesStub(identity: { name: string; provider: string; version: string }, baseUrl: string): Record<string, unknown> {
  return {
    schemaVersion: '1', identity, transport: { viaAgent: true, baseUrl }, protocol: { kind: 'browser', signIn: [] }, params: [],
    auth: { strategy: 'username_password', fields: LOGIN_FIELDS },
    objects: [{
      name: 'page', identifier: ['title'], fields: [{ name: 'title', type: 'string' }],
      source: { kind: 'browser', steps: [{ do: 'goto', url: '/' }, { do: 'read', selector: 'title', field: 'title' }] },
    }],
  };
}

/** The connector written from the pages: its sign-in (or none) and its objects. */
export function manifestFrom(identity: { name: string; provider: string; version: string }, baseUrl: string,
  signIn: { steps: BrowserStep[]; otp: boolean } | undefined, objects: readonly WrittenObject[]): Record<string, unknown> {
  return {
    schemaVersion: '1', identity, transport: { viaAgent: true, baseUrl }, protocol: { kind: 'browser', signIn: signIn?.steps ?? [] }, params: [],
    auth: signIn === undefined ? { strategy: 'none', fields: [] }
      : { strategy: 'username_password', fields: LOGIN_FIELDS.filter((f) => f.role !== 'otp_secret' || signIn.otp) },
    objects: objects.map((o) => ({ ...o, pushdown: { filters: [], sort: [] } })),
  };
}
