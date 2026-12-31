// Apps drafted by Silo's AI (8 Dec 2026; contracts/studio/drafting.contract.ts). A person describes the app they want,
// or a change to the draft they have; the request is recorded with a background job beside it, and Studio's worker
// drafts as that person:
//
// 1. Their own vocabulary (compile's, as for Ask: what they may see, in their names), the confirmed Action types and
//    the organisation's metrics they may use. Nothing else reaches the model: names, never a record (62.1).
// 2. The model answers the whole app in names (draftNames.service.ts). Studio finds every name again and validates the
//    result as it validates every save; what does not resolve or validate goes back to the model once, said in names.
// 3. It is saved as the draft (the first draft of a new app, or the open draft changed) under the lock the person read:
//    a draft they saved while Silo worked is never written over. What is still wrong is saved with it, as for a person.
//
// A change keeps the draft it changed, so Undo puts it back while nobody has saved since. Each model call is charged
// as Ask's are (compile, or advanced_compile for the strongest model), keyed on the job and the call.

import { listActionTypes } from '../../contracts/actions/actionType.contract.ts';
import { getVocabulary, type Effort } from '../../contracts/compile/compile.contract.ts';
import { charge } from '../../contracts/metering/charge.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import type { AppVersionView, AppView } from '../../contracts/studio/app.contract.ts';
import { appDefinition, type AppDefinition } from '../../contracts/studio/definition.contract.ts';
import { draftAnswer, type AppDraftingView, type DraftAnswer } from '../../contracts/studio/drafting.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { AppDrafting } from '../../models/workspace/appDrafting.model.ts';
import type { AppVersion } from '../../models/workspace/appVersion.model.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { appBranchRepo, appDraftingRepo, appRepo, appVersionRepo } from '../../repos/workspace/index.repo.ts';
import { saveBranchDraft } from './branches.service.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { canEdit, check, insertApp, loadApp, read, saveDraft, skeleton } from './apps.service.ts';
import { access, appNotFound, demand, mainManifest, member, recordEvent, type Context, type Member, type StudioDeps } from './deps.service.ts';
import { nameDefinition, resolveNamed, vocabularyFor, type Hidden, type Lookup, type LookupProperty } from './draftNames.service.ts';
import { customPiecesAllowed } from './settings.service.ts';

export const DRAFT_JOB = 'app_draft';
/** The model is asked again once with what was wrong with its draft; what is still wrong after that is saved and said. */
const ATTEMPTS = 2;
const DOCUMENT_CHARS = 20_000;

const INSTRUCTIONS = [
  'You are Silo\'s app builder. A person describes, in their own words (the question), an operational app they want over their organisation\'s data;',
  'or, where the documentation gives "The app as it stands", a change they want to the app they have. Answer with the whole app as it should be, in names.',
  '',
  'An app:',
  '- Pages (at most 20), each a 12-column grid. A widget\'s grid is [column, row, width, height]: column 1 to 12, width 1 to 12 with column + width - 1 at most 12,',
  '  row from 1, height in rows (a row is about 48 pixels). Widgets on a page never overlap. Lay a page out as a well-made operational screen: filter controls',
  '  across the top (height 1 or 2), a row of metrics (width 3, height 2), then the main table, list or chart, with the picked record\'s detail beside it',
  '  (a table 8 wide and its detail 4 wide; a table or chart at least 6 high). Put different jobs on different pages.',
  '- variables hold definitions, never records. Each has a name (lowerCamelCase) and a kind:',
  '  - objectSet: an objectType, an optional filter, and links to follow (follow). A filter is a CEL expression over object.<property> of the objectType',
  '    itself (before any link is followed), the app\'s parameters by name, and today (the current date in UTC, as text YYYY-MM-DD): dates and',
  '    timestamps compare as text with today, so object.due_date < today means due before today. Example: object.quantity > 10 && object.due_date < today.',
  '    Compare a property with a word (a status) only where the vocabulary lists that word among its values, or the person wrote it in their request,',
  '    exactly as given; never guess how a system writes a value. Where you would need a word you do not know (which status means open), put that',
  '    property among a filterControls\' facets instead, so people pick from the values their records hold, and say which to pick in assumptions.',
  '    follow: links from the vocabulary, each forward (from its from type to its to type) or reverse; the set then holds the records at the end.',
  '  - selection: the records a person picks in a table, list, map or canvas (their objectType). A filter cannot read one: to show what relates',
  '    to the picked record, give the page an objectViewEmbed (its links and records) or a propertyList of that selection.',
  '  - parameter: a value the person sets above the page (text, number, date, period, boolean, or enumeration with options); a filter reads it by name.',
  '    A parameter starts empty, so a filter reading one must hold when it is empty: myLimit == null || object.quantity > myLimit. Use one only where',
  '    people need to choose a value each time; never to stand in for a value you do not know.',
  '  - scenario: a what-if branch, set by a scenarioControl.',
  '- widgets, each with an id (lower_snake_case, unique in the app), a grid, a short title in plain words, and its kind:',
  '  - objectTable: source (an objectSet), columns (properties of the source\'s type, its title first), selects (a selection the picked row goes into).',
  '    A property holding a linked record\'s key (an order\'s supplier_id) is shown as that record\'s name where Silo knows the link, so show it.',
  '    sort (a column and asc or desc) where an order matters (most overdue first); rowRules where the person says what should stand out: a column, an',
  '    operator (eq, neq, gt, gte, lt, lte, contains), a value as they said it, a tone (danger, warn, ok, info) and a short label saying why.',
  '    linked: other properties of the record a column names (each { through: that column, field: a property of the type it names }), where the',
  '    person wants them beside the row (an order\'s supplier\'s country): only through a column whose description says it names another record.',
  '  - objectList: source, properties (up to 4), selects.',
  '  - propertyList: source (a selection), properties. objectViewEmbed: source (a selection): the picked record\'s whole view, its links and Actions.',
  '  - timeline: source (a selection): the picked record\'s changes.',
  '  - chart: source, aggregate (count, sum, avg, min, max), measure (a number property; none for count), groupBy (a property: a status or category,',
  '    or a date for a trend), archetype if wanted (series for change over time, ranking for largest first, composition for parts of a whole).',
  '  - metric: one number: metric (one of the organisation\'s metrics, worked out as it defines it, with its target; best where one fits), or source',
  '    and aggregate (count; or sum, avg, min, max of measure, a number property). format (number, integer, money, percent) and decimals as the',
  '    person would write it; thresholds (direction above or below, warn, danger) only where they give the figures, never invented.',
  '  - a chart may set topN (the largest groups only) where there would be many groups.',
  '  - filterControls: target (an objectSet), facets (properties people narrow by: a status, a category, an owner), search (true for a text search).',
  '  - actionButton (with a label) or actionForm: action (an Action the vocabulary lists, and only one), target (a selection of the type it acts on).',
  '  - approvalInbox: what waits for the viewer\'s decision. askPanel: scope (the variables Ask answers about).',
  '  - map: source, location (a geopoint or geoshape property). canvasEmbed: source, layout (graph_force, graph_layered, hierarchy, schematic,',
  '    timeline, spatial_map), selects. scenarioControl: variable (a scenario variable).',
  '  - markdown: a heading and a few short lines (# or ## for headings, - for a list). {{count:<objectSet variable>}} puts in how many records',
  '    it holds, {{label:<object type>}} the type\'s name.',
  '  - custom: a piece you write, only for what no other kind shows (a timeline of due dates, a grid coloured by status, cards, a gauge, a',
  '    calendar). sources: up to 4, each { variable, properties } (an objectSet and the properties it reads; what is picked comes in data.selection); actions: Actions it',
  '    may open; selects: where a picked record goes; code: TypeScript defining function main(data) that returns { html, css } as text.',
  '    data.sources[<variable>] is { columns: [{ name, label, type }], rows: [{ id, values: { <property name>: value } }], total } (a value the',
  '    viewer may not see is null); data.selection[<variable>] the picked ids; data.actions [{ name, label }]; data.size { width, height } in',
  '    pixels; data.theme light or dark. It runs on Silo\'s server with no network and no browser: no document, window or fetch; build the',
  '    HTML as text (escape every value you put in it: & < > " \'), and draw with inline SVG. In the page no script runs and nothing loads',
  '    (no image but data: ones, no font, no link): the HTML is all there is. A clicked element with data-select="<row id>" picks that record',
  '    into selects; one with data-action="<action name>" data-id="<row id>" opens that Action\'s own form for it: the piece never changes',
  '    anything itself. In css use the variables --text, --text-muted, --bg, --surface, --border, --accent, --ok, --warn, --danger, --font and',
  '    --mono, so it suits light and dark. Never write a figure or a record\'s value into the code: everything shown comes from data. Keep it',
  '    under 250 lines, and give it a title.',
  '- events, optional: when a widget\'s event happens (selectionChanged for tables, lists, maps and canvases; elementSelected for charts; changed for',
  '  filter controls and scenario controls; submitted for an action form; clicked for an action button; decided for an approval inbox), do effects:',
  '  setVariable, clearVariable, navigate (page: a page id), openObjectView, openActionForm, openAsk, refreshWidget. Most apps need none: selects',
  '  already joins a table to the detail beside it.',
  '',
  'Rules:',
  '- Use only the names the vocabulary lists, exactly as written: object types, the properties of that type, links, Actions and metrics. Where',
  '  something the person asks for has no name in the vocabulary, leave it out and say so in notDone.',
  '- Never write a figure, a record\'s value or a person\'s name in text: every number the app shows comes from a metric, chart or count.',
  '- name: what the app is called, in a few plain words. description: one sentence saying what it is for.',
  '- assumptions: what you decided that the person did not say; notDone: what they asked for that this app cannot do, and why. Each a short plain',
  '  sentence for someone who is not technical, at most 10 of each; none where there is none.',
  '- Changing an app: keep everything the person did not ask to change exactly as it is, ids included. A name like #hidden:1 stands for a part of',
  '  the app this person may not see: keep it where it is unless they ask to remove that widget.',
].join('\n');

// ----------------------------------------------------------------------------- views

type DraftingRow = AppDrafting;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function draftingView(row: DraftingRow, stage: string | null, open: AppVersion | undefined): AppDraftingView {
  return {
    id: row.id, appId: row.appId, mode: row.mode, request: row.request, effort: row.effort, state: row.state, stage, requestedBy: row.requestedBy,
    assumptions: strings(row.assumptions), notDone: strings(row.notDone), findings: row.findings, failureMessage: row.failureMessage,
    draftVersion: row.draftVersion, branchId: row.branchId,
    undoable: row.mode === 'change' && row.state === 'done' && row.undoneAt === null && row.beforeDefinition !== null
      && open?.state === 'draft' && open.lockVersion === row.afterLockVersion,
    undoneAt: row.undoneAt, jobId: row.jobId, createdAt: row.createdAt, finishedAt: row.finishedAt,
  };
}

async function stageOf(db: Queryable, row: DraftingRow): Promise<string | null> {
  if (row.jobId === null || (row.state !== 'queued' && row.state !== 'working')) return null;
  return (await backgroundJobRepo.findById(db, row.jobId))?.stage ?? null;
}

// ----------------------------------------------------------------------------- asking

/** A new app from a description: made now with an empty first page, its first draft built in the background. */
export async function startDraft(deps: StudioDeps, ctx: Context, input: { description: string; name?: string | undefined; effort: Effort })
  : Promise<{ app: AppView; drafting: AppDraftingView }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'app.create' });
  const manifest = await mainManifest(deps, ctx);
  const name = input.name ?? 'New app';
  let drafting: DraftingRow | undefined;
  const made = await insertApp(deps, ctx, me, {
    name, requireFullClearance: false, generatedBy: 'ai_builder', definition: skeleton(name, manifest) as Record<string, unknown>,
  }, async (db, app, draft) => {
    drafting = await ask(db, me, ctx.correlationId, {
      appId: app.id, mode: 'create', request: input.description, effort: input.effort, namedByPerson: input.name !== undefined,
      draftVersion: draft.version, baseLockVersion: draft.lockVersion, beforeDefinition: null,
    });
  });
  deps.wake?.();
  return { app: made.app, drafting: draftingView(drafting!, null, undefined) };
}

/** The open draft changed as the person asks, in the background, from the draft as they last read it. */
export async function startChange(deps: StudioDeps, ctx: Context, appId: string,
  input: { request: string; effort: Effort; lockVersion: number; branchId?: string | undefined }): Promise<AppDraftingView> {
  const me = member(ctx);
  const { app, held } = await loadApp(deps, me, appId);
  if (!canEdit(held)) throw appNotFound();
  // ENG-568: an object view layout is changed by asking too, as an app is.
  if (app.kind !== 'app' && app.kind !== 'object_view_layout') throw new AppError('conflict', 'Silo changes apps and object view layouts', { code: 'studio.drafting_apps_only' });
  if (app.archivedAt !== null) throw new AppError('conflict', 'an archived app is not edited', { code: 'studio.app_archived' });
  const row = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await appRepo.findForUpdate(db, appId);
    if (await appDraftingRepo.working(db, appId) !== undefined) {
      throw new AppError('conflict', 'Silo is already working on this app: wait for it to finish', { code: 'studio.drafting_busy' });
    }
    // ENG-568: a branch's draft, changed and saved on the branch.
    if (input.branchId !== undefined) {
      const branch = await appBranchRepo.findById(db, input.branchId);
      if (branch === undefined || branch.appId !== appId || branch.status !== 'open') {
        throw new AppError('not_found', 'no open branch of that app', { code: 'studio.branch_not_found' });
      }
      const draft = await appVersionRepo.branchDraft(db, branch.id);
      if (draft === undefined) throw new AppError('conflict', 'the branch has no open draft', { code: 'studio.drafting_no_draft' });
      if (draft.lockVersion !== input.lockVersion) {
        throw new AppError('conflict', 'the draft changed since you opened it: open it again, then ask', { code: 'studio.version_stale' });
      }
      return ask(db, me, ctx.correlationId, {
        appId, mode: 'change', request: input.request, effort: input.effort, namedByPerson: true, draftVersion: draft.version,
        baseLockVersion: draft.lockVersion, beforeDefinition: draft.definition as Record<string, unknown>, branchId: branch.id,
      });
    }
    const open = await appVersionRepo.inProgress(db, appId);
    if (open === undefined || (open.state !== 'draft' && open.state !== 'returned')) {
      throw new AppError('conflict', 'open a draft first: a published or reviewed version is not changed', { code: 'studio.drafting_no_draft' });
    }
    if (open.state === 'draft' && open.lockVersion !== input.lockVersion) {
      throw new AppError('conflict', 'the draft changed since you opened it: open it again, then ask', { code: 'studio.version_stale' });
    }
    if (await appDraftingRepo.working(db, appId) !== undefined) {
      throw new AppError('conflict', 'Silo is already working on this app: wait for it to finish', { code: 'studio.drafting_busy' });
    }
    return ask(db, me, ctx.correlationId, {
      appId, mode: 'change', request: input.request, effort: input.effort, namedByPerson: true, draftVersion: open.version,
      baseLockVersion: open.state === 'draft' ? open.lockVersion : null, beforeDefinition: open.definition as Record<string, unknown>,
    });
  });
  deps.wake?.();
  return draftingView(row, null, undefined);
}

async function ask(db: Queryable, me: Member, correlationId: string, input: {
  appId: string; mode: 'create' | 'change'; request: string; effort: Effort; namedByPerson: boolean; draftVersion: number;
  baseLockVersion: number | null; beforeDefinition: Record<string, unknown> | null; branchId?: string | undefined;
}): Promise<DraftingRow> {
  const id = uuidv7();
  const job = await enqueueJob(db, me.request, { kind: DRAFT_JOB, service: 'studio', subject: { draftingId: id, appId: input.appId } });
  const row = await appDraftingRepo.insert(db, {
    id, organisationId: me.organisationId, appId: input.appId, requestedBy: me.membershipId, mode: input.mode, request: input.request,
    effort: input.effort, namedByPerson: input.namedByPerson, jobId: job.id, draftVersion: input.draftVersion, baseLockVersion: input.baseLockVersion,
    beforeDefinition: input.beforeDefinition as never, ...(input.branchId === undefined ? {} : { branchId: input.branchId }),
  });
  await recordEvent(db, me, correlationId, {
    event: 'app_drafting_asked', resource: { type: 'app', id: input.appId },
    detail: { mode: input.mode, effort: input.effort, drafting_id: id, ...(input.branchId === undefined ? {} : { branch_id: input.branchId }) },
  });
  return row;
}

/** A new app's request replayed (a keyed retry): the app as it is now, and the request. */
export async function readMade(deps: StudioDeps, ctx: Context, draftingId: string): Promise<{ app: AppView; drafting: AppDraftingView }> {
  const me = member(ctx);
  const row = await inTransaction(deps.databases.pool('control'), me.request, (db) => appDraftingRepo.findById(db, draftingId), { readOnly: true });
  if (row === undefined) throw new AppError('not_found', 'no such request', { code: 'studio.drafting_not_found' });
  const { app } = await read(deps, ctx, row.appId);
  const found = (await list(deps, ctx, row.appId)).find((d) => d.id === draftingId)!;
  return { app, drafting: found };
}

export async function list(deps: StudioDeps, ctx: Context, appId: string): Promise<AppDraftingView[]> {
  const me = member(ctx);
  const { held } = await loadApp(deps, me, appId);
  if (!canEdit(held)) throw appNotFound();
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const open = await appVersionRepo.inProgress(db, appId);
    const out: AppDraftingView[] = [];
    // ENG-568: a branch's change is undone against the branch's draft.
    for (const row of await appDraftingRepo.listForApp(db, appId, 20)) {
      out.push(draftingView(row, await stageOf(db, row), row.branchId === null ? open : await appVersionRepo.branchDraft(db, row.branchId)));
    }
    return out;
  }, { readOnly: true });
}

/** A change Silo made, put back: the draft as it was when asked, while nobody has saved it since. */
export async function undo(deps: StudioDeps, ctx: Context, appId: string, draftingId: string): Promise<{ drafting: AppDraftingView; draft: AppVersionView }> {
  const me = member(ctx);
  const { held } = await loadApp(deps, me, appId);
  if (!canEdit(held)) throw appNotFound();
  const { row, open } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const found = await appDraftingRepo.findById(db, draftingId);
    // ENG-568: a branch's change is put back on the branch's draft.
    return { row: found, open: found?.branchId != null ? await appVersionRepo.branchDraft(db, found.branchId) : await appVersionRepo.inProgress(db, appId) };
  }, { readOnly: true });
  if (row === undefined || row.appId !== appId) throw new AppError('not_found', 'no such request', { code: 'studio.drafting_not_found' });
  if (!draftingView(row, null, open).undoable) {
    throw new AppError('conflict', row.undoneAt !== null ? 'that change is already undone' : 'the draft has been saved since Silo changed it: change it back by hand',
      { code: 'studio.drafting_not_undoable' });
  }
  const draft = row.branchId !== null
    ? await saveBranchDraft(deps, ctx, appId, row.branchId, row.beforeDefinition as Record<string, unknown>, open!.lockVersion)
    : await saveDraft(deps, ctx, appId, row.beforeDefinition as Record<string, unknown>, open!.lockVersion);
  const undone = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const updated = (await appDraftingRepo.update(db, row.id, { undoneAt: new Date().toISOString() }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'app_ai_change_undone', resource: { type: 'app', id: appId }, detail: { drafting_id: row.id, version: draft.version } });
    return updated;
  });
  return { drafting: draftingView(undone, null, undefined), draft };
}

// ----------------------------------------------------------------------------- what the asker may see

/** Values a listed property takes, as its code maps say them (D409): what people chose, never a record's value. */
const listedValues = (p: { dataType: string; mappings: readonly { valueMap: Readonly<Record<string, string>> | null }[] }): string[] =>
  (p.dataType !== 'enum' ? [] : [...new Set(p.mappings.flatMap((m) => Object.values(m.valueMap ?? {})))].filter((v) => v.length > 0 && v.length <= 200).slice(0, 50));

/** The asker's own vocabulary (what they may see, in their names), the Actions they may open and the metrics they may use. */
export async function lookupFor(deps: StudioDeps, ctx: Context): Promise<{ lookup: Lookup; ontologyVersion: number }> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const [vocabulary, manifest, actionTypes] = await Promise.all([
    deps.services.call(getVocabulary, { query: {} }, options),
    mainManifest(deps, ctx),
    deps.services.call(listActionTypes, { query: { status: 'confirmed', limit: 500 } }, options),
  ]);
  const manifestType = new Map(manifest.objectTypes.map((t) => [t.id, t]));
  const types = vocabulary.objectTypes.map((t) => ({
    id: t.id, apiName: t.apiName, displayName: t.displayName, pluralName: t.pluralName, description: t.description, titleProperty: t.titleProperty,
    properties: t.properties.filter((p) => p.yours !== true && p.inSet === undefined).map((p): LookupProperty => {
      const declared = manifestType.get(t.id)?.properties.find((x) => x.identityId === p.identityId);
      return {
        identityId: p.identityId, apiName: p.apiName, displayName: p.displayName, dataType: p.dataType, description: p.description,
        masked: p.effect !== 'allow', isTimeField: p.isTimeField, values: p.effect === 'allow' && declared !== undefined ? listedValues(declared) : [],
        ...(p.pointsAt === undefined ? {} : { pointsAt: p.pointsAt }),
      };
    }),
  }));
  const visibleType = new Set(types.map((t) => t.id));
  const visibleProperty = new Set(types.flatMap((t) => t.properties.filter((p) => !p.masked).map((p) => p.identityId)));
  const candidates = actionTypes.actionTypes.filter((a) => a.current !== null && visibleType.has(a.current.objectTypeId)).slice(0, 500);
  const decided = candidates.length === 0 ? undefined
    : await access(deps, ctx, { objectTypes: [], properties: [], linkTypes: [], actionTypes: candidates.map((a) => a.id), markings: [] });
  const visibleAction = new Set((decided?.actionTypes ?? []).filter((a) => a.visible).map((a) => a.id));
  return {
    ontologyVersion: manifest.version.sequence,
    lookup: {
      types,
      links: vocabulary.linkTypes.filter((l) => visibleType.has(l.fromTypeId) && visibleType.has(l.toTypeId)).map((l) => ({
        id: l.id, apiName: l.apiName, forwardName: l.forwardName, reverseName: l.reverseName, fromTypeId: l.fromTypeId, toTypeId: l.toTypeId,
      })),
      actions: candidates.filter((a) => visibleAction.has(a.id)).map((a) => ({
        id: a.id, apiName: a.apiName, displayName: a.displayName, description: a.current!.description, objectTypeId: a.current!.objectTypeId,
        parameters: a.current!.parameters.map((p) => ({ name: p.name, type: p.type })),
      })),
      metrics: (manifest.metrics ?? []).filter((m) => m.status === 'active' && visibleType.has(m.objectTypeId)
        && [...m.where, ...m.share].every((c) => visibleProperty.has(c.propertyIdentityId))
        && (m.propertyIdentityId === null || visibleProperty.has(m.propertyIdentityId))).map((m) => ({
        id: m.id, apiName: m.apiName, displayName: m.displayName, description: m.description, objectTypeId: m.objectTypeId,
      })),
    },
  };
}

// ----------------------------------------------------------------------------- the model

/** Text the documentation carries, cut into pieces it takes (each at most DOCUMENT_CHARS). */
function pieces(title: string, text: string): { title: string; text: string }[] {
  if (text.length <= DOCUMENT_CHARS) return [{ title, text }];
  const out: { title: string; text: string }[] = [];
  for (let i = 0; i < text.length; i += DOCUMENT_CHARS) out.push({ title: `${title} (part ${out.length + 1})`, text: text.slice(i, i + DOCUMENT_CHARS) });
  return out;
}

/** The app as it stands, in names: its name, then its variables and events, then each page. */
function standing(name: string, description: string | null, named: ReturnType<typeof nameDefinition>['named']): { title: string; text: string }[] {
  const head = JSON.stringify({ name, description: description ?? '', variables: named.variables, events: named.events });
  return [
    ...pieces('The app as it stands: its name, variables and events', head),
    ...named.pages.flatMap((p, i) => pieces(`The app as it stands: page ${i + 1} of ${named.pages.length}`, JSON.stringify(p))),
  ];
}

type Role = 'compile' | 'compile_advanced';

/** ENG-568: what the AI is told of an object view layout before it changes one. */
const LAYOUT_NOTE = 'It lays out the page each object of one type opens on (spec 34.6). Keep it to one page, and keep its variable object, '
  + 'the object being viewed, as it is: every widget shows that object, what links to it, or what can be done to it. Do not add another page.';

/** Said after the instructions while the organisation has custom pieces off (ENG-569). */
const NO_CUSTOM_PIECES = 'Custom pieces are turned off in this organisation: use no widget of the custom kind. Replace any the app has with '
  + 'widgets of the other kinds that show the same, and say so in assumptions; where no other kind shows it, leave it out and say so in notDone.';

async function askModel(deps: StudioDeps, ctx: Context, input: {
  role: Role; effort: Effort; request: string; lookup: Lookup; documentation: { title: string; text: string }[]; correction: string | undefined;
  chargeKey: string; customPieces: boolean;
}): Promise<{ answer: DraftAnswer; role: Role }> {
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const send = (role: Role, again?: string) => deps.services.call(callModel, { body: {
    role, instructions: `${INSTRUCTIONS}${input.customPieces ? '' : `\n\n${NO_CUSTOM_PIECES}`}`
      + `${input.correction === undefined ? '' : `\n\nYour previous answer was not right: ${input.correction}\nAnswer again, the whole app, corrected.`}`
      + `${again === undefined ? '' : `\n\n${again}`}`,
    vocabulary: { ...vocabularyFor(input.lookup), ...(input.documentation.length === 0 ? {} : { documentation: input.documentation.slice(0, 100) }) },
    question: input.request, output: outputSpec('studio_app_draft', draftAnswer),
    ...(input.effort === 'medium' ? {} : { effort: input.effort }),
  } }, options);
  let role = input.role;
  // ENG-841: an answer out of the app's structure is asked for again once, told where (or that it was cut off at its length,
  // so a smaller app); a call that timed out or could not reach the model is asked once more.
  const attempt = async (r: Role): Promise<Awaited<ReturnType<typeof send>>> => {
    let again: string | undefined;
    let retried = false;
    for (;;) {
      try {
        return await send(r, again);
      } catch (error) {
        if (!isAppError(error)) throw error;
        if (error.code === 'model.output_invalid' && again === undefined) {
          const first = typeof error.details['first'] === 'string' ? (error.details['first'] as string).slice(0, 200) : '';
          again = error.details['finish'] === 'length'
            ? 'Your previous answer was cut off at its length limit. Answer again with a smaller app: fewer pages and widgets, shorter text, the whole app in one JSON object.'
            : `Your previous answer did not match the required structure${first === '' ? '' : ` (at ${first})`}. Return only that structure: one JSON object, every name as the vocabulary writes it.`;
          continue;
        }
        if (!retried && (error.category === 'timeout' || error.code === 'model.provider_unreachable')) {
          retried = true;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          continue;
        }
        throw error;
      }
    }
  };
  let result: Awaited<ReturnType<typeof send>>;
  try {
    result = await attempt(role);
  } catch (error) {
    // A cell with no strongest route drafts with the one it has.
    if (!isAppError(error) || error.code !== 'model.role_unavailable' || role !== 'compile_advanced') throw error;
    role = 'compile';
    result = await attempt(role);
  }
  await deps.services.call(charge, { body: { operation: role === 'compile_advanced' ? 'advanced_compile' : 'compile', correlationId: result.callId } },
    { ...options, idempotencyKey: `${input.chargeKey}.${result.callId}` });
  return { answer: parseOutput(draftAnswer, result.output), role };
}

/** Words for what went wrong, as the person can act on them. */
function failureOf(error: unknown): { code: string; message: string } {
  if (isAppError(error)) {
    if (error.code === 'model.value_pattern') return { code: error.code, message: 'What you wrote looks like it holds a personal or secret value (an email address, a card number). Describe the app without it.' };
    if (error.code === 'model.role_unavailable') return { code: error.code, message: 'This Silo has no AI model set up to build apps. Ask your administrator.' };
    if (error.code === 'model.output_invalid') return { code: error.code, message: 'Silo\'s AI did not answer with an app it could read. Ask again, perhaps in fewer words.' };
    if (error.code === 'studio.version_stale') return { code: error.code, message: 'You saved the draft while Silo was working, so its change was not made. Ask again.' };
    if (error.code.startsWith('metering.')) return { code: error.code, message: `It was not charged, so it stopped: ${error.message}.` };
    // ENG-820: Silo's own model out of reach (its provider, a credential, a time-out) is nothing the person asked; said so, not as
    // the provider's own words ("the metadata server did not issue a token").
    if (error.code.startsWith('model.') && ['unavailable', 'timeout', 'rate_limited', 'source_unreachable'].includes(error.category)) {
      return { code: error.code, message: 'Silo\'s AI could not be reached just now, so the draft was not made. Nothing is wrong with what you asked: try again in a few minutes, and if it keeps happening, contact Silo support.' };
    }
    if (['validation', 'forbidden', 'not_found', 'conflict', 'bounds', 'unavailable', 'timeout', 'rate_limited'].includes(error.category)) {
      return { code: error.code, message: error.message.slice(0, 500) };
    }
  }
  return { code: 'studio.drafting_failed', message: 'Something went wrong while Silo built the draft. Ask again.' };
}

// ----------------------------------------------------------------------------- the job

export function draftingJob(deps: StudioDeps): JobHandler {
  const pool = deps.databases.pool('control');
  const close = (request: Context['request'], id: string, changes: Parameters<typeof appDraftingRepo.update>[2]) =>
    inTransaction(pool, request, async (db) => {
      const row = await appDraftingRepo.findForUpdate(db, id);
      if (row === undefined || (row.state !== 'queued' && row.state !== 'working')) return undefined;
      return appDraftingRepo.update(db, id, { ...changes, finishedAt: new Date().toISOString() });
    });
  return {
    kind: DRAFT_JOB,
    async run(run) {
      const { draftingId, appId } = run.job.subject as { draftingId: string; appId: string };
      const ctx: Context = { request: run.ctx.request, correlationId: run.ctx.correlationId, caller: 'studio' };
      const me = member(ctx);
      const row = await inTransaction(pool, me.request, async (db) => {
        const found = await appDraftingRepo.findForUpdate(db, draftingId);
        return found?.state === 'queued' ? appDraftingRepo.update(db, draftingId, { state: 'working' }) : undefined;
      });
      if (row === undefined) return { draftingId, appId };
      try {
        // Checked again now: they still edit the app.
        const { app, held } = await loadApp(deps, me, appId);
        if (!canEdit(held) || app.archivedAt !== null) throw appNotFound();

        await run.stage('reading_model');
        const { lookup, ontologyVersion } = await lookupFor(deps, ctx);
        if (lookup.types.length === 0) throw new AppError('conflict', 'There is nothing in your model for an app to show yet: connect a system first', { code: 'studio.drafting_empty_model' });
        let hidden: Hidden = new Map();
        let documentation: { title: string; text: string }[] = [];
        if (row.mode === 'change') {
          const parsed = appDefinition.safeParse(row.beforeDefinition);
          if (!parsed.success) throw new AppError('conflict', 'The draft does not read as an app, so Silo cannot change it: fix it by hand first', { code: 'studio.drafting_unreadable' });
          const named = nameDefinition(parsed.data, lookup);
          hidden = named.hidden;
          documentation = standing(app.name, app.description, named.named);
          // ENG-568: a layout's rules, said before what it holds.
          if (app.kind === 'object_view_layout') documentation = [{ title: 'This is an object view layout', text: LAYOUT_NOTE }, ...documentation];
        }

        const role: Role = row.effort === 'low' ? 'compile' : 'compile_advanced';
        const customPieces = await customPiecesAllowed(deps, ctx);
        let correction: string | undefined;
        let best: { answer: DraftAnswer; definition: AppDefinition; problems: string[]; findings: number } | undefined;
        for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
          run.signal.throwIfAborted();
          await run.stage(attempt === 1 ? 'drafting' : 'correcting');
          const { answer } = await askModel(deps, ctx, { role, effort: row.effort, request: row.request, lookup, documentation, correction, chargeKey: `studio.draft.${row.id}`, customPieces });
          await run.stage('checking');
          const resolved = resolveNamed(answer.app, lookup, ontologyVersion, hidden);
          const checked = await check(deps, ctx, resolved.definition as unknown as Record<string, unknown>);
          const findings = checked.findings.map((f) => `${f.path}: ${f.message}`);
          if (best === undefined || resolved.problems.length + findings.length < best.problems.length + best.findings) {
            best = { answer, definition: resolved.definition, problems: resolved.problems, findings: findings.length };
          }
          if (resolved.problems.length === 0 && findings.length === 0) break;
          correction = [...resolved.problems, ...findings].slice(0, 30).join('; ');
        }
        const chosen = best!;

        await run.stage('saving');
        run.signal.throwIfAborted();
        // The lock the person read: a draft they saved while Silo worked is never written over.
        if (row.mode === 'change' && row.branchId === null && row.baseLockVersion === null) {
          const open = await inTransaction(pool, me.request, (db) => appVersionRepo.inProgress(db, appId), { readOnly: true });
          if (open?.version !== row.draftVersion || open.state !== 'returned') throw new AppError('conflict', 'the draft changed while Silo worked', { code: 'studio.version_stale' });
        }
        // ENG-568: a branch's change is saved on the branch, at the lock the person read.
        const saved = row.branchId !== null
          ? await saveBranchDraft(deps, ctx, appId, row.branchId, chosen.definition as unknown as Record<string, unknown>, row.baseLockVersion!)
          : await saveDraft(deps, ctx, appId, chosen.definition as unknown as Record<string, unknown>, row.baseLockVersion ?? undefined);
        const notDone = [...chosen.answer.notDone, ...chosen.problems.slice(0, 5).map((p) => `Left out: ${p}.`)].slice(0, 15);
        await inTransaction(pool, me.request, async (db) => {
          if (row.mode === 'create' && !row.namedByPerson) {
            const current = (await appRepo.findForUpdate(db, appId))!;
            await appRepo.update(db, appId, { name: chosen.answer.name, description: chosen.answer.description.trim() === '' ? null : chosen.answer.description, lockVersion: current.lockVersion + 1 });
          }
          await appDraftingRepo.update(db, row.id, {
            state: 'done', assumptions: chosen.answer.assumptions as never, notDone: notDone as never, findings: saved.findings.length,
            afterLockVersion: saved.lockVersion, finishedAt: new Date().toISOString(),
          });
          await recordEvent(db, me, ctx.correlationId, {
            event: 'app_drafted_by_ai', resource: { type: 'app', id: appId },
            detail: { mode: row.mode, drafting_id: row.id, version: saved.version, findings: saved.findings.length, widgets: chosen.definition.pages.reduce((n, p) => n + p.widgets.length, 0) },
          });
        });
        return { draftingId, appId, version: saved.version };
      } catch (error) {
        const failure = run.signal.aborted ? undefined : failureOf(error);
        if (failure?.code === 'studio.drafting_failed') deps.logger.failure('an app could not be drafted', error, { event: 'studio.drafting_failed' });
        await close(me.request, row.id, failure === undefined ? { state: 'cancelled' } : { state: 'failed', failureCode: failure.code, failureMessage: failure.message })
          .catch((e: unknown) => deps.logger.failure('a drafting request could not be closed', e, { event: 'studio.drafting_close_failed' }));
        throw failure === undefined ? error : new AppError('conflict', failure.message, { code: failure.code.replace(/[^a-z0-9_.]/g, '_') });
      }
    },
    async ended(job, end, ctx) {
      const { draftingId } = job.subject as { draftingId: string };
      await close(ctx.request, draftingId, end === 'cancelled' ? { state: 'cancelled' }
        : { state: 'failed', failureCode: `jobs.${end}`, failureMessage: end === 'interrupted' ? 'Silo stopped before it finished. Ask again.' : 'It stopped before it finished. Ask again.' });
    },
  };
}
