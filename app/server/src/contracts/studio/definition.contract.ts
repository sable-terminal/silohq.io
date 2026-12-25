// A Studio app definition (spec 35.2): data, not code. One JSON document of pages on a
// 12-column grid, widgets from a closed catalogue, variables that hold definitions and
// references (never values), events with a closed set of effects, and the ontology
// Functions and Action types the app may use. Executed by one generic runtime under the
// viewer's permissions.
//
// Every reference is an id, as in plans and the manifest: object types, property
// identities, link types and functions of the bound ontology version (ontologyVersion is
// main's sequence), Action types by id. This schema is the shape; the validator
// (services/studio/validator.service.ts) checks references, kinds, the grid and the event
// graph, and refuses rather than repairs.
//
// No script runs in an app's page (35.4): logic is an ontology Function, and inline logic only
// a CEL predicate on an event condition or a visibility rule, over the app's variables. A
// custom piece (8 Dec 2026, amending 35.4) is code, but it never runs in the page: Studio runs
// it in the sandbox (utils/sandbox.util.ts: no network, no host, bounded) over the rows the
// viewer may see, and the page shows the HTML it returns, cleaned, in a frame where no script
// runs. It reads and picks; it never writes.

import { z } from 'zod';
import { ARCHETYPES, CANVAS_LAYOUTS } from '../canvas-layout/layout.contract.ts';

export const APP_SCHEMA_VERSION = '1';

const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower snake case, at most 40 characters');
const variableName = z.string().regex(/^[a-z][A-Za-z0-9_]{0,39}$/, 'a variable name: letters, digits, underscores');
const cel = z.string().trim().min(1).max(2_000);
const ids = (max: number) => z.array(z.uuid()).max(max);

/** Column, row, column span, row span on the 12-column grid; no absolute positioning (35.2). */
export const gridPlacement = z.tuple([z.int().min(1).max(12), z.int().min(1).max(200), z.int().min(1).max(12), z.int().min(1).max(50)]);

export const variable = z.discriminatedUnion('kind', [
  /** A definition of type, filter and traversal: members are never stored (35.2). */
  z.strictObject({
    kind: z.literal('objectSet'),
    objectTypeId: z.uuid(),
    /** CEL over `object` and parameters, declaring the property identities it reads. */
    filter: z.strictObject({ cel, properties: ids(50) }).optional(),
    traversal: z.array(z.strictObject({ linkTypeId: z.uuid(), direction: z.enum(['forward', 'reverse']) })).max(5).optional(),
  }),
  /** Object references a widget emits. */
  z.strictObject({ kind: z.literal('selection'), objectTypeId: z.uuid() }),
  /** A typed scalar. */
  z.strictObject({
    kind: z.literal('parameter'),
    type: z.enum(['text', 'number', 'date', 'period', 'boolean', 'enumeration']),
    options: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  }),
  /** A scenario branch reference. */
  z.strictObject({ kind: z.literal('scenario') }),
]);
export type AppVariable = z.infer<typeof variable>;

/** title (8 Dec 2026): the heading its frame shows, in the author's words; absent, the frame names what it shows. */
const base = { id, grid: gridPlacement, visibleWhen: cel.optional(), title: z.string().trim().min(1).max(120).optional() };
const emits = z.strictObject({ selectionChanged: variableName }).partial().optional();

export const WIDGET_KINDS = [
  'objectTable', 'objectList', 'propertyList', 'objectViewEmbed', 'canvasEmbed', 'chart', 'metric', 'filterControls', 'actionForm',
  'actionButton', 'askPanel', 'approvalInbox', 'scenarioControl', 'map', 'timeline', 'markdown', 'custom',
] as const;

/** A custom piece's code, at most (characters). */
export const MAX_PIECE_CODE = 64_000;

export const widget = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base, kind: z.literal('objectTable'), source: variableName, columns: ids(30).min(1), emits,
    /** B4 (8 Dec 2026): the order it opens in, by one of its columns; the viewer may sort it another way. */
    sort: z.strictObject({ property: z.uuid(), direction: z.enum(['asc', 'desc']) }).optional(),
    /** B4: a row coloured where one of its values meets a rule (the first rule met wins), saying why on the row. */
    rowRules: z.array(z.strictObject({
      property: z.uuid(), op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains']),
      value: z.union([z.string().max(200), z.number(), z.boolean()]), tone: z.enum(['danger', 'warn', 'ok', 'info']),
      label: z.string().trim().min(1).max(60).optional(),
    })).max(10).optional(),
    /**
     * ENG-567: other fields of the records a column points at (an order's supplier's country): each through one of its own
     * columns holding another record's key (via) to a property of that record's type, shown after its own columns.
     */
    linkedColumns: z.array(z.strictObject({ via: z.uuid(), property: z.uuid() })).max(10).optional(),
  }),
  z.strictObject({ ...base, kind: z.literal('objectList'), source: variableName, properties: ids(4), emits }),
  z.strictObject({ ...base, kind: z.literal('propertyList'), source: variableName, properties: ids(50).min(1) }),
  z.strictObject({ ...base, kind: z.literal('objectViewEmbed'), source: variableName }),
  z.strictObject({ ...base, kind: z.literal('canvasEmbed'), source: variableName, layout: z.enum(CANVAS_LAYOUTS), emits }),
  z.strictObject({
    ...base, kind: z.literal('chart'), source: variableName,
    measure: z.strictObject({ aggregate: z.enum(['count', 'sum', 'avg', 'min', 'max']), property: z.uuid().optional() }),
    groupBy: z.uuid().optional(),
    /** The author's override of the archetype chosen by structure (31.4), recorded. */
    archetype: z.enum(ARCHETYPES).optional(),
    /** B4: only the N largest groups by its measure, the rest said and not drawn. */
    topN: z.int().min(1).max(50).optional(),
  }),
  /**
   * One number: a measure of a set, or (D423) one of the organisation's metrics, defined once on the ontology and worked
   * out for the viewer with its target (metricId, in place of a source; its aggregate is then not read).
   */
  z.strictObject({
    ...base, kind: z.literal('metric'), source: variableName.optional(),
    aggregate: z.enum(['count', 'sum', 'avg', 'min', 'max']), property: z.uuid().optional(), functionId: z.uuid().optional(),
    metricId: z.uuid().optional(),
    /** B4: how the number is written: a plain number, whole, pounds, or a percentage (of 100); decimals shown. */
    format: z.enum(['number', 'integer', 'money', 'percent']).optional(),
    decimals: z.int().min(0).max(4).optional(),
    /** B4: where it is coloured: warn and danger at or beyond each figure, above or below as the author says. */
    thresholds: z.strictObject({ direction: z.enum(['above', 'below']), warn: z.number().optional(), danger: z.number().optional() }).optional(),
  }),
  z.strictObject({ ...base, kind: z.literal('filterControls'), target: variableName, facets: ids(20), search: z.boolean().default(false), period: z.uuid().optional() }),
  z.strictObject({ ...base, kind: z.literal('actionForm'), actionTypeId: z.uuid(), params: z.record(z.string(), variableName).default({}) }),
  z.strictObject({
    ...base, kind: z.literal('actionButton'), actionTypeId: z.uuid(), params: z.record(z.string(), variableName).default({}),
    label: z.string().trim().min(1).max(60),
  }),
  /**
   * Ask in the app (35.5): the viewer's own thread scoped to it. aiAgentId (D395): asked of the AI agent its author chose
   * (its brief, types and tools), for each viewer it is shared with; under the viewer's own access, as any thread.
   */
  z.strictObject({ ...base, kind: z.literal('askPanel'), scope: z.array(variableName).max(10).default([]), aiAgentId: z.uuid().optional() }),
  z.strictObject({ ...base, kind: z.literal('approvalInbox') }),
  z.strictObject({ ...base, kind: z.literal('scenarioControl'), variable: variableName }),
  z.strictObject({ ...base, kind: z.literal('map'), source: variableName, geoPropertyId: z.uuid() }),
  z.strictObject({ ...base, kind: z.literal('timeline'), source: variableName }),
  /** Static text; interpolation inserts skin labels and counts, never property values: {{label:<objectTypeId>}}, {{count:<variable>}}. */
  z.strictObject({ ...base, kind: z.literal('markdown'), text: z.string().max(4_000) }),
  /**
   * A custom piece (8 Dec 2026): what no other kind shows, drawn by code its author or Silo's AI wrote. TypeScript
   * defining main(data), which returns { html, css }: run by Studio in the sandbox over the rows of its sources the
   * viewer may see (the properties named, read for them), and shown cleaned in a frame where no script runs. An element
   * marked data-select picks a record into emits; data-action opens one of its Actions' own form for a record.
   */
  z.strictObject({
    ...base, kind: z.literal('custom'),
    sources: z.array(z.strictObject({ variable: variableName, properties: ids(30) })).min(1).max(4),
    actions: ids(10).default([]),
    code: z.string().min(1).max(MAX_PIECE_CODE),
    emits,
  }),
]);
export type AppWidget = z.infer<typeof widget>;

/** Each widget kind's events (the only sources an event binding may name). */
export const WIDGET_EVENTS: Readonly<Record<AppWidget['kind'], readonly string[]>> = {
  objectTable: ['selectionChanged'], objectList: ['selectionChanged'], propertyList: [], objectViewEmbed: [], canvasEmbed: ['selectionChanged'],
  chart: ['elementSelected'], metric: [], filterControls: ['changed'], actionForm: ['submitted'], actionButton: ['clicked'], askPanel: [],
  approvalInbox: ['decided'], scenarioControl: ['changed'], map: ['selectionChanged'], timeline: [], markdown: [], custom: ['selectionChanged'],
};

/** The closed set of effects (35.2). An event cannot call an endpoint. */
export const effect = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('setVariable'), variable: variableName, from: variableName }),
  z.strictObject({ kind: z.literal('clearVariable'), variable: variableName }),
  z.strictObject({ kind: z.literal('navigate'), pageId: id }),
  z.strictObject({ kind: z.literal('openObjectView'), variable: variableName }),
  z.strictObject({ kind: z.literal('openActionForm'), actionTypeId: z.uuid(), params: z.record(z.string(), variableName).default({}) }),
  z.strictObject({ kind: z.literal('openAsk'), scope: z.array(variableName).max(10).default([]) }),
  z.strictObject({ kind: z.literal('refreshWidget'), widget: id }),
]);

export const eventBinding = z.strictObject({
  source: z.strictObject({ widget: id, event: z.string().regex(/^[a-z][A-Za-z]{0,39}$/) }),
  condition: cel.optional(),
  /** At most eight effects (35.2). */
  effects: z.array(effect).min(1).max(8),
});

export const appPage = z.strictObject({
  id,
  title: z.string().trim().min(1).max(120),
  widgets: z.array(widget).max(60),
});

export const appDefinition = z.strictObject({
  schemaVersion: z.literal(APP_SCHEMA_VERSION),
  /** Main's sequence the definition is validated against. */
  ontologyVersion: z.int().min(1),
  variables: z.record(variableName, variable).default({}),
  pages: z.array(appPage).min(1).max(20),
  events: z.array(eventBinding).max(200).default([]),
  /** The ontology Functions the app uses, by id. */
  functions: z.array(z.uuid()).max(100).default([]),
  /** The Action types the app may open, by id. */
  actions: z.array(z.uuid()).max(100).default([]),
  /** Optional mobile settings (35.11): page order and subset. */
  mobile: z.strictObject({ pages: z.array(id).max(20) }).optional(),
});
export type AppDefinition = z.infer<typeof appDefinition>;
export type AppDefinitionInput = z.input<typeof appDefinition>;

/** A validator finding: where, what, in words. An invalid draft saves with them and cannot be submitted. */
export const validationFinding = z.object({
  path: z.string(),
  code: z.string(),
  message: z.string(),
});
export type ValidationFinding = z.infer<typeof validationFinding>;
