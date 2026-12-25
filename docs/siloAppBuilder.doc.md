# The AI app builder

Tommy, 8 December 2026: "app builder would be better if it was an ai builder which creates a draft and you can edit it later allow for more powerful and customisable pieces".

Studio's apps were built by hand: a template bound to a type, or a blank page and the widget catalogue. This programme makes Silo's AI the first way to build one, keeps every draft editable by hand, and makes the pieces themselves more capable.

## Stages

| Stage | What | State |
|---|---|---|
| B1 | **Describe it, get a draft.** "New app" opens on a box asking what the app should do. Silo's AI drafts it in the background from the person's own organisation model and the widget catalogue; the editor opens at once and shows it being built. | Done |
| B2 | **Change it by asking.** A box above the editor takes the next change in the person's words ("add a map of depots", "show overdue orders first"). Each change is made to the draft as last saved, says what the AI assumed and could not do, and can be undone. | Done |
| B3 | **Custom pieces.** A widget whose look is code the AI writes (or the author edits by hand), for what the catalogue cannot show. | Done |
| B4 | **More settings on the standard pieces.** Titles; a linked record's name in place of its key; values formatted by type. Tables open sorted by one of their columns and colour rows by up to ten rules over their own columns, each saying why on the row (the first rule met wins; a value that is not there meets none). Metrics are written as a number, whole number, pounds or a percentage, with decimals, and coloured amber or red at or beyond thresholds the author gives. Charts can draw only their largest groups, saying how many are left out. Set in the editor's side panel or by asking the AI builder, and checked by the validator. | Done |

## How a draft is made (B1, B2)

- `POST /api/v1/studio/app-drafts` (app.create) makes the app at once with an empty page and records the request (`workspace.app_drafting`) with a background job (`app_draft`) beside it. `POST /api/v1/studio/apps/:id/drafting` asks for a change to the open draft, from the draft's lock as the person read it.
- Studio's worker drafts as the person who asked. The model is told the person's own vocabulary (compile's, the same Ask uses: what they may see, in their names), the confirmed Action types and the organisation's metrics they may use, and, for a change, the app as it stands in names. Names only: no record reaches the model (62.1).
- The model answers the whole app in names (`contracts/studio/drafting.contract.ts`). Studio finds each name again (`services/studio/draftNames.service.ts`), lays each page out so it shows (each kind at least as tall as it needs, none over another), and validates it as it validates every save. What does not resolve or validate goes back to the model once, said in names; what is still wrong is saved with the draft and said to the person.
- It is saved under the lock the person read: a draft they saved while Silo worked is never written over. A change keeps the draft it changed, and Undo puts it back while nobody has saved since.
- Low effort uses the cell's fast model (`compile`); Medium and High its strongest (`compile_advanced`, the fast one where a cell has no strongest). Each call is charged as Ask's are (`compile`, `advanced_compile`).
- A part of an app the asker may not see (a co-editor's column of a property withheld from them) is shown to the model as a token with no name, and put back as it was: an app is never cut down to what one co-editor may see.

## What the AI is told about values

It never guesses how a system writes a value. A property's words are used only where the organisation listed them (an enum's declared meanings, D409) or the person wrote them in their request. Where it would need a word it does not know ("which status means open"), it puts that property among the filter controls so people pick from the values their records hold, and says so. Filters may read `today`, the date in UTC as text, so `object.due_date < today` is "due before today" (added to every object set filter, 8 Dec 2026).

## Custom pieces (B3)

- A piece is TypeScript defining `main(data)`, which returns `{ html, css }`. `data` holds:
  - each source's rows, the values the viewer may see, a linked record's key as its name;
  - what is picked;
  - its Actions, by name;
  - its size and theme.
- **Where the code runs:** never in the page. Studio runs it in the sandbox (`utils/sandbox.util.ts`: QuickJS compiled
  to WebAssembly, its own worker, no network, no host, 3 seconds, 64 MB).
- **How it is shown:** the page cleans the HTML it returns (allowed elements and attributes only) and writes it into a
  frame sandboxed without scripts (`/piece/`). The gateway gives that frame its own policy: no script, no fetch, no
  image but data:, no frame, Silo's own fonts only, inline styles only.
- **Interaction:**
  - `data-select` picks one of the rows it was given;
  - `data-action` opens one of its declared Actions in Silo's own form;
  - it never writes.
- **Checked on 4100 with a hostile piece:** it tried scripts, outside images, CSS url(), @import, fonts, links, forms,
  frames, meta refresh, prefetch, object and embed. No request left the page, no script ran, and no dialog opened.
- **Review:** a piece is reviewed with its app (another person approves a version before it is published).
- **Editing:** an editor previewing a draft sends code not yet saved; it runs as theirs, over their own rows.
- **Turning them off (ENG-569):** Settings › Security › Custom pieces in apps. Custom pieces are on by default. Someone
  holding `app.manage` across the organisation (Admin) turns them off after a warning, and each change is audited
  (`app_custom_pieces_set`). While off:
  - no piece is drawn, a draft's preview included (`studio.custom_pieces_off`); the piece's place says so, and links to
    the setting;
  - each custom piece is a finding on the draft that holds it, so the draft cannot be submitted, approved, rolled back to
    or published until the piece is replaced;
  - Silo's AI is told to use none, to replace any an app has with other widgets, and to say what it could not show;
  - the editor's palette shows "Custom piece" as turned off by the organisation.
  Published apps keep opening. Turning custom pieces on again draws them as before.

## Known gaps

- ~~A table shows a record's own fields only.~~ **Closed 25 December 2026 (ENG-567):** a table may add up to ten
  linked columns, each reading a field of the record one of its own columns names (an order's supplier's region),
  shown after its own columns as "Supplier › Region".
  - The executor reads them as D388 names: each column's distinct values (at most 500) looked up in the type it names,
    by its key property or by the records' identifiers, as the viewer. A value they may not see is left out.
  - The app's run reads only the linked columns its own tables declare. A linked column goes with its column when that
    column is withheld from the viewer, and a run asking for linked columns is cached apart from one that does not.
  - The vocabulary says which properties name another type's records (`pointsAt`). The editor's side panel offers
    "Fields of linked records" through those columns. The AI builder is told which columns name another record, and
    writes `linked: [{ through, field }]`, as it writes everything else, by name.
  - The validator refuses a linked column read through a column the table does not show, through one that names no
    record, or to a field the named type does not have.
- ~~A layout (object view) and a branch's draft are changed by hand only.~~ **Closed 25 December 2026 (ENG-568):** the
  box above the editor changes either by asking, as it changes main's draft.
  - **A branch's draft:** asked with the branch (`branchId`) and the branch draft's lock as the person read it; Silo
    changes the branch's draft as it stood and saves it on the branch (`saveBranchDraft`, which checks it against the
    branch's ontology). Main is untouched. Undo puts the branch's draft back while nobody has saved it since. The
    request records its branch (`workspace.app_drafting.branch_id`).
  - **An object view layout:** changed as an app is, the AI told first that it lays out the page one type's objects
    open on, to keep it one page and keep `object`, the object being viewed. Saving checks it as any layout draft.
