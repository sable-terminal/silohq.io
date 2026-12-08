# From conversation to workspace (proposed, 8 December 2026)

Tommy shared a product direction on 8 December 2026: "stop treating chat as the product and start treating it as the
entry point to an intelligent workspace". In short:

- **Conversation and workspace:** the conversation is where people say what they want; the workspace is where it
  becomes action.
- **What the engine decides:** how the person should work with an answer, not only what to retrieve.
- **How it is built:** a library of well-made components that the engine composes. The design system decides how it
  looks, and governance decides what is permitted.
- **What is kept:** a workspace is a record of what someone accomplished, not of what they said.

This document maps that direction onto what Silo already has and the stages that close the gap. He approved them on
8 December 2026 ("yes close the gaps"); where each stands is under "Built".

## What already exists

| The direction | In Silo today |
|---|---|
| Conversation beside a workspace | Ask draws answers inline. "Work on it" opens the answer in a pane beside the conversation as a table, chart, document, app or replay, changed by hand or by asking, each change a version (D418 to D422). |
| The engine chooses the presentation | Compile picks one presentation per answer (a sentence, table, chart or document) from the question and the answer's shape (D419). It does not compose several components yet. |
| A library composed by AI | The app builder (8 Dec, docs/siloAppBuilder.doc.md): Silo's AI composes a closed catalogue of widgets from a person's words, in names, validated, every figure a live read; custom pieces only where nothing else fits, sandboxed and reviewed. |
| Context inspector | The answer inspector (`?inspect=`): plan, sources, lineage, freshness, what was withheld. |
| Simulation in place | "What if it failed?" runs a scenario from an answer, in the thread (stage 2, 4 Dec); scenarios, branches and staged Actions in Scenarios. |
| Governed execution | Actions proposed for approval, the Approvals queue, writes verified and undoable. |
| Persistent work | Threads are kept and private to their owner. Kept answers become Studio reports, workbooks, notebooks or apps. "Keep an eye on it" adds a saved view with a daily Cron. |

## The gaps

1. **Workspaces, not threads.** The rail lists threads by their first question, not by what they hold.
2. **Composition.** An answer opens as one thing. The direction wants a question to open a composed workspace, for
   example disruption counts, the affected orders, a dependency graph and the response options together.
3. **Question to outcome in one place.** Scenarios, staged Actions and approvals live on their own pages. The
   workspace should carry the decision and its approval, and record the outcome.
4. **Inspector layers.** It covers sources and lineage. It does not yet cover related entities, permissions (why you
   see this, what is withheld) or execution history.
5. **Sharing.** A thread is private (36.8). A workspace shared with colleagues needs each viewer to see it re-run under
   their own access, as an app is.
6. **Response options with costs.** These need prices in the connected systems. Silo shows a cost only where a system
   holds it, never a figure the AI typed (the "pricing and comparing responses" gap stated on 4 Dec).

## Proposed stages

| Stage | What |
|---|---|
| WS1 | **Workspaces.** Each Ask thread becomes a workspace, named for what it is and listed by kind and contents (Investigation · 4 findings; Simulation · 3 scenarios; Action · awaiting approval; Report · draft). "New workspace" replaces "New thread". A workspace can be opened later and refreshed. |
| WS2 | **Composed workspaces.** The engine chooses a composition for the intent from a closed catalogue of workspace components: entity cards, metric strip, table, chart, relationship graph, map, timeline, document, evidence, scenario comparison, governed action. It reuses the app builder's path: names, resolved, validated, laid out, every figure a live engine block. The conversation stays beside it. |
| WS3 | **Question to outcome.** Scenarios and response options open inside the workspace; a chosen response stages its Actions; the approval shows in place; the outcome and the decision history stay with the workspace. |
| WS4 | **Inspector layers.** Sources, evidence, related entities, permissions and execution history, folded away by default. |
| WS5 | **Shared workspaces.** Shared with named colleagues or a team. Each viewer sees it re-run under their own access; nothing they may not see is copied to them. This amends 36.8. |
| WS6 | **Monitoring workspaces.** A workspace kept live: refreshed on a schedule, watched by Crons, shown on Home when it changes. |

Recommended order: WS1, then WS2, which carries most of the value; WS3 and WS4 together; then WS5 and WS6.

## Built

- **WS1 (8 Dec).** Each thread in its owner's list is a workspace, named by what it holds:
  - its counts: answers, findings explained, scenarios, changes proposed, documents, answers kept, and skill work done
    in it;
  - its kind, from the strongest of these: action, simulation, work, report, investigation, analysis or conversation;
  - in the rail, under its name, for example "Investigation · 4 findings".

  Counts only, never values.
- **WS2 (8 Dec), as a first step.** "Compose a board from it" on a thread hands what was asked, in order, to the AI
  app builder. The builder composes a live board from its closed catalogue, in names, validated, every figure a live read,
  and it opens in the editor, where it is changed by asking. Not yet: the composition shown beside the conversation in the
  thread itself.
- **WS3 (8 Dec), in part.** A change asked for in Ask is proposed in the thread itself. The Action's own form is shown
  over every record the latest answer found, and is proposed as the person. Its outcome (what it would change, its
  approval, and what was written) is shown in place. Where the answer is longer than a page, it says so and points to
  Explorer. Not yet: the outcome kept with the thread after the page is left (it is in Changes and Approvals).
- **WS4 (8 Dec).** The inspector has two layers, folded until opened:
  - "Your access": the answer is read as the person; it says how many values a field policy masked or redacted for
    them, and that what they may not see is left out and never named.
  - "When it was worked out": when, whether from a recent run or read from the systems then, from the Object Index or
    the Warehouse as of when, and on which branch.

  Related entities were already there ("What it connects").
- **WS5 (8 Dec).** A thread's owner shares it with named colleagues (`workspace.ask_thread_shares`; revoked, never
  deleted; audited as ask_thread_shared and ask_thread_share_revoked).
  - A colleague finds it under "Shared with you" in the Ask rail. They see its questions (the owner's words, which the
    owner chose to share).
  - They run each answer again as themselves: the compiled plan and the values the question bound, under their own
    access now. The owner's results and Silo's replies are never shown to them.
  - The thread stays private to its owner's own reads.

  This amends 36.8: a thread is private unless its owner shares it.
- **WS6 (8 Dec).** "Keep it live" on a thread saves each of its answers as a view, and makes a Cron of the person's own
  that runs each again (hourly, each morning, or Monday mornings) and tells them on Home when its result differs from
  the time before. Each Cron is theirs to change or stop.

Walked on 4100 (8 Dec), with the built-in synthetic acme organisation:
- The rail listed root's thread as "Analysis · 1 answer".
- Root shared it with two colleagues, who found it under "Shared with you" with root's question.
- Neither colleague has been given the connections that hold suppliers. "Work it out for me" was refused for each,
  saying an object type was not available to them, and nothing of root's answer was shown. Asking the same question
  themselves is refused the same way.
- Fixed on the way: the share list no longer offers the owner themselves.

## Gaps closed (8 Dec 2026, "okay close gaps")

- **WS3, kept.** A change proposed from a thread is kept with the turn that asked for it (workspace.ask_turn_changes, by
  reference) and listed there with how it stands, after the person leaves; only the thread's owner keeps one, and only a
  change they proposed. Walked live, which found two faults, both fixed: the draft named its property "a property you
  cannot see" (it names properties by API name), and no answer's records could be proposed for (Ask's answers carry
  object ids; each record's system and reference are now read from its own page first).
- **WS2, beside.** A board composed from a thread opens beside it in the split screen, the thread still in view. Walked.
- **WS5, re-run as a colleague.** Walked with acme's people: refused before access ("the plan names an object type that
  is not available to you"), answered for them once granted read on the systems it reads.
- **Lookups.** The browser cell's suppliers come from two systems that disagree on the first five names; a match on a
  disputed name finds nothing, and said "no supplier with name Acme" as if there were none. It now says the systems
  disagree on that property and names a key they agree on. The browser Work test looks suppliers up.
- **Publishing a deliverable.** A produced file reaches an Action by its name (tested); its content travels the same way.

Not closed: uploading the board minutes into the invented PLM was not walked live. Publishing needs a skill version
approved by a second person; the Harbour test organisation has one, invitations cannot be accepted on a local Silo
(their emails go nowhere), and acme's plan does not build connectors.
