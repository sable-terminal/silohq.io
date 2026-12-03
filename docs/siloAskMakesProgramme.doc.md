# Ask makes things

On 3 December 2026 Tommy asked for Ask to work like Claude: "instead of predefined chat interfaces, it should work
like claude, spinning up editable documents, tables graphs even videos as needed". He approved this plan the same day.
This document is its record: what it guarantees, the order of work, and what each stage built.

## What it guarantees

1. **Ask makes things beside the conversation.** An answer opens in a work pane beside the thread, the way Claude
   opens what it makes. Ask picks the kind from the question, and the person can switch it:
   - a single figure is said in the conversation;
   - a list is a table;
   - a change over time is a chart;
   - "write up…" is a document;
   - "keep an eye on…" is an app;
   - "show me how it spread" is a video.
2. **It is edited by hand or by asking.** Every edit is a new version, and none is lost. Undo and redo step through
   them, and any earlier version can be shown again.
3. **The AI never types a figure.** Every number, row and chart is an answer the engine worked out (a plan, run as
   whoever opens it). Sentences that state figures are generated from the results. The AI writes framing and arranges
   blocks.
4. **It keeps Ask's rule (36.8).** What it holds is references: each answer's turn and plan, and how it is shown. Its
   words (title, headings, paragraphs) are record values, sealed under the organisation's data key like a question,
   and opened for the owner alone. It is as private as its thread.
5. **What is kept becomes a Studio thing:**
   - a document becomes a report;
   - a table becomes a workbook;
   - an analysis becomes a notebook;
   - a tracker becomes an app.

   So sharing, permissions, export and copies work from the start.
6. **A video is a replay of the organisation's own data over time.** For example: work orders filling in across a map,
   a price line drawing itself, or a faulty batch spreading through customers. It can be narrated with the document's
   words. It is rendered in the browser and saved to Files, so it works air-gapped. It is never AI-generated footage.

## Order of work

| Stage | Scope | State |
|---|---|---|
| D418 | The work pane and the model: artifacts with versions, undo and redo, history; edited by hand (rename, show another way, headings and paragraphs, move, remove); kept as a live report. | Done, 3 Dec |
| D419 | Ask makes tables, charts and documents and changes them when asked ("make it weekly", "drop Corrin", "write this up for the board"): a follow-up edits the open thing as a new version. | Done, 3 Dec |
| D420 | Tables edited by hand (sort, filter, columns); a changed value becomes a proposed change through its Action, reversible; kept as a workbook. | Next |
| D421 | Apps and notebooks from Ask ("keep an eye on…"); kept as a Studio app or notebook. | |
| D422 | Replays and video: a chart, map or canvas played over time, narrated optionally, saved to Files. | |

After each stage, the benchmark questions are run again on both companies (`app/web/tests/benchmark`).

## D418: the work pane and the model (3 December 2026)

**What a person sees.** On Ask's page, an answer opens beside the conversation:

- The threads list steps aside.
- The conversation keeps a card of the answer: its name, its first sentence, and Open.
- A single figure stays in the conversation in full, with nothing to work on.

The pane's head carries:

- the answer's kind and its name (click to rename);
- Undo and Redo;
- a version menu, "Version 3 of 3", listing every version, what it changed, and whether Ask or the person made it;
- Keep as a report (once kept: Update the report, and Open the report).

Each block has tools at its edge: edit its words, move up or down, add a heading or paragraph after it, and remove it
(never the last one; Undo brings it back). Choosing Summary, Visual or Table, or another way to show an answer, saves a
version. The open artifact is in the address (`/ask/threads/?thread=…&artifact=…`). In the floating Ask panel, answers
stay in full, with "Work on it in Ask".

**Server.**

- Two tables in `0001Initial.migration.sql`: `workspace.ask_artifacts` and `workspace.ask_artifact_versions`.
  - A version is append-only, except that its words may be purged.
  - It keeps its outline (references only) and its words, sealed (`texts`, listed with the encrypted columns).
  - It records the version it was made from, who made it, and what changed, by name.
- An answered turn makes its artifact in the same transaction, named by what the answer was about (the thread's own
  naming), else by its question.
- `makeAskArtifact` makes one for a turn answered before D418.
- An edit names the version it was made from. Another tab's edit since is refused (`ask.artifact_moved`), never
  overwritten.
- Its answer blocks must be this thread's answered turns with their own plans (`ask.artifact_answer_unknown`).
- Its words must match its text blocks (`ask.artifact_texts_mismatch`).
- Undo and redo move which version is shown (`showAskArtifactVersion`): undo to the version it was made from, redo to
  the newest made from it.
- Audit: `ask_artifact_made`, `ask_artifact_edited` (what changed, by name), `ask_artifact_shown` and
  `ask_artifact_kept`. These carry counts and references only.

**Kept as a report.**

- Reports gain an `answer` block: a plan, a binding of the report's own (copied by Ask from the turn's), how it is
  shown, and a caption. It is run as whoever opens the report. `readReportBlocks` returns its result for the page to
  draw as any answer, and its first rows for the PDF.
- Only Ask adds one (`workspace.writeAskReport`, called by the ask service). In Studio, the owner can move, re-caption,
  re-show or remove it, but never add one (`workspace.report_answer_unknown`).
- A copy copies its bindings.
- Keeping again updates the same report, unless it was edited in Studio since. Then the update is refused
  (`ask.artifact_report_changed`), and the person is offered a new report instead.

**Tests.**

- `query.test.ts`, "what Ask makes (D418)":
  - made with the answer;
  - private to its owner;
  - an edit adds words and changes the representation;
  - the words are sealed in the row;
  - the three refusals;
  - undo, redo and a branch from an earlier version;
  - kept as a report whose answer reads live;
  - a person cannot add an answer in Studio;
  - a copy has its own binding;
  - kept again updates the report;
  - an edit in Studio is never overwritten.
- `tests/artifacts.test.ts` covers the editing functions.
- The browser test "a harder question answered in steps" now covers:
  - the pane opening on its own;
  - Visual saved as version 2;
  - Undo and Redo;
  - a paragraph added;
  - Keep as a report;
  - Open in Analysis from the pane.

  That test had been failing since answers began opening on Table on 2 December: it still expected a chart first.

**Not yet.**

- A follow-up question makes a new artifact rather than changing the open one (D419).
- Kept artifacts become reports only (workbooks, notebooks and apps come with D420 and D421).
- Local data: the schema changed, so a local Silo started on this code starts fresh
  (`npm run try -- --fresh`).

## D419: Ask makes and changes things by asking (3 December 2026)

**What the person sees.**

- With something open beside the conversation, a question about it changes it. The box says what it will change
  ("Asking about the open chart"), and one click asks about something new instead.
- Each change is a version made by Ask, undone like any other. The conversation says what changed, in Silo's words.
- With nothing open, a question makes a new thing. The kind is chosen deterministically, never by the model:
  - a question about change over time (a calendar bucket, a time series) opens as a chart;
  - a question that asks for a chart, a table or a summary opens as that;
  - anything else opens as a table (Tommy, 2 December: "always open on table first").

**Three kinds of change, told apart by the model:**

1. **How it is shown or composed:** "show it as a line", "rename it", "add a heading", "remove the second table". An
   `edit` outcome of named operations over the open blocks: show, rename, add words, remove, move. No plan, nothing
   read. Charged as a compile, since the model was asked.
2. **What it answers:** "make it weekly", "drop Corrin", "only the open ones". A plan, as for any follow-up, marked as
   replacing an answer in it. Ask answers it as a turn and appends a version with that answer in the block's place.
3. **Write it up:** "write this up for the board". An `edit` adding headings and paragraphs around the answers.

**The AI never types a figure.** Its words may refer to an answer, and the reference is drawn as that answer's own
sentence, worked out from its result for whoever reads it. Words of the model's own carrying a figure are sent back
once, then refused; the only figures allowed are years.

**What the model is told of the open thing.** Its blocks by id and kind, and for each answer the plan it is (types,
properties, measures; names, never values). Never its words: they are record values, kept sealed.

**What was built.**

- **Compile (`compileQuestion`)** takes `open`: the open thing's blocks by id, and each answer's plan id. The model is
  told them under "Open beside the conversation", with each answer's plan in names, and gets the open instructions.
- **Only with something open** may the model answer with an `edit` or a plan marked `replaces`. A question with nothing
  open is sent exactly as before, so the benchmark's prompts are unchanged.
- **An edit is checked** (`editProblem`). It is sent back once to the strongest model, then refused
  (`compile.edit_invalid`), if it:
  - names a block that isn't there;
  - shows a paragraph as a chart;
  - rewords an answer;
  - refers to something that isn't an answer;
  - writes a figure (any digit outside a reference or a year).
- **A valid edit** is charged as a compile.
- **`replaces`** is kept only when it names one of the open answers.
- **`presentationOf`** decides how a new answer is first shown, from the question's words and the plan's shape:
  - chart, graph, plot, visualise, picture or trend gives a chart;
  - table or spreadsheet gives a table;
  - summary or "in words" gives a summary;
  - a calendar bucket gives a chart;
  - otherwise, the table.
- **Ask** applies an edit's operations to the version shown (`applyOps`) as a turn with outcome `edit`, whose reply is
  Silo's own words for what changed (`describeOps`), never the words written. A replacing plan is answered as a turn,
  and its answer takes the block's place in a new version, the words around it kept. Both versions are made by Ask from
  the version asked about, so undo goes back to it.
- **Each turn** says what it made or changed (`made`: the artifact, the version, made or asked). The conversation the
  model reads says an edit changed what was open.
- **Words in what Ask made and in reports** draw `{{answer-3}}` as that answer's first sentence from its result, for
  whoever reads it, underlined as worked out. A report's PDF writes a single figure out, and otherwise points to the
  answer in the report.
- **The question box** says what it will change ("Asking about … : a question may change it, as a new version"), and
  one click asks about something new instead.

**Tests.**

- `tests/services/askEdits.test.ts` covers the operations, their wording, the checks and the presentation.
- The query suite's "what Ask makes, changed by asking (D419)" covers:
  - an edit, the model told what is open, and its version;
  - a figure sent back and refused;
  - an answer asked differently, its words kept;
  - something new made anew, as a chart;
  - another's artifact refused.
- The Studio browser test asks about the open thing and sees the paragraph with the answer's sentence drawn in it.

