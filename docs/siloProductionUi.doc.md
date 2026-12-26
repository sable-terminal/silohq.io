# A production UI

On 3 December 2026 Tommy said the web client felt like a maze: "big and hard and confusing". His points:
- it should open at Home, with Home at the top of the sidebar;
- Ask should have no subpages and needs a deeper UI, because that is where most people work;
- Explorer needs a complete redesign;
- there are many search boxes, and none says what it does;
- much of what has its own tab does not need one;
- "Do you see this as a production ready UI and let's get it there".

He then shared the direction he wants:
- Silo is for everybody, whatever their role, and adapts to whoever uses it.
- **One stable shell with a dynamic workspace.** People always know where they are; what they see adapts to them.
- **Ask, then Understand, then Simulate, then Act, as one continuous investigation**, rather than separate modules.
- **The machinery stays out of the way.** Connections, the organisation model, app building and pipelines sit behind
  a "Manage Silo" group that folds away.
- **Plain names**, not internal ones.
- **Findings and Approvals come first.**
- **Nobody has to understand a Lens to use Silo.**
- **Personalisation changes what is relevant, never what anyone may access.**

This document is the programme's record.

## Where it started

- The sidebar showed 11 areas, and each opened into its sections: about 70 entries in all.
- There were six search boxes, all alike:
  - the header's;
  - Home's;
  - Explorer › Search;
  - "Find a type";
  - each type's "Search suppliers";
  - Ask's thread search.
- Ask was three pages (Threads, Saved views, Dashboard). The conversation had about 480 pixels between three other
  columns.
- Explorer was six pages:
  - a grid of cards crowded with property chips;
  - a search page that was mostly an explainer;
  - an analysis page that repeated the same grid;
  - Object sets, Findings and Lenses, each a page of its own.
- Home led with a second search box, a setup panel, and a launcher of tools that repeated the sidebar.
- Settings › Automations could not make an API client at all: the contract requires an expiry date, and the dialog
  sent none. The D425 browser test found this.

## Stage 1: the shell, Home, Ask and Explore (3 December 2026)

**The shell.**
- **The sidebar has one entry per area**, in three groups:
  - Home and Ask;
  - Workspace: Explore, Findings, Approvals, Scenarios, Canvas;
  - Manage Silo: Connections, Organisation model, Apps and tools, Governance, Files, and Siloes where Siloes are on.

  Manage Silo folds away; it stays open while you are inside it.
- **Plain names replace internal ones:**

  | Was | Now |
  |---|---|
  | Explorer | Explore |
  | Ontology | Organisation model |
  | Studio | Apps and tools |
  | Connect | Connections |
  | Clones | Canvas |
- **Findings and Approvals are areas of their own.**
- **An area's sections are tabs along the top of its pages** (`shell/areaTabs.shell.tsx`), not sidebar entries.
  - The everyday ones are tabs; those used now and then are under More, and the one open among them shows as a tab
    while it is open.
  - The Organisation model went from 12 tabs to 5 plus More. Apps and tools went from 10 to 5 plus More, and
    Governance from 8 to 3 plus More.
- **A lone breadcrumb is no longer shown**, since the sidebar and tabs already say where you are. A real trail still
  is.
- **The Lens chip says what you are viewing**: "Viewing Everything", or the Lens chosen. Its menu explains a Lens as
  an optional private layer.

**Home.**
- Home is the first area and where Silo opens.
- Its box asks Silo a question and starts a thread in Ask. Searching is the header's job alone.
- **"Continue where you left off"** replaces the launcher of tools: your recent questions, your apps and your
  dashboard.
- The panel is now "Your organisation at a glance".

**Ask is one place.** Every Ask page shares one frame (`views/ask/frame.view.tsx`):
- your threads down a rail, with a clearly named "Find a thread";
- "Show archived threads" at the foot of the list;
- your library at the rail's foot: Saved answers, Your dashboard, Your checks;
- a button to hide the rail.

The start screen offers questions to begin with and the AI agents you may ask. Saved views are called saved answers.

**Explore is one screen.**
- A rail lists every type with how many objects it holds now, and your saved sets beneath. Its box filters that list
  and says so.
- With nothing chosen, Explore shows every type in one table: what it holds, where it comes from, and what it links
  to.
- A chosen type shows its table beside the rail.
- A saved set opens in a drawer over it.
- Search, Object sets, Analysis and Lenses are no longer tabs:
  - searching every object is the header's search, and its full results are their own page;
  - Analyse starts from a table;
  - Lenses are managed from the Lens chip.

**Findings speak plainly.** The first tab, "What Silo found", gives each finding as a sentence, with what is at stake
and a link to ask about it. The table of every detector's findings is the next tab, for those who analyse them.

## Stage 2: the Ask workspace (4 December 2026)

Tommy's brief: Ask becomes Silo's signature workspace, "as simple to enter as ChatGPT, as deep to explore as Palantir,
as polished to use as Linear", without taking away any depth. The shell stays as it is. The layout changes with what
the answer needs, never by a mode the person must choose.

**Answers are composed in the conversation.**
- The conversation column is as wide as the answer needs, up to 1,120 pixels. Words keep a reading width inside it.
- Before, every answer opened a pane beside the conversation, which squeezed the conversation to 44% of the page.
  Now a table, chart or figure is drawn where it was asked.
- The type is larger, with more space between turns and a quieter mark beside each reply.

**One row of next steps under each answer**, all alike:
- Work on it: opens the answer beside the conversation, for versions, words and reports. While it is open there, the
  conversation shows the answer in brief: its sentence and where it came from.
- Inspect.
- Analyse further.
- Keep as a check.
- What if one failed? (below).

**The inspector.** Inspect opens a panel beside the conversation about that one answer. It holds what a person checks
before trusting the answer, kept out of the way until wanted:
- where it came from: each system read, and when;
- what shaped it;
- what it connects: the types it read and the links it followed, as a path;
- how Silo worked it out, in words;
- the details: when it was asked, what it was charged, how long it took, and its steps.

The "Worked for 4s · 6 steps" line and the token count are no longer on every answer; they are in the inspector.

**The box.**
- It is larger and rounded, with a soft shadow.
- In a thread with answers it says "Continue your investigation…".
- A chip says what the next question is read with: "Everything you may see" for a first question, "With this thread"
  after it. Ask applies no Lens, so the chip never claims one.

**What if, inside the thread.**
- Under an answer that lists records, "What if one failed?" asks which record and how it fails ("unavailable for two
  weeks"). Ask saves that as a failure scenario on the record, private to the person and charged as a question.
- The scenario then shows in the thread:
  - what it states;
  - "Run it" (charged as a simulation);
  - once run, what was reached, as figures (reached, fail, delayed, constrained, the longest delay), and by type,
    counted from the stored run;
  - where the walk stopped, what was withheld, the run's own statement, and whether the graph has changed since.
- From the scenario, "See every path" opens it in Scenarios, and "Try a response in a branch" leads to its branches.
- With no dependency confirmed yet, the card says so and links to the dependency graph.
- Only people who may run simulations are offered it.

**Guidance for an organisation with nothing to ask about yet** now depends on what the person may do. Someone who may
connect systems is told to connect one. Someone who may only turn a connected system into object types is told that.
Anyone else is told that an administrator connects the organisation's systems.

**Ask's written replies use display names.** Asked something it could not answer, Ask suggested questions in the
model's API names (approved_suppliers, promised_on). Its instructions now say to use display names as a person reads
them. The examples in those instructions are neutral; they come from no benchmark company.

### What Ask still cannot do, and why

These need backend work. None is faked in the interface.
- **Proposing a change from the thread.** Ask can draft a change (which Action fits, with the values asked for), but
  the draft comes back only once, in the reply, and is not kept on the turn. Proposing from the thread after a reload
  needs the draft kept, sealed as the question is.
- **Effort, as Claude's (7 Dec 2026).** The "Work it out in steps" checkbox is replaced by an effort slider in the
  question box: Low (Silo's fast model only, at low effort; nothing escalated), Medium (the default: the fast model,
  and the strongest where it could not plan the question) and High (the strongest model first, at high effort; the
  question may be answered as a chain of steps where the asker holds `query.advanced`, charged at 3 tokens). High
  refuses nobody: without `query.advanced` it answers in one plan. The level is remembered in the browser, and sent
  as `effort` (an older caller's `advanced: true` asks as High).
- **"What if" from an answer of totals.** An answer of groups ("orders by supplier") holds no records to fail. The
  person asks for the list, then chooses one.

## Stage 3: Approvals as a queue (4 December 2026)

Approvals was a table, and each approval opened in a drawer over it. Deciding three meant opening, reading, deciding and
closing three times. Now it is one screen a person works through, as they would an inbox.

**The rail lists what waits, soonest to expire first**, because an approval that expires discards its change. Each
entry says:
- what it is, in words: the Action and what it writes ("Set score: 1 record of Contacts");
- who asked;
- how many approvals it has, of how many it needs;
- when it expires, marked once it is within four hours.

Three tabs sit over the list:
- **For you**: what waits for your decision now;
- **All waiting**: everything waiting that you may see;
- **Asked by you**: what you proposed, while it waits.

**The first opens beside the list without a click.** It reads as it did:
- what is approved: each field before and after, and the findings on the records it writes;
- who may approve, and every step.

**The decision stays in view** at the foot of the pane: a comment, Reject, and Approve what you read. You still approve
exactly what you read: the decision quotes the hash of what was shown (D264).

**Once you decide, the next opens**, until "Nothing waits for you". J and K move to the next and the previous.

Where an approval is not yours to decide (it is someone else's turn, or you asked for it), the pane says so instead of
offering buttons. An approval opened from a notification opens in the pane, whether or not it still waits. Apps keep
their approvals widget: a table, each approval opening in a drawer.

Not done, on purpose or for want of backend work:
- **No approving several at once.** Each decision quotes the hash of the one change read; a decision on many would
  approve changes unread.
- **Decided approvals are not listed.** The approvals service lists only what waits. Governance › Changes holds every
  change and its outcome.
- **"Asked by you" reads the first 100 waiting.** The service has no "asked by" filter.

## Stage 4: polish, and a new Home (8 Dec 2026)

Tommy asked whether the interface was good enough for a six-figure price, then: "polish it all, make it stunning, I want a
completely new home page". A review of the main pages found the capability there but a layer of rough edges: raw
Markdown, codes where names belong, things that could not be told apart, a noisy Home, blank old answers, and table
footers under the status line. This stage fixed those, rebuilt Home, then walked every page (123, screenshotted with a
test organisation's data) and fixed what the walk found.

**Home, rebuilt** (views/home/home.view.tsx, attention.view.tsx, operation.view.tsx, resume.view.tsx):
- the greeting with one sentence summing up what waits ("3 changes wait for your approval and 2 pieces of work need your
  review"), and how the systems stand, as a pill (all live, or how many halted, and when last checked);
- a box to ask Silo, with questions to try drawn from what the scan found (else the organisation's suggestions); the
  floating Ask button is not shown on Home, which has its own box (Ctrl J still opens Ask);
- Needs you: approvals waiting on the person (named by the record and what changes: "Change a purchase order's supplier:
  PO-1182 · Supplier Northgate Metals → Eastfield Alloys"), work handed to them for review (with what tells each run
  apart), findings, metrics off target, Crons, notifications (the same notice repeated is one line with its count; a
  finished job says what finished), tickets and connections not live; chips to filter, the list ending in "Nothing else
  waits on you";
- beside it, the organisation's measures against target (else its figures at a glance), and its systems, each with how
  it stands; until it is set up, the steps that set it up, the next one marked;
- Pick up where you left off: one row of cards (Most used, Recent questions and work, Apps, Dashboard), as many as fit,
  the last opening the rest; each page card with that page's own icon.
It fills the window on a wide screen and flows on a narrow one; it was checked light, dark, on a phone, and in an
organisation part-way through setting up.

**Across the client:**
- A page under its area's tabs no longer runs 40px under the status line (shell: the page region under the tabs).
- A skill's procedure, and Studio's text widget, are drawn as documents (components/markdown.component.tsx; the parser in
  utils/markdown.util.ts builds React elements, never HTML).
- A value naming another record is named by it where the model links the two kinds and the record can be read
  (hooks/reference.hook.ts): approvals and change previews show "Northgate Metals", the code beside it.
- Types of one name say which system each comes from (hooks/typeSource.hook.ts): Explore, its rail, Search, Analysis;
  "Comes from" names the systems; the organisation model's list says each link from its side ("Customer has sales
  orders").
- Runs of one skill are told apart by what they were given (runLabel: "Unit ADIU-7 · Build 26"); items are coloured
  figures; a run's flags have a key, decided cells a tick, and a row left out shows no marks.
- An expired Ask answer is read again as it comes into view, unmetered, rather than standing blank.
- An object's page: its parts as a section bar marking the one in view; where each value comes from said quietly.
- Plain names: Explore, Organisation model, Apps and tools, automations (not service principals); the Estate map's
  health in words; app and skill states as people say them; the Purges page says why it is empty.
- Evidence files are named by the work and its values, not an id; a connector's singular names follow the deriver's
  rules ("Batch", not "Batche").
- Question suggestions never add up a price per unit as spend, and ask about the supplier, not its id.
- Routes added by the Work and personal-model programmes now have their homes; the Lens routes, createSkill and
  readObjectChanges say why no page calls them.

Closed the same day ("okay close gaps"):
- The organisation model's own list names two types of one name by their systems ("Part · ERP", "Part · Kestrel PLM").
- A one-of name made by dropping the plural's last letter ("Batche" for "Batches") is offered a better one on the model's
  page ("Rename to Batch"); the rename is made on a branch and merged as any change to the model is
  (utils/singular.util.ts, which also learned "-uses": "Statuses" is "Status"; the deriver and connector builder too).
- A finished job's notice says what finished whatever its age: the notification carries its job's kind, read with it
  (notificationRepo JOB_KIND), and every kind of job has its words.
- Approvals that failed to load now and then on a local Silo: two local Silos and a test suite went past Postgres's 100
  connections (local Silos connect directly, about sixty services with pools of ten), and a service refused one said
  "could not be reached". The local database allows 500 from its next start (docker-compose.yml); production queues in
  pgbouncer.

## Stage 5: findings carry a next step and are fixed from there (15 Dec 2026, ENG-561)

A finding said what it found, and its drawer offered five ways on, side by side. "Fix it" asked the AI FDE for a fix and
then took the person to Connect, AI FDE, where the fix was followed; nothing on the finding said a fix had been asked for,
and a scan states its findings afresh on every run, so the next run's finding had none.

- **Each finding says its next step**, in Findings (What Silo found) and on Home (Needs you): have it fixed; answer the
  questions the fix waits on (or, someone else's, who it waits on); build it; check the figures it worked out; decide what
  it proposes; or fixed. The reader's own step is marked; Silo's work and other people's are said quietly. On Home, an
  answer or a decision a fix waits on comes just after approvals.
- **The fix is followed in the finding's drawer**: the next step first, with its one button (Have it fixed, Build the fix,
  Ask about it); then Fixing it: what the AI FDE asks (answered there, or passed to someone who knows), the figures to
  check, and each piece it proposes in words, accepted, put off or rejected there (with why). "Correct it first" and "All
  of it, in the AI FDE" lead to the AI FDE's own page, for those who want the whole of it; the other ways on (ask, watch,
  a scenario, an Action) follow.
- **A fix stays with its finding**: a scan finding now says what it is about, the same on every run (computation.scan
  .subject: an identifier derived from the detector and the thing it names, or its group's key, never the value), and a
  use case asked for from a finding keeps both its id and that subject (fde.fde_use_cases.finding_id, finding_subject).
  A new read gives each finding its fix (listFindingFixes); a use case's pieces say where their proposals stand, and a
  use case links back to its finding.
- **Walked in a browser** (tests/findingFix.test.ts): a plant connected and scanned, one supplier delivering later and
  later; from Findings the finding said "Next: Have it fixed", and its fix was asked for, its question answered, built,
  its figure checked and its pipeline accepted, all from the finding, which then said Fixed.

Not changed then: a decision on a finding (confirm, put off, dismiss) was kept on that run's finding, so a later run's
finding was undecided again (a dismissed one came back). Closed the same day by ENG-609:

- **Decisions follow the finding from run to run.** Every finding now has a subject (a scan's, or for the other
  detectors the detector, the type, the properties and the objects it names). When a run raises one about the same thing
  as an earlier finding, the organisation's decision and each person's own come with it while they hold.
- **How long each holds** (Tommy, 15 Dec 2026): a confirmation always; a dismissal until the finding gets worse, meaning
  what is at stake grows by more than a quarter since it was dismissed; a finding put off until the person who put it off
  said, chosen when they put it off (in a week, 30 days, 90 days, on a date, or only if it gets worse, with "sooner, if it
  gets worse" on by default). "Defer" is now "Put off", and a finding put off leaves What Silo found and Home until then.
- **One that comes back says why**, in the list ("Back: it got worse", "Back: its date came"), on Home, and in full in the
  finding's drawer: "You put it off on 15 Dec 2026 until 22 Dec 2026, or sooner if it got worse. Since then it has grown
  from 174 to 465, by Silo's measure of its size: more than a quarter, so it is back." It says so on every run until
  someone decides it again (recognition.finding_returns).
- **Each decision counts once**: a carried organisation decision names the finding it came from, and a detector's tuning,
  its usefulness and name screening's learning leave carried copies out.
- Walked in a browser (tests/findingFix.test.ts): a finding put off for a week from its drawer, kept put off by the next
  scan, and back, saying why, when its supplier's lateness tripled.

## Stage 6: every screen as a non-technical person reads it (15 Dec 2026, ENG-564)

Every page of the client (125) was opened on a local test Silo with a test organisation's data, twice: as its
administrator and as a member with the Member role. Each was screenshotted and its words read; the detail pages a person
reaches by clicking (a type's table, an object, a connection's six tabs, a model type and link, a saved set, an Ask
thread, a role, the audit log) were opened the same way. The organisation had two connected systems, five types and no
findings, so the empty states were read more than full pages.

What a person could not tell apart, or could not do:
- **Explore's table named a supplier "Systems disagree"** wherever two systems held different names, so four suppliers
  read alike; Ask's answers already showed both ("Acme Ltd / Acme Ltd (erp)"). The table, its preview, an object's page
  and the objects a link reaches now say what each system holds, side by side (a disputed title is joined on the
  server, under the reader's field policy).
- **A value naming another record was its code in Explore** (an order's supplier "s03"); it is now that record's name,
  as answers already showed it.
- **A member's Approvals page was a red "You do not have permission to do that."** Listing approvals needs the
  approver's permission, so someone who proposes changes but approves none could not see their own requests. A new read
  (listMyApprovalRequests) gives anyone the changes they asked for; opening one is allowed to its asker or an approver
  (getApprovalChain is decided by the approvals service). The page says "You do not approve changes" and points to You
  asked.
- **Refusals said only "You do not have permission to do that."** A refused page, a disabled button and a greyed tab now
  say what the permission would let them do and that an administrator can give it: "Not in your role: see Silo Agent
  pools, their health and versions. An administrator can give it to you (agent.view)." The sidebar likewise ("Your role
  does not include Scenarios"). A section someone cannot read (Connections' private network links) is left off the page.

Words:
- **The permission catalogue in plain words**: all 146 descriptions rewritten (the Roles page showed "within the admin's
  subtree, subject to 56.7", "Part VII permissions", design numbers such as "(D236)").
- **The audit log**: events, what they were on and who did them said as a person would ("Data read for a question" on
  "A question" by "Silo", not "Query executed" on "Compiled plan" by "audit"); the code stays in the event's detail.
- **Old names**: Explorer, Derive, Recognition, "main" (the model's live version), "Saved views" beside "Saved answers"
  (now saved answers throughout), the help centre's paths ("Ask › Threads", "Connect › Connections").
- **Sentences**: Home's "Silo is 3 of 4 steps from set up" and "All 2 systems live"; a saved set's filter shown as code
  (`object.region == "north"`, now "Region is north"); a link type read as "Supplier Orders Order; read back, Order
  Supplier Supplier" (now "Each supplier links to any number of orders, called Orders; …"); "1 sets", "1 tokens",
  "0 deliverys"; detector descriptions ("by the modified z-score"); the estate map's gaps ("introspection comes with
  discovery"); "Graph version 0."; model versions by hash and "A migration".

Not changed: an organisation with findings, AI FDE use cases, approvals and work in progress was not walked this time
(the test organisation had none); those pages were walked with data in their own browser tests (findingFix, loads,
migration, work).

## Fewer, plainer pages in Manage Silo (25 December 2026, ENG-563)

- **The organisation model's History** (`/ontology/history/`): its proposals, branches and versions in one list, newest
  first. A "Show" filter picks Proposals, Branches or Versions, and "Still open only" keeps the proposals waiting and
  the open branches. Each row opens where it is worked on: a proposal's review, a branch, a version. Those pages stay,
  out of the tabs and still found by search. The model's tabs are now Types and links, What Silo understands, Metrics,
  Action types and History, with the rest under More.
- **Apps and tools as one Library** (`/studio/library/`, where the area opens): apps, workbooks, reports, notebooks,
  processes, pipelines, AI agents and ML models in one list, newest change first. It is found by name, filtered by kind,
  and archived ones are shown on request. New makes one of any kind where it is made, and each row opens where it is
  worked on. A kind the person's role does not let them read is left out and named as left out, never shown empty.
  Blocks, Measurements and Object view layouts are linked at its foot. The eleven tabs are gone; each kind's page stays,
  reached from the Library and by search.
- **Files as one list:** All files already held the filters (all, yours, shared with you; a folder; a search inside
  files). Folders and Shared leave the tabs: folders are organised from All files ("Organise folders"), and sharing from
  a file. Media sets is under More.

## Possible responses compared (25 Dec 2026, ENG-562)

A scenario's possible responses are its branches, each with Actions staged and simulated before anything is written.
They are now compared side by side, in the Ask thread under the scenario it started and on the scenario's own page,
against the scenario with no response:
- **What it disrupts:** each response's latest opening, counted from the run as stored: reached, fail, delayed,
  constrained, out for a period, longest delay. A response not simulated yet says so, with a Simulate button (charged as
  a re-run, as opening a branch is). Where the dependency graph has changed since a run, it says to simulate again.
- **What it does to your metrics:** the organisation's metrics (D423) about a type the responses change. Each is worked
  out again with the response's staged Actions laid over the records they change, as the person may see them. The
  simulation service prices it (`GET /v1/simulation/scenarios/:scenarioId/responses`) from two things: the metric now,
  with how many values it measured (measureMetrics now returns `counted`), and the changed records as they stand.
  Each metric shows its value with the response, the change, and better or worse by the direction the metric says is
  better.
- **Not priced, and why**, rather than guessed:
  - a custom Action (what it writes is known only when it runs);
  - a metric the person may not work out whole;
  - a total in more than one currency;
  - a lowest or highest value held by a record the response changes, where nothing after reaches it;
  - more than 5,000 changed records of one type.
- **No metric yet:** with no metric about what the responses change, it says so and links to defining one. It never
  makes up a price.

Tested by the server tests and a browser test:
- **`simulationResponsePrice.test.ts`:** every measure, and each reason a metric is not priced.
- **`simulationBranches.test.ts`:** three responses to one scenario on the contacts, priced against four live metrics,
  and disruption read from an opening. Another member is refused.
- **Browser, `tests/scenarios.test.ts`:** the comparison on the scenario page, and a response simulated from it.

## From connecting a system to Silo understanding it, in one flow (25 Dec 2026, ENG-751)

Tommy: "keep it as one consistent flow through setup to connecting a system automatically applying chaos with no
additional setup needed for it". Before, a system went live after three separate clicks (run its tests, confirm it,
activate it), then waited for a fourth ("Make its object types"), and Home listed "Model your organisation" as a step of
its own; only then did C.H.A.O.S find and test its links.

- **One action from credentials to live.** On a connection being set up, saving its credentials ("Save and connect"),
  or a sign-in just made ("Test and connect it"), runs its tests with the choice to connect it
  (`startConformanceRun` `thenConnect`). When they pass, conformance confirms and activates it as the person who asked,
  each move as they would make it and refused where they may not (`conformance.connect_failed` in the log, and the
  steps keep the button for someone who may). The steps say "Once they pass, Silo connects it" while they run, then
  "Confirming and making it live". "Only run the tests" stays for a person who wants the tests alone.
- **Modelled the moment it goes live.** However it is activated, the registry starts making its object types as the
  person who activated it (`startDeriveAndApply`, now also callable by connect-registry). Where they may not change
  the model, a draft goes to review as governance already requires, or the step says who makes them; it is never a
  reason the connection does not go live.
- **C.H.A.O.S with no setup of its own.** Making the types finds the links from the values and tests each against the
  data in the background (as before); a standing answer (D-53) settles a question as it arises.
- **One progress list on the live connection's page**, "From connected to understood": Connected; Modelled (its types,
  each a link; "Modelling it" while the job runs; the draft waiting for review; or one button, "Model it now", only
  where Silo could not start it); Linked to your other systems (found, proven against the data, being tested, waiting
  on a question, too uncertain to test, set aside; it reads itself again while links are being tested); Ready to ask
  about. The questions and "What Silo understands" follow it as before.
- **Home:** "Connect a system" is done once a system is connected and modelled; there is no separate step to model the
  organisation, and until it is modelled the step says Silo is doing it.
- **Tested:** `app/web/tests/connectFlow.test.ts` connects a service desk in a browser with its token and "Save and
  connect" alone, and sees it tested, live, modelled and its link to the people system proven; `connect.test.ts` updated.
