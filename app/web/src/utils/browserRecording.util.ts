// D327: a session recorded in Chrome's own Recorder panel (DevTools, Recorder, export as JSON),
// turned into a browser connection's steps, here in the person's own browser: the recording never
// leaves it. What was typed into a field the login fills is replaced by the login's username or
// password and dropped; anything else typed is kept as the step's value, for the person to see.
//
// The Recorder's steps map to Silo's: navigate to goto (a path under the connection's address
// where it is one), change to fill, click to click (dropped where a fill of the same field follows),
// Enter and the other keys Silo knows to press, waitForElement to wait. A step's selector is the
// first plain CSS one the Recorder offers; one with only ARIA, XPath or text selectors is kept
// with what it can, and said. Viewports, scrolls, hovers and scripts are left out, and said.

export type RecordedLogin = 'username' | 'password';

export interface ConvertedStep {
  do: 'goto' | 'fill' | 'click' | 'press' | 'wait';
  url?: string;
  selector?: string;
  text?: string;
  value?: string;
  login?: RecordedLogin;
  key?: string;
  gone?: boolean;
}

export interface ConvertedRecording {
  title: string;
  steps: ConvertedStep[];
  /** Fills that look like the login's (by their field), which the person confirms. */
  guessed: { index: number; as: RecordedLogin }[];
  /** What the recording held that Silo's steps do not take, in plain words. */
  notes: string[];
}

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const PREFIXED = /^(aria|xpath|pierce|text)\//;
const CLICKABLE = 'a, button, [role="button"], [role="link"], input[type="submit"], input[type="button"], label';
const PASSWORD = /pass(word)?|passwd|pwd|\bpin\b|secret/i;
const USERNAME = /user|login|e-?mail|account|logon/i;

interface RecorderStep {
  type?: unknown;
  url?: unknown;
  selectors?: unknown;
  value?: unknown;
  key?: unknown;
  visible?: unknown;
  frame?: unknown;
}

/** The step's selector: the first plain CSS one; else a text one, as clickable elements with that text. */
function selectorOf(step: RecorderStep): { selector?: string; text?: string; all: string[] } {
  const all: string[] = [];
  if (Array.isArray(step.selectors)) {
    for (const s of step.selectors) {
      const chain = Array.isArray(s) ? s : [s];
      if (chain.length === 1 && typeof chain[0] === 'string') all.push(chain[0]);
    }
  }
  const css = all.find((s) => !PREFIXED.test(s));
  if (css !== undefined) return { selector: css, all };
  const text = all.find((s) => s.startsWith('text/'));
  if (text !== undefined) return { selector: CLICKABLE, text: text.slice(5), all };
  return { all };
}

/** A navigation's URL: a path under the connection's address where it is one, as the manifest writes it. */
function urlOf(raw: string, baseUrl: string | undefined): string {
  if (baseUrl === undefined) return raw;
  try {
    const url = new URL(raw);
    const base = new URL(baseUrl);
    const prefix = base.pathname.replace(/\/$/, '');
    if (url.origin === base.origin && (prefix === '' || url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) {
      return (url.pathname.slice(prefix.length) || '/') + url.search;
    }
  } catch {
    return raw;
  }
  return raw;
}

/** The recording, as Silo's steps. Throws where the file is not a Recorder export. */
export function convertRecording(json: unknown, baseUrl?: string): ConvertedRecording {
  if (json === null || typeof json !== 'object' || !Array.isArray((json as { steps?: unknown }).steps)) {
    throw new Error('This is not a recording from Chrome\'s Recorder: export it there as JSON.');
  }
  const recorded = (json as { steps: RecorderStep[]; title?: unknown });
  const steps: ConvertedStep[] = [];
  const guessed: ConvertedRecording['guessed'] = [];
  const notes: string[] = [];
  const left = new Map<string, number>();
  const leave = (what: string) => left.set(what, (left.get(what) ?? 0) + 1);
  let unselectable = 0;
  let framed = 0;
  recorded.steps.forEach((step, i) => {
    const type = typeof step.type === 'string' ? step.type : '';
    if (Array.isArray(step.frame) && step.frame.length > 0) framed += 1;
    switch (type) {
      case 'navigate':
        if (typeof step.url === 'string') steps.push({ do: 'goto', url: urlOf(step.url, baseUrl) });
        return;
      case 'click':
      case 'doubleClick': {
        // A click into a field the next step types into: the fill finds and focuses it itself.
        const next = recorded.steps[i + 1];
        const target = selectorOf(step);
        if (next?.type === 'change' && JSON.stringify(next.selectors) === JSON.stringify(step.selectors)) return;
        if (target.selector === undefined) {
          unselectable += 1;
          return;
        }
        steps.push({ do: 'click', selector: target.selector, ...(target.text === undefined ? {} : { text: target.text }) });
        return;
      }
      case 'change': {
        const target = selectorOf(step);
        if (target.selector === undefined) {
          unselectable += 1;
          return;
        }
        const named = target.all.join(' ');
        const as: RecordedLogin | undefined = PASSWORD.test(named) ? 'password' : USERNAME.test(named) ? 'username' : undefined;
        if (as !== undefined) {
          // The login: never kept, whatever was typed.
          guessed.push({ index: steps.length, as });
          steps.push({ do: 'fill', selector: target.selector, login: as });
        } else {
          steps.push({ do: 'fill', selector: target.selector, value: typeof step.value === 'string' ? step.value : '' });
        }
        return;
      }
      case 'keyDown': {
        const key = step.key === ' ' ? 'Space' : typeof step.key === 'string' ? step.key : '';
        if (KEYS.has(key) || key === 'Space') steps.push({ do: 'press', key });
        return;
      }
      case 'keyUp':
        return;
      case 'waitForElement': {
        const target = selectorOf(step);
        if (target.selector === undefined) {
          unselectable += 1;
          return;
        }
        steps.push({ do: 'wait', selector: target.selector, ...(step.visible === false ? { gone: true } : {}) });
        return;
      }
      case 'setViewport':
        return;
      case 'scroll':
        leave('scrolls (a step scrolls its element into view itself)');
        return;
      case 'hover':
        leave('hovers');
        return;
      case 'waitForExpression':
      case 'customStep':
        leave('scripts');
        return;
      case 'close':
        return;
      default:
        leave(type === '' ? 'steps of no kind' : `${type} steps`);
    }
  });
  for (const [what, n] of left) notes.push(`Left out ${n} ${what}.`);
  if (unselectable > 0) notes.push(`Left out ${unselectable} step${unselectable === 1 ? '' : 's'} the Recorder found only by ARIA or XPath: add ${unselectable === 1 ? 'it' : 'them'} with a CSS selector.`);
  if (framed > 0) notes.push(`${framed} step${framed === 1 ? ' is' : 's are'} inside a frame: give ${framed === 1 ? 'it' : 'each'} its frame's selector (frame).`);
  return { title: typeof recorded.title === 'string' ? recorded.title.slice(0, 200) : 'Recording', steps, guessed, notes };
}

// ----------------------------------------------------------------------------- into a manifest

type Doc = Record<string, unknown>;
type Purpose = 'sign_in' | 'read';

/** A column's header as a field's name: lower case, words joined by _. */
export function fieldNameOf(header: string): string {
  const name = header.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return name === '' ? 'field' : /^[0-9]/.test(name) ? `f_${name}` : name;
}

const LOGIN_FIELDS = [
  { name: 'username', kind: 'public', label: 'User name', role: 'username' },
  { name: 'password', kind: 'secret', label: 'Password', role: 'password' },
];

/** The manifest with the recording put in: a browser connector's, reached through the Silo Agent. */
export function withRecording(doc: Doc | undefined, input: {
  baseUrl: string; steps: Record<string, unknown>[]; purpose: Purpose; object: string; table: string; columns: { field: string; header: string }[];
}): Doc {
  const current = doc ?? {};
  const browser = (current['protocol'] as { kind?: unknown } | undefined)?.kind === 'browser';
  const protocol: Doc = browser ? { ...(current['protocol'] as Doc) } : { kind: 'browser', signIn: [] };
  const transport = browser ? (current['transport'] as Doc) : { viaAgent: true, baseUrl: input.baseUrl };
  const login = input.steps.some((s) => s['login'] !== undefined);
  const auth = (current['auth'] as { strategy?: unknown } | undefined)?.strategy === 'username_password' || !login
    ? (current['auth'] ?? { strategy: 'none', fields: [] })
    : { strategy: 'username_password', fields: LOGIN_FIELDS };
  let objects = browser && Array.isArray(current['objects']) ? [...(current['objects'] as Doc[])] : [];
  if (input.purpose === 'sign_in') {
    protocol['signIn'] = input.steps;
  } else {
    const table = { do: 'table', selector: input.table, columns: Object.fromEntries(input.columns.map((c) => [c.field, { column: c.header }])) };
    const at = objects.findIndex((o) => o['name'] === input.object);
    const existing = at < 0 ? undefined : objects[at]!;
    const fields = existing !== undefined && Array.isArray(existing['fields']) ? existing['fields'] as Doc[]
      : input.columns.map((c) => ({ name: c.field, type: 'string' }));
    const object: Doc = {
      ...(existing ?? { name: input.object, identifier: [input.columns[0]?.field ?? 'id'] }),
      fields, source: { kind: 'browser', steps: [...input.steps, table] }, pushdown: { filters: [], sort: [] },
    };
    objects = at < 0 ? [...objects, object] : objects.map((o, i) => (i === at ? object : o));
  }
  return {
    schemaVersion: '1',
    ...current,
    transport, protocol, auth, objects,
    ...(Array.isArray(current['params']) ? {} : { params: [] }),
  };
}

