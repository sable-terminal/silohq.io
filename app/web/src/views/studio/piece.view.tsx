'use client';

// A custom piece in an app (8 Dec 2026; definition.contract.ts custom). Its code never runs here: the page reads the
// rows of its sources for the viewer (as every widget does), sends them to Studio, which runs the code in the sandbox,
// and shows the HTML it answers, cleaned, in a frame where no script runs (sandboxed without scripts, and the frame's
// own policy allows none and loads nothing). The page writes the cleaned HTML into the frame and listens for clicks:
// data-select picks one of the rows it was given into the piece's selection; data-action opens one of the piece's
// own Actions in Silo's form for one of those rows. Nothing it draws can write anything.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useData, useQuery } from '../../data/query.data.ts';
import { Unanswered } from './widgets.view.tsx';
import { useRows, useRuntime, type Of, type Rows } from './runtime.view.ts';
import styles from './studio.view.module.css';

type Drawn = Output<'renderAppPiece'>;
type Answered = Extract<Rows, { state: 'answer' }>;

// ----------------------------------------------------------------------------- cleaning

const HTML_TAGS = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'caption', 'colgroup', 'col', 'strong', 'em', 'b', 'i', 'u', 's', 'small', 'sub', 'sup', 'br', 'hr', 'section', 'article', 'header', 'footer',
  'aside', 'nav', 'main', 'figure', 'figcaption', 'details', 'summary', 'code', 'pre', 'kbd', 'mark', 'abbr', 'time', 'meter', 'progress', 'label',
  'button', 'blockquote', 'q', 'cite', 'wbr', 'img',
]);
const SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc', 'defs', 'lineargradient',
  'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'marker', 'symbol', 'use',
]);
const ATTRIBUTES = new Set([
  'class', 'id', 'title', 'role', 'lang', 'dir', 'tabindex', 'colspan', 'rowspan', 'scope', 'headers', 'abbr', 'datetime', 'value', 'min', 'max',
  'low', 'high', 'optimum', 'open', 'type', 'disabled', 'alt', 'width', 'height', 'style', 'viewbox', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy',
  'r', 'rx', 'ry', 'd', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'transform', 'text-anchor', 'dominant-baseline', 'alignment-baseline',
  'font-size', 'font-weight', 'font-family', 'letter-spacing', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform',
  'patternunits', 'markerwidth', 'markerheight', 'refx', 'refy', 'orient', 'preserveaspectratio', 'clip-path', 'mask', 'marker-start',
  'marker-mid', 'marker-end', 'dx', 'dy', 'rotate', 'textlength', 'pathlength', 'vector-effect', 'shape-rendering', 'paint-order', 'fx', 'fy',
  'spreadmethod', 'href',
]);
/** A url() is only one of the piece's own SVG references (#id) or an inline image (data:image). */
const OUTSIDE = /url\(\s*(?!['"]?(#|data:image\/))/i;

export function cleanCss(css: string): string {
  // No @import, no url() to anywhere, no old expression(): the frame's policy refuses them anyway.
  return css.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(?!['"]?(#|data:image\/))[^)]*\)/gi, 'none').replace(/expression\s*\(/gi, '(').slice(0, 64_000);
}

/** The piece's HTML with only drawing left: allowed elements and attributes, no script, link, form, frame or source. */
export function cleanHtml(html: string): DocumentFragment {
  const parsed = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  const out = document.createDocumentFragment();
  const copy = (node: Node, into: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      into.appendChild(document.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    if (!(svg ? SVG_TAGS.has(tag) : HTML_TAGS.has(tag))) {
      // An element not allowed goes with what it holds, but for wrappers whose text is the drawing's (a font, a center).
      if (['font', 'center'].includes(tag)) for (const child of [...el.childNodes]) copy(child, into);
      return;
    }
    const made = svg ? document.createElementNS('http://www.w3.org/2000/svg', el.localName) : document.createElement(tag);
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith('on')) continue;
      if (name === 'href' || name === 'xlink:href') {
        // Only <use> may point, and only into the piece itself.
        if (tag === 'use' && value.startsWith('#')) made.setAttribute('href', value);
        continue;
      }
      if (tag === 'img' && name === 'src') {
        if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) made.setAttribute('src', value);
        continue;
      }
      if (name.startsWith('data-') || name.startsWith('aria-') || ATTRIBUTES.has(name)) {
        if (OUTSIDE.test(value) || /javascript:/i.test(value)) continue;
        if (name === 'style') {
          made.setAttribute('style', cleanCss(value));
          continue;
        }
        made.setAttribute(attr.name, value);
      }
    }
    if (tag === 'button') made.setAttribute('type', 'button');
    for (const child of [...el.childNodes]) copy(child, made);
    into.appendChild(made);
  };
  for (const child of [...parsed.body.childNodes]) copy(child, out);
  return out;
}

// ----------------------------------------------------------------------------- what the piece is given

const TOKENS = ['--text', '--text-muted', '--bg', '--surface', '--surface-raised', '--border', '--accent', '--ok', '--warn', '--danger'];

/** Silo's look for the frame: its colours and fonts (from this origin), as the page has them now (light or dark). */
export function themeCss(): string {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string) => style.getPropertyValue(name).trim();
  const vars = [...TOKENS.map((t) => `${t}: ${value(t) || 'inherit'};`), `--font: ${value('--font-sans') || 'system-ui, sans-serif'};`, `--mono: ${value('--font-mono') || 'monospace'};`].join(' ');
  return `@font-face { font-family: "Inter"; font-weight: 100 900; font-display: swap; src: url("/fonts/InterVariable.woff2") format("woff2"); }
@font-face { font-family: "JetBrains Mono"; font-weight: 400; font-display: swap; src: url("/fonts/JetBrainsMono-Regular.woff2") format("woff2"); }
:root { ${vars} color-scheme: ${isDark() ? 'dark' : 'light'}; }
html, body { margin: 0; padding: 0; background: transparent; color: var(--text); font-family: var(--font); font-size: 13px; line-height: 1.4; }
[data-select], [data-action] { cursor: pointer; }
button { font: inherit; }`;
}

const isDark = (): boolean => {
  const set = document.documentElement.getAttribute('data-theme');
  return set === 'dark' || (set !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
};

/** A source's rows as the piece is given them: each value as the viewer may see it, a linked record's key as its name (D388). */
function rowsOf(rows: Answered) {
  const columns = rows.columns.slice(0, 30);
  return {
    columns: columns.map((c) => ({ name: c.apiName, label: c.displayName, type: c.dataType })),
    rows: rows.objects.slice(0, 5_000).map((o) => ({
      id: o.id,
      values: Object.fromEntries(columns.map((c) => {
        const withheld = o.disputed.includes(c.apiName) || o.masked.includes(c.apiName) || o.redacted.includes(c.apiName);
        const v = o.values[c.apiName];
        if (withheld || v === undefined || v === null) return [c.apiName, null];
        const title = (typeof v === 'string' || typeof v === 'number') ? c.references?.titles[String(v)] : undefined;
        return [c.apiName, title ?? v];
      })),
    })),
    total: rows.total,
  };
}

/**
 * ENG-843: what a piece is sent fits the request a Silo accepts (1 MB unless its operator allows more): where its sources'
 * rows are more, the largest is halved until they fit, each keeping its total, so the piece knows there are more than it
 * was given (as data.sources[<variable>].total says).
 */
const PIECE_ROWS_BYTES = 800_000;
function fitted<T extends { rows: unknown[] }>(sources: Record<string, T>): Record<string, T> {
  const out = Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, { ...v, rows: [...v.rows] }])) as Record<string, T>;
  const size = (v: T) => JSON.stringify(v.rows).length;
  for (let guard = 0; guard < 40 && Object.values(out).reduce((n, v) => n + size(v), 0) > PIECE_ROWS_BYTES; guard += 1) {
    const largest = Object.values(out).reduce((a, b) => (size(b) > size(a) ? b : a));
    if (largest.rows.length <= 1) break;
    largest.rows = largest.rows.slice(0, Math.floor(largest.rows.length / 2));
  }
  return out;
}

// ----------------------------------------------------------------------------- the piece

export function CustomPiece({ w }: { w: Of<'custom'> }) {
  // Hooks in a fixed order: at most four sources.
  const r = useRuntime();
  const refresh = r.refreshOf(w.id);
  const s0 = useRows(w.sources[0]?.variable ?? '', w.sources[0]?.properties ?? [], refresh, w.sources[0] === undefined);
  const s1 = useRows(w.sources[1]?.variable ?? '', w.sources[1]?.properties ?? [], refresh, w.sources[1] === undefined);
  const s2 = useRows(w.sources[2]?.variable ?? '', w.sources[2]?.properties ?? [], refresh, w.sources[2] === undefined);
  const s3 = useRows(w.sources[3]?.variable ?? '', w.sources[3]?.properties ?? [], refresh, w.sources[3] === undefined);
  const read = [s0, s1, s2, s3].slice(0, w.sources.length);
  const pending = read.find((x) => x.state !== 'answer');
  return pending !== undefined ? <Unanswered rows={pending as Exclude<Rows, { state: 'answer' }>} /> : <Drawing w={w} rows={read as Answered[]} />;
}

function Drawing({ w, rows }: { w: Of<'custom'>; rows: Answered[] }) {
  const r = useRuntime();
  const { api } = useData();
  const actionTypes = useQuery('listActionTypes', w.actions.length === 0 ? null : { query: { status: 'confirmed', limit: 500 } }, { staleMs: 300_000 });
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | undefined>();
  const [drawn, setDrawn] = useState<{ state: 'drawing' } | { state: 'drawn'; out: Drawn } | { state: 'error'; error: unknown }>({ state: 'drawing' });
  const [ready, setReady] = useState(false);

  const actions = useMemo(() => w.actions.map((id) => {
    const a = actionTypes.data?.actionTypes.find((x) => x.id === id);
    return { id, name: a?.apiName ?? id, label: a?.displayName ?? 'Action' };
  }), [w.actions, actionTypes.data]);

  const input = useMemo(() => size === undefined ? undefined : {
    sources: fitted(Object.fromEntries(w.sources.map((s, i) => [s.variable, rowsOf(rows[i]!)]))),
    selection: Object.fromEntries(w.sources.map((s) => [s.variable, [...(r.selections[s.variable] ?? [])]]).concat(
      w.emits?.selectionChanged === undefined ? [] : [[w.emits.selectionChanged, [...(r.selections[w.emits.selectionChanged] ?? [])]]])),
    actions: actions.map((a) => ({ name: a.name, label: a.label })),
    size, theme: isDark() ? 'dark' as const : 'light' as const,
  }, [w.sources, w.emits, rows, r.selections, actions, size]);

  // The frame's size, as the grid gives it.
  useEffect(() => {
    const el = frame.current;
    if (el === null) return;
    // ENG-634: a frame with no size is hidden (a piece that failed to draw), not resized: measuring it never asks for
    // another drawing, or a failing piece would be drawn again without end.
    const measure = () => setSize((s) => {
      const next = { width: Math.round(el.clientWidth), height: Math.round(el.clientHeight) };
      if (next.width === 0 || next.height === 0) return s;
      return s !== undefined && Math.abs(s.width - next.width) < 8 && Math.abs(s.height - next.height) < 8 ? s : next;
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Drawn by Studio whenever what it is given changes: the code an editor is changing, or the version's.
  const key = JSON.stringify([r.appId, r.version, w.id, r.editing === true ? w.code : '', input]);
  useEffect(() => {
    if (input === undefined) return;
    let live = true;
    setDrawn({ state: 'drawing' });
    const timer = setTimeout(() => {
      api.call('renderAppPiece', {
        params: { appId: r.appId, widgetId: w.id },
        body: { ...(r.version === undefined ? {} : { version: r.version }), ...(r.editing === true && r.version !== undefined ? { code: w.code } : {}), input },
      }).then((out) => live && setDrawn({ state: 'drawn', out }), (error: unknown) => live && setDrawn({ state: 'error', error }));
    }, r.editing === true ? 600 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The key carries every input.
  }, [key, api]);

  // What a click reads: the page's latest, so the drawing is written again only when it is drawn again.
  const latest = useRef({ r, w, rows, actions });
  latest.current = { r, w, rows, actions };

  // The cleaned drawing written into the frame, and its clicks heard.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!ready || doc === null || doc === undefined || drawn.state !== 'drawn' || drawn.out.outcome !== 'drawn') return;
    const head = doc.head ?? doc.documentElement.appendChild(doc.createElement('head'));
    head.replaceChildren();
    const base = doc.createElement('style');
    base.textContent = themeCss();
    const own = doc.createElement('style');
    own.textContent = cleanCss(drawn.out.css);
    head.append(base, own);
    doc.body.replaceChildren(doc.importNode(cleanHtml(drawn.out.html), true));
    const onClick = (event: MouseEvent) => {
      const { r, w, rows, actions } = latest.current;
      const ids = new Map<string, string>(rows.flatMap((x) => x.objects.map((o) => [o.id, o.objectTypeId] as [string, string])));
      const target = event.target as Element | null;
      const action = target?.closest('[data-action]');
      if (action !== null && action !== undefined) {
        const wanted = action.getAttribute('data-action') ?? '';
        const objectId = action.getAttribute('data-id') ?? '';
        const a = actions.find((x) => x.name === wanted || x.id === wanted);
        if (a !== undefined && ids.has(objectId)) r.openAction(a.id, ids.get(objectId), objectId);
        return;
      }
      const pick = target?.closest('[data-select]');
      const id = pick?.getAttribute('data-select');
      if (id !== null && id !== undefined && ids.has(id)) r.emit(w, 'selectionChanged', [id]);
    };
    doc.addEventListener('click', onClick);
    return () => doc.removeEventListener('click', onClick);
  }, [ready, drawn]);

  const failed = drawn.state === 'drawn' && drawn.out.outcome === 'failed' ? drawn.out : undefined;
  return (
    <div className={styles.piece}>
      <iframe ref={frame} className={styles.pieceFrame} src="/piece/" sandbox="allow-same-origin" title={w.title ?? 'Custom piece'}
        onLoad={() => setReady(true)} hidden={failed !== undefined || drawn.state === 'error'} />
      {drawn.state === 'drawing' ? <div className={styles.pieceStatus}><Loading label="Drawing" block={false} /></div> : null}
      {drawn.state === 'error' ? <ErrorMessage error={drawn.error} /> : null}
      {failed !== undefined ? (
        <div className={styles.stackTight} role="status">
          <p className={styles.muted}>This piece could not be drawn: {failed.message}{failed.line !== null ? ` (line ${failed.line})` : ''}.</p>
          {failed.log !== '' ? <pre className={styles.pieceLog}>{failed.log.slice(0, 2_000)}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}
