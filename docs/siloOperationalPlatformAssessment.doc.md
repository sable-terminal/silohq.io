# Can Silo build and run business software within itself?

An architectural reassessment, 15 December 2026, made from the code on main (0b07487d). It answers Tommy's question of the
same day: can Silo generate, deploy and run its own functionality (persistent executable functions, custom data models,
operational applications, multi-step processes, analytical models and scheduled workloads that work on their own after
deployment), and where it cannot, what is the least general-purpose infrastructure that would let it?

It replaces my earlier answer, which counted missing features ("no forecasting engine"). Judged against the intended
architecture, several of those are not missing: they can be generated today. The real gaps are fewer, and they are
primitives.

## The building blocks generated work runs on

What Silo already has for running code and keeping its results, read from the code:

| Primitive | What it does | Where |
|---|---|---|
| Sandboxed code | TypeScript (QuickJS) or Python 3.12 (WASI), compiled to WebAssembly. JSON in, JSON out. No file, network or host access. Deterministic (fixed clock, seeded random). 256 MB and 10 s by default; Python's standard library only, no packages | utils/sandbox.util.ts (D323) |
| Code functions | Code kept in the organisation model, versioned and tested against cases (function evals). Used as computed properties, validations, rankings and the values an Action writes | ontology functions (D392), function_versions, functionEvals |
| Pipelines | Object sets read as a person, then 17 kinds of step: filter, compute, join, aggregate, window, as-of join, traverse, `optimise` (integer programming with HiGHS), `code` (the sandbox) and `extract` (AI), among others | workspace/pipelineEngine.service.ts |
| Tables Silo keeps | A pipeline's output written on a schedule into an Import Silo, read into a new object type, so Ask, apps, Crons and metrics use it like any other data | makePipelineTable (D385) |
| Schedules that run on their own | A scheduled pipeline runs as its own automation account, bounded by its owner at every run. It tells the owner when it fails and pauses after repeated failures | pipeline schedules (D241) |
| Crons | Watch a result, value, finding, prediction, series or metric (or a combination), then notify, report, escalate or propose or carry out an Action. Run as their owner, without anyone present | scheduler, automation.* |
| Actions | Governed writes to connected systems: preview, approval routing, a trial on a sample first, read-back, receipts, revert. Also notifications and webhooks | actions, approvals, revert |
| Apps | Data, not code: pages of widgets from a closed catalogue (tables, Action forms and buttons, approval inbox, scenario control, filters, charts, maps, timeline). Versions, branches, releases, publication. Run under each viewer's permissions | contracts/studio/definition.contract.ts |
| Custom pieces | Sandboxed code inside an app. Returns HTML and CSS, shown where no script runs: it reads and draws; it never writes or responds to clicks | studio/pieces.service.ts |
| Machine learning models | Ridge regression and logistic classification, versioned, with drift. Predictions are made when read, never stored; a Cron can watch them | workspace/mlEngine.service.ts |
| The AI FDE | Turns a described use case into proposed pieces, each accepted by a person: pipelines, apps, Action types, Crons, and the object types and links it needs | fde-orchestrator (D325, ENG-608) |

Generated work is data (a pipeline document, an app definition, code text) run by Silo's engine, so it keeps running when
the AI model is unavailable. Only steps that are AI by nature (`extract`, AI functions, Ask) need a model.

## 1. Missing foundational infrastructure primitives

Five things no amount of generation can work around, each stated as the least general mechanism that closes it.

**1a. Records Silo holds itself, written through the same governance.** Every write today goes to a connected system;
an Import Silo's rows are rewritten by their pipeline, and nothing else may change them. So an application cannot keep
data no connected system holds: a production schedule, a budget, an allocation decision, a process's state, a note
against a record. *Minimum:* a store Silo provides for each organisation that the Action machinery writes to unchanged,
best made as a built-in connection, so that preview, approval, receipts, revert, markings, audit and history all apply as
they do to any system. It is kept where the organisation's data is kept (Silo's storage, or on site for a sovereign
cell, as D326 already does for Siloes). Its types are made the way any type is (proposed, reviewed, versioned).

**1b. A durable process runtime.** Nothing holds one procurement process's state across eight steps and several weeks.
Crons are stateless between runs (automation_run_state keeps only the previous result); approval chains wait for one
decision; nothing ties the shortage that was detected to the order that was approved and the delivery that was checked.
*Minimum:* process definitions as versioned data whose steps call primitives Silo already has: run a pipeline or a
function, propose an Action and wait for its decision and receipt, wait for a condition (a Cron's), wait until a time or
a timeout, ask a person, branch on CEL, notify. Each run's state is kept (in 1a's store), survives restarts, and shows
where it is, what it waits on and every step taken. It runs as its own automation account bounded by its owner, as
scheduled pipelines already do. It is an interpreter over existing contracts, not a BPM suite.

**1c. Events between generated things.** Work runs on a schedule or when it is read. There is no general "when this
happens, run that": an Action carried out, a pipeline finished, a record created, an approval decided, a finding
raised. The events exist (change streams, the outbox, Action event subscriptions for webhooks and notifications), but
they reach people and outside systems; none can start one of Silo's own runners. *Minimum:* let Silo's own runners (processes, pipelines, Crons) subscribe
to the same events. 1b needs this for its waits.

**1d. Interactive generated components.** An app's widgets come from a closed catalogue, and a custom piece draws static
HTML. A planner who drags work between machines, or a board someone works from all day, cannot be generated.
*Minimum:* a sandboxed component runtime (a frame with no access to the page, its own content policy) and a typed bridge
that lets it read the app's variables and data as the viewer, and ask for Actions, never write directly. It must be one
general runtime, not a Gantt or a board widget.

**1e. One lifecycle for everything generated.** Connectors have the full set: immutable versions, conformance tests,
weekly health checks and a repair the AI proposes and tests before a person approves it. Other generated things have
parts of it:
- code functions have versions and test cases;
- apps have versions and releases;
- pipelines are one editable document with no history (a lock_version only), and nothing tests them;
- no generated thing other than a connector is repaired when its inputs change.
*Minimum:* give pipelines, functions, apps, Crons and processes what connectors already have: versions, tests, run
health in one place, and a proposed, tested repair. That generalises connector-maintenance rather than adding to it.

A limit rather than a gap: the sandbox is standard library only, with 10 s and 64 MB of input by default. Forecasting
and costing in plain Python fit; numerical work on large tables does not. A vetted set of numerical packages built for
WebAssembly, and longer limits for scheduled (non-interactive) runs, would be enough.

## 2. Capabilities that can already be generated with existing infrastructure

Each of these needs no new engine. The path exists end to end, made by a person in Studio today:

- **Forecasting, costing and any analytical model:** a pipeline with a `code` step (for example Holt–Winters in Python),
  made a table (D385), run on a schedule, its forecasts an object type that apps show, Crons watch and Ask answers from.
- **Optimisation:** the `optimise` step (HiGHS) chooses quantities, allocations or schedules under constraints, the
  same way, its plan a table.
- **Costed scenario options:** a pipeline computes each option's cost and disruption (code or optimise), and an app
  compares them. A chosen option becomes proposals through Actions, or bulk loads for many records.
- **Business logic:** code functions as computed properties, validations, rankings and the values an Action writes,
  versioned and tested against cases.
- **Monitoring against objectives:** metrics with targets, Crons on metrics, series and predictions, the scan.
- **Predictions:** a model trained in Studio, watched by a Cron.

Limits of this category as it stands: tables need Siloes switched on (an organisation that keeps nothing in Silo cannot
persist generated results, by design); generated results are recomputed, not edited (that needs 1a); and a pipeline
cannot call a model to predict (predictions are made only when read).

## 3. Possible in principle, but not supported by the AI FDE's generation and deployment

The AI FDE can draft most of category 2 but does not deploy it to run on its own:

- **Pipelines are saved, not deployed.** Its drafts may use every step, `code` and `optimise` included, but an accepted
  pipeline is saved under the person who accepted it, with no schedule and no table (fde-orchestrator/apply.service.ts,
  use_case_pipeline). Its results are not kept, and it does not run by itself. The path exists (makePipelineTable, the
  scheduled automation account); the AI FDE does not take it.
- **Apps are one template.** A use case gets a monitor or inbox app over one type (fde-orchestrator/roles.service.ts),
  not the full apps Studio's own drafter makes from a sentence.
- **Crons only tell people.** It proposes notify Crons only; never report, escalate or a proposed Action.
- **Not generated at all:** code functions, ML models, metrics, notebooks and workbooks.
- **Nothing is watched after hand-over.** Unlike connectors, what a use case built is not checked or repaired when its
  inputs change.
- **Composition is implicit.** One use case uses another's work only through the organisation model (a table it made is
  a type the next can read), not by reference; nothing says which use cases a piece serves.

All of these are wiring to primitives that exist (or, for watching after hand-over, to 1e), not new infrastructure.

## 4. Capabilities that exist but need testing and validation

These are built and walked on synthetic test companies, never on a customer's estate or at volume:

- the living model: connectors built from documentation, derivation, links found from values, change streams,
  Capture history, metrics, each person's own model;
- continuous monitoring with nobody signed in: the scan, metrics against targets, Crons, scheduled pipelines;
- deterministic analysis: the query engine, analysis chains, as-of history, the optimiser;
- execution and verification: approvals, the trial on a sample, read-back, receipts, revert, the audit log;
- simulation over confirmed dependencies, Monte Carlo runs, branches turned into real proposals;
- apps drafted from a sentence, released and used under each viewer's permissions;
- working without the AI model.

Not tested anywhere: load and long running, a cell restarting part-way through scheduled work, many people at once.

## Composition, reuse, versioning, monitoring, repair

| | Today | Missing |
|---|---|---|
| Compose | Through the organisation model: a pipeline's table is a type; functions are properties; Action types are used by apps, Crons and scenarios. Lineage records what depends on what, and a model change says what it affects | No explicit references between generated pieces; no events between them (1c) |
| Reuse | Pieces are standalone and used anywhere; apps export and import as packages | Use cases do not share or reuse pieces knowingly |
| Version | Model, functions, Action types, apps, connectors, skills and ML models | Pipelines and Crons (1e) |
| Monitor | Pipeline and Cron runs, failures told, pauses after repeats; connector health | One health view of everything generated (1e) |
| Repair | Connectors only (proposed, tested, approved) | Everything else (1e) |
| Integrate | Write-back to every connected system; webhooks out | Records of Silo's own (1a); processes across them (1b) |

## The three layers, as the code stands

Tommy's principle: we engineer the core infrastructure; the AI FDE designs, generates, tests, deploys and maintains
capabilities on it; business capabilities (forecasting, scheduling, supplier management, procurement workflows, custom
apps) are generated, not built by us.

| Core infrastructure (we build) | Today |
|---|---|
| Code execution runtime | Built: the sandbox. Limit: standard library only, short runs |
| Persistent storage | Half: results a pipeline recomputes are kept (D385); records people and processes write are not (1a) |
| Organisation model | Built |
| Scheduling and triggers | Scheduling built (Crons, pipeline schedules); triggers between generated things missing (1c) |
| State management | Missing for anything longer than one run (1b) |
| Application runtime | Built for a closed catalogue of widgets; cannot host a generated interactive component (1d) |
| Actions and write-back | Built, to connected systems; not to records Silo holds (1a) |
| Permissions and audit | Built: generated work runs as an automation account bounded by its owner, every run recorded |
| Deployment and versioning | Partly: apps, functions, Action types, connectors, models versioned; pipelines and Crons not (1e) |
| Monitoring and recovery | Partly: runs recorded, failures told, retried by the next sweep, paused after repeats; repair for connectors only (1e) |

The middle layer, the AI FDE, is where category 3 lies: it designs and generates, and a person accepts, but it does not
deploy what it generates to run on its own, test it, or maintain it.

## The test, applied to each capability

Tommy's seven questions, answered from the code for each business capability, as a person could build it in Studio
today. **Yes** means the path exists and runs without anyone prompting an AI; **FDE** notes whether the AI FDE builds
it that way (category 3).

| Capability | Logic | Persist | In an app | On its own | With others | Permissions, recovery, audit | Without an LLM | FDE |
|---|---|---|---|---|---|---|---|---|
| Demand forecasting | Yes: code step (Python, e.g. Holt–Winters) | Yes: a table (D385) | Yes | Yes: scheduled | Yes: its table is a type | Yes | Yes | Drafts it; does not schedule it or keep its table |
| Inventory optimisation, capacity allocation | Yes: optimise step (HiGHS) | Yes: a table | Yes | Yes | Yes | Yes | Yes | As above |
| Costed scenario comparison | Yes: code or optimise | Yes: a table | Yes: a comparison | Yes | Choosing one becomes Actions | Yes | Yes | As above |
| Risk modelling | Yes: code, models, scan detectors | Yes | Yes | Yes | Yes | Yes | Yes | As above; models not generated |
| Outcome measurement | Yes: a metric and its baseline | **No:** nothing keeps "this action, its baseline, its verdict" (1a) | Yes | Partly: a Cron cannot be set off by a receipt (1c) | **No:** nothing links an action to its measurement (1b) | Yes | Yes | Not generated |
| Supplier management | Yes | Data in systems: yes. Notes, scores and decisions of Silo's own: **no** (1a) | Yes | Yes: scan and Crons | Yes | Yes | Yes | Template app only |
| Procurement workflow | Yes per step | **No:** a run's state (1a, 1b) | Yes | **No:** no step waits for another (1b, 1c) | **No** (1b) | Per step yes; as one process no | Yes | Not generated |
| Financial planning | Yes | Actuals: yes. A plan or budget people edit: **no** (1a); workbooks hold typed cells, not records | Yes | Yes | Partly | Yes | Yes | Not generated |
| Production scheduling | Yes: optimise | The schedule a planner changes: **no** (1a) | Tables and forms: yes. A board or Gantt to drag on: **no** (1d) | Recompute: scheduled yes, on an event no (1c) | Yes | Yes | Yes | Not generated |
| Custom operational apps | Yes | Their own data: **no** (1a) | Catalogue widgets yes; generated interactive ones no (1d) | Yes | Yes | Yes | Yes | Template app; Studio drafts richer ones from a sentence |

Every **no** traces to one of 1a to 1d; none to a missing business engine. Forecasting, optimisation, costing and risk
models pass the test today, by hand, and fail only at the AI FDE's deployment.

## The worked example

*"Build me a production planning system that forecasts demand, allocates manufacturing capacity and automatically
reschedules production when suppliers are late."*

| Step | Can Silo do it today? |
|---|---|
| Forecast demand from order history | Yes: a pipeline with a Python step, kept as a table and run each night. The AI FDE drafts it but leaves it unscheduled and unkept |
| Allocate capacity to the forecast | Yes: the optimise step over machines, hours and the forecast, its plan a table |
| Show the plan to planners | Yes: an app with the plan, machines and orders, and forms for the Actions planners take |
| Notice a supplier running late | Yes: the scan's late-against-plan finding, or a Cron on a delivery's dates |
| Reschedule when that happens | **No:** a finding cannot set the allocation off again (1c); it waits for the next scheduled run |
| Keep the revised schedule | Where the ERP holds production orders: yes, written back through an Action whose dates a code function works out. Where the schedule is Silo's own: **no** (1a) |
| Carry the change through (propose, approve, write, confirm) as one process | Each step yes; as one run that waits and resumes: **no** (1b) |
| Let a planner drag work between machines | **No** (1d) |
| Keep running without anyone asking the AI | Yes, for everything above that exists |

## The two-primitive hypothesis

Tommy's reading of my first answer: of its gaps, perhaps only two are infrastructure, a store for new business data and
process primitives (persistent state, triggers, dependencies, retries, approvals, recovery); the rest the AI FDE should
generate. Measured with the test above, that is right for forecasting, costed scenarios and outcome measurement: each
is generated once the AI FDE deploys what it already drafts. It holds for the process engine too: processes are
generated, and only their runtime is built (1b and 1c together are Tommy's process primitives).

Two more fall under the same principle, though:

- **Generated interface components.** Tommy's own row says the application runtime should support them. It does not:
  a custom piece draws static HTML and responds to nothing. Gantt charts, calendars and boards are generated, but
  something interactive must be able to run safely inside an app (1d). That is runtime, not a widget.
- **Monitoring, recovery and versioning of what is generated.** Already in Tommy's core layer. For anything but
  connectors, it is partial (1e), and the AI FDE cannot "maintain capabilities" without it.

So: two primitives missing outright (storage, 1a; process state with triggers, 1b and 1c), two core layers incomplete
(application runtime, 1d; deployment and recovery, 1e), and the AI FDE's deployment to finish. No forecasting,
optimisation, scenario or outcome engine is needed. One caveat on native algorithms: the sandbox runs Python's standard
library only, in WebAssembly, with short limits. Heavier numerical work may need numerical packages built for it and
longer limits for scheduled runs; that widens the runtime and adds no engine.

## Answer

Silo can already generate persistent executable functions, analytical and optimisation models, and scheduled
workloads that run on their own, and operational applications within a fixed catalogue. It cannot yet hold
records of its own, run a multi-step process over days, let generated things trigger one another, run generated
interactive components, or keep everything it generates versioned, tested and repaired. Those (1a to 1e) are the
infrastructure. The AI FDE's deployment (category 3) is wiring. The rest (category 4) is proving.

Suggested order, each enabling the next:
1. 1a, records of its own.
2. 1c, events, and 1b, processes, on top of it.
3. Category 3: the AI FDE deploying what it builds (scheduled, kept, tested) onto 1a to 1c, and generating functions,
   models, metrics and processes.
4. 1e, one lifecycle, so the AI FDE can maintain what it built.
5. 1d, generated interactive components.

The capability tests Tommy proposed (build and operate an inventory application, establish margin monitoring, an
automated supplier process, and the rest) run throughout, and are the measure of each step: each passes when the AI FDE
builds it from a sentence and it runs untouched.

## Roadmap (ENG-613, 15 Dec 2026)

Agreed by Tommy the same day: we engineer general-purpose infrastructure; Silo generates business-specific
functionality on it. Requirements on every item:

- Generated capabilities are persistent, discoverable, composable and reusable across the organisation model, apps,
  processes, pipelines, Actions and Crons.
- Generated functionality keeps operating without the AI model, unless it explicitly requires AI.
- The unified lifecycle is built alongside the AI FDE's deployment, so generated functionality can be tested,
  versioned, monitored, repaired and rolled back safely.
- The record store preserves read-in-place and the existing governance mechanisms.
- The component runtime supports arbitrary generated interfaces, not a catalogue.
- The AI FDE discovers and reuses existing generated capabilities before creating new ones.
- The capability tests stay independent of implementation: they test business objectives, not features.

Each item, with the infrastructure it supplies:

| Item | Missing infrastructure it supplies | Assessment |
|---|---|---|
| ENG-614 Records Silo holds | Writable storage for business data no connected system holds, through the Action machinery unchanged (a built-in connection); never copies of source data | 1a |
| ENG-615 Triggers between generated things | Event subscriptions for Silo's own runners (processes, pipelines, Crons) over events Silo already emits | 1c |
| ENG-616 Process runtime | Persistent execution state across steps and time; steps call existing primitives; processes themselves are generated | 1b |
| ENG-617 One lifecycle | Versions, tests, health, repair and rollback for every generated artefact, and a searchable catalogue of generated capabilities, generalised from connector maintenance | 1e |
| ENG-618 AI FDE deploys and reuses | The AI FDE's path from generated to operating: deploys every primitive (kept, scheduled tables; full apps; all Crons; functions, models, metrics, processes, store types) through the lifecycle, after searching for what exists | category 3 |
| ENG-619 Interactive component runtime | An isolated runtime for arbitrary generated interfaces, with a typed bridge to data and governed Actions | 1d |
| ENG-620 Runtime dependencies (investigation) | Possibly: approved, pinned, versioned packages in the same isolation; decided from measurements first | limit |
| ENG-621 Capability tests | The measure: eight business objectives, built from a sentence by the AI FDE and operated untouched, judged on outcomes; first run sets the baseline now | category 4 |

Order: ENG-621's baseline and ENG-620's measurements first (they decide nothing in advance and cost little); then
ENG-614; ENG-615 and ENG-616; ENG-617 together with ENG-618; then ENG-619.
