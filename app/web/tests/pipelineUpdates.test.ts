// C.H.A.O.S stage 10 (ENG-646, D442): how a pipeline's updates from proven links are said. Pure: plain words, the next
// step marked, what the checks found in counts and totals, and the owner's limits.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { changeWords, checkLines, limitsWords, linkWords, nextStep, reasonWords, UPDATE_STATUS, type PipelineUpdate } from '../src/views/studio/pipelineUpdateWords.view.ts';

const checks: NonNullable<PipelineUpdate['checks']> = {
  link: { holds: true, state: 'validated', validationId: '01a28abd-ddbb-725d-ba70-9abd15ca2ae6', statement: 'every value tested was found' },
  pipeline: {
    ran: true, failure: null, rows: { before: 4, after: 4 }, join: { into: 400, out: 400 }, multiplied: false, sameColumns: true, readsMore: [], complete: true,
    totals: [{ column: 'total', before: 9475, after: 9985 }],
  },
  limits: null, withinLimits: false, readOnly: true, requirements: 0, exact: true, ambiguous: false, automatic: false, checkedAs: 'owner', checkedAt: '2026-12-18T20:00:00Z',
};
const update: PipelineUpdate = {
  id: '01a28abd-ddbb-725d-ba70-9abd15ca2ae7', pipelineId: '01a28abd-ddbb-725d-ba70-9abd15ca2ae8', fromVersion: 1, toVersion: null, step: 0,
  change: { from: [['supplier_name', 'name']], to: [['supplier_code', 'supplier_code']] }, reason: 'improve',
  link: { patternId: '01a28abd-ddbb-725d-ba70-9abd15ca2ae6', holder: { object: 'orders', field: 'supplier_code' }, target: { object: 'suppliers', field: 'supplier_code' } },
  status: 'waiting', why: 'you have set no limits for updates Silo may make on its own', checks, decidedBy: null, decidedAt: null, createdAt: '2026-12-18T20:00:00Z',
};

describe('updates from proven links (stage 10)', () => {
  test('why it is offered, the join before and after, and the link, in plain words', () => {
    assert.match(reasonWords(update), /has not proven/);
    assert.match(reasonWords({ reason: 'correct' }), /do not link/);
    assert.equal(changeWords(update), 'Step 1 joins on supplier_name = name; it would join on supplier_code = supplier_code');
    assert.equal(linkWords(update), 'orders.supplier_code to suppliers.supplier_code');
    assert.equal(linkWords({ link: { ...update.link, holder: null, target: null } }), 'a link Silo proved');
  });

  test('the next step is marked: check it, then decide; nothing once decided', () => {
    assert.deepEqual(['checking', 'waiting', 'released', 'approved', 'declined', 'blocked', 'superseded'].map((s) => nextStep({ status: s as PipelineUpdate['status'] })),
      ['check', 'decide', null, null, null, null, null]);
    assert.equal(UPDATE_STATUS.released.label, 'Made by Silo');
    assert.equal(UPDATE_STATUS.blocked.tone, 'danger');
  });

  test('what the checks found, in counts and totals: double counting, more read and columns that change said', () => {
    assert.deepEqual(checkLines(checks), [
      'The link holds: tested against the records', 'Rows it gives: 4 now, 4 after', 'Total of total: 9,475 now, 9,985 after',
      'The changed join: 400 rows in, 400 out', 'Checked as you',
    ]);
    const bad = checkLines({ ...checks, checkedAs: 'schedule', pipeline: { ...checks.pipeline, join: { into: 400, out: 408 }, multiplied: true, sameColumns: false, readsMore: ['site_id'] } });
    assert.ok(bad.includes('It would count records more than once') && bad.includes('Its columns would change') && bad.includes('It would also read site_id'));
    assert.equal(bad.at(-1), 'Checked by its schedule, as you would');
    assert.deepEqual(checkLines({ ...checks, link: { ...checks.link, holds: false }, pipeline: { ...checks.pipeline, ran: false, failure: null } }), ['The link does not hold now']);
  });

  test('the owner\'s limits: off says every update waits; on says how far results may move', () => {
    assert.equal(limitsWords(null), 'Off: every update waits for you');
    assert.match(limitsWords({ rowsPercent: 10, totalsPercent: 2 }), /rows move no more than 10% and each total no more than 2%/);
  });
});
