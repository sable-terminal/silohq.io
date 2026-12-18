# Silo depth programme

Tommy, 2 December 2026, after the Harrowgate demo:

> You own a company, it's huge. You've got eroding margins, inefficiency everywhere hidden in hundreds of systems.
> Silo is to be something you can plug in, highlight those inefficiencies, and fix them from a single place. It should
> let you find anything by asking in human language, build any app to track and act on any metric or metrics,
> automatic ontologies and understanding, and create a digital twin — not a likeness, a twin of every single piece of
> information you have access to — and present and fix it from a single place, in language and robustness that both an
> apprentice and a genuine analyst can understand. It must be wide but it must also be deep.
>
> I want to keep the Ask, I want automations, I want every change to be reversible, and everything we have I like. But
> it needs to go further and deeper. I don't want an AI wrapper, I want Palantir but cheaper, faster and better.

## Why this programme

The demo answered well only because the setup was done by hand: the connectors written from the data files, nine
links across systems and seven titles declared, and the data changed around two weaknesses (a trace that followed every
build and hit the 1,000-key bound; search that matched "bolt" but not "Bolts"). That is the work Silo itself is meant to do.
This programme makes Silo do it, and measures that it does.

## Principles

- **Not an AI wrapper.** The engine understands and computes: types, links, meanings, figures, findings. The AI explains,
  proposes and asks. No figure is the model's arithmetic; no understanding is a guess nobody can see the evidence for.
- **Keep everything.** Ask, Actions, Crons, Studio, pipelines, the AI FDE, undo. Every change Silo makes or proposes stays
  previewed, approved, receipted and reversible.
- **General, never per scenario or industry.** A gap is a missing building block, fixed for every company at once.
- **Says what it does not understand.** The twin covers everything Silo can reach, with how sure it is of each part; where
  it is unsure it asks a person, and never presents a guess as fact.
- **Measured.** The benchmark (D407) runs after every item; each item says what it moved.

## The benchmark (D407)

`app/web/tests/benchmark/`: one fictional company (Harrowgate Precision: ERP, quality system, MES; about 3,500 builds and
33,000 traced parts) in two renderings of the same business:

- **clean**: a modern database: readable names, typed dates, primary, unique and foreign keys inside each system declared.
- **legacy**: an older one: abbreviated upper-case names, dates as YYYYMMDD text, Y/N flags, decision and status codes,
  failure modes in a code table, vendor names in capitals; primary keys only, nothing else declared.

Each run takes a fresh organisation, connects the three systems as a person does (address and token; Silo's own probe,
tests, confirm, activate, automatic types) and does nothing else. It then scores:

1. **Understanding**: tables made types; the joins a person would draw, inside and across systems; titles a person can
   read; dates, money and yes/no fields recognised.
2. **Answers**: 27 questions in a person's words (look-ups, totals, trends, traces across systems, awkward wording, and two
   that need computed values), each marked against the right answer computed from the company: right, wrong, refused or
   not understood, with the time taken.
3. **Steps a person took**, and anything Silo left for a person to review.

Run: `node tests/benchmark/accounts.benchmark.ts` once, start the Silo with `SILO_TRY_ACCOUNTS_FILE` naming
`tests/tryData.local/benchmark/accounts.json`, then
`node tests/benchmark/run.benchmark.ts [--company harrowgate|brackenridge|tarnwick] --rendering clean|legacy [--links-only]`.
Reports land in `tests/tryData.local/benchmark/`. Since ENG-640 each report also scores the relationship map (C.H.A.O.S):
wrong links used as fact before (D408) and now; `--links-only` measures that without the scan or the questions.

**A second industry (D417, 3 December)**: Brackenridge Water, a fictional UK water utility: finance (suppliers, items,
orders, goods received, contractor jobs), assets (sites, plant, work orders, goods-in inspections, defect notices) and
customers (2,400 accounts, premises, a register of 65 meter batches, meters, complaints), in the same two renderings (the
legacy one with a severity 1 to 3, category codes, an open job's completion as zeros). Four planted problems: a meter
batch that reads high reaching about 400 customers, a contractor later each month with jobs stalling, a chemical's price
creeping, a valve maker failing goods-in. 25 questions in a utility's words, anchored to dates in the data.

**The setup questions** are answered as the person setting the system up would, knowing their business: a code's true
meaning where Silo's suggestion is missing or wrong (counted as a correction), a link yes where it is a join a person
would draw. Every example the naming and planning prompts give is from a line of business in neither company: until 3
December they were Harrowgate's own tables, columns and codes, which flattered its legacy results before that date.

Still to add: a SAP-shaped rendering; paraphrase sets (the same question three ways must give the same answer); scale
runs (a million traced parts); systems reached through the agent as databases, and connectors written by the builder
from the systems' own documentation.

### Results (2 December 2026, on a test Silo)

Answers are out of 27, from one run each. Ask plans each question afresh, so a run can move one or two questions
either way (D413 measures that with `--repeat`).

| After | Clean | Legacy | What changed |
|---|---|---|---|
| Nothing (baseline) | 8 | not run | The ERP got no types at all: its unique lot number was proposed as a match key. |
| D407 fix | 19 | 7 | Every table a type. Joins across systems 0 of 10 in both; legacy understood no dates, money or flags. |
| D408 | 21 | 12 | Every join found: clean 21 of 21, legacy 22 of 22. |
| D409, D410 | 20 | 16 | Legacy dates, money and flags understood; titles 9 of 9 and 8 of 10. |
| D412, D413 | 24 | 15 | The bolt-lot trace no longer refused; "before 1 December" keeps the 30th. Legacy understanding complete. |
| Setup questions (D409) | 23 | 22 | Silo asked 7 and 21 questions while setting up (codes and abbreviations); each confirmed as suggested. |
| D415, the enum's meanings, every filtered branch | **26** | **25** | Shares asked ("what share failed"); "failed" read as "rejected"; a trace with two filtered branches leads from the narrow one. |

| The scan's reach, names, "each" as the subject (3 December) | **27** | **25** | The scan finds all four planted problems, nothing else raised. |
| Neutral prompts; the person answers setup questions knowing the business; D413 to D417 (3 December) | **27** | **27** | Silo asked 7 and 21 questions; the person corrected its suggested code meanings in 0 and 4. |

**Brackenridge Water (D417, 3 December)**, out of 25:

| Run | Clean | Legacy | What it showed, and what changed |
|---|---|---|---|
| First, on the code Harrowgate had shaped | 18 | 16 | Understanding: 15 of 15 types and joins inside, 9 of 11 across; the scan found 4 of 4 (clean) and 3 of 4 (legacy, its severity codes never named), with 51 other findings each. Silo's AI left most legacy codes without a meaning. |
| After the fixes it showed | **21** | **23** | Understanding complete in both (joins across 13 of 13, titles 15 of 15, money 7 of 7). The scan finds 4 of 4 in both, with 6 other findings each: overdue work orders by site, true but secondary. Silo asked 7 and 32 questions; the person corrected its suggested meanings in 0 and 5. |

What the second company showed, all fixed in general terms: links of a few codes left for review were never put to the
person (now asked during setup); the scan raised every asset a late contractor touched (now a subject must stand out
beyond chance, or carry a fifth of everyone's lateness, and overdue records must gather under the key); "each month" was
counted day by day (a plan now groups a date by its month); "still open" on records with only a completion date was asked
back; a repeated description titled work orders; compensation was not money; a lot named on a notice of any item reached
nothing because the meters name their lots in a register (the reach now follows a lot by its value); and Silo's AI
suggested too few code meanings.

**The scan (D414), unprompted, in both renderings: all 4 planted problems found, nothing else raised** (3 December):
the bad bolt lot (NCR-0403's lot reached 80 build parts, 80 builds and 8 field returns, for 7 customers: exactly the
company's own figures), Hoshida's lateness, the housing's price creep and Calder's failures. Earlier, 3 of 4: Hoshida's
lateness (late against plan), the housing's price creep, and Calder's failures at goods-in, each about the right
supplier or part with its figures. Not yet: the bad bolt lot reaching customers, which needs a pattern that follows a
problem record through its links (reach).

What is left: answers that move between runs (a question can be planned two ways on two askings; the Claude routes take
no temperature; a standalone question now keeps its plan for eight hours, so it is answered the same way within that
time). Brackenridge's misses on 3 December: an average of days between two dates (B09: no plan can compute a difference
of two dates yet); a share across a link (B24: what share of each meter model's meters have had a complaint, refused at
the bound of 1,000 keys a hop, or not planned); and, clean only, a code searched in the wrong property (B05) and
"Ryedale", which is also a district, read as an area (B22): planning choices that went the other way in the first run.

## The order

| Item | What | Why |
|---|---|---|
| D407 | The benchmark | The measure of "plug in and it works". |
| D408 | Links across systems | Silo proposes joins between systems from the values themselves (a field whose values are another system's identifiers or unique keys), with the evidence, for a person to accept; today it never proposes one. |
| D409 | What fields mean | Dates held as text, Y/N flags, decision and status codes and their labels, money and its currency, quantities, plan-versus-actual pairs (promised and received), code tables joined to their descriptions. |
| D410 | Titles people read | A title for every type, composed from its links where no column reads well ("GB-40 · Helical gear 32T"). |
| D411 | The twin's map | Every system, table and field: understood, guessed (with evidence) or unknown; what Silo needs a person to confirm, asked in plain words, the next step marked. Built 2 December for each system (what each column means and how Silo knows; questions waiting); the organisation-wide view built 3 December (Ontology, What Silo understands: every system, how the systems connect and how Silo knows each link, the types linked to nothing, the questions waiting). |
| D412 | Ask at real volume | A trace starts from what it was asked about, so a hop carries only the keys it needs; bounds that hold at a factory's volume. |
| D413 | Wording | Plurals, stems and synonyms from the company's own vocabulary; the same answer to the same question however it is worded. |
| D414 | The scan | Silo finds what is going wrong without being asked, from general patterns over the meanings D409 gives: plan against actual, figures drifting, concentration on one source, leakage between ordered, received, invoiced and paid, bottlenecks and rework (process mining), outliers against their peers. Each finding ranked in money, with its evidence, in words for an apprentice and figures for an analyst. |
| D415 | Measures with a condition, and shares | A count or total of only the records meeting a condition, and one measure as a percentage of another, per group: "what share of each supplier's inspections failed". Built 2 December. |
| D416 | From finding to fix | A finding becomes an app that tracks it, a Cron that watches it and Actions that fix it, built by the AI FDE as proposals a person approves; every change reversible. Built: watch it (2 December); Fix it (3 December): the finding is described to the organisation's AI FDE as a use case, whose build now drafts an app that tracks it and Actions that fix it, each checked (Studio previews the app; an Action only on a system that has earned writes) and proposed for a person to accept. Actions write through code maps (on hold to H). Not yet exercised end to end: an Action on a writable system from a finding (the benchmark's systems are read-only), and the app's button bound once its Action is accepted. |
| D417 | Breadth | The benchmark's second industry, and the gaps it shows. Built 3 December: Brackenridge Water; results above. |
| D418 | Real systems | The same measures on real systems (D403's accounts). |

## The scan (D414), in more detail

The point of plugging Silo in: it comes to you with what is going wrong, ranked in money, before anyone asks. It is
built from general patterns over what Silo understood (D408 to D410), never from a feature per industry:

| Pattern | Reads | A finding |
|---|---|---|
| Plan against actual | a planned date and an actual one on the same records (promised and received, due and done) | a supplier, carrier or line whose lateness is rising, or above its peers; the value of what was late |
| Drift | an amount per unit over time, by item and by party | a price creeping up; what it cost over the first price |
| Outcomes | a pass or fail, accept or reject, by party and item | a supplier failing more than its peers; what the failures held |
| Concentration | the sources of each item (approved lists, or who delivered) | items with one source, weighted by spend and lead time |
| Leakage | ordered, received, invoiced and paid, across linked types | quantities or amounts that do not reconcile |
| Overdue | open records past their planned date | what is overdue and its value |
| Flow | status and time fields (process mining, D234) | where work waits, and where it loops back |
| Reach | a bad lot, batch or record traced through links | everything it reached: builds, customers, returns |

Every figure is Silo's; the AI writes each finding in words an apprentice follows, and the analyst opens the plan, the
records and the reconciled totals behind it. A finding becomes the fix (D416).

**Measured**: the benchmark company has four planted problems (a bad bolt lot reaching customers, a bearing supplier
getting later, a housing price creeping up, a supplier failing goods-in). The scan passes when it finds all four
unprompted, near the top, in both renderings, with nothing invented.

## Gaps found on the way

- **Conditional measures and ratios**: a plan could not count only some of a group's records, or divide one figure by
  another, so "what share of each supplier's inspections failed" (Q27) could not be asked. Built as D415.
- **The same answer every time**: Ask plans each question afresh, so a question right in one run can be wrong in the
  next (Q08, Q21 moved between runs). D413 measures it by asking each question more than once.
- **Codes only a person can name** (a usage decision A, C or R): Silo should ask, in plain words, and keep the answer
  as the field's code map.
- **Composed titles**: a line on a bill of materials reads as its product and part ("GB-40 · Helical gear 32T").
- **Differences of two dates** (D417, B09): "how many days after the target date, on average" needs a measure over a
  computed value; a plan cannot compute one yet.
- **Shares across a link** (D417, B24): "what share of each model's meters have had a complaint" counts the meters
  holding at least one linked complaint; the planner follows 2,457 keys and refuses at its bound of 1,000.
- **Secondary findings**: with a contractor late everywhere, overdue work orders gather by site; true, but the cause is
  the contractor on another type. The scan does not yet say that one finding explains another.
- **Silo's AI and codes**: with neutral prompts, of the 32 questions Silo asked setting up the utility's legacy systems
  (names and codes) the person corrected its suggested code meanings in 5, and of the factory's 21 in 4; the rest were
  confirmed as suggested.

