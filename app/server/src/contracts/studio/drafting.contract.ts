// Apps drafted by Silo's AI (Tommy, 8 Dec 2026: "an ai builder which creates a draft and you can edit it later"). A
// person describes the app they want in their own words; Silo's AI builds a draft from the organisation's names (the
// types, properties, links, Actions and metrics this person may see) and the widget catalogue, and the draft opens in
// the editor as any other, to be changed by hand or by asking again. Each change asked for can be undone.
//
// The AI writes and reads an app in names (namedApp), never ids: Studio resolves every name against the asker's own
// vocabulary and validates the result as it validates every save, and an AI's draft is saved with its findings like a
// person's. The AI never types a figure: every number an app shows is a widget read for its viewer when it opens.
//
// Slow work (4 Dec 2026): the request returns at once and Studio's worker drafts as the person who asked; the drafting
// record says how far it got, what the AI assumed and what it could not do.

import { z } from 'zod';
import { ARCHETYPES, CANVAS_LAYOUTS } from '../canvas-layout/layout.contract.ts';
import { EFFORTS } from '../compile/compile.contract.ts';
import { defineContract } from '../endpoint.contract.ts';
import { appVersionView, appView } from './app.contract.ts';
import { gridPlacement, MAX_PIECE_CODE } from './definition.contract.ts';

// ----------------------------------------------------------------------------- an app in names

const widgetId = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const variableName = z.string().regex(/^[a-z][A-Za-z0-9_]{0,39}$/);
/** A name from the vocabulary: an API name as listed (a display name is also found). */
const name = z.string().trim().min(1).max(200);
const names = (max: number) => z.array(name).max(max);
const AGGREGATES = ['count', 'sum', 'avg', 'min', 'max'] as const;
const words = (max: number) => z.string().trim().min(1).max(max);

/** A variable, named: an object set is a type, an optional CEL filter over object.<property> and the app's parameters, and links followed. */
export const namedVariable = z.discriminatedUnion('kind', [
  z.strictObject({
    name: variableName, kind: z.literal('objectSet'), objectType: name,
    filter: z.string().trim().min(1).max(2_000).optional(),
    follow: z.array(z.strictObject({ link: name, direction: z.enum(['forward', 'reverse']) })).max(5).optional(),
  }),
  z.strictObject({ name: variableName, kind: z.literal('selection'), objectType: name }),
  z.strictObject({
    name: variableName, kind: z.literal('parameter'), type: z.enum(['text', 'number', 'date', 'period', 'boolean', 'enumeration']),
    options: z.array(words(100)).max(100).optional(),
  }),
  z.strictObject({ name: variableName, kind: z.literal('scenario') }),
]);
export type NamedVariable = z.infer<typeof namedVariable>;

const common = { id: widgetId, grid: gridPlacement, title: words(120).optional() };
const w = <K extends string, S extends z.ZodRawShape>(kind: K, shape: S) => z.strictObject({ ...common, kind: z.literal(kind), ...shape });

/** A widget, named: each binds variables by name and properties by their names on the source's type. */
export const namedWidget = z.discriminatedUnion('kind', [
  w('objectTable', {
    source: variableName, columns: names(30).min(1), selects: variableName.optional(),
    /** B4: the order it opens in and rows coloured by rules, both over its own columns, by name. */
    sort: z.strictObject({ column: name, direction: z.enum(['asc', 'desc']) }).optional(),
    rowRules: z.array(z.strictObject({
      column: name, op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains']), value: z.union([z.string().max(200), z.number(), z.boolean()]),
      tone: z.enum(['danger', 'warn', 'ok', 'info']), label: z.string().trim().min(1).max(60).optional(),
    })).max(10).optional(),
    /** ENG-567: other properties of the records a column names (through: one of its columns; field: a property of the type it names). */
    linked: z.array(z.strictObject({ through: name, field: name })).max(10).optional(),
  }),
  w('objectList', { source: variableName, properties: names(4), selects: variableName.optional() }),
  w('propertyList', { source: variableName, properties: names(50).min(1) }),
  w('objectViewEmbed', { source: variableName }),
  w('canvasEmbed', { source: variableName, layout: z.enum(CANVAS_LAYOUTS), selects: variableName.optional() }),
  w('chart', { source: variableName, aggregate: z.enum(AGGREGATES), measure: name.optional(), groupBy: name.optional(), archetype: z.enum(ARCHETYPES).optional(), topN: z.int().min(1).max(50).optional() }),
  w('metric', {
    source: variableName.optional(), aggregate: z.enum(AGGREGATES), measure: name.optional(), metric: name.optional(),
    format: z.enum(['number', 'integer', 'money', 'percent']).optional(), decimals: z.int().min(0).max(4).optional(),
    thresholds: z.strictObject({ direction: z.enum(['above', 'below']), warn: z.number().optional(), danger: z.number().optional() }).optional(),
  }),
  w('filterControls', { target: variableName, facets: names(20), search: z.boolean(), period: name.optional() }),
  w('actionForm', { action: name, target: variableName.optional() }),
  w('actionButton', { action: name, target: variableName.optional(), label: words(60) }),
  w('askPanel', { scope: z.array(variableName).max(10) }),
  w('approvalInbox', {}),
  w('scenarioControl', { variable: variableName }),
  w('map', { source: variableName, location: name }),
  w('timeline', { source: variableName }),
  w('markdown', { text: z.string().max(4_000) }),
  /** A custom piece: TypeScript main(data) returning { html, css }, over its sources' rows (definition.contract.ts). */
  w('custom', {
    sources: z.array(z.strictObject({ variable: variableName, properties: names(30) })).min(1).max(4),
    actions: names(10).optional(), selects: variableName.optional(), code: z.string().min(1).max(MAX_PIECE_CODE),
  }),
]);
export type NamedWidget = z.infer<typeof namedWidget>;

export const namedEffect = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('setVariable'), variable: variableName, from: variableName }),
  z.strictObject({ kind: z.literal('clearVariable'), variable: variableName }),
  z.strictObject({ kind: z.literal('navigate'), page: widgetId }),
  z.strictObject({ kind: z.literal('openObjectView'), variable: variableName }),
  z.strictObject({ kind: z.literal('openActionForm'), action: name, target: variableName.optional() }),
  z.strictObject({ kind: z.literal('openAsk'), scope: z.array(variableName).max(10) }),
  z.strictObject({ kind: z.literal('refreshWidget'), widget: widgetId }),
]);

export const namedApp = z.strictObject({
  variables: z.array(namedVariable).max(60),
  pages: z.array(z.strictObject({ id: widgetId, title: words(120), widgets: z.array(namedWidget).max(60) })).min(1).max(20),
  events: z.array(z.strictObject({
    widget: widgetId, event: z.string().regex(/^[a-z][A-Za-z]{0,39}$/), condition: z.string().trim().min(1).max(2_000).optional(),
    then: z.array(namedEffect).min(1).max(8),
  })).max(200),
});
export type NamedApp = z.infer<typeof namedApp>;

/** What the AI answers: the app in names, its name and line, and what it assumed or could not do (said to the person). */
export const draftAnswer = z.strictObject({
  name: words(200),
  description: z.string().trim().max(500),
  app: namedApp,
  assumptions: z.array(words(300)).max(10),
  notDone: z.array(words(300)).max(10),
});
export type DraftAnswer = z.infer<typeof draftAnswer>;

// ----------------------------------------------------------------------------- the drafting record

export const DRAFTING_STATES = ['queued', 'working', 'done', 'failed', 'cancelled'] as const;

export const appDraftingView = z.object({
  id: z.uuid(),
  appId: z.uuid(),
  /** create: the app's first draft from a description; change: the open draft changed as asked. */
  mode: z.enum(['create', 'change']),
  /** The person's own words. */
  request: z.string(),
  effort: z.enum(EFFORTS),
  state: z.enum(DRAFTING_STATES),
  /** How far it has got while working: reading_model, drafting, checking, correcting, saving. */
  stage: z.string().nullable(),
  requestedBy: z.uuid(),
  assumptions: z.array(z.string()),
  notDone: z.array(z.string()),
  /** Things to fix the saved draft still has, once done. */
  findings: z.int().nullable(),
  failureMessage: z.string().nullable(),
  /** The draft it changed: a change can be undone while the draft is as Silo left it. */
  draftVersion: z.int(),
  /** ENG-568: the branch whose draft it changed; null for main's. */
  branchId: z.uuid().nullable(),
  undoable: z.boolean(),
  undoneAt: z.string().nullable(),
  jobId: z.uuid().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type AppDraftingView = z.infer<typeof appDraftingView>;

const CALLERS = ['gateway'] as const;
const appParams = z.strictObject({ appId: z.uuid() });

/** A new app from a description: made at once with an empty page, its first draft built in the background. */
export const draftApp = defineContract({
  service: 'studio', name: 'draftApp', method: 'POST', path: '/v1/studio/app-drafts', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    description: z.string().trim().min(3).max(2_000),
    /** The person's name for it; absent, the AI names it. */
    name: z.string().trim().min(1).max(200).optional(),
    effort: z.enum(EFFORTS).default('medium'),
  }),
  response: z.object({ app: appView, drafting: appDraftingView }),
});

/** The open draft changed as asked, in the background; refused while another request on it is working. */
export const askToChangeApp = defineContract({
  service: 'studio', name: 'askToChangeApp', method: 'POST', path: '/v1/studio/apps/:appId/drafting', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: appParams,
  body: z.strictObject({
    request: z.string().trim().min(3).max(2_000),
    effort: z.enum(EFFORTS).default('medium'),
    /** The draft as the person last read it: a change asked over edits they have not seen is refused. */
    lockVersion: z.int().min(1),
    /** ENG-568: a branch's draft rather than main's (its lockVersion is the branch draft's). */
    branchId: z.uuid().optional(),
  }),
  response: appDraftingView,
});

export const listAppDrafting = defineContract({
  service: 'studio', name: 'listAppDrafting', method: 'GET', path: '/v1/studio/apps/:appId/drafting', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: appParams,
  response: z.object({ drafting: z.array(appDraftingView) }),
});

/** A change Silo made put back: the draft as it was before, while nobody has changed it since. */
export const undoAppDrafting = defineContract({
  service: 'studio', name: 'undoAppDrafting', method: 'POST', path: '/v1/studio/apps/:appId/drafting/:draftingId/undo', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ appId: z.uuid(), draftingId: z.uuid() }),
  body: z.strictObject({}),
  response: z.object({ drafting: appDraftingView, draft: appVersionView }),
});
