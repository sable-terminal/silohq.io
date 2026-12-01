# Silo against Palantir: what matching means

Tommy, 2026-12-01: "i dont want to be closer to palantir i want to match palantir." This is the list that makes "match"
something we can check. Each line is one thing a Palantir customer does in Foundry or AIP, Silo's standing today, and what
closes the gap. Standing is my own reading of the code on 2026-12-01; a line marked *check* needs testing by hand before it
is claimed to a customer.

**How to read the standing:**
- **Match:** it does the same job.
- **Partial:** it does part of it, and the gap is named.
- **Missing:** it doesn't do it yet.

## The test case

"How much have I spent at the Royal Mint?" over a Gmail mailbox. Palantir syncs the mailbox, has the AI read each
receipt into a Purchase (shop, amount, currency, order number, date) in a pipeline, merges the duplicate emails of one
order, keeps it up to date as mail arrives, and answers with a sum over Purchases, each traceable to its email. Silo must
do the same without the person writing a pipeline: Ask (or the AI FDE) builds it when the question needs it.

## Data integration

| Palantir | Silo | Standing | Closes it |
|---|---|---|---|
| Data Connection: sources, agents, syncs | Connect: 60+ protocols, the Silo Agent, connectors written from documentation | Match *check* | — |
| Pipeline Builder: visual transforms, joins, aggregates | Pipelines (D235): filter, compute, join, aggregate, dedupe, window, series, as-of join, traverse, union, optimise, code | Match | — |
| Pipeline Builder "Use LLM": AI reads text into columns | AI step in pipelines (D383): typed values per row, previewed on 20 rows, run whole | Match *check* | Built 2026-12-01; check against Foundry on real mail |
| Incremental pipelines: only new rows processed | Schedules (D241); an AI step keeps what it read (D384) and reads only new text, a backlog over several runs | Match *check* | The cheap steps rerun whole, as a snapshot does; the AI step, the costly one, never reads a text twice |
| Datasets backing object types, materialised | Keep as a table (D385): a pipeline's rows written each run into its own Silo (newest run only), made an object type automatically, scheduled | Match *check* | Built 2026-12-01; Ask drafts one from an answer that read text |
| Data lineage across pipelines | Lineage (spec 59) | Match *check* | — |

## Ontology

| Palantir | Silo | Standing | Closes it |
|---|---|---|---|
| Object types, link types, interfaces, shared properties | Ontology (21) | Match | — |
| Ontology built from data | Derivation (22) and D379 automatic types | Match | — |
| Functions (TypeScript, Python) | Computed properties (CEL), code steps; code functions (D392): TypeScript or Python over every object at once, as computed properties (answers, apps, object pages) and Action values | Match *check* | — |
| AI-backed properties | D381 values read per question; D383 to D385 kept as a table's properties, read once | Match *check* | — |
| Actions with write-back, approvals, undo | Actions (34, 40, 42), approvals, undo | Match *check* | — |
| Object sets, saved searches | Object sets, saved views | Match | — |
| Search over objects, full text and semantic | Title search, source search (D380), search by meaning over the Object Index (D389), word search across systems from the Object Index (D397) | Match *check* | — |

## Analysis and apps

| Palantir | Silo | Standing | Closes it |
|---|---|---|---|
| Object Explorer | Explorer | Match | — |
| Object references shown by title | Answers and object views name what they point at (D388): an order's supplier as its name, opening it | Match *check* | — |
| Quiver, Contour: analysis without code | Analysis chains (37.8), charts | Match *check* | — |
| Workshop: operational apps | Studio | Match *check* | — |
| Vertex: graph, scenarios, simulation | Canvas, Scenarios, Simulation | Match *check* | — |
| Map | Maps (D354), MapLibre | Match *check* | — |
| Code Workbooks, notebooks | Notebooks (D239) | Match | — |
| Model integration, ML | ML models (D240, D246) | Match *check* | — |

## AI (AIP)

| Palantir | Silo | Standing | Closes it |
|---|---|---|---|
| AIP Assist / chat over the ontology | Ask: questions over the data, and (D386) a conversation, replies in words where a message is not about the data, a plan the vocabulary refused sent back to the model once | Match *check* | — |
| AIP Logic: AI functions without code | AI functions (D390): instructions over one type's text, a typed value; a property computed by one, read in answers, apps and object pages; used by pipelines' AI steps | Match *check* | — (D394: an Action's values read by an AI function, shown before approval) |
| AIP Agent Studio: agents with tools over the ontology | AI agents (D236): brief, types, tools; the Action types each may propose with, and pipelines run from a conversation, the person confirming (D393) | Match *check* | — (D395: an app's Ask panel asks a chosen agent) |
| Evaluations of AI outputs | Compile canary, tuning (Bayesian work); checks of AI functions (D391): cases from objects with known answers, run by version on main or a branch, scored and kept, drift said | Match *check* | — (D396: a person's answers kept as checks, run after a model or ontology change) |
| Document intelligence (PDF, scans) | Import Silo extraction (62.5), transcription | Match *check* | — |

## Security and operations

| Palantir | Silo | Standing | Closes it |
|---|---|---|---|
| Markings, purpose-based access, row and column security | Markings, clearances, field policies, purpose sessions | Match | — |
| Audit everything | Audit ledger | Match | — |
| Sovereign, air-gapped, on-premise deployment | Cells, sovereign build, self-managed | Match *check* | — |
| Automate: rules and triggers | Crons, detectors, notifications | Match *check* | — |

## Order of work

1. **D383:** an AI step in pipelines, reading typed values from each row's text, under the same switch and recording as
   D381.
2. **D384:** incremental pipeline runs, so a mailbox is read once and only new mail after.
3. **D385:** a pipeline's output becomes an object type, kept current, built by Ask or the AI FDE when a question needs it.
   Example: "how much have I spent at the Royal Mint" leads to a Purchases type from Gmail, deduplicated by order number,
   then answered as a sum.
4. **D386:** Ask converses (Tommy, 2026-12-01: "treat ask like talking to claude"): built.
5. **D387:** Claude as a model provider (Anthropic's API for local testing, Claude on Vertex AI in a cell): built.
6. **D388:** answers name what they point at (titles, not identifiers): built.
7. **D389:** semantic search over objects' text: built.
8. **D390:** AI functions without code (AIP Logic): built.
9. **D391:** evaluations of AI functions: built.
10. **D392:** code functions (TypeScript, Python) for properties, apps and Actions: built.
11. **D393:** agents' Action types, and pipelines run from Ask, confirmed by the person: built.
12. **D394:** Action values read by an AI function from each target's text, in the preview before approval: built.
13. **D395:** an app's Ask panel asks the AI agent its author chose: built.
14. **D396:** checks of Ask: answers kept as checks, compiled again and compared, plan part by part: built.
15. **D397:** word search over a type several systems feed, answered from the Object Index: built.

Then go through each line marked *check* by hand, against the same task done in Foundry.
