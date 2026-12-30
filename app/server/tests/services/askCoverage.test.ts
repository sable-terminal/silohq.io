// ENG-783: what a plan must carry of the question (every number; a negation said), and how a person's words match a
// system's text in an equality. Pure functions: no cell.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { QueryPlan } from '../../src/contracts/planner/plan.contract.ts';
import { alternatives, appliedComparisons, calculationNode, leftOut, listed, named, namesIn, rooted, withHoppedNodes } from '../../src/services/compile/modelPlan.service.ts';
import { sameWords } from '../../src/services/executor/execute.service.ts';
import { difficultyOf } from '../../src/services/compile/difficulty.service.ts';

const plan = (extra: Partial<QueryPlan> = {}): QueryPlan => ({
  schemaVersion: '1', ontologyVersionId: '00000000-0000-7000-8000-000000000001', nodes: [{ objectTypeId: '00000000-0000-7000-8000-000000000002', filters: [] }],
  hops: [], select: [], sort: [], extract: [], distinct: [], ...extra,
} as QueryPlan);

describe('what a plan carries of the question (ENG-783)', () => {
  test('a number the question holds and the plan does not use is left out; one used as a value, a limit or a period is not', () => {
    assert.deepEqual(leftOut('List the invoices paid more than 10 days late', plan(), {})?.numbers, ['10']);
    assert.equal(leftOut('List the invoices paid more than 10 days late', plan(), { p1: 10 }), undefined);
    assert.equal(leftOut('Who are our top 3 customers?', plan({ limit: 3 }), {}), undefined);
    assert.equal(leftOut('Jobs opened in the last 180 days', plan({ nodes: [{ objectTypeId: '00000000-0000-7000-8000-000000000002', filters: [],
      period: { asWritten: 'the last 180 days', expression: { kind: 'trailing', unit: 'day', count: 180 } } }] } as never), {}), undefined);
    assert.equal(leftOut('Spend in 2026 by supplier', plan(), { p1: '2026-01-01', p2: '2027-01-01' }), undefined, 'a year a date covers');
    assert.equal(leftOut('Orders over 5,000', plan(), { p1: 5000 }), undefined, 'a number written with a comma');
    assert.equal(leftOut('Details of INV-90002', plan(), { p1: 'INV-90002' }), undefined, 'digits in an identifier given');
  });

  test('a question saying never, without or no needs a plan that says so', () => {
    assert.equal(leftOut('Which customers have never been invoiced?', plan(), {})?.negation, true);
    const excluded = plan({ nodes: [{ objectTypeId: '00000000-0000-7000-8000-000000000002', filters: [] }, { objectTypeId: '00000000-0000-7000-8000-000000000003', filters: [], excluded: true }] } as never);
    assert.equal(leftOut('Which customers have never been invoiced?', excluded, {}), undefined);
    assert.equal(leftOut('Suppliers without a contract', plan({ nodes: [{ objectTypeId: '00000000-0000-7000-8000-000000000002', filters: [{ property: '00000000-0000-7000-8000-000000000004', op: 'is_null' }] }] } as never), {}), undefined);
    assert.equal(leftOut('How many orders are open?', plan(), {}), undefined, 'nothing negated');
  });

  test('a share asked for as the answer needs one; a number with a percent is a value to compare with', () => {
    assert.equal(leftOut('What percentage of orders were late?', plan(), {})?.share, true);
    assert.equal(leftOut('Which vendors send more than 70% of their supply to one region?', plan(), { p1: 70 }), undefined);
  });

  test('a share the question never asks for is left out of nothing, and said', () => {
    const ratio = plan({ aggregate: { groupBy: [], measures: [{ fn: 'sum', node: 0, property: '00000000-0000-7000-8000-0000000000a1', as: 'v' }, { fn: 'sum', node: 0, property: '00000000-0000-7000-8000-0000000000a2', as: 'q' }],
      shares: [{ as: 'v_per_q', of: 'v', per: 'q', name: 'value per quantity' }] } } as never);
    assert.deepEqual(leftOut('What is the total value of everything we ordered in the last 30 days?', ratio, {})?.unasked, ['value per quantity']);
    assert.equal(leftOut('What is the average value per unit we ordered?', ratio, {}), undefined, 'asked for');
  });
});

describe('a person\'s words against a system\'s text (ENG-783)', () => {
  test('the same words whatever their case, separators or a plural\'s s; never other words', () => {
    for (const s of ['in transit', 'in_transit', 'IN_TRANSIT', 'In Transit', 'in-transit']) assert.ok(sameWords(s, 'in transit'), s);
    assert.ok(sameWords('Gloves', 'gloves') && sameWords('glove', 'Gloves'));
    assert.equal(sameWords('in transit', 'delivered'), false);
    assert.equal(sameWords('', ''), false, 'nothing is not the same words');
  });
});

describe('where a value worked out for the question is worked out (ENG-783)', () => {
  const type = (id: string, ...names: string[]) => ({ type: { id }, properties: new Map(names.map((n) => [n, { property: { apiName: n, displayName: n } }])) });
  const supplier = type('supplier', 'name', 'country');
  const order = type('order', 'expected_on', 'received_on', 'status');
  const days = { name: 'days_late', label: 'Days late', kind: 'days_between' as const, from: 'expected_on', to: 'received_on' };
  test('on the node whose type holds what it is worked out from, when the model names none or the wrong one', () => {
    const m = { nodes: [{ objectType: 'suppliers' }, { objectType: 'orders', filters: [{ property: 'days_late', op: 'gt' as const, value: 0 }] }] };
    assert.equal(calculationNode(m as never, days, [supplier, order] as never), 1, 'named on none');
    assert.equal(calculationNode(m as never, { ...days, node: 0 }, [supplier, order] as never), 1, 'named on the supplier');
    assert.equal(calculationNode(m as never, { ...days, node: 1 }, [supplier, order] as never), 1, 'named rightly');
  });
  test('between two nodes of the type, the one using it; never a guess when nothing says', () => {
    const m = { nodes: [{ objectType: 'suppliers' }, { objectType: 'orders', required: true }, { objectType: 'orders', excluded: true, filters: [{ property: 'days_late', op: 'gt' as const, value: 0 }] }] };
    assert.equal(calculationNode(m as never, days, [supplier, order, order] as never), 2, 'the excluded node filtering by it');
    const unused = { nodes: [{ objectType: 'suppliers' }, { objectType: 'orders' }] };
    assert.equal(calculationNode(unused as never, { ...days, from: 'country', to: 'received_on' }, [supplier, order] as never), 0, 'no node holds both: left where it was');
  });
  test('an arithmetic\'s inputs are its a and b; the type named under to is a hint, not an input', () => {
    const line = type('line', 'quantity', 'unit_price');
    const m = { nodes: [{ objectType: 'orders' }, { objectType: 'lines' }] };
    const value = { name: 'line_value', label: 'Line value', kind: 'arithmetic' as const, to: 'lines', a: 'quantity', op: 'multiply' as const, b: 'unit_price' };
    assert.equal(calculationNode(m as never, value, [order, line] as never), 1);
    assert.equal(calculationNode(m as never, { ...value, b: undefined, to: 'unit_price' }, [order, line] as never), 1, 'b given under to');
  });
});

describe('a comparison worked out and left unused (ENG-783)', () => {
  const T = '00000000-0000-7000-8000-000000000002';
  const late = { id: '00000000-0000-7000-8000-0000000000c1', objectTypeId: T, apiName: 'late', displayName: 'Late', origin: 'question',
    recipe: { kind: 'compare', op: 'gt', a: '00000000-0000-7000-8000-0000000000a1', b: '00000000-0000-7000-8000-0000000000a2' } };
  test('applied, true, on the one node of its type, as the last resort', () => {
    const out = appliedComparisons(plan({ calculate: [late] } as never), { p1: 'open' })!;
    assert.deepEqual(out.plan.nodes[0]!.filters, [{ property: late.id, op: 'eq', value: { param: 'p2' } }]);
    assert.equal(out.parameters['p2'], true);
    assert.equal(leftOut('How many arrived late?', out.plan, out.parameters), undefined, 'nothing then left out');
  });
  test('never where it could be either of two nodes, or is not a comparison', () => {
    const two = plan({ calculate: [late], nodes: [{ objectTypeId: T, filters: [] }, { objectTypeId: T, filters: [] }] } as never);
    assert.equal(appliedComparisons(two, {}), undefined);
    assert.equal(appliedComparisons(plan({ calculate: [{ ...late, recipe: { kind: 'days_between', from: late.recipe.a, to: late.recipe.b } }] } as never), {}), undefined);
  });
});

describe('a hop to a node the plan did not list (ENG-783)', () => {
  const type = (id: string, apiName: string) => ({ type: { id, apiName, displayName: apiName, pluralName: apiName }, properties: new Map() });
  const access = {
    types: new Map([['po', type('po', 'purchase_orders')], ['line', type('line', 'po_lines')], ['sup', type('sup', 'suppliers')]]),
    links: new Map([['l1', { link: { apiName: 'purchase_orders_po_lines', fromTypeId: 'po', toTypeId: 'line' } }]]),
  };
  test('the link\'s other end is added as the next node', () => {
    const out = withHoppedNodes({ nodes: [{ objectType: 'purchase_orders' }], hops: [{ from: 0, to: 1, link: 'purchase_orders_po_lines' }] } as never, access as never);
    assert.deepEqual(out.nodes.map((n) => n.objectType), ['purchase_orders', 'po_lines']);
  });
  test('nothing added for an unknown link, or a node out of order', () => {
    const plan = { nodes: [{ objectType: 'purchase_orders' }], hops: [{ from: 0, to: 1, link: 'nothing' }] };
    assert.equal(withHoppedNodes(plan as never, access as never), plan);
    const later = { nodes: [{ objectType: 'purchase_orders' }], hops: [{ from: 0, to: 2, link: 'purchase_orders_po_lines' }] };
    assert.equal(withHoppedNodes(later as never, access as never), later);
  });
});

describe('plans put the way their questions ask (ENG-783)', () => {
  test('grouped by a node two hops away, that node becomes the root and its hops turn to start there', () => {
    const plan = {
      nodes: [{ objectType: 'order_lines' }, { objectType: 'orders', required: true }, { objectType: 'products', required: true }],
      hops: [{ from: 0, to: 1, link: 'orders_order_lines' }, { from: 0, to: 2, link: 'products_order_lines' }],
      aggregate: { groupBy: [{ node: 2, property: 'category' }], measures: [{ fn: 'sum' as const, node: 0, property: 'quantity', as: 'units' }] },
    };
    const out = rooted(plan as never);
    assert.deepEqual(out.nodes.map((n) => n.objectType), ['products', 'order_lines', 'orders']);
    assert.equal(out.nodes[0]!.required, undefined, 'the root is never required');
    assert.equal(out.nodes[2]!.required, true, 'the period\'s orders still narrow the lines');
    assert.deepEqual(out.hops!.map((h) => [h.from, h.to, h.link]), [[0, 1, 'products_order_lines'], [1, 2, 'orders_order_lines']]);
    assert.deepEqual([out.aggregate!.groupBy![0]!.node, out.aggregate!.measures![0]!.node], [0, 1]);
  });
  test('a plan with alternatives is never turned round: its root is what any of them narrows (ENG-823)', () => {
    const plan = {
      nodes: [{ objectType: 'orders' }, { objectType: 'inspections', anyOf: 1, filters: [{ property: 'signed_off', op: 'eq', value: false }] },
        { objectType: 'certificates', anyOf: 1, filters: [{ property: 'status', op: 'eq', value: 'rejected' }] }],
      hops: [{ from: 0, to: 1, link: 'orders_inspections' }, { from: 0, to: 2, link: 'orders_certificates' }],
      aggregate: { groupBy: [{ node: 1, property: 'inspector' }], measures: [{ fn: 'count', node: 0, as: 'n' }] },
    };
    assert.equal(rooted(plan as never), plan);
  });
  test('a name the question gives is used by the plan, or it goes back once (ENG-804)', () => {
    assert.deepEqual(namesIn('Which customer orders are at risk if Brackley Forgings can\'t deliver next week?'), ['Brackley Forgings']);
    assert.deepEqual(namesIn('What if Rotherham Assembly is out for a week, and Bath Spa too?'), ['Rotherham Assembly', 'Bath Spa']);
    assert.deepEqual(namesIn('Which Ostrey accounts are in Quellbrook ERP? Which Purchase orders are late?'), [], 'one capitalised word, an opening word, an acronym: no name');
    const p = { schemaVersion: '1', ontologyVersionId: 'v', nodes: [{ objectTypeId: 't', filters: [] }], hops: [], select: [], sort: [], extract: [], distinct: [] } as unknown as QueryPlan;
    assert.deepEqual(leftOut('Which orders are at risk if Brackley Forgings slips?', p, {})?.names, ['Brackley Forgings']);
    assert.equal(leftOut('Which orders are at risk if Brackley Forgings slips?', p, { p1: 'Brackley Forgings Ltd' }), undefined);
  });
  test('a lone alternative is that node required; one on the root is dropped; a group of two stands (ENG-823)', () => {
    const plan = {
      nodes: [{ objectType: 'purchase_orders', anyOf: 1 }, { objectType: 'supplier_approvals', anyOf: 2, filters: [{ property: 'kind', op: 'in', value: ['ISO 9001', 'insurance'] }] },
        { objectType: 'inspections', anyOf: 3 }, { objectType: 'certificates', anyOf: 3 }],
      hops: [{ from: 0, to: 1, link: 'po_approvals' }, { from: 0, to: 2, link: 'po_inspections' }, { from: 0, to: 3, link: 'po_certificates' }],
    };
    const out = alternatives(plan as never);
    assert.deepEqual(out.nodes.map((n) => [n.anyOf ?? null, n.required ?? null]), [[null, null], [null, true], [3, null], [3, null]]);
    const none = { nodes: [{ objectType: 'orders' }] };
    assert.equal(alternatives(none as never), none);
  });
  test('a link from a type to itself, turned, goes the other way', () => {
    const out = rooted({ nodes: [{ objectType: 'site' }, { objectType: 'site' }], hops: [{ from: 0, to: 1, link: 'site_site', along: 'forward' }],
      aggregate: { groupBy: [{ node: 1, property: 'site_name' }], measures: [{ fn: 'count', node: 0, as: 'n' }] } } as never);
    assert.equal(out.hops![0]!.along, 'reverse');
  });
  test('a list that also counts itself is the list; a count asked for stays a count', () => {
    const out = listed({ nodes: [{ objectType: 'engineer' }], select: [{ node: 0, property: 'full_name' }], aggregate: { groupBy: [], measures: [{ fn: 'count', node: 0, as: 'n' }] } } as never);
    assert.equal(out.aggregate, null);
    const count = { nodes: [{ objectType: 'engineer' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } };
    assert.equal(listed(count as never), count);
    const grouped = { nodes: [{ objectType: 'engineer' }], select: [{ node: 0, property: 'team' }], aggregate: { groupBy: [{ node: 0, property: 'team' }], measures: [{ fn: 'count', node: 0, as: 'n' }] } };
    assert.equal(listed(grouped as never), grouped);
  });
});

describe('which and who name the records (ENG-783)', () => {
  const access = { types: new Map([['c', { type: { id: 'c', apiName: 'clinics', displayName: 'Clinic', pluralName: 'Clinics', titlePropertyIdentityId: 't' },
    properties: new Map([['t', { property: { apiName: 'name' } }]]) }]]), links: new Map() };
  const counted = { nodes: [{ objectType: 'clinics' }], aggregate: { groupBy: [], measures: [{ fn: 'count', node: 0, as: 'n' }] } };
  test('a which question answered by a count alone lists them by their title', () => {
    const out = named(counted as never, access as never, 'Which clinics have not placed an order in the last 90 days?');
    assert.deepEqual([out.aggregate, out.select], [null, [{ node: 0, property: 'name' }]]);
  });
  test('how many stays a count; a list already chosen is left alone', () => {
    assert.equal(named(counted as never, access as never, 'How many clinics have not ordered?'), counted);
    const list = { ...counted, select: [{ node: 0, property: 'name' }], aggregate: null };
    assert.equal(named(list as never, access as never, 'Which clinics?'), list);
  });
});

describe('how hard a question is, before any model is asked (ENG-787)', () => {
  const type = (apiName: string, displayName: string, pluralName: string, connectionId: string) =>
    ({ type: { apiName, displayName, pluralName, contributingObjects: [{ connectionId }] }, properties: new Map() });
  const access = { types: new Map([
    ['a', type('orders', 'Order', 'Orders', 'c1')], ['b', type('customers', 'Customer', 'Customers', 'c1')],
    ['c', type('invoices', 'Invoice', 'Invoices', 'c2')], ['d', type('carriers', 'Carrier', 'Carriers', 'c3')],
  ]), links: new Map() } as never;
  test('the shapes the fast model gets wrong are hard', () => {
    for (const [question, signal] of [
      ['How many orders arrived later than expected?', 'two_fields'],
      ['Which products have less stock on hand than their reorder level?', 'two_fields'],
      ['How many invoices are past their due date?', 'two_fields'],
      ['Which customers have never been invoiced?', 'negation'],
      ['What percentage of orders were delivered on time?', 'share'],
      ['Which carriers were late more than 3 times?', 'condition_on_total'],
      ['List the invoices paid more than 10 days late.', 'dates_worked_out'],
      ['What is the total value of everything we ordered?', 'value_worked_out'],
      ['Which carrier is late most often, and how many times?', 'two_questions'],
    ] as const) {
      const d = difficultyOf(question, access);
      assert.equal(d.level, 'hard', question);
      assert.ok(d.signals.includes(signal), `${question}: ${d.signals.join(',')}`);
    }
  });
  test('a plain question is easy; one reaching across systems is hard', () => {
    assert.deepEqual(difficultyOf('How many orders has each region placed?', access), { level: 'easy', signals: [] });
    assert.deepEqual(difficultyOf('Which products are stocked with fewer than 100 units?', access).level, 'easy', 'a value compared with, not a total');
    assert.ok(difficultyOf('Which customers have invoices from each carrier?', access).signals.includes('across_systems'));
  });
});
