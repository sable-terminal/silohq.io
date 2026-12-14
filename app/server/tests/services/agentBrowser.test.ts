// D327, screen scraping, through the built Silo Agent: a system with no API, served here as a few
// web pages (a login form, a paged table of orders, an order's own page), read by the agent in the
// host's own browser with the connection's login sealed to it, and typed by the cell as its fields
// say. The agent is the real binary; the browser is this host's Chrome or Chromium
// (SILO_TEST_BROWSER names one), and without one the suite is skipped.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { createHmac, createPrivateKey } from 'node:crypto';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { getManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { draftConnector, getBuild, probeBuild } from '../../src/contracts/connector-builder/build.contract.ts';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { route } from '../../src/infra/http.infra.ts';
import { defineService } from '../../src/infra/service.infra.ts';
import { service as conformanceService } from '../../src/routes/conformance/index.route.ts';
import { service as builderService } from '../../src/routes/connector-builder/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as inferenceService } from '../../src/routes/schema-inference/index.route.ts';
import { prepareWrites, writeRecords } from '../../src/contracts/connect-runtime/write.contract.ts';
import { getConnectorSetup } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getConnection } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createGrantSigner } from '../../src/services/actions/grants.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { hasGo, startAgentSource, type AgentSource } from './agentSource.helper.ts';
import { doc, TEST_GRANT_KEYS } from './connect.helper.ts';
import { browserManifest, OTP_SEED } from './browser.helper.ts';
import { setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';

const BROWSERS = [process.env['SILO_TEST_BROWSER'] ?? '', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'];
const browser = BROWSERS.find((b) => b !== '' && existsSync(b));

const ORDERS = [
  { id: 'SO-1', customer: 'Acme', total: '£1,234.50', placed: '14/12/2026', active: 'Yes' },
  { id: 'SO-2', customer: 'Brill', total: '£20.00', placed: '01/11/2026', active: 'No' },
  { id: 'SO-3', customer: 'Cobalt', total: '(5.00)', placed: '02/11/2026', active: 'Yes' },
  { id: 'SO-4', customer: 'Dunmore', total: '£310.00', placed: '03/11/2026', active: 'Yes' },
];

/** RFC 6238's TOTP, as the system checks a code: SHA-1, six digits, 30 seconds. */
function totp(seconds: number): string {
  const key = Buffer.from('12345678901234567890');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const off = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

let server: Server;
let base = '';
let source: AgentSource;
const hits: string[] = [];
const queries: URLSearchParams[] = [];

function serve(): Promise<void> {
  const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    hits.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/app/orders') queries.push(url.searchParams);
    const signedIn = (req.headers.cookie ?? '').includes('s=ok');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/app/login' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => {
        const form = new URLSearchParams(body);
        if (form.get('user') === 'clerk' && form.get('pass') === 'ledger-secret' && [0, -30].some((d) => form.get('code') === totp(Date.now() / 1000 + d))) {
          res.writeHead(303, { 'Set-Cookie': 's=ok; Path=/', Location: '/app/orders?branch=north' }).end();
          return;
        }
        res.end(page('<p class="error">Wrong user name or password</p>'));
      });
      return;
    }
    if (url.pathname === '/app/login') {
      res.end(page('<form method="post"><input id="user" name="user"><input id="pass" name="pass" type="password"><input id="code" name="code"><button>Sign in</button></form>'));
      return;
    }
    if (!signedIn) {
      res.writeHead(303, { Location: '/app/login' }).end();
      return;
    }
    if (url.pathname === '/app/orders') {
      const n = Number(url.searchParams.get('page') ?? '1');
      // The system's own search: placed from a day-first date, sorted by when placed.
      const day = (d: string) => d.split('/').reverse().join('-');
      const from = url.searchParams.get('placed_from') ?? '';
      const sort = url.searchParams.get('sort') ?? '';
      const listed = ORDERS.filter((o) => from === '' || day(o.placed) >= day(from));
      if (sort !== '') listed.sort((a, b) => (day(a.placed) < day(b.placed) ? -1 : 1) * (sort === 'desc' ? -1 : 1));
      const rows = listed.slice((n - 1) * 2, n * 2).map((o) => `<tr><td><a href="/app/order/${o.id}">${o.id}</a></td><td>${o.customer}</td><td>${o.total}</td><td>${o.placed}</td><td>${o.active}</td></tr>`);
      const next = n * 2 < listed.length ? `<a class="next" href="/app/orders?${new URLSearchParams({ ...Object.fromEntries(url.searchParams), page: String(n + 1) })}">Next</a>` : '';
      res.end(page(`<h1>Orders</h1><table id="orders"><thead><tr><th>Order No</th><th>Customer</th><th>Total</th><th>Placed</th><th>Active</th></tr></thead>
        <tbody>${rows.join('')}</tbody></table>${next}`));
      return;
    }
    const form = (then: (fields: URLSearchParams) => void) => {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => then(new URLSearchParams(body)));
    };
    if (url.pathname === '/app' || url.pathname === '/app/') {
      res.end(page(`<h1>Ledger</h1><nav><a href="/app/orders?branch=north">Orders</a> <a href="/app/orders/export">Exports</a> <a href="/app/logout">Sign out</a></nav>`));
      return;
    }
    if (url.pathname === '/app/logout') {
      res.writeHead(303, { 'Set-Cookie': 's=; Path=/; Max-Age=0', Location: '/app/login' }).end();
      return;
    }
    if (url.pathname === '/app/orders/export') {
      res.end(page('<a href="/app/orders.csv">Export to CSV</a>'));
      return;
    }
    if (url.pathname === '/app/orders.csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="orders.csv"' });
      res.end(`Order No,Total\n${ORDERS.map((o) => `${o.id},"${o.total}"`).join('\n')}\n`);
      return;
    }
    if (url.pathname === '/app/orders/new') {
      if (req.method === 'POST') {
        form((f) => {
          const id = `SO-${ORDERS.length + 1}`;
          ORDERS.push({ id, customer: f.get('customer') ?? '', total: f.get('total') ?? '', placed: '14/12/2026', active: 'Yes' });
          res.end(page(`<p id="flash">Created</p><p>Your order number is <span id="ref">${id}</span></p>`));
        });
        return;
      }
      res.end(page('<form method="post"><input id="customer" name="customer"><input id="total" name="total"><button>Create</button></form>'));
      return;
    }
    const edit = /^\/app\/order\/([^/]+)\/edit$/.exec(url.pathname);
    const editing = edit === null ? undefined : ORDERS.find((o) => o.id === decodeURIComponent(edit[1]!));
    if (editing !== undefined) {
      if (req.method === 'POST') {
        form((f) => {
          editing.total = f.get('total') ?? editing.total;
          res.end(page(`<p id="flash">Saved ${editing.id}</p>`));
        });
        return;
      }
      res.end(page(`<form method="post"><input id="total" name="total" value="${editing.total}"><button onclick="return confirm('Save?')">Save</button></form>`));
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
    await source.cell.client('gateway').call(setConnectionSecrets, { params: { connectionId: source.cellHeld }, body: { values: { otp: OTP_SEED } } }, source.cell.as(source.root));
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

  test('a read narrowed at the source: the system\'s own search, the date as the page writes it, sorted there, stopped at its limit', async () => {
    hits.length = 0;
    queries.length = 0;
    const out = await source.read(source.cellHeld, {
      object: 'orders', fields: ['id', 'placed'], filters: [{ field: 'placed', op: 'gte', value: '2026-11-02' }], sort: [{ field: 'placed', direction: 'asc' }], limit: 2,
    });
    assert.deepEqual((out as { rows: unknown[] }).rows, [{ id: 'SO-3', placed: '2026-11-02' }, { id: 'SO-4', placed: '2026-11-03' }]);
    assert.ok(queries.some((q) => q.get('placed_from') === '02/11/2026' && q.get('sort') === 'asc'), JSON.stringify(queries.map((q) => q.toString())));
    // One page was enough: the limit stopped it before the pager.
    assert.equal(queries.filter((q) => q.get('page') !== null).length, 0);
  });

  test('one record, by its identifier, from its own page', async () => {
    hits.length = 0;
    const out = await source.read(source.cellHeld, { object: 'orders', fields: ['id', 'total', 'active'], filters: [{ field: 'id', op: 'eq', value: 'SO-3' }], sort: [] });
    assert.deepEqual((out as { rows: unknown[] }).rows, [{ id: 'SO-3', total: -5, active: true }]);
    // The orders page only as the sign-in's redirect lands there: the record is read from its own.
    assert.ok(hits.includes('GET /app/order/SO-3'));
    assert.equal(hits.filter((h) => h === 'GET /app/orders').length, 1);
  });

  test('writes in the system\'s own forms, on their grant, confirmed by the page and read back', async () => {
    const { cell, root } = source;
    const connectionId = source.cellHeld;
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update connect.connections set writes_enabled = true where id = $1', [connectionId]));
    const actions = cell.client('actions');
    const signer = createGrantSigner(createPrivateKey(TEST_GRANT_KEYS.privateKey));
    const run = async (operations: unknown[], sign = true) => {
      const plan = { connectionId, object: 'orders', operations: operations as never };
      const prepared = await actions.call(prepareWrites, { body: plan }, cell.as(root));
      assert.equal(prepared.grantRequired, true);
      const grant = sign ? signer.sign({
        organisationId: cell.org, actionId: uuidv7(), actionKind: 'mutation', connectionId, object: 'orders', statements: prepared.statements!, payloadSha256: prepared.payloadSha256!,
      }) : undefined;
      return (await actions.call(writeRecords, { body: { ...plan, ...(grant === undefined ? {} : { grant }) } }, cell.as(root))).results;
    };
    const update = { key: 'm1:t1', operation: 'update_partial', identifier: 'SO-2', values: { total: 42.5 }, prior: { total: 20 } };
    hits.length = 0;
    await assert.rejects(run([update], false), { code: 'write.grant_refused' });
    assert.deepEqual(hits, [], 'nothing reached the system without its grant');
    const [saved] = await run([update]);
    assert.deepEqual([saved!.outcome, saved!.identifier], ['applied', 'SO-2'], source.logs.slice(-5).join(''));
    const back = await source.read(connectionId, { object: 'orders', fields: ['id', 'total'], filters: [{ field: 'id', op: 'eq', value: 'SO-2' }], sort: [] });
    assert.deepEqual((back as { rows: unknown[] }).rows, [{ id: 'SO-2', total: 42.5 }]);

    // A record the system makes: its number read from the system's own answer.
    const [made] = await run([{ key: 'm2:t1', operation: 'create', values: { customer: 'Elm & Co', total: 9 }, prior: null }]);
    assert.deepEqual([made!.outcome, made!.identifier], ['applied', 'SO-5']);
    assert.deepEqual(ORDERS.at(-1), { id: 'SO-5', customer: 'Elm & Co', total: '9', placed: '14/12/2026', active: 'Yes' });

    // A record that is not there: that write fails at its step, and the one after it is not attempted.
    const [missing, after] = await run([
      { key: 'm3:t1', operation: 'update_partial', identifier: 'SO-404', values: { total: 1 }, prior: { total: 0 } },
      { key: 'm4:t1', operation: 'update_partial', identifier: 'SO-1', values: { total: 2 }, prior: { total: 0 } },
    ]);
    assert.deepEqual([missing!.outcome, missing!.error, missing!.browser], ['failed', { meaning: 'not_found', code: 'browser.http_status' }, { part: 'steps', step: 0, reason: 'http_status', status: 404 }]);
    assert.equal(after!.outcome, 'not_attempted');
    assert.equal(ORDERS[0]!.total, '£1,234.50');
  });

  test('the system\'s own export, downloaded and read as CSV, after a sign-in that typed a one-time code', async () => {
    const out = await source.read(source.cellHeld, { object: 'exports', fields: ['id', 'total'], filters: [{ field: 'total', op: 'lt', value: 100 }], sort: [{ field: 'id', direction: 'asc' }] });
    assert.deepEqual((out as { rows: unknown[] }).rows.slice(0, 2), [{ id: 'SO-2', total: 42.5 }, { id: 'SO-3', total: -5 }]);
  });

  test('the connection\'s page has its steps, which hold no login', async () => {
    const gateway = source.cell.client('gateway');
    const connection = await gateway.call(getConnection, { params: { connectionId: source.cellHeld } }, source.cell.as(source.root));
    const setup = await gateway.call(getConnectorSetup, { params: { connectorId: connection.connectorId }, query: { manifestId: connection.manifestId } }, source.cell.as(source.root));
    assert.equal(setup.browser?.signIn.length, 6);
    assert.deepEqual(setup.browser?.objects.map((o) => [o.name, o.steps.length, o.record?.length ?? null, o.writes.map((w) => w.operation)]),
      [['orders', 2, 6, ['create', 'update']], ['exports', 2, null, []]]);
    assert.ok(!JSON.stringify(setup).includes('ledger-secret') && !JSON.stringify(setup).includes(OTP_SEED));
    assert.deepEqual(setup.params.map((p) => p.name), ['branch'], 'a parameter the steps fill in is asked for');
  });

  test('Silo writes the connector from the pages it sees through the agent, then reads it as any other (limit 8)', async () => {
    const { cell, root } = source;
    const fakeMetering = defineService({
      name: 'metering', needs: { redis: ['data'] },
      create: () => ({
        routes: [route(charge, {
          async handle() {
            return { charged: true as const, transactionId: '1', operation: 'connector_generation' as const, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
          },
          resultRef: () => uuidv7(),
          async replay() {
            return { charged: true as const, transactionId: '1', operation: 'connector_generation' as const, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
          },
        })],
      }),
    });
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(inferenceService, 'schema-inference', 'test_app');
    await cell.start(fakeMetering, 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: 'nats://127.0.0.1:1' });
    await cell.start(ontologyService, 'ontology', 'test_app');
    await cell.start(builderService, 'connector-builder', 'test_app');
    const gateway = cell.client('gateway');
    // A system with only web pages, reached through the organisation's agent.
    const drafted = await gateway.call(draftConnector, {
      body: {
        name: 'Ledger pages', slug: `ledger-pages-${uuidv7().slice(-6)}`, provider: 'Example', baseUrl: base,
        documentation: { kind: 'pages' }, sandbox: { name: 'Ledger pages', owningScopeId: cell.scopes['engineering']!, agentPoolId: source.poolId },
      },
    }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.deepEqual([drafted.stage, drafted.status], ['parse', 'completed']);
    await gateway.call(setConnectionSecrets, {
      params: { connectionId: drafted.connectionId }, body: { values: { username: 'clerk', password: 'ledger-secret', otp: OTP_SEED } },
    }, cell.as(root));
    await gateway.call(probeBuild, { params: { connectionId: drafted.connectionId } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    let build = drafted;
    for (let i = 0; i < 1_800 && (build.running || build.stage === 'parse'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      build = await gateway.call(getBuild, { params: { connectionId: drafted.connectionId } }, cell.as(root));
    }
    assert.ok(build.stages.every((st) => st.status !== 'failed'), JSON.stringify(build.stages.map((st) => [st.stage, st.status, st.errors])) + source.logs.slice(-5).join(''));
    // What Silo wrote: the sign-in from the login form (a one-time code field among its fields), each list an object.
    const written = await gateway.call(getManifestVersion, { params: { connectorId: build.connectorId, versionId: build.manifest.id } }, cell.as(root));
    const manifest = manifestSchema.parse(written.document);
    assert.equal(manifest.protocol.kind, 'browser');
    const signIn = manifest.protocol.kind === 'browser' ? manifest.protocol.signIn : [];
    assert.deepEqual(signIn.map((st) => [st.do, 'login' in st ? st.login ?? null : null]),
      [['goto', null], ['fill', 'username'], ['fill', 'password'], ['fill', 'otp'], ['click', null], ['expect', null]]);
    const orders = manifest.objects.find((o) => o.fields.some((f) => f.name === 'order_no'))!;
    assert.deepEqual(orders.fields.map((f) => [f.name, f.type, f.format ?? null]),
      [['order_no', 'string', null], ['customer', 'string', null], ['total', 'number', null], ['placed', 'date', 'dmy'], ['active', 'boolean', null]]);
    assert.deepEqual(orders.identifier, ['order_no']);
    // And reads it, as any connector.
    const read = await cell.client('executor').call(readObject, {
      body: { connectionId: drafted.connectionId, reason: 'probe', step: { object: orders.name, fields: ['order_no', 'total', 'placed'], filters: [{ field: 'order_no', op: 'eq', value: 'SO-1' }], sort: [] } },
    }, cell.as(root));
    assert.deepEqual((read as { rows: unknown[] }).rows, [{ order_no: 'SO-1', total: 1234.5, placed: '2026-12-14' }]);
  });

  test('a login the system does not accept fails at the sign-in step that checks it', async () => {
    await source.setPassword(source.cellHeld, 'not-it');
    await assert.rejects(source.read(source.cellHeld, { object: 'orders', fields: ['id'], filters: [], sort: [] }),
      (error: { code?: string; details?: Record<string, unknown> }) => error.code === 'browser.expectation' && error.details?.['part'] === 'sign_in' && error.details['step'] === 5);
    await source.setPassword(source.cellHeld, 'ledger-secret');
  });
});
