// D327, screen scraping: a browser connection's steps, as its manifest keeps them. For a system
// with no API, database or file to read or write, the Silo Agent runs a recorded browser session
// in the browser its host's owner installed (agent/internal/browser): the connection's sign-in
// steps, then an object's steps, which read its records from a page's table, its repeated
// elements, or single values; a write's steps fill and submit the system's own forms.
//
// A step's selector is CSS; text narrows it to elements whose text contains it; frame names a
// same-origin frame it is in. Values may carry placeholders the cell fills before the steps leave
// it: {params.x} (a connection parameter), and where their place allows {identifier} (the record's)
// and {values.x} (a field's new value, or a custom action's input). In a goto URL each is encoded
// as one part of the URL. The login is never a placeholder: a fill step names the login's username
// or password, which only the agent opens.

import { z } from 'zod';

/** The keys a press step may press. */
export const BROWSER_KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'PageUp', 'PageDown', 'Home', 'End', 'Space'] as const;

/** Why the agent says a step failed (agent/internal/browser/steps.go). */
export const BROWSER_STEP_REASONS = ['not_found', 'not_visible', 'disabled', 'covered', 'not_editable', 'option_missing', 'not_checked',
  'column_missing', 'selector', 'expectation', 'navigation', 'http_status', 'blocked', 'read_only', 'login', 'page_unchanged', 'too_large',
  'crashed', 'timeout', 'not_a_frame', 'no_window', 'window_gone', 'no_download'] as const;
export type BrowserStepReason = (typeof BROWSER_STEP_REASONS)[number];

/** Why a session could not run at all: the agent's host has no browser, or it would not start. */
export const BROWSER_UNAVAILABLE = ['no_browser', 'browser_failed'] as const;

const fieldName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, 'a field name: letters, digits and _');
const selector = z.string().trim().min(1).max(1_000);
const attribute = z.string().regex(/^[A-Za-z_:][-A-Za-z0-9_:.]{0,63}$/, 'an attribute name');
const timeoutMs = z.int().min(100).max(120_000).optional();
/** Text a step types, chooses or looks for, with placeholders. */
const template = z.string().max(65_536);
const narrowing = z.string().min(1).max(1_000);
/** The frames an element is in, outermost first: one selector, or a chain (a frameset's frames, a frame of another site's). */
const frame = z.union([selector, z.array(selector).min(1).max(5)]);
const at = { selector, frame: frame.optional(), text: narrowing.optional(), timeoutMs };
const next = z.strictObject({ selector, text: narrowing.optional(), maxPages: z.int().min(1).max(1_000).optional() });

export const browserStep = z.discriminatedUnion('do', [
  /** A page of the connection's: a path under its base URL, or a URL of one of its origins. */
  z.strictObject({ do: z.literal('goto'), url: z.string().min(1).max(8_192), timeoutMs }),
  /** login: the login's username, password, or (D327, limit 4) the one-time code its authenticator secret gives now. */
  z.strictObject({ do: z.literal('fill'), ...at, value: template.optional(), login: z.enum(['username', 'password', 'otp']).optional() }),
  z.strictObject({ do: z.literal('click'), ...at }),
  z.strictObject({ do: z.literal('select'), ...at, value: template.optional(), label: template.optional() }),
  z.strictObject({ do: z.literal('check'), ...at, checked: z.union([z.boolean(), template]) }),
  z.strictObject({ do: z.literal('press'), key: z.enum(BROWSER_KEYS), frame: frame.optional(), timeoutMs }),
  z.strictObject({ do: z.literal('wait'), selector: selector.optional(), frame: selector.optional(), text: narrowing.optional(), gone: z.boolean().optional(), timeoutMs }),
  /** It shows now (after waiting): a write's proof that it took, or the run fails. */
  z.strictObject({ do: z.literal('expect'), selector: selector.optional(), frame: selector.optional(), text: narrowing.optional(), gone: z.boolean().optional(), timeoutMs }),
  /** How the dialogs after it are answered (dismissed until a step says accept). */
  z.strictObject({ do: z.literal('dialog'), answer: z.enum(['accept', 'dismiss']) }),
  /** D327, limit 2: the newest window a page opened (waiting for it), or back to the first. A window that closes itself returns to the first. */
  z.strictObject({ do: z.literal('window'), which: z.enum(['newest', 'first']), timeoutMs }),
  /** D327, limit 3, a write's only: a file put in a file field, its content text or base64 ({values.x}), at most 2 MB. */
  z.strictObject({ do: z.literal('upload'), ...at, name: z.string().min(1).max(200), content: template.optional(), contentBase64: z.string().max(2_900_000).optional() }),
  /** D327, limit 3, a read's only: the file an export link or button gives, its records read from it as CSV or JSON Lines. */
  z.strictObject({
    do: z.literal('download'), ...at, format: z.enum(['csv', 'jsonl']), delimiter: z.enum([',', '\t', ';', '|']).default(','),
    maxBytes: z.int().min(1).max(200 * 1024 * 1024).optional(),
  }),
  /** An HTML table's rows: each field from the column its header names (or #n, the nth). */
  z.strictObject({
    do: z.literal('table'), ...at,
    columns: z.record(fieldName, z.strictObject({ column: z.string().min(1).max(1_000).regex(/^(?!#)|^#[1-9][0-9]{0,2}$/, '#1 to #999, or a header'), attribute: attribute.optional() })),
    headerRow: z.int().min(1).max(100).optional(), next: next.optional(),
  }),
  /** Repeated elements: each a record, its fields from elements within it (or the element itself). */
  z.strictObject({
    do: z.literal('list'), ...at,
    fields: z.record(fieldName, z.strictObject({ selector: selector.optional(), attribute: attribute.optional() })),
    next: next.optional(),
  }),
  /** One value, merged into every record (or the record, where the steps read no table or list). */
  z.strictObject({ do: z.literal('read'), ...at, field: fieldName, attribute: attribute.optional(), optional: z.boolean().optional() }),
]).superRefine((s, ctx) => {
  if (s.do === 'fill' && (s.value === undefined) === (s.login === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a fill types a value or the login\'s username or password' });
  }
  if (s.do === 'select' && (s.value === undefined) === (s.label === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a select chooses by value or by label' });
  }
  if (s.do === 'upload' && (s.content === undefined) === (s.contentBase64 === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['content'], message: 'an upload\'s content is text or base64' });
  }
  if ((s.do === 'wait' || s.do === 'expect') && s.selector === undefined && s.text === undefined) {
    ctx.addIssue({ code: 'custom', path: ['selector'], message: 'a wait or expect names an element or a text' });
  }
  if (s.do === 'table' && (Object.keys(s.columns).length === 0 || Object.keys(s.columns).length > 200)) {
    ctx.addIssue({ code: 'custom', path: ['columns'], message: 'a table names 1 to 200 columns' });
  }
  if (s.do === 'list' && (Object.keys(s.fields).length === 0 || Object.keys(s.fields).length > 200)) {
    ctx.addIssue({ code: 'custom', path: ['fields'], message: 'a list names 1 to 200 fields' });
  }
});
export type BrowserStep = z.infer<typeof browserStep>;

export const browserSteps = z.array(browserStep).max(200);

/** The steps that read records. */
export const EXTRACTING = ['table', 'list', 'read', 'download'] as const;

/** A browser object's source: the steps reading its records, and those reading one record by its {identifier}. */
export const browserSource = z.strictObject({
  kind: z.literal('browser'),
  steps: browserSteps.min(1),
  record: browserSteps.min(1).optional(),
});
export type BrowserSource = z.infer<typeof browserSource>;

/** An origin a session may reach besides the base URL's (an identity provider's, say): scheme://host[:port]. */
const origin = z.string().max(300).regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$|^https?:\/\/\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/, 'an http(s) origin: scheme://host[:port]');

export const browserProtocol = z.strictObject({
  kind: z.literal('browser'),
  /** Run at the start of every session, before an object's steps. They read no records. */
  signIn: browserSteps.default([]),
  origins: z.array(origin).max(9).default([]),
});

/** The filter operators a browser connection's steps can carry ({filter.<field>.<op>}). */
export const BROWSER_FILTER_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'starts_with'] as const;

export type BrowserScope = 'params' | 'values' | 'identifier' | 'filter' | 'sort';

/** The placeholders a step's value holds. */
export const BROWSER_PLACEHOLDER = /\{(params|values|identifier|filter|sort)(?:\.([A-Za-z_][A-Za-z0-9_]{0,62}(?:\.[a-z_]{2,12})?))?\}/g;

/**
 * A placeholder in a step's value: its scope and, for params and values, the name; for filter, the
 * field and operator ({filter.placed.gte}: name placed.gte), D327 limit 5; for sort, the field.
 */
export function browserPlaceholders(text: string): { scope: BrowserScope; name: string }[] {
  return [...text.matchAll(BROWSER_PLACEHOLDER)].map((m) => ({ scope: m[1] as BrowserScope, name: m[2] ?? '' }));
}

/** Every text of a step that may carry placeholders. */
export function stepTemplates(step: BrowserStep): string[] {
  const out: string[] = [];
  switch (step.do) {
    case 'goto':
      out.push(step.url);
      break;
    case 'fill':
    case 'select':
      if (step.value !== undefined) out.push(step.value);
      if (step.do === 'select' && step.label !== undefined) out.push(step.label);
      break;
    case 'check':
      if (typeof step.checked === 'string') out.push(step.checked);
      break;
    case 'upload':
      out.push(step.name);
      if (step.content !== undefined) out.push(step.content);
      if (step.contentBase64 !== undefined) out.push(step.contentBase64);
      break;
  }
  if ('text' in step && step.text !== undefined) out.push(step.text);
  return out;
}
