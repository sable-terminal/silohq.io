// D327: a session recorded in Chrome's Recorder, as a browser connector's steps: pages under the
// connection's address as paths, typed values kept for the person to see except the login's,
// which are replaced and dropped, a click into a field a fill follows left to the fill, and what
// Silo's steps do not take named. Then put in a manifest, as its sign-in or an object's read.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { convertRecording, fieldNameOf, withRecording } from '../src/utils/browserRecording.util.ts';

// As the Recorder exports it (its JSON format, steps and selectors).
const RECORDED = {
  title: 'Sign in and open the orders',
  steps: [
    { type: 'setViewport', width: 1366, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false, isLandscape: false },
    { type: 'navigate', url: 'https://ledger.corp.example/app/login', assertedEvents: [{ type: 'navigation', url: 'https://ledger.corp.example/app/login', title: 'Ledger' }] },
    { type: 'click', target: 'main', selectors: [['aria/User'], ['#user'], ['xpath///*[@id="user"]'], ['pierce/#user']], offsetX: 20, offsetY: 9 },
    { type: 'change', value: 'clerk', selectors: [['aria/User'], ['#user'], ['xpath///*[@id="user"]'], ['pierce/#user']], target: 'main' },
    { type: 'change', value: 'hunter2!', selectors: [['aria/Password'], ['#pass'], ['xpath///*[@id="pass"]']], target: 'main' },
    { type: 'keyDown', target: 'main', key: 'Enter' },
    { type: 'keyUp', target: 'main', key: 'Enter' },
    { type: 'click', target: 'main', selectors: [['text/Orders']], offsetX: 5, offsetY: 5 },
    { type: 'change', value: 'north', selectors: [['#branch']], target: 'main' },
    { type: 'click', target: 'main', selectors: [['aria/Search[role="button"]'], ['form > button']], offsetX: 5, offsetY: 5 },
    { type: 'waitForElement', selectors: [['#orders']] },
    { type: 'scroll', target: 'main', x: 0, y: 400 },
    { type: 'hover', target: 'main', selectors: [['xpath//html/body/div']] },
    { type: 'click', target: 'main', selectors: [['aria/Only ARIA']], offsetX: 1, offsetY: 1 },
    { type: 'waitForExpression', expression: 'document.title === "Orders"' },
  ],
};

describe('a Chrome recording as a browser connector\'s steps (D327)', () => {
  const converted = convertRecording(RECORDED, 'https://ledger.corp.example/app');

  test('its steps, as Silo\'s', () => {
    assert.deepEqual(converted.steps, [
      { do: 'goto', url: '/login' },
      { do: 'fill', selector: '#user', login: 'username' },
      { do: 'fill', selector: '#pass', login: 'password' },
      { do: 'press', key: 'Enter' },
      { do: 'click', selector: 'a, button, [role="button"], [role="link"], input[type="submit"], input[type="button"], label', text: 'Orders' },
      { do: 'fill', selector: '#branch', value: 'north' },
      { do: 'click', selector: 'form > button' },
      { do: 'wait', selector: '#orders' },
    ]);
    assert.deepEqual(converted.guessed, [{ index: 1, as: 'username' }, { index: 2, as: 'password' }]);
  });

  test('what was typed into the login is nowhere in it', () => {
    assert.equal(JSON.stringify(converted).includes('hunter2'), false);
    assert.equal(JSON.stringify(converted).includes('clerk'), false);
  });

  test('what it left out is named', () => {
    assert.deepEqual(converted.notes, [
      'Left out 1 scrolls (a step scrolls its element into view itself).', 'Left out 1 hovers.', 'Left out 1 scripts.',
      'Left out 1 step the Recorder found only by ARIA or XPath: add it with a CSS selector.',
    ]);
  });

  test('a page elsewhere keeps its whole address; a file that is not a recording is said to be one', () => {
    const other = convertRecording({ steps: [{ type: 'navigate', url: 'https://sso.corp.example/start?x=1' }] }, 'https://ledger.corp.example/app');
    assert.deepEqual(other.steps, [{ do: 'goto', url: 'https://sso.corp.example/start?x=1' }]);
    assert.throws(() => convertRecording({ title: 'x' }), /not a recording/);
  });
});

describe('a recording put in a manifest', () => {
  const steps = [{ do: 'goto', url: '/login' }, { do: 'fill', selector: '#user', login: 'username' }, { do: 'fill', selector: '#pass', login: 'password' }];

  test('as the sign-in of a new browser connector: reached through the agent, its login a user name and a password', () => {
    const doc = withRecording({ identity: { name: 'Ledger', provider: 'Example', version: '0.1.0' }, protocol: { kind: 'rest' }, transport: { viaAgent: false } },
      { baseUrl: 'https://ledger.corp.example', steps, purpose: 'sign_in', object: '', table: '', columns: [] });
    assert.deepEqual(doc['protocol'], { kind: 'browser', signIn: steps });
    assert.deepEqual(doc['transport'], { viaAgent: true, baseUrl: 'https://ledger.corp.example' });
    assert.equal((doc['auth'] as { strategy: string }).strategy, 'username_password');
    assert.deepEqual(doc['identity'], { name: 'Ledger', provider: 'Example', version: '0.1.0' });
  });

  test('as a new object\'s read, from a table\'s columns', () => {
    const base = withRecording(undefined, { baseUrl: 'https://ledger.corp.example', steps, purpose: 'sign_in', object: '', table: '', columns: [] });
    const doc = withRecording(base, {
      baseUrl: 'https://ledger.corp.example', steps: [{ do: 'goto', url: '/orders' }], purpose: 'read', object: 'orders', table: '#orders',
      columns: ['Order No', 'Total (£)'].map((h) => ({ field: fieldNameOf(h), header: h })),
    });
    assert.deepEqual((doc['objects'] as unknown[])[0], {
      name: 'orders', identifier: ['order_no'], fields: [{ name: 'order_no', type: 'string' }, { name: 'total', type: 'string' }],
      source: { kind: 'browser', steps: [{ do: 'goto', url: '/orders' }, { do: 'table', selector: '#orders', columns: { order_no: { column: 'Order No' }, total: { column: 'Total (£)' } } }] },
      pushdown: { filters: [], sort: [] },
    });
    assert.deepEqual((doc['protocol'] as { signIn: unknown }).signIn, steps, 'the sign-in stays');
  });
});
