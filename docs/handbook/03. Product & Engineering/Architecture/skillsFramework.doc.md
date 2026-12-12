# Skills framework

Skills are how Silo does a person's job, not only answers their questions.

> "I want people to literally be able to do their jobs in Silo too… without designing for a
> specific job role"; "if Silo could also create its own skills too"; "it needs to be able to do it
> with no error, allowing users to define the exact outputs needed." (Tommy Rowe, 8 December 2026)

The design and its status are in `docs/siloWorkProgramme.doc.md`. The code lives in the workspace
service (`app/server/src/services/workspace/`, including `skillDrafting.service.ts`).

## What "no error" means

No AI can promise a perfect result, and Silo never claims to. What Silo guarantees is that **no value
is ever silently unverified**:

- Every value in a deliverable is one of three things: **read from a named source** (a cell of an
  input file, a field of a record, a page of a document, a rule over other values) with that source
  kept; **entered by a named person**; or **flagged**, with why.
- Every value is checked against the person's own rules for that field. A value read by AI from a
  document is marked as such and must pass a check or be confirmed by a person.
- **Missing is said, never filled.** Nothing is guessed or carried over from a similar record.
- **Nothing is published without approval.** A deliverable is published only when nothing in it is
  flagged and an authorised person has approved it, through the system's own Actions.
- **A skill is tested before it is trusted**, and again whenever it changes.

## The parts

| Part | What it is |
|---|---|
| Deliverable | What the person needs, defined exactly: a spreadsheet, a document from their own template, records written to a system, or files placed in one. Each field has a type, where its value must come from, whether it is required, and its rules. |
| Template engine | Fills the person's own Word or Excel template exactly: placeholders replaced, a marked row repeated per item, formatting untouched. Deterministic: no AI touches the file. |
| Skill | How a piece of work is done: `SKILL.md` (the procedure in words), its inputs, the capabilities it may use (types it reads, Actions it may take), its deliverables, its checks, templates and tests. Versioned and isolated to its organisation. |
| Work engine | Runs a skill in a workspace, in stages: gather inputs, find every value with its source, check every rule, produce deliverables, list what is flagged, wait for review, publish. A long run is a background job and can be left and resumed. |
| Skill generation | Where no skill covers the work, Silo drafts one from the request, attached files, templates and what it can reach; tries it on the inputs; asks what it cannot settle; keeps it as version 1 for review. |
| Evolution | A correction, a changed template or a better way becomes a new version, tested against the skill's cases and approved. An approved version never changes; every version can be put back. |

## Governance

- A skill never grants itself a permission. It reads only what the person running it may read, and
  acts only through Actions they may submit.
- Generated code runs only in the sandbox.
- A skill, and each publication, is approved by authorised people. **The author never approves their
  own.**

## Tests and change

- A settled piece of work can be kept as a **test case**. Every version sent for review runs each
  case, and is approved only once each passes: the same values, the same things flagged for a person,
  the same items.
- A change is **asked for in words**. Silo makes a new draft from the skill as it is, with what people
  decided in review as context, and keeps the request as its change note.
- Where people keep setting the same field by hand, the skill's page says so and offers to improve it.

## Composing and publishing

- **Composed**: a finished piece of work from one skill can be another skill's table input.
- **Published**: a skill can end by putting results into a system, each step through one of the
  organisation's Action types, proposed as the person and approved and verified as that Action
  requires.
- **Noticed**: an Ask conversation can be kept as a skill, and work started three or more times in Ask
  within 90 days is offered as one.

## Status (12 December 2026)

| Stage | What | State |
|---|---|---|
| J1 | Deliverables and the template engine | Done |
| J2 | Skills: format, library, versions, review | Done; export and import as a folder still to come |
| J3 | The work engine, with publishing through Actions | Done |
| J4 | Skill generation | Done |
| J5 | Tests and evolution | Done |
| J6 | Workspaces (WS1 to WS6) as where work is done | Built 8 December, WS3 in part |
| J7 | References | An aerospace configuration control job end to end on invented systems (`npm run try:aerospace`); a remittance reconciliation in the service tests; a goods received note on the test Silo |

On the reference job, Silo wrote the skill in 57 seconds from a paragraph, a production sheet and two
templates; a change by asking took 45 seconds and a run 2 seconds. Publishing the minutes into the
invented PLM system was not walked live (it is tested end to end in the service tests). Nothing from
any real customer is used: the reference's systems, records, procedures and templates are invented.

## Related

- **AI agents** (D236, D393, D395): customer-built assistants with a brief, the types they work over
  and the Action types they may propose; usable from Ask and from apps.
- **The AI app builder** (8 December 2026): apps drafted from a description and changed by asking, with
  custom pieces in a sandbox (`docs/siloAppBuilder.doc.md`).
