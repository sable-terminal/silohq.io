// Results as chapter 31 says, without a browser: the signals read from a result object alone, the
// precedence that chooses among the archetypes that fit, a tile's fallback below an archetype's
// minimum legible size, prose assembled from the result and nothing else, and a Studio chart's
// whole answer grouped in the browser into a result drawn the same way.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupedResult } from '../src/results/grouped.result.ts';
import { proseOf, type Names } from '../src/results/prose.result.ts';
import { chosenOf, shapeOf, tileArchetype, type Result } from '../src/results/structure.result.ts';

const T = '00000000-0000-7000-8000-000000000001';
const P = (n: number) => `00000000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
const C1 = '00000000-0000-7000-8000-000000000201';
const C2 = '00000000-0000-7000-8000-000000000202';

const column = (n: number, apiName: string, dataType: string) => ({ node: 0, property: P(n), apiName, displayName: apiName.replace('_', ' '), dataType, effect: 'allow' }) as Result['columns'][number];
const lineage = (n: number, apiName: string, connections: string[]) => ({
  node: 0, objectTypeVersionId: T, ontologyVersionId: T, branchId: T, propertyIdentityId: P(n), propertyApiName: apiName,
  sources: connections.map((connectionId) => ({ connectionId, connectorVersion: '1.0.0', sourceObject: 'suppliers', fieldPath: apiName, readAt: '2026-11-24T10:00:00Z', pushdown: { filter: true, sort: false, aggregate: false } })),
}) as Result['lineage'][number];
const coverage = { objects: 0, unmatched: 0, disputed: {}, empty: {}, unchecked: {}, excludedByDispute: 0 };

function result(over: Partial<Result>): Result {
  return {
    queryId: T, planHash: '0'.repeat(64), ontologyVersionId: T, kind: 'groups', columns: [], measures: [], population: 0, total: 0,
    page: { index: 0, count: 1, objects: [], groups: [] }, coverage, lineage: [], periods: [], localFilters: [], reduced: false, aggregateForm: 'merged',
    defaults: { timeFields: [], routes: [] }, cached: false, computedAt: '2026-11-24T10:00:00Z', ...over,
  } as Result;
}
const object = (id: string, values: Record<string, unknown>, extra: Partial<Result['page']['objects'][number]> = {}) => ({
  id, objectTypeId: T, values, states: {}, disputed: [], masked: [], redacted: [], unmatched: false, links: {}, ...extra,
}) as Result['page']['objects'][number];
const names: Names = { property: (id) => ({ [P(2)]: 'Amount', [P(3)]: 'Rating' })[id], type: (_id, many) => (many ? 'Suppliers' : 'Supplier'), connection: (id) => (id === C1 ? 'Ledger' : 'CRM') };

test('one number over no groups is a Figure; over groups a Ranking; over a time key a Series', () => {
  const total = result({ measures: [{ as: 'total', fn: 'sum', node: 0, property: P(2) }], total: 1, page: { index: 0, count: 1, objects: [], groups: [{ key: {}, measures: { total: 1200 }, objects: 7, excluded: {} }] } });
  assert.equal(chosenOf(shapeOf(total)), 'figure');

  const byRegion = result({
    columns: [column(1, 'region', 'string')], measures: [{ as: 'total', fn: 'avg', node: 0, property: P(2) }], total: 3,
    page: { index: 0, count: 1, objects: [], groups: [
      { key: { region: 'North' }, measures: { total: 40 }, objects: 4, excluded: {} },
      { key: { region: 'South' }, measures: { total: 25 }, objects: 2, excluded: {} },
      { key: { region: 'East' }, measures: { total: 10 }, objects: 1, excluded: {} },
    ] },
  });
  const shape = shapeOf(byRegion);
  assert.equal(chosenOf(shape), 'ranking', 'an average does not sum to a whole');
  assert.deepEqual(shape.fits, ['ranking', 'table']);

  const byMonth = result({
    columns: [column(1, 'month', 'date')], measures: [{ as: 'total', fn: 'sum', node: 0, property: P(2) }], total: 3,
    page: { index: 0, count: 1, objects: [], groups: [
      { key: { month: '2026-09-01' }, measures: { total: 10 }, objects: 1, excluded: {} },
      { key: { month: '2026-10-01' }, measures: { total: 30 }, objects: 3, excluded: {} },
      { key: { month: '2026-11-01' }, measures: { total: 20 }, objects: 2, excluded: {} },
    ] },
  });
  const series = shapeOf(byMonth);
  assert.equal(chosenOf(series), 'series');
  assert.equal(series.structure.orderedByTime, true);
  assert.ok(series.fits.includes('composition'), 'a sum over one key, all parts here and none negative, is also parts of a whole');
});

test('a sum over parts is a Composition; a result of more than one page is only a Table', () => {
  const parts = result({
    columns: [column(1, 'status', 'enum')], measures: [{ as: 'n', fn: 'count', node: 0 }], total: 2,
    page: { index: 0, count: 1, objects: [], groups: [{ key: { status: 'open' }, measures: { n: 3 }, objects: 3, excluded: {} }, { key: { status: 'closed' }, measures: { n: 9 }, objects: 9, excluded: {} }] },
  });
  assert.equal(chosenOf(shapeOf(parts)), 'ranking', 'Ranking precedes Composition');
  assert.ok(shapeOf(parts).fits.includes('composition'));
  const paged = result({ ...parts, page: { ...parts.page, count: 3 }, total: 250 });
  assert.deepEqual(shapeOf(paged).fits, ['table'], 'a picture of part of an answer would mislead');
});

test('rows linked to rows: a path is a Chain, a tree a Hierarchy, a cycle a Network', () => {
  const linked = (edges: [string, string][]) => {
    const ids = [...new Set(edges.flat())];
    return result({
      kind: 'objects', columns: [column(1, 'name', 'string')], total: ids.length,
      page: { index: 0, count: 1, groups: [], objects: ids.map((id) => object(id, { name: id }, { links: { next: edges.filter(([a]) => a === id).map(([, b]) => object(b, { name: b })) } })) },
    });
  };
  assert.equal(chosenOf(shapeOf(linked([['a', 'b'], ['b', 'c'], ['c', 'd']]))), 'chain');
  assert.equal(chosenOf(shapeOf(linked([['a', 'b'], ['a', 'c'], ['b', 'd']]))), 'hierarchy');
  const cycle = shapeOf(linked([['a', 'b'], ['b', 'c'], ['c', 'a']]));
  assert.equal(cycle.structure.hasCycle, true);
  assert.equal(chosenOf(cycle), 'network');
});

test('a measure two systems hold and disagree on is a Comparison, first of all', () => {
  const r = result({
    kind: 'objects', columns: [column(1, 'name', 'string'), column(2, 'amount', 'money')], total: 2,
    lineage: [lineage(1, 'name', [C1]), lineage(2, 'amount', [C1, C2])],
    coverage: { ...coverage, disputed: { amount: 1 } },
    page: { index: 0, count: 1, groups: [], objects: [object('a', { name: 'Acme', amount: 10 }, { disputed: ['amount'] }), object('b', { name: 'Brill', amount: 20 })] },
  });
  const shape = shapeOf(r);
  assert.equal(chosenOf(shape), 'comparison');
  assert.equal(shape.disputed?.apiName, 'amount');
  assert.equal(shapeOf({ ...r, coverage }).structure.measureFromTwoSources, false, 'two systems that agree here are not a comparison');
});

test('a tile below its archetype\'s minimum legible size falls back, and says why', () => {
  const byRegion = result({
    columns: [column(1, 'region', 'string')], measures: [{ as: 'total', fn: 'avg', node: 0, property: P(2) }], total: 2,
    page: { index: 0, count: 1, objects: [], groups: [{ key: { region: 'North' }, measures: { total: 4 }, objects: 4, excluded: {} }, { key: { region: 'South' }, measures: { total: 2 }, objects: 2, excluded: {} }] },
  });
  const shape = shapeOf(byRegion);
  assert.deepEqual(tileArchetype(shape, 'ranking', { w: 4, h: 4 }), { archetype: 'ranking' });
  assert.deepEqual(tileArchetype(shape, 'ranking', { w: 2, h: 4 }), { archetype: 'table', fallback: { from: 'ranking', to: 'table', reason: 'below_minimum_size' } });
  const one = result({ measures: [{ as: 't', fn: 'sum', node: 0, property: P(2) }], total: 1, page: { index: 0, count: 1, objects: [], groups: [{ key: {}, measures: { t: 5 }, objects: 5, excluded: {} }] } });
  assert.deepEqual(tileArchetype(shapeOf(one), 'figure', { w: 1, h: 1 }), { archetype: 'figure' }, 'Figure and Table never fall back');
});

test('prose is assembled from the result alone: the figures, the systems and when, and what was left out', () => {
  const r = result({
    columns: [column(1, 'region', 'string')], measures: [{ as: 'total', fn: 'sum', node: 0, property: P(2) }], total: 2,
    lineage: [lineage(1, 'region', [C1]), lineage(2, 'amount', [C1, C2])],
    coverage: { ...coverage, unmatched: 2 },
    page: { index: 0, count: 1, objects: [], groups: [{ key: { region: 'North' }, measures: { total: 300 }, objects: 4, excluded: { total: 1 } }, { key: { region: 'South' }, measures: { total: 100 }, objects: 2, excluded: {} }] },
  });
  const prose = proseOf(r, shapeOf(r), names);
  assert.match(prose[0]!, /^Total amount by region: highest North \(300\) and South \(100\); 2 groups in all\.$/);
  assert.ok(prose.includes('North is 75% of the 400 in all.'));
  assert.ok(prose.some((s) => /^1 value left out of total amount, disputed or empty\.$/.test(s)));
  assert.ok(prose.some((s) => s.startsWith('Read from Ledger and CRM, ')));
  assert.ok(prose.includes('2 records could not be matched to an object.'));
});

test('a Studio chart\'s answer grouped: by structure as any result, a disputed or hidden grouping value left out and flagged', () => {
  const region = column(1, 'region', 'string');
  const amount = column(2, 'amount', 'decimal');
  const run = result({
    kind: 'objects', columns: [region, amount], total: 7, lineage: [lineage(1, 'region', [C1]), lineage(2, 'amount', [C1, C2])],
    coverage: { ...coverage, unchecked: { amount: 1, other: 4 } },
  });
  const members = [
    object('a', { region: 'north', amount: 10 }), object('b', { region: 'north', amount: 30 }), object('c', { region: 'south', amount: 5 }),
    object('d', { region: 'east', amount: null }), object('e', { region: 'west', amount: 7 }, { disputed: ['region'] }),
    object('f', { region: null, amount: 7 }, { masked: ['region'] }), object('g', { region: 'south', amount: 99 }, { disputed: ['amount'] }),
  ];

  // How many by region: three parts of a whole, ranked first by precedence.
  const counted = groupedResult(run, members, { groupBy: P(1), aggregate: 'count' });
  assert.ok('result' in counted);
  const byCount = counted.result;
  assert.equal(byCount.kind, 'groups');
  assert.deepEqual(byCount.page.groups.map((g) => [g.key['region'], g.measures['count']]), [['north', 2], ['south', 2], ['east', 1]]);
  assert.deepEqual(shapeOf(byCount).fits, ['ranking', 'composition', 'table']);
  assert.equal(byCount.coverage.disputed['region'], 1, 'the disputed region is a disagreement');
  assert.equal(byCount.coverage.excludedByDispute, 1, 'and is not counted in any group');
  assert.equal(byCount.reduced, true, 'a region the viewer may not see is left out, and said to be');
  assert.deepEqual(byCount.lineage.map((l) => l.propertyApiName), ['region']);
  assert.deepEqual(byCount.coverage.unchecked, {}, 'flags only for what the chart reads');

  // The average amount: a disputed amount is left out of its group's measure, as the engine leaves it out.
  const averaged = groupedResult(run, members, { groupBy: P(1), aggregate: 'avg', property: P(2) });
  assert.ok('result' in averaged);
  const south = averaged.result.page.groups.find((g) => g.key['region'] === 'south')!;
  assert.equal(south.measures['avg_amount'], 5);
  assert.equal(south.excluded['avg_amount'], 1);
  assert.equal(averaged.result.page.groups.at(-1)!.key['region'], 'east', 'nothing measured goes last');
  assert.equal(averaged.result.page.groups.at(-1)!.measures['avg_amount'], null);
  assert.equal(chosenOf(shapeOf(averaged.result)), 'ranking');
  assert.ok(proseOf(averaged.result, shapeOf(averaged.result), names)[0]!.startsWith('Average amount by region: highest north (20)'));

  // Nothing to group by: one figure.
  const all = groupedResult(run, members, { aggregate: 'sum', property: P(2) });
  assert.ok('result' in all);
  assert.equal(chosenOf(shapeOf(all.result)), 'figure');
  assert.equal(all.result.page.groups[0]!.measures['sum_amount'], 59);

  // A property the viewer may not see is not drawn from at all.
  assert.deepEqual(groupedResult(run, members, { groupBy: P(9), aggregate: 'count' }), { withheld: 'group', property: P(9) });
  const masked = result({ ...run, columns: [region, { ...amount, effect: 'mask' }] });
  assert.deepEqual(groupedResult(masked, members, { groupBy: P(1), aggregate: 'max', property: P(2) }), { withheld: 'measure', property: P(2) });
});

test('a Studio chart grouped by a date is a Series in time order', () => {
  const month = column(1, 'month', 'date');
  const run = result({ kind: 'objects', columns: [month], total: 4 });
  const members = [object('a', { month: '2026-11-01' }), object('b', { month: '2026-09-01' }), object('c', { month: '2026-11-01' }), object('d', { month: '2026-10-01' })];
  const grouped = groupedResult(run, members, { groupBy: P(1), aggregate: 'count' });
  assert.ok('result' in grouped);
  assert.deepEqual(grouped.result.page.groups.map((g) => g.key['month']), ['2026-09-01', '2026-10-01', '2026-11-01']);
  const shape = shapeOf(grouped.result);
  assert.equal(chosenOf(shape), 'series');
  assert.equal(shape.structure.orderedByTime, true);
  assert.deepEqual(shape.fits, ['series', 'composition', 'table']);
});

test('a single figure is a sentence that names what it counts (the UI walkthrough: "Objects is 14")', () => {
  const one = (fn: 'count' | 'sum', value: number, extra: Partial<Result> = {}) => result({
    subjectTypeId: T, measures: [{ as: 'm', fn, node: 0, ...(fn === 'sum' ? { property: P(2) } : {}) }], total: 1,
    page: { index: 0, count: 1, objects: [], groups: [{ key: {}, measures: { m: value }, objects: value, excluded: {} }] }, ...extra,
  });
  assert.equal(proseOf(one('count', 14), shapeOf(one('count', 14)), names)[0], 'There are 14 suppliers.');
  assert.equal(proseOf(one('count', 1), shapeOf(one('count', 1)), names)[0], 'There is 1 supplier.');
  assert.equal(proseOf(one('sum', 1200), shapeOf(one('sum', 1200)), names)[0], 'The total amount is 1,200.');
  const unnamed = one('count', 3, { subjectTypeId: undefined });
  assert.equal(proseOf(unnamed, shapeOf(unnamed), names)[0], 'There are 3 objects.', 'with no type to name, still a sentence');
});

test('a list is a ranking only when it was sorted by its figure (the UI walkthrough: a list drawn as bars by rating)', () => {
  const list = (orderedBy?: Result['orderedBy']) => result({
    kind: 'objects', columns: [column(1, 'name', 'string'), column(3, 'rating', 'integer')], total: 3, ...(orderedBy === undefined ? {} : { orderedBy }),
    page: { index: 0, count: 1, groups: [], objects: [object('a', { name: 'Acme', rating: 10 }), object('b', { name: 'Brill', rating: 12 }), object('c', { name: 'Cobalt', rating: 95 })] },
  });
  assert.equal(chosenOf(shapeOf(list())), 'table', 'asked for a list: a list');
  assert.ok(!shapeOf(list()).fits.includes('ranking'));
  assert.equal(chosenOf(shapeOf(list([{ apiName: 'rating', direction: 'desc' }]))), 'ranking', 'asked for the highest rated: a ranking');
  assert.equal(chosenOf(shapeOf(list([{ apiName: 'name', direction: 'asc' }]))), 'table', 'sorted by name: still a list');
});

test('a list is named by its rows\' titles, in the order asked; without its title in the answer, only counted', () => {
  const titled: Names = { ...names, title: () => P(1) };
  const rows = (orderedBy?: Result['orderedBy'], columns = [column(1, 'name', 'string'), column(3, 'rating', 'integer')]) => result({
    kind: 'objects', subjectTypeId: T, columns, total: 3, ...(orderedBy === undefined ? {} : { orderedBy }),
    page: { index: 0, count: 1, groups: [], objects: [
      object('c', { name: null, rating: 95 }, { disputed: ['name'], held: { name: [{ connectionId: C1, value: 'Cobalt' }, { connectionId: C2, value: 'Cobalt (erp)' }] } }),
      object('b', { name: 'Brill', rating: 12 }), object('a', { name: 'Acme', rating: 10 }),
    ] },
  });
  const top = rows([{ apiName: 'rating', direction: 'desc' }]);
  assert.equal(proseOf(top, shapeOf(top), titled)[0], '3 suppliers, by rating highest first: Cobalt / Cobalt (erp) (95), Brill (12) and Acme (10).');
  assert.equal(proseOf(rows(), shapeOf(rows()), titled)[0], '3 suppliers: Cobalt / Cobalt (erp), Brill and Acme.');
  const regions = rows(undefined, [column(4, 'region', 'string')]);
  assert.equal(proseOf(regions, shapeOf(regions), titled)[0], '3 suppliers match.', 'no title in the answer: counted, not named by another column');
});

test('D381: an answer says what Silo\'s AI read from the text, and why any was not read', () => {
  const read = (reason: 'ai_text_off' | 'failed' | null, unread: number) => result({
    kind: 'objects', subjectTypeId: T, total: 4, page: { index: 0, count: 1, groups: [], objects: [] },
    extracted: [{ apiName: 'amount', displayName: 'Amount', read: 4 - unread, found: 2, unread, reason }],
  });
  assert.ok(proseOf(read(null, 0), shapeOf(read(null, 0)), names).includes('Amount was read from the text by Silo\'s AI: 2 of 4 suppliers read stated it.'));
  assert.ok(proseOf(read('ai_text_off', 4), shapeOf(read('ai_text_off', 4)), names).some((s) => s.includes('switched off Silo\'s AI reading this system\'s text')));
  assert.ok(proseOf(read('failed', 1), shapeOf(read('failed', 1)), names).some((s) => s.includes('unknown, not zero')));
});

test('D388: a value that points at another object is said by that object\'s name; one not named stays as it is', async () => {
  const { columnValue } = await import('../src/utils/value.util.ts');
  const supplier = { dataType: 'string', references: { titles: { s01: 'Acme Ltd', s02: 'Brill plc / Brill plc (erp)' } } };
  assert.equal(columnValue(supplier, 's01'), 'Acme Ltd');
  assert.equal(columnValue(supplier, 's02'), 'Brill plc / Brill plc (erp)');
  assert.equal(columnValue(supplier, 's99'), 's99', 'not found for the reader: the identifier');
  assert.equal(columnValue({ dataType: 'decimal' }, 1234.5), '1,234.5');
  assert.equal(columnValue(undefined, null), '—');
});

test('D401: a figure in its currency; amounts in several are never added, and the sentence says which; a list shows each amount in its own', async () => {
  const { columnValue } = await import('../src/utils/value.util.ts');
  const total = result({
    measures: [{ as: 'spent', fn: 'sum', node: 0, property: P(2) }], total: 1,
    page: { index: 0, count: 1, objects: [], groups: [{ key: {}, measures: { spent: 3787.45 }, objects: 4, excluded: {}, currencies: { spent: { code: 'GBP', mixed: [] } } }] },
  });
  assert.equal(proseOf(total, shapeOf(total), names)[0], 'The total amount is £3,787.45.');
  const mixed = result({
    measures: [{ as: 'spent', fn: 'sum', node: 0, property: P(2) }], total: 1,
    page: { index: 0, count: 1, objects: [], groups: [{ key: {}, measures: { spent: null }, objects: 3, excluded: {}, currencies: { spent: { code: null, mixed: ['EUR', 'GBP'] } } }] },
  });
  assert.equal(proseOf(mixed, shapeOf(mixed), names)[0], 'The total amount is not added: the amounts are in EUR and GBP. Ask for one currency, or by currency.');
  // A row's amount in the currency its row holds, written as receipts write it.
  const amount = { dataType: 'decimal', currency: { from: 'currency' } };
  assert.equal(columnValue(amount, 12.5, { currency: '€' }), '€12.50');
  assert.equal(columnValue(amount, 12.5, { currency: 'gbp' }), '£12.50');
  assert.equal(columnValue(amount, 12.5, { currency: null }), '12.5', 'no currency held: the plain number, never a guess');
  assert.equal(columnValue({ dataType: 'decimal', currency: { code: 'USD' } }, 1200, {}), 'US$1,200.00');
});
