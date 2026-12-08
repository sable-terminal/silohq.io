// Custom pieces (8 Dec 2026): code an author or Silo's AI wrote, run in the sandbox over the rows a viewer was given.
// It draws HTML and CSS; it has no network, no document and no host; a piece that fails, runs too long or answers
// something else says so. Pure: the sandbox itself, no services.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runSandboxed } from '../../src/utils/sandbox.util.ts';

const input = {
  sources: { orders: { columns: [{ name: 'po_id', label: 'Order', type: 'string' }, { name: 'quantity', label: 'Quantity', type: 'integer' }],
    rows: [{ id: 'o1', values: { po_id: 'PO-1', quantity: 4 } }, { id: 'o2', values: { po_id: '<b>PO-2</b>', quantity: null } }], total: 2 } },
  selection: { picked: ['o1'] }, actions: [{ name: 'expedite', label: 'Expedite' }], size: { width: 600, height: 300 }, theme: 'light' as const,
};

// The editor's starter, as a person first sees it (appDesign.view.tsx STARTER_PIECE).
const STARTER = `function esc(value: unknown): string {
  return String(value ?? '\\u2014').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
function main(data: any) {
  const source: any = Object.values(data.sources)[0];
  const cards = source.rows.map((row: any) => \`<button class="card" data-select="\${esc(row.id)}">\${source.columns.map((c: any) => \`<span><b>\${esc(c.label)}</b> \${esc(row.values[c.name])}</span>\`).join('')}</button>\`).join('');
  return { html: \`<div class="cards">\${cards}</div>\`, css: '.cards { display: grid; }' };
}`;

describe('a custom piece drawn in the sandbox', () => {
  test('the starter draws its rows as cards, each value escaped, each card picking its record', async () => {
    const out = await runSandboxed('typescript', STARTER, input, { limits: { timeMs: 3_000, memoryBytes: 64 << 20 } });
    assert.equal(out.ok, true, JSON.stringify(out));
    const { html, css } = (out as { value: { html: string; css: string } }).value;
    assert.match(html, /data-select="o1"/);
    assert.match(html, /&lt;b&gt;PO-2&lt;\/b&gt;/);
    assert.match(html, /<b>Quantity<\/b> —/);
    assert.equal(css, '.cards { display: grid; }');
  });

  test('it has no network, no document and no host; a piece that does not answer { html } says so', async () => {
    for (const code of [
      'function main() { return fetch("https://example.com"); }',
      'function main() { return { html: document.title }; }',
      'function main() { return { html: String(require("fs")) }; }',
    ]) {
      const out = await runSandboxed('typescript', code, input, { limits: { timeMs: 3_000, memoryBytes: 64 << 20 } });
      assert.equal(out.ok, false, code);
    }
    const slow = await runSandboxed('typescript', 'function main() { for (;;) {} }', input, { limits: { timeMs: 500, memoryBytes: 64 << 20 } });
    assert.deepEqual([slow.ok, (slow as { kind: string }).kind], [false, 'timeout']);
  });
});
