// The editor's widget catalogue against the definition it builds, without a browser: every kind
// the definition allows is offered, and each kind's events are the ones the definition allows.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WIDGET_EVENTS as DEFINED, WIDGET_KINDS } from '../../server/src/contracts/studio/definition.contract.ts';
import { KINDS, WIDGET_EVENTS } from '../src/views/studio/widgetKinds.view.ts';

test('every kind the definition allows is offered, with the events it allows', () => {
  assert.deepEqual(KINDS.map((k) => k.kind).sort(), [...WIDGET_KINDS].sort());
  assert.deepEqual(WIDGET_EVENTS, DEFINED);
});
