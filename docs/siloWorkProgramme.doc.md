# Silo does the work (8 December 2026)

Tommy, 8 December 2026: "i want people to literally be able to do there jobs in silo too … without designing for a
specific job role"; "if silo could also create its own skills too"; "not as simple as just skills and this specific
job, it should be able to do all of this for any job, it needs to be able to do it with no error, allowing users to
define the exact outputs needed".

His own example (made synthetic here): every batch he takes a production spreadsheet and looks each batch up in the
ERP. He builds an as-built list giving, for each component:

- component number;
- PAD number;
- issue, generic and detail specifications, and variant;
- the tests done (LAT, RVT, DPA);
- batch, lot and date code.

He checks it against the as-designed list, writes board minutes in a set Word template, and uploads the documents to
the PLM system. This programme is not built for that job. The job is the first test of a general engine; at least one
unrelated job is a second.

## What "no error" means, exactly

No AI can promise a perfect result, and Silo never claims to. What Silo guarantees is that **no value is ever silently
unverified**:

- **Every value in a deliverable is one of three things:**
  - read from a named source, with that source kept (a cell of an input file, a field of a record, a page of a
    document, a rule over other values);
  - entered by a person, who is named;
  - flagged, with why.
- **Every value is checked against the person's own rules for that field.** A value read by AI from a document's text
  is marked as read by AI and must pass a check or be confirmed by a person.
- **Missing is said, never filled.** No value is guessed or carried over from a similar record.
- **Nothing is published without approval.** A deliverable is published only when nothing in it is flagged and an
  authorised person has approved it. Publishing goes to a system through that system's Actions, verified and undoable
  as every write is.
- **A skill is tested before it is trusted.** Each version is tested against cases with known answers before it is
  approved, and again whenever it changes.

## The parts

| Part | What it is |
|---|---|
| **Deliverable** | What the person needs, defined exactly: a spreadsheet, a document from their own template, records written to a system, or files placed in one. Each field states its type, where its value must come from, whether it is required, and the rules it must pass. Silo can propose one from a template and a description; the person confirms every field. |
| **Template engine** | Fills the person's own Word or Excel template exactly: placeholders replaced, a marked table row repeated for each item, formatting untouched. Deterministic: no AI touches the file. |
| **Skill** | How a piece of work is done, kept and versioned: `SKILL.md` (the procedure in words), and alongside it the inputs, the capabilities it may use (types it reads, Actions it may take), its deliverables, its checks (rules across values, such as as-built against as-designed), its templates and its tests. Exported and imported as a folder. Isolated to its organisation. |
| **Work engine** | Runs a skill in a workspace, in stages: gather the inputs, find every value with where it came from, check every rule, produce the deliverables, list what is flagged, wait for review, publish. A long run is a background job and can be left and resumed. |
| **Skill generation** | Where no skill covers the work, Silo drafts one from the request, the attached files and templates, and what it can reach. It dry-runs it on the inputs it was given and asks the person what it cannot settle. Once they confirm, it is kept as version 1 for review. It also offers to keep a finished piece of work as a skill, and notices work done repeatedly. It drafts skills from procedures and SOPs it is given, and combines existing skills. |
| **Evolution** | A correction made in review, a changed template or a better way is proposed as a new version. It is tested against the skill's cases, reviewed and approved; an approved version never changes. Every version is kept and can be put back. |
| **Governance** | A skill never grants itself a permission. It reads only what the person running it may read, and acts only through Actions they may submit. Generated code runs only in the sandbox. Approval of a skill and of each publication is by authorised people, and the author never approves their own (as for apps). |

## Stages

| Stage | What | State |
|---|---|---|
| J1 | Deliverables and the template engine: the specification, fields and source rules, Word and Excel templates filled exactly, proposed from a template, tested on files. | Done |
| J2 | Skills: the format (`SKILL.md` and its parts), the library, versions, review and approval (never by the author), templates kept with the skill. | Done, with export and import as a folder (ENG-565, below) |
| J3 | The work engine: a run (stages, every value with its source and status, checks, flagged items, review decisions, deliverables produced into Files with their markings). | Done, with publishing: once produced with an approved version, each publishing step is proposed through one of the organisation's Action types as the person, and approved and verified as that Action requires |
| J4 | Skill generation: drafted from a description, a sample's headers, templates and procedures; tried at once on the sample; questions and assumptions written into its procedure. | Done, with: an Ask conversation kept as a skill (its questions, in order, as the start of the description); work started three or more times in Ask in 90 days noticed (by conversations named alike) and offered as a skill; skills composed (finished work as another skill's input) |
| J5 | Tests and evolution: cases per skill, run on every version; corrections proposed as new versions. | Done: a settled piece of work is kept as a test case; every version sent for review runs on each case, and is approved only once each passes (the same values, the same things flagged for a person, the same items). A change is asked for in words and Silo makes it as a new draft from the skill as it is, with what people decided in review; the skill page shows values people keep setting by hand and offers to improve it |
| J6 | Workspaces (docs/siloWorkspaceProgramme.doc.md WS1–WS6) as where all of this is done. | Next |
| J7 | References: an aerospace configuration control job end to end (synthetic systems, records and templates), and unrelated jobs to prove it is general. | Done for the configuration control job on 4100 (below; `npm run try:aerospace` serves its invented systems and writes its files); a remittance reconciliation runs end to end in the service tests; a goods received note was written and run on 4100. Publishing the minutes to the PLM was not walked live (publishing is tested end to end in the service tests) |

Nothing from Airbus is used: the systems, records, procedures and templates of the reference are invented.

## A skill as a folder (J2, ENG-565)

- **The folder** is `<skill name>/`, zipped as `<skill name>.silo-skill.zip`. It holds:
  - `SKILL.md`: the procedure in words, with its name and description at the top (`---` front matter, as other tools
    that read skills expect);
  - `skill.json`: the format (`silo-skill`, version 1), the version it was made from, its change note, any markings, and
    the definition. Each deliverable's template is named by its path in the folder (`templates/<file>`), never by an
    organisation's file id;
  - `templates/`: every file kept with the skill, as it was given, each with its SHA-256 in `skill.json`.
- **Not in it:** tests. They are kept from runs and hold the organisation's records.
- **Export:** "Export" on a skill's page. It needs `skill.save`, and Files checks `file.export`. Only a version someone
  approved is exported (reviewed content only), by default the version in use. The folder goes into Files as the
  person's export: its source is the skill version (`skill_package`), its lineage the skill version, and it is audited
  as `skill_package_exported`.
- **Import:** "Import a skill" in the library, with `skill.save`. The zip becomes a new skill owned by the person
  importing it (origin "import"), under its own name or one they give:
  - its templates are kept with it, each read as a template added by hand is (a Word or Excel template must be one
    Silo fills), and the definition's paths point at them;
  - the definition is checked against this organisation's names, and what is wrong is its findings;
  - it is a draft: someone other than the importer approves it before anyone runs it;
  - it is audited as `skill_package_imported`.
- **Refused whole:** a zip that is not a skill's folder, has no `skill.json`, names a template it does not hold, holds
  a template that does not match its SHA-256, or goes beyond a skill's limits (50 templates, 10 MiB each). Nothing is
  made.

## Test cases and changes (J5)

- **A test case** is a piece of work someone settled and kept ("Keep as a test case" on the run). Its inputs are the
  run's own (files stay in Files, with their markings); its known answers are the run's evidence as settled.
- **Every version sent for review is run on every case**, as the person who sent it, each as a run of its own that is
  never settled or produced. A version passes a case when it gives:
  - the same value for every value the skill found itself;
  - the same value, or a flag for a person, where a person set or accepted it;
  - the same item-level flags (none lost, none new), and the same items.
  A difference is reported by item position and field, never by value.
- **Approval waits for the cases.** A version is approved only once every case has passed on it. A case whose files
  the person running it cannot open is reported as not run, never as passed.
- **Changing a skill by asking.** The person says what should change. A new draft version is made at once, the request
  kept as its change note (never in the job's subject); Silo rewrites it in the background from the skill as it is and
  what people decided in review (counts by field for everyone's work, reasons only from the asker's own). It is then
  tested and approved as any version; the version in use stays in use until then.
- **Improvement offered.** Where people set the same field by hand in two or more pieces of work, the skill page says so
  and offers to ask Silo to improve it.

## Composing and publishing

- **Composed.** A table input can be given as a piece of work the person finished with another skill (produced): its
  kept items, each value by its field's label there; what was left out stays out. Its evidence is the input file, so the
  markings of everything it was made from carry on.
- **Published.** A skill may end by putting results into a system: each step names an Action type (confirmed in the
  organisation), runs per item (changing the record a lookup found, or creating) or once for the work, and fills the
  Action's parameters from a field, a value given, a constant, or a deliverable (its name, or its bytes as base64 for an
  Action that sends a document). Publishing happens once, after the work is produced with an approved version; each
  Action is proposed as the person and goes through its own policy gate, approvals, verification and undo. What was
  proposed is kept on the run by step and item (references and codes, never values), its state read again when the run
  is opened. A definition naming an Action type, parameter or target that does not fit is found before it can run.
- Silo's skill writer is given the organisation's Action types (names, the type each changes, parameters) and never
  invents one.

## Where it stands (8 December 2026)

On the 4100 test Silo, with Claude:

- **Writing the skill.** Silo wrote a "goods received note" skill from a paragraph, a sample CSV and a Word template in
  33 seconds. It found each purchase order in the ERP, then its supplier and part by their keys.
- **The first try.** It started on the sample and finished in 2 seconds: 4 lines, 2 clear, 1 short delivery flagged for
  review, and 1 unknown order flagged with nothing guessed.
- **Settling and producing.** In the browser, the short delivery was accepted with a reason and the unknown order left
  out. The note was then produced in the person's own template: the included lines, and every decision with its reason.

## The configuration control reference, on 4100 (8 December 2026)

`npm run try:aerospace` (app/web) serves two invented systems for an invented avionics maker, Kestrel Avionics: an ERP
of batches (component, lot, date code, LAT, RVT and DPA results) and a PLM of parts (PAD number and issue,
specifications, variant, status) that also takes uploaded documents. It writes the files a person would have: build 26
of the ADIU-7 unit's production sheet (position and batch), the as-designed list exported from the PLM, and Kestrel's
as-built list (Excel) and board minutes (Word) templates. Every name, number and layout is invented.

On the 4100 test Silo, with Claude, all in the browser:

1. **Connected.** Both systems were connected from their OpenAPI descriptions.
2. **Silo wrote the skill** in 57 seconds from a paragraph, the production sheet and the two templates. The skill finds
   each batch in the ERP, then its component in the PLM. It checks LAT, RVT and DPA, and compares each position with the
   as-designed list on component, PAD number, PAD issue and variant. Both templates are mapped. It asked what the ERP
   records for a pass, which PAD issue applies where the PLM holds several, and the as-designed list's headers.
3. **Its questions were answered by asking for a change.** The change was made in 45 seconds.
4. **The first run** took 2 seconds: 10 positions, 5 clear and 5 for the board:
   - D2: DPA not done;
   - Q3: RVT failed;
   - K2: two PAD issues in the PLM, so Silo chose neither;
   - U2: its batch is not in the ERP, and nothing was guessed;
   - J1: PAD issue D against C in the as-designed list.
5. **The board settled it in the browser.** K2's released issue was chosen from the two records shown. D2 and J1 were
   accepted with reasons. Q3 and U2 were left out with reasons.
6. **Produced.** The as-built list came out in Kestrel's Excel template (8 positions). The minutes came out in its Word
   template: every position, and every finding with the board's decision and reason.

What the walk found and fixed:
- A reference without its columns is now said once, instead of every item being flagged as missing from it.
- The records found are carried in the evidence, so a person can choose between them.
- An item's drawer can accept the flags on its values.
- In the minutes, each finding is named by what raised it, and a record a person chose is listed with why.

## Browser tests (app/web/tests/work.test.ts)

- **A skill's page.** How it works, field by field; its versions; its test cases.
- **The work done on a timesheet,** a job with no lookup, checked by the person's own rules:
  - a long day is accepted with why;
  - a value that breaks a rule is set by a person;
  - the check that depends on it asks again, and is settled;
  - the work is produced, then kept as a test case.
- **A change asked of Silo,** with the stand-in model: made as a new draft, the version in use staying in use.

Lookups are covered end to end by the server's skills tests and the 4100 walks: the browser test cell's supplier lookup
found no records, which was not looked into.

