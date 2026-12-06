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
| Search over objects, full text and semantic | Title search, source search (D380), search by meaning over the Object Index (D389), word search across systems from the Object Index (D397) | Partial | Explorer searches titles only: an object's text is searched through Ask and the Object Index, not Explorer's search |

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

## Checked by hand, 2026-12-01

Done in the browser on a local Silo (`npm run try`, acme, Claude Opus 5.5), doing the task a Foundry user would do. Foundry
itself was not to hand: each line is checked against what Foundry does for the task, not side by side. The test mailbox is
26 demo emails served beside acme's systems (tests/tryMailbox.json): four Royal Mint orders, each with a confirmation and
a dispatch email, a bank alert for one of them, a Royal Mint newsletter, other shops' receipts and ordinary mail. The right
answer to "how much have I spent at the Royal Mint" is £3,787.45.

A local Silo has no warehouse, so nothing loaded into BigQuery can be checked here: Import Silos' tables, a pipeline's
output, Keep as a table, the Object Index and the Warehouse. Those lines need a cell with BigQuery (the hosted test cell).

| Line | What was done | Result | Fixed on the way |
|---|---|---|---|
| Data Connection | Connected the mailbox from pasted documentation; credentials, read, tests, object types, live | Works | A setting the model declared but nothing read made the tests fail; settings asked for in the guided steps; the names chosen at confirm were ignored; the live page said to make types that existed. Open: the AI builder's plan limit is said only after the form is filled |
| Pipeline "Use LLM" (D383) | Ask's Keep as a table drafted the pipeline; previewed | Works: 10 Royal Mint messages read into amount, receipt or not, order number and currency, correctly, one row per order | The preview timed out after 2.5 minutes with Claude: previews now wait as long as Ask |
| Incremental pipelines (D384) | — | Not checkable here: a run writes into an Import Silo | — |
| Keep as a table (D385) | The draft from the Royal Mint answer, and its dialog | The draft is right (search, values, duplicates by order number, currency); keeping it needs the warehouse | — |
| Lineage | Page loads | Not exercised | — |
| Functions (TypeScript, Python) | A TypeScript function (sender's domain) made, checked and applied in the editor; asked "which domains sent me most" | Works | There was no way to make a property computed by a function in the editor: now its values can come from one, and a new function is added to its type in the same step |
| AI-backed properties | An AI function "Amount paid" over Body and Subject, made a property | Works: Explorer shows it for all 26 messages, correctly, labelled read by Silo's AI | (as above) |
| Actions with write-back | — | Not checkable here: acme's systems are read only | Proposals now wait as long as values read by an AI function take |
| Search | Ask's word search over the mailbox; Explorer search | Ask: works. Explorer searches titles only; by meaning needs the Object Index | Ask refused a word search over a system with no search of its own: now read within the bounds and matched (D380 revised). **Partial:** Explorer does not search an object's text |
| Object references by title (D388) | Checked when built | Works | — |
| Quiver, Contour | Pages load | Not exercised | — |
| Workshop | An app from the metrics template over Messages | Works: metric, chart and table; not released or published by hand | — |
| Vertex | Pages load | Not exercised | — |
| Map | Pages load; acme has nothing located | Not exercised | — |
| ML | Page loads | Not exercised | — |
| AIP Assist | "How much have I spent at the Royal Mint?" | Works: £3,787.45, each order once, the Royal Mint's own receipts only | Refused at first (search); then 8,820.4, each order twice and the bank alert. Now a plan counts one thing once (D398), its total is named for the value read, a question taking minutes is waited for, and threads no answer named show their first question |
| AIP Logic | As AI-backed properties | Works | Derived types now named for one (Message), titled by name or subject, with a usual time |
| Agent Studio | An agent with a brief and the mailbox; "how much did I spend at John Lewis" | Works: £349. Action types not exercised (acme has none) | Its pipeline tool was shown by its key |
| Evaluations | Three objects kept as checks of Amount paid, run on main; a Royal Mint answer kept as a check of Ask and run | Function checks: 3 of 3 right. Ask check ran | A run of Ask checks compiled every question in one request (minutes each with Claude): now in the background, results as each is checked. Plans are compared by meaning, so rewording what to read is not a change |
| Document intelligence | — | Not checkable here: documents are read by the import worker, which loads into the warehouse | — |
| Sovereign deployment | — | Not checkable on a laptop | — |
| Automate | Pages load | Not exercised | — |

Every page in Explorer, Clones, Studio, Scenarios, Governance, Ontology, Files, Siloes and Connect was opened: none failed to
load or answered with an error. Still to do by hand, on the hosted test cell: D384, D385, Import Silos, document
intelligence and the Object Index; Actions against a writable system; Quiver, Vertex, maps, ML and Automate as tasks, not
pages; and searching an object's text in Explorer, which is a gap.

## Beyond parity: the most important data app (D399–D406)

Tommy, 2026-12-01: "turn this into the most important data app thats ever existed. work through each one sequentially.
also add a network affect for connectors. in non secure enviroments only". In this order:

1. **D399 Speed:** the fast model first and the strongest where it matters, what was read kept briefly, text read side by
   side, the vocabulary cached, the plan shown while it runs. *Built.*
2. **D400 Silo builds the table itself:** a connection whose text holds records (receipts) gets a kept, deduplicated type
   of them made and kept current without anyone asking, so the second question is instant and covers everything. *Built.*
3. **D401 The evidence at once:** amounts with their currency; the records behind a figure under it, each opening its
   source. *Built:* totals in their currency and never across currencies; the records behind a figure listed under it in
   Ask, each opening its page. A row of a table kept from text opens that row, not yet the email it was read from.
4. **D402 One box that searches everything:** text and meaning from the search at the top of every page. *Built:* titles
   in any case, the words in each record's text where its system can search them, meaning where an index holds it, and
   the person's files, in one box; Explorer searches titles and text at once. This closes the "searching an object's
   text in Explorer" gap, for systems that can search their text.
5. **D403 Proven on real systems:** a real mailbox, write-back to a real sandbox, kept tables, the Object Index and documents
   on the hosted test cell. Needs Tommy's accounts.
6. **D404 Works without Claude:** a model on the customer's own hardware for questions and text, proven by the checks.
   *Measured 6 Dec 2026:* `npm run try` takes `SILO_TRY_SELF_HOSTED_URL` (any OpenAI-compatible server, such as Ollama)
   and routes every model role there, nothing sent to Claude or a cloud. With qwen2.5:7b on a 16 GB Mac, against the
   Harrowgate benchmark: what the engine works out was untouched (types 12/12, joins 21/21, titles 9/9, dates 11/11,
   money 8/8, yes/no 2/2; the unprompted scan found 4 of 4 planted problems), but questions answered were 0 of 27
   (Claude: 26 to 27 of 27). The plans a 7B model writes name metrics and links that do not exist, or join nodes the
   plan lacks, and three calls ran past their time. So questions need a far larger model than a laptop runs: the next
   check is a 32B to 70B open model on the customer's own GPU server, through the same self-hosted route.
7. **D405 The first five minutes:** a mailbox in one click, the plan's limits said before a form, first questions written
   from the person's own data. *Built:* first questions from the person's data, and the plan's limits before a form. A
   mailbox in one click: decided 6 Dec 2026, catalogue Gmail and Microsoft 365 connectors with Silo's own applications;
   waits on Silo registering them and Google's verification (spec amendments, D405).
8. **D406 The connector network effect:** in non-secure environments only, a connector one organisation builds joins the
   catalogue for every organisation in them; never in a sovereign or secure cell. *Built:* commercial cells only; public
   web APIs only, never one naming the organisation or a private address; one per system; no author named; a super
   admin's switch and per-connector withdrawal.

