// Apps drafted by Silo's AI (8 Dec 2026): the AI's app in names found again as ids, and a draft named for the AI to
// change, over a hand-built vocabulary. What resolves validates as a person's save does; what does not is said.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { namedApp, type NamedApp } from '../../src/contracts/studio/drafting.contract.ts';
import { nameDefinition, resolveNamed, settle, vocabularyFor, type Lookup } from '../../src/services/studio/draftNames.service.ts';
import type { AppWidget } from '../../src/contracts/studio/definition.contract.ts';
import { validate, type ActionTypeFact } from '../../src/services/studio/validator.service.ts';
import { predicateTest } from '../../src/services/executor/setMembers.service.ts';
import { isoToday } from '../../src/utils/time.util.ts';

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VEHICLE = u(1);
const UNIT = u(2);
const REG = u(11);
const STATUS = u(12);
const MILEAGE = u(13);
const WHERE = u(14);
const SECRET = u(15);
const UNIT_NAME = u(21);
const LINK = u(31);
const ACT = u(51);
const METRIC = u(61);

const prop = (identityId: string, apiName: string, displayName: string, dataType: string, values: string[] = []) =>
  ({ identityId, apiName, displayName, dataType, description: null, masked: false, isTimeField: false, values });
const lookup: Lookup = {
  types: [
    { id: VEHICLE, apiName: 'vehicle', displayName: 'Vehicle', pluralName: 'Vehicles', description: 'A fleet vehicle', titleProperty: REG, properties: [
      prop(REG, 'registration', 'Registration', 'string'), prop(STATUS, 'status', 'Status', 'enum', ['available', 'off road']),
      prop(MILEAGE, 'mileage', 'Mileage', 'integer'), prop(WHERE, 'location', 'Location', 'geopoint'),
    ] },
    { id: UNIT, apiName: 'unit', displayName: 'Unit', pluralName: 'Units', description: null, titleProperty: UNIT_NAME, properties: [prop(UNIT_NAME, 'name', 'Name', 'string')] },
  ],
  links: [{ id: LINK, apiName: 'unit_vehicles', forwardName: 'has vehicles', reverseName: 'belongs to', fromTypeId: UNIT, toTypeId: VEHICLE }],
  actions: [{ id: ACT, apiName: 'set_vehicle_status', displayName: 'Set a vehicle\'s status', description: null, objectTypeId: VEHICLE, parameters: [{ name: 'status', type: 'string' }] }],
  metrics: [{ id: METRIC, apiName: 'availability', displayName: 'Availability', description: 'Share of vehicles available', objectTypeId: VEHICLE }],
};

// The validator's manifest: the same types, as the ontology holds them (one property more than this person may see).
const property = (identityId: string, apiName: string, dataType: string) => ({
  identityId, apiName, displayName: apiName, description: null, dataType, typeParams: {}, nullable: true, isMatchKey: false,
  sharedPropertyId: null, computedFunctionVersionId: null, status: 'active', mappings: [],
});
const type = (id: string, apiName: string, properties: ReturnType<typeof property>[]) => ({
  id, typeVersionId: u(900 + Number(id.slice(-2))), apiName, status: 'active', displayName: apiName, pluralName: `${apiName}s`, description: null,
  resolutionClass: 'single_source', matchKeys: [], primaryKeyPropertyIdentityId: properties[0]!.identityId, titlePropertyIdentityId: properties[0]!.identityId,
  defaultTimeFieldPropertyIdentityId: null, contributingObjects: [], properties, timeFields: [], implements: [], visual: {},
});
const manifest = {
  schemaVersion: '1', organisationId: u(99),
  version: { id: u(98), branchId: u(97), branchKind: 'main', sequence: 7, parentVersionId: null, kind: 'merge', manifestHash: 'a'.repeat(64), createdAt: '' },
  objectTypes: [
    type(VEHICLE, 'vehicle', [property(REG, 'registration', 'string'), property(STATUS, 'status', 'enum'), property(MILEAGE, 'mileage', 'integer'),
      property(WHERE, 'location', 'geopoint'), property(SECRET, 'secret_note', 'string')]),
    type(UNIT, 'unit', [property(UNIT_NAME, 'name', 'string')]),
  ],
  linkTypes: [{ id: LINK, apiName: 'unit_vehicles', status: 'active', forwardName: 'has vehicles', reverseName: 'belongs to', fromTypeId: UNIT, toTypeId: VEHICLE,
    cardinality: 'one_to_many', routes: [], defaultRouteId: null }],
  sharedProperties: [], interfaces: [], functions: [],
  metrics: [{ id: METRIC, apiName: 'availability', status: 'active', displayName: 'Availability', description: null, objectTypeId: VEHICLE, measure: 'share',
    propertyIdentityId: null, where: [], share: [{ propertyIdentityId: STATUS, op: 'eq', value: 'available' }], unit: 'percent', better: 'higher', target: 95, timePropertyIdentityId: null }],
} as unknown as OntologyManifest;
const facts = new Map<string, ActionTypeFact>([[ACT, { id: ACT, status: 'confirmed', objectTypeId: VEHICLE }]]);

const answer: NamedApp = namedApp.parse({
  variables: [
    { name: 'offRoad', kind: 'objectSet', objectType: 'Vehicle', filter: 'object.Status == "off road"' },
    // Followed the wrong way round: only reverse fits from a vehicle.
    { name: 'units', kind: 'objectSet', objectType: 'vehicle', follow: [{ link: 'unit_vehicles', direction: 'forward' }] },
  ],
  pages: [{ id: 'board', title: 'Off road', widgets: [
    { id: 'intro', kind: 'markdown', grid: [1, 1, 12, 1], text: '# {{count:offRoad}} {{label:Vehicles}} off road' },
    { id: 'filters', kind: 'filterControls', grid: [1, 2, 12, 1], target: 'offRoad', facets: ['status'], search: true },
    { id: 'available', kind: 'metric', grid: [1, 3, 3, 2], title: 'Availability', aggregate: 'count', metric: 'Availability' },
    { id: 'miles', kind: 'metric', grid: [4, 3, 3, 2], source: 'offRoad', aggregate: 'sum', measure: 'Mileage' },
    // The selection it picks into is not declared: declared, of the table's type.
    { id: 'table', kind: 'objectTable', grid: [1, 5, 8, 6], title: 'Vehicles off road', source: 'offRoad', columns: ['registration', 'Mileage'], selects: 'picked' },
    { id: 'detail', kind: 'objectViewEmbed', grid: [9, 5, 4, 5], source: 'picked' },
    { id: 'act', kind: 'actionButton', grid: [9, 10, 4, 1], action: 'Set a vehicle\'s status', target: 'picked', label: 'Back on road' },
    { id: 'where', kind: 'map', grid: [1, 11, 12, 6], source: 'offRoad', location: 'location' },
  ] }],
  events: [],
});

describe('an app in names, found again', () => {
  test('every name resolves to its id, and the result validates as a person\'s save would', () => {
    const { definition, problems } = resolveNamed(answer, lookup, 7);
    assert.deepEqual(problems, []);
    assert.deepEqual(definition.variables['offRoad'], { kind: 'objectSet', objectTypeId: VEHICLE, filter: { cel: 'object.status == "off road"', properties: [STATUS] } });
    assert.deepEqual(definition.variables['units'], { kind: 'objectSet', objectTypeId: VEHICLE, traversal: [{ linkTypeId: LINK, direction: 'reverse' }] });
    assert.deepEqual(definition.variables['picked'], { kind: 'selection', objectTypeId: VEHICLE });
    const widgets = new Map(definition.pages[0]!.widgets.map((w) => [w.id, w]));
    assert.deepEqual(widgets.get('table'), { id: 'table', grid: [1, 5, 8, 6], title: 'Vehicles off road', kind: 'objectTable', source: 'offRoad', columns: [REG, MILEAGE], emits: { selectionChanged: 'picked' } });
    assert.deepEqual(widgets.get('available'), { id: 'available', grid: [1, 3, 3, 2], title: 'Availability', kind: 'metric', aggregate: 'count', metricId: METRIC });
    assert.equal((widgets.get('intro') as { text: string }).text, `# {{count:offRoad}} {{label:${VEHICLE}}} off road`);
    assert.deepEqual(definition.actions, [ACT]);
    const checked = validate(definition, manifest, facts);
    assert.deepEqual(checked.findings, []);
  });

  test('what has no name in the vocabulary is said, never guessed', () => {
    const wrong = namedApp.parse({
      variables: [{ name: 'parts', kind: 'objectSet', objectType: 'spare_part' }, { name: 'vehicles', kind: 'objectSet', objectType: 'vehicle' }],
      pages: [{ id: 'p', title: 'P', widgets: [
        { id: 't', kind: 'objectTable', grid: [1, 1, 12, 4], source: 'vehicles', columns: ['registration', 'colour'] },
        { id: 'b', kind: 'actionButton', grid: [1, 5, 3, 1], action: 'scrap_vehicle', label: 'Scrap' },
      ] }],
      events: [],
    });
    const { definition, problems } = resolveNamed(wrong, lookup, 7);
    assert.deepEqual(problems, [
      'variable parts: there is no object type called spare_part',
      'widget t.columns.1: vehicle has no property called colour',
      'widget b: there is no Action called scrap_vehicle',
    ]);
    // The column found stays; the button with no Action is left out.
    assert.deepEqual(definition.pages[0]!.widgets.map((w) => w.id), ['t']);
  });

  test('ENG-567: a table\'s linked columns by name, through a column that names another record; one through a column that names none is said', () => {
    const UNIT_CODE = u(16);
    const withUnit: Lookup = { ...lookup, types: lookup.types.map((t) => (t.id === VEHICLE
      ? { ...t, properties: [...t.properties, { ...prop(UNIT_CODE, 'unit_code', 'Unit code', 'string'), pointsAt: UNIT }] } : t)) };
    const named = namedApp.parse({
      variables: [{ name: 'vehicles', kind: 'objectSet', objectType: 'vehicle' }],
      pages: [{ id: 'p', title: 'P', widgets: [
        { id: 't', kind: 'objectTable', grid: [1, 1, 12, 4], source: 'vehicles', columns: ['registration', 'unit_code'],
          linked: [{ through: 'unit_code', field: 'name' }, { through: 'registration', field: 'name' }] },
      ] }],
      events: [],
    });
    const { definition, problems } = resolveNamed(named, withUnit, 7);
    assert.deepEqual(problems, ['widget t.linked.1: registration does not name another record, so nothing is read through it']);
    const table = definition.pages[0]!.widgets[0] as { linkedColumns?: { via: string; property: string }[] };
    assert.deepEqual(table.linkedColumns, [{ via: UNIT_CODE, property: UNIT_NAME }]);
    // Named again for the AI to change: as it was.
    const again = nameDefinition(definition, withUnit).named.pages[0]!.widgets[0] as { linked?: { through: string; field: string }[] };
    assert.deepEqual(again.linked, [{ through: 'unit_code', field: 'name' }]);
    assert.match(JSON.stringify(vocabularyFor(withUnit)), /names a unit, whose other properties a table can show as linked columns/);
  });

  test('a draft named for the AI to change keeps what its asker may not see, and comes back as it was', () => {
    const { definition } = resolveNamed(answer, lookup, 7);
    // A co-editor's column this person may not see.
    const table = definition.pages[0]!.widgets.find((w) => w.id === 'table') as { columns: string[] };
    table.columns.push(SECRET);
    const { named, hidden } = nameDefinition(definition, lookup);
    const namedTable = named.pages[0]!.widgets.find((w) => w.id === 'table') as { columns: string[] };
    assert.deepEqual(namedTable.columns, ['registration', 'mileage', '#hidden:1']);
    assert.equal(JSON.stringify(named).includes(SECRET), false);
    const again = resolveNamed(namedApp.parse(named), lookup, 7, hidden);
    assert.deepEqual(again.problems, []);
    assert.deepEqual(again.definition, definition);
  });

  test('the vocabulary the model is told: names, listed values and readings; no record', () => {
    const v = vocabularyFor(lookup);
    assert.deepEqual(v.objectTypes?.[0]?.properties.find((p) => p.name === 'status')?.values, ['available', 'off road']);
    assert.match(v.linkTypes?.[0]?.description ?? '', /reads "has vehicles"; reverse, "belongs to"/);
    assert.deepEqual(v.actionTypes?.[0]?.parameters, [{ name: 'status', type: 'string' }]);
    assert.deepEqual(v.metrics?.map((m) => m.name), ['availability']);
  });

  test('a filter reads today, the date as text, so a date or timestamp before it compares as text', () => {
    const late = namedApp.parse({
      variables: [{ name: 'late', kind: 'objectSet', objectType: 'vehicle', filter: 'object.mileage > 10 && object.status < today' }],
      pages: [{ id: 'p', title: 'P', widgets: [{ id: 't', kind: 'objectTable', grid: [1, 1, 12, 4], source: 'late', columns: ['registration'] }] }], events: [],
    });
    const { definition } = resolveNamed(late, lookup, 7);
    assert.deepEqual(validate(definition, manifest, facts).findings, []);
    const before = predicateTest('object.due_date < today');
    assert.equal(before({ due_date: '2001-01-01' }), true);
    assert.equal(before({ due_date: '2999-01-01' }), false);
    assert.equal(before({ due_date: `${isoToday()}T23:59:00Z` }), false);
    assert.equal(predicateTest('object.due_date == today')({ due_date: isoToday() }), true);
  });

  test('a page laid out to show: tall enough for each kind and its title, none over another, in the AI\'s order', () => {
    const w = (id: string, kind: string, grid: number[], title?: string) => ({ id, kind, grid, ...(title === undefined ? {} : { title }) }) as unknown as AppWidget;
    const out = settle([
      w('filters', 'filterControls', [1, 1, 12, 1], 'Narrow it'),
      w('count', 'metric', [1, 2, 3, 1], 'How many'),
      w('table', 'objectTable', [1, 3, 8, 6]),
      w('act', 'actionButton', [9, 3, 4, 1], 'Act'),
      w('wide', 'chart', [10, 1, 9, 2]),
    ]);
    assert.deepEqual(out.map((x) => [x.id, x.grid]), [
      ['filters', [1, 1, 12, 2]],
      ['count', [1, 3, 3, 2]],
      ['table', [1, 5, 8, 6]],
      // Below the chart, which comes first (row 1) and so is placed first, once it is cut to the grid's width.
      ['act', [9, 7, 4, 2]],
      ['wide', [10, 3, 3, 4]],
    ]);
  });

  test('a custom piece in names: what each source reads found on its own type, its Actions declared, its pick of its type', () => {
    const piece = namedApp.parse({
      variables: [{ name: 'vehicles', kind: 'objectSet', objectType: 'vehicle' }],
      pages: [{ id: 'p', title: 'P', widgets: [{
        id: 'grid', kind: 'custom', grid: [1, 1, 12, 6], title: 'Readiness', sources: [{ variable: 'vehicles', properties: ['registration', 'Status'] }],
        actions: ['set_vehicle_status'], selects: 'picked', code: 'function main(data: any) { return { html: "", css: "" }; }',
      }] }], events: [],
    });
    const { definition, problems } = resolveNamed(piece, lookup, 7);
    assert.deepEqual(problems, []);
    assert.deepEqual(definition.pages[0]!.widgets[0], {
      id: 'grid', grid: [1, 1, 12, 6], title: 'Readiness', kind: 'custom', sources: [{ variable: 'vehicles', properties: [REG, STATUS] }],
      actions: [ACT], code: 'function main(data: any) { return { html: "", css: "" }; }', emits: { selectionChanged: 'picked' },
    });
    assert.deepEqual(definition.actions, [ACT]);
    assert.deepEqual(validate(definition, manifest, facts).findings, []);
    // Named again for a change, as it was.
    const { named, hidden } = nameDefinition(definition, lookup);
    assert.deepEqual(resolveNamed(namedApp.parse(named), lookup, 7, hidden).definition, definition);
  });
});
