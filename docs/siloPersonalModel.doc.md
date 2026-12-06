# Each person's own model

On 4 December 2026 Tommy asked for an organisation-wide ontology with each person having their own as well, "so the
app kind of adapts to whose using it and how they are using it".

This document is the programme's record. It follows the background work programme (docs/siloBackgroundWork.doc.md).

## Where it starts

- **The organisation's model is one per organisation.** The database allows one main version per organisation
  (`ontology_branches_one_main`). It changes only through a proposal: a branch, a proposal, approval by someone who is
  not its author, and a merge into a new main version.
- **Access is already per person.** Markings and clearances on types, properties and connections hide what a person is
  not cleared for. Permissions decide who may read, propose, approve and act.
- **Personal layers exist, but they do not change the vocabulary or adapt anything:**
  - working branches, which are drafts of the organisation's model;
  - saved object sets, private or shared;
  - Lenses, a private layer of working sets and decisions on findings;
  - Ask threads, saved answers, the dashboard and checks.

## Decided (4 December 2026)

**What a person may add to their own model:**
- their own names for types, properties and links ("vendors" for suppliers);
- their own calculated properties and metrics ("days late");
- saved sets used as types ("my key suppliers");
- their own data: types from files or systems they connect themselves.

**What their own model is:**
- It is built on the organisation's model, and Ask, Explore and Home use it for that person.
- It can be shared with others, or proposed into the organisation's model through the usual proposal.
- It never widens access. A calculated property carries the markings of what it is calculated from, and a person's own
  data is held under the organisation's residency, markings and plan limits.

**Silo learns from how each person works:**
- what it watches: which types, properties, questions and pages they use;
- what it adapts: what comes first on Home, the order of Explore's list, Ask's suggestions, the default columns, and
  which findings rank first;
- it is on by default, every adaptation says why, and each person can reset it or switch it off;
- only counts and references are kept, never values;
- it changes what comes first, never what anyone may see.

**Administrators can read anyone's own model and how they use Silo.**
- Each person is told so in Silo.
- Every time an administrator reads it, the audit log records it.
- The company's privacy notice to staff needs to say so. This is employee monitoring under UK GDPR, and needs a
  stated purpose and a legitimate interests assessment. That is for the company and its counsel, not the product.

## Design (4 December 2026)

Figures marked *(chosen)* are Claude's defaults, open to change.

### A layer over the organisation's model, not a branch

A person's own model is stored as their own rows laid over the organisation's model, not as a branch of it.

- A branch is a draft of the organisation's model: frozen per version, merged by proposal. A person's layer has to
  follow main as main changes, without anyone rebasing it, and a branch per person would make a new version of the whole
  model for every rename.
- Each of a person's elements names the organisation's elements by identity (the id that stays the same across
  versions), so it follows renames and new versions. When the organisation retires something a person's element rests
  on, the element is kept and marked "no longer in the organisation's model". Ask, Explore and Home leave it out and say
  why.
- Tables, all owned by a membership:
  - `ontology.personal_names`: a person's name for a type, property, link, metric or set. A person can't give two
    things the same name.
  - `ontology.personal_metrics`: a metric defined as the organisation's are (D423), over one type.
  - `ontology.personal_properties`: a calculated property: a CEL expression over one type's properties, run like the
    organisation's computed properties.
  - `ontology.object_sets` (exists): private to their owner already. A set marked as part of the person's model is a
    kind of thing in it.
  - `ontology.personal_sources`: a person's own data: the file or connection, and the types it made.
  - `ontology.personal_model_revisions`: one counter per person, raised by every change. Compiled plans, saved views
    and dashboards bind to the organisation's version and the person's revision, so a rerun means what it meant.
- Learning: `workspace.usage_counts`: membership, what was used (type, property, metric, set, page, question shape),
  its reference, the day and a count. No value, no question text, no filter value. Kept 180 days *(chosen)*.
  `workspace.workspace_preferences` gains whether learning is on and when it was last reset.

### How a person's layer reaches Ask, Explore and Home

- Reader access (planner/access.service.ts) is built as now, from main's head under the reader's markings, and then
  their layer is laid over it:
  - their names come first. The model is told "they call suppliers vendors", and the organisation's names stay as
    aliases;
  - their metrics are listed with the organisation's;
  - their calculated properties are added to their types as computed properties, so the planner and executor run them
    as they run the organisation's;
  - their sets are listed as kinds of thing over their base type. A set whose condition is plain filters (equals, a
    range, one of, all of these) folds into a question as that type with those filters. Any other set is answered
    through its members, run as a saved set is run, within the same bounds as an analysis step.
- Names never collide in what the model is told: a person's element named like an organisation's is told under a
  suffixed name and mapped back.
- Their own words win in their own questions, and the answer says which thing it used ("Vendors: your name for
  Suppliers"). The same words from a colleague mean the organisation's thing.
- Manifests stay cached per version. A person's layer is cached per person and revision.

### It never widens access

- A calculated property or metric carries the markings of every property it reads. A person who can't read an input
  can't make or use it, and someone it is shared with sees it only if they may read its inputs.
- A set shows its viewer only the objects they may see.
- A person's own data is held under the organisation's residency and plan limits (it counts towards the
  organisation's), and under a personal marking that only its owner holds until they share it.

### Their own data

- Files: a spreadsheet or document added to their own model becomes types through D400's kept tables, in their model
  only.
- Systems: a person may connect a system for themselves only if an administrator allows that provider for personal use
  (Manage Silo). Only files are allowed by default *(chosen)*. They sign in with their own credentials, which are held as
  any connection's are.
- Administrators see which sources a person has, how large they are and when they last synced, but not their rows unless
  the person shares them *(chosen: least exposure; change it if the company wants rows visible too)*.

### Learning from use

- What is counted: opening a type, an object, a set or a page; showing or sorting by a property; reading a metric; and
  the shape of each question (the types and measures it used, never its words).
- What adapts, each with a reason it shows: Home's order ("first because you open Suppliers most"), Explore's list,
  Ask's suggestions, a type's default columns, and findings (those on the types and measures they use rank first).
- Recent use counts most: a 30-day half-life *(chosen)*, so the adaptation follows a change of job.
- On the "Your model" page a person can switch learning off, or reset it, which deletes their counts.
- It changes the order of things and never hides anything: everything stays where it was, a scroll further down.

### Sharing and proposing

- Any element can be shared with people or groups, as sets are now. Someone it is shared with can use it, or copy it
  into their own model and change the copy.
- "Propose to the organisation" opens a working branch with the element made an organisation element and starts the
  usual proposal, which someone other than its author approves. Once it is merged, the person's element gives way to the
  organisation's, and the person keeps their own name for it.

### Lenses fold in

- A Lens's working sets become sets in the person's model, and its decisions on findings become theirs. The word Lens
  leaves the interface, and existing Lenses are carried over the first time they are read.

### Administrators

- A new permission, `member.model_read` (authorising, scopeable), held by the Administrator role, lets an admin read
  the model, sources and usage counts of anyone in their part of the organisation.
- Every read is recorded in the audit log (`personal_model_read`), and on their "Your model" page a person sees who
  looked and when.
- "Your model" says plainly that administrators can see it and that every look is recorded.

### Where people meet it

- "Your model", from the person's menu: their names, measures, sets and sources, what Silo has learned (with reset and
  off), and who has looked.
- Wherever a type, property or metric is shown: "Call it something else", "Make a measure" from a column, "Save as a
  set". Each says it is for this person alone until they share it.
- Ask: "remember that I call these vendors" in a thread makes a name once the person confirms it.

### Stages

1. **Names** for types and properties, the "Your model" page, and the administrator's audited read with the notice.
   Admin reads come first so the page can say they exist from the start.
2. **Measures**: calculated properties and metrics, names for links and metrics, and revision binding (names alone
   never change what a plan means, since plans name API names).
3. **Sets** in the model; Lenses fold in.
4. **Learning** from use.
5. **Their own data**: files first, then systems allowed for personal use.
6. **Sharing and proposing**.

Each stage is built and tested whole (database, server, web, browser) before the next.

## Done

### 1. Names (4 December 2026)

- **Tables:** `ontology.personal_names` (a person's name for a type, with what they call more than one, or for a
  property of a type) and `ontology.personal_model_reads` (each administrator's read). Described in
  docs/siloDatabaseDesign.doc.md.
- **Served by compile**, not the ontology service: compile works out the reader's access, so it can refuse a name for
  anything outside it without another service call, and it already builds every vocabulary. Routes: `readMyModel`,
  `setMyName`, `removeMyName` (a person's own records only) and `readMemberModel` (decided by compile through policy).
- **Where names show:** the reader's vocabulary carries their name as `displayName` and `pluralName`, and the
  organisation's as `organisationName` and `organisationPluralName`. Every page that reads the vocabulary shows their
  names; the organisation-model pages (metrics, terminology) show the organisation's. Suggested questions use their
  names.
- **Ask:** the model is told "The asker calls these "Vendors" (one: "Vendor")" for a type, and a property's name is
  given as an alias. Another person's names are never told.
- **Never wider:** a name is refused for a type or property the person cannot see (`compile.element_unknown`), for a
  second thing of one kind (`compile.name_taken`), and where it is already the name (`compile.name_unchanged`). A name
  changes no access: a masked property stays masked.
- **Administrators:** the new permission `member.model_read` (authorising, scopeable; Admin and Super admin) is decided
  over the person read. `authorise` takes `overMembershipId`: allowed organisation-wide, or on a scope the person
  belongs to. Each read is recorded, audited with the person as its subject (`personal_model_read`), and listed on the
  person's page under Who has looked. An administrator's own model is never recorded as read.
- **Web:** "Your model" (/account/model/, from the account menu): the notice that administrators can see it, the
  person's names (change, remove), and who has looked. "Call them something else" on a type in Explore, whose header then
  says "Your name for Suppliers". In People, a member's drawer has "See their own model", read only when asked.
- **Tests:** server query.test (names, refusals, the model's words, administrators' reads, removal), the database
  tests (142 permissions), and a browser test in explorer.test.

### 2. Measures (4 December 2026)

- **Calculations of their own** (`ontology.personal_properties`): a calculated property of one type, chosen from plain
  recipes rather than written as an expression, so anyone can make one: days from one date to another, days since or until
  a date, a number plus, minus, times, divided by or as a percentage of another (or of a number they give), and whether one
  is more or less than another (yes or no). The planner writes the expression from the recipe
  (`services/planner/calculation.service.ts`), and the executor works it out after merge as it does the organisation's
  computed properties. A calculation reads only recorded properties the person sees in full; one that reads something
  they can no longer see is left out, and Your model says why.
- **Plans carry the calculations they use** (`calculate` on the query plan). Compile adds each one a plan refers to
  (Explore's columns, Ask's plans, chains, metrics), so a kept plan, a saved view or a shared answer means what it meant
  after its maker changes or removes the calculation, and it is worked out only for a runner who may see its inputs in
  full (`plan.calculation_input` otherwise). A plan with none is as it was, hash and all.
  - *Changed from the design:* there is no `personal_model_revisions` counter. Binding a plan to a revision would have
    needed every revision kept; carrying the definition in the plan gives the same guarantee with nothing kept, and lets a
    plan shared with a colleague work for them. Metrics were already expanded into a plan's measures when it is made.
- **Metrics of their own** (`ontology.personal_metrics`), defined as the organisation's are (D423) and checked the same way,
  over the type as the person sees it with their own calculations ("the share of deliveries where Days late is over 0").
  Measured for them beside the organisation's (Home's off-target entries, Metrics, `measureOntologyMetrics` marks them
  `yours`), and offered to Ask beside the organisation's. A metric's name may not be one the organisation's metrics use.
- **Names for links and the organisation's metrics:** `personal_names` takes `link_type` (a name read from each end) and
  `metric`. The vocabulary carries their link names with the organisation's beside them; measuring a metric gives their
  name with the organisation's.
- **The model** is told "The asker's own calculation" with what it works out (its numbers as "a number they set", as a
  metric's conditions are told by name, never value), "The asker's own metric", and their names for links and metrics.
- **Web:** Your model lists their calculations and metrics (change, remove) beside their names. Explore has "Add a column
  of your own" on every type; their columns come straight after the title, marked "(yours)" in the column picker. Metrics
  lists their own metrics (marked Yours, changed there) after the organisation's, has "Make one of your own", and "Call it
  something else" on each of the organisation's. An administrator's read in People shows names, calculations and metrics,
  described in the administrator's own view (an input they may not see is not named).
- **Not yet:** an object's own page does not show a person's calculations (its view is read by the executor, which never
  reads a person's layer); a Cron cannot watch a person's own metric.
- **Tests:** server `calculation.test` (recipes, refusals, expressions), query.test (calculations made, refused, carried
  and refused to a runner who may not see their inputs; metrics; link and metric names; what the model is told;
  administrators' reads; removal), and a browser test in explorer.test.

### 3. Sets, and Lenses folded in (4 December 2026)

- **Sets in their model** (`ontology.personal_sets`): a saved set of theirs, or one shared with them, put in their model
  (from Explore's "Save as a set", where "Ask about it by name" is on unless they turn it off; from a set's drawer; or from
  Your model). Ask is told it as the asker's own set on its type, a yes-or-no property ("in_my_key_suppliers"), so "my key
  suppliers" in a question is that type where it is true. Explore offers it as a filter, never as a column.
- **A plan names the set, never its condition** (an `in_set` calculation the plan carries): a set's condition holds
  values ("region is north"), and plans never hold values. The planner reads the set when the plan runs, under the
  runner's access, so a colleague given an answer over a private set is refused it (`plan.set_unavailable`) rather than
  shown it. A set of conditions on one type is worked out as running the set reads it (an empty or undecided value is
  null to its condition); a list of objects by its members. A set over links, a combination of sets, one over an
  interface or one searched by words is opened in Explore, and Your model says so.
  - *Changed from the design:* the design had plain-filter sets fold into a question as filters, and other sets answered
    through their members within an analysis step's bounds. Sets of conditions and lists are both answered in the plan
    itself instead; walked and combined sets are not yet asked about.
- **Lenses fold in.** A person's decisions on findings are their own (`recognition.personal_dispositions`) wherever
  findings are shown to them: Confirm, Defer or Dismiss "for you" on a finding, with Undo; a dismissal hides it from them
  alone, with "Include ones you dismissed" to change their mind; never counted toward a threshold. The first time they
  read findings or open Your model, each Lens of theirs is carried over once (`carried_at`): its decisions (the latest on
  each finding winning, so it never undoes a later one) and its saved sets. Its other lists (findings and objects
  gathered by hand) stay with the Lens and are listed in Your model as kept. A decision still recorded in a Lens (the API
  remains for older clients) is the person's own too.
- **The word Lens has left the interface:** no Lens chip in the header or the status line, no Lenses page (its address
  opens Your model), nothing in the + menu or the tutorials, and the permission group reads "Your own model". The Lens
  API, its shares and its permission stay, for sharing in stage 6.
- **Tests:** recognition.test (a Lens decision is its owner's everywhere and nobody else's; a Lens carried over once, the
  latest decision winning; decisions undone), query.test (a set as a yes-or-no in Ask and Explore, never its condition in
  a plan; refused to a runner who may not use it; a list of objects; a set over links said to be opened instead; taken
  out and kept), and browser tests (explorer.test: Your sets, taken out and added back; the old Lenses address; browser.test:
  no Lens in the header).

### 4. Learning from use (5 December 2026)

- **Counted** (`workspace.usage_counts`): a type opened in Explore, an object opened (counted to its type, never which
  object), a set or a metric opened, a page opened; a property shown, sorted or filtered by; and each question's shape,
  from its plan as compile makes it: the types it reads and the sets of theirs it names (asked). A count per thing, how
  and day: never a value, a question's words or a filter's value. The client sends uses a few at a time (the same use once
  within ten seconds), and the server takes only references (a page by its address, anything else by id); "asked" is
  counted only by compile.
- **Read** as a score in which a use counts half as much every 30 days *(chosen)*, so what comes first follows a change of
  job. Something is learned, and put first, once its score reaches 3 *(chosen: three uses lately, never one stray click)*.
  Counts are kept 180 days; maintenance removes older ones.
- **What comes first, each saying why:**
  - Explore's list of types and saved sets, and its overview table ("The one you use most comes first", and on each
    "First: You open Suppliers often (12 times in the last 30 days)").
  - A type's default columns: those they show, sort and filter by most come straight after the title and their own
    columns, marked "(you use it often)" in the column picker.
  - Ask's suggestions: the types they use most first, saying "First because you often ask about suppliers".
  - Findings: those on the types they use most first, newest first within each, with a line naming those types.
  - Home: a Most used tab in Continue where you left off (types, sets, metrics and pages, each with its reason), chosen
    first once something is learned, unless they chose another tab in that browser.
- **Never hides anything:** every list stays whole; what is learned only moves things up.
- **Your model** has What Silo has learned: everything counted, how it was used in the last 30 days, when last, and what it
  changes; "Learn from how I work" (on by default; off counts nothing and puts nothing first, and keeps what was learned
  until a reset); and Reset, which deletes every count after asking. Switching and resets are audited
  (`personal_learning_switched`, `personal_learning_reset`, with no values). The notice that administrators can see the
  model now says it includes what was learned; an administrator's read in People shows it, named in their own view.
- *Changed from the design:* the ordering is done where each list is shown (the client for Explore, columns, findings and
  Home; compile for Ask's suggestions) from one read of what was learned, rather than by each service. Findings are put
  first within the page read (the latest 200), not across every finding. Metrics are counted when opened, but the Metrics
  page keeps its order.
- **Tests:** query.test (counted by reference, refused otherwise, named in their words, suggestions first with why; a
  question's shape counted as asked; off counts nothing and puts nothing first; an administrator's read; reset deletes
  every count; events), maintenance.test (counts past 180 days removed), and a browser test in explorer.test (a type opened
  and a column sorted counted; the type used most first in Explore, saying why; the column shown early; Home's Most used;
  Your model's table, switched off and on, and reset).

### 5. Their own data: files and systems (5 December 2026)

- **A spreadsheet becomes a kind of thing they alone see.** From Your model ("Add a spreadsheet": what one row is called,
  and a .csv, .tsv, .xlsx or .xls file up to 8 MB), workspace takes the file down the road any file takes into an Import
  Silo, as the person, under the new permission `member.own_data` (held by every role through Member; an administrator
  can take it away). Kept in `workspace.personal_sources`.
  1. A marking of their own for it (`gov.markings.owner_membership_id`, a compartment): held by them alone from the
     moment it is made. No administrator grants, revokes or retires it, and it is not listed with the organisation's
     markings; its owner applies it to their own Silo only (`marking.own_marking` otherwise).
  2. An Import Silo of their own (`siloes.siloes.owner_membership_id`), under the organisation's residency and counted in
     its plan, carrying that marking, so the connection it answers through carries it too. Its upload point, definitions
     and files are used by its owner under `member.own_data` and by nobody else.
  3. The file uploaded, a definition drafted from it (a table never asks a model), published, and the file read with it.
  4. Its kind of thing made as theirs (ontology `derivePersonal`, through `deriveAndApply` with `personal`): never joined
     to a type that exists and never linked to one (that would put the organisation's behind their marking), so no other
     system is read for it; called by their name, applied without review because nobody else can see it.
- **Seen by them alone, a super admin included.** The type is in the organisation's model, but everyone without the
  marking is refused it as they are any marked type. Their vocabulary marks it `ownData` (Explore's header says "Your own
  data, from your spreadsheet Budget line: seen by you alone"), and Ask is told "The asker's own data, from their
  spreadsheet "Budget line"".
- **A newer file** replaces its rows (the upload point keeps only the newest file); the kind of thing stays the same.
- **Removed**, nobody holds its marking any longer, so its kind of thing is seen by nobody at once, its owner included.
  Since 6 December it is deleted too (section 7).
- **Administrators** see in an administrator's read (People) that each source exists, its file, size and when it was
  last read, never its rows; the Silo's files are refused them (`import.not_permitted`).
- **Systems of their own.** A person may already connect a system (connection.create, held through Member), which they
  then own. From Your model ("Make a system yours") a connection they own becomes theirs alone: a marking of their own on
  the connection (policy lets its owner apply it only to a connection of theirs that has fed none of the organisation's
  kinds of thing), and its objects made kinds of thing of theirs as a file's are. Only for a kind of system an
  administrator allows for personal use (Settings, Data, People's own data: `workspace.personal_providers`, by connector,
  under connection.manage; none is allowed until one is), and only while it feeds nothing of the organisation's
  (`listMyOwnableConnections` says why each cannot). Removed, it is seen by nobody, as a file is.
- *Changed from the design:* the design had one personal marking per person; it is one per source, so removing one hides
  that one alone, and stage 6 can share one source without the rest. The design had a person connect a system "for
  themselves"; since anyone may connect one already, a system they own is made theirs instead, so the connection flow is
  the one everyone uses. Documents came on 6 December (section 7).
- **Tests:** ownData.test (server: added by a member, in their words, its rows in their Silo; no administrator lists,
  grants or moves its marking or opens its Silo; the administrator's read; replaced; removed and seen by nobody; a system
  refused until its kind is allowed and while it feeds the organisation's, made theirs, hidden from another super admin,
  removed),
  calculation.test (what the model is told), the database tests (143 permissions), and a browser test (web
  ownData.test: added from Your model, opened in Explore as theirs, removed).

### 6. Sharing and proposing (5 December 2026)

- **Shared with a colleague** (`ontology.personal_shares`), from Your model ("Share" on a calculation, a metric or a source
  of their own data; who has it, and "Stop sharing"):
  - **a calculation or metric** is the colleague's to add to their own model ("Shared with you", "Add to my model"): a
    copy of their own, theirs to change, checked as anything they make is (a calculation reading something they do not
    see in full is refused, and listed with why). A metric brings the calculations it reads, each a copy of theirs (named
    "(copy)" where they already have one of the name), and reads their copies. Stopping a share leaves copies as they are.
  - **a source of their own data** is read by the colleague as it is: its owner shares its marking with them (a clearance
    only its owner gives) and grants its connection to them for reading, as any owner grants a connection of theirs: from
    the part of the organisation it belongs to, to someone in it (`marking.own_share_outside` otherwise). It is in the
    colleague's vocabulary, not marked as theirs. Stopping ends both; removing the source ends every share of it.
- **Proposed to the organisation:** "Propose to the organisation" on a metric of theirs opens a working branch, puts the
  metric on it by the organisation's API names (a metric reading a calculation of their own is refused:
  `compile.propose_calculation_first`), and submits the usual proposal, decided and merged as any is (it needs
  ontology.propose, and the organisation's own rules decide who approves). Until then it stays theirs, marked Proposed.
  Once main has it, theirs gives way at once (their layer leaves it out) and is removed when they next read their model,
  their name kept as their name for the organisation's metric where it differs.
- *Changed from the design:* a shared calculation or metric is copied rather than used in place, so a colleague's answers
  never change when its maker changes theirs, and nothing of one person's layer is read for another. Sharing with teams,
  and proposing calculations, names, sets and sources, came on 6 December (section 7).
- **Tests:** query.test (a calculation shared, refused to a colleague who may not see what it reads, copied, the share
  stopped and the copy kept; a metric shared with the calculation it reads, renamed where taken; a metric proposed,
  approved and merged, giving way), ownData.test (a source shared with a colleague in its part of the organisation, read
  by them, refused to someone outside it, unshared), and a browser test in explorer.test (share and stop from Your model,
  add what a colleague shared, propose a metric).


### 7. What was left (6 December 2026)

- **Removing deletes.** Removing a source of their own data ends its marking (seen by nobody at once), retires its kinds of
  thing from the organisation's model at once (ontology `retireOwnTypes`, as them under member.own_data: nobody else
  could use them, so there is no notice period), and deletes what is kept of it. A spreadsheet's or document's Silo is
  purged as them, with no approval chain: its owner decides, since nobody else may see what it holds (an administrator
  holding silo.purge may still purge it). The purge leaves its receipt of counts as any does. A system of theirs is revoked
  as its owner may revoke any connection of theirs, its sign-in erased (its rows were always read from the system).
- **Sharing with a team or the whole organisation.** The share dialog views and workbooks use, so a calculation, metric or
  source goes to a colleague, a team (everyone in it and in the teams within it) or everyone. What may be shared with whom
  is the organisation's view sharing policy (by default people alone; scope_only and open allow teams; everyone needs
  org-wide sharing allowed), checked when shared and whenever read: a share a stricter policy forbids gives nothing and is
  listed to its maker as forbidden. A source shared with a team is held by the team as one (`gov.clearances.scope_id`, for
  a person's own marking only), with its connection granted to the team, so whoever joins later reads it too, within the
  part of the organisation it belongs to. Shared with you says how each reached you.
  - *Changed:* the stage 6 person-to-person shares now follow the sharing policy too, as views always have.
- **Documents.** A PDF, text or a scan (PNG, JPEG) may be their own data, read by Silo's AI only where they tick "Silo's
  AI may read it" (the Add dialog says what that means: a model that keeps nothing, never logged, charged to the
  organisation's tokens). It is stored, then read in the background as them (a job): their own Silo's carve-out
  acknowledged by them, its fields drafted by the model and published, the file read with them, and its kinds of thing
  made theirs; Your model shows "Silo's AI is reading it" until then. A newer version of a document is a document, read
  for the same fields. Word files are not read (Import reads none yet), nor is a document whose type the cell's model
  cannot read (it fails, saying so).
- **Proposing a calculation, a name or a set** goes by the usual proposal, as them (ontology `proposeOwnElement`, under
  ontology.propose and the organisation's rules):
  - a calculation becomes a computed property of its type, its expression written by Silo from the recipe (so it is
    published as a computed-property function under ontology.propose, not function.author). Once merged, theirs is left
    out at once and removed as they next read their model; their metrics read the organisation's property, and their
    name for it stays where it differs.
  - their name for a kind of thing, a property or a metric becomes the organisation's name for it; once main uses it,
    theirs goes. A link's names, read from each end, likewise (section 8).
  - a set of conditions on one type becomes a yes-or-no computed property of the type; once merged the set leaves their
    model (the saved set stays). A list of things is not a rule the organisation keeps: it is shared instead.
- **Giving a source to the organisation.** Their marking comes off it, and off what inherited it, by a declassification
  its owner asks for (policy `requestOwnDeclassification`) and someone they shared it with approves, in Approvals as any
  declassification is; never they. With nobody else holding it, it is refused, saying to share it first. Once carried out,
  a Silo of theirs is released to the organisation (`siloes.siloes.owner_membership_id` may only ever be cleared) and the
  source is listed as given; until then it stays theirs ("Being given"), and a declined or expired request may be asked
  again. It is then read by whoever may read the store or system it is in, under the organisation's ordinary grants.
- **Not yet** (built the same day, section 8): an object's own page did not show a person's calculations; a Cron could not
  watch a person's own metric; walked and combined sets were opened rather than asked about; findings were put first within
  the latest 200 read; a link's names were not proposed; Word documents were not read.
- **Tests:** ownData.test (server, 7: removal purges, retires and revokes; a team holds a source's marking, joiners
  included, and a team clearance is refused for any other marking; a document read in the background; given to the
  organisation, never by its owner's approval), query.test (98: a team's and everyone's shares under the sharing policy;
  a calculation, a name and a set proposed, merged and given way, the calculation worked out by the organisation for a
  colleague), the browser tests (explorer.test: share dialog with a team refused by the policy, a calculation proposed;
  web ownData.test: a document added with consent and read, giving refused with nobody to decide), and the Silo, policy,
  governance, declassification, approval, ontology and database suites.

### 8. The last of it (6 December 2026)

- **A link's names** are proposed as their other names are: the link put on a branch as it is, its routes and properties
  kept, with their name read from each end.
- **Findings** on the types a person uses most come first across every finding: the list is ordered by those types in the
  database (`firstTypeIds`, the types their model has learned, in order), newest first within each, rather than only
  within the newest 200 read.
- **An object's own page** shows the reader's own calculations and sets of its type, worked out for that object, straight
  after its primary property and marked "yours". The gateway's object view goes through compile (`readMyObjectView`),
  which adds them as a plan carries them; the executor (which still never reads a person's model) works out those the
  reader may (seeing what each reads in full) and leaves the rest out, the page still shown.
- **A Cron may watch its owner's own metric.** A Cron runs as its own principal, so it carries the metric as it was when
  set (its definition and the calculations it reads; compile `carryMyMetric`), kept with its runs and never shown in the
  Cron's view (`{ metricId, yours: true }`). Each run measures it as the Cron (`measureMetrics` with `carried`), so it
  means what it meant whatever the owner changes or removes later. Metrics offers "Tell me when it goes off target" on
  their own metrics too.
- **Sets walked over links, combined from sets, or found by a system's search** are asked about. Such a set is a yes-or-no
  of the kind of thing its members are (worked out from its links' ends, or its first set's, when it is put in their
  model). A plan naming it carries the set, never its members: the executor works them out as the plan runs, as the runner,
  in its own process (`walkSet`), and answers it as a list of them; refused (`plan.set_too_large`) past 10,000 members, or
  where its members are of more than one kind. A set over an interface is still opened in Explore. Such a set is shared,
  never proposed as a property.
- **Word documents** are read by Import (for anyone, not only as a person's own data): a .docx is a document, and Silo's
  AI, which reads no Word file, is given its text (paragraphs, and table rows' cells in order), refused before anything is
  charged where nothing can be read. The carve-out names Word documents.
- **Tests:** query.test (99: a link's names proposed and merged; a walked set's members as the question ran, as a filter
  and a column; the object page with the reader's calculation worked out, and none from the executor's own read),
  recognition.test (19: findings ordered by the types given, across every finding), cronMetrics.test (3: their own metric
  watched, still after they removed it), siloes.test (35: a Word document drafted from, its text given to the model), the
  browser tests (explorer.test and objects.test: the object page marking theirs; ownData.test), and the executor, planner,
  ontology, Cron and unit suites.
