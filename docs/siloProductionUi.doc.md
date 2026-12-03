# A production UI

On 3 December 2026 Tommy said the web client felt like a maze: "big and hard and confusing". His points:
- it should open at Home, with Home at the top of the sidebar;
- Ask should have no subpages and needs a deeper UI, because that is where most people work;
- Explorer needs a complete redesign;
- there are many search boxes, and none says what it does;
- much of what has its own tab does not need one;
- "Do you see this as a production ready UI and let's get it there".

He then shared the direction he wants:
- Silo is for everybody, whatever their role, and adapts to whoever uses it.
- **One stable shell with a dynamic workspace.** People always know where they are; what they see adapts to them.
- **Ask, then Understand, then Simulate, then Act, as one continuous investigation**, rather than separate modules.
- **The machinery stays out of the way.** Connections, the organisation model, app building and pipelines sit behind
  a "Manage Silo" group that folds away.
- **Plain names**, not internal ones.
- **Findings and Approvals come first.**
- **Nobody has to understand a Lens to use Silo.**
- **Personalisation changes what is relevant, never what anyone may access.**

This document is the programme's record.

## Where it started

- The sidebar showed 11 areas, and each opened into its sections: about 70 entries in all.
- There were six search boxes, all alike:
  - the header's;
  - Home's;
  - Explorer › Search;
  - "Find a type";
  - each type's "Search suppliers";
  - Ask's thread search.
- Ask was three pages (Threads, Saved views, Dashboard). The conversation had about 480 pixels between three other
  columns.
- Explorer was six pages:
  - a grid of cards crowded with property chips;
  - a search page that was mostly an explainer;
  - an analysis page that repeated the same grid;
  - Object sets, Findings and Lenses, each a page of its own.
- Home led with a second search box, a setup panel, and a launcher of tools that repeated the sidebar.
- Settings › Automations could not make an API client at all: the contract requires an expiry date, and the dialog
  sent none. The D425 browser test found this.

## Stage 1: the shell, Home, Ask and Explore (3 December 2026)

**The shell.**
- **The sidebar has one entry per area**, in three groups:
  - Home and Ask;
  - Workspace: Explore, Findings, Approvals, Scenarios, Canvas;
  - Manage Silo: Connections, Organisation model, Apps and tools, Governance, Files, and Siloes where Siloes are on.

  Manage Silo folds away; it stays open while you are inside it.
- **Plain names replace internal ones:**

  | Was | Now |
  |---|---|
  | Explorer | Explore |
  | Ontology | Organisation model |
  | Studio | Apps and tools |
  | Connect | Connections |
  | Clones | Canvas |
- **Findings and Approvals are areas of their own.**
- **An area's sections are tabs along the top of its pages** (`shell/areaTabs.shell.tsx`), not sidebar entries.
  - The everyday ones are tabs; those used now and then are under More, and the one open among them shows as a tab
    while it is open.
  - The Organisation model went from 12 tabs to 5 plus More. Apps and tools went from 10 to 5 plus More, and
    Governance from 8 to 3 plus More.
- **A lone breadcrumb is no longer shown**, since the sidebar and tabs already say where you are. A real trail still
  is.
- **The Lens chip says what you are viewing**: "Viewing Everything", or the Lens chosen. Its menu explains a Lens as
  an optional private layer.

**Home.**
- Home is the first area and where Silo opens.
- Its box asks Silo a question and starts a thread in Ask. Searching is the header's job alone.
- **"Continue where you left off"** replaces the launcher of tools: your recent questions, your apps and your
  dashboard.
- The panel is now "Your organisation at a glance".

**Ask is one place.** Every Ask page shares one frame (`views/ask/frame.view.tsx`):
- your threads down a rail, with a clearly named "Find a thread";
- "Show archived threads" at the foot of the list;
- your library at the rail's foot: Saved answers, Your dashboard, Your checks;
- a button to hide the rail.

The start screen offers questions to begin with and the AI agents you may ask. Saved views are called saved answers.

**Explore is one screen.**
- A rail lists every type with how many objects it holds now, and your saved sets beneath. Its box filters that list
  and says so.
- With nothing chosen, Explore shows every type in one table: what it holds, where it comes from, and what it links
  to.
- A chosen type shows its table beside the rail.
- A saved set opens in a drawer over it.
- Search, Object sets, Analysis and Lenses are no longer tabs:
  - searching every object is the header's search, and its full results are their own page;
  - Analyse starts from a table;
  - Lenses are managed from the Lens chip.

**Findings speak plainly.** The first tab, "What Silo found", gives each finding as a sentence, with what is at stake
and a link to ask about it. The table of every detector's findings is the next tab, for those who analyse them.

## Next

1. Approvals as a queue a person can work through.
2. Findings: what to do next on each one, and fixing it from there.
3. The investigation path inside Ask: from an answer to "what if" (Scenarios) and to an Action, without leaving the
   thread.
4. Fewer, plainer pages in Manage Silo:
   - the model's proposals, branches and versions as one history;
   - Apps and tools as one library with filters;
   - Files as one list with filters.
5. A pass through every screen as a non-technical person would use it, with screenshots, fixing wording and empty
   states.
