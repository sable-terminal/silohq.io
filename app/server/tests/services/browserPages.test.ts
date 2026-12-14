// D327, limit 8: a browser connector written from a system's pages, from their outlines: the
// sign-in from the login form, the lists from the menus, each table an object with its fields
// named from its headers and typed from its cells, paths written under the connection's address.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import type { PageOutline } from '../../src/contracts/connect-runtime/browserOutline.contract.ts';
import { candidatePages, manifestFrom, objectsFrom, shapeOf, signInFrom, stepPath, type OutlinedPage } from '../../src/services/connector-builder/pages.service.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';

const BASE = 'https://erp.corp.example/app';
const page = (p: Partial<PageOutline>): OutlinedPage => ({
  title: '', path: '/app/', headings: [], forms: [], links: [], buttons: [], tables: [], frames: [], frameOutlines: [], ...p,
});
const field = (selector: string, type: string, name: string, label = '') => ({ selector, tag: 'input', type, name, label, required: false, visible: true });

const LOGIN = page({
  path: '/app/login',
  forms: [{ selector: '#f', method: 'post', action: '/app/login', fields: [field('#remember', 'checkbox', 'remember'), field('#user', 'text', 'user', 'User name'),
    field('#pass', 'password', 'pass', 'Password'), field('#code', 'text', 'code', 'Authenticator code')], submits: [{ selector: '#go', text: 'Sign in' }] }],
});
const HOME = page({ path: '/app/', links: [
  { selector: 'a:nth-of-type(1)', text: 'Orders', href: '/app/orders' }, { selector: 'a:nth-of-type(2)', text: 'Sign out', href: '/app/logout' },
  { selector: 'a:nth-of-type(3)', text: 'Elsewhere', href: 'https://other.example/x' }, { selector: 'a:nth-of-type(4)', text: 'Parts', href: '/parts' },
] });
const ORDERS = page({
  path: '/app/orders', title: 'Orders',
  tables: [{
    selector: '#orders', headers: ['Order No', 'Customer', 'Total', 'Placed', 'Active', ''], rows: 3, linked: [true, false, false, false, false, false],
    sample: [['SO-1', 'Acme', '£1,234.50', '14/12/2026', 'Yes', 'Edit'], ['SO-2', 'Brill', '£20.00', '01/11/2026', 'No', 'Edit'], ['SO-3', 'Cobalt', '(5.00)', '02/11/2026', 'Yes', 'Edit']],
    next: { selector: 'a.next', text: 'Next' },
  }],
});

describe('a connector written from a system\'s pages (D327, limit 8)', () => {
  test('the sign-in from the form with a password field: its user, password and code fields, its button, then the password field gone', () => {
    const signIn = signInFrom([HOME, LOGIN], BASE)!;
    assert.equal(signIn.otp, true);
    assert.deepEqual(signIn.steps, [
      { do: 'goto', url: '/login' }, { do: 'fill', selector: '#user', login: 'username' }, { do: 'fill', selector: '#pass', login: 'password' },
      { do: 'fill', selector: '#code', login: 'otp' }, { do: 'click', selector: '#go' }, { do: 'expect', selector: '#pass', gone: true, timeoutMs: 15_000 },
    ]);
    assert.equal(signInFrom([HOME], BASE), undefined, 'no login form, no sign-in');
  });

  test('the pages its menus lead to: its own origin\'s, never signing out, paths under the connection\'s address', () => {
    assert.deepEqual(candidatePages([HOME], BASE), [{ path: '/orders', text: 'Orders' }, { path: 'https://erp.corp.example/parts', text: 'Parts' }]);
    assert.equal(stepPath('https://erp.corp.example', '/x?y=1'), '/x?y=1');
    assert.equal(stepPath(BASE, '/app'), '/');
  });

  test('each column typed from its cells as the page shows them', () => {
    assert.deepEqual(shapeOf(['£1,234.50', '(5.00)']), { type: 'number' });
    assert.deepEqual(shapeOf(['12', '7']), { type: 'integer' });
    assert.deepEqual(shapeOf(['14/12/2026', '01/11/2026']), { type: 'date', format: 'dmy' });
    assert.deepEqual(shapeOf(['12/14/2026', '11/01/2026']), { type: 'date', format: 'mdy' });
    assert.deepEqual(shapeOf(['2026-12-14']), { type: 'date' });
    assert.deepEqual(shapeOf(['Yes', 'No']), { type: 'boolean' });
    assert.deepEqual(shapeOf(['1', '0']), { type: 'integer' });
    assert.deepEqual(shapeOf(['Acme', '']), { type: 'string' });
  });

  test('a table an object: fields from its headers, an unnamed column left out, its identifier the column that names each row once, its pager', () => {
    const { objects, notes } = objectsFrom([{ ...ORDERS, linkText: 'Orders' }, ORDERS], BASE);
    assert.equal(objects.length, 1, 'the same table on another page is one object');
    assert.deepEqual(notes, []);
    const [o] = objects;
    assert.deepEqual([o!.name, o!.identifier], ['orders', ['order_no']]);
    assert.deepEqual(o!.fields.map((f) => [f.name, f.type, f.format ?? null]),
      [['order_no', 'string', null], ['customer', 'string', null], ['total', 'number', null], ['placed', 'date', 'dmy'], ['active', 'boolean', null]]);
    assert.deepEqual(o!.source.steps[1], {
      do: 'table', selector: '#orders', next: { selector: 'a.next' },
      columns: { order_no: { column: 'Order No' }, customer: { column: 'Customer' }, total: { column: 'Total' }, placed: { column: 'Placed' }, active: { column: 'Active' } },
    });
  });

  test('what it writes is a manifest the registry takes, its login a user name and password (and a code where the form asks)', () => {
    const { objects } = objectsFrom([{ ...ORDERS, linkText: 'Orders' }], BASE);
    const doc = manifestFrom({ name: 'ERP', provider: 'Example', version: '0.1.0' }, BASE, signInFrom([LOGIN], BASE), objects);
    const parsed = manifestSchema.parse(doc);
    assert.deepEqual(protocolIssues(parsed), []);
    assert.deepEqual(parsed.auth.fields.map((f) => f.role), ['username', 'password', 'otp_secret']);
    const open = manifestSchema.parse(manifestFrom({ name: 'ERP', provider: 'Example', version: '0.1.0' }, BASE, undefined, objects));
    assert.equal(open.auth.strategy, 'none');
  });
});
