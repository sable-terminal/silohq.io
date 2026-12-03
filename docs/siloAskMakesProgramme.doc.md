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
| D420 | Tables edited by hand (sort, filter, columns); a changed value becomes a proposed change through its Action, reversible; kept as a workbook. | Done, 3 Dec |
| D421 | Apps and notebooks from Ask ("keep an eye on…"); kept as a Studio app or notebook. | Done, 3 Dec |
| D422 | Replays and video: a chart, map or canvas played over time, narrated optionally, saved to Files. | Done, 3 Dec (charts; maps and the canvas not yet) |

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

## D420: tables worked on by hand, and kept as a workbook (3 December 2026)

**What a person sees.**

- **Columns:** an answer's table in the pane has a Columns menu to show or hide columns. The first column of a list,
  which opens each record, always shows.
- **Sorting:** its headers sort it, up, down, then as it came.
- **Versions:** each choice is a version, undone like any other.
- **One page versus many:** a sort orders the rows only where the whole answer is on one page. Where it runs to more,
  the header says so and suggests asking ("sort it by …"). One page of many sorted would mislead.
- **Changing a record:** each row of a list has Change. It opens the record with its Actions, so a change is proposed,
  approved where the organisation asks, written to its system, and can be reverted (Governance, Changes). A value is
  never typed into the table.
- **More ways to keep it:** "Keep as a workbook" (or Update the workbook, Open the workbook) sits beside "Keep as a
  report".

**What was built.**

- **Answer blocks** carry `columns` (names, in order; null for all) and `sort` (a column and direction). These are
  references, never values. The new version kinds are `columns` and `sorted`.
- **A replaced answer** (D419) is shown whole, its old choices cleared.
- **The table** (`ResultTable`) takes a `choice`:
  - a Columns menu;
  - headers marked with `aria-sort`;
  - a pure, shared sort (`utils/rows.util.ts`): numbers as numbers, words with numbers in them in order, empty last.
- **Workbooks gain `answerRanges`:**
  - **Contents:** an answer's plan, a binding of the workbook's own, an anchor, and the width and rows it covers.
  - **Reading:** each is read live as whoever opens the workbook, cut to its cells, and saying so when the answer has
    grown.
  - **Placement:** they're placed and checked like live ranges (on the sheet, over no typed cell, overlapping
    nothing).
  - **Use:** they're calculated over by formulas, exported and copied (a copy copies the binding).
  - **Adding:** only Ask adds one (`workspace.writeAskWorkbook`, called by the ask service); in Studio the owner moves
    or removes it (`workspace.workbook_answer_unknown`).
  - **Layout:** Ask lays them down one sheet in order with the words as cells. A reference to an answer, which a cell
    cannot draw, points to it above or below. A typed "=" stays text.
- **Keeping:** `keepAskArtifact` takes `as` (report or workbook) and answers with what it kept. Keeping again updates
  the same one, unless it was changed in Studio since (`ask.artifact_kept_changed`), when it's kept anew only if asked.
  The answer reading shared by reports and workbooks is in `services/workspace/answers.service.ts`.

**Tests.**

- Server, the query suite's D420 test:
  - columns and sort as versions;
  - kept as a workbook: its title and words as cells, the answer as a live range read with rows, a reference pointing
    to its answer;
  - an answer refused when added in Studio;
  - a copy with its own binding;
  - kept again into the same workbook.
- The browser test:
  - the table sorted by a header (`aria-sort`, west first);
  - a column hidden;
  - kept as a workbook and opened, its answer's rows in the grid.

**Not yet.**

- Filtering a table by a value: a filter holds a value, so it belongs in the plan. It is asked for ("only the north
  region") through D419's replacement, not kept beside the outline.

## D421: kept an eye on, built into an app, kept as a notebook (3 December 2026)

**Built so far (client):**

- **Keep an eye on it** is in the pane's "More ways to keep it". It saves each answer as a view, with the turn's values
  copied, and makes a Cron on it: each morning at seven the answer is run again, and the person is told on Home when it
  differs from the last run. It's offered where the person may make Crons and views.
- **Build an app from it** describes what the thing is about to the organisation's AI FDE as a use case (`appUseCase`):
  - It says, in the vocabulary's names, what each answer measures, over which type, grouped by what. It never gives a
    value or a filter's value, so nothing of the records goes to the model.
  - It asks for an app that shows each as it is now, what changed, and what needs attention, with the Actions that fit.
  - The AI FDE asks its questions and proposes the app for the person to accept, as D416's "Fix it" does.

**Kept as a notebook:**

- `keepAskArtifact` takes `as: 'notebook'`. The title and words become text cells; a reference to an answer names its
  table, for example "(the table answer_1)". Each answer becomes a question cell named `answer_1` and so on, labelled by
  the heading above it or the title, over a binding of the notebook's own.
- Only Ask writes such cells (`workspace.writeAskNotebook`); the notebook's own rule, that a question cell's plan is set
  by asking it, still holds for edits in Studio.
- Keeping again updates the same notebook, unless it was changed since.
- Tested in the query suite: the question cell's plan is the turn's, with a binding of its own, and the notebook runs it
  into rows.

## D422: replays and video (3 December 2026)

**Built so far (client):**

- **Play it over time:** an answer that is one figure over time, wholly on its page, has "Play it over time" in the
  pane.
  - A canvas draws it period by period from the answer's own figures, as the reader may see them.
  - It shows the period and figure it's at, and then the answer's sentence.
  - About two thirds of a second a period, between six and thirty seconds, holding the whole picture at the end.
- **Make a video:** it's recorded in the browser (MediaRecorder, WebM) and can be downloaded. Nothing leaves the browser
  until the person keeps it.
- **Read it aloud:** the browser speaks the answer's sentence as it plays. The video itself is silent, and the page says
  so.
- **Not made up:** nothing in a replay is generated footage. Every bar is a figure of the answer.

**Kept in Files:**

- **Markings first:** opening a replay reads the markings of what its answer reads for the person (`readAskReplayMarkings`).
  The replay prints them on every frame ("Marked: …"), and a video is made only once they are known.
- **Keep it in Files:** `keepAskReplay` files it as an export (`video/webm`, source `ask_artifact`, only from Ask), using
  `file.export`.
  - Its lineage is the answer's types and connections, read as the person.
  - It carries their markings. A video printed with other markings is refused (`files.markings_changed`): record it
    again.
  - Files keeps up to 5 MB, so a longer video is downloaded instead.
- **Tests:** the query suite keeps a replay, checks its name and kind, refuses wrong markings, refuses a block that is
  not an answer, and refuses another person's artifact.
- **Not yet tested:** the replay's canvas and recording have not been run in an automated browser test. The browser test
  cell has no dated records, so they're to be tried on the benchmark companies' data.
- **Not yet built:** replays of a map or the canvas.

## Checked end to end, 3 December 2026

**The benchmark** was run on a fresh test Silo on 4100 with this programme's code (clean renderings):

| Company | Questions | Understood | The scan |
|---|---|---|---|
| Harrowgate | 27 of 27 | everything | 4 of 4 planted problems, nothing else |
| Brackenridge Water | 22 of 25 (21 before) | everything | 4 of 4 planted problems, 6 true but secondary |

Brackenridge's three misses are the known gaps:
- B09, an average of the days between two dates;
- B24, a share across a link (asked back as a clarification);
- B22, "Ryedale" read as a place, which it also is.

Questions with nothing open are compiled exactly as before, so no other result was expected to move. The legacy
renderings weren't run again for these stages.

**The replay in a real browser**, on Brackenridge's data in its benchmark organisation:

1. Asked "How many high bill complaints did we get each month this year?"
2. The answer opened beside the conversation as a chart: a calendar bucket, so a chart by D419's rule.
3. "Play it over time" drew January to November bar by bar from the answer's figures, with the month and figure it was
   at, ending on the answer's sentence.
4. "Make a video" recorded a 179 KB WebM.
5. "Keep it in Files" filed it as an export.
6. The page reported no errors.

