// D327, screen scraping, through the built Silo Agent: a system with no API, served here as a few
// web pages (a login form, a paged table of orders, an order's own page), read by the agent in the
// host's own browser with the connection's login sealed to it, and typed by the cell as its fields
// say. The agent is the real binary; the browser is this host's Chrome or Chromium
// (SILO_TEST_BROWSER names one), and without one the suite is skipped.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { hasGo, startAgentSource, type AgentSource } from './agentSource.helper.ts';
import { doc } from './connect.helper.ts';
import { browserManifest } from './browser.helper.ts';

const BROWSERS = [process.env['SILO_TEST_BROWSER'] ?? '', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'];
const browser = BROWSERS.find((b) => b !== '' && existsSync(b));

const ORDERS = [
  { id: 'SO-1', customer: 'Acme', total: '£1,234.50', placed: '14/12/2026', active: 'Yes' },
  { id: 'SO-2', customer: 'Brill', total: '£20.00', placed: '01/11/2026', active: 'No' },
  { id: 'SO-3', customer: 'Cobalt', total: '(5.00)', placed: '02/11/2026', active: 'Yes' },
  { id: 'SO-4', customer: 'Dunmore', total: '£310.00', placed: '03/11/2026', active: 'Yes' },
];

let server: Server;
let base = '';
let source: AgentSource;
const hits: string[] = [];

function serve(): Promise<void> {
  const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    hits.push(`${req.method} ${url.pathname}`);
    const signedIn = (req.headers.cookie ?? '').includes('s=ok');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/app/login' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => {
        const form = new URLSearchParams(body);
        if (form.get('user') === 'clerk' && form.get('pass') === 'ledger-secret') {
          res.writeHead(303, { 'Set-Cookie': 's=ok; Path=/', Location: '/app/orders?branch=north' }).end();
          return;
        }
        res.end(page('<p class="error">Wrong user name or password</p>'));
      });
      return;
    }
    if (url.pathname === '/app/login') {
      res.end(page('<form method="post"><input id="user" name="user"><input id="pass" name="pass" type="password"><button>Sign in</button></form>'));
      return;
    }
    if (!signedIn) {
      res.writeHead(303, { Location: '/app/login' }).end();
      return;
    }
    if (url.pathname === '/app/orders') {
      const n = Number(url.searchParams.get('page') ?? '1');
      const rows = ORDERS.slice((n - 1) * 2, n * 2).map((o) => `<tr><td><a href="/app/order/${o.id}">${o.id}</a></td><td>${o.customer}</td><td>${o.total}</td><td>${o.placed}</td><td>${o.active}</td></tr>`);
      const next = n < 2 ? `<a class="next" href="/app/orders?branch=${url.searchParams.get('branch')}&page=${n + 1}">Next</a>` : '';
      res.end(page(`<h1>Orders</h1><table id="orders"><thead><tr><th>Order No</th><th>Customer</th><th>Total</th><th>Placed</th><th>Active</th></tr></thead>
        <tbody>${rows.join('')}</tbody></table>${next}`));
      return;
    }
    const one = /^\/app\/order\/([^/]+)$/.exec(url.pathname);
    const order = one === null ? undefined : ORDERS.find((o) => o.id === decodeURIComponent(one[1]!));
    if (order !== undefined) {
      res.end(page(`<dl><dt>Order</dt><dd id="number">${order.id}</dd><dt>Customer</dt><dd id="customer">${order.customer}</dd>
        <dt>Total</dt><dd id="total">${order.total}</dd><dt>Placed</dt><dd id="placed">${order.placed}</dd><dt>Active</dt><dd id="active">${order.active}</dd></dl>`));
      return;
    }
    res.writeHead(404).end(page('<p>Not here</p>'));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/app`;
    resolve();
  }));
}

describe('screen scraping through the Silo Agent (D327)', { skip: !hasGo || browser === undefined }, () => {
  before(async () => {
    await serve();
    source = await startAgentSource({
      dialect: 'browser', manifest: doc(browserManifest(base)), custodies: ['cell'], cellParameters: { branch: 'north' },
      login: { username: 'clerk', password: 'ledger-secret' },
      agentConfig: { browser: { executable: browser, maxSessions: 2 } },
    });
  });

  after(async () => {
    await source?.close();
    server?.close();
  });

  test('every page\'s records, read by the agent after signing in, typed by the cell', async () => {
    hits.length = 0;
    const out = await source.read(source.cellHeld, {
      object: 'orders', fields: ['id', 'customer', 'total', 'placed', 'active'], filters: [{ field: 'total', op: 'gt', value: 0 }], sort: [{ field: 'total', direction: 'desc' }],
    });
    assert.deepEqual((out as { rows: unknown[] }).rows, [
      { id: 'SO-1', customer: 'Acme', total: 1234.5, placed: '2026-12-14', active: true },
      { id: 'SO-4', customer: 'Dunmore', total: 310, placed: '2026-11-03', active: true },
      { id: 'SO-2', customer: 'Brill', total: 20, placed: '2026-11-01', active: false },
    ]);
    // Signed in once, with the parameter in the page's address; both pages read.
    assert.deepEqual(hits.filter((h) => h.startsWith('POST')), ['POST /app/login']);
    assert.ok(hits.includes('GET /app/orders') && hits.filter((h) => h === 'GET /app/orders').length >= 2);
  });

  test('one record, by its identifier, from its own page', async () => {
    hits.length = 0;
    const out = await source.read(source.cellHeld, { object: 'orders', fields: ['id', 'total', 'active'], filters: [{ field: 'id', op: 'eq', value: 'SO-3' }], sort: [] });
    assert.deepEqual((out as { rows: unknown[] }).rows, [{ id: 'SO-3', total: -5, active: true }]);
    // The orders page only as the sign-in's redirect lands there: the record is read from its own.
    assert.ok(hits.includes('GET /app/order/SO-3'));
    assert.equal(hits.filter((h) => h === 'GET /app/orders').length, 1);
  });

  test('a login the system does not accept fails at the sign-in step that checks it', async () => {
    await source.setPassword(source.cellHeld, 'not-it');
    await assert.rejects(source.read(source.cellHeld, { object: 'orders', fields: ['id'], filters: [], sort: [] }),
      (error: { code?: string; details?: Record<string, unknown> }) => error.code === 'browser.expectation' && error.details?.['part'] === 'sign_in' && error.details['step'] === 4);
    await source.setPassword(source.cellHeld, 'ledger-secret');
  });
});
