# Silo, its users and the AI FDE: an architectural map

15 December 2026. First a design-stage assessment; then, the same day, Tommy settled its five decisions and added his
requirements (section 7), and this became the consolidated target architecture (sections 8 to 11) that ENG-613 builds. It sets the proposed
architecture against the code on main (b4274806), area by area. For each part it says whether the code already has it,
lacks only orchestration (pieces exist but are not joined), or lacks infrastructure (nothing exists to build on). It then
maps the requirements contract and assurance in detail, as the next thing to settle. It extends
docs/siloOperationalPlatformAssessment.doc.md; nothing here changes the principle agreed there.

## 1. The shape of the product, and where the code already is

Proposed: Silo always understands the organisation and operates within it; the Workspace is where people solve
problems; Studio is where they extend what Silo can permanently do; the AI FDE is the engineer, engaged automatically
when systems are connected and explicitly for Studio engineering; Silo runs everything.

| Proposed | In the code today |
|---|---|
| Understand (always on) | Built. Connections build themselves from documentation; the model is drafted from them; links are always inferred and confident ones applied; "What Silo understands" asks per system; the scan runs; metrics are watched. None of this needs an engagement |
| Operate (always on) | Built. Crons, scheduled pipelines, governed Actions with approval and receipts, scenarios, Home |
| Extend (FDE, explicit) | Two separate generators: the AI FDE (an engagement, then use cases: pipelines, a template app, Actions, Crons, types) and Studio's app drafter (an app from a sentence, then changed by asking). They do not share a design or a test path |
| FDE automatic on connect | Done by Silo, not by the FDE: connector building, derivation and understanding run as their own services. The FDE engagement's early stages repeat part of this when someone starts one. This needs a decision, not a build: either call the automatic modelling the FDE's, or retire the engagement's onboarding stages in favour of it |
| Workspace produces nearly any output | Partly. Ask compiles questions into Silo's query plans: analysis chains, history, what-if, scenarios in the thread, tables, charts, documents, apps and replays beside the chat; it can propose changes and run a person's existing pipelines by name. **It cannot write and run code, call the optimiser, or compose a pipeline of its own.** The pieces it would use exist (pipeline preview with `code` and `optimise` steps, which the FDE already uses). This is orchestration, not infrastructure |
| Persist from the Workspace without Studio | Mostly built: save an answer, favourite it to a dashboard, keep it as a check, keep it as a report, workbook or notebook, watch a finding with a Cron. Missing: "update this every morning" for a computed result (that is a scheduled pipeline table, made today only in Studio) |

On the worry about becoming a no-code app builder: the code already reflects the stance that applications are one way
of extending Silo, not its centre. Understand and Operate need nothing from the FDE. The risk is in the future roadmap,
not the present: if Workspace stays limited to query plans while Studio gains code, every hard question would turn
into "build an app". The cure is the Workspace row above.

## 2. The eight areas against the code

| Area | What exists | Gap, and its kind |
|---|---|---|
| Intent | Ask understands questions at any level of abstraction that its plan language can answer, and asks to clarify; effort levels; the FDE takes a use case in a person's words | No classification of a direction (objective, capability, modification, constraint, standing instruction, feedback). Everything sent to the FDE becomes a new use case. *Orchestration* |
| Requirements | A use case records a summary, the blocks it will use with their purpose, the gaps in the data, questions only people can answer (assignable, answered or passed on), and figures a person confirms | No requirement identities, priorities or acceptance criteria; nothing ties a requirement to what implements and verifies it; no versions as it changes; nothing stops a requirement from silently disappearing. *Infrastructure* (a contract store and its rules, section 5) |
| Context | The organisation model, connections and their documentation, what Silo understands of each system, records the model lacks (ENG-612), lineage | The FDE cannot see what has already been generated, or why (ENG-617/618's catalogue). *Infrastructure* |
| Design | A use case is decomposed into named building blocks with purposes | No capability hierarchy with inputs, outputs, dependencies, failure behaviour and acceptance per capability. *Orchestration* over the contract |
| Engineering | Pipelines (17 kinds of step, code and the optimiser included), apps, Action types, Crons, types and links; separate role principals (survey, integration, ontology, action, application, simulation, reliability), each refused another role's proposals and every decision-making permission | Generated work is not deployed to run on its own (ENG-618); one template app; no processes, functions, models or records. Mixed: ENG-614 to 616 are *infrastructure*; the rest *orchestration* |
| Assurance | Connector conformance suites (deterministic, the strongest example); write tests that write, check and undo; function evaluations against cases; skill test cases; pipeline previews; figures put to people; Cron matches counted and replayed against history; the app validator, which refuses rather than repairs; Action canary and dry runs; read-back after every write | Assurance is done by the implementer, not independently; nothing derives tests from the user's intent; no browser operation of a generated app; no failure or boundary testing of generated work; no release gate computed from requirements. *Infrastructure* (section 6) |
| Execution | The orchestrator runs tasks within token and cost budgets, with a cap on attempts per task, escalations a person resolves, and a stop; errors carry a semantic class; background jobs; "issues: flag, last, ask" | Failure is not diagnosed into understanding, design, implementation, data, permission or infrastructure, so a retry repeats rather than redirects. *Orchestration* |
| Evolution | Connectors are re-checked and repaired; apps are changed by asking, each change undoable; model changes say what they affect | A use case is one-shot: nothing records why a piece was built or which requirement it serves, so a later change cannot find what it affects or what to re-test. *Infrastructure* (the contract, section 5, plus ENG-617) |

## 3. The execution engine

### As built

| | What it is | Isolation | Workload types |
|---|---|---|---|
| Python | CPython 3.12 for WASI, standard library only, in a Node worker thread | WebAssembly's memory boundary; no file, network or process; memory, time, output capped; deterministic | Function (JSON in, JSON out) |
| TypeScript | QuickJS compiled to WebAssembly, in a Node worker thread | As above | Function |
| (both) | One module (utils/sandbox.util.ts), one worker pool shared by pipelines, notebooks, model code functions and app pieces | Same process as the calling service | — |
| SQL | Generated only by Silo's protocol engines from query plans (sqlBuilder), pushed to customer systems. Free SQL is forbidden by rule | The engines' own parameterisation; read access as the asker | Query |
| Containers | D432's throwaway pods: hardened (no service account token, not root, read-only filesystem, no capabilities, a deadline), network only through an allowlist proxy, a sandboxed runtime class where the cell names one; Docker locally; never on an air-gapped install | Kernel-level, with gVisor where configured | One command run, for provider CLIs only |
| Durable work | Background jobs owned by each service; the scheduler's Crons; the pipeline due sweep; the FDE's task loop | n/a | Job, scheduled |

So the Python and TypeScript mechanisms are one sandbox with two engines; they support functions only. Jobs, schedules
and durable work exist for Silo's own services, not for generated code. There is no event handler, process, service or
component workload for generated code, and no way for code to call Silo (by design: it is pure, given its input).

### Proposed target, assessed

Tommy's direction: six languages (Python, TypeScript, SQL, Rust, Go, C/C++) under one execution and governance
architecture; seven workload types (function, job, scheduled, event handler, process, service, component); approved
dependencies; an internal SDK; no bespoke interpreters, orchestration or distributed compute.

**Two backends, not six sandboxes.** Everything fits one of two isolation tiers, under one execution contract
(inputs, outputs, declared capabilities, limits, version, trace):

| Tier | Technology to evaluate | For |
|---|---|---|
| WebAssembly | A component-model runtime such as Wasmtime, as a sidecar runner, replacing V8's WebAssembly for generated code. Compiled languages target it directly: Rust (wasm32-wasip2), C and C++ (wasi-sdk), Go (GOOS=wasip1, or TinyGo for components); TypeScript as today; Python as today | Functions, event handlers, components: short, frequent, many tenants, cheap to start, deterministic with metered fuel |
| Containers | Kubernetes pods under gVisor (GKE Sandbox on hosted cells, the runsc runtime class on self-managed ones), extending D432's hardened pod pattern; images built from an approved, pinned, mirrored package set so they run air-gapped too | Jobs, services and anything needing the full ecosystem: numpy, SciPy, scikit-learn, statsmodels, Polars, OR-Tools, SimPy, NetworkX; Go services; parallel work as Kubernetes Jobs |

Firecracker (microVMs) gives the strongest isolation but needs KVM on the host. GKE's standard nodes do not offer it, and
many self-managed installs would need bare metal. It is worth keeping as an option for a customer whose threat model
demands virtual-machine isolation, not as the default. These are architectural options: each needs a spike measuring
start time, throughput, memory overhead, isolation guarantees and operability on GKE and on a self-managed cell before
a choice.

Points that need a decision rather than a build:

- **SQL.** Today's rule (customer SQL is only ever generated by the protocol engines) exists so no generated text
  reaches a customer's database. Keeping that, SQL as a language means SQL over data Silo has already read (an embedded
  engine such as DuckDB inside the sandbox, over a step's inputs) or over Silo's own store and Warehouse with read-only
  roles. Pushing generated SQL into customer systems would reverse the rule.
- **The SDK.** Code that calls `objects.query`, `records.save`, `actions.propose` stops being a pure function. That is
  right for jobs, processes and services, but every call must go through the same contracts a person's request does
  (as the code's owner, bounded, audited). In the WebAssembly tier this is the component model's host imports; in the
  container tier, a local endpoint that forwards to the gateway with the workload's own credentials. Functions stay
  pure; the SDK is for workloads that need it.
- **Cost of six languages.** Each compiled language adds a toolchain to keep current, a build step inside assurance, and
  security advisories to watch. C and C++ are safe only inside WebAssembly or a container; Go in WebAssembly is heavy
  and single-threaded, so Go belongs mostly in the container tier. Supporting all six is achievable through the two
  tiers; maintaining them is ongoing work, not a one-off.

## 4. Blocks

Most of what the proposal calls blocks exists, and is why Silo is robust today: work is expressed as typed documents
that a validator checks before anything runs, not as free code.

| Proposed block family | Exists as |
|---|---|
| Data | Query plan operations; pipeline steps (filter, compute, select, join, aggregate, dedupe, sort, limit, union, unnest, traverse); migration checks (compare, reconcile); change streams (detect changes) |
| Mathematical | Calculations in CEL; series and windows; as-of joins; the optimiser (HiGHS); ridge and logistic models; Monte Carlo; what-if. No forecasting or sensitivity block |
| Logic | CEL conditions and visibility rules; code functions for validation and ranking; scoring by rankings. No decision tables |
| Process | Approve (approval chains), execute (Actions), escalate (Crons), retry (sweeps and jobs). No wait, checkpoint, resume or compensate for generated work (ENG-616) |
| State and storage | Versions and snapshots of the model and apps; revert. No create or update of Silo's own records (ENG-614) |
| Integration | Read object, query system, propose and execute an Action, verify a write, webhooks out. No internal emit or subscribe (ENG-615) |
| Application | Tables, lists, property lists, Action forms and buttons, approval inbox, scenario control, filters, charts, maps, timeline, embedded canvas and object views, custom pieces (static). No calendar, board or editor; no interactive generated component (ENG-619) |
| Assurance | Conformance, evaluations, previews, replay, read-back. Not exposed as blocks a generated system uses |

What is missing is not the blocks but their architecture:
- **One registry.** Each family has its own schema and validator, so nothing describes all blocks uniformly: purpose,
  contract, guarantees, failure behaviour, test evidence, version, origin.
- **Composite blocks.** No reusable combination is named and versioned as one block.
- **Blocks made by the FDE or by developers.** Code functions in the model are the nearest thing: versioned and tested,
  but only for one kind of block.
- **Composition across families.** A pipeline, a Cron and an app are each validated alone; nothing checks the system
  they form together.

That is ENG-617's catalogue, widened from "generated capabilities" to "every block, whatever made it".

Blocks raise robustness where the work is expressible in them, which is most of it. They cannot make a wrong composition
right (the wrong data, the wrong method, a misunderstood rule): that is assurance's job (section 6).

## 5. The requirements contract (detailed proposal)

The contract is the use case's existing record, grown into the source of truth.

**What it holds.** Each item has:
- an identity;
- a kind: objective, functional requirement, constraint, non-functional requirement, or success criterion;
- a statement, in the organisation's words;
- its source: quoted from the person, found in the data or documentation, or assumed;
- a priority: mandatory or optional;
- acceptance criteria, written so a test can decide them where they can be;
- a status: proposed, confirmed, implemented, verified, blocked or waived;
- links to the decisions it depends on (today's questions), the artefacts that implement it (by version), and the tests
  that verify it (with their results).

Unresolved decisions are today's questions: assignable, answerable, passed to someone who knows.

**How it behaves:**
- Versioned: each change is a new version, saying what changed and why (a direction, a discovery, an answer).
- An item is never deleted. It is withdrawn by a person, with a reason, or waived by someone who may waive it.
- The FDE proposes items; a person confirms the mandatory ones. Assumptions are marked as such, and the material
  ones are put to the business owner. This is where "decide what it can, ask what it must" lives:
  - discoverable from data: decided and recorded;
  - assumption: proceeds, flagged;
  - business-critical: asked, and work that depends on it waits.
- It persists after delivery and is what a later direction amends ("prioritise profitability" changes REQ-004, and
  traceability finds what implements it and what must be re-tested).

**Where it lives.** In the FDE's own tables, alongside use cases, proposals and their targets, which already record
which artefact each accepted proposal made.

**What is new infrastructure:** the item and link model, its versioning, and the rule that the platform (not the FDE)
computes completeness.

## 6. Assurance (detailed proposal)

**Separation.** Assurance is two things, never one AI reviewing another (Tommy): an assurance FDE that reasons
independently, and deterministic verification the platform enforces. Neither FDE can override a mandatory check, and the
engineering FDE cannot weaken an acceptance test to make its work pass. The assurance FDE is a new role with its own
principal, like the seven existing roles:
- It may not propose, build or change any artefact, only run tests and record verdicts. Today's role table already
  refuses a role another's proposal kinds, so this is configuration of an existing mechanism.
- It derives tests from the person's own words and the contract's acceptance criteria, never from the implementer's
  design, so a misunderstanding is not tested into correctness.

**Layers:**

| Layer | Deterministic where it can be | Judgement where it must be |
|---|---|---|
| Intent | — | The assurance role restates the contract back against the person's words; a person confirms mandatory items |
| Design | Every mandatory item has at least one implementing artefact; every block's contract is satisfied by what feeds it | The assurance role reviews proportion: too little, or needlessly complex |
| Implementation | Known-answer tests (seeded data with a known result, as our suites use); boundary and property tests; generated code compiled, type-checked, its dependencies checked | — |
| Integration | The composed system run end to end on a branch or a test connection | — |
| Interface | The generated app operated in a headless browser in the cell: buttons pressed, forms submitted, the backend effect checked. New: today only our own test suites do this | — |
| Operational | Failure injection: a system unavailable, an approval rejected, time passing (as the replay already does), a restart mid-process | — |
| Security | Runs as a person who should be refused; markings and field policies applied | — |
| Outcome | After release: a baseline taken, the metric measured later against it (a generated process, once ENG-615/616 exist) | Whether the business result came |

**Where it runs.** Before anything reaches a person, on what already isolates change:
- model branches;
- app branches;
- test connections;
- scenario branches.

A change is never tried on live data first. That is the "build in isolation" stage, mostly made of existing parts.

**The gate.** The platform computes release readiness from the contract, against the exact version being deployed
(its requirement versions, test results and evidence recorded with it). Tommy's rule:

| A mandatory requirement that is | Satisfies the gate |
|---|---|
| Verified | Yes |
| Formally withdrawn | Yes |
| Validly waived | Yes, subject to policy |
| Blocked | **No** |
| Failed | No |
| Untested | No |
| Partially implemented | No |

People see blockers and progress throughout, but incomplete functionality is never presented as a finished deliverable.
Today's use case statuses (compiling, asking, building, confirming, presenting, presented) gain that rule: nothing reaches
"presented" without it.

**Depth, not only correctness.** A system can pass every test and still be shallow if its requirements were. For a
substantial engagement the assurance FDE also assesses the contract itself, along ten dimensions:
- functional depth;
- operational depth;
- exception handling;
- integration;
- data integrity;
- user experience;
- autonomy;
- resilience;
- maintainability;
- business value against the original objective.

Missing depth becomes requirements, put to the business owner, before the build is judged complete.

**The loop.** When a verdict fails, the FDE classifies why before acting:

| Failed because of | It does |
|---|---|
| Understanding | Asks the person (a question) |
| Design | Redesigns, from the contract |
| Implementation | Repairs only the failing block, then re-runs its tests and the system's |
| Data | Names what the data lacks (today's gaps) |
| Permission | Escalates, as today |
| Infrastructure | Reports the missing primitive, never works around it |

Attempts stay capped by today's per-task limit and budget; a repeated identical failure counts as a blocker, not a
retry.

**What is new infrastructure:** the assurance role and its verdict records; test runners for generated pipelines,
processes and apps (the app one needs a browser in the cell, which the cell does not run today: D327's browser runs in
the Silo Agent); the gate. The rest is existing machinery pointed at generated work.

## 7. Decisions (Tommy, 15 December 2026)

1. **Automatic modelling is the FDE's responsibility, delivered by the existing services.** Connecting systems makes
   Silo integrate them, map relationships, model the organisation and discover capabilities, with no manual
   engagement. The services that already do this stay responsible for it; no agent orchestration layer is added just to
   call it the FDE.
2. **Read-in-place stands.** Generated SQL is never passed to a customer's database as text. Governed source-side
   computation (validated query plans, parameterised queries, connector capabilities) stays, so a large analysis is
   pushed to the data rather than the data pulled into Silo. Generated SQL runs over data Silo has already read, and
   over Silo's own store.
3. **Two execution backends, for investigation.** WebAssembly (Wasmtime to evaluate) for light, isolated work; isolated
   containers (gVisor to evaluate) for heavy and specialised work; Firecracker as an optional stronger tier. Target
   languages: Python, TypeScript, SQL, Rust, Go, C and C++; not every language on every backend. The choice of technology
   follows measured evidence on isolation, performance, resources, concurrency and sovereign deployment.
4. **Studio and the FDE are one engineering architecture.** Studio is the user-facing engineering environment; the FDE is
   the engineering intelligence under it. One generator, not two.
5. **Waivers.** Business owners may withdraw or waive business requirements, subject to governance; administrators or
   designated security owners approve changes that touch their responsibilities; fundamental platform security controls
   cannot be waived by anyone.

And Tommy's requirements on the whole:
- The Workspace is a first-class computational environment, the highest product priority. It is not a restricted
  Studio: it composes blocks, generates and runs code, optimises, simulates, produces interactive outputs, and tests
  and repairs its own work, without an FDE engagement.
- The Workspace and Studio share one execution infrastructure and one capability registry. Studio is for engineering
  persistent applications and systems, not for answering hard questions.
- The registry is foundational, not a catalogue. Every entry is:
  - discoverable, executable and composable;
  - versioned, testable and governed.
  It covers native blocks, approved libraries, composite blocks, FDE-generated blocks and developer-written blocks.
- The FDE executes, tests, diagnoses and repairs before presenting anything as ready. Generated applications are
  operated in an isolated browser before delivery.
- Assurance combines independent AI reasoning with deterministic, platform-enforced verification (section 6).
- Persistent capabilities keep their requirements, design rationale, dependencies, verification evidence and release
  history.
- The primitives from the reassessment stand (records, events, processes, interactive components, one lifecycle),
  reusing existing implementations wherever possible.
- No business-specific engine is built where general execution and composition achieve the same.

## 8. The consolidated target architecture

| Layer | What it is | State |
|---|---|---|
| Workspace | Understand, investigate, compute, simulate and act | Query plans; and computation in Ask (ENG-625, 16 December 2026): composed from blocks and code, checked, repaired, drawn and kept without Studio |
| Studio | Engineer, verify, deploy and extend persistent capabilities | Exists as two generators; to unify (Phase 4) |
| Intelligence and engineering | Reasoning (Ask, compile), the FDE, the requirements contract, assurance | Ask and the FDE exist; the requirements contract and the release gate built (ENG-626, 16 December 2026); the assurance FDE, its depth review, known-answer tests, verdicts and targeted repair built (ENG-627, 16 December 2026); the browser runner, test identities and app tests built (ENG-628, 17 December 2026); property, failure-injection, security, performance and regression runners to add (ENG-633) |
| Capability registry | Every block, whatever made it: discoverable, executable, composable, versioned, testable, governed | Built (ENG-622, 15 December 2026), wrapping what exists; the AI FDE finds and uses the organisation's blocks but does not yet publish its own |
| Execution infrastructure | Execution contract; WebAssembly and container backends; governed query execution; state, events, processes | The execution contract (ENG-622) and both backends (ENG-624, ENG-629) built; state, events and processes to add (Phase 4) |
| Governance and lifecycle | Permissions, markings, approvals, audit, versions, tests, health, repair, rollback, releases | Governance exists; lifecycle partial (versions Phase 1, the rest Phase 5) |
| Organisation model | Objects, relationships, Actions, business context, kept up to date on connect | Exists |
| Connected systems | Read in place; written through governed Actions | Exists |

## 9. What kind of work each part is

| Kind | Items |
|---|---|
| **Existing infrastructure** (reuse) | The organisation model and its automatic upkeep; connectors and their conformance and repair; the query engine and its governed pushdown; the sandbox (Python and TypeScript functions); pipelines, with code, optimisation, kept tables and schedules; code functions and their evaluations; Actions, approvals, receipts, revert and read-back; Crons and replay; apps (the catalogue) and static pieces; scenarios and Monte Carlo; ML models; background jobs; D432's hardened pods; branches of the model, apps and scenarios; test connections; lineage; audit; the FDE's roles, budgets, attempt caps, questions and escalations |
| **Missing primitives** (build) | The execution contract; the capability registry; immutable versions for pipelines and Crons; a WebAssembly runner for compiled languages; a container tier for generated workloads with an approved dependency set; a headless browser runner in the cell; records Silo holds (ENG-614); internal triggers (ENG-615); the process runtime (ENG-616); the interactive component runtime (ENG-619); generated detectors (findings from generated code) |
| **Missing orchestration** (wire) | The Workspace composing, executing, validating and repairing; one generator for Studio and the FDE, deploying everything through the registry; reuse before create; classifying a direction; diagnosing a failure before retrying; the onboarding services presented as the FDE's |
| **Missing assurance** (build) | The requirements contract and its rules; the assurance FDE; deterministic runners (known answer, property, integration on branches and test connections, failure injection, security as a refused person, browser operation); depth and completeness assessment; evidence recorded against versions; the release gate |
| **Generated, never built by us** | Forecasting, scheduling, capacity allocation, procurement, supplier management, financial planning, costed scenarios, outcome measurement, risk models, boards, calendars and Gantt charts, business-specific detectors |

## 10. Dependency map

What each piece needs before it can be finished (it may be started earlier):

| Piece | Needs |
|---|---|
| Execution contract | — |
| Capability registry | Execution contract |
| Versions for every artefact kind | — |
| Runtime investigation | — |
| WebAssembly runner, container tier | Runtime investigation; execution contract |
| Workspace computation | Registry (to discover blocks); today's sandbox at first, then the runner and container tier for compiled languages and libraries |
| Requirements contract | Versions (to trace requirements to exact versions) |
| Browser runner | Container tier (it runs as a hardened pod) |
| Assurance and the release gate | Requirements contract; registry (each block's tests); browser runner; versions |
| Records Silo holds | — (governed through today's Action path) |
| Internal triggers | Records (for record events); the rest from today's events |
| Process runtime | Records (its state); triggers (its waits); registry (its steps call blocks) |
| Interactive component runtime | Registry; versions; records (state that outlives the page) |
| One generator (Studio and the FDE) | Registry; contract; assurance; the primitives above, as targets |
| Evolution (health, impact, regression, repair, rollback) | Versions; registry; assurance's stored tests; lineage |
| Capability tests | — (a baseline now; repeated after every phase) |

One correction to the provisional sequence: versions belong in Phase 1, not Phase 5. Assurance records its evidence
against the exact version deployed, and pipelines and Crons have no immutable versions today. Repair, impact and safe
upgrades stay in Phase 5.

## 11. Implementation sequence

| Phase | Builds | Ends when |
|---|---|---|
| 0, now | Capability tests' baseline against today's build (ENG-621); the runtime investigation's measurements (ENG-620) | The baseline is recorded; the backends are chosen on evidence |
| 1, shared foundations | Execution contract; capability registry over existing blocks; versions for every artefact kind; the chosen backends (WebAssembly runner, container tier with the approved dependency set) | Any block, native or generated, is found, run and versioned through one contract, in either backend |
| 2, Workspace capability | Ask composes blocks and generates code, runs it, validates and repairs it before showing it; optimisation, libraries, simulation and custom visual outputs in the thread; saving and scheduling through kept tables and Crons | The Workspace answers what today needs Studio, with the same engines |
| 3, engineering assurance | Requirements contract; assurance FDE; deterministic runners and the browser runner; depth assessment; release gate | Nothing generated reaches a person as ready without verified, versioned evidence |
| 4, unified Studio and the operational primitives | Records Silo holds, internal triggers, the process runtime, the interactive component runtime; one generator deploying through registry, lifecycle and assurance; reuse before create; generated detectors | The capability tests' engineering objectives are built from a sentence and run untouched |
| 5, operational evolution | Health in one place, impact analysis from lineage and the contract, regression from stored tests, proposed and tested repair, rollback, for every kind | A change months later is made safely, re-tested and rolled back if it must be |
| 6, prove | The capability tests at scale; security, load and recovery testing | The evidence to rely on Silo daily |

Testing runs throughout: each phase ends by re-running the capability tests it affects.
