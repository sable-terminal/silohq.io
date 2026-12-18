# C.H.A.O.S: how Silo establishes relationships

**Confidential.** Do not publish or describe the method outside Silo: a patent application is being considered. The
controlling specification is Tommy's "C.H.A.O.S full specification" (v1.1 of 17 December 2026, amended on ENG-636),
consolidated as the Confluence engineering record "C.H.A.O.S. Engine — Engineering Specification v1.2"; requirement IDs
(CH-nn) below are the specification's. Where this document and the specification disagree, the specification wins and
the conflict goes to Tommy. Tommy's decisions after v1.2 (no proof gate, invariant 4) are on ENG-636 and noted on the
Confluence page.

## The principle

Tommy, 17 December 2026:

> **Discover probabilistically. Validate deterministically. Learn continuously. Evolve safely.**

- **Discover probabilistically.** When a system connects, C.H.A.O.S proposes relationships from every signal it has and
  scores them. A score decides what is tested first, never what is trusted (CH-30, CH-31).
- **Validate deterministically.** When a question needs a relationship, the AI follows the map and a fixed engine tests
  each link against the source records before any value crosses it (CH-50, CH-53). The pattern predicts where to look;
  each record proves its own value (CH-61, CH-63).
- **Learn continuously.** Every independent test moves the map; repeats, copies and Silo's own predictions never do
  (CH-34, CH-35, CH-71). Silo learns the mechanism that links one kind of record to another and reuses it (CH-78,
  CH-79).
- **Evolve safely.** A change in what Silo knows flags what depends on it; read-only work may follow a validated
  relationship within its owner's limits, and everything else waits for a person (CH-75, CH-80 to CH-87).

## Decisions

All on 17 December 2026, recorded on ENG-636:

- C.H.A.O.S is adopted entirely: it is how Silo establishes relationships. There is no proof-of-concept gate;
  measurement runs as part of the build. The baseline for comparison is commit `8e750898`, the last before C.H.A.O.S.
- **D441** amends D408. Confident links are no longer applied as fact: they enter the map as Inferred and are validated
  on first use. Links D408 had already applied are held as Inferred until validated.
- **Invariant 4** (product requirements): "exact resolution only" stays for declaring two records the same entity. The
  D408 sentence becomes "Links are proposed by C.H.A.O.S and used as fact only once validated against source data
  within their scope, or confirmed (D441)."
- CH-78 and CH-79 (learning the mechanism, along routes) and nine further capabilities (stages 4 to 8 below) are
  decided. "Answer now, prove in the background" and the rules for asking people stay proposed.

## Architecture

### The map sits beside the ontology

The ontology stays the authoritative model (CH-01). The map holds what Silo believes and why:

| Table | Holds |
|---|---|
| `ontology.relationship_patterns` | One row per pattern: the holder's field and the key it refers to, in which systems; how values are compared; the expected cardinality; the state; the stale flag and its cause; confidence and the independent counts behind it; how it was discovered; the latest passing validation; who confirmed it. |
| `ontology.relationship_evidence` | One row per test or decision: its kind and outcome, the counts it found, the new independent counts it added, whether it covered the whole population, what it covered (connector versions, schema, when), each test's result, and keyed fingerprints of the records it tested. Counts and references only, never values (CH-93). |
| `ontology.relationship_pattern_events` | Every change of state, stale flag or confidence, with its cause and the evidence behind it (CH-76). |

A pattern is the mechanism, not an instance (CH-05): "inspections hold the supplier's code in `supplier_cd`", never
"inspection 17 belongs to supplier 4".

### States

Discovered, Inferred, Validated, Confirmed, Rejected; stale is a separate flag (CH-10, CH-11).

| Origin | Starts as |
|---|---|
| A declared foreign key | Confirmed: deterministic, no uncertainty added (CH-21) |
| A link a person declared through ontology governance | Confirmed |
| Found from the values, credible (D408's rule) | Inferred, and materialised as a link type so questions can follow it |
| Found from the values, not credible alone | Discovered, left for a person or for an investigation |

Only Validated (within its scope) and Confirmed links are used as fact (invariant 4). Confirmation is a person's act
under `ontology.confirm` (CH-13); a score never confirms (CH-12).

### Validating as it goes

Every answer, saved view, app and Cron runs through the executor. Before it reads anything, the executor asks the map
for the standing of each link the plan crosses:

1. Confirmed, or Validated within scope and not stale: used.
2. Otherwise the engine tests it now, within the question's time bound, and the answer waits for the result.
3. A link that fails is refused, saying what was found ("212 of 1,000 values matched"); compile tells the model and it
   tries another route. A link that cannot be tested (a system down, too few values) is refused as unchecked, and its
   confidence is not lowered (CH-98).

The answer's lineage records, for every hop, the validation it relied on (CH-110).

### The validation engine

Deterministic: the AI proposes, the engine runs and records (CH-53). Version 1 tests, in order:

| Test | How |
|---|---|
| Existence | Both fields are read now from the systems as they are. |
| Match rate | The holder's distinct values across the whole object (grouped at the source where it can; where they cannot be had, both ends of the values in sort order), at most 1,000 spread evenly across them, are looked up in the target system by an `in` filter: exact containment for each value tested, not containment in a sample of keys. Never one end alone: stage 4 found that values in another format sort together, and a read from the other end never meets them. |
| Uniqueness and cardinality | Each value found must match exactly one target record; the holder's values being all different makes the link one-to-one. |
| Coincidence | Whole numbers count only where the field's name says what they refer to; a few short codes need to be distinctive (D408's rules). |
| Coverage | Whether the whole population was tested. A sample adds evidence; it is not proof of a universal rule (CH-51). |

Outcomes are pass, fail, or not enough evidence; the last never counts as a pass (CH-55).

**Independence (CH-34).** Each tested value is fingerprinted with the organisation's keyed hash (purpose
`relationship_evidence`, held by the credential service). Only values never tested before add to the counts;
re-testing the same records adds nothing to confidence. A test's verdict stands on everything it read now: its exact
lookup in the target is not discovery's containment in a sample of keys. (Stage 1 first required a first validation
to stand on new values alone; stage 4's measurement found that left a link from a large table to a few hundred keys
unprovable, since discovery had already seen every value there was, and it was changed.)

**Confidence (CH-32, CH-33).** The probability, from all independent values tested, that at least 90% of the holder's
values are keys of the target (a uniform prior, as D408 and D75 compute it). A pass needs that probability at 0.9 or
above from ten or more independent values, or the whole population tested; a fail is that probability at 0.1 or below.
These are D408's existing thresholds, configurable; the specification leaves the final values open until measured.

### Following the map (stage 2, ENG-638)

- **In the background (CH-23).** When a derivation's proposal is merged, a background job, as the person who connected
  the system, ties each inferred ontology route to its pattern and tests the links still to be tested (the strongest
  fifty), so most are proven before anyone asks.
- **People (CH-13, CH-111).** Anyone who sees the ontology reads the map ("What Silo understands": a link's check, its
  evidence and history) and may dispute a found link, which marks it stale until tested again. A person with
  `ontology.confirm` confirms or rejects it; the decision is the evidence. Declared links are changed in the ontology,
  not here.
- **Answers (CH-60, CH-110).** "Where it came from" names each link an answer followed and how Silo knows it: declared,
  checked against the data (and when), or confirmed by a person.
- **Found links (CH-40 to CH-43, CH-65).** A link found but not in the ontology (left for a person by D408's rule) is
  offered to the model as a found link. A plan that follows one carries its definition; the planner follows it and the
  executor tests it first. The map refuses a found link it does not hold under that id, so a plan cannot invent a join.
  When the model's second route also fails, the refusal names both links and what was found.

### Learning continuously (stage 3, ENG-639)

- **Out of date (CH-77).** Connector maintenance's re-check tells the map what changed at the source (an object
  removed, a field renamed, a type or meaning changed): each found link with an end there is marked stale, with the
  cause, and tested again in the background. Every re-check also re-tests the connection's proven links on a fresh read,
  so a falling match rate is found. A declared key is the source's own and is not made stale here.
- **Failures examined first (CH-73, CH-74).** A test that would fail looks for a shared cause by the holder's
  low-cardinality fields (from its profile, up to three, at most 50 values each). Where one group holds the failures and
  every other value holds by the same rule, the link stays proven, its rule keeping the exception as a field and counts;
  the group's value never leaves the read. Finding that group's own link is stage 5.
- **Dependants (CH-75, CH-87).** A link's detail lists what uses it through the ontology. When a proven or confirmed link
  stops holding (a failed test, a rejection, a source change), the owners of what uses it are told
  (`relationship_devalidated`). Anything that reads across it is refused by the executor until it holds again, so a
  Cron or app built on it cannot act on it.
- **Undo (CH-76).** A person's latest decision on a link (a confirmation, a rejection, a dispute) can be undone: one's own
  dispute by them, anything else by one who may confirm the model. Evidence is never removed; the undo is recorded.
- **What to test next (CH-36, CH-72, decided idea 8).** Background tests take stale links first, then rank by what a test
  teaches (the most uncertain, the least tested), bringing forward a link like one already proven (the same key, or the
  same holder field name). Use never enters the ranking, and the ranking never changes confidence.
- **Moved:** checking records as they arrive through the change stream is stage 8; staleness from permission changes is
  stage 9, with markings on evidence.

### Measured (stage 4, ENG-640)

- **The benchmark scores the map.** Each report (`app/web/tests/benchmark`) classes every link found from the values
  against the joins a person would draw. It compares two sets. *Before*: what D408's rule used as fact, meaning every
  confident link applied to the ontology. The derivation is unchanged, so these are the links the baseline applied.
  *Now*: validated or confirmed, and not stale. A link between two fields that hold the same key (a non-conformance's
  batch and an inspection's batch, each batch inspected once) joins the right records through that key. It is counted
  apart, not as wrong. `--links-only` measures this without the scan or the questions, so it costs no Ask tokens.
- **The trap company.** Tarnwick Engineering is synthetic, with fictional names and no questions
  (`tarnwickCompany.benchmark.ts`). Its traps:
  - a drawing reference that is a part number only in the first 5,000 batches (a sample that misleads);
  - test-station codes that coincide with store codes;
  - a catalogue that declares item codes unique but holds each one once per site;
  - one supplier writing its own catalogue numbers where the others write part numbers (a true link with an exception).
- **The DCL acceptance test** (`app/server/tests/services/chaosDcl.test.ts`) covers the specification's checklist on
  synthetic systems: every value matches the known DCL; gaps are shown, never guessed; each value names its source and
  route; a group following a second pattern is separated; a source change is detected and the DCL flagged; a second
  DCL reads less; a reader without one system's access learns nothing of it; a wrong high-confidence link is caught.

Results on 18 December 2026, on the local test Silo (the existing companies in their legacy renderings):

| Company | Before: true / same key / wrong | Now: true / same key / wrong | Wrong rejected | Right rejected |
|---|---|---|---|---|
| Tarnwick (traps) | 2 / 0 / 3 | 2 / 0 / 1, one kept with an exception | 2 | 0 |
| Harrowgate | 22 / 2 / 1 | 22 / 2 / 1 | 0 | 0 |
| Brackenridge Water | 26 / 1 / 0 | 28 / 1 / 0 | 0 | 0 |

Brackenridge's two extra true links are ones D408 left for a person; the map tested them in the background.

**What measuring changed.** Two flaws in stage 1's engine, both fixed here:

1. A first validation had to stand on values discovery had not seen. That left a link from a large table to a few
   hundred keys unprovable, because discovery had already seen every value there was.
2. The test read one end of the holder's values in sort order. Values in another format sort together, so a trap
   whose bad values sorted first ("DRG-", "KX-" before "PN-") passed. Run first, the trap company scored 2 wrong
   links used as fact, 1 rejected, and no exception.

A test now reads the holder field's distinct values across the whole object, grouped at the source where it can. A
source that cannot group is read whole by the engine, within its row bound and 30 seconds; past either, the test reads
both ends of the sorted values. Over 1,000 values, it tests 1,000 spread across them. The evidence records which
method was used.

**Still accepted, known.** Two wrong links are still used as fact:

- Tarnwick's test-station codes: every one is a store's code.
- Harrowgate's source-list approval date matched to the supplier's approval date. In the legacy rendering both are
  digit strings in fields of the same name.

The values cannot tell either from a key; the meaning can. That is stage 6 (typed meaning). No threshold was changed
or invented. Not measured here: real customer systems, and scale (stage 11).

### Learning the mechanism (stage 5, ENG-641)

- **Key transforms (CH-78).** Silo learns how the same key is written in two systems: a prefix added or dropped, zero
  padding, a check digit (GS1 mod 10 or Luhn), case. It learns each side's format from the values, so a key converts
  both ways deterministically (`utils/keyFormat.util.ts`). Discovery tries this only where exact matching fails, by the
  same rule as an exact match (D408's containment and credibility), from ten or more values. A format holds where 90%
  of a side's values fit it; a value that does not fit converts to nothing, so it is a gap, never a guess.
  - Never one prefix swapped for another: two numbered code families ("ST-07", "PN-0007") overlap by chance in any run
    of numbers.
  - A side that writes bare numbers counts only where the field is named for the key, as whole numbers do in an exact
    match.
  - The transform is kept in the pattern's rule (`compare: transform`) and on the route (`key_transform`). Validation
    looks each value up as the target writes it.
  - Questions, the object view, an action's blast radius, a revert's re-pointing and the scan's reach all compare keys
    through it, in both directions. A transformed join is never pushed down to the source or the Warehouse.
  - The map refuses a found link a plan carries with a different transform.
- **Keys of several fields.** A target's declared two- or three-field key (a site and its local number), where no
  one of its fields is a key alone, is matched to the holder's fields whose values it nearly all holds (90%, as a
  single key). The tuples are then judged by the same rule. Whole-number parts count only in fields named for them.
  The route keeps the extra pairs (`extra_key_fields`). The executor compares whole tuples and reads a side by its
  first field, keeping only records whose whole key was asked for. Within one system, an action's blast radius follows
  them field by field. Through another system it says it could not follow them, never counting by one field. The
  scan's reach does not use them.
- **A group keyed in another field.** Where a test finds a link holds except for one group (stage 3), that group's
  records are read and their other profiled fields (up to 20) judged against the target's keys: exact, then written
  differently. A field that holds by the engine's rule becomes a condition in the pattern's rule, for example
  "records whose supplier is SUP-010 hold the key in vendor_part". The group's value is held in the model, as a code's
  meaning is; the evidence holds counts only.
  - The condition is returned with the link's standing. The executor keys that group's records by their own field,
    reads it with the holder, and reads both fields when finding the holders of a key.
  - A kept answer is keyed by the conditions applied. The Warehouse does not answer across such a link.
  - When the group no longer fails, the condition is dropped.
- **Proven chains (CH-79).** After an answer, the executor keeps each path of two or more links it crossed from the
  root as a chain on the map (`ontology.relationship_chains`: ids and counts). It notes whether following the chain
  may give several records for one (a hop from a key to its holders, or through a junction) and counts each use. A
  chain stands while every link in it stands: declared, confirmed, or validated and not stale. Compile names the
  chains that stand, and whose every link and type the reader sees, on the type they start from. The model then
  reuses the route rather than finding it again. Each record is still checked as it is followed (CH-63). Chains are
  not materialised: that needs consent and is not built. "What Silo understands" lists them.
  - Not yet: checks of a chain as a whole for meaning and time (stage 6). Permissions are checked per reader, as for
    any link.
- **Hierarchies.** Discovery does not link a record to its own object, so a hierarchy arrives as a table with two
  links into the same key (a bill of materials: an assembly and its component). When one of them is proven, the map
  reads the pairs and measures the hierarchy: the deepest path, up to 50 levels (the bound the workspace pipeline's
  traverse walks, now shared in `utils/hierarchy.util.ts`), and the loops. A link from a table to itself, where one is
  in the ontology and validated, is measured the same way. The measure goes in the pattern's rule and evidence, in
  counts. Compile says how deep the link goes and whether it loops. A question still follows one level per hop of a
  plan; walking to every level is the workspace's traverse.
- **Measured (18 December 2026, local test Silo).** Tarnwick gained two true links that only a mechanism finds: goods
  receipts writing the part as a bare number, and batches stored at a site's bay. Both were found and validated, one
  converted and one by both fields. The four earlier traps stood as in stage 4.
  - Wrong links used as fact: 3 before (D408), 1 now (the coinciding station codes, for stage 6).
  - True links used as fact: 4 of 4. Right links rejected: none.
- **The object view** crosses links as an answer does. It asks the map where each inferred link stands, shows one that
  does not hold as refused (saying why), and applies learned conditions. It did not check before; this was a gap since
  stage 1, now closed.

### Where it lives

The map, the engine and discovery are the ontology service's (`services/ontology/relationshipMap.service.ts`,
`relationshipValidation.service.ts`). The executor holds the gate; compile holds the retry and shows the model which
links are proven. Nothing is copied: values are read at the source, judged in memory and dropped.

## Stages

Each stage is an ENG item under ENG-636, built and tested in order.

| Stage | Principle | What it builds | Requirements |
|---|---|---|---|
| 1. The map and validation on use | Validate deterministically | The map, states, evidence with independence, the engine, the executor gate, compile's retry, legacy links held as Inferred, D441 and invariant 4 | CH-05, 09 to 13, 21, 30 to 35, 50 to 55, 60, 61, 63, 98 |
| 2. Following the map | Validate deterministically | Route search over Discovered candidates when no proven route exists; "no route" answers naming what was examined; background validation; suspected links labelled in answers; each value's source, route and validation shown; disputing or stating a link | CH-14, 23, 40 to 43, 62, 64, 65, 67, 110, 111 |
| 3. Learn continuously | Learn continuously | Staleness from drift, connector versions, permissions, disputes and a falling match rate; dependants flagged and dependent writes paused; history and undo; failures examined and patterns split; similar patterns start higher; records arriving through the change stream checked against their patterns; background tests chosen for what they teach | CH-36, 70 to 77, 87 |
| 4. Measured | All | A benchmark company with planted traps; wrong links counted; the DCL acceptance test; the evidence tests; comparison with the baseline commit | Testing and acceptance |
| 5. Learning the mechanism | Learn continuously | Key transforms and composite keys; conditional routes; proven chains as shortcuts validated end to end (meaning, cardinality, row multiplication, time, permissions), keeping their constituents' lineage; a shortcut reuses the planning, not necessarily skipping the joins, and is materialised only with consent; recursive patterns such as bills of materials with quantity, revision, bounded depth and cycle checks | CH-78, 79; v1.2 item 6 |
| 6. Meaning and time | Validate deterministically | Structural truth, business meaning and applicability told apart; each pattern's typed meaning, direction and authority, matched to the question's and never substituted; effective interval, recorded time, validation time and supersession, resolved at the business time asked about; historical truth is not staleness, and unknown history is said | v1.2 items 1, 2 |
| 7. Discover from everything | Discover probabilistically | Joins already written down (query history, report definitions, integration mappings); signed vendor schema packs; documents, screens, co-occurring events and corrections as signals; fingerprint-indexed discovery past D408's limits; a scorer that learns per organisation, with a base trained on synthetic companies only | CH-20, 22, 24; decided ideas 3, 5 |
| 8. Findings and proof | Evolve safely | Failures raised as findings, told apart from outages, expected exceptions and uncertain inference; an evidence manifest per answer that distinguishes historical replay, current revalidation and the differences between them; routes validated before anyone asks, from requirements, roles and workflows, with change events checked under budgets and backpressure, detection lag measured | v1.2 items 4, 7, 9 |
| 9. Wherever the data lives | All | One map and one evidence format over live systems, the Object Index, the Warehouse and customer warehouses; copies counted once; markings on patterns and evidence; confidence shown only to those who could see its evidence | CH-15 to 17, 90 to 95 |
| 10. Evolve safely | Evolve safely | Workflow updates triggered by validated relationships, with both checks, owner limits, versions, rollback and notices; ENG-617 amended to match | CH-80 to 87 |
| 11. At scale | All | The 100-system, five-hour run; the scale milestones (paid capacity needs Tommy's approval) | CH-100 to 108 |

## What stays open

Thresholds and sample sizes by use, evidence age, relevance caching (CH-08), strength (CH-18), route scoring beyond
the weakest link (CH-37), budgets per investigation (CH-105), and whether a user may see suspected links outside an
investigation (open decision 8). None is invented here; each waits for measurement or for Tommy.
