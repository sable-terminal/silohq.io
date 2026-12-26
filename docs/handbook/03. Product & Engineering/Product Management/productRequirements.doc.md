# Product requirements

## Where requirements live

| Source | What it holds | Authority |
|---|---|---|
| `docs/siloMasterSpecification.doc.pdf` (28 October 2026) | Every system's purpose, binding rules, data model, permissions, audit events, failure behaviour and open decisions | Approved direction; owned by Tommy Rowe |
| `docs/siloSpecAmendments.doc.md` | Changes decided since, with wording to paste into the specification | Decisions of the specification's owner |
| `docs/siloDatabaseDesign.doc.md` | The schema, and the numbered design decisions (D1 onwards) | Canonical for the database |
| Programme documents (`docs/silo*Programme.doc.md`) | Requirements for each programme of work since November, in the owner's words | As approved |
| `docs/siloSpecCoverage.doc.md` | What is built against each chapter | Record of the build |

A requirement is never only in a conversation. If the owner decides something, it gets a D-number,
an entry in the design document or a programme document, and wording in the amendments.

## The invariants, as they stand

The specification sets twelve laws every system obeys (chapter 3). A design that breaks one is
wrong. Several have been amended by later decisions; the table gives each as it stands on
12 December 2026.

| # | Invariant | As amended |
|---|---|---|
| 1 | **Connectors are data.** A connector is a validated manifest run by one generic engine. Adding a system never needs a code change. | Sandboxed code (TypeScript or Python, no network, deterministic, bounded) is allowed in connector reads (D363), pipelines (D323), functions (D392) and app pieces. Code never shapes a write without a person approving it. |
| 2 | **Federation first.** Nothing copied by default; work pushed down; results bounded. Silo refuses rather than truncates, and never returns a silent partial answer. | Unchanged. |
| 3 | **One ontology, derived, never shipped.** No industry templates; concept templates hold names only. | Unchanged. Each person may also have their own model over the organisation's (4 December 2026), which never widens access. |
| 4 | **Exact resolution only.** No fuzzy matching in the data path; a person confirms each match. | Probabilistic matching is opt-in per organisation (D71 to D75). Name screening uses an explainable Fellegi-Sunter matcher (D307). Links are proposed by C.H.A.O.S and used as fact only once validated against source data within their scope, or confirmed (D441). |
| 5 | **AI compiles, the engine executes.** No model in the execution path; no record values in a prompt except the document extraction carve-out. | The carve-out now also covers reading record text for a question (D381), on by default per connection and switchable by a super admin; embeddings for search by meaning (D389); AI functions (D390); the AI step in pipelines (D383). Every such call is checked against the connection's switch and recorded, never the text. |
| 6 | **Every write is an Action.** Typed, policy gated, previewed, approved, executed per connection, verified by read-back, receipted, reversible with no time window. | Unchanged; extended to bulk loads (D438), which are approved once as a whole. |
| 7 | **Two gates; markings propagate.** Roles and grants, and markings (classification, compartment, purpose), are independent. Deny wins. | Unchanged. |
| 8 | **Storage is opt-in and provable.** Off means unreachable. | Unchanged. In commercial cells with Siloes on, Silo keeps a table it finds in text by itself (D400); elsewhere it asks first. |
| 9 | **People decide.** AI proposes; a person confirms; service principals execute and never authorise. A person may decide in advance: a standing decision, made explicitly by the person who owns what it governs and stating the bounds within which Silo may act for them, is that person's decision. Silo acts under it without asking each time only while all of these hold: it rests only on what stands as fact (a link validated within its scope with its meaning established, or confirmed by a person), never on a proposal; it acts with the owner's authority and needs no permission, input, scope or write authority the owner's current version does not already have; its checks pass and its results stay within the bounds; it makes a new version, recorded in the audit with the standing decision it relied on, reversible, and the owner is told; the standing decision has no default, was made by the current owner, and is withdrawn by them at any time. Anything else goes to a person. The service principal executes; the standing decision authorises. | Clarified by Tommy on 25 December 2026 (D-52, ENG-648). An ontology change's author may approve it (D375; a super admin can require a second person per system). Confident derivations are applied automatically and can be undone (D379). Pipeline updates within their owner's limits (C.H.A.O.S stage 10) and a name's answer for systems connected later (D-53) are standing decisions. |
| 10 | **A wrong answer that looks right is the failure designed against.** Coverage, disputes and uncertainty travel with every value. | Unchanged. |
| 11 | **Cells are sealed.** No customer data crosses a cell boundary. | Unchanged. |
| 12 | **A capability with no caller is not a capability.** Reachability is checked in the build. | Unchanged; `tests/architecture/reachability.test.ts`. |

## Requirements every feature meets

- **Bounded and honest.** Every read, traversal and computation runs within stated bounds. Beyond
  them Silo refuses and says why, naming the bound.
- **No record values where they do not belong.** Never in a log, on the durable bus, in a cache
  outside its class, or in a prompt outside the carve-outs.
- **Markings and permissions apply everywhere**, including exports, prompts, receipts and
  simulations.
- **Every change is reversible** and every action says what happened (success or failure), in
  plain words, with what to do next.
- **Audited.** Each state change raises its audit event, with references and counts, never values.
- **Usable by someone non-technical** (see User experience standards).
- **Accessible.** Colour tokens meet WCAG 2.2 AA in light and dark; every page is audited in the
  browser tests.
- **Runs in every deployment.** Cloud-specific dependencies sit behind adapters that the
  sovereign and air-gapped builds can compile out.
- **Reachable.** A new endpoint has a caller, and the web client offers every route a person needs.

## How a requirement is written

- Quote the owner's words, with the date.
- Give it a D-number and a design entry before code is written.
- State binding rules as rules, and the reason where the reason matters to someone changing it.
- Label targets as targets, and claims not yet measured as untested.
- Separate "built and tested", "built, not proven on the real thing" and "not built".
- Record anything chosen by the builder rather than the owner as such, open to change.

## Open decisions

The specification collects open decisions in chapter 80. Those settled since are recorded in the
amendments and the design document. Two are deferred until deployment (12 December 2026): the GPU
test of Silo without Claude, and which region the UK cell's Claude calls go to.
