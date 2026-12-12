# User experience standards

Silo must look like serious operations software and be as fast and easy as a good consumer app,
without looking like a consumer product (Tommy Rowe, 27 November 2026).

## Why

The first buyers are defence, police and defence manufacturers. Evaluators judge credibility partly
from the interface, and Silo is positioned against Palantir Foundry: a friendly consumer look makes
it seem a lighter tool. Silo writes into live systems, so diffs, receipts and audit trails must be
visible, not hidden. Its people are often not technical and sign up on their own, so it cannot feel
like SAP either. The references are Foundry, Lattice, Linear and Ramp.

## Look

- **Dense.** High information density; tables are compact with a count in their foot.
- **Neutral, with one accent.** Silo violet (#6d28d9). Colour only for status and danger, never
  decoration.
- **Monospace for numbers, diffs and receipts.** Inter for text, JetBrains Mono for figures.
- **No retail styling.** No illustrations, mascots, confetti, playful empty states, pastel fills,
  bubbly cards, large centred marketing headings or chunky buttons.
- **Dark mode** for operations rooms.
- **Pages use the full width.** Only account and some settings forms stay narrow.
- **Card grids fill their rows** at every width: even counts, no orphan card on a row of its own.
- **Compact controls.** 32 px buttons, 34 px fields. Restyle with the brand rather than re-layout.

## Structure

- **One stable shell.** Home and Ask first in the sidebar; then Workspace (Explore, Findings,
  Approvals, Scenarios, Canvas); then Manage Silo, which folds away (Connections, Organisation
  model, Apps and tools, Governance, Files, Siloes).
- **An area's sections are tabs** along the top of its pages, never sidebar sub-items. Tabs that
  are not separate jobs are merged.
- **One search**, in the header (Cmd-K or /). Every other search box says what it filters.
- **Ask everywhere**: a floating button opens Ask as a movable island or a docked panel. Split
  screen opens a second Silo page beside the first.
- **Plain names**, never the system's own: Explore, not Explorer; Organisation model, not
  Ontology; Apps and tools, not Studio.

## Every page is doable by someone non-technical

Set 30 November 2026, after connecting Gmail left the owner lost.

- **A route forward.** The next step is marked, with one obvious action. Multi-step setups use the
  shared checklist.
- **Every action says how it went.** Success in a message; failure in words saying what to do.
  `app/web/tests/messaging.test.ts` checks every action, with exceptions listed and explained.
- **No developer words.** Not "sandbox", "manifest", "conformance" or a raw error code. Test
  results are sentences.
- **Long work shows progress** as it happens, and runs as a background job the person can leave.
- **Steps outside Silo come from the provider's current pages**, never from memory, with Silo's
  own values (its return address, the scopes) filled in.
- **An empty page is a setup screen**: what to do first, with the button that does it. Nothing
  found shows a faint outline card, never a bare grey sentence.

## Governance is visible

Every write shows its trail: the preview of what will change, who must approve, the receipt, and
undo. A person never has to wonder whether something was written.

## Ask

- Each answer is something that can be kept, edited, exported or acted on: a table, a chart, a
  document, an app, a replay. It is never trapped in a chat bubble; only the question sits in a
  bubble.
- The AI never types a figure. Numbers are live engine results; sentences that state figures are
  generated from them.
- Controls follow Claude's: an effort setting (Low, Medium, High) and visible thinking stages.

## How design work is done

- **Show screenshots early**, of the real page, in both the full test organisation and an empty
  one.
- **Design the empty state too.** The owner reviews in an organisation with no data.
- **Follow a shared reference closely**, in Silo's brand, with claims exact and no fake logos.
- **After a second rejection, offer two or three distinct directions** with previews, rather than
  iterating blind.
- **Use the shared parts**: Page, Section, DataTable, EmptyState, the checklist, the tutorial setup
  screen, `data-grow` and `data-grow-host` for height.

## Accessibility

Colour tokens meet WCAG 2.2 AA in light and dark (`app/web/tests/contrast.test.ts`). Every page is
opened and audited in a real browser (`app/web/tests/accessibility.test.ts`). Disabled controls say
why, through `aria-disabled` and a stated reason, rather than disappearing.

## Sources

`docs/siloWebClient.doc.md`, `docs/siloProductionUi.doc.md`, `docs/siloUiWalkthrough.doc.md`,
`docs/siloAskMakesProgramme.doc.md`.
