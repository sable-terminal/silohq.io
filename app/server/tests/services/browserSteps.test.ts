// D327: a browser connection's manifest, steps and values, without an agent: the checks at save
// (where steps may go, what they may fill in, the login, every field read), the steps as the agent
// gets them (placeholders filled, a URL's parts encoded), and a page's text read as its field's type.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';
import { filledSteps, originsOf } from '../../src/services/connect-runtime/protocols/browser/browser.protocol.ts';
import { browserStepError } from '../../src/services/connect-runtime/agent.service.ts';
import { displayValue, pageText } from '../../src/utils/displayValue.util.ts';
import { browserManifest } from './browser.helper.ts';

const issuesOf = (doc: unknown) => {
  const parsed = manifestSchema.safeParse(doc);
  if (!parsed.success) return parsed.error.issues.map((i) => i.message);
  return protocolIssues(parsed.data).map((i) => i.code);
};

describe('a browser connection\'s manifest (D327)', () => {
  test('a well-made one passes the schema and the engine\'s checks', () => {
    assert.deepEqual(issuesOf(browserManifest('https://ledger.corp.example/app')), []);
  });

  test('it runs in the agent, against an http(s) address', () => {
    const doc = browserManifest('https://ledger.corp.example');
    assert.ok(issuesOf({ ...doc, transport: { viaAgent: false, baseUrl: 'https://ledger.corp.example' } }).some((m) => String(m).includes('Silo Agent')));
    assert.ok(issuesOf({ ...doc, transport: { viaAgent: true, baseUrl: 'sftp://ledger.corp.example' } }).length > 0);
  });

  test('steps go only where the connection may, and fill in only what their place has', () => {
    const doc = browserManifest('https://ledger.corp.example');
    const withSteps = (steps: unknown[], record?: unknown[]) => {
      const o = doc.objects[0]!;
      return { ...doc, objects: [{ ...o, source: { ...o.source, steps, ...(record === undefined ? {} : { record }) }, pushdown: { filters: [{ field: 'id', ops: ['eq'] }], sort: [] } }] };
    };
    const table = { do: 'table', selector: '#orders', columns: { number: { column: 'Order No' }, customer: { column: 'Customer' }, total: { column: 'Total' },
      placed: { column: 'Placed' }, active: { column: 'Active' } } };
    assert.deepEqual(issuesOf(withSteps([{ do: 'goto', url: 'https://elsewhere.example/orders' }, table])), ['browser.origin_undeclared']);
    assert.deepEqual(issuesOf(withSteps([{ do: 'goto', url: '/orders/{identifier}' }, table])), ['browser.placeholder_scope']);
    assert.deepEqual(issuesOf(withSteps([{ do: 'goto', url: '/orders?b={params.nope}' }, table])), ['browser.param_undeclared']);
    assert.deepEqual(issuesOf(withSteps([{ do: 'goto', url: '/orders' }, { ...table, columns: { number: { column: 'Order No' } } }])),
      ['browser.field_unread', 'browser.field_unread', 'browser.field_unread', 'browser.field_unread']);
    // A record's steps name it.
    assert.ok(issuesOf(withSteps([table], [{ do: 'goto', url: '/order' }, ...doc.objects[0]!.source.record!.slice(1)])).includes('browser.record_unnamed'));
    // A second origin, named, may be gone to.
    assert.deepEqual(issuesOf({ ...withSteps([{ do: 'goto', url: 'https://sso.corp.example/start' }, table]),
      protocol: { ...doc.protocol, origins: ['https://sso.corp.example'] } }), []);
  });

  test('a sign-in reads no records, and the login is typed only where there is one', () => {
    const doc = browserManifest('https://ledger.corp.example');
    assert.deepEqual(issuesOf({ ...doc, protocol: { kind: 'browser', signIn: [{ do: 'read', selector: 'h1', field: 'x' }] } }), ['browser.sign_in_reads']);
    assert.ok(issuesOf({ ...doc, auth: { strategy: 'none', fields: [] } }).includes('browser.login_undeclared'));
    assert.ok(issuesOf({ ...doc, auth: { strategy: 'api_key', fields: [{ name: 'k', kind: 'secret', label: 'Key', location: 'header', key: 'X-Key' }] } })
      .includes('manifest.strategy_unsupported'));
  });

  test('a filter the steps do not carry is not declared as narrowing the source', () => {
    const doc = browserManifest('https://ledger.corp.example', {
      pushdown: { filters: [{ field: 'id', ops: ['eq'] }, { field: 'placed', ops: ['gte'] }, { field: 'total', ops: ['gt'] }], sort: [{ field: 'placed' }] },
    });
    assert.deepEqual(issuesOf(doc), ['browser.pushdown']);
  });

  test('steps are checked for what each needs', () => {
    const doc = browserManifest('https://ledger.corp.example');
    const signIn = (step: unknown) => issuesOf({ ...doc, protocol: { kind: 'browser', signIn: [step] } });
    assert.ok(signIn({ do: 'fill', selector: '#a' }).length > 0);
    assert.ok(signIn({ do: 'fill', selector: '#a', value: 'x', login: 'password' }).length > 0);
    assert.ok(signIn({ do: 'press', key: 'F12' }).length > 0);
    assert.ok(signIn({ do: 'evaluate', script: 'x' }).length > 0);
  });
});

describe('a browser connection\'s writes (D327)', () => {
  const withWrites = (writes: Record<string, unknown>) => browserManifest('https://ledger.corp.example', { writes: { bounds: { maxRows: 10 }, ...writes } });
  const save = [{ do: 'goto', url: '/order/{identifier}/edit' }, { do: 'fill', selector: '#total', value: '{values.total}' }, { do: 'click', selector: 'button' }];

  test('each write sees the system\'s confirmation, reads no table, and reads only the object\'s fields', () => {
    assert.deepEqual(issuesOf(withWrites({ update: { browser: save } })), ['browser.write_unconfirmed']);
    assert.deepEqual(issuesOf(withWrites({ update: { browser: [...save, { do: 'expect', text: 'Saved' }, { do: 'table', selector: 't', columns: { number: { column: 'No' } } }] } })),
      ['browser.write_reads']);
    assert.deepEqual(issuesOf(withWrites({ update: { browser: [...save, { do: 'expect', text: 'Saved' }, { do: 'read', selector: '#x', field: 'nope' }] } })),
      ['browser.write_read_unknown']);
    // A create has no identifier of its own to fill in.
    assert.deepEqual(issuesOf(withWrites({ create: { browser: [...save, { do: 'expect', text: 'Saved' }] } })), ['browser.placeholder_scope']);
  });

  test('a browser write is its steps, and only a browser connection has steps', () => {
    assert.ok(issuesOf(withWrites({ update: { request: { method: 'POST', path: '/x' } } })).some((m) => String(m).includes('browser')));
    assert.ok(issuesOf(withWrites({ custom: [{ name: 'close', browser: [...save, { do: 'expect', text: 'Closed' }] }] })).some((m) => String(m).includes('declares the fields it changes')));
    assert.deepEqual(issuesOf(withWrites({ custom: [{ name: 'close', browser: [...save, { do: 'expect', text: 'Closed' }], changes: ['active'] }] })), []);
  });

  test('a failed record\'s step is counted within its own steps; a record made takes the identifier its steps read', async () => {
    const { browserResults } = await import('../../src/services/connect-runtime/protocols/browser/write.protocol.ts');
    const statements = [{ key: '$sign_in', signIn: true as const, steps: [{}, {}, {}] }, { key: 'a', steps: [{}, {}] }, { key: 'b', steps: [{}, {}, {}] }, { key: 'c', steps: [{}] }];
    const ops = [{ key: 'a', operation: 'create', values: { total: 1 } }, { key: 'b', operation: 'update_partial', identifier: 'SO-2', values: {} },
      { key: 'c', operation: 'delete', identifier: 'SO-3', values: {} }];
    const out = browserResults(statements, ops, 'id', 'number', { rows: [
      { key: 'a', outcome: 'applied', values: { number: 'SO-9' } }, { key: 'b', outcome: 'failed', index: 6, reason: 'expectation' }, { key: 'c', outcome: 'not_attempted' },
    ] });
    assert.deepEqual(out.map((r) => [r.outcome, r.identifier, r.error?.code ?? null, r.browser?.step ?? null]),
      [['applied', 'SO-9', null, null], ['failed', 'SO-2', 'browser.expectation', 1], ['not_attempted', 'SO-3', null, null]]);
  });
});

describe('frames, windows, files and one-time codes (D327 limits)', () => {
  const base = browserManifest('https://ledger.corp.example');
  const signIn = (steps: unknown[]) => issuesOf({ ...base, protocol: { kind: 'browser', signIn: steps } });
  const reads = (steps: unknown[]) => issuesOf({ ...base, objects: [{ ...base.objects[1]!, source: { kind: 'browser', steps } }] });

  test('a frame chain, a window step, and a one-time code typed only where the login holds its secret', () => {
    assert.deepEqual(signIn([{ do: 'click', selector: '#go', frame: ['frame[name=main]', 'frame[name=body]'] }, { do: 'window', which: 'newest' }]), []);
    assert.ok(signIn([{ do: 'click', selector: '#go', frame: [] }]).length > 0);
    assert.ok(signIn([{ do: 'window', which: 'last' }]).length > 0);
    const noOtp = { ...base, auth: { ...base.auth, fields: base.auth.fields.filter((f) => f.role !== 'otp_secret') } };
    assert.ok(protocolIssues(manifestSchema.parse(noOtp)).some((i) => i.code === 'browser.otp_undeclared'));
  });

  test('a read downloads one file and uploads none; a write uploads and downloads none', () => {
    const download = { do: 'download', selector: 'a', format: 'csv' };
    const upload = { do: 'upload', selector: '#doc', name: 'a.csv', content: 'x' };
    assert.deepEqual(reads([{ do: 'goto', url: '/x' }, download]), []);
    assert.deepEqual(reads([download, download]), ['browser.downloads']);
    assert.deepEqual(reads([{ do: 'goto', url: '/x' }, download, upload]), ['browser.upload_place']);
    assert.ok(signIn([download]).includes('browser.sign_in_reads'));
    const writes = (steps: unknown[]) => issuesOf(browserManifest('https://ledger.corp.example', { writes: { bounds: { maxRows: 10 }, update: { browser: steps } } }));
    assert.deepEqual(writes([{ do: 'goto', url: '/order/{identifier}' }, { ...upload, content: '{values.total}' }, { do: 'expect', text: 'Saved' }]), []);
    assert.ok(writes([download, { do: 'expect', text: 'Saved' }]).includes('browser.download_place'));
    assert.ok(issuesOf(browserManifest('https://ledger.corp.example', { writes: { bounds: { maxRows: 10 }, update: { browser: [{ do: 'upload', selector: '#d', name: 'a', content: 'x', contentBase64: 'eA==' }, { do: 'expect', text: 'x' }] } } })).length > 0);
  });
});

describe('reads narrowed at the source (D327, limit 5)', () => {
  const base = browserManifest('https://ledger.corp.example');
  const orders = base.objects[0]!;
  const withRead = (url: string, pushdown: unknown) => issuesOf({ ...base, objects: [{ ...orders, source: { ...orders.source, steps: [{ do: 'goto', url }, orders.source.steps[1]] }, pushdown }] });

  test('each declared filter and sort is carried by the steps, and each carried is declared', () => {
    assert.deepEqual(withRead('/orders?from={filter.placed.gte}&s={sort.placed}', { filters: [{ field: 'placed', ops: ['gte'] }], sort: [{ field: 'placed' }] }), []);
    assert.deepEqual(withRead('/orders', { filters: [{ field: 'placed', ops: ['gte'] }], sort: [] }), ['browser.pushdown']);
    assert.deepEqual(withRead('/orders?from={filter.placed.gt}', { filters: [], sort: [] }), ['browser.pushdown_undeclared']);
    assert.deepEqual(withRead('/orders?s={sort.placed}', { filters: [], sort: [{ field: 'total' }] }), ['browser.pushdown', 'browser.pushdown_undeclared']);
    // An identifier read on its record's own page needs no placeholder.
    assert.deepEqual(withRead('/orders', { filters: [{ field: 'id', ops: ['eq'] }], sort: [] }), []);
    assert.deepEqual(withRead('/orders', { filters: [{ field: 'placed', ops: ['in'] }], sort: [] }), ['browser.pushdown']);
  });

  test('a filter\'s value is written as the page writes it', () => {
    assert.equal(pageText('2026-11-02', 'date', 'dmy'), '02/11/2026');
    assert.equal(pageText('2026-11-02', 'date', 'mdy'), '11/02/2026');
    assert.equal(pageText('2026-11-02T09:30:00.000Z', 'date-time', 'dmy'), '02/11/2026 09:30');
    assert.equal(pageText('2026-11-02', 'date'), '2026-11-02');
    assert.equal(pageText(1234.5, 'number', 'decimal_comma'), '1234,5');
    assert.equal(pageText(null, 'string'), '');
  });

  test('a filter or sort the read does not ask for is left empty', () => {
    const [step] = filledSteps([{ do: 'goto', url: '/orders?from={filter.placed.gte}&s={sort.placed}' }], { params: {} }, 'https://a.example');
    assert.equal(step!['url'], 'https://a.example/orders?from=&s=');
  });
});

describe('the steps as the agent gets them', () => {
  test('placeholders are filled, a URL\'s parts encoded, and nothing is left for the agent to fill but the login', () => {
    const steps = filledSteps([
      { do: 'goto', url: '/order/{identifier}?b={params.branch}' },
      { do: 'fill', selector: '#total', value: '{values.total}' }, { do: 'fill', selector: '#pass', login: 'password' },
      { do: 'check', selector: '#active', checked: '{values.active}' },
      { do: 'expect', selector: '#flash', text: 'Saved {identifier}' },
    ], { params: { branch: 'North & South' }, identifier: 'SO/1', values: { total: 12.5, active: false } }, 'https://ledger.corp.example/app/');
    assert.deepEqual(steps, [
      { do: 'goto', url: 'https://ledger.corp.example/app/order/SO%2F1?b=North%20%26%20South' },
      { do: 'fill', selector: '#total', value: '12.5' }, { do: 'fill', selector: '#pass', login: 'password' },
      { do: 'check', selector: '#active', checked: false },
      { do: 'expect', selector: '#flash', text: 'Saved SO/1' },
    ]);
    assert.throws(() => filledSteps([{ do: 'goto', url: '/x?b={params.missing}' }], { params: {} }, 'https://a.example'), { code: 'browser.param_missing' });
  });

  test('the origins are the base URL\'s and those named', () => {
    const doc = manifestSchema.parse({ ...browserManifest('https://ledger.corp.example:8443/app'), protocol: { kind: 'browser', origins: ['https://sso.corp.example'] } });
    assert.deepEqual(originsOf(doc), ['https://ledger.corp.example:8443', 'https://sso.corp.example']);
  });

  test('a step\'s failure says where, in the sign-in or the object\'s steps, and never the page\'s text', () => {
    const sign = browserStepError('expectation', 4, 5);
    assert.equal(sign.code, 'browser.expectation');
    assert.deepEqual({ ...sign.details }, { step: 4, part: 'sign_in', reason: 'expectation' });
    assert.match(sign.message, /^sign-in step 5 /);
    const http = browserStepError('http_status', 6, 5, 401);
    assert.equal(http.code, 'source.auth');
    assert.deepEqual({ ...http.details }, { step: 1, part: 'steps', reason: 'http_status', status: 401 });
    assert.equal(browserStepError('read_only', 5, 5).category, 'forbidden');
  });
});

describe('a page\'s text, as its field\'s type', () => {
  test('figures as they are written', () => {
    for (const [text, want] of [['£1,234.50', 1234.5], ['(20.00)', -20], ['-3', -3], ['12%', 12], ['USD 7', 7], ['1 234', 1234], ['abc', 'abc'], ['1,23', '1,23']] as const) {
      assert.equal(displayValue(text, 'number'), want, text);
    }
    assert.equal(displayValue('1.234,50 €', 'number', 'decimal_comma'), 1234.5);
    assert.equal(displayValue('  ', 'number'), null);
  });

  test('dates, by their format where the text leaves the order open', () => {
    assert.equal(displayValue('2026-12-14', 'date'), '2026-12-14');
    assert.equal(displayValue('14 Dec 2026', 'date'), '2026-12-14');
    assert.equal(displayValue('December 14, 2026', 'date'), '2026-12-14');
    assert.equal(displayValue('14/12/2026', 'date', 'dmy'), '2026-12-14');
    assert.equal(displayValue('12/14/2026', 'date', 'mdy'), '2026-12-14');
    assert.equal(displayValue('14/12/2026', 'date'), '14/12/2026', 'without a format, a day-first date is left as text');
    assert.equal(displayValue('31/02/2026', 'date', 'dmy'), '31/02/2026');
    assert.equal(displayValue('14/12/2026 09:30', 'date-time', 'dmy'), '2026-12-14T09:30:00.000Z');
    assert.equal(displayValue('14/12/2026 9:30 pm +01:00', 'date-time', 'dmy'), '2026-12-14T20:30:00.000Z');
  });

  test('yes and no', () => {
    assert.equal(displayValue('Yes', 'boolean'), true);
    assert.equal(displayValue('✓', 'boolean'), true);
    assert.equal(displayValue('No', 'boolean'), false);
    assert.equal(displayValue('Maybe', 'boolean'), 'Maybe');
  });
});
