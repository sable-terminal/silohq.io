package browser

// The scripts a session runs in the page. Each runs in an isolated world of the agent's own: it
// sees the page's document, but none of the page's scripts' variables, and the page's scripts see
// none of its. Arguments arrive as one JSON value; a login never does (it is typed, never
// scripted). What a script returns is bounded: values over maxValue characters are refused.

// guardScript runs in the page's own world before any of its scripts, in every document: the
// page cannot open what the agent cannot check (a WebSocket, WebTransport, a WebRTC peer, which
// would reach an address the run was not given), nor start a service worker or a shared worker,
// which run outside the page.
const guardScript = `(() => {
  const no = (o, k) => { try { Object.defineProperty(o, k, { value: undefined, configurable: false, writable: false }); } catch (e) {} };
  for (const k of ['WebSocket', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'SharedWorker']) no(window, k);
  try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined, configurable: false }); } catch (e) {}
})();`

// workerGuard runs in a dedicated worker before it starts.
const workerGuard = `(() => {
  for (const k of ['WebSocket', 'WebTransport']) { try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch (e) {} }
})();`

// prelude is the helpers every script is given as H.
const prelude = `() => {
  const MAX = 65536;
  const norm = (s) => (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim();
  const lower = (s) => norm(s).toLowerCase();
  const scope = (frame) => {
    if (!frame) return { doc: document, dx: 0, dy: 0 };
    let f = null;
    try { f = document.querySelector(frame); } catch (e) { return { bad: true }; }
    if (!f) return null;
    let doc = null;
    try { doc = f.contentDocument; } catch (e) { doc = null; }
    if (!doc) return null;
    const r = f.getBoundingClientRect();
    return { doc, dx: r.left + f.clientLeft, dy: r.top + f.clientTop };
  };
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const view = el.ownerDocument.defaultView;
    const st = view ? view.getComputedStyle(el) : null;
    if (st && (st.visibility === 'hidden' || st.display === 'none')) return false;
    return el.getClientRects().length > 0;
  };
  const text = (el) => norm(el.innerText !== undefined ? el.innerText : el.textContent);
  const find = (s, selector, want) => {
    let list;
    try { list = s.doc.querySelectorAll(selector); } catch (e) { return { bad: true }; }
    for (const el of list) {
      if (want && !lower(text(el)).includes(lower(want))) continue;
      return { el };
    }
    return {};
  };
  const valueOf = (el, attribute) => {
    if (!el) return null;
    let v;
    if (attribute) {
      const at = el.hasAttribute(attribute) ? el : el.querySelector('[' + CSS.escape(attribute) + ']');
      if (!at) return null;
      v = (attribute === 'href' || attribute === 'src') && typeof at[attribute] === 'string' && at[attribute] !== '' ? at[attribute] : at.getAttribute(attribute);
    } else {
      v = text(el);
      if (v === '') {
        const field = el.matches('input,select,textarea') ? el : el.querySelector('input,select,textarea');
        if (field) v = field.type === 'checkbox' || field.type === 'radio' ? String(field.checked) : String(field.value);
      }
    }
    if (v != null && v.length > MAX) throw new Error('silo:too_large');
    return v;
  };
  return { norm, lower, scope, visible, text, find, valueOf };
}`

// targetScript finds the element an action is on and says whether it can be acted on now: its
// centre in the page's coordinates, where it is visible, enabled and not covered by another.
const targetScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { state: 'invalid' };
  if (!s) return { state: 'missing' };
  const f = H.find(s, a.selector, a.text);
  if (f.bad) return { state: 'invalid' };
  let el = f.el;
  if (!el) return { state: 'missing' };
  if (!H.visible(el) && a.viaLabel && el.labels && el.labels.length > 0 && H.visible(el.labels[0])) el = el.labels[0];
  if (!H.visible(el)) return { state: 'hidden' };
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { state: 'disabled' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const at = H.scope(a.frame);
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const hit = el.ownerDocument.elementFromPoint(x, y);
  if (!hit || !(hit === el || el.contains(hit) || (hit.control && hit.control === el))) return { state: 'covered' };
  return { state: 'ready', x: x + at.dx, y: y + at.dy };
}`

// fillScript readies a field to be typed into: focused, and its value cleared through the
// element's own setter so a page's framework sees the change. A field typed text into cannot be
// (a date, a range) is set directly instead, and never with a login; a list's option is chosen.
const fillScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { state: 'invalid' };
  if (!s) return { state: 'missing' };
  const f = H.find(s, a.selector, a.text);
  if (f.bad) return { state: 'invalid' };
  const el = f.el;
  if (!el) return { state: 'missing' };
  if (!H.visible(el)) return { state: 'hidden' };
  if (el.disabled || el.readOnly) return { state: 'disabled' };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (el.isContentEditable) {
    el.focus();
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    const sel = el.ownerDocument.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    window.__siloField = el;
    return { state: 'ready', mode: 'type' };
  }
  const tag = el.tagName.toLowerCase();
  // A list, as a recording types its choice: the option of that value, or of that label.
  if (tag === 'select') {
    if (a.secret) return { state: 'not_editable' };
    const options = Array.from(el.options);
    let i = options.findIndex((o) => o.value === a.value);
    if (i < 0) i = options.findIndex((o) => H.lower(o.text) === H.lower(a.value));
    if (i < 0) return { state: 'option_missing' };
    el.selectedIndex = i;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { state: 'done' };
  }
  if (tag !== 'input' && tag !== 'textarea') return { state: 'not_editable' };
  const type = (el.type || '').toLowerCase();
  if (['file', 'checkbox', 'radio', 'submit', 'button', 'image', 'reset', 'hidden'].includes(type)) return { state: 'not_editable' };
  const view = el.ownerDocument.defaultView;
  const proto = tag === 'textarea' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  window.__siloField = el;
  if (['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(type)) {
    if (a.secret) return { state: 'not_editable' };
    setter.call(el, a.value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { state: 'done' };
  }
  el.focus();
  setter.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return { state: 'ready', mode: 'type' };
}`

// changedScript tells the page a typed field changed, as leaving it would.
const changedScript = `(H, a) => {
  const el = window.__siloField;
  window.__siloField = undefined;
  if (el && el.isConnected) el.dispatchEvent(new Event('change', { bubbles: true }));
  return {};
}`

// selectScript chooses a list's option by its value or by its label.
const selectScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { state: 'invalid' };
  if (!s) return { state: 'missing' };
  const f = H.find(s, a.selector, a.text);
  if (f.bad) return { state: 'invalid' };
  const el = f.el;
  if (!el) return { state: 'missing' };
  if (!H.visible(el)) return { state: 'hidden' };
  if (el.disabled) return { state: 'disabled' };
  if (el.tagName.toLowerCase() !== 'select') return { state: 'not_editable' };
  const options = Array.from(el.options);
  const i = options.findIndex((o) => (a.value != null ? o.value === a.value : H.lower(o.text) === H.lower(a.label)));
  if (i < 0) return { state: 'option_missing' };
  el.selectedIndex = i;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { state: 'done' };
}`

// checkedScript reads a box's state.
const checkedScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (!s || s.bad) return { state: 'missing' };
  const f = H.find(s, a.selector, a.text);
  if (!f.el) return { state: 'missing' };
  if (f.el.type !== 'checkbox' && f.el.type !== 'radio') return { state: 'not_editable' };
  return { state: 'done', checked: !!f.el.checked };
}`

// presentScript says whether an element (with its text), or a text anywhere in the page, shows.
const presentScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { bad: true };
  if (!s) return { found: false };
  if (a.selector) {
    const f = H.find(s, a.selector, a.text);
    if (f.bad) return { bad: true };
    return { found: !!f.el && H.visible(f.el) };
  }
  const body = s.doc.body || s.doc.documentElement;
  return { found: !!body && H.lower(H.text(body)).includes(H.lower(a.text)) };
}`

// tableScript reads an HTML table's rows: each field from the column its header names (or #n, the
// nth column), colspans spread across the columns they cover, header rows and the footer skipped.
const tableScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { bad: true };
  if (!s) return { missing: true };
  const f = H.find(s, a.selector, a.text);
  if (f.bad) return { bad: true };
  let t = f.el;
  if (!t) return { missing: true };
  if (t.tagName.toLowerCase() !== 'table') t = t.querySelector('table');
  if (!t) return { missing: true };
  const rows = Array.from(t.rows);
  const grid = (row) => {
    const out = [];
    for (const c of row.cells) for (let i = 0; i < Math.max(1, Math.min(50, c.colSpan || 1)); i++) out.push(c);
    return out;
  };
  const specs = Object.entries(a.columns);
  const byText = specs.some(([, c]) => !/^#\d+$/.test(c.column));
  let h = -1;
  if (a.headerRow) h = a.headerRow - 1;
  else if (t.tHead && t.tHead.rows.length > 0) h = rows.indexOf(t.tHead.rows[t.tHead.rows.length - 1]);
  else h = rows.findIndex((r) => r.cells.length > 0 && Array.from(r.cells).every((c) => c.tagName === 'TH'));
  if (h < 0 && byText) h = 0;
  const headers = h >= 0 && rows[h] ? grid(rows[h]).map((c) => H.lower(H.text(c))) : [];
  const where = {};
  const missing = [];
  for (const [field, c] of specs) {
    const i = /^#\d+$/.test(c.column) ? Number(c.column.slice(1)) - 1 : headers.indexOf(H.lower(c.column));
    if (i < 0) missing.push(field); else where[field] = i;
  }
  if (missing.length > 0) return { missingColumns: missing };
  const foot = new Set(t.tFoot ? Array.from(t.tFoot.rows) : []);
  const out = [];
  for (let r = h + 1; r < rows.length; r++) {
    const row = rows[r];
    if (foot.has(row) || !Array.from(row.cells).some((c) => c.tagName === 'TD')) continue;
    const cells = grid(row);
    const rec = {};
    for (const [field, i] of Object.entries(where)) rec[field] = cells[i] ? H.valueOf(cells[i], a.columns[field].attribute) : null;
    out.push(rec);
    if (out.length > a.limit) break;
  }
  return { rows: out, signature: H.norm(t.textContent).slice(0, 4000) };
}`

// listScript reads repeated elements: each a record, its fields from elements within it.
const listScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { bad: true };
  if (!s) return { missing: true };
  let items;
  try { items = s.doc.querySelectorAll(a.selector); } catch (e) { return { bad: true }; }
  const out = [];
  let signature = '';
  for (const it of items) {
    if (a.text && !H.lower(H.text(it)).includes(H.lower(a.text))) continue;
    const rec = {};
    for (const [field, c] of Object.entries(a.fields)) {
      let el = it;
      if (c.selector) {
        try { el = it.querySelector(c.selector); } catch (e) { return { bad: true }; }
      }
      rec[field] = el ? H.valueOf(el, c.attribute) : null;
    }
    out.push(rec);
    if (signature.length < 4000) signature += H.norm(it.textContent).slice(0, 400) + '|';
    if (out.length > a.limit) break;
  }
  return { rows: out, signature };
}`

// readScript reads one value: an element's text or attribute.
const readScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (s && s.bad) return { bad: true };
  if (!s) return { missing: true };
  const f = H.find(s, a.selector, a.text);
  if (f.bad) return { bad: true };
  if (!f.el) return { missing: true };
  return { value: H.valueOf(f.el, a.attribute) };
}`

// nextScript finds a "next page" control that can be used: present, visible and not disabled
// (itself, by aria-disabled, or by a disabled class on it or its parent, as pagers mark the end).
const nextScript = `(H, a) => {
  const s = H.scope(a.frame);
  if (!s || s.bad) return { usable: false };
  const f = H.find(s, a.selector, a.text);
  const el = f.el;
  if (!el || !H.visible(el)) return { usable: false };
  const off = (n) => n && (n.disabled || n.getAttribute && n.getAttribute('aria-disabled') === 'true' || (n.classList && n.classList.contains('disabled')));
  return { usable: !(off(el) || off(el.parentElement)) };
}`

// stateScript is the document's state after an action: whether it has loaded, and whether it is
// the browser's own error page (a navigation that failed).
const stateScript = `(H, a) => ({ ready: document.readyState === 'complete', error: location.protocol === 'chrome-error:' })`

// fileFieldScript finds a file field an upload puts a file in: there, a file input, enabled (it may
// be hidden behind a styled button, as file fields often are).
const fileFieldScript = `(H, a) => {
  const f = H.find(H.scope(), a.selector, a.text);
  if (f.bad) return { state: 'invalid' };
  const el = f.el;
  if (!el) return { state: 'missing' };
  if (el.tagName.toLowerCase() !== 'input' || (el.type || '').toLowerCase() !== 'file') return { state: 'not_editable' };
  if (el.disabled) return { state: 'disabled' };
  return { state: 'ready' };
}`
