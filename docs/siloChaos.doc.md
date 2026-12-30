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

On 25 December 2026, Tommy: "agree with all your recommendations" (`decisionsNeeded.md`, D-51 to D-58):
- **D-51 (a):** the connector builder's caching (ENG-663) is measured from the metered cache reads and writes of D-57's
  first step, its ten connectors being real builds; ENG-663 closes when that step has run.
- **D-52 (a): invariant 9 is clarified as proposed on 19 December**, word for word (stage 10 below gives it). It is
  Decided, recorded in `docs/siloSpecAmendments.doc.md`.
- **D-53 (b):** a person's answer about a field name stands for fields of that name in systems connected later, as a
  standing decision under invariant 9: made by someone who may confirm links, listed where they can see and withdraw it,
  each use recorded (stage 12).
- **D-54 (a): containment over rows** as well as over distinct values, with D408's numbers, in discovery and validation;
  the values naming no record are findings, never part of the link (stage 13).
- **D-55 (b):** a pipeline version Silo released on a link that no longer holds is not run: its owner is told and offered
  the version before it. A version a person saved or approved keeps the caution (stage 10).
- **D-56 (b):** the 10 million milestone on one rented VM for a day, about $15, ceiling $25 (stage 15).
- **D-57 (a):** a $100 ceiling for step 1 of the test with connectors Silo writes, ten systems; the full 100 asked again
  afterwards with a ceiling from what step 1 measured (stage 16).
- **D-58 (a):** the Ask layer of the task benchmark on the default route first, ceiling $30; High effort only if the
  default misses tasks High might get (stage 17).

On 27 December 2026, Tommy, on a link's meaning read by Silo's AI: "okay but we need to let a user fix it if its wrong
make the fix easy and not treat it as 100% unchangable fact" (ENG-788). This amends his 19 December rule that "AI
interpreting a field name is not evidence by itself": a reading is still never the only evidence (the values must hold
first), but a sure reading of a link whose values hold settles its meaning, shown as the AI's and put right by a person
in one press (stage 18).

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

1. Confirmed, or Validated within scope, not stale and with its meaning established (stage 6): used.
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
| Meaning (stage 6) | A link into a field that is not its records' declared key, which Silo reads as a date, time, amount or flag, fails without a record read: its values are each different by chance. Otherwise the evidence says whether the link's meaning is established; that never changes the verdict on the values, only whether the link is used as fact. |
| Time (stage 6) | For a key held once per period, each holder record is resolved at its own date: one period is a match, two at once fail uniqueness, none is unknown history (counted, never a failure). |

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

The values cannot tell either from a key; the meaning can. That is stage 6 (typed meaning), which now holds the first
for a person's word and rejects the second on its meaning. No threshold was changed or invented. Not measured here: real customer systems, and scale (stage 11).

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

### Meaning and time (stage 6, ENG-642)

v1.2 items 1 and 2: structural truth, business meaning and applicability told apart; validity in time.

- **What a link means** (`utils/linkMeaning.util.ts`). Each pattern has a meaning:
  - its role: what the field holding the key calls the record it names ("ordered part", "station");
  - its direction: the holder names the target;
  - its authority, one of:
    - declared: the source's own key, or a link a person declared;
    - person: confirmed, in their own words where they gave them;
    - names: the source's names say it. The field is named for the record or the key it holds (D408's affinity, or the key's name as a word in the field: `installed_part` holds a `part_number`), or, between records of one kind, for one replacing another (`superseded_by`);
    - none: the values alone.

  The authority is worked out from the pattern's ends, origin and confirmation each time, and recorded in every test's evidence. The column `meaning` holds a person's own words.
- **Meaning established before use.** A found link is used as fact only once its values hold and its meaning is established. Where the field names something else (a batch's `station` holding store codes, an asset's `manufacturer_code` holding supplier codes), the values cannot tell a true role from a coincidence. The link is tested, shown as "Needs a person's word", and refused (`query.link_unchecked`, `compile.link_unchecked`) until a person with `ontology.confirm` confirms it, optionally saying what it is. No new asking rules: the existing confirm path (CH-13).
- **A value, not a key.** A field Silo reads as a date, time, amount, measure or flag (its type in the ontology, D409's included), that is not its records' declared key, is unique only by chance. A link into it fails its meaning test without a record read. A declared key may be of any type (a calendar keyed by its day).
- **Never substituted.** Compile tells the model, for every route of every link (declared too), which record names which, in what field and as what. Two links between the same types (the part ordered, the part installed) therefore read differently. A plan instruction says to follow only a link that means the relationship asked about, and to say so where none does. A link one record names to replace another is told as a replacement, not records within each other. Answers name each inferred link's meaning and its authority in their lineage.
- **Records in effect over time** (`utils/effective.util.ts`). Some systems hold one record of a key per period (a part's revisions, each in effect from a date).
  - Discovery finds such keys from declared metadata. There must be one date field named for when a record takes effect (`effective_from`, `valid_from`), at most one for when it stops, and the key a field named for a key or declared in one. The records read then confirm it: some key held more than once, no two periods of one key overlapping.
  - A holder field matching those keys, in records with a usual date (D407's rule), is linked as of that date. The route's `as_of` holds `{holderTime, from, to?}`, and the pattern's rule holds it too.
  - The engine resolves each holder record at its own date.
  - The executor joins each record to the one in effect on its date, both ways, never the latest by default. A dated join is never pushed down or answered by the Warehouse. An action's blast radius says it cannot count one by key, and the scan's reach does not use one.
- **Historical truth is not staleness.** A record resolving to an ended or superseded period is a match. A new revision makes nothing stale, and a re-test leaves the past as it was.
- **Unknown history is said.**
  - A record dated before every period its key has, or between two, joins nothing, and the answer counts it ("for 1 record none was in effect then, so that is unknown and nothing is shown").
  - Some records keep no periods but name when they last changed (`updated_at`, `last_modified`: their recorded time). Where the holder has a usual date, an answer counts the pairs it reached whose record changed after the holder's date, and says those are shown as they are now.
- **Validation time** is each test's, as before (the evidence's `read_at`, the lineage's validation).
- **Two references are not a hierarchy by themselves.** Stage 5 measured a hierarchy wherever a record held two links into the same key. Two fields of one record naming the same kind are now records within each other only where their names say containment (`parent_part` and `child_part`, an assembly and its component). Otherwise they are two roles of the holding record (a batch's planned part and its fitted part). Measuring found this: a batch's two part fields had been reported as "parts within parts, 37 levels deep".
- **A dated link keeps its exceptions.** Its test reads the holder's grouping fields, as a key held once does (CH-73, CH-74). One supplier writing its own codes leaves the rest of the link proven.
- **Not yet:**
  - documentation as an authority (connector manifests carry no field descriptions);
  - report definitions and query history (stage 7);
  - supersession followed to the successor (a replacement is told, never followed by default);
  - periods from effective dates written as text (discovery needs the source to declare them dates).
- **Measured (18 December 2026, local test Silo, `--links-only`).** Tarnwick gained the stage 6 cases: a batch's fitted part beside its planned part, a tool's maker holding supplier codes, and part revisions in effect over periods.

  | Company | Before: true / same key / wrong | Now: true / same key / wrong | Wrong rejected | Right rejected | Waiting for a person's word (true / wrong) |
  |---|---|---|---|---|---|
  | Tarnwick (traps) | 10 / 0 / 4 | 9 / 0 / 0 | 3 | 0 | 1 / 1 |
  | Harrowgate legacy | 22 / 2 / 1 | 22 / 2 / 0 | 1 | 0 | 0 / 0 |
  | Harrowgate clean | 10 / 0 / 0 | 10 / 0 / 0 | 0 | 0 | 0 / 0 |
  | Brackenridge legacy | 26 / 1 / 0 | 26 / 1 / 0 | 0 | 0 | 2 / 0 |
  | Brackenridge clean | 11 / 0 / 0 | 11 / 0 / 0 | 0 | 0 | 2 / 0 |

  - **Wrong links used as fact** across the measured companies: 5 before (D408), 0 now.
    - Tarnwick's station codes wait for a person's word: their values hold.
    - Harrowgate's approval dates are rejected on their meaning, with no record read.
  - **The cost.** Links named for a role are true but not used until a person confirms them, five across these runs:
    - Tarnwick's tool maker;
    - Brackenridge's asset manufacturer and premises' supply zone, in each rendering.

    Brackenridge's were the links D408 had left for a person; stage 5 used them once tested, and stage 6 holds them again. No right link was rejected.
  - **What measuring changed.** Measuring found and fixed four defects:
    - evidence wording too long for the proposal contract, which failed Tarnwick's type derivation;
    - a dated link's test that did not examine shared causes, which rejected a true link with one supplier's exception;
    - two references measured as a hierarchy;
    - a question that kept some of a key's periods, which could call another period's record unknown.

  The stage 6 acceptance cases are in `app/server/tests/services/chaosMeaningTime.test.ts`: two routes with different meanings, revisions at the build date, supersession shown as built, and a known-answer DCL.

### Discover from everything (stage 7, ENG-643)

v1.2 items 3 and 5. Every candidate, whatever proposed it, is still validated against the values before it is used. A
score orders tests; it never decides use.

- **Joins already written down** (`utils/sqlJoins.util.ts`, `services/ontology/writtenJoins.service.ts`).
  - A person who may propose to the model (or an AI FDE acting as one) gives Silo what the organisation's own work
    already joins, through `recordWrittenJoins` (gateway `POST /ontology/relationships/written`, "Add joins written
    down" on "What Silo understands"): a report's or view's SQL, query history, an integration's mapping, a data
    dictionary.
  - SQL is read deterministically: `JOIN … ON a.x = b.y`, `USING`, joins in `WHERE`, aliases, schemas, subqueries in
    scope. A join through a function or arithmetic is not read; a statement that cannot be followed is counted, never
    half-read.
  - Structure only. A literal is never read and the text is dropped once read; the evidence names what wrote the join
    and how often.
  - Each join between two connected objects, one side a key, enters the map as a candidate (origin `written`,
    Inferred): the side holding the key is the one whose field is not a key. A join naming no connected table, or
    between two non-keys, is counted. A table in SQL matches an object reading that table (in that schema where
    written); a mapping or dictionary may also name Silo's own object name.
  - A dictionary's description saying what a field refers to is documentation: the meaning of each link from that
    field is documented (stage 6's documentation authority).
  - Not yet: reading a database's view definitions automatically. Connector manifests do not carry the database's
    catalogue, and the builder's model writes them, so it would not be deterministic.
- **Signed vendor schema packs.** How a vendor's product joins its own tables, from its public documentation, never a
  customer's data.
  - Authored by Silo staff (`schemaPacks.script.ts`) and reviewed by a second person, in Fleet (`fleet.schema_packs`).
  - Signed by Fleet under their own domain (`silo.schema_packs.v1`), carried by each cell's Fleet agent (`carryPacks`)
    and verified by the catalogue before a row is written (`ontology.schema_packs`). A set changed after signing writes
    nothing.
  - Where a newly derived connection holds both ends of a pack's link (tables and fields matched whatever their case),
    the link enters as a candidate (origin `vendor_pack`), its meaning documented by the pack.
- **Fingerprint-indexed discovery** (`services/ontology/fingerprintIndex.service.ts`).
  - When a connection is derived, every field that is or may hold a key is read once (bounded as D408 reads: 5,000
    records per object) and kept only as fingerprints: 8 bytes of the organisation's keyed hash, the evidence's own
    scheme (`ontology.field_fingerprints`, `field_fingerprint_sets` with counts and flags). A key's distinct values are
    kept whole up to D408's bound; a holder's, 1,000 spread across them.
  - A field's containment in every key of every indexed system is then one query, judged by D408's rule from the
    counts (`linksAcross.judgeCounts`, the same judgement split out).
  - Its findings are added to D408's where D408 did not reach a pair (past its 30 other systems and 120 object
    reads); D408's own are never removed, and a declared key is preferred over a field merely seen unique, as D408
    prefers it. Other systems not yet indexed are indexed on a later derivation, up to 120 objects each time.
  - Exact keys only. A key written differently, of several fields or held once per period keeps D408's bounded read.
- **A scorer per organisation** (`utils/linkScorer.util.ts`, `services/ontology/linkScorer.service.ts`).
  - An explainable logistic model over seven named features of a candidate, all from before any test: the log-odds of
    its share of keys, how many values, whether the field is named for the key or holds its name, whether it names a
    role, and whether both ends are in one system.
  - Its base (`linkScorerBase.service.ts`, version `base-v1`) is fitted offline on synthetic companies only
    (`tests/benchmark/trainScorer.benchmark.ts`). The benchmark companies hold almost no wrong candidates (1 of 74), so
    40 generated training companies (`trainingCompanies.benchmark.ts`, seeded, invented names) add the kinds that fool
    discovery. Tarnwick is held out.
  - On Tarnwick's 10 held-out candidates (6 true, 4 wrong), its Brier score is 0.155 and log loss 0.700, against 0.363
    and 1.300 for D408's confidence read as a probability. Fitted on the benchmark companies alone, it was worse than
    D408's confidence (0.400 and 3.292). Ten examples are few; this says the direction, not the size.
  - Each organisation's weights are fitted from its own independent labels, the base's precision (its Hessian) held as
    the prior: a person's confirmation or rejection, or the engine's verdict (validated, or rejected on a test). A link
    whose values hold but whose meaning is not established is no label. One label per link; labels into one key count
    once between them; never its own predictions, never another organisation's. Fitted again after background tests
    and people's decisions; each fit a new version (`ontology.relationship_scorers`), with its labels and fit kept.
  - Used to order background tests (the least sure first) and shown on a link as an estimate that orders checks, never
    use. A question's own tests keep CH-31's order.
- **Not in this stage:** co-occurring change events, source-application screens and documents other than dictionaries
  as signals, as they would need thresholds of their own; reading view definitions automatically.
- **Measured (18 December 2026, local test Silo, `--links-only`).** Tarnwick gained a report to hand to Silo: one join
  right (already found) and one wrong (a batch's production line to the stores). The report's wrong join was seeded
  and then rejected by the values (0 of 4 values found). Wrong links used as fact: 4 before, 0 now; no right link
  rejected; each of the ten trap rows as expected.
  - Harrowgate legacy and Brackenridge legacy measured as at stage 6 (wrong 1 → 0 and 0 → 0; no right link rejected).
  - A wrong join written on a field of whole numbers not named for what they refer to (a batch's bay) is left unproven
    rather than rejected: such a match could be chance, so the engine neither proves nor disproves it, and it is not
    used.

### Findings and proof (stage 8, ENG-644)

v1.2 items 9, 7 and 4. No new threshold: each part reuses the machinery already measured.

- **Proof that can be re-run (CH-110)** (`services/ontology/relationshipProof.service.ts`). An answer's lineage names the
  validation each found link stood on.
  - `proveRelationships` returns that evidence as an auditor reads it, under "Where it came from" ("How each link was
    checked"): the test and its version (`containment_beta_v1`), each test's result, its scope (the connector versions
    it read through, how it read the values, when) and its counts and statement.
  - A replay of the sources as they were is said to be unavailable: Silo keeps no copy of a source's state.
  - `retestRelationships` ("Check these links again now", up to eight at once) tests each link now through the
    connector versions its objects are read through now, and sets then beside now, with the differences in words: an
    outcome changed, the share of values found changed, a connector's version changed, the values read another way.
    Each re-test is evidence like any other.
- **Before anyone asks (item 7).** Background tests take first the links something already depends on: an app, saved
  view, set, Cron or Action type using the link (the ontology's dependency records, which include the artefacts
  implementing a use case's requirements, ENG-626), or a route proven end to end that crosses it. Among them, and after
  them, the order stays what a test teaches. A stale link still comes first of all.
  - Not yet: records checked as change events arrive. That needs budgets and backpressure of its own, and no threshold
    is invented for it.
- **References to nothing (item 4)** (`services/recognition/dangling.service.ts`). A federated detector,
  `dangling_reference`, in the existing findings framework (its thresholds, dispositions, visibility and runs).
  - For each link its type holds the key of, the type is read with one hop through the executor as the runner. A
    record holding a key whose link joins nothing is a finding: a fact about named records, never a value.
  - Only links proven as fact are examined. The executor refuses one that does not hold, cannot be tested, or whose
    meaning is not established, and the run counts it as `unproven` and raises nothing on it.
  - A system that does not answer leaves the run `source_unreachable`, never a finding.
  - Records a learned condition keys elsewhere are followed there by the executor, so they resolve.
  - A link followed at a date is `skipped`: a record before any period is unknown history, not a reference to nothing.
  - Not yet: findings for data re-keyed between systems as such (the learned conditions say it on the map), and lag
    (references that resolve later), which needs history.

### Wherever the data lives (stage 9, ENG-645)

CH-15 to 17 and CH-90 to 95. No new storage mode, no data moved between cells, no warehouse engine chosen, no threshold.

- **One map wherever the data lives (CH-15 to 17).** The map is keyed by each system's own objects and fields, so a link
  proven on a system is the same link however its records are read.
  - The executor's gate runs before any source is chosen. An answer the Object Index or the Warehouse serves crosses a
    found link only once it is proven, as a live answer does.
  - A customer's warehouse is connected like any other system: its links are on the same map, with the same evidence.
  - The Object Index never serves a plan that crosses a link, and as-of and history questions read one type. So the only
    copy that crosses a found link is the Warehouse's aggregate across one link (D116).
- **A proof reused for a copy.** The Warehouse may answer across a found link only where its copy is of a time from which
  the link has stood unbroken (`RouteStanding.coveredFrom`): since it last became proven or confirmed again after being
  rejected or made stale, or since the map first saw it. An older copy gives way to the sources.
  - The other conditions for reuse are already met. Meaning and identity are the pattern's own (the same fields of the
    same system), permissions are decided for each reader as for any answer, and scope is the evidence's (connector
    versions and what Silo may read, below).
- **Copies counted once.**
  - In results: records of one type from several systems are merged into one object by resolution, and an object
    reached by a link counts once per group. This is existing behaviour, tested in `query.test.ts`.
  - As evidence: within a link, each value counts once, as before (fingerprints, CH-34). Across links, the scorer counts
    as one label the links that meet all three conditions: the same key, holding fields with the same values (the same
    digest of their fingerprints, `fieldFingerprintRepo.digests`), and the same outcome. A field the index has not read
    counts on its own, as nothing shows it is a copy.
- **Who sees the map (CH-90 to 95)** (`services/ontology/relationshipAccess.service.ts`).
  - A link is shown only to someone who may read both systems, whose access to no field it names is denied (by the
    system's access, a marking on the field or a field policy), and who sees its link type where it has one.
  - The fields a link names: its key on both sides, a key's other fields, the field that picks out a group keyed
    elsewhere, the field that group is keyed by, the dates it is followed at, and a hierarchy's partner.
  - Links the reader may not see are counted as withheld, never named. Asking for one by id (read, proof, re-test,
    dispute, confirm, undo) gets "no such link", the same answer as for one that does not exist.
  - What its evidence found is shown only where every field the link names is shown plainly and the reader holds every
    marking on its evidence. That covers confidence, counts, words, the scorer's estimate, the groups' values, a
    hierarchy's measures, and the evidence and history.
  - A plan's standing still says whether a link may be used (that does not depend on the reader), but only such a reader
    is told what was found.
  - Chains are listed only for someone who sees every type and link type in them; a hop over a link found on the map
    also needs the reader to see that link.
  - Written joins are resolved only against the systems the person may read and the fields not denied them. Naming any
    other system resolves no further than naming nothing.
  - Silo's own services, working for no one in particular, see the whole map. What they find reaches a person only
    through that person's own request.
- **Markings on evidence and patterns.** Each piece of evidence keeps the markings on the systems and fields it read, as
  they were when it was made (`relationship_evidence.marking_ids`), and the pattern gathers them
  (`relationship_patterns.marking_ids`). A marking later taken off a system still guards what was read under it, as it
  does in lineage.
- **What Silo may read changes.** Evidence records what Silo was allowed to read in each system: shared or per-person
  sign-in, the way it signs in, and the scopes it was connected without.
  - Where that has changed, the proof is out of scope and the link is tested again, as after a connector version
    change, and a re-test says what changed.
  - Evidence from before stage 9 has no such record and is treated as in scope.
- **Measured** (`tests/services/chaosAccess.test.ts`, 11 cases):
  - a reader without access to a system sees none of its links, only a count, and gets "no such link" for its read,
    proof and dispute;
  - a masked field leaves the link but withholds its confidence, counts, evidence and history, and a denied field
    removes the link;
  - evidence and patterns carry the markings of what was read. After the marking is taken off the system, the link is
    shown but its evidence is not, until the reader holds the marking;
  - leaving a scope out puts the proof out of scope, and the link is tested again under what Silo may read now;
  - the time from which a copy may stand on a proof moves to the re-proof after a dispute, and a copy from before it
    gives way to the sources;
  - two fields holding the same values have the same digest, and their labels count once;
  - a written join naming a system the person may not read is unresolved;
  - a chain crossing a type the reader may not see is withheld.
- **Not yet:**
  - The acceptance run of the same known-answer DCL over live systems, a Warehouse-ingested copy and a mix of the two.
    It needs a Warehouse in the test cell.
  - Discovery may propose a copy's identifier as a link to its source's (identity, not reference); telling the two apart
    is not built.
  - Evidence read through one person's own sign-in is recorded as per-person, not as whose.

### Evolve safely (stage 10, ENG-646, D442)

CH-80 to 87. Tommy's decision of 17 December 2026 (ENG-617, ENG-636 v1.1): read-only workflows may update on their own
within limits their owner set, and only where both checks pass and nobody gains access to new data; everything else
waits for a person. Recorded as D442. Built first for **pipelines**: they are the workflows that join records
themselves (a join step names its own columns), and they already keep immutable versions (ENG-623). Saved views, apps
and Crons cross links through the executor, which tests each link on use (stage 1) and refuses one that stops holding
(stage 3); changing their definitions is generation (ENG-618) and is not built here.

- **What a join stands on.** Each join step's two columns are followed back through the steps before it to the
  properties they read, then to their source fields, and matched to the links on the map, either way round
  (`services/workspace/pipelineJoins.service.ts`). Each saved version records the link its joins stood on, its state
  and the evidence then (`workspace.pipeline_join_links`).
- **The trigger.** A link that now holds (validated against its records, or confirmed; newly, or again after being out
  of date) is passed by the map to workspace with its two ends: which system's objects it joins, no values.
  - A scheduled pipeline reading both is looked at in the background, as its schedule's principal (bounded by its
    owner).
  - Any other pipeline is looked at when its owner opens its updates, as them.
  - Silo never reads the map as itself for this: each looks with what they may see (stage 9).
- **What it could improve or correct.** A join between the link's two kinds of record that stands on no link that holds:
  - *improve*: it compares fields nothing has proven (names, say);
  - *correct*: it compares fields the map rejected or found out of date.
  - A link with a key written differently, a group keyed elsewhere, or dates it is followed at is not offered: a
    pipeline join compares values as written, whole, over every row.
- **The change** is written by Silo from the link, never by a model. Only that join changes: it compares the link's key
  (several pairs for a key of several fields), and reads the key's properties where it did not. The column the old
  join kept and the new one drops (its key) is given back from the key it now joins on, which is equal on every row an
  inner join keeps. The columns are then selected as they were, so the result keeps its columns and order. A left join's
  rows without a match had no key to give back: such a change is inexact and always waits for a person.
- **Two checks**, kept with the update (`workspace.pipeline_updates.checks`), counts and totals only:
  1. *The link is true*: it holds now for the systems as the pipeline reads them (the map's standing, for the connector
     versions read), and whoever checks may see it.
  2. *The pipeline is still correct with it*: both versions run over one fresh reading of the inputs, never a cached
     result.
     - Compared: the result's rows, and each numeric column's total.
     - The rows into and out of the changed join. Joined from the records holding the key to the key, more out than in
       counts records twice (the key is not held once in what was read). Joined the other way, one record to its many is
       what the join is for, and counts twice only where the old join did not fan out.
     - Whether the columns are the same.
     - What it would read that it did not.
     - Whether every input was read whole.
- **Released by Silo** only when every one of these holds:
  - the owner set limits: how far the rows and each total may move, in percent (no default; unset, nothing is
    automatic);
  - the pipeline is read-only: no input's rows can be staged as Actions, and no block step may propose or write;
  - it delivers no use case requirement (their tests are not run again here), and Silo could tell;
  - both checks passed, nothing more is read, the columns are the same, every input was read whole, the change is
    exact, and no other link that holds joins the same two types;
  - the results are within the limits.
- **Otherwise.** A check that fails (the link no longer holds, the changed pipeline does not run, records counted twice)
  blocks the update. Anything else waits for the owner, who is told why, in words. The owner approves (the checks run
  again first, as them, and approval is refused unless they pass) or declines.
- **Versions, notices, rollback.**
  - Each update is a new immutable version naming the update (`pipeline_versions.update_id`), saved in the owner's name
    on the limits they set or the approval they gave. The audit says who made it: the schedule's principal, or the
    owner.
  - The owner is told: made (with the version to go back to), waiting, or blocked.
  - Restoring a version whose join stood on a link that no longer holds is refused. A version that joined on fields
    nothing proved may still be restored, as nothing shows it wrong.
  - A person saving the pipeline supersedes updates offered for an earlier version.
- **A link that stops holding** (a failed test, a rejection, a source change; CH-75) tells the owner of each pipeline
  whose version in use joined on it, and supersedes the updates that would follow it.
- **A version Silo released on a link that stops holding is not run** (D-55, Tommy, 25 December 2026; built the same
  day). The evidence Silo acted on is gone, so under invariant 9 the next step is a person's: a person's run is refused
  (`workspace.pipeline_released_link_broken`, naming the version to go back to), and a scheduled run is recorded as
  refused, beside the notice its owner was sent. A version a person saved, or an update its owner approved, keeps the
  caution (ENG-662) and runs.
- **Invariant 9 ("People decide").** Tommy, 19 December 2026: pipeline updates are autonomous within boundaries the
  owner explicitly approved, with no approval per update, provided permissions, operational scope and write authority
  stay unchanged; every release validated, versioned, auditable and reversible; any clarification of the invariant
  escalated, never a silent change of its meaning (ENG-648). The clarification, approved by Tommy on 25 December 2026
  (D-52), is invariant 9's wording from then on:
  > *People decide. AI proposes; a person confirms; service principals execute and never authorise. A person may decide
  > in advance: a standing decision, made explicitly by the person who owns what it governs and stating the bounds within
  > which Silo may act for them, is that person's decision. Silo acts under it without asking each time only while all of
  > these hold: it rests only on what stands as fact (a link validated within its scope with its meaning established, or
  > confirmed by a person), never on a proposal; it acts with the owner's authority and needs no permission, input, scope
  > or write authority the owner's current version does not already have; its checks pass and its results stay within the
  > bounds; it makes a new version, recorded in the audit with the standing decision it relied on, reversible, and the
  > owner is told; and the standing decision has no default, was made by the current owner, and is withdrawn by them at any
  > time. Anything else goes to a person. The service principal executes; the standing decision authorises.*
  - Where stage 10 stands against each condition:
    - *Only what stands as fact*: the check requires the link to stand (`standRoutes`). Built on 19 December (ENG-648): a
      link whose values hold but whose meaning only a person can give no longer counts as holding anywhere in stage 10.
      It is not offered, it starts no background check, and a pipeline never treats it as a second link that makes a
      change ambiguous. A person confirming such a link now starts the check, which before it did not.
    - *Owner's authority, no new access or writes*: checked as the owner, or as the schedule's principal bounded by the
      owner. An update that reads more waits. A pipeline whose rows can be staged as Actions, or that runs a block that
      may propose or write, waits whatever its limits. A use case's requirements wait.
    - *Checks and bounds*: both checks and the owner's limits on rows and totals.
    - *Version, audit, reversible, told*: a new immutable version naming the update, with the events
      `pipeline_update_released` and `pipeline_update_limits_set`. Restore is refused only onto a link that broke. The
      owner gets a notice.
    - *No default, current owner, withdrawn at any time*: limits are unset until the owner sets them, and removing them
      turns release off. Built on 19 December (ENG-648): limits count only while the person who set them still owns the
      pipeline.
- **Measured** (`tests/services/chaosEvolve.test.ts`, 9 cases, on synthetic systems; `app/web/tests/pipelineUpdates.test.ts`):
  - the change keeps the result's columns, a left join is inexact, and a key not read is read and said;
  - a link proven, then a join on supplier names (one order in twenty named by an old name) is offered as an
    improvement. Checked as its owner: every order meets one supplier (400 in, 400 out), the regions' total moves from
    the orders the names lost to all of them, and with no limits set it waits;
  - approved, it is version 2 naming the update, its join recorded on the link and its evidence;
  - a join on a field a person rejected is offered as a correction;
  - beyond its owner's limits it waits, naming the total that moved too far; a pipeline whose rows can be staged as
    Actions waits whatever its limits;
  - a scheduled pipeline within its owner's limits is updated by Silo in the background, as its schedule's principal,
    when a disputed link is proven again, and its owner is told;
  - a second record under a code the link was proven on would count a supplier's orders twice (400 rows in, 408 out):
    blocked, and its owner told;
  - a link rejected tells the owner of the pipeline joined on it and supersedes an update that would follow it. Going
    back to the version on names is allowed; going back to the version on the rejected link is refused.
- **Not yet:**
  - Saved views, apps, Crons and Ask's kept reports: their definitions are not changed by a link (the executor tests and
    refuses links on use, as before).
  - Re-running a use case's assurance tests against an updated pipeline: such a pipeline always waits for its owner.
  - Notices about pipelines without a schedule: they are looked at when their owner opens them, so that nothing about a
    link the owner may not see reaches them.

### At scale (stage 11, ENG-647)

CH-107 and CH-108 are Decided: connect and verify 100 different systems and produce a useful initial map within five
hours, with credentials and source access prepared in advance; define both terms before the test, and report failed
systems, human work, time spent loading data, time spent mapping, and links not yet validated. CH-100 to CH-106 stay
Proposed. The scale milestones (1 million to 10 billion entities) need paid capacity and wait for Tommy's approval.

- **The definitions, fixed on 18 December 2026 before the test (Proposed until Tommy confirms them):**
  - *Verified connection*: with only the address and the prepared token given, Silo's own steps all succeed: the probe,
    the conformance tests (read, pagination, filter pushdown, errors), confirm and activate, and its types made. A
    system where any step fails is reported failed, naming the step.
  - *Useful initial map*: judged against the joins a person would draw, (1) every system that got through its
    connection steps has its types; (2) no wrong link is used as fact; (3) every system that holds a true link to
    another is on the map with at least one link for it. The report also gives how many true links are proven, how
    many are candidates and how many were not found. No bar for how many must be proven is set; none is invented here.
- **The test** (`app/web/tests/benchmark/deployment.benchmark.ts`). Corvanne Group is fictional and generated the same
  every run (`deploymentCompany.benchmark.ts`): 100 systems, 167,740 records. Eight hold the masters (parts, suppliers,
  customers, sites, people, assets, cost centres, projects). The other 92 each keep a different kind of record that
  refers to one to three of them, named for what it refers to, in a legacy abbreviation, or for a role: 185 joins a
  person would draw. Twenty systems refer to records that do not exist in 1% of their rows, each a different missing
  code: for a small master (40 sites, 250 projects) that is up to a fifth of the field's distinct values. Six hold codes
  that coincide with a master's family (stores bays written like sites), which a person would never join.
  - Each system is connected as a person with prepared credentials does: its address and token, one step; Silo does
    the probe, tests, confirm, activate and types. The clock runs from the first connection until the map settles
    (nothing on it changes for five minutes) or the five hours end.
  - Silo reads each system where it is and copies nothing, so no time is spent loading data. The nearest is making
    types, which reads values for profiles and fingerprints and finds candidate links; it is timed apart from Silo's
    connection steps and from mapping (the background tests after the last system).
  - It spends no AI tokens: Silo's setup questions (a model suggests names) are not asked and are reported as left for
    a person, and the connectors are given. Silo writing 100 connectors itself (D428) uses a model: a paid run, asked
    for first.
  - What it is not: real systems, a cell, or connectors Silo wrote.
- **Results on 18 December 2026**, on the local test Silo, run twice (bench-57 and bench-58) with the same map both
  times:
  - 100 of 100 connections verified. 5 minutes 43 seconds from the first connection to a settled map: 1 minute 40
    seconds in Silo's connection steps, 3 minutes 43 seconds making types, and 1 second of background tests after the
    last system (each link was tested as it was found).
  - Human work: 100 steps, an address and a token each; nothing left for review. Still to come: 99 answers, one for
    each link whose values hold but whose meaning only a person can give.
  - The map holds 187 links. Of the 185 joins a person would draw, 88 are used as fact, 93 wait for a person's word,
    and 4 were not found. By naming:
    - named for what they refer to: 82 of 84 used as fact;
    - named for a role: none used as fact, all waiting, as stage 6 intends;
    - in a legacy abbreviation: 6 of 47 used as fact, the rest waiting.
  - No wrong link is used as fact. All six traps hold in their values and wait for a person's word: the values cannot
    tell them from keys, and their names establish no meaning. Holding them back also holds back 41 true links named
    in abbreviations: that is the cost of the meaning rule, paid in answers.
  - Not found: four fields where a tenth to a fifth of the distinct values name no record (10 of 50 site codes, 25 of
    275 project codes). Discovery's containment rule (D408) does not propose them. No threshold was changed.
  - Links not yet validated: none.
  - By the Proposed definitions, CH-107 is met on this run. What it does not show: real systems, which are larger and
    slower to read; a cell; connectors Silo writes itself; or how long a person takes over 99 answers. CH-100 to CH-106
    are not measured by it.

### More proven without a person (stage 12, ENG-649)

Tommy, 19 December 2026: 99 confirmations is too many; the CH-108 definitions stay as the deterministic baseline. His
proposed engineering targets, which are targets and not engine thresholds: at least 95% verified on its own, at least
99% discovered, at most 10 human confirmations, and no wrong link used as fact in the benchmark. Gather more evidence;
never lower a threshold. AI interpreting a field name is not evidence by itself (amended 27 December: stage 18).

- **Where the 93 waits came from** (stage 11). 53 fields are named for a role (approved_by, carrier, based_at) and 40
  are in a legacy abbreviation (PRJ_CD, VNDR). The six traps were built so that their values cannot be told from a
  key's: every code is a master's, in its format. Only meaning tells them apart. Any rule from the values alone that
  separated them on this group would be fitting the generator, so none was built.
- **Abbreviations, from the source's own names** (`utils/linkMeaning.util.ts`, `abbreviates`). A field's name, less the
  word saying it holds a key (with or without an underscore, as in PRTNO), reads as pieces in order, one for each word of
  the record or key it refers to. Each piece is that word's first letter followed by some of its letters in order:
  PRJ_CD and PROJ_NO for a project code, EMPNO for an employee, CC_CD, COSTC and CCTR for a cost centre. A one-word
  target needs at least three of its letters, or the whole word. This is the "names" authority stage 6 already trusts,
  deterministic and with no model. A synonym (VENDOR for a supplier, STAFF_NO for an employee) is not an abbreviation.
  Measured offline against the generator's truth:
  - stage 11 group: 25 more of the 47 joins in a legacy abbreviation are said by their names (6 were before): 24 of
    the 40 that waited, and one stage 11 missed (scrap-reporting's PRJ_CD, stage 13). No trap and no wrong pair is,
    of the 191 pairs whose values overlap a key;
  - 26 renderings of the earlier benchmark companies and 20 training companies: no link added, true or false. Their
    unnamed true joins are roles (manufacturer_code, maker, supply_zone), not abbreviations.
- **Questions about links, one answer for each name** (`listRelationshipQuestions`, `answerRelationshipQuestion`; the
  page "What Silo understands"). The links whose values hold but whose meaning only a person can give are grouped by
  the key they hold and the name they are written under, one question for each kind of record: "Are these employees?
  approved_by (4 fields), raised_by (4), owner (3), badge_no (1)". One answer decides every field listed under that
  name, in the answering person's name, each with its own evidence and audit event. Only the links they were shown,
  and only while each still waits on that question, are decided; anything else is skipped and counted. Anyone who
  sees the model sees the questions, filtered by what they may see (stage 9); only a person with ontology.confirm
  answers.
- **An answer let stand for systems connected later** (D-53, Tommy, 25 December 2026; built the same day). Answering,
  the person may tick "Let my answers here stand for systems connected later" (never ticked by default). The answer is
  then a standing decision under invariant 9 (`ontology.standing_name_answers`): whenever a link's values pass a test
  and its meaning is not established, and an answer stands for its key and its field's name, Silo decides it under the
  answer, as its maker, and only while they may still confirm the model and may know of the link (stage 9). Each link
  decided is that person's decision, its evidence naming the standing answer and undoable as any; the use is counted on
  the answer, audited (`relationship_standing_answer_used`) and its maker told (`standing_answer_used`). "What Silo
  understands" lists the answers standing, with Withdraw (its maker, or anyone who may confirm the model); withdrawn,
  later systems are asked again, and what it decided stays.
- **Measured on 19 December 2026** (the local test Silo, bench-59; the stage 11 group, connectors given, no model
  spend; answers given from the generator's truth, as a person who knows the group would):
  - proven by Silo on its own: 112 of 185 (60.5%), from 88 (47.6%) on 18 December; in a legacy abbreviation, 30 of 47
    (from 6);
  - Silo's questions: 8 (one for each kind of record), with 37 names answered (31 yes, 6 no), deciding 75 links; before,
    each of 99 links waited on an answer of its own;
  - used as fact after the answers: 181 of 185 (97.8%). No wrong link used as fact; all six traps rejected by the
    answers. Discovery is unchanged, 181 of 185, until stage 13's rule is decided;
  - 6 minutes 14 seconds from the first connection to a settled map (5 minutes 43 seconds before).
  - Against Tommy's targets: at least 95% on its own is not met (60.5%). The 73 links left are named for a role or a
    synonym, and the traps were built so that values cannot tell them from true links: their meaning comes from a
    person, documentation (which the group has none of) or, if Tommy decides, a vocabulary shared across organisations.
    At most 10 confirmations is met counted as questions (8), not as answers (37). No wrong link used as fact is met.
- **Not built:**
  - documentation, which stage 7 already reads where systems have it (data dictionaries, signed vendor packs); the stage
    11 group has none;
  - a shared vocabulary across organisations, which would need Tommy's decision on what leaves a cell (invariant 11);
  - evidence from activity, time or agreement across paths. Real estates carry it, but the stage 11 generator does not
    (each reference is drawn on its own), so it cannot be measured fairly here. (Built in stage 19, ENG-790, and measured
    on a realistic estate.)

### Incomplete source data (stage 13, ENG-650)

The four joins stage 11 missed have 1% of rows naming a record that does not exist, each a different code. Over distinct
values that is 9% to 22% naming nothing, below D408's 90%, so discovery never proposed them and validation would have
rejected them. Over rows, it is 1%. Measured offline before it was built: on the stage 11 group it finds all four and
adds no wrong or trap pair; on the 46 other renderings it adds nothing, true or false.

**Decided by Tommy on 25 December 2026 (D-54) and built the same day:** containment over rows as well as distinct values,
with D408's own numbers, only where the distinct values fall short.
- *Discovery* (`judgeRows` in `linksAcross.service.ts`): how many of the records read hold each value is kept with the
  values; a field credibly 90% of whose records hold a key (0.9, the uniform prior), with at least ten distinct values
  keys, is found. Whole numbers still count only where the field is named for the key. The proposal's evidence says so
  ("over records, 1,980 of 2,000 hold a key; the rest name no record").
- *Validation* (`judge`): each value read carries the records holding it (the grouped read's count, or one a row).
  Short over values, the same values are judged over records: the whole population at 90%, a sample credibly. A group of
  records keyed elsewhere (CH-74) is looked for first, as before; only where none explains the strays are records
  counted. Confidence still counts distinct values (CH-34).
- *The values naming no record* are never part of the link: once it holds, the dangling-reference detector (stage 8)
  raises each record holding one as a finding.
- **Measured on 26 December 2026** (the local test Silo, the stage 11 group, connectors given, no model spend;
  `tryData.local/benchmark/2026-12-26-01-04-deployment-100`): the map holds 191 links (187 before). Of the 185 joins a
  person would draw, 0 are not found (4 before), 115 are proven on its own (112 before) and 185 of 185 are used as fact
  after 38 answers in 8 questions (181 before). No wrong link is used as fact; the six traps wait for a person's word, as
  before. From the first connection to a settled map took 10 minutes 40 seconds (6 minutes 14 seconds on 19 December):
  each system is now modelled in the background the moment it goes live (ENG-751), and the benchmark's own call to make
  its types waits for that one rather than racing it.

### One million records, on this machine (stage 14, ENG-651)

Tommy, 19 December 2026: the 1 million-entity run is local, isolated, limited, monitored and stopped on any limit; no
paid capacity; it must not compromise the working Silos on 4000 and 4100.

- **The harness** (`app/web/tests/benchmark/scale.benchmark.ts`, `app/server/docker-compose.scale.yml`):
  - Isolation: a Postgres, Redis and NATS of its own (project silo-scale, their own ports, 2 GiB, 512 MiB and 512 MiB
    ceilings), and a Silo of its own on 4200 (its own databases, data folder and service ports), started at low priority
    (nice 10) with a 3 GiB heap ceiling, serving the web app already built, with no model configured (nothing paid).
  - The group: stage 11's, at a scale of six (1,006,440 records). Its shape is unchanged: the added records draw from a
    stream of their own.
  - A watchdog samples every ten seconds and stops the run, and only the run, at any of these: disk free below 5 GiB;
    the Mac's memory pressure critical or its free memory below 10%; swap grown by 4 GiB; the Silo above 6 GiB
    resident; one of its containers stopped or killed for memory; a Silo that answered at the start no longer
    answering; or four hours passed. It starts only with 30% of memory and 8 GiB of disk free.
  - Afterwards the Silo is stopped and the infrastructure removed with its volume (it holds only the run's data).
- **First run, 19 December 2026** (the test Silo on 4100 stopped for it, as memory was tight; 4000 answered
  throughout):
  - Completed in 28 minutes 17 seconds, with no limit reached. Peaks: the Silo 1.87 GiB resident and 174% CPU (of 8
    cores); its containers 0.49 GiB; free memory lowest 29%; swap grew 2.36 GiB, part of it my own type checks run
    alongside; disk free lowest 7.32 GiB.
  - Storage: the Silo's cell database 258 MB and directory 9 MB, 562 MB in all on disk with Postgres's log. Silo copies
    no records: this is the map, profiles, fingerprints and evidence.
  - **What broke: making types slows with every system connected** (ENG-657). The average per system, by tens: 2.0,
    4.5, 8.0, 9.6 seconds, then held at the 10-second bound. 52 of 100 systems failed at that step with a timeout, though
    the server went on and made types for 30 of them anyway: 78 of 100 have types. The cause:
    - each derivation reads up to 30 other connected systems live (D408), then the fingerprint index;
    - the call carries the default 10-second bound;
    - the benchmark's systems sent each whole table, up to 18,000 records, whatever Silo asked for: 59.5 million rows
      and 7.06 GB served in 8,246 requests, for a group of 1 million.
  - So the map is incomplete: 45 of 185 joins proven on its own, 81 after 23 answers in 7 questions, 76 not found
    (systems without types). No wrong link used as fact.
  - Reading a record with its links: 45 reads, median 212 ms, 95th percentile 427 ms, slowest 551 ms.
  - The incremental update measured nothing: its links were marked out of date, which queues no test, so none was
    tested again within the run. Corrected for the next run: types made again, then each link tested on use.
- **Fixed** (ENG-657): making types declares a 125-second bound, as the map's own tests do. The benchmark's systems serve
  a thousand records a page, as real APIs do, so Silo reads only what it asks for. The live reads of up to 30 systems
  stay, as only they find keys written differently, dated keys and keys of several fields, which the fingerprint index
  cannot. Making types as a background job, with progress shown, is the next step if a bounded call is not enough.
- **Second run, 19 December 2026, with the fix** (4100 stopped again; 4000 answered throughout): completed in 25 minutes
  11 seconds, with no limit reached.
  - Connecting: all 100 systems through Silo's steps. Making types took 2.1, 5.0, 8.7, 11.4, then 10.6 to 13.6 seconds
    on average by tens, at most 22 seconds, within the new bound. 87 systems have their types. The other 13 were left
    for a person to review (ENG-659, reproduced on the test Silo): in a smaller system, a reference to a large master
    (1,800 suppliers) can be different in every row read, by chance, and was taken for a key, so a second system
    holding the same suppliers' codes looked like the same kind of record. That join would change an existing type, so
    Silo rightly did not apply it on its own, but the whole draft then waited, the system's own types with it. Nothing
    wrong reached the model.
  - **What else broke: links to masters larger than 5,000 records are not found** (ENG-658). 76 of 185 joins were
    missed, 72 of them into the people (15,000), parts (9,000) and asset (7,200) masters. Discovery reads at most 5,000
    records of an object, so a reference beyond those counts as naming nothing. Customers (4,800) and the smaller
    masters were found as at normal scale. The other 4 are stage 13's.
  - So: 49 of 185 proven on its own; 88 after 23 answers in 7 questions; no wrong link used as fact. Two traps stayed
    candidates (their large masters were read only in part).
  - Reading a record with its links: 50 reads, median 308 ms, 95th percentile 780 ms, slowest 1,006 ms (paged reads).
  - The incremental update (1,517 records added in ten systems and the masters): types made again in under a second
    each; the 7 links on the changed systems tested again on use, each within a second, and all 7 held.
  - Source load: 39,033 requests, 36.9 million rows, 4.39 GB served for a group of 1 million: each record read about
    37 times, mostly by discovery comparing each new system with up to 30 others. Real APIs with rate limits would feel
    this; it is the next thing to bound.
  - Peaks: the Silo 1.30 GiB resident and 180% CPU; its containers 0.46 GiB; free memory lowest 32%; swap grew 1.49 GiB;
    disk free lowest 9.6 GiB. Storage: cell database 270 MB, 590 MB on disk in all.
  - What it shows: Silo's own memory and storage stayed small and flat at 1 million records, as it copies none. What
    grows is the work and reads of discovery, which needs ENG-657's next step and ENG-658 before larger runs mean much.
  - Synthetic, on a laptop: real systems are slower to read and larger in shape.
- **Third run, 19 December 2026, with ENG-658 and ENG-659 fixed** (4100 stopped; 4000 answered throughout): completed in
  26 minutes 46 seconds, with no limit reached. At 1 million records the map now matches the group at normal scale:
  - 99 of 100 systems have their types. The one left for review, project timesheets, refers to projects through a link
    stage 13 would find (1% of its rows name projects that do not exist), so nothing told that its codes were projects'.
  - 187 links. Of the 185 joins: 111 proven on its own (60.0%; 112 at normal scale), 68 waiting for a person's word, 4
    not found (stage 13's). After 37 answers in 8 questions: 179 used as fact (96.8%). No wrong link used as fact; the
    six traps waited and were rejected by the answers.
  - Making types: 2.0, 5.1, 8.9, 12.5, then 10.8 to 14.9 seconds on average by tens, at most 26 seconds.
  - Reading a record with its links: 50 reads, median 467 ms, 95th percentile 1,447 ms, slowest 1,737 ms.
  - The incremental update: types made again in under a second each; the 15 links on the changed systems tested again
    on use, each within a second, all 15 holding.
  - Source load: 54,569 requests, 52.0 million rows, 5.96 GB. More than before, as the lookups by value read each large
    master through: the benchmark's systems cannot filter, so Silo filters what they send. A source that filters by key
    (most databases and many APIs) is asked for the values alone.
  - Peaks: the Silo 1.34 GiB resident and 150% CPU; its containers 0.46 GiB; free memory lowest 32%; swap grew 0.82 GiB;
    disk free lowest 8.7 GiB. Storage: cell database 281 MB, 601 MB on disk in all.
  - What remains for scale: making types still grows with each system up to 30 (ENG-657's next step). The lookups
    already ask a source for the values alone wherever its connector declares an `in` filter on the field (the
    pushdown compiler's split); the benchmark's systems declare none, so this run measured the worst case. A run whose
    systems filter by key would measure what most real sources cost.
- **ENG-659, part 3, built after the third run.** A join Silo is confident of that would change an existing type in a
  way only a person who may manage the model approves (breaking: it adds a match key, or changes a key or an identifier)
  is no longer taken automatically. The new object gets its own type now. The join waits, undecided, in a proposal of its
  own for that person. One join no longer costs a system its types (D407). Before, the whole draft waited, as project
  timesheets did in the third run. Tested by two customer systems matched by email (`derivationLargeMasters.test.ts`).
  Measured in the fourth run (below): all 100 systems typed. **A limit:** if a person later approves the held join, the object
  contributes to both types: its own and the one joined. Retiring the interim type, and moving what was built on it, is
  left to that person, and is not automated.
- **ENG-658, the fingerprint index keeps a large master's keys in full, built after the third run.** The index reached
  systems past D408's thirty, but kept only the 5,000 keys of its first read. So a system connected after a large master
  could miss its link to it, if D408 had not read them together. Now an object whose first read was cut off has its key
  fields read again alone, as far as one step of the connector runtime may read (100,000 rows by default), and hashed in
  batches. A holder's values stay a sample. If the source refuses the second read, the first read's keys are kept.
  Tested on the 6,000 parts: all 6,000 part numbers indexed and marked whole, and each of the 600 parts the orders name
  found among them (500 before). In the fourth run (below) the map matched normal scale, at about two seconds more a
  system and a larger cell database.
- **ENG-657, making types as a background job, built after the third run.** Where a person presses the button ("Make its
  object types" on a connection, "Make them now" on its build), making types runs as a background job (4 December 2026)
  as that person. The request returns at once. The button shows it working, and the page says how it ended: applied,
  nothing new, or drafted and waiting for whom, with the draft to open. Asking again while it runs returns the same job.
  Services that make types inside work of their own keep the direct call, under its 125-second bound: the connector
  builder, connector batches, pipelines and a person's own sources. Walked on the test Silo (bench-68): the request
  answered in 76 ms, and the job applied the types in 1.9 seconds. That was one system in an empty organisation; the time
  a person no longer waits is the 11 to 15 seconds measured at 1 million records. The work itself is unchanged: the index
  alone does not replace D408's live reads, which alone find keys written differently, dated keys and keys of several
  fields.
- **Fourth run, 20 December 2026, with ENG-659 part 3, ENG-658's index and ENG-657** (4100 stopped; 4000 answered
  throughout): completed in 23 minutes 58 seconds, with no limit reached.
  - All 100 systems have their types. Project timesheets, left for review in the third run, has its own type now; its
    join to an existing type waits for a person in a proposal of its own (ENG-659 part 3).
  - 187 links. Of the 185 joins: 112 proven on its own (60.5%, as at normal scale), 69 waiting for a person's word, 4
    not found (stage 13's, the same four). After 37 answers in 8 questions: 181 used as fact (97.8%, as at normal
    scale). No wrong link used as fact; the six traps waited and were rejected by the answers.
  - Making types: 2.2, 5.8, 9.7, 13.6, then 12.5 to 17.4 seconds on average by tens, at most 30 seconds: about two
    seconds more a system than the third run, as the index now reads a large master's keys in full. People pressing the
    button no longer wait on it (ENG-657); services calling it directly still do, within its bound.
  - Reading a record with its links: 50 reads, median 462 ms, 95th percentile 1,599 ms, slowest 1,676 ms.
  - The incremental update: types made again in under a second each; the 15 links on the changed systems tested again
    on use, each within 2 seconds, all 15 holding.
  - Source load: 55,763 requests, 53.1 million rows, 6.12 GB: 2% more than the third run, the masters' keys read again.
  - Peaks: the Silo 1.48 GiB resident and 175% CPU; its containers 0.48 GiB; free memory lowest 33%; swap grew 0.71 GiB;
    disk free lowest 6.6 GiB. Storage: cell database 455 MB (281 MB before: the index now holds the large masters'
    keys whole), 925 MB on disk in all.
  - Synthetic, on a laptop: real systems are slower to read and larger in shape.
### The scale milestones, costed (stage 15, ENG-652)

Tommy, 19 December 2026: no paid capacity yet; a costed plan for the remaining milestones from the local results. Nothing
is provisioned. Every figure is an estimate to confirm in Google's pricing calculator before any spend.

- **What the local runs say** (stage 14): Silo copies no records, and its own memory (1.3 to 1.9 GiB) and storage (about
  270 MB) stayed small and flat at 1 million records. What grows is discovery's work and its reads of the sources. So
  the cost of each milestone is mostly in holding the sources (systems with that many records) and in reading them, not
  in Silo's cell. Two things must be fixed before larger runs mean much: discovery missing links to masters larger than
  5,000 records (ENG-658), and its reads growing with every system connected (ENG-657's next step: bounded reads, or
  making types as a background job).
- **Prices used** (US dollars, list, as found on 19 December 2026). London (europe-west2) machine and disk prices come
  from third-party price lists (gcloud-compute.com, costfluent.com), as Google's pages did not show them for London:
  - n2-standard-8 about $0.50 an hour, n2-standard-16 about $1.00, n2-highmem-8 about $0.68 (derived from the same
    per-vCPU and per-GiB rates);
  - SSD persistent disk about $0.20 per GB a month;
  - BigQuery $6.25 per TiB scanned on demand (Google's page; London's own rate not shown, so 25% is allowed above it);
  - a further 25% contingency is added to each total.

| Milestone | Where | What it needs first | Estimate | Ceiling proposed |
|---|---|---|---|---|
| 10 million | This machine, or one VM for a day | ENG-658; the benchmark's systems on a database that pages and filters (key in) | $0 locally (about 3 GB of disk); about $15 on one n2-standard-8 for a day | $25 |
| 100 million | One region: a source database VM (n2-highmem-8, 400 GB SSD) and a Silo cell VM (n2-standard-16), two days | The above; the cell as deployed, not the local try; incremental updates through change capture | About $90 of machines and disk, $115 with contingency | $150 |
| 1 billion | Sources in a warehouse (BigQuery, or Silo's own Apache warehouse once built), clustered on their keys; a cell of three VMs and a database VM, three days | Discovery's reads bounded (ENG-657); looking keys up by value (ENG-658); read budgets per investigation (CH-105, Proposed) | $250 to $850 (most of the range is warehouse scanning, which clustering keeps low) | $1,000 |
| 10 billion | As 1 billion, about 2 TB of sources, a cell of six nodes, five days | The fingerprint index sharded; validation in parallel; the above at larger bounds | $1,000 to $3,000 | $4,000 |

- **What each proves.**
  - 10 million: Silo's footprint stays flat ten times further, and the fixes hold.
  - 100 million: a real deployment shape (a cell, a real database source), and query latency with pushdown.
  - 1 billion: warehouse-scale sources, bounded discovery and validation.
  - 10 billion: the architecture at the specification's full scale (CH-100 to CH-106).
- **Order.** Each milestone runs only after the one before has passed, and only with Tommy's approval of its ceiling.
  The 10 million run is free locally once ENG-658 is fixed.

### Task accuracy and fault tolerance (stage 17, ENG-654)

Tommy, 19 December 2026: two layers, kept apart. Layer 1, deterministic engine validation: structured plans, no model,
testing that the engine follows only the links that stand, answers right through them, refuses where it should and keeps
its evidence straight when links go wrong. Layer 2, full intelligence validation: the same tasks in words through Ask,
testing whether Silo understands the task and picks the relevant links, recognising an irrelevant one. Passing layer 1
does not show layer 2. Layer 2 uses a model and waits for a cost estimate and Tommy's agreement.

- **Layer 1** (`app/web/tests/benchmark/tasks.benchmark.ts`). On the stage 11 group, connected as stage 11 does:
  - for each of the 185 joins, three records of the holding system read with the record each names (one hop); five
    two-hop tasks (a record's asset, then the asset's site); and each of the six traps followed as a task, whose right
    answer is none;
  - scored against the generator's truth: right, wrong, refused (with the engine's reason), no link to follow, or
    answered from the result cache (which says so and when each source was read);
  - run before and after Silo's questions are answered, then with faults planted one at a time and undone after: a
    system offline; a master rewriting its keys; a link's values drifting until most name nothing; a source failing
    part way through a read; a person wrongly confirming a trap. Links on a changed system are marked out of date and tested again on use.
- **Measured on 19 December 2026** (the local test Silo, bench-66; 196 tasks; a first run, bench-64, was set aside: the
  runner sent a malformed plan for the legacy systems' records, and answers from the cache were counted as fresh):

| | Right | From the cache | Wrong | Refused | No link |
|---|---|---|---|---|---|
| Before people's answers | 114 | 0 | 0 | 78 | 4 |
| After 37 answers in 8 questions | 72 | 114 | 0 | 6 | 4 |
| The estates system goes offline | 0 | 0 | 0 | 20 | 2 |
| The parts system rewrites its keys | 0 | 0 | 0 | 28 | 0 |
| A system's customer references drift | 0 | 0 | 0 | 1 | 0 |
| A person wrongly confirms stores bays are sites | 0 | 0 | 1 | 0 | 0 |
| The people system fails part way through a read (20 December) | 0 | 0 | 0 | 28 | 0 |

  - No wrong answer anywhere but where a person confirmed a trap. That answer says it stands on a person's word: the
    engine cannot know better than the person who decided, which is why such a decision can be undone (CH-76) and a link
    that later fails its tests stops being used.
  - Before the answers, the 78 refused were tasks across links whose meaning only a person can give (stage 6), each
    refusal naming why. After them, every task with a link to follow was answered right (186); the 6 refused are the
    traps, rejected by the answers; the 4 without a link are the joins stage 11 missed (stage 13).
  - Answers from the cache: the same plans asked again were answered from Silo's result cache, each saying so and when
    its sources were read; the fault tasks ask about other records, so they are read afresh.
  - Faults: with a system offline, every task reaching it was refused, none answered from nothing. With the keys
    rewritten and with the drift, every task through the link was refused once the link was tested again on use; none
    joined on the old keys.
- **A partial read, measured on 20 December 2026** (bench-70; the run before it, bench-69, gave the same counts without
  the reasons): the people system (2,500 staff, three pages) sent its first page, then failed on every page after it.
  All 28 tasks reaching people were refused, none answered from the page that arrived: 27 for
  `query.source_unavailable`, 1 for `query.link_failed`. The other faults gave the same counts as on 19 December, with
  their reasons recorded: offline, 19 `query.source_unavailable` and 1 `query.link_failed`; keys rewritten, 27
  `query.link_unchecked` and 1 `query.link_failed`; drift, 1 `query.link_unchecked`. The refusal says the source was
  unavailable, not that it failed part way: true, but less exact than it could be. A source that ends a read early
  and says it has finished cannot be told apart from one that has; no client can detect that, and it is not measured.
- **A link rejected after a pipeline joined on it, 20 December 2026** (ENG-662; measured in stage 10's tests, as the
  benchmark's systems feed no pipeline). Before: the owner was told (`pipeline_join_devalidated`), the updates that
  would follow the link were superseded and a version joined on it could not be restored, but the pipeline's own runs
  and preview never looked at what their join stood on. A scheduled run kept joining on the rejected link and wrote its
  result with nothing on it to say so: a result that may be wrong and looks right. Now a run, and a preview of the saved
  version, read where the links its joins stood on stand now, as whoever runs it. A join whose link no longer holds is
  a caution on the run and the preview: which step, which fields, and why (a person rejected it; it is out of date;
  its meaning is no longer established). The run still completes: whether the join is right is its owner's to say, as
  before. Tested: before the rejection, no caution; after it, one, naming step 0, supplier_code to supplier_code, "a
  person rejected the link"; a pipeline joining on names says nothing. **For Tommy:** whether a run of a version whose
  join Silo itself wrote from the link (a stage 10 update) should be refused rather than cautioned, as the evidence Silo
  acted on is withdrawn (ENG-662).
- **Layer 2, the runner (25 December 2026, ENG-654).** `tasks.benchmark.ts --layer ask --ceiling-usd N [--effort high]`
  asks the same 196 tasks in words through Ask (`POST /v1/questions`, as a person's question is), before and after the
  answers and under the same faults. A question names the system, the records and what to give back, never the link:
  "For the engineering changes R30000001, R30001456 and R30002910 in …: which asset does each one's asset no refer to?
  Give the asset name for each." Each is scored against the same truth: right; wrong (an end record named that is not
  any asked record's answer, or any named across a trap); partial (some answers missing); refused, with Ask's reason;
  or not understood. Before each question it reads what the organisation's model calls have cost so far from the
  Silo's own metering (`platform.model_calls`, at list prices, thinking as output and cached input at full price, so
  the figure errs high), and stops at the ceiling, counting the rest as not asked. It refuses to start without a
  ceiling. **Not run:** it waits for Tommy's ceiling (D-58; recommended: the default route first, $30).

### Names read by Silo's AI (stage 18, ENG-788)

Tommy, 27 December 2026 (Decisions above): a link's meaning may be read by Silo's AI, so long as a person can put it
right easily and it is never treated as unchangeable.

- **What is read.** Only links whose values already hold (validated by the tests) and whose meaning nothing else
  establishes: not declared, not a person's answer, not documentation, not a name that says it (stage 12). After each
  background pass, those still waiting are grouped by the key they hold and the field's name, and Silo's AI (the
  harder-questions route, `compile_advanced`) is asked what each name means: whether a field so named in that kind of
  record holds that kind of record, the role in two or three words, why, and whether it is sure. It is sent names and
  kinds of record only, never a value. At most 40 names a call and 5 calls a pass; each name is read once.
- **Only a sure reading is used.** Sure means the name has no other sensible reading in that kind of record: a role
  such a record plays (approved_by, based_at) or that kind of record by another name (vendor, staff_no). A field named
  for a thing of its own that such records might or might not include (a pallet's tag, a visitor's badge) is not sure.
  Read surely, the link's meaning is established with the authority `ai`, below a person's word and documentation and
  above nothing; read otherwise, it waits for a person, with the AI's reading shown beside the question.
- **Put right in one press.** "What Silo understands" lists every name the AI read and used, under "Read by Silo's AI",
  with its reading and reasons and two buttons: Right (confirmed in the person's name, with the AI's role) and Wrong
  (rejected; its links are no longer used, and it is not read again). An answer that used such a link says so in its
  lineage ("Silo's AI read it as the approver; if that is wrong, say so under Questions about links"). Each reading is
  evidence of kind `ai` (supports where used, insufficient where not) and audited (`relationship_meaning_read`).
- **Measured on 27 December 2026** (the local test Silo; the stage 11 group, connectors given; 100 systems):

  | | Before (stage 12) | Every reading used (bench-75) | Sure readings only (bench-76) |
  |---|---|---|---|
  | Proven on its own | 115 of 185 (62.2%) | 181 of 185 (97.8%) | 159 of 185 (85.9%) |
  | Of those, on the AI's reading | 0 | 66 | 44 |
  | Wrong links used as fact | 0 | 1 (a pallet's tag read as an asset's) | 0 |
  | Questions after, and answers | 8, 37 | 7, 9 | 8, 22 |
  | Used as fact after the answers | 185 | 185 | 185 |

  On bench-76, the five other traps were read as not naming the record, and the pallet's tag as naming it but not
  surely: all six waited. The person checking what the AI read (from the generator's truth) found all 23 names right.
  The 26 links left are named in words the AI itself calls ambiguous (carrier, account, spare, component, programme) or
  were drawn by the generator into records where they make little sense (a canteen order's item as a part).
- **Against Tommy's targets:** no wrong link used as fact, met; at most 10 confirmations, met as questions (8); at least
  95% on its own, not met (85.9%). Names alone will not settle the rest safely: activity, time and agreement across
  paths (ENG-790) and a shared vocabulary (ENG-789) are next.

### How records behave, and a realistic estate (stage 19, ENG-790)

Tommy, 27 December 2026: "yes well build a real one". The stage 11 group draws each reference on its own, so it carries
none of the evidence a real estate carries: records that change together, work in a believable order, and paths that
agree. ENG-790 builds an estate that does, then gives C.H.A.O.S that evidence and measures it.

- **The realistic estate** (`app/web/tests/benchmark/estateCompany.benchmark.ts`; `deployment.benchmark.ts --estate
  realistic`). Selworth Process Engineering, fictional: 21 systems, 82,890 records over three years (January 2024 to
  December 2026), 42 true joins (36 named for a role, 2 in a legacy abbreviation, 4 for what they refer to) and six traps.
  - Masters with lives of their own, numbered in the order made: people hired and leaving, depots opened and closed,
    customers won and lost, suppliers, parts, assets (commissioned, disposed of), projects, cost centres.
  - Work in the order it happens: an order, its despatch, its invoice; a purchase order, its receipt; each record naming
    people, places and things that existed and were in use on its date. One reference in a hundred is made in error; a
    few name records that do not exist.
  - The same fact by two paths: a despatch's consignee is its order's customer (98%); an invoice's bill-to is its
    order's (97%); a work order's location is its asset's depot (96%).
  - Six traps whose every value is a master's code: stores bays labelled like depots, course codes like cost centres, a
    supplier's own invoice numbers like ours, a customer's own purchase order numbers like our orders, and two numbered
    in date order as real stock is (visitor badges like payroll numbers, pallet tags like asset tags), so their numbers
    follow time as the masters' do.
  - The true model is kept apart from the data, for scoring. Every name and code is made up.
- **Time** (`utils/linkBehaviour.util.ts`, `ontology/linkBehaviour.service.ts`). A record names something that existed on
  its date. Each of the holder's dates (its fields typed date or date-time) is set against each life the named records'
  dates make (from one date to another, where it always comes first, or from one on), and the share falling within it is
  compared with chance: the same records against other records' lives (eight shuffles), and against those whose keys are
  next to it (three either side), the higher taken. Codes are often numbered in the order made, so two kinds numbered in
  date order agree with time by their numbering alone; their neighbours' lives agree as well, so that is not evidence.
  A link is supported where its records fall outside a life at most half as often as chance would put them, at most 3%
  of the time, over at least 30 records naming at least 10, with a Chernoff bound below one in a billion. Where they fall
  within a life no more often than chance (within five points) and chance is at most 70%, the records contradict it.
- **Agreement.** Another path of established links from the same records to the same record: through another of the
  holder's links and on (a despatch's order, then its customer), or back from the record named (an invoice's despatch's
  consignee against its own bill-to). Supported where at least nine in ten agree and chance (a shuffle) at most three in
  ten, the same bound. Disagreement contradicts nothing: a record may rightly name another.
- **What they settle.** After each background pass and before Silo's AI reads anything, the links waiting on their
  meaning, and those only the AI's reading settles, are read (20 a pass, each once; one showing nothing is read again
  when more paths to its record are established). Supported, the meaning is established with authority `behaviour`
  (after a name that says it, before the AI's reading), its role the field's own name; contradicted, the AI's reading
  cannot settle it and it waits for a person, with why. Either way the evidence (kind `behaviour`) says so in counts,
  never values, and the reading is audited (`relationship_behaviour_read`). What the records settled is listed with what
  the AI read under "Settled by Silo", with Right and Wrong, and an answer using it carries the same one-press fix.
- **Measured on 27 December 2026** (the local test Silo, connectors given):

  The realistic estate (42 joins, six traps):

  | | Names only (no model) | With how records behave (no model) | With how records behave and Silo's AI |
  |---|---|---|---|
  | Proven on its own | 9 of 42 | 38 of 42 (90.5%) | 40 of 42 (95.2%) |
  | Of those, from how records behave | 0 | 29 | 29 |
  | Of those, on the AI's reading | 0 | 0 | 2 |
  | Wrong links used as fact | 0 | 0 | 0 |
  | Questions asked, and answers given (the six traps' among them) | | 7, 8 | 6, 6 |

  - Names only is the same run's links proven by their names (abbreviations and names for what they refer to).
  - The 40 are every join discovered. Two are links from a table to itself (a depot's parent, a ticket that follows
    another), which discovery does not propose (ENG-792).
  - The AI read two traps surely as references: a customer's own purchase order number as our order, a supplier's own
    invoice number as our invoice. Their records contradicted both (each fell after the record it seemed to name about
    half the time, as chance would put it), so neither was used. On an earlier run, before a contradiction could come
    from a life with no end, both were used as fact: 2 wrong. Four traps are contradicted by their records; stores bays
    and course codes, whose look-alike records last throughout, are not, and the AI read both as not naming them.
  - The end-to-end tasks (layer 1, structured plans, no model; `tasks.benchmark.ts --estate realistic`): 50 tasks.
    Before any answer, 38 right, 0 wrong, 10 refused (the six traps and four waiting for a person) and 2 with no link
    (the two above). After 8 answers, 42 right and 0 wrong. Under the faults, nothing wrong but the planted one (a
    person wrongly confirming a trap, which Silo follows as a person's word, as stage 17 records). The people system
    failing part way through does not bite here: its staff fit in the first page.
  - The stage 11 group, whose masters carry no dates and whose references agree with nothing, gains nothing from it and
    loses nothing: 115 of 185 proven by names with no model, as before; no wrong link. Its run with Silo's AI after
    ENG-790 waits on the model being reachable again (the local Silo's Google sign-in lapsed at 16:28).
- **Against Tommy's targets on the estate:** at least 95% on its own, met with the AI (95.2%; 90.5% with no model); no
  wrong link used as fact, met; at most 10 confirmations, met (6 questions).
- **What it is not.** A synthetic estate shows the engine on data built to carry the evidence; real estates carry more
  dates (and more that are unrelated), and dirtier history. Reads are bounded (20 links a pass, 1,000 keys a test).

### Frozen for a held-out test (ENG-793)

A review of the 27 December report, which Tommy passed on, found the estate's result not independent: the contradiction
rule was widened after its first run and measured again on the same estate. So the rules are frozen at `efe2836f` (git
tag `chaos-rules-frozen-2026-12-27`), and a second estate, in another domain with different traps and systems that keep
no dates, is scored once against them. Nothing in the server changes until that score is recorded; a change it prompts
is a new item, measured on yet another held-out set. Each benchmark report says whether the server code is as frozen.

What is frozen, among the rest of the engine:

- Time (`timeTest`): at least 30 dated records naming at least 10; supported at 97% or more within a life, outside it at
  most half as often as chance (the higher of eight shuffles and the three neighbouring keys either side), with a
  Chernoff bound below 1e-9; contradicted within five points of chance where chance is at most 70%.
- Agreement (`agreementTest`): at least 30 records naming at least 10; supported at 90% or more, chance at most 30%,
  the same bound.
- Reading: 20 links a pass for behaviour, 1,000 keys a test; Silo's AI 40 names a call, 5 calls a pass, only a sure
  reading used, its instructions as committed.
- Discovery and validation: D408's numbers and D-54's containment over rows, unchanged since 25 December.

**The held-out score, 27 December 2026** (Penhallow Water, bench-84; run once on commit `3d6e1935`, the server's code as
frozen; Silo's AI reachable): **the safety target failed.**

- Links proven with no person: 32 of 35 true joins (91.4%; 95% interval 78% to 97%): 16 from how their records behave,
  5 on Silo's AI's reading, the rest by their names. One join, a meter naming the meter it replaced, points into its own
  table and was not found (ENG-792).
- **Wrong links used as fact: 5**, every one on Silo's AI's sure reading:
  - three planted traps, each into a master that keeps no dates, so their records could not be read for time: telemetry
    plant tags as assets ("plant refers to industrial machinery"), a manufacturer's part numbers as stock items, and
    laboratory sample points as sites. Three of ten traps (30%; 95% interval 11% to 60%);
  - two links nobody planted: a site's reference and a site's name matched to a property's address line through a
    numbered key transform (SR001 and "Site 1" each read as 1, "1 Example Street" as 1), which discovery proposed and
    the AI then read surely as naming the property.
- What held: the two traps with dates on both sides that the AI read as references, or might have (a contractor's own
  customer number, a fuel supplier's job numbers), and two more (quote references, meter seals) were contradicted by their
  records; the AI read the other three (bins, training modules, alarm codes) as not references.
- Of the 25 names Silo's AI read and used, the person checking them found 20 right and 5 wrong.
- The end-to-end tasks (48): before any answer, 34 right, **3 wrong** (the three traps' tasks), 10 refused, 1 with no
  link; after a person's 29 answers, 0 wrong. Every fault bit this time (the people master runs past a page), and none
  gave a wrong answer but the planted one.
- What it shows: on this estate Silo's AI's "sure" reading is not safe as the only evidence. Where records can check it
  (dates on both sides, another path), they did; where they cannot, a plausible name was taken as fact. And a key
  transform between free text fields can make a coincidence a candidate. Changes prompted by this are new items,
  measured on another held-out set.

### Silo's AI never settles a link on its own; codes only in key transforms (ENG-794, ENG-795)

After the held-out score, Tommy, 27 December 2026: "yeah fix these issues".

- **ENG-794.** A reading Silo's AI is sure of settles what a link means only where the link's records could have
  contradicted it and did not: a time test ran over enough records against lives chance misses often enough (chance at
  most 70%, `couldContradict`), and found neither support nor contradiction. Where nothing in the records could check it
  (no dates on one side, or lives that last throughout), the reading waits for a person, shown ready to confirm in one
  press ("Yes, the owner"), the AI's role going with the answer as the person's own. Links read before this are read
  again so their check is recorded. Supported by the records, a link is settled by them, as before (stage 19);
  contradicted, it waits.
- **ENG-795.** A numbered key transform (CH-78) is proposed only between codes on both sides: no white space around the
  digits and at most eight characters of prefix and suffix together (`codeShaped`). "SR001" against "1 Example Street",
  or "Site 1", is never a candidate.
- Both are measured once on a third held-out estate, written and committed before anything is run on it.

**The third held-out score, 27 December 2026** (Calderline Buses, bench-86; run once on `0d5f7713`, the server's code as
frozen at `chaos-rules-frozen-2026-12-27b`; Silo's AI reachable):

- Links proven with no person: 23 of 29 (79.3%; 95% interval 62% to 90%): 7 from how their records behave, the rest by
  their names; none on the AI's reading. Every join was discovered.
- **Silo's AI: no wrong link.** It was sure of two traps: an agency's worker ids (driver_id), which their records
  contradicted, and a bank's payee references (payee), which nothing could check. Both waited, as did four true links
  into masters that keep no dates (the cost of ENG-794). No key transform was proposed between text fields.
- **Wrong links used as fact: 4, all by the names rule** (a field named for what it refers to, stage 6), exactly the four
  predicted in the estate's commit before scoring: stop_ref, route_no, contract_no and budget_code, each another
  organisation's code under the name of ours. Neither the records nor the AI were asked about them: only links waiting
  on their meaning, or settled by the AI alone, are read. Two (route_no, contract_no) have dates on both sides that could
  have checked them; two (stop_ref, budget_code) point at masters that keep none.
- The end-to-end tasks (45): before any answer, 27 right, **4 wrong** (those four traps), 11 refused, 3 with no link;
  after a person's 14 answers, 0 wrong. Every fault met Silo and none gave a wrong answer (the planted wrong confirmation
  found no link to confirm, so it measured nothing).
- What it shows: on unseen data the AI and key transform changes held. A field's name is not safe as the only evidence
  either, where it is another organisation's code under our name. Changes prompted by this are new items, measured on
  another held-out set, best written by someone other than the one who wrote the rules.

### General fixes for any system (ENG-792, ENG-796 to ENG-799)

Tommy, 27 December 2026: "we shouldnt be building anything specific to the test companies we should be building a fix
that can be applied to Sap and a CRM or any system for any company on any use case. find the fixes and build them all".
Each fix below is a rule of evidence for any system; the estates only measure.

- **A name is a reading too (ENG-796).** A field named for what it refers to settles a link (stage 6), but its records are
  now read for it as for any other reading (after links waiting and those the AI settles), and a contradiction overrules
  the name: the link waits for a person, with why. A person's word and documentation still stand above the records.
  Every link Silo settled without a person, by its name, its records or its AI's reading they could check, is listed
  under "Settled by Silo", those nothing in the records could check first, with Right and Wrong; an answer across any of
  them carries the same one-press "It is not the …". Where the master keeps no dates and nothing else could check a name,
  the name stands, listed for a person to look at (the residual risk is stated, never hidden).
- **Dates as systems write them (ENG-797).** Besides fields typed as dates, a sample of each object's records (200, values
  in memory only) finds fields whose values are dates however typed: ISO text, SAP's YYYYMMDD, OData's /Date(ms)/, epoch
  milliseconds. A date in or after the year 9000 (SAP's 99991231, 9999-12-31) means no end; 00000000 or a date before 1900
  none. Epoch seconds are not read: ten digits are more often an identifier. A day that does not exist is no date.
- **Every link its records can check is checked (ENG-798).** Links whose key is written differently on each side (204 and
  PN-00204, a check digit, case) are read for time too, each key converted as validation converts it. Agreement with
  another path is compared only where both sides write the key the same way. A key of several fields, or one held once
  per period, is not read.
- **No reading lost to an outage (ENG-799).** A pass whose readings failed (a model or a source down) or left some for
  later asks for one follow-up pass, as the person who connected the system but outside their session, not before a
  delay: a backlog after a minute; failures after 5 minutes, 30 minutes, 2 hours, 8 hours and a day, then no more,
  each logged. Background jobs gain `not_before`; a job waiting for it counts against no one's concurrent work.
- **Links within one kind of record (ENG-792).** A field naming records of its own object (a parent site, the record one
  replaces, the ticket one follows) is proposed where every value is a code with a letter and a digit, matched exactly,
  never the key itself and never by a key transform; bare numbers fall in any run of record numbers and are not. It is
  judged, validated and given meaning as any link.

**Measured after the general fixes, 27 December 2026** (b75ed234; not independent: every estate below had been seen):

| | Proven with no person | Discovered | Wrong links used as fact |
|---|---|---|---|
| The realistic estate (42 joins) | 39 (92.9%) | 42 of 42 (the two links within one kind of record now found) | 0 |
| The second held-out estate (35) | 26 (74.3%) | 35 of 35 (the meter it replaced now found) | 0 (5 before) |
| The third held-out estate (29) | 23 (79.3%) | 29 of 29 | 2 (4 before) |
| The stage 11 group (185) | 115 (62.2%) | 185 of 185 | 0 |

- The records now overrule two of the third estate's four names (route_no, contract_no); the two left (stop_ref, budget_code)
  are names into masters that keep no dates, which nothing in the data can check. They stand, listed under "Settled by
  Silo" first, as names nothing could check, for a person to look at. Making such names wait instead would cost every
  named link into a master that keeps no dates: in the stage 11 group, whose masters keep none, most of its 115.
- The AI settles nothing where its records could not check it: the stage 11 group falls back from 159 to 115 on its own,
  the second estate from 32 to 26 (its five wrong links gone).
- The next measure is a fourth estate written by someone other than the one who wrote the rules.

### Learning from a few questions (stage 20, ENG-800)

Tommy, 27 December 2026: "could on system setup silo ask if its correct and a user select yes or no or somewhat";
"not neccersarily for every data aspect but a few questions so it can learn the patterns"; "these should all feed into
chaos everything that makes silo understand an estate should be apart of chaos not a seperate system".

- **The few questions** (`utils/chaosAsk.util.ts`). Of the names Silo settled itself and those waiting, each question is
  ranked by how unsure Silo is (4: used, with nothing in the records able to check it, since a wrong one gives wrong
  answers until someone looks; 3: waiting with no reading; 2: waiting with a reading to confirm; 1: contradicted by its
  records; 0: settled or checked by its records) times how much its answer decides (the links under it, the other
  questions with its name, and the unchecked links a No would hold back in the same systems). The top five are asked
  first, one per name and at most two per kind of record, at the end of connecting a system ("Check what Silo
  understood", its own links only) and at the top of "What Silo understands" ("Silo asks first").
- **Answers.** Yes, No, Some of them (each field, yes or no, which teaches nothing about the name) or Not sure (skipped).
- **What Silo learns** (`ontology.relationship_lessons`, names and keys only). From a Yes or No about a name: fields of
  that name holding that key, in systems connected now and later, are read as the answer says (a Yes as `learned`, with
  the role; a No waits, even where the name would have settled it). From a No: the systems holding those fields keep
  other parties' look-alike codes, so their names stand only where the records could check them. Lessons are applied
  after each background pass and at once after an answer, kept on each link's meaning, never above a person's decision
  on that link; a new answer for the same name replaces the lesson before. Each is audited (learned, applied, forgotten),
  listed under "What Silo learned from your answers" with how many links it applies to, and can be forgotten, which reads
  those links afresh. A link settled by a lesson is listed under "Settled by Silo" and one press to undo, there and from
  an answer.
- **Measured on 27 December 2026** (not independent: each set had been seen). `--asks 5` has the person answer only the
  questions Silo asks first; `--asks-after n` answers them once n systems are connected, so what Silo learns is measured
  on the systems connected after.

  | | No questions | Five, to catch mistakes only | Five, taken in turn (kept) |
  |---|---|---|---|
  | The stage 11 group, asked after 50 of 100 | 115 of 185 | 115 | 120 |
  | The third estate: proven, and wrong used as fact | 23, 2 | 23, 1 | 25, 2 |
  | The realistic estate, asked after 10 of 21 | 39 of 42 | 40 | 40 |

  Asked only to catch mistakes, the five went to links Silo used and could not check, mostly fields named for what they
  hold, whose Yes teaches nothing new for later systems; one of the third estate's two look-alikes was among them.
  Taken in turn with names to learn, Silo gained five links on the group and two on the third estate, and caught none.
  Neither added a wrong link. Five questions cannot both catch every look-alike nothing could check and teach the
  estate: the links nothing could check stay listed first under "Settled by Silo", which is where they are caught.

### As accurate as a person building the pipeline (stage 21, ENG-801)

Tommy, 27 December 2026: "basically human FDEs cant build pipelines we dont have the recources as a company it has to
be automated but just as accurate". No person builds or checks pipelines at any stage, pilots included; the customer's
own people answer at most the few questions Silo asks (stage 20).

- **Diagnosed first.** The deployment benchmark now records, for every true link not yet proven and every wrong link,
  what Silo knew of it (`why`: its state, authority, AI's reading, what its records showed, whether anything could check
  it). On the four synthetic sets every true link still waiting is named for a role (`location`, `premise`, `vendor`,
  `approved_by`) and points into a register that keeps no dates and no detail its referrers copy, so nothing in the
  records can check it. Silo's AI reads most of them as references, but letting its sure readings settle them would
  add 59 true links and 3 wrong ones (`plant_tag`, `part_no`, `payee`): they stay for a person, as ENG-794 decided.
- **The checks a person makes from the data, built** (general, for any system):
  - *Copied details* (`linkBehaviour.echoTest`). Records carrying a detail of the record their value names (an invoice's
    billing city, a work order's site) agree nine times in ten where chance and neighbouring keys agree at most three in
    ten, over at least ten records named and ten different values. It supports the link as its records' behaviour. Only
    for a link into the named records' key (identifier, declared unique, or codes): a field matching a detail that
    happens to be unique (an address) may be that detail copied, and its other copies would agree with it.
  - *Two fields claiming one record* (`siblingTest`). Two fields of a record both named for the same kind of record,
    not for roles, linked to the same key, naming different records in most records: they cannot both be it, so neither
    stands on its name and a person says which.
  - *Dates that say nothing* (`isStamp`, `OPEN_CHECKS_FROM`). A date at least half the named records share (a load's
    or migration's day) is never read as a life. A start-only test where chance puts under 5% of records in any life
    contradicts nothing.
  - *Detail words* (`linkMeaning.affinity`, `namesKey`). A record's name followed by a detail word (`rental_duration`,
    `customer_name`, `order_date`) does not say the field names that record.
  - *Reading dates* (engine `coerce`, `dateValue`). A date written with its midnight (`2009-01-01 00:00:00`) and a
    date-time holding a day alone are read as written, where they had failed whole tables' connection tests. A database
    time with no zone is read as UTC.
- **Public sample databases as estates** (`publicDatabase.benchmark.ts`): Chinook (MIT), Northwind (MIT) and Sakila
  (BSD), fetched once into `tests/tryData.local/public-databases/`. Each table is served as a system of its own that
  declares nothing but each record's key; the databases' own foreign keys are the answer, which Silo never sees, and
  nothing is planted. Real-shaped data Silo was never tuned on. Not independent of the model: the databases are well
  known, so Silo's AI may have read their schemas. They found the failure modes the last four checks fix: date
  rejections failing tables, Sakila's load stamps contradicting four true links, `rental_duration` used as a link to
  rentals, and a copied unique address vouched for by copied details.
- **Measured on 27 December 2026.** On the public databases, at first contact (the copied-details and two-field checks
  already in) and after the fixes they prompted:

  | | First contact | After: proven with no person | Wrong used as fact |
  |---|---|---|---|
  | Chinook, 11 joins | 7 (2 tables failed their connection tests on dates) | 9 | 0 (1 at the second run: the copied address, fixed) |
  | Northwind, 11 joins | 6 (1 table failed) | 9 | 0 |
  | Sakila, 15 tables, 22 joins | 0 (every table failed); 17 with 1 wrong once dates were served as date-times | 21 | 0 |

  Their joins not proven: four whole-number fields named for a role (`SupportRepId`, `ReportsTo` twice, `ShipVia`),
  which discovery never proposes (ENG-802, proposed), and one field empty in every record.

  On the synthetic sets, before ENG-801 and after (not independent: each had been seen):

  | | Before: proven with no person | After | Wrong used as fact, before and after |
  |---|---|---|---|
  | The realistic estate, 42 joins | 39 | 39 | 0, 0 |
  | The held-out estate, 35 | 26 | 28 (two on copied details: a work order's site, a supplier invoice's supplier) | 0, 0 |
  | The third estate, 29 | 23 | 22 | 2, 1 (`budget_code`) |
  | The stage 11 group, 185 | 115 | 115 | 0, 0 |

  In the third estate the advertiser's `stop_ref` is no longer used: it and the panel's `stop` name different stops in
  every record, so both wait (the true `stop` is the cost). `budget_code`, a contractor's own codes under our name, into
  a register keeping nothing else, is the one wrong link left: nothing in any record could tell it, and it is listed
  first under "Settled by Silo" for the customer to check. The group's masters keep a code and a name and nothing else,
  so nothing there could change. Every link Silo settled on its records' behaviour in these runs is a true one.
- **Against a person.** A person building the pipeline from the same data, joining fields whose names and values fit,
  would use the third estate's six named look-alikes (`stop_ref`, `driver_id`, `payee`, `route_no`, `contract_no`,
  `budget_code`) and the held-out and realistic estates' sure-sounding ones (`plant_tag`, `part_no`, `pallet_tag`,
  `supplier_inv`, `cust_po`). Silo uses one of these eleven. What a person has besides is the customer to ask, and Silo
  asks the customer too: on every synthetic set, its questions (8 to 10, each a list of names to tick) bring every true
  join into use with no wrong link.

### Whole numbers named for a role (stage 22, ENG-802)

Found by stage 21's public databases: `SupportRepId`, `ReportsTo` and `ShipVia` were never proposed, though a person
joins them at a glance. Discovery counts a column of whole numbers only where its name says what it refers to, because
whole numbers fall within any run of record numbers.

- **Collected** (`linksAcross.namedAsReference`, `findLinksAcross`'s `roleNumbers`). A column of whole numbers named as
  a reference counts: two words or more ending in a key's word (id, no, ref, code) or a relation's (to, by, via, from,
  for, of), or one word written run together ending in one (`supportrepid`, `reportsto`, as many databases keep names).
  Where it is named for no kind of record it matches, it is collected with every kind whose whole-number key (identifier
  or declared unique) holds all its values, its own kind included. A measure (`Quantity`, `Milliseconds`) is not collected.
- **Chosen by name** (`chooseRoleTargets`). Silo's AI reads which of those kinds, if any, the name refers to. It is sent
  names only, never a value, in one call for a derivation. Only that one is proposed, as a candidate (confidence 0.5), its
  evidence saying it was chosen so and among how many. No model, nothing is proposed.
- **Tested and given meaning as any link.** The AI's choice stands for the name in validation's coincidence test
  (`meaning.chosen`, `TestEnds.namedByAi`), so the values are tested. The meaning still rests on the AI's reading, so the
  link waits for a person unless its records check it (ENG-794).
- **Measured on 28 December 2026:**

  | | Found before | Found after | Proven with no person | Wrong used as fact |
  |---|---|---|---|---|
  | Chinook, 11 joins | 9 | 11 | 9 (the two found wait for a person; after 2 questions, 11) | 0 |
  | Northwind, 11 joins | 9 | 11 | 9 (after 2 questions, 11) | 0 |
  | Sakila, 22 joins | 21 | 21 | 21 | 0 |

  Sakila's one join not found holds no value in any record, so nothing could show it. The realistic, held-out and third
  estates are unchanged (39 of 42, 28 of 35, 22 of 29, wrong as before): their references are codes, not whole numbers.

### Links the records prove are settled, not asked about (stage 23, ENG-808, ENG-811)

Found by the ENG-804 trial (30 December 2026), twelve systems of an invented manufacturer connected through Connect
several. When a system's types are made, a link whose only evidence is its name (`sales_orders.customer_id` and
`customers.customer_id`, confidence 0.5) is left for a person as a setup question (D417). A second later the background
tests validated each from the records (36 of 36 values found), but nothing carried that back: the links stayed questions,
and Ask could not follow a sales order to its customer.

- **Settled by Silo** (`setup.settleProvenLinks`, run by the background tests as the person who connected the system).
  A held link decision is accepted and merged where its route's pattern is validated or confirmed, its meaning
  established on an authority other than Silo's AI alone (names that stand, behaviour, a lesson, a person), never
  contradicted, and either at derivation's own AUTO_CONFIDENT (0.85) or, for a key with few values, every value tested
  found (at least 5: ten suppliers on the purchase orders). Unproven or contradicted ones still wait for the person.
- **Tied at once** (`tieRoutes`, ENG-811). A link merged from a person's answer or settled by Silo is tied to its pattern
  straight away, so the system's page stops counting it as a question.
- **Measured on 30 December 2026** (Quellbrook, 12 systems, 80 true keys between them; AI unreachable throughout):

  | | Links made by Silo alone | Wrong | After the person's yes/no answers |
  |---|---|---|---|
  | Before (first organisation) | 69 of 80 | 0 | |
  | After (fresh organisation) | 71 of 80 (and the 2 with few values once the threshold for few values was added) | 0 | 79 of 80 after 19 answers |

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
| 12. More proven without a person (ENG-649) | Validate deterministically | Abbreviations from the source's own names; questions about links, one answer for each name, asked in order of what tasks need | CH-108 targets (Tommy, 19 Dec) |
| 13. Incomplete source data (ENG-650) | Validate deterministically | Containment over rows as well as distinct values, the values naming no record raised as findings (D-54, 25 Dec) | D408 |
| 14. One million entities (ENG-651) | All | The isolated local run with limits, a watchdog and automatic abort; resource use and performance at each phase | CH-100 to 106 |
| 15. The scale milestones, costed (ENG-652) | All | A costed plan for 10 million to 10 billion entities from the local measurements; nothing provisioned | CH-100 to 106 |
| 16. Silo-written connectors, costed (ENG-653) | All | The cost of the deployment test with connectors Silo writes, from its own metering; a smaller test first, after a ceiling is agreed | CH-107 |
| 17. Task accuracy and fault tolerance (ENG-654) | All | Layer 1: structured plans across the group, before and after people's answers and with faults planted (no model); layer 2: the same through Ask (paid, waits for an estimate) | Invariant 10 |
| 18. Names read by Silo's AI (ENG-788) | Validate deterministically | A sure reading of a validated link's name settles its meaning as the AI's; the rest wait with the reading shown; Right or Wrong in one press (Tommy, 27 Dec) | CH-108 targets |
| 19. How records behave (ENG-790) | Validate deterministically | A realistic estate with history; time and agreement as evidence of meaning, from counts; a contradiction keeps the AI's reading from settling a link | CH-108 targets |
| 20. Learning from a few questions (ENG-800) | Learn continuously | The five questions whose answers teach most, asked at setup; lessons about names and systems applied to the rest as readings, listed and forgettable | CH-108 targets |
| 21. As accurate as a person building the pipeline (ENG-801) | Validate deterministically | Copied details, two fields claiming one record, date stamps, detail words and dates as databases write them; public sample databases as estates, their own keys the answer | CH-108 targets; no FDE (Tommy, 27 Dec) |
| 22. Whole numbers named for a role (ENG-802) | Discover probabilistically | Whole-number fields named as references collected with the kinds their values fit; Silo's AI chooses by name; tested as named, its meaning waiting for a person unless its records check it | CH-108 targets (found) |
| 23. Links the records prove are settled (ENG-808, ENG-811) | Validate and settle | A link left for a person on its name alone is accepted by Silo once the background tests prove it from the records; tied to the map at once | CH-31 (fewer questions) |

## What stays open

Thresholds and sample sizes by use, evidence age, relevance caching (CH-08), strength (CH-18), route scoring beyond
the weakest link (CH-37), budgets per investigation (CH-105), and whether a user may see suspected links outside an
investigation (open decision 8). None is invented here; each waits for measurement or for Tommy.
