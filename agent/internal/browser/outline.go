package browser

// A page's outline (D327, limit 8): what Silo needs to write a browser connector's steps for a
// system it has never seen, from the pages its agent reaches. Its forms (each field by its label,
// name and type, and its buttons), links and buttons, headings, frames, and tables (their headers,
// how many rows, a few rows as the page shows them, and the control that pages them), each element
// with a CSS selector that finds it again. A login field's value is never read, and a password
// field's never could be: an outline reads no field's value at all.

import (
	"context"
	"time"
)

// outlineScript reads the outline of the document it runs in.
const outlineScript = `(H, a) => {
  const cut = (s, n) => { s = H.norm(s); return s.length > n ? s.slice(0, n) : s; };
  const ident = /^[A-Za-z][A-Za-z0-9_-]*$/;
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const selectorOf = (el) => {
    if (el.id && ident.test(el.id) && unique('#' + el.id)) return '#' + el.id;
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute('name');
    if (name && /^[A-Za-z0-9_.:\[\]-]+$/.test(name)) {
      const s = tag + '[name="' + name + '"]';
      if (unique(s)) return s;
    }
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement) {
      if (n.id && ident.test(n.id) && unique('#' + n.id)) { parts.unshift('#' + n.id); break; }
      const t = n.tagName.toLowerCase();
      let i = 1;
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling) if (p.tagName === n.tagName) i++;
      parts.unshift(t + ':nth-of-type(' + i + ')');
      n = n.parentElement;
    }
    return parts.join(' > ');
  };
  const here = (href) => { try { const u = new URL(href, location.href); return u.origin === location.origin ? u.pathname + u.search : u.href; } catch (e) { return null; } };
  const labelOf = (el) => {
    if (el.labels && el.labels.length) return cut(el.labels[0].innerText, 80);
    const aria = el.getAttribute('aria-label'); if (aria) return cut(aria, 80);
    if (el.placeholder) return cut(el.placeholder, 80);
    const cell = el.closest('td,th'); const prev = cell && cell.previousElementSibling;
    if (prev) return cut(prev.innerText, 80);
    return '';
  };
  const visible = (el) => H.visible(el);
  const forms = [];
  for (const f of Array.from(document.forms).slice(0, 10)) {
    const fields = [];
    for (const el of Array.from(f.elements).slice(0, 60)) {
      const tag = el.tagName.toLowerCase();
      if (!['input', 'select', 'textarea'].includes(tag)) continue;
      const type = (el.type || tag).toLowerCase();
      if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) continue;
      fields.push({ selector: selectorOf(el), tag, type, name: el.name || '', label: labelOf(el), required: !!el.required, visible: visible(el) });
    }
    const submits = Array.from(f.querySelectorAll('button, input[type=submit], input[type=image]')).filter((b) => (b.type || 'submit') === 'submit' || b.tagName === 'INPUT')
      .slice(0, 5).map((b) => ({ selector: selectorOf(b), text: cut(b.innerText || b.value || b.getAttribute('aria-label') || '', 60) }));
    forms.push({ selector: selectorOf(f), method: (f.method || 'get').toLowerCase(), action: here(f.action || location.href), fields, submits });
  }
  const links = [];
  const seen = new Set();
  for (const l of document.querySelectorAll('a[href]')) {
    const href = here(l.getAttribute('href'));
    const text = cut(l.innerText || l.getAttribute('aria-label') || l.title || '', 80);
    if (!href || href.startsWith('javascript:') || seen.has(href + '|' + text) || !visible(l)) continue;
    seen.add(href + '|' + text);
    links.push({ selector: selectorOf(l), text, href });
    if (links.length >= 300) break;
  }
  const buttons = Array.from(document.querySelectorAll('button, input[type=button], [role=button]')).filter((b) => !b.form && visible(b)).slice(0, 50)
    .map((b) => ({ selector: selectorOf(b), text: cut(b.innerText || b.value || b.getAttribute('aria-label') || '', 60) }));
  const nextOf = () => {
    for (const c of document.querySelectorAll('a, button, [role=button], input[type=button], input[type=submit]')) {
      const t = H.lower(c.innerText || c.value || c.getAttribute('aria-label') || c.title || '');
      if ((c.getAttribute('rel') === 'next' || /^(next|next page|next ›|next »|›|»|>|more)$/.test(t)) && visible(c)) return { selector: selectorOf(c), text: cut(c.innerText || c.value || '', 30) };
    }
    return null;
  };
  const tables = [];
  for (const t of document.querySelectorAll('table')) {
    if (tables.length >= 10) break;
    if (t.querySelector('table')) continue;
    const rows = Array.from(t.rows);
    if (rows.length < 2) continue;
    let h = t.tHead && t.tHead.rows.length ? rows.indexOf(t.tHead.rows[t.tHead.rows.length - 1]) : rows.findIndex((r) => r.cells.length > 0 && Array.from(r.cells).every((c) => c.tagName === 'TH'));
    if (h < 0) h = 0;
    const headers = Array.from(rows[h].cells).map((c) => cut(c.innerText, 80));
    if (headers.length < 2 || headers.every((x) => x === '')) continue;
    const foot = new Set(t.tFoot ? Array.from(t.tFoot.rows) : []);
    const data = rows.slice(h + 1).filter((r) => !foot.has(r) && Array.from(r.cells).some((c) => c.tagName === 'TD'));
    const linked = headers.map((_, i) => data.slice(0, 10).some((r) => r.cells[i] && r.cells[i].querySelector('a[href]')));
    tables.push({
      selector: selectorOf(t), headers, rows: data.length,
      sample: data.slice(0, a.sampleRows).map((r) => Array.from(r.cells).map((c) => cut(c.innerText, 120))),
      linked, next: nextOf(),
    });
  }
  const headings = Array.from(document.querySelectorAll('h1, h2, h3, legend, caption')).slice(0, 20).map((x) => cut(x.innerText, 120)).filter(Boolean);
  const frames = Array.from(document.querySelectorAll('frame, iframe')).slice(0, 8).map((f) => ({ selector: selectorOf(f), name: f.name || '', src: here(f.src || '') }));
  return { title: cut(document.title, 200), path: location.pathname + location.search, headings, forms, links, buttons, tables, frames };
}`

// Outline is the outline of the page a URL of the run's origins loads, and of each frame in it (two
// levels deep), each frame's outline under its chain of frame selectors.
func (s *Session) Outline(ctx context.Context, url string, sampleRows int) (map[string]any, *Failure) {
	if f := s.runOne(ctx, Step{Do: "goto", URL: url}); f != nil {
		return nil, f
	}
	// A moment for a page that draws itself after it loads.
	select {
	case <-time.After(300 * time.Millisecond):
	case <-ctx.Done():
	}
	page := map[string]any{}
	if err := s.eval(ctx, outlineScript, map[string]any{"sampleRows": sampleRows}, &page); err != nil {
		return nil, &Failure{Reason: evalReason(err)}
	}
	frames := []map[string]any{}
	var walk func(chain []string, outline map[string]any, depth int)
	walk = func(chain []string, outline map[string]any, depth int) {
		listed, _ := outline["frames"].([]any)
		for _, f := range listed {
			fm, _ := f.(map[string]any)
			sel, _ := fm["selector"].(string)
			if sel == "" || len(frames) >= 16 {
				continue
			}
			next := append(append([]string{}, chain...), sel)
			fc, reason := s.frameFor(ctx, next, false)
			if reason != "" {
				continue
			}
			inner := map[string]any{}
			if err := s.evalIn(ctx, fc, outlineScript, map[string]any{"sampleRows": sampleRows}, &inner); err != nil {
				continue
			}
			inner["frame"] = next
			frames = append(frames, inner)
			if depth < 2 {
				walk(next, inner, depth+1)
			}
		}
	}
	walk(nil, page, 1)
	page["frameOutlines"] = frames
	return page, nil
}

// runOne runs one step, its failure as Run gives it.
func (s *Session) runOne(ctx context.Context, st Step) *Failure {
	err := s.Run(ctx, []Step{st}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); ok {
		return f
	}
	return nil
}
