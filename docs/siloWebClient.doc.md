# Silo web client

The web client was rebuilt from scratch from 24 November 2026, on Tommy's instruction: "go
through it from scratch. remember you are trying to build the most important data operating
system ever so it must be robust". The design it builds is the canvas published on 24 November
(the workspace prototype and the capability map). This document is the client's design record:
what it must guarantee, how it is built, and the order the work is done in.

## What the client guarantees

1. **Every capability has one home and a path to it.** Every public route a browser may call is
   called from the client, or is listed with the reason no page calls it. A test fails
   otherwise (`tests/coverage.test.ts`). Each capability lives in exactly one sidebar section;
   search finds it by name; anything that can be created is in the + menu.
2. **Nothing is hidden for lack of permission.** A control the person cannot use is shown
   disabled, naming the permission it needs (spec 33.3). The client learns what the person
   holds once per session; the server still decides every request.
3. **A failure never loses work or leaves a blank page.** Each region has its own error
   boundary. A failed read says what failed, offers a retry, and quotes the correlation id for
   support. A failed write keeps the form as it was. Reads that the server sheds (429, 503) are
   retried after the time it gives; writes are never retried blindly, and a keyed write reuses
   its idempotency key on every retry of one intent.
4. **The session is handled once, centrally.** A session that ends (expiry, revocation, sign-out
   in another tab) sends the person to sign in and back to the same page. Signing out in one tab
   signs out every tab.
5. **The organisation's state is always visible.** A migration window (writes paused), an active
   Silo staff session, being offline, and the server shedding load each show a banner, and
   writes are disabled while paused, before the person tries.
6. **Everything is linkable.** Every page, tab, filter and selected item is in the URL, so any
   view can be bookmarked, shared and reopened.
7. **Keyboard and screen reader first.** Every control is reachable and operable by keyboard;
   landmarks, labels and live regions are correct; colour pairs meet WCAG AA in both themes
   (`tests/contrast.test.ts`); motion respects reduced-motion. Every page is opened in a browser
   and checked (`tests/accessibility.test.ts`): one main landmark and one page heading; every
   control, link, button and table named; images with alternative text; no id used twice; no
   ARIA reference to an id that is not there; no positive tabindex.
8. **No inline styles, no inline script.** The gateway's CSP allows neither. Layout that depends
   on runtime values is set through the CSSOM after render, never as a style attribute.
9. **No values where they must not be.** Support tickets carry references, never record values
   (spec 8.5). Nothing customer-specific is kept in browser storage beyond conveniences (theme,
   sidebar state, drafts of the person's own text).

## How it is built

The client is a Next.js static export (spec 29.8) served by the gateway, with no server of its
own: the same files hosted and self-managed. Pages render in the browser; ids travel in the
query string.

| Folder | Layer | Holds |
|---|---|---|
| `src/app/` | Next routes | `page.tsx` and `layout.tsx` only (names Next requires). Each page renders one view. |
| `src/api/` | `.api.ts` | The typed client and the generated route table. |
| `src/data/` | `.data.ts` | The query cache, queries, mutations, invalidation, session and permission state. |
| `src/components/` | `.component.tsx` | The design system: every control, overlay, table, form field and state. |
| `src/shell/` | `.shell.tsx` | The header, sidebar, panels, Ask panel, banners and status line. |
| `src/navigation/` | `.navigation.ts` | The information architecture as data: areas, sections, settings, account, create, commands. |
| `src/views/<area>/` | `.view.tsx` | Each page's content, grouped by area. |
| `src/help/` | `.help.ts` | The help centre's guides, shipped with the client (sovereign and air-gapped cells have no outside help site). |
| `src/utils/` | `.util.ts` | Pure helpers: formatting, safe redirects, ids. |
| `tests/` | `.test.ts`, `.helper.ts` | Unit, coverage, contrast and browser tests. |

Styles sit beside their file as `name.layer.module.css`.

**The route table** (`src/api/routes.generated.ts`) is generated from the gateway's public
routes by `node src/scripts/webRoutes.script.ts` in `app/server`. For each route it carries the
method, path, whether the call is keyed, the session it needs, the permission the gateway checks
(or that the route reaches only the person's own records, or that its service decides), and
whether it writes. The client uses these to disable writes during a migration window and to
gate controls before they are used.

**The data layer** is written here, not taken from a library. A query is keyed by route and
input. Concurrent reads of one key share one request. Results are kept, shown at once when the
same page is reopened, and refreshed in the background (stale-while-revalidate). A query is
read again when the window regains focus or the network returns. A mutation names the routes it
makes stale, which are read again. Requests are aborted when nothing still wants them. Every
failure is an `ApiError` with its category, code, retryability and correlation id.

**Permissions** come from `readMyPermissions`: each catalogue permission the person holds, and
whether at the organisation or only in some teams (named), with the organisation's super admins
by name. A control for a route whose permission is not held anywhere is disabled with what it
would let them do and whom to ask, never the permission's code. A permission held only in some
teams leaves the control enabled; the server decides on the team acted on, and a refusal for want
of it organisation-wide says where it is held. Areas, tabs, settings pages and New-menu items a
person cannot use at all are not listed (ENG-780); one reached directly says so once.

## The workspace

- **Header, left to right:** search (`/` or Cmd-K), the + menu, the Lens chip (spec 38), then on
  the right Settings, Notifications, Help, Tickets and Profile, Profile at the right edge.
- **Sidebar:** the organisation and cell switcher at the top; spec 33.3's eleven areas in their
  fixed order, each opening into its sections; collapses to icons; the state is kept per person
  (`updatePreferences`).
- **Ask panel** on the right of every page, scoped to it (spec 33.6); collapses to a strip.
- **What Ask made** (D418): on Ask's page an answer opens in a work pane beside the conversation, versioned, edited in
  place and kept as a report (`siloAskMakesProgramme.doc.md`).
- **Metrics** (D423): Ontology › Metrics shows each metric worked out against its target. Metrics are defined in words,
  and can be watched with "Tell me when it goes off target". Home lists those off target, and Studio's metric widget
  can show one (`siloOntologyDepthProgramme.doc.md`).
- **Link properties** (D424): a link's own properties are edited with the link, listed on its page, and shown beside each
  linked object on the object view ("o1 · Units 4").
- **From code or an AI agent** (D425): Settings › Automations › an API client › "Use from code or an AI agent" downloads
  the typed SDK (`silo.ts`) and shows the MCP configuration for Claude Desktop or Claude Code.
- **Status line** at the foot: the page's freshness and incompleteness.
- **Banners** above the page: migration window, staff access, offline, load shedding.

Departures from spec 33, recorded in `siloSpecAmendments.doc.md`: Settings moves from the rail's
foot to the header; the organisation and cell move from the top bar to the sidebar's head; `/`
opens search as well as Cmd-K; support tickets and a help centre are added.

## Order of work

| Stage | Scope |
|---|---|
| U1 | Foundations: route metadata, `readMyPermissions`, the API client, the data layer, the design system, the navigation registry, the coverage test. |
| U2 | The shell: header, sidebar, search over every page, setting and command, the + menu, Lens chip, panels, banners, Ask panel, status line. |
| U3 | Before sign-in: sign in, MFA, sign-up, password reset, accepting an invitation, SSO returns. |
| U4 | Support tickets (server and client, references only) and the help centre. |
| U5 | Home, notifications and the account pages. |
| U6 | Explorer: types, search, object view, object sets, findings, Lenses. |
| U7 | Ask: threads, saved views, dashboard, the side panel. |
| U8 | Connect: connections, connector builder, agents, discovery, industrial, webhooks, OAuth apps, AI FDE. |
| U9 | Ontology: model, Action types, resolution, derive, detectors, proposals, branches, versions, aliases. |
| U10 | Governance: approvals, changes, Crons, lineage, purposes, declassifications, audit, staff access. |
| U11 | Clones: canvas, saved canvases, estate map, state rules, site plans and models. |
| U12 | Studio: apps, workbooks, reports, notebooks, processes, pipelines, AI agents, ML models, layouts. |
| U13 | Scenarios: scenarios, branches, dependency graph, lead times. |
| U14 | Files and Siloes. |
| U15 | Settings, every group. |
| U16 | Closure: the coverage allow-list down to routes no browser calls, an accessibility pass over every page, the full browser suite, the old client removed. |
| U17a | Results as chapter 31 says: prose, view and data from one result object; the ten archetypes chosen by deterministic precedence, alternatives offered, an override recorded, each person's choice kept per view; the three moves; flags in every representation; tiles at their archetype with its minimum legible size, falling back and saying so. |
| U17b | Analysis chains on the server (37.8): time buckets in plans; chains of typed, bounded steps saved as analysis manifests; run step by step, a refused step naming the step, the bound and the count, earlier steps kept. |
| U17c | The analysis builder in the client: from Explorer, an object view's link group, an Ask answer or a Studio chart; every step's output viewable; refusals shown and recorded. |

Each stage ends with the web suite and, where the server changed, the server suite green.

## Progress

- **U1, 24 November 2026.** The route table carries each route's session, access and whether it
  writes; `readMyPermissions` (policy `listMyPermissions`) says which catalogue permissions the
  person holds anywhere. The API client, read cache, hooks, status store, design system and
  navigation registry are built and unit-tested. All 724 browser routes have exactly one home
  across 96 places (`tests/navigation.test.ts`); 340 are called, 384 are pending
  (`tests/coverage.test.ts`).
- **U2, 24 November 2026.** The workspace frame replaced the earlier shell: the sidebar with the
  organisation switcher and two-level areas, the header in the designed order, search (`/`,
  Cmd-K) over objects, types, saved work, every page and setting, the + menu and commands, the
  Lens chip, notifications, the help panel and help centre page, the profile menu, banners
  (migration pause, staff access, offline, load, session ending), the status line and the Ask
  panel's frame. Every place has a page: the earlier client's view where one exists, otherwise
  what the place will hold and the stage that builds it. Old area addresses
  (`/governance/?tab=crons`) redirect to their sections. Found and fixed on the way: a stale
  "session ended" state from the sign-in page sent a freshly signed-in person back to sign in.
- **U3, 24 November 2026.** Sign in (organisation, credentials or single sign-on, second factor or
  setting one up), sign-up and its emailed confirmation, password reset (asking, and the emailed
  link), accepting an invitation, and the single sign-on return pages, on the new components.
  Fixed on the way: the emails linked to per-organisation paths a static export cannot serve
  (D255).
- **U4, 24 November 2026.** Support tickets (D254): raised from the header's ticket panel or the
  support page, with the failure being looked at and the page attached; values warned of as the
  person types (the same patterns the server refuses, checked by a parity test); replies, closing,
  and a count on the header icon of tickets waiting on the person. Staff answer from the staff
  console; a reply notifies the raiser in the product and by email. The help centre has its
  guides (`src/help/guides.help.ts`, checked against the registry).
- **U5, 24 November 2026.** Home as the briefing; the notifications page that emailed and pushed
  links open (D255); the account pages: profile and password, second factors and security keys,
  linked identities, notification devices, allowance, organisations. The organisation's directory
  (D256) names people everywhere.
- **U6, 24 November 2026.** Explorer: object types with facets and counts that filter in the
  address, the bound stated where a type is too large, saving a result as an object set; object
  sets read as the person (D258); search across types with every source not searched named;
  findings and their dispositions (D257); Lenses; the object page.
- **U7, 24 November 2026.** Ask threads (two-pane, search, AI agents, rename, rescope,
  archive), the thread view shared with the Ask side panel (answers paged and re-run when
  expired), the dashboard, and saved views with the sharing dialog.
- **U8, 24 November 2026.** Connect: connections (list, the catalogue and a new connection, then
  each connection's overview and moves, settings and credentials with OAuth sign-in, tests and
  the write test that earns writes, health with repairs and re-checks, its change stream with the
  webhook, change capture, polling fallback and stream tests, and who may use it); agents (pools,
  enrolment, releases and update policy); webhooks (events out and Action targets); OAuth apps;
  industrial endpoints, writable points and the actuation allow-list (with an object picker, so
  nobody pastes an id); discovery (scans, their runs, findings and promotion); the connector
  builder (from documentation, stage by stage, or by hand with the manifest editor, try and
  publish); and the AI FDE (engagements, stages and exits, systems and tasks, proposals with
  evidence, sessions, escalations, cost and measures, hand-over). Backend gaps found and closed:
  OAuth clients could not be listed (D260), nor scan runs (D261), nor a draft connector's
  document opened in the editor (D262), nor confirmation sessions (D263); browsing the
  catalogue asked the builder's permission rather than connection creation's (D260).

- **U9, 24 November 2026.** Ontology: types and links (main read-only with deprecation and
  retirement; every element kind edited on a branch with a structured editor), branches (changes
  by class, rebase with a choice per conflict, propose, abandon), proposals (changes, impact,
  derivation decisions accepted, corrected or rejected with follow-ups, approval and merge),
  versions and rollback, derive with field profiles, field aliases per column, Action types with
  their write settings, resolution (runs, proposals previewed live, pairs proposed with an object
  picker, merges undone, field authorities), detectors.
- **U10, 24 November 2026.** Governance: approvals that open each subject and quote its hash
  (D264), changes (exact writes, blast radius, physical nodes, canary confirmation, execution,
  verification, webhook deliveries, receipts with reverts decided conflict by conflict (D265) and
  purges, an object's commits), Crons (create with subject, trigger, condition, actions and
  failure policy; runs, escalations, sharing), lineage, purpose sessions, declassifications,
  the audit log with its integrity, and Silo staff access.
- **U11, done 24 November 2026.** The canvas engine moved to `src/canvas` (deck.gl and three.js
  drawing, layouts in a worker, live subscription, base map, image export) and the Clone Canvas
  page ported onto the new components: past 10,000 objects the cell computes the layout (keyed by
  the hash of the set's canonical definition), what is drawn is recorded for audit, and each
  person's layout and detail settings are kept. Saved canvases (filters, favourites, sharing,
  archive), the estate map, state rules (propose, decide, preview) and spatial assets (site plans
  and models, placements, georeferencing). Silo staff access gained the organisation's policy
  switch (ask before staff may see or act; fixed on where the cell requires it). 132 routes
  pending.
- **U12, done 24 November 2026.** Studio rebuilt in `src/views/studio`: a shared kit (directories
  of one's own, shared and archived things; names; shares listed with why a share grants nothing;
  a draft that a stale read never overwrites and that says when someone else saved), the app
  runtime and its widgets, the editor's design, versions (approve, approve in stages, return, put
  up again, compare), branches (compare, merge with each conflict decided), release (rollout,
  publications and withdrawal, package export), object view layouts, workbooks, reports, notebooks,
  processes, pipelines (build, preview, schedule, runs; a failed run's notification opens it) and
  AI agents and ML models. Backend gaps closed: D266 app publications, D267 layouts in force, D268
  a pipeline run by id. Shared fix: a blocked button's reason no longer joins its accessible name.
  The old client's `src/studio`, `src/workbooks`, `src/ask` and `src/objects` are deleted. A pipeline
  run's output links to `/siloes/import/?file=`, which U14 must honour. 122 routes pending.
- **U13, done 24 November 2026.** Scenarios rebuilt in `src/views/scenarios`: the list with a new
  failure scenario; a scenario's page with its latest run (and whether the graph moved since), its
  runs listed and any two compared (D269), sharing, copying and its branches; the branches page
  (every branch of the scenarios a person holds; a branch opened and checked against the record,
  Actions staged on an object through the object view's own Action form, staged again, conflicts
  decided, compared, promoted into the mutation path, closed); the dependency graph (proposed from
  the model, stated, confirmed with a resource's capacity, revised, retired); lead times observed
  from Capture's history. A run a notification names opens on its scenario. 111 routes pending.
- **U14, done 24 November 2026.** Files (`src/views/files`): all files, folders and shared files with
  one file drawer; upload in one request or on a signed transfer; a saved view exported to Files;
  media sets and an object's media. Siloes (`src/views/siloes`): the overview and a Silo's page,
  Capture, Import (sources listed, D271), the Object Index, the Warehouse, purges with their
  receipts (listed, D270) and charges. The old `src/files` and `src/siloes` are deleted. Every
  route outside Settings is now called: 74 pending, all Settings.
- **U15, done 24 November 2026.** Settings (`src/views/settings`): every page of the spec's groups,
  each a registered view with its own address: organisation, people, access, sign-in, security,
  approvals and change, sharing, data and billing. Four reads the pages needed were added (D272
  scope members, D273 purpose eligibility, D274 the web context policy, D275 automatic top-up).
  Single sign-on sign-out ends the provider's session; the organisation's logo shows in the
  switcher; Cmd-K records which command ran. The old `src/settings` and the legacy frame are
  deleted. No route is pending: the coverage test's only exception is `registerPushDevice`.
  Still owed by the client (U16): a dashboard tile records `dashboard_tile_fallback` only once
  tiles draw a view's own representation, and `analysis_step_refused` needs a run's refusal to
  name the step, the bound and the count (spec 37.10), which `runView` does not yet carry.
- **U16, done 24 November 2026.** The old client is gone: the `src/api/client.ts` shim, `src/ui`,
  `src/explorer`, `src/governance` and the legacy frame; every file now follows the layout. The
  coverage test has no pending list. `tests/accessibility.test.ts` opens home and every section,
  settings and account page and audits it (guarantee 7); it found and the client now fixes: the
  sidebar's disclosure buttons, closed dialogs and unselected tabs pointed ARIA at elements not on
  the page, and fourteen lists filtered by tabs had no tab panel (`TabPanel` now wraps each, with
  `group` keeping two tab lists' ids apart and `untabbed` for an app with one page). Opening Silo
  says why it is waiting when it is offline or asked to wait.
- **Found missing at U16 (U17).** Analysis over object sets (spec 37.8) is not built: the
  `analysis_steps` table and its repository exist, but no service builds a chain by hand (filter,
  traverse, group, pivot, compare, time series, derive, select, each with its bound), runs it step
  by step with a refused step naming the step, the bound and the count while earlier steps stay
  viewable, or saves it as a view of kind analysis; nothing makes an analysis manifest. Saved views
  and dashboard tiles draw a result as a figure, bars or a table, not the view's chosen archetype
  with its minimum legible size (37.6). Until both exist the client cannot honestly record
  `analysis_step_refused` or `dashboard_tile_fallback`.
- **U17 plan (24 November 2026).** What exists: the executor's refusals already carry the bound
  and the observed count; object sets run under the reader's access; canvas-layout records a
  result's render choice (`recordRenderSelection`, surface view: structure as counts and booleans,
  chosen, alternatives, override) and keeps each person's representation per saved view
  (`setViewPreference`); the `analysis_steps` table and repository. What is built:
  - U17a (client): `src/results/` with the 31.4 signals read from the result object, the
    precedence Comparison → Chain → Hierarchy → Network → Series → Distribution → Ranking →
    Composition → Figure → Table with every fitting archetype offered, SVG renderers drawn
    through the CSSOM (no style attributes), prose assembled from the result alone, the Prose /
    View / Data switch, selection carried across with lineage, drill-in and Actions, and the three
    flags everywhere. Used by Ask answers, saved views, dashboard tiles and Studio widgets. Each
    archetype declares its minimum legible size; a tile below it falls back to Figure (one row,
    one measure) or Table and records `dashboard_tile_fallback`.
  - U17b (server): `aggregate.groupBy` may bucket a time property by a calendar unit in the
    organisation's calendar; a workspace analysis service makes an analysis manifest from typed
    steps (filter, traverse, group, pivot, compare, time series, derive, select), each with its
    bound and inputs at earlier positions only; each object-set step compiles to a plan rooted at
    its type with the earlier steps as the linked constraint (the executor narrows a parent to the
    objects reaching a filtered node), each result step adds the aggregate; a run goes step by
    step, stops at a refused step naming it, its bound and the count, and keeps the steps before
    it viewable; saved as a view of kind analysis, run free, built by hand unmetered.
  - U17c (client): the builder and `analysis_step_refused`.
- **U17a, done 24 November 2026.** Results as chapter 31 says (`src/results`): the signals and
  precedence (`structure.result.ts`, with each archetype's minimum legible size at tile size),
  prose from the result alone (`prose.result.ts`), the ten archetypes in SVG (`charts.result.tsx`),
  and `ResultView` / `ResultByRef` (`result.result.tsx`) with Prose, View and Data, the
  alternatives that fit, the render record and each person's choice kept per view, flags in every
  representation and the three moves on a selection. Two reads were added (D276 `readResult`, the
  header with the first page; D277 `readViewPreference`). A picture is drawn only from the whole
  result; an answer of more than one page is a table, and says why. Tests: `tests/results.test.ts`
  (signals, precedence, fallbacks, prose) and the storage browser test (representations kept, a
  grouped answer as a ranking, overridden, a bar followed to its objects and found in Data).
- **U17b design (25 November 2026).** Ownership as the catalogue says: compile keeps manifests,
  workspace writes `analysis_steps`.
  - Plans: `aggregate.groupBy` takes an optional `bucket` (a calendar unit) on a date or
    timestamp property; the key is the start of the period in the organisation's calendar (the
    planner's own period arithmetic, financial years included); a bucketed group is aggregated by
    the engine, never pushed down; anything else is refused naming the property.
  - Steps: filter (a fresh set of a type, or more filters on an earlier set), traverse (a link
    type from an earlier set), derive (an earlier set with a computed property evaluated by the
    engine), select (the objects behind one group of an earlier group step), group, time series,
    pivot (two keys, reshaped in the client) and compare (one measure over two earlier sets, each
    run separately). Every object-set step compiles to a plan rooted at its type with the earlier
    steps as linked, filtered nodes, so a set is always "the objects of this type reaching those";
    a result step adds the aggregate. Inputs name earlier positions only; at most four traversals.
  - compile `compileAnalysis` checks every step's plan against the reader's vocabulary and bounds
    and keeps the analysis manifest (each step with its plan) and its values sealed in a binding;
    a step that cannot be planned is refused naming its position. compile `runAnalysis` runs the
    steps in order, each under its own bound (members for a set, groups for a result), and stops at
    the first refused step, naming the step, the bound and the count; earlier steps keep their
    results. Building by hand is never metered.
  - workspace `createAnalysis`, `readAnalysis`, `runAnalysis`; a view of kind analysis runs
    through it, its refusal carrying the step and the bound (spec 37.8, 37.10).
- **U17b, done 25 November 2026.** Analysis chains on the server (D278 time buckets and required
  links in plans; D279 compile and workspace analyses, analysis views and their refusals).
  Tests: query (buckets, required links) and `tests/services/analysis.test.ts` (a six-step chain,
  values only to their maker, a step over its bound, a view of kind analysis, planning refusals).
- **U17c, done 25 November 2026.** The builder (`src/views/explorer/analysis.view.tsx`, drafts in
  `chain.view.ts`): steps in order, each with its input, editor, bound and output; a group's
  selection continues as the objects behind it; refusals shown and recorded; saved as a view.
  Explorer's types have Analyse; a saved analysis opens in Analysis. Tests: `tests/chain.test.ts`
  and the storage browser test (a chain built, followed back, saved, and refused at its bound).
- **Since U17c (25 November 2026).** An analysis also begins from an object view's link group
  (Analyse these: the object named by its identifying property, D280) and from an Ask answer
  (Analyse further: its plan made steps with its values, D281), from a Studio chart (the chart
  widget's Analyse, D282), and from a harder question in Ask compiled straight into a chain (D283:
  the answer says it was answered in steps and opens in Analysis). Starting from an answer or a
  chart says first what the steps do not keep (`src/views/explorer/start.view.tsx`).

- **Studio charts (D291, 25 November 2026).** The chart widget drew bars whatever its answer and
  ignored its author's archetype (35.5). Its whole answer, narrowed by the app's filter controls,
  is now grouped in the browser into a result (`src/results/grouped.result.ts`) and drawn by
  `ResultView`: chosen by structure, the author's archetype where the shape fits it (recorded as
  the override; where it does not fit the chart says so), any other that fits for the viewer,
  prose and data, and a selected part's lineage and objects. A disputed or hidden grouping value
  is left out and flagged, never a group of its own. The editor's "Drawn as" offers Series,
  Ranking, Composition, Figure and Table. Not yet: the runtime has no mobile rendering, so the
  mobile column's Figure, Ranking and Series limit is not applied.
- **The Studio editor as a canvas (D292, 26 November 2026; UX plan item 1).** The Design tab is
  the page itself: the 12-column grid with each widget drawn live from the draft, moved by
  dragging, resized by its corner, pushing down what it lands on (`appCanvas.view.tsx`,
  `gridLayout.view.ts`); arrow keys and Shift and an arrow do the same from the keyboard. A panel
  beside it holds the catalogue (click to add, or drag to place), the page's outline, the
  selected widget's settings, the variables and the events (`widgetKinds.view.ts` names each
  kind). App pages keep 48px rows when run too, so the editor shows exactly what viewers get.
- **The Clone Canvas given the window (D293, 26 November 2026; UX plan item 2).** The canvas
  takes the page's width and the window's height; layers and filters float over its left edge
  and fold away; the selected object's panel floats over its right edge only once something is
  selected; the 3D camera's buttons sit on the drawing. The list docks both beside it.
- **Columns chosen, not typed (D294, 26 November 2026; UX plan item 3).** Steps in pipelines and
  notebook transforms offer the columns each step is given (`stepColumns.view.ts`, as the engine
  makes them), with rows for chosen columns, join keys, measures and sort keys; statistics and
  chart cells offer their table's columns; schedules are chosen by name (`ScheduleField`), cron
  only for another time.
- **Names, not ids (D295, 26 November 2026; UX plan item 4).** Approval steps, Lineage nodes,
  the canvas's sources and untitled search hits are named (`useConnectionNames`); an app's
  events are built from lists (`events.view.tsx`) rather than written as JSON; copy that cited
  the spec is reworded. What remains by design: ids a person searches by (Lineage references,
  object ids in a scenario comparison where no title is returned) and API names on the
  ontology's own pages, where modellers need them.
- **Controls drawn as one set (D296, 26 November 2026; UX plan item 5).** `SelectField` and
  `TextField` draw every select, text, date and time field alike: one height, hover and focus
  states, a select with Silo's chevron over the browser's own list. A custom date picker (a
  calendar popover) was not built: the browser's own is accessible and familiar; it can follow
  if first-use testing asks for it.
- **Silo's brand, and creating an organisation a step at a time (D297, 27 November 2026).** The
  client takes the brand of its website and marks: ink `#171717`, violet `#6d28d9` as the one
  accent (`#a78bfa` in the dark theme), the near-black `#141416` sidebar, Inter and JetBrains
  Mono served from `public/fonts`, and the "Silo." wordmark and "S." icon drawn from the brand's
  own artwork (`brand.component.tsx`; the favicon is the icon). The pages before sign-in keep
  their first layout (Tommy chose it over three alternatives): the wordmark centred above one
  card on a light page, fields and buttons at the app's own size. Creating an organisation is a
  wizard of five steps (email, organisation, plan, review, then the emailed link's account step)
  under one heading, "Create your organisation", with "Step x of y" and the steps as evenly spaced
  points on a line at the card's head (done filled, the current one ringed). Each step is a form
  of its own with
  Back, and a review that changes any step while keeping the rest. The plans are described by the
  figures billing grants (`plans.view.ts`, checked against `PLAN_ENTITLEMENTS` by
  `tests/plans.test.ts`) in one line under each plan's name; no price is stated, the checkout
  shows it.
- **Enterprise and the pilot at sign-up (D298, D299, 27 November 2026).** The plan step offers
  four (three since D301, which removed Standard): Standard, Business, Pilot and Enterprise. Pilot (eight weeks, five seats, £7,500 plus VAT; since
  ENG-772 two months at £200 per user a month for the users chosen, its Users field shared with the plans;
  credited against the first year if a plan is chosen within 30 days of its end) asks how it is
  paid, by card at checkout or by invoice with an optional purchase order. Enterprise is an
  enquiry: the step asks the person's name, roughly how many people, what they want to discuss and
  anything else, and "Send to Silo" answers with a reference. A sales link may name the plan
  (`/sign-up/?plan=pilot`). The billing page shows the pilot: where it stands, when it ends, the
  deadline to convert, the credit, "Pay for the pilot" when a card payment has not arrived, and a
  read-only banner once it ends.
- **Creating an organisation redesigned (D300, 27 November 2026).** Tommy found the plan step
  messy, asked for a complete redesign, pointed at an enterprise platform's sign-up page as the
  one to follow, then asked for two stages with longer cards. Sign-up has its own frame
  (`signUpFrame.view.tsx`): what Silo does on the left (wordmark, heading, one line, three built
  capabilities, no logos), one card on the right with the step's title and "1/2" in its corner,
  the form, the action across the card and Back under it, and a soft surface-coloured circle
  behind. Card 1 takes the founder's name, work email and job title, and the organisation's name and
  short name; the organisation's time zone is the browser's, sent without asking, and Settings › Calendar
  sets the rest of the calendar later. The left column's spacing ends its last line level with card 1's
  bottom edge on a desktop screen. Card 2
  compares the plans in a table of radio rows with their allowances in mono columns
  (`planTable.view.tsx`), then billing and seats, the pilot's payment and terms, or Enterprise's
  enquiry fields, then card 1's answers with Change, "What happens next" and the send. The
  emailed link's page asks only for a password. Sign-in keeps its centred card (`frame.view.tsx`).
- **Business priced by what it buys (D301, 27 November 2026).** Tommy: "remove the standard plan
  altogether but a variable amount of systems and tokens and simulations which varies the price".
  The plan table has three rows: Business (its columns the most it may choose, shown "≤ 50"
  systems, "≤ 5,000" tokens and "≤ 50" simulations and read aloud as "up to"), Pilot and
  Enterprise; the three figure columns are one width, centred, so they read evenly. Choosing Business shows billing and
  seats, then connected systems, tokens a person and simulations a person in one row of three
  (`price.view.tsx`'s `AllowanceFields`), then the price as an itemised table (`PriceBreakdown`):
  each item's quantity times its unit price and its cost in mono, a detail under the item (the
  seat discounts, tokens a person), the total a month or a year with "+ VAT" under a rule. "What
  happens next" names the amount to pay at checkout. The same fields and table are the billing
  page's Change plan dialog: with a subscription running it changes it in place (more is invoiced
  now and added to allowances at once, less applies from the next invoice); without one it goes
  to checkout. The plan section of the billing page lists the systems, tokens and simulations
  bought and what they cost. `plans.view.ts` carries a copy of the server's pricing, held to it
  for every choice, term and seat count by `tests/plans.test.ts`.
- **Sidebar categories and a fuller Home (D302, 27 November 2026).** Tommy, with two
  screenshots of Foundry's home: "contrast on the purple dots on the black sidebar isnt very
  good, we need category seperation in the sidebar on different parts. Home needs to be more
  detailed". The sidebar's areas keep spec 33.3's order in `AREA_GROUPS`
  (`areas.navigation.ts`): Home alone, then Work and Platform, each a list named by its small
  capitalised label with a rule above; collapsed, the rule alone. `tests/navigation.test.ts`
  holds the groups to the areas' order. The wordmark's dots take `--brand-dot` where it is set,
  and the sidebar sets it to `--nav-accent` (6:1 and better on its fills; the brand violet is
  2.3:1), which `tests/contrast.test.ts` checks. Home (`views/home`) now opens with a search
  field that goes to Explorer's search, and the organisation at a glance (`estate.view.tsx`):
  connections live, object types, active people, published apps, each a mono figure with a link
  to its home, or, while there is none, the step that starts it (Add a connection, Derive the
  ontology, Invite people, Create an app) and a count of how many are set up. A column whose read
  the person may not make is not shown. The briefing follows in two columns, its five sections
  in order reading left then right, with the organisation's published apps and Silo's tools as
  tiles on the right. No "recent" list: Silo keeps no record of what each person last opened,
  and Home shows nothing it cannot read. Tommy's second pass ("home still sucks… Everything has
  to be lined up neatly. i dont really like grey cards… All buttons on a page should be the same
  size. modernise the search bar… start from further in the left… take up more space"): Home is
  `width="full"` with Page's new `hero` title; every card is white with the organisation panel's
  outline and radius and one header row (icon, title, count, link), an empty one saying so on a
  line beneath, so cards line up across the columns; both columns open with a heading on one
  line; every button is the default size, the panel's "open" links among them (`LinkButton`
  gained `iconEnd`); the search field is 56px, rounded, lifted by a soft shadow, with an Enter
  hint and a primary Search button. Behind the top sits `backdrop.view.tsx`: a seeded network of
  nodes and links over a dot grid and a soft violet light, kept to the right and faded out
  downwards, in theme tokens so it is as faint in the dark theme. Third pass ("we need more
  categories so that the bottom is inline with tools. We need more tools so the entire tool box
  is filled up"): after the briefing's four left-hand sections come unread notifications,
  connections that are halted or not yet live, open support tickets and invitations not yet
  accepted (`attention.view.tsx`), each from a read Silo already makes and shown only where the
  person may make it; Tools is every area but Home and Siloes, nine tiles in three full rows,
  one the person may not use shown disabled with what it needs. The columns stretch to one
  height and each one's last card takes the difference (Tools' rows share it), so the bottoms
  line up whatever the data. `card.view.tsx` holds the card both files use. On a phone the header's New and Lens
  controls fold to their icons, which stopped them running under the header's right-hand icons.
- **A pass over every page against the brief (D328, 29 November 2026).** Tommy: "lets focus back
  on the UI". Every page in the navigation (128, with their New dialogs) was opened in light and
  dark at 1440 by 900 against the local Silo, and the screens built since D303 were opened again
  with data in them (Siloes on, an Import Silo, a media set holding a raster, an elevation model,
  an E57 scan, a video, a recording and a PDF, a clause library). Found and fixed: a refusal that
  is only how the organisation is set (`siloes.disabled`, `discovery.disabled`) was drawn as a
  fault, red with a support reference, on every Siloes page; `explain` now names such codes, and
  `ErrorMessage` and `ErrorState` say them as the setting with a link to where it is changed, in
  neutral colours and with no reference; the Siloes overview no longer lists Siloes while they are
  off (its banner turns them on). The Siloes switch was labelled "Siloes are on" whichever way it
  stood; it is "Siloes". Media sets' breadcrumb said Studio (`Directory` takes its area). Six file
  pickers were the browser's own ("Choose file / No file chosen"); `FileField`
  (`components/field.component.tsx`) keeps the browser's input underneath for the keyboard,
  screen readers and forms, and draws a drop area with the app's button, the chosen files named
  with their sizes, and drop to choose; `clearFiles` empties it. A media set's tiles named their
  kind in words on grey; they show the kind's icon and the file's own type (PDF, M4A, MP4, E57,
  TIF), and the caption's kind is short (Raster, Point cloud). A point cloud's drawer offered only
  a download; it now draws the scan in 3D (`views/files/pointCloud.view.tsx` over Files'
  `getMediaItemPoints`: opened as the file is, read by `pointCloud.util.ts`, at most 250,000 points
  from the middle of its bounds, in its own colours, else its intensity in greys, else greys by
  height), through `components/points.component.tsx`, which the deviation view now draws with too.
  A raster's drawer said Size twice; its own block gives its bands. "A clause library" and "A
  measurement plan" are "New …", as every other kind. A folder sync's add button stretched the
  page's width. A recording whose transcript failed said its text could not be read; it says it
  could not be transcribed. The local Silo (`npm run try`) ran no import worker, so no document's
  text was read and no raster drawn there; the import service's `schedule: 'files'` runs only the
  text and raster workers, which it now uses. Not changed: Home's backdrop (from the Foundry
  reference, D302); error references on pages whose service the local Silo does not run (audit,
  billing, the FDE, the estate map), which a cell runs.
- **Home on one screen (D329, 29 November 2026).** Tommy: "home page should fit within one page
  without scrolling". On a desktop window (1100 pixels wide and 640 high or more) Home is the
  window's height and no more (`Page`'s new `fill`): the greeting is 26px, the search 44px, and
  the organisation is one strip, each column its title and mono figure, the whole column opening
  its home (a column not started yet keeps its step and button, what it is for as its title). The
  two columns are panels sharing the height left; their sections are rows divided by rules, the
  title, its count and, when empty, its note on one line, the link at the end and any items
  beneath; a panel that holds more than fits scrolls inside itself, never the page. Tools' tiles
  are an icon beside the name (what each is for on hover), as many to a row as hold the name
  whole. Measured with no page scroll at 1280 by 800, 1366 by 768, 1440 by 900 (light and dark)
  and 1920 by 1080. Narrower windows and phones flow and scroll as before. Then ("it should still
  span the length of the page"): the attention panel's sections share its height, each at least
  its own, and Tools takes what the apps panel leaves, its rows sharing it; a tile tall enough
  (a container query, 78px) says what its tool is for beneath its name. So both panels run to
  the foot of the window, with no blank space below and still no scroll.
- **Home's lower half as status boards (D330, 29 November 2026).** Tommy: "The needs your
  attention and apps and tools looks shit" (the rows of empty notes stretched over the height).
  Each thing that may need the person is a status card (`card.view.tsx`): an icon (tinted when
  there is something, amber when it waits on them), its title opening its place, how many as a
  mono figure (muted at nought), then the latest, one to a line, or a line saying all is clear.
  The eight sit two to a row, the rows sharing the height; on the right, starred apps and the
  dashboard on a row as high as the left's first, and Tools beneath, nine tiles each with a few
  words on what the tool is for. Cards and tiles follow the room they get (container queries): a
  card too short for three rows puts its figure beside its title; a tile stacks its icon, name and
  line from 76px tall, the line wrapping to two from 96px. The organisation's published apps are
  no longer a card of their own (the strip above counts them). Checked with no page scroll and
  nothing cut at 1280 by 800, 1366 by 768, 1440 by 900 (light and dark) and 1920 by 1080.
- **Quick access: Tools, Apps and Dashboard (D331, 29 November 2026).** Tommy: "Have Tools, Apps
  and somthing else as three things you can switch between in that section". Home's right half is
  Quick access (`views/home/quick.view.tsx`): one panel, three tabs, each the same three rows of
  three tiles so the panel keeps its size whichever is open. Tools: the nine areas with a few
  words each (one the person may not use shown disabled with what it needs). Apps: the apps the
  person starred, then the organisation's other published apps, newest first, the ninth tile
  opening all of them where there are more; with none, Create an app for whoever may. Dashboard:
  the saved views favourited onto the person's dashboard, with when each last ran; with none, how
  to add one. Tabs count what they hold; the one last chosen is remembered in the browser. The
  briefing's starred apps and dashboard are these tabs rather than cards.
- **Home filled out (D332, 29 November 2026).** Tommy: "i mean like taller and each of the cards
  of the page have way to much white space". The organisation strip is taller: each column an
  icon tile, its title, a 32px figure and, on its foot, where it goes (Open Connect, Open the
  ontology, Members and invitations). A status card puts its title and line on the left, as one
  block in the middle of its height, and its figure large on the right. Both follow the window:
  under 860px high the strip drops its foot line and tightens; a short card trims its padding and
  figure (one too short for its line keeps title and figure), a tall one grows its type to 46px
  figures and 16px titles; Quick access tiles grow their icons and type from 96px and again from
  140px tall. Four titles are shorter so they stay whole beside the figure: Notifications,
  Connections, Support tickets, Invitations. Checked with no page scroll and nothing cut at 1280
  by 800, 1366 by 768, 1440 by 900 (light and dark) and 1920 by 1080.
- **An inbox and a launcher (D333, 29 November 2026).** Tommy: "what needs your attention and
  qucik access need redesigning"; offered three directions for each, he chose the inbox feed and
  the launcher grid. What needs your attention (`views/home/inbox.view.tsx`) is one list of
  everything waiting on the person, newest first: its kind as a small mono tag (amber where it
  waits on them or something is wrong), what it is and where, how long ago, and a button to act
  (Review, Reply, Open). It gathers approvals, Crons that fired and findings (the briefing),
  unread notifications less those repeating an approval or finding, open support tickets, and
  connections halted or not yet live; filter chips along the top count each kind there is; the
  list closes with "Nothing else waits on you"; with nothing at all, "You are all caught up" and
  what was looked at; a source that could not be read is named at the foot, beside links to
  where each kind lives. Quick access (`views/home/quick.view.tsx`) is a launcher: a small switch
  beside its heading between Tools, Apps (starred, marked with a star, then published) and
  Dashboard, and under it icons over their names, three to a row up to nine, as many as fit
  beyond; what each is for on hover. The status cards (`card.view.tsx`, `attention.view.tsx`)
  are gone. Not on Home now: favourited clones (they wait on no one; Clones keeps them), and
  invitations not yet accepted, which no read gives the web (invitations live apart from members
  until accepted, so the old Invitations card could never show one).
- **Quick access fills its panel; the halves line up (D334, 29 November 2026).** Tommy: "what
  needs your attention is slightly larger than quick access and quick access looks shockingly bad
  theres way too much white space". Both halves' headings are one height (30px, the switch
  included), so the two panels start and end on the same lines (measured equal at 1280 by 720,
  1440 by 900 and 1920 by 1080). The launcher fills its panel: three to a row in cells divided by
  hairlines (empty cells keep the lines whole), the rows sharing the height, each cell an icon
  over its name and, where the cell has room, a line on what it is for (two lines kept for it, so
  the icons in a row line up); the icons and type grow with the cells (40, 50 and 60px icons) and
  shrink in small ones.
- **Object types, a catalogue and an explorer (D335, 29 November 2026).** Tommy: "Object types
  needs a complete re do"; offered three directions, he chose the catalogue and explorer.
  Opened with no type (`views/explorer/types.view.tsx`), the page is a catalogue: every type the
  person may see as a card, grouped by interface, with a search. Each card gives the type's name,
  how many objects it has now (a count plan, `countPlan` in `utils/plan.util.ts`; where the
  engine refuses the count, a dash, with the bound it would cross said on hover and to a screen
  reader), what it is, its first properties, whether it is merged across systems or read from
  one, and the types it links to. A type opened fills the window: its name, the count matching
  the filters, merged or from one system, what it links to and any records that stood alone; Save
  as object set and Analyse; a toolbar of filter chips ("+ Filter" lists the properties the
  person may filter on, then that property's values with their counts under the other filters, or
  its range; each chip reopens its filter and its cross removes it), a search on the title
  property (a contains filter, only where the title is a string shown in full), and the columns
  to show (kept in this browser; the title always shown); then a dense table with its header
  fixed, paging at its foot. Choosing a row previews the object beside the list (its properties
  and where each came from, and its Actions) without leaving it; Open goes to its page. The row
  previewed, the search, the filters and the order are all in the address (?o=, ?q=, ?f=, ?s=).
  The left list of types and the facet column are gone. A saved object set (?view=) is
  unchanged. Found on the way: the read cache let a page wait for ever on a read that had been
  abandoned when its last watcher left (opening an object from its preview while the preview was
  still reading it); a read abandoned is no longer shared, so the newcomer reads again
  (`data/cache.data.ts`, tested in `tests/data.test.ts`).
- **Object types before there is one (D336, 29 November 2026).** Tommy, on an organisation with
  no type yet: "the empyt page looks shockingly bad it needs to fit with the app style and not be
  just unfinished". With no type the person may see, the catalogue drops its search and its
  Search every object button (nothing to search) and is one panel in Home's style: what an
  object type is; three steps in cells divided by hairlines, each with its icon, number, what it
  does and where it stands ("No connection yet", "2 connections live", "Ready to derive"),
  and its action (Add a connection, Derive the ontology, Open the ontology; a step the person
  may not take says who does it instead); then what a type gives once here (browse and filter,
  preview in place, save and analyse, act on it); and a foot saying types they may not see are
  not listed and an administrator can give access. A search that matches no type says so and
  offers to search every object for the words. Then Tommy: "theres still loads of whitespace on
  the page". The page now takes the window's height and no more (as Home): the steps share what
  the head, the rest and the foot leave, centred in their cells, their icons and type growing
  with the cells (40 to 76px icons), and with room, a three-line checklist under each (what
  connections Silo reads, what deriving does, what defining a type takes) so the steps line up
  at any size. Checked at 1280 by 720, 1280 by 800, 1440 by 900 and 1920 by 1080, light and
  dark. Tested by serving the explorer test's real vocabulary with its types taken out.
- **Explorer's Search, a results workspace (D337, 29 November 2026).** Tommy: "Search Page
  next"; offered three directions, he chose the results workspace. Search
  (`views/explorer/search.view.tsx`, its own styles now) is one panel filling the window: a
  large search box (`SearchInput` gained a large size), and how the answer was read (live in each
  source, or the Object Index with when it was refreshed, never presented as live); one line on
  coverage (sources searched live, types answered from the index, sources not searched) that
  opens to a table of which could not be searched and why; a column of types, each with its
  matches (≥ where a source of it was not searched or stopped at its bound, a dash where it was
  not searched at all), ticked to narrow the matches, and the types and properties whose names
  match; the matches as a dense table (title, type, where found, how fresh), the one chosen
  previewed beside it (`ObjectPanel` now takes an address by source reference too), arrow keys
  to move and Enter to open; and a foot with the count and the bound of 25 a source. When no
  system could be searched at all, the page says so and lists each with why, rather than
  "nothing matches". Before anything is typed: recent searches (kept in this browser) and how
  search works, in cells divided by hairlines that grow with the window. With no type the person
  may see, the page is the Object types start panel, titled "Nothing to search yet". ?q=,
  ?types= and ?o= keep it linkable. The test systems declare no filter on their titles, so the
  browser test checks the "could not be searched" answer for real and the matches, narrowing and
  preview through an Object Index answer for a real supplier.
- **Every page in the same style (D338, 29 November 2026).** Tommy: "fill out the rest of the
  pages so it all follows the same stylke". Done through the shared parts, so every page follows
  at once, then page by page where a page had its own layout; checked by a sweep of all 117
  pages in both test organisations (an empty one and one with data) that measures the blank
  window left under each page's content. Before: most pages left 300 to 640 pixels blank under
  a bare line. After: none does, but the sign-in callback, Discovery and the Warehouse where the
  local cell lacks their services (each now says so in a full panel).
  - **Pages fill the window.** `Page` is a two-row grid (title, then the body) at least the
    window's height; the body's height is definite, so what is in it can size itself to it. A
    page's last part (a table, a panel, a card, an empty state, the start panel) stretches to the
    bottom; a longer page scrolls as before. The rule is one in `globals.css`: the body, a
    Section's body, a tab's panel and a view's stack (marked `data-grow-host`) pass the height to
    their last part (closed dialogs, hidden announcements and empty elements aside), marked
    `data-grow`.
  - **Empty states are panels** (`EmptyState`, and `ErrorState`): bordered, an accent icon tile
    (red for a failure) over the title and what to do; stretched (and not inside a card), their
    icon and words grow with the window's height. A part of Silo the organisation switched off ("Siloes are off", "Discovery is
    off") is said the same way, with a button to its settings.
  - **Sections are cards**: a head bar (title, what it is for, actions) over a padded body; an
    empty state or error inside is not framed again.
  - **Tables** (`DataTable`) match the explorer's: smaller type, 36-pixel rows, titles in the
    accent, larger corners, a "Nothing to show." row when empty, and, stretched to the bottom,
    a foot with the count.
  - **The start panel is shared** (`components/intro.component.tsx`, from Object types): Siloes
    shows it while Siloes are off, the five kinds side by side with what each keeps and is for,
    and "Turn Siloes on" in its head.
  - **Figures** (`Figures` in `page.component.tsx`): counts in a strip of cells, as Home's
    organisation panel; the Estate map uses it.
  - Page by page: Notifications full width in one panel; Types and links, and Support, as a
    panel down the left beside the one chosen, both to the bottom; Field aliases says when there
    is no connection yet; the Estate map's relationships line moved into its toolbar so its
    table reaches the bottom; Object types' cards share the page's height when there are few,
    a tall card listing its properties with their kinds.
- **Full width, Analysis, and Ask made modern (D339, 29 November 2026).** Tommy listed the pages
  not taking the full width (Explorer's object sets, findings and lenses; every Clones, Studio,
  Scenarios, Governance, Connect, Ontology and Files page; saved views), said Analysis "looks
  unfinished", and "ask needs modernising, look at claude chatgpt etc". `Page` now takes the full
  width unless a page asks to be narrow (the account pages and some settings forms keep their
  column); the sweep measures every page at the full width.
  - **Analysis.** Before the first step, one panel: the types to begin with as a launcher (cells
    divided by hairlines, each with its properties and links; choosing one starts the chain), the
    steps a chain can add, and a foot on bounds and cost; with no type, the Object types start
    panel. Each step is a card whose head bar holds its number, what it does and what it reads;
    under the chain, "Add a step" shows every step that may follow as a tile, one that cannot
    saying why.
  - **Ask**, after Claude and ChatGPT. The threads down a quiet left column: New thread, search,
    the AI agents, Open and Archived as a switch, the threads grouped by Today, the previous seven
    days and older, Saved views and Dashboard at its foot. With no thread open: "What would you
    like to know?", a large rounded box in the middle, and questions to start from made from the
    types the person may see (or, with none, a pointer to set them up). A thread is a
    conversation in a centred column: the question on the right in a soft bubble, the answer
    beside Silo's mark as the result itself (never in a bubble: it stays a table, a chart or a
    draft that can be acted on), when and what it cost beneath; a question on its way shows at
    once with Silo reading. One rounded box docked at the foot: the question grows as it is
    typed, Enter asks and Shift+Enter starts a new line, "A harder question" a toggle, a round
    button to ask. A question is a record value the thread keeps sealed and never sends back, so
    the bubble shows the questions asked in this session only, held in memory and never stored;
    an earlier turn says only whether its question was kept.
- **Empty states with a ghost preview (D340, 29 November 2026).** Tommy: "we need some better
  styling when nothings found or somthing hasnt been set up yet"; offered three directions, he
  chose the ghost preview. `EmptyState` draws a faint outline of what the place will hold
  (table rows by default, or cards or a list, fading away from the middle; none where the page
  only asks the person to choose something) and over it a raised card: the icon tile, the title,
  what to do, the main button and an optional second one. `kind="none"` is nothing found for a
  search or filter: a neutral icon and a dimmer outline (Object types' "No type matches" offers
  to clear the search or search every object). A part of Silo switched off is shown the same
  way; an error keeps the card without an outline. Stretched, the card widens and its icon and
  words grow with the window. Small lists that were a grey sentence ("None yet.", "No change
  yet.", 76 of them) are an `EmptyNote`: a slim dashed line with an icon, which fills the space
  when it is the last thing on the page. The Settings and Account frame is now the window's
  height, its menu and its page scrolling apart, so a page fills the window rather than the
  length of the menu (an empty state there had been centred below the fold).
- **One rule for empty pages (D341, 29 November 2026).** Tommy: "theres a discrepency between
  some of the nothing to show pages. som of them are a tutorial and some are just a nothing to
  show"; offered two rules, he chose the tutorial when not set up. A page with nothing in it
  yet shows the tutorial panel (`views/tutorial.view.tsx`, drawn by `Intro`): what the place is
  and the page's own button in the head, then numbered steps to its first thing. The steps it
  may need first say live whether they are done (object types, a connected system, Siloes on, a
  Silo Agent: "2 connections live", "Off", each with where to do it); its own first step says
  "Start here" once those are done. Every page's steps sit in one table there, written from what
  the page does (the navigation catalogue's own words), 58 pages in all: Explorer's sets, Lenses
  and findings; Clones' saved canvases, state rules, and site plans and models; every Studio
  list; saved views and the dashboard; scenarios, branches, the dependency graph and lead times;
  approvals, changes, Crons, purpose sessions, declassifications and staff access; connections,
  agents, the builder, industrial, OAuth apps, webhooks, the AI FDE and discovery; the model when
  empty, Action types, clause libraries, detectors, versions, branches, resolution, Derive and
  field aliases; files, folders and media; every Silo page (Siloes off is now the first step
  there, not a separate card); and the settings lists for sign-on, domains, markings,
  declassifiers, field policies, purposes, scopes, service principals, approval routing and
  exports. Nothing found for a search or a filter, a tab other than the person's own, a list
  inside a page, and a caught-up inbox stay the plain ghost card or dashed note.
- **A page not set up is its setup screen (D342, 29 November 2026).** Tommy: "i prefered the
  nothing here yet to the other one leses looks really weird. when a thing hasnt been setup the
  nothing here needs to take up the full screen and guide the user to set it up, not let them
  dick around on an empty page". The step panels are gone (`Intro` removed). A page not set up
  yet shows the "Nothing here yet" panel, a faint outline of what it will hold behind a raised
  card, and the card guides the setup: what the place is, then "To set it up", a short list of
  steps, done ones ticked with where they stand ("2 connections live"), the next one
  highlighted with its button, the rest greyed. While it shows it takes the page: everything
  else in the body (other cards, filters, searches, toolbars, explanations) is hidden by one rule
  in `globals.css`, and a card it sits in loses its frame and head; the page's title and header
  buttons stay, and so do tabs and a form that makes the first thing (marked `data-setup-keep`:
  a domain, a scope). Every setup screen was checked to have a way on: its next step's button,
  a kept form, or the header's (a page whose create button sat in a hidden card head now has it
  on the step: webhooks, markings, state rules, folders, clause libraries, routing, sign-on,
  field policies, purposes, declassifiers, service principals, measurements, pipelines). Object
  types, Search and Analysis with no type, and Siloes while off ("Turn Siloes on" its first
  step), use the same screen. Staff access with none is not something to set up, and is a plain
  card again.
- **Estate map and layouts set up; Ask at the top (D343, 29 November 2026).** Tommy: "estate map
  needs a nothing to show page so do object view layouts … i feel like ask should be at the top
  of the side bar". With nothing on it, the Estate map is its setup screen (connect a system,
  derive its types, see the estate); with no custom layout, Object view layouts is (have types,
  design a layout, have it approved), its button "New layout". Found on the way: "Your layouts"
  could never list a draft, because the apps list returned apps only; `listApps` now takes
  `kind` (apps when absent), and the page asks for layouts. Ask is the first item in the
  sidebar, above Home.
- **Ask shows what it is doing (D344, 29 November 2026).** Tommy: "can ask have a thinking thing
  like claude where it kinda says what its doing while loading a response". Only what Ask really
  does is shown, as it does it: the page sends an id with the question (`progressId`), the Ask
  service notes each stage it reaches in redis-data (`askp:{org}:<membershipId>:<progressId>`,
  ten minutes, never the question or anything read; best effort, never failing the question),
  and `readAskProgress` gives the asker, and only the asker, the stages so far. The stages, in
  order: reading the thread and checking what the person may see; turning the question into a
  plan (working out the steps, for a harder question); reading the systems under the person's
  access; looking through their documents (where Files answers); searching the web (where it is
  on); writing up the answer. While it waits, the reply shows "Thinking" with the seconds so far,
  done stages ticked and the one under way turning; afterwards, folded above the answer, "Worked
  for 6s · 5 steps", opened to each (this session only, as the question is). A first question,
  from Ask's start or the panel, makes the thread and is asked in its view, so its work shows
  there; the box clears as soon as a question is sent and takes it back if it could not be.
- **Shortcuts down the right; Ask from anywhere (D345, 29 November 2026).** Tommy: "the other right
  sidebar should be for created shortcuts. have the chat icon as a floating icon that can be
  opened from any point. it should open threads as a floating island which can be moved or as a
  right sidebar view changeable by the user".
  - **Shortcuts** (`shell/shortcutRail.shell.tsx`): the right of every page is the person's own
    shortcuts, kept with their account (`workspace.shortcuts`; `listShortcuts`, `addShortcut`,
    `updateShortcut`, `removeShortcut`; at most 50; a path within Silo only, never another site,
    and the page drops a search's words before keeping it). Narrow, each is its area's icon with
    its initial and its name on hover; opened, each is a line to open, rename, move up or down,
    or remove. The plus keeps the page open now under a name the person gives it (its title to
    start with); "Kept" says when it already is.
  - **Ask** (`shell/ask.shell.tsx`): a button floats at the bottom right of every page but Ask's
    own; it opens Ask as an island, dragged by its head and resizable, or docked as a panel
    beside the page; the head switches between them, and the conversation carries over. How it
    opens and where the island was left are kept in this browser; open or closed is kept with the
    person; Ctrl J opens and closes it.
- **Split screen (D346, 29 November 2026).** Tommy: "can we get split screening funtionality".
  - **What it is** (`shell/split.shell.tsx`): a second page open beside the first, each working
    on its own, with its own address, filters and state. The second page is the same Silo in a
    frame, shown alone: no sidebar, header, banners, shortcuts, Ask button or status line of its
    own (the frame checks whether it is framed). The line between the two is dragged to share the
    width, from a quarter to three quarters; a double-click sets it back to half. The share is kept
    in this browser. The pane is hidden below 900px wide.
  - **Opening one**: from the header's split control (this page again, any of the person's
    shortcuts, or any area), or from a shortcut's "Open beside" in the shortcuts rail. While a
    page is open beside, the header's control shows pressed and closes it.
  - **The pane's head** names the page it shows (its title, followed as the person moves about in
    it). From the head the person can open that page here (it replaces the first and the pane
    closes), swap the two pages, or close the pane.
  - **Framing**: the gateway serves Silo's pages with `frame-ancestors 'self'` and
    `X-Frame-Options: SAMEORIGIN`, so only Silo's own pages can frame them. The API, assets and
    the service worker stay `frame-ancestors 'none'`/`DENY`.
