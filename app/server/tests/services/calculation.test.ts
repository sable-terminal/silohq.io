// Each person's own model, stage 2: a calculation's recipe made into a computed property of its type for a reader
// (services/planner/calculation.service.ts): which inputs it may read, the type of its values, and what it works out.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PlanCalculation } from '../../src/contracts/planner/plan.contract.ts';
import { calculationRecipe } from '../../src/contracts/planner/plan.contract.ts';
import { compileCel } from '../../src/services/expression-evaluator/cel.service.ts';
import type { PropertyAccess, TypeAccess } from '../../src/services/planner/access.service.ts';
import { calculationAccess, describeRecipe, withCalculations } from '../../src/services/planner/calculation.service.ts';
import type { ReaderAccess } from '../../src/services/planner/access.service.ts';
import { modelVocabulary, NO_OWN_NAMES } from '../../src/services/compile/vocabulary.service.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P = { due: id(1), received: id(2), raised: id(3), total: id(4), paid: id(5), status: id(6), salary: id(7), computed: id(8), rev: id(10), currentRev: id(11) };

function property(identityId: string, apiName: string, dataType: string, extra: Partial<PropertyAccess> = {}): [string, PropertyAccess] {
  return [identityId, {
    property: {
      identityId, apiName, displayName: apiName.replace('_', ' '), description: null, dataType: dataType as never, typeParams: {}, nullable: true,
      isMatchKey: false, sharedPropertyId: null, computedFunctionVersionId: null, status: 'active', mappings: [],
    },
    effect: 'allow', ...extra,
  }];
}

const type = {
  type: { id: id(100), apiName: 'delivery', displayName: 'Delivery', pluralName: 'Deliveries' },
  properties: new Map([
    property(P.due, 'due_on', 'date'), property(P.received, 'received_on', 'date'), property(P.raised, 'raised_at', 'timestamp'),
    property(P.total, 'total', 'decimal'), property(P.paid, 'paid', 'money'), property(P.status, 'status', 'string'),
    property(P.salary, 'salary', 'decimal', { effect: 'mask' }), property(P.rev, 'drawing_rev', 'string'), property(P.currentRev, 'current_rev', 'string'),
    property(P.computed, 'total_with_vat', 'decimal', { computed: { functionVersionId: id(9), expression: 'double(object.total) * 1.2', inputs: [P.total], costLimit: 100 } }),
  ]),
  withheld: [],
} as unknown as TypeAccess;

const calc = (recipe: object, apiName = 'mine'): PlanCalculation => ({ id: id(200), objectTypeId: id(100), apiName, displayName: 'Mine', recipe: calculationRecipe.parse(recipe) });
const NOW = new Date('2026-12-04T15:00:00Z');

/** The calculation's value for one object (its inputs by API name), as the executor works it out. */
function valueOf(recipe: object, object: Record<string, unknown>): unknown {
  const p = calculationAccess(type, calc(recipe));
  if ('code' in p) throw new Error(p.reason);
  return compileCel(p.computed!.expression, { object: 'map', links: 'map', params: 'map', now: 'timestamp' })
    .evaluate({ object, links: {}, params: {}, now: NOW }, { steps: p.computed!.costLimit, timeMs: 100 });
}

describe('a person\'s own calculation as a property of its type', () => {
  test('days between, since and until: whole days between dates, fractional with a time', () => {
    assert.equal(valueOf({ kind: 'days_between', from: P.due, to: P.received }, { due_on: '2026-11-01', received_on: '2026-11-11' }), 10);
    assert.equal(valueOf({ kind: 'days_between', from: P.due, to: P.received }, { due_on: '2026-11-11', received_on: '2026-11-01' }), -10, 'early is negative');
    assert.equal(valueOf({ kind: 'days_since', from: P.due }, { due_on: '2026-12-01' }), 3);
    assert.equal(valueOf({ kind: 'days_until', to: P.due }, { due_on: '2026-12-10' }), 6, 'counted from the start of today');
    assert.equal(valueOf({ kind: 'days_since', from: P.raised }, { raised_at: '2026-12-03T03:00:00.000Z' }), 1.5);
    const types = (recipe: object) => (calculationAccess(type, calc(recipe)) as PropertyAccess).property.dataType;
    assert.deepEqual([types({ kind: 'days_between', from: P.due, to: P.received }), types({ kind: 'days_since', from: P.raised }), types({ kind: 'compare', op: 'gt', a: P.total, number: 1 })],
      ['integer', 'decimal', 'boolean']);
  });

  test('sums with another property or a number; nothing divides by zero', () => {
    assert.equal(valueOf({ kind: 'arithmetic', op: 'subtract', a: P.total, b: P.paid }, { total: 120, paid: '20.50' }), 99.5, 'an amount read as text is a number');
    assert.equal(valueOf({ kind: 'arithmetic', op: 'multiply', a: P.total, number: 1.2 }, { total: 100 }), 120);
    assert.equal(valueOf({ kind: 'arithmetic', op: 'add', a: P.total, number: -2.5 }, { total: 10 }), 7.5);
    assert.equal(valueOf({ kind: 'arithmetic', op: 'percent', a: P.paid, b: P.total }, { total: 200, paid: 50 }), 25);
    assert.equal(valueOf({ kind: 'arithmetic', op: 'divide', a: P.paid, b: P.total }, { total: 0, paid: 50 }), null);
  });

  test('comparisons of numbers, and of dates', () => {
    assert.equal(valueOf({ kind: 'compare', op: 'gt', a: P.total, number: 100 }, { total: 120 }), true);
    assert.equal(valueOf({ kind: 'compare', op: 'lte', a: P.total, b: P.paid }, { total: 120, paid: 100 }), false);
    assert.equal(valueOf({ kind: 'compare', op: 'gt', a: P.received, b: P.due }, { due_on: '2026-11-01', received_on: '2026-11-02' }), true, 'received after it was due');
    assert.equal(valueOf({ kind: 'compare', op: 'gt', a: P.received, b: P.raised }, { received_on: '2026-11-02', raised_at: '2026-11-02T09:00:00Z' }), false);
  });

  test('ENG-835: comparisons of two texts, in order as a person reads them', () => {
    const older = { kind: 'compare', op: 'lt', a: P.rev, b: P.currentRev };
    assert.equal(valueOf(older, { drawing_rev: 'C', current_rev: 'D' }), true, 'C is older than D');
    assert.equal(valueOf(older, { drawing_rev: 'Rev 10', current_rev: 'rev 9' }), false, 'numbers inside compared as numbers');
    assert.equal(valueOf({ kind: 'compare', op: 'eq', a: P.rev, b: P.currentRev }, { drawing_rev: ' rev  B ', current_rev: 'Rev B' }), true, 'case and spacing ignored');
    assert.equal(valueOf({ kind: 'compare', op: 'ne', a: P.rev, b: P.currentRev }, { drawing_rev: 'B', current_rev: 'C' }), true);
    assert.equal((calculationAccess(type, calc(older)) as PropertyAccess).property.dataType, 'boolean');
  });

  test('ENG-828: a calculation built on an earlier one of the same plan, its expression written in', () => {
    const late = { id: id(201), objectTypeId: id(100), apiName: 'days_late', displayName: 'Days late', recipe: calculationRecipe.parse({ kind: 'days_between', from: P.due, to: P.received }) };
    const veryLate = { id: id(202), objectTypeId: id(100), apiName: 'very_late', displayName: 'Very late', recipe: calculationRecipe.parse({ kind: 'compare', op: 'gt', a: id(201), number: 5 }) };
    const laid = withCalculations(type, [late, veryLate]);
    assert.ok(!('code' in laid));
    const p = (laid as TypeAccess).properties.get(id(202))!;
    assert.deepEqual(p.computed!.inputs.sort(), [P.due, P.received].sort(), 'it reads the recorded dates the earlier one reads');
    const value = (object: Record<string, unknown>) => compileCel(p.computed!.expression, { object: 'map', links: 'map', params: 'map', now: 'timestamp' })
      .evaluate({ object, links: {}, params: {}, now: NOW }, { steps: p.computed!.costLimit, timeMs: 100 });
    assert.equal(value({ due_on: '2026-11-01', received_on: '2026-11-10' }), true);
    assert.equal(value({ due_on: '2026-11-01', received_on: '2026-11-03' }), false);
    const refused = withCalculations(type, [veryLate, late]);
    assert.ok('code' in refused, 'one that builds on a later one is refused: the plan lists them in the order they build');
  });

  test('refused for an input the reader cannot see, sees only in part, that is itself worked out, or of the wrong kind', () => {
    const refusal = (recipe: object) => { const p = calculationAccess(type, calc(recipe)); return 'code' in p ? p.code : undefined; };
    assert.equal(refusal({ kind: 'days_since', from: id(99) }), 'plan.calculation_input');
    assert.equal(refusal({ kind: 'arithmetic', op: 'multiply', a: P.salary, number: 12 }), 'plan.calculation_input', 'masked');
    assert.equal(refusal({ kind: 'arithmetic', op: 'multiply', a: P.computed, number: 2 }), 'plan.calculation_input', 'computed');
    assert.equal(refusal({ kind: 'days_since', from: P.total }), 'plan.calculation_input');
    assert.equal(refusal({ kind: 'arithmetic', op: 'add', a: P.status, number: 1 }), 'plan.calculation_input');
    assert.equal(refusal({ kind: 'compare', op: 'gt', a: P.due, number: 3 }), 'plan.calculation_input', 'a date is compared with a date');
    assert.throws(() => calculationRecipe.parse({ kind: 'arithmetic', op: 'add', a: P.total, b: P.paid, number: 1 }), /not both/);
    assert.throws(() => calculationRecipe.parse({ kind: 'arithmetic', op: 'add', a: P.total, number: 1.1234567 }), /six decimal/);
  });

  test('named apart from a property of the same name; its expression id changes with its recipe; laid on its type', () => {
    const named = calculationAccess(type, calc({ kind: 'days_since', from: P.due }, 'total')) as PropertyAccess;
    assert.equal(named.property.apiName, 'total_mine');
    const a = calculationAccess(type, calc({ kind: 'arithmetic', op: 'multiply', a: P.total, number: 1.2 })) as PropertyAccess;
    const b = calculationAccess(type, calc({ kind: 'arithmetic', op: 'multiply', a: P.total, number: 1.25 })) as PropertyAccess;
    assert.notEqual(a.computed!.functionVersionId, b.computed!.functionVersionId);
    const laid = withCalculations(type, [calc({ kind: 'days_since', from: P.due })]) as TypeAccess;
    assert.equal(laid.properties.get(id(200))!.property.displayName, 'Mine');
    assert.equal(withCalculations(type, [{ ...calc({ kind: 'days_since', from: P.due }), objectTypeId: id(101) }]), type, 'another type\'s is not laid here');
    assert.equal(describeRecipe(calculationRecipe.parse({ kind: 'compare', op: 'gt', a: P.total, number: 100 }), () => 'Total'), 'whether Total is more than 100');
    assert.equal(describeRecipe(calculationRecipe.parse({ kind: 'compare', op: 'gt', a: P.total, number: 100 }), () => 'Total', { numbers: false }),
      'whether Total is more than a number they set');
  });
});

describe('their own data (stage 5)', () => {
  test('the model is told a type made from the asker\'s own spreadsheet by its name, and nobody else\'s', () => {
    const own = { ...type, type: { ...type.type, description: null, implements: [], timeFields: [], contributingObjects: [{ connectionId: id(300), sourceObject: 'budget' }] } } as unknown as TypeAccess;
    const access = (sources: ReadonlyMap<string, string> | undefined) => ({
      manifest: { metrics: [], functions: [], linkTypes: [], interfaces: [], objectTypes: [], sharedProperties: [] }, types: new Map([[id(100), own]]), links: new Map(), interfaces: new Set(),
      own: sources === undefined ? undefined : { names: NO_OWN_NAMES, metrics: [], calculations: new Map(), sources },
    }) as unknown as ReaderAccess;
    assert.ok(JSON.stringify(modelVocabulary(access(new Map([[id(300), 'Budget line']])))).includes('The asker\'s own data, from their spreadsheet \\"Budget line\\"'));
    assert.ok(!JSON.stringify(modelVocabulary(access(undefined))).includes('own data'));
  });
});
