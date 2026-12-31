// The Workspace computes (ENG-625): Ask works out what a query plan cannot, in a cell with live systems and an ontology,
// the model faked. Four analytical questions, each against an answer worked out by hand from the cell's own records:
// - an investigation: each supplier's share of all units ordered (code over a grouped table; the shares reconcile);
// - an optimised allocation: ten units of restock to the best-rated suppliers, at most four each (the solver);
// - a costed comparison: shipping each supplier's units by air or by sea, the cheaper chosen (code);
// - a forecast: the next order's units by a linear trend over the orders (code).
// Each is run as the asker, checked before it is shown, and kept nowhere but as its sealed computation; worked out again
// on asking, the same. A step that fails for a cause the model can put right is written again with why, in names and
// structure only, never a value read; one that still fails is said plainly, with what was tried, and never shown.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { askQuestion, createThread, getThread, recomputeTurn } from '../../src/contracts/ask/thread.contract.ts';
import { createAskService } from '../../src/routes/ask/index.route.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { codeHint } from '../../src/services/workspace/compute.service.ts';
import { stopSandboxRunner } from '../../src/utils/sandbox.util.ts';
import { DROP_CONNECTION, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let threadId = '';

const ask = (question: string) => r.gateway.call(askQuestion, { params: { threadId }, body: { question, tool: 'answer' } }, r.keyed(r.root));
const ORDERS_IN = { id: 'orders', objectType: 'order', properties: ['order_id', 'supplier_id', 'units'] };
const BY_SUPPLIER = { op: 'aggregate', by: ['supplier_id'], measures: [{ as: 'total_units', fn: 'sum', column: 'units' }] };
const SORTED = { op: 'sort', by: [{ column: 'supplier_id', direction: 'asc' }] };
const draft = (purpose: string, steps: unknown[], checks: unknown[] = [], units: unknown[] = [], inputs: unknown[] = [ORDERS_IN], visual?: unknown) =>
  ({ purpose, inputs, steps, checks, units, ...(visual === undefined ? {} : { visual }) });
const BARS = 'def main(input):\n    bars = "".join(f\'<rect x="0" y="{i * 20}" width="{r["share"] * 300}" height="16"/>\' for i, r in enumerate(input["rows"]))\n'
  + '    return {"html": f\'<svg viewBox="0 0 300 {len(input["rows"]) * 20}">{bars}</svg>\', "css": "rect { fill: steelblue; }"}\n';

const SHARES = 'def main(rows):\n    whole = sum(r["total_units"] for r in rows)\n    return [dict(r, share=r["total_units"] / whole) for r in rows]\n';
const SHARES_BROKEN = 'def main(rows):\n    whole = sum(r["unit"] for r in rows)\n    return [dict(r, share=r["total_units"] / whole) for r in rows]\n';
const COSTS = 'def main(rows):\n    out = []\n    for r in rows:\n        air = 10 * r["total_units"] + 15\n        sea = 4 * r["total_units"] + 50\n'
  + '        out.append(dict(r, air_cost=air, sea_cost=sea, cheaper="air" if air < sea else "sea"))\n    return out\n';
const TREND = 'def main(rows):\n    ys = [r["units"] for r in sorted(rows, key=lambda r: r["order_id"])]\n    n = len(ys)\n    xs = list(range(1, n + 1))\n'
  + '    mx = sum(xs) / n\n    my = sum(ys) / n\n    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)\n'
  + '    a = my - b * mx\n    return [{"next_order": n + 1, "forecast_units": round(a + b * (n + 1), 6)}]\n';

before(async () => {
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    { definition: createWorkspaceService(), name: 'workspace' },
    { definition: createAskService({ documents: null }), name: 'ask' },
  ], { standInRoles: ['compile', 'compile_advanced'] });
  // Enough tokens for every compile here, each charged as an advanced compile.
  await r.cell.migrate.query('update billing.token_balances set purchased_remaining = 100000 where membership_id = $1', [r.root.membershipId]);
  threadId = (await r.gateway.call(createThread, { body: {} }, r.keyed(r.root))).id;
});

after(async () => {
  await r?.close();
  // The warm sandbox runner shares this process's output: stopped, the test runner is not left waiting on it.
  stopSandboxRunner();
});

describe('Ask works out what a plan cannot (ENG-625)', () => {
  test('an investigation: each supplier\'s share of all units, checked (the shares from 0 to 1, the units reconciled with the orders read), and said where it came from', async () => {
    const asked = r.modelRequests.length;
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' }, draft('Each supplier\'s share of all units ordered', [
      BY_SUPPLIER, { op: 'code', language: 'python', source: SHARES, seconds: 10 }, SORTED,
    ], [
      { kind: 'every_row', name: 'Shares are from 0 to 1', cel: 'share >= 0.0 && share <= 1.0' },
      { kind: 'reconciles', name: 'Every unit is counted once', column: 'total_units', input: { id: 'orders', column: 'units' } },
      { kind: 'rows', name: 'One row for each supplier ordered from', min: 1 },
    ], [{ column: 'total_units', unit: 'count' }, { column: 'share', unit: 'ratio' }], [ORDERS_IN], { language: 'python', source: BARS }));
    const { turn } = await ask('What share of all units has each supplier had?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    const c = turn.computation!;
    const { visual, ...result } = c.result!;
    assert.deepEqual(result, { columns: ['supplier_id', 'total_units', 'share'], rows: [['s01', 7, 0.5], ['s02', 5, 5 / 14], ['s03', 2, 1 / 7]], total: 3 });
    // Its picture, drawn in the sandbox from the result: three bars, half the width for the half share.
    assert.match(visual!.html, /^<svg viewBox="0 0 300 60"><rect x="0" y="0" width="150.0" height="16"\/>/);
    assert.equal(visual!.css, 'rect { fill: steelblue; }');
    assert.deepEqual(c.checks.map((x) => [x.name, x.passed]), [
      ['Every figure is a number', true], ['total_units is count', true], ['share is ratio', true],
      ['Shares are from 0 to 1', true], ['Every unit is counted once', true], ['One row for each supplier ordered from', true], ['A picture of it', true],
    ]);
    assert.equal(c.attempts.length, 1);
    assert.equal(c.inputs[0]!.objectTypeId, r.type('order').id);
    assert.ok(c.connectionIds.length > 0, 'where its figures came from');
    assert.equal(c.codeRuns[0]!.language, 'python');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 2, 'whether it needs working out, then the computation');
    assert.ok(sent[1]!.includes('Write the computation'));
    assert.ok(!sent.join('').includes('Acme'), 'never a record value');

    // Kept as its computation, sealed; its result never kept: worked out again on asking, the same.
    const thread = await r.gateway.call(getThread, { params: { threadId } }, r.cell.as(r.root));
    const kept = thread.turns.find((t) => t.id === turn.id)!;
    assert.equal(kept.computation?.result, null);
    assert.equal(kept.computation?.purpose, 'Each supplier\'s share of all units ordered');
    const again = await r.gateway.call(recomputeTurn, { params: { threadId, sequence: turn.sequence } }, r.cell.as(r.root));
    assert.deepEqual(again.computation.result, c.result);
    const { rows } = await r.cell.migrate.query('select result_ref, manifest_id, computation is not null as sealed from workspace.ask_turns where id = $1', [turn.id]);
    assert.deepEqual(rows[0], { result_ref: null, manifest_id: null, sealed: true });
  });

  test('ENG-834: a question the model says no plan can answer is worked out instead of refused', async () => {
    const asked = r.modelRequests.length;
    r.modelReplies.push({ outcome: 'unanswerable', reason: 'needs_values' }, draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [
      { kind: 'rows', name: 'One row for each supplier ordered from', min: 1 },
    ], [{ column: 'total_units', unit: 'count' }]));
    const { turn } = await ask('How many units has each supplier had, all told?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing]));
    assert.deepEqual(turn.computation!.result!.rows, [['s01', 7], ['s02', 5], ['s03', 2]]);
    assert.equal(r.modelRequests.length - asked, 2, 'the plan refused, then the computation written');
  });

  test('ENG-839: a computation written out of shape is asked again, told where; a model not reached is asked once more', async () => {
    const good = draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [], [{ column: 'total_units', unit: 'count' }]);
    let asked = r.modelRequests.length;
    // Steps missing: out of the computation's structure.
    r.modelReplies.push({ outcome: 'unanswerable', reason: 'needs_values' }, { purpose: 'Each supplier\'s units ordered', inputs: [ORDERS_IN] }, good);
    let { turn } = await ask('All told, how many units has each supplier had from us?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing]));
    assert.deepEqual(turn.computation!.result!.rows, [['s01', 7], ['s02', 5], ['s03', 2]]);
    assert.equal(r.modelRequests.length - asked, 3, 'the plan refused, the computation out of shape, then written again');
    assert.match(JSON.stringify(r.modelRequests.at(-1)!.body), /did not match the required structure/, 'told it was out of shape');

    // The model not reached, writing the computation: asked once more, and answered.
    asked = r.modelRequests.length;
    r.modelReplies.push({ outcome: 'unanswerable', reason: 'needs_values' }, DROP_CONNECTION, good);
    ({ turn } = await ask('Over everything ordered, how many units has each supplier had?'));
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing]));
    assert.equal(r.modelRequests.length - asked, 3, 'the plan refused, the model not reached, then asked again');

    // Planning: the model not reached is asked once more, not said to be unavailable.
    asked = r.modelRequests.length;
    r.modelReplies.push(DROP_CONNECTION, { outcome: 'unanswerable', reason: 'needs_values' }, good);
    ({ turn } = await ask('Each supplier: the total of units they have had, everything ordered?'));
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing]));
    assert.equal(r.modelRequests.length - asked, 3, 'the plan asked twice, then the computation written');
  });

  test('ENG-839: a plan still naming what the vocabulary does not have once told is worked out instead', async () => {
    const misnamed = { outcome: 'plan', plan: { nodes: [{ objectType: 'order' }], select: [{ node: 0, property: 'units_by_supplier' }] } };
    const asked = r.modelRequests.length;
    r.modelReplies.push(misnamed, misnamed, draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [], [{ column: 'total_units', unit: 'count' }]));
    const { turn } = await ask('How many units in all for each supplier we order from?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing]));
    assert.deepEqual(turn.computation!.result!.rows, [['s01', 7], ['s02', 5], ['s03', 2]]);
    assert.equal(r.modelRequests.length - asked, 3, 'planned, corrected once, then worked out');
  });

  test('ENG-842: a value no record holds is worked out, and a stand-in that finds nothing is refused as the plan was, never "none"', async () => {
    const s99 = { outcome: 'plan', plan: { nodes: [{ objectType: 'order', filters: [{ property: 'supplier_id', op: 'eq', value: 's99' }] }], select: [{ node: 0, property: 'order_id' }] } };
    const asked = r.modelRequests.length;
    // The plan, told where the value is held, the same again; then worked out, and its computation finds nothing.
    r.modelReplies.push(s99, s99, draft('Orders from supplier s99', [{ op: 'filter', cel: 'supplier_id == "s99"' }]));
    const { turn } = await ask('Which orders came from supplier s99?');
    assert.deepEqual([turn.outcome, turn.refusalReason], ['refusal', 'no_match'], JSON.stringify(turn.computation?.result ?? null));
    assert.equal(r.modelRequests.length - asked, 3, 'planned, told where values are held, then worked out');
  });

  test('ENG-842: a check over a column the result lacks is written again told the result\'s columns', async () => {
    const good = draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [], [{ column: 'total_units', unit: 'count' }]);
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' },
      draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [{ kind: 'every_row', name: 'Shares are positive', cel: 'share > 0' }]), good);
    const { turn } = await ask('Units ordered from each supplier, all told, please?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    assert.match(JSON.stringify(r.modelRequests.at(-1)!.body), /The result's columns are supplier_id, total_units/);
  });

  test('ENG-846: a result with no rows passes the checks it has nothing to apply to, written once', async () => {
    const NONE = 'def main(rows):\n    return []\n';
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' }, draft('Orders for over a thousand units', [{ op: 'code', language: 'python', source: NONE, seconds: 10 }],
      [{ kind: 'every_row', name: 'Each order is named', cel: 'order_id != ""' }], [{ column: 'order_id', unit: 'text' }]));
    const { turn } = await ask('Which orders were for more than a thousand units?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    assert.equal(turn.computation!.result!.total, 0);
    assert.equal(turn.computation!.attempts.length, 1, 'not written again');
  });

  test('ENG-839: a column named that is not at its step is written again told the columns that are, where Silo made them', async () => {
    const good = draft('Each supplier\'s units ordered', [BY_SUPPLIER, SORTED], [], [{ column: 'total_units', unit: 'count' }]);
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' }, draft('Each supplier\'s units ordered', [BY_SUPPLIER, { op: 'select', columns: [{ from: 'supplier_id' }, { from: 'units' }] }]), good);
    let { turn } = await ask('Which supplier has had how many units, in total?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    assert.match(turn.computation!.attempts[0]!.failure!.message, /there is no column units at this step$/, 'the person is told the column, not a list');
    assert.match(JSON.stringify(r.modelRequests.at(-1)!.body), /there is no column units at this step; the columns at this step are supplier_id, total_units/);

    // ENG-842: after code, which may name a column after a value it read, only the names the computation's own text holds
    // are said: here code made a column of each supplier's id, which never reaches the model.
    const BY_ID = 'def main(rows):\n    out = {"kind": "units"}\n    for r in rows:\n        out[r["supplier_id"]] = r["total_units"]\n    return [out]\n';
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' },
      draft('Each supplier\'s units, across', [BY_SUPPLIER, { op: 'code', language: 'python', source: BY_ID, seconds: 10 }, { op: 'select', columns: [{ from: 'portion' }] }]), good);
    ({ turn } = await ask('What portion of all units has each supplier had?'));
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    const repair = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.match(repair, /there is no column portion at this step; the columns at this step are kind/);
    assert.doesNotMatch(repair, /s01|s02|s03/, 'a value read never reaches the model as a column name');
  });

  test('an optimised allocation: ten units to the best-rated suppliers, at most four each, proven optimal', async () => {
    r.modelReplies.push({ outcome: 'compute', needs: 'optimisation' }, draft('Ten units of restock to the best-rated suppliers, at most four each', [
      { op: 'filter', cel: 'rating != null && rating < 50' },
      { op: 'optimise', as: 'units', key: [], type: 'integer', lower: '0', upper: '4', objective: { sense: 'maximise', coefficient: 'rating' },
        constraints: [{ name: 'restock', group: [], op: '<=', rhs: '10' }], seconds: 10 },
      { op: 'compute', as: 'weighted', cel: 'units * rating' },
    ], [
      { kind: 'every_row', name: 'At most four to any supplier', cel: 'units >= 0 && units <= 4' },
    ], [{ column: 'units', unit: 'count' }], [{ id: 'suppliers', objectType: 'supplier', properties: ['name', 'rating'] }]));
    const { turn } = await ask('How should I split ten units of restock across suppliers to favour the best-rated, at most four each?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    const result = turn.computation!.result!;
    const at = (c: string) => result.columns.indexOf(c);
    // One decision for each supplier (no key: some names are withheld, so a name would merge suppliers).
    const given = result.rows.filter((row) => (row[at('units')] as number) > 0);
    assert.equal(given.reduce((n, row) => n + (row[at('units')] as number), 0), 10, 'all ten given');
    assert.equal(given.reduce((n, row) => n + (row[at('weighted')] as number), 0), 120, 'the best there is: every unit to a supplier rated 12');
    assert.ok(given.every((row) => row[at('rating')] === 12));
    assert.deepEqual(turn.computation!.checks.find((x) => x.name === 'The plan for units is optimal'), { name: 'The plan for units is optimal', passed: true, must: false, detail: 'proven optimal by the solver' });
  });

  test('a costed comparison: each supplier\'s units by air or by sea, the cheaper chosen', async () => {
    r.modelReplies.push({ outcome: 'compute', needs: 'comparison' }, draft('Shipping each supplier\'s units by air (£10 a unit, £15 a shipment) or sea (£4 a unit, £50)', [
      BY_SUPPLIER, { op: 'code', language: 'python', source: COSTS, seconds: 10 }, SORTED,
    ], [{ kind: 'every_row', name: 'The cheaper is the cheaper', cel: '(cheaper == "air") == (air_cost < sea_cost)' }],
    [{ column: 'air_cost', unit: 'money' }, { column: 'sea_cost', unit: 'money' }]));
    const { turn } = await ask('For each supplier, is it cheaper to bring their units in by air at £10 a unit plus £15, or by sea at £4 a unit plus £50?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    assert.deepEqual(turn.computation!.result!.rows, [['s01', 7, 85, 78, 'sea'], ['s02', 5, 65, 70, 'air'], ['s03', 2, 35, 58, 'air']]);
  });

  test('a forecast: the next order\'s units by a linear trend over the orders', async () => {
    r.modelReplies.push({ outcome: 'compute', needs: 'forecast' }, draft('The next order\'s units, by a straight-line trend over the orders so far', [
      { op: 'code', language: 'python', source: TREND, seconds: 10 },
    ], [{ kind: 'rows', name: 'One forecast', min: 1, max: 1 }], [{ column: 'forecast_units', unit: 'number' }]));
    const { turn } = await ask('By the trend so far, how many units will the next order be?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    // Orders 4, 3, 5, 2: y = 4.5 - 0.4x, so order 5 is 2.5.
    assert.deepEqual(turn.computation!.result!.rows, [[5, 2.5]]);
  });

  test('code that fails is written again with why (its line and the error, never a value), and shown only once it passes', async () => {
    const asked = r.modelRequests.length;
    const checks = [{ kind: 'reconciles', name: 'Every unit is counted once', column: 'total_units', input: { id: 'orders', column: 'units' } }];
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' },
      draft('Each supplier\'s share of all units', [BY_SUPPLIER, { op: 'code', language: 'python', source: SHARES_BROKEN, seconds: 10 }, SORTED], checks),
      draft('Each supplier\'s share of all units', [BY_SUPPLIER, { op: 'code', language: 'python', source: SHARES, seconds: 10 }, SORTED], checks));
    const { turn } = await ask('And each supplier\'s share again, please?');
    assert.equal(turn.outcome, 'answer', JSON.stringify([turn.refusalReason, turn.narrowing, turn.computation?.attempts]));
    assert.deepEqual(turn.computation!.attempts.map((a) => [a.attempt, a.failure?.class ?? null, a.failure?.step ?? null]), [[1, 'implementation', 2], [2, null, null]]);
    assert.match(turn.computation!.attempts[0]!.failure!.message, /KeyError/);
    const repair = JSON.stringify(r.modelRequests.slice(asked)[2]!.body);
    assert.ok(repair.includes('Why it failed (attempt 1, implementation)'), 'its class, to act on its cause');
    assert.ok(repair.includes('with KeyError'), 'the kind of error');
    assert.ok(repair.includes('The previous attempt'), 'its own draft');
    assert.equal(turn.computation!.result!.rows.length, 3);
  });

  test('one whose checks still fail is said plainly, with what was tried, and never shown; one that cannot be put right is not written again', async () => {
    const wrong = draft('Units by supplier', [BY_SUPPLIER], [{ kind: 'reconciles', name: 'Twice the units', column: 'total_units', input: { id: 'orders', column: 'units' }, tolerance: 0 }]);
    // The check is wrong (it could never hold with these steps): each attempt says so, and the third is the last.
    const broken = { ...wrong, steps: [BY_SUPPLIER, { op: 'compute', as: 'doubled', cel: 'total_units * 2' }, { op: 'select', columns: [{ from: 'supplier_id' }, { from: 'doubled', as: 'total_units' }] }] };
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' }, broken, broken, broken);
    const { turn } = await ask('Units by supplier, doubled, reconciled with the orders?');
    assert.deepEqual([turn.outcome, turn.refusalReason], ['refusal', 'computation_failed']);
    const c = turn.computation!;
    assert.equal(c.result, null, 'never shown');
    assert.deepEqual(c.attempts.map((a) => a.failure?.class), ['design', 'design', 'design']);
    assert.match(c.attempts[2]!.failure!.message, /Twice the units \(total_units totals 28, but orders\.units read totals 14\)/, 'the person is told the figures');
    const hints = r.modelRequests.slice(-2).map((m) => JSON.stringify(m.body));
    assert.ok(hints.every((h) => h.includes('does not equal the total of orders.units as read') && !h.includes('28')), 'the model is told what failed, never the figures');

    // A part of Silo it needs is not here (Rust needs the container tier, which this cell has not): said at once, not written again.
    const asked = r.modelRequests.length;
    r.modelReplies.push({ outcome: 'compute', needs: 'calculation' }, draft('Units by supplier, in Rust', [BY_SUPPLIER, { op: 'code', language: 'rust', source: 'fn main(rows: Value) -> Value {\n    rows\n}\n', seconds: 10 }]));
    const infra = await ask('Units by supplier, worked out in Rust?');
    assert.deepEqual([infra.turn.outcome, infra.turn.computation!.attempts.map((a) => a.failure?.class)], ['refusal', ['infrastructure']]);
    assert.match(infra.turn.computation!.attempts[0]!.failure!.message, /container tier/);
    assert.equal(r.modelRequests.length - asked, 2, 'no repair asked of the model');
  });

  test('a code fault is told to the model by its line and kind; its detail only where every word quoted is the code\'s own', () => {
    const source = 'def main(rows):\n    return [r["unit"] for r in rows]\n';
    assert.equal(codeHint('the code failed at line 2: KeyError: \'unit\' (it printed last: Acme 4)', source), 'the code failed at line 2 with KeyError: \'unit\'');
    assert.equal(codeHint('the code failed at line 2: ValueError: could not convert string to float: \'Acme Ltd\'', source), 'the code failed at line 2 with ValueError');
    assert.equal(codeHint('the code failed at line 2: ZeroDivisionError: division by zero', source), 'the code failed at line 2 with ZeroDivisionError');
    assert.equal(codeHint('the code ran past its 10 s limit', source), 'the code ran past its 10 s limit');
  });
});
