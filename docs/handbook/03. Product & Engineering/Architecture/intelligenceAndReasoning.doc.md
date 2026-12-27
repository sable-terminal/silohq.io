# Intelligence and reasoning

## The rule that shapes everything here

**The engine computes; the AI explains and proposes.** A model turns a question into a plan, writes
a connector, proposes a type or a link, reads a stated value out of text, and words an answer. It
never produces a figure, never decides a write and never sits in the path that executes one.
Figures come from the engine, with their evidence. (Invariant 5, and the owner's direction of
2 December 2026: "I don't want an AI wrapper.")

## The model gateway

Every model call goes through `model-gateway`. Callers name a **role**, not a model; each cell's
route file maps roles to models.

| What | How |
|---|---|
| Roles | Include `compile` (a fast model), `compile_advanced` (the strongest), `connector_generation`, document and record extraction, embeddings, and transcription |
| Providers | Gemini on Vertex AI; Claude through Anthropic's API (local testing) or Claude on Vertex AI (D387); a self-hosted, OpenAI-compatible endpoint (sovereign and air-gapped) |
| Rules | Routes must be zero-retention and inside the cell's residency, or the cell refuses to start. Every reply is checked against the caller's schema. |
| Records | Each call is metered and recorded: caller, role, counts, never the text |

The UK cell asks Gemini 2.5 Flash first and Gemini 3.5 Flash for hard questions, both on Vertex AI
in London (decided 27 Dec 2026; Gemini 2.5 Pro is not served there). Ask was proved reliable on these
routes on three systems Silo had never seen. The local Silo can use Claude instead: Sonnet first and
Opus for hard questions, and Opus for the connector builder. Claude is not offered in London.

## Ask

A question is compiled, not answered by a model:

1. **The vocabulary first.** Only the types, properties and links the person may read are offered.
   Descriptions are embedded and the 20 types nearest the question are offered, widened once if the
   plan needs more (D103).
2. **A plan.** The model writes a typed plan: filters, links, aggregates, values read from text.
   The plan is checked against the vocabulary and the schema; anything not offered is refused.
3. **Escalation.** The fast model plans first. The strongest model takes over when the fast one
   could not plan, made a plan refused for a wrong name, or planned a total over values read from
   text (D399).
4. **Execution.** The engine runs the plan, pushing work into each source, within bounds.
5. **The answer.** References shown by their titles (D388), money never added across currencies
   (D401), each thing counted once where several records name it (D398), the records behind every
   figure one click away.

Ask also converses (D386): a greeting or a question about Silo is answered in words, and such a
reply never states a fact about the records. Ask makes things (D418 to D422): each answer is a
table, chart, document, app or replay in a work pane, edited by hand or by asking, with figures held
as live references (`{{answer-id}}`), never typed by the AI. An effort setting (Low, Medium, High)
chooses how much work goes into an answer.

## Reading text

The carve-out from "no record values in a prompt" covers, under rules the gateway enforces itself:

- **Documents** imported into an Import Silo (spec 62.5).
- **Record text read for a question** (D381): from the executor only, text the asker sees in full,
  at most 100 records a question, and only from a connection whose super admin has not switched it
  off (on by default).
- **AI functions** (D390), the **AI step in pipelines** (D383) and **Action values** read by an AI
  function (D394), under the same switch.
- **Search by meaning** (D389): embeddings of nominated text in an Object Index.

A value the text does not state is empty; one not read is unknown, and the answer says how many and
why. AI functions can be checked against known answers by version (D391), and Ask's answers kept as
checks whose plans are compared on each run (D396).

## Understanding an organisation

Silo works out what a business's systems mean, and asks where it cannot tell:

- **Types** are derived from each connected system and applied when confident (D379).
- **Links** are found from the values, inside and across systems (D408), and entered on the
  relationship map (C.H.A.O.S, D441): an inferred link is used as fact only once it has been tested
  against its source records, which happens the first time a question crosses it, or confirmed by a
  person. One that does not hold is refused, saying what was found.
- **Meanings** of codes and abbreviated fields are asked during setup, one question at a time,
  with Silo's suggestion filled in (D409). Nothing about a code's meaning is applied until answered.
- **Titles** for every type (D410), and a map of what Silo understands, per system and across the
  organisation (D411).

## Recognition and the scan

The recognition service runs detectors over object sets and raises findings with their evidence:
the specification's ten (including uniqueness and timeliness), name screening against watch lists
(D307, a statistical Fellegi-Sunter model, never a language model) and clause comparison (D314).
The inefficiency scan (D414) adds a family of detectors Silo configures on every type from what it
understood, and ranks what it finds in money on Home. A finding can be watched by a daily Cron, and
turned into a fix the AI FDE drafts (D416).

An opt-in Bayesian layer (D71 to D75) can add simulation priors, probabilistic matching and
probabilities on findings; confidence bands, canary bounds, threshold tuning and credible intervals
are always on. Every inferred output says so and what it assumed.

## The AI FDE

A set of roles under one orchestrator (spec chapters 49 to 54): survey, integration, ontology,
action, application, simulation and reliability. Each acts as its own service principal whose
permissions are its role's tools intersected with the engaging administrator's, minus a forbidden
set that a database constraint makes impossible to grant (approving writes, executing on live
records, changing markings, access or billing, enabling storage). It proposes with evidence; a
person confirms. It also turns a described use case into pipelines, asking people questions while it
builds (D325), and drafts a monitoring app and Action types to fix a finding (D416).

## Measuring it

- **The benchmark** (D407): two invented companies with messy legacy systems, asked a fixed set of
  questions. Latest recorded (3 December 2026, after D422): Harrowgate 27 of 27, Brackenridge
  22 of 25. Prompts never contain a benchmark company's names, codes or question wording.
- **Without Claude** (D404): a 7B model on a laptop answered 0 of 27. The next test is a 32B to
  70B open model on a rented GPU (about £40 to £50 for a day), deferred until deployment; search
  embeddings must also move off Vertex for that test to be clean.

## Known limits

Ask's answers can vary between runs (the wrong property or path); date-difference averages and
shares across a link with many keys remain open gaps (`docs/siloDepthProgramme.doc.md`).
