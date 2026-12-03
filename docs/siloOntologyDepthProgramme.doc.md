# Deepening the ontology

On 3 December 2026, after Ask learnt to make things (D418 to D422), Tommy asked for the ontology to be deepened: "once
these are done we need to deepen the ontology". He shared a plain-language account of an ontology in Palantir's sense:
- objects are the nouns;
- links join them;
- Actions are the verbs, guarded by rules, permissions and audit;
- together they form a live mirror of the business that people, apps and AI agents all share;
- it is built in code with typed objects, link traversal and Actions exposed as tools;
- it works when the data sits behind other systems' APIs.

The parity review (`siloPalantirParity.doc.md`) already rates Silo's ontology a match on breadth. This programme is
about depth. Its order was checked against the code and approved the same day.

## What the code already had (3 December)

- Object types over several systems, with field authority, resolution and value overlap.
- Links, including many-to-many through junction objects.
- Interfaces, computed properties and Functions.
- Action types with checks, approvals, side effects (notifications and webhooks), up to 10,000 objects at once, and
  undo.
- Markings on every element.
- Branches, proposals, versions and retirement.

## What it lacked

- **Metrics defined on the ontology.** A figure like "the share of invoices still open" was rebuilt by each question,
  app and Cron, and could differ between them.
- **Link properties.** A link held no values of its own, such as a quantity on "supplies" or a role on "works on".
- **The ontology as an API.** There was no typed SDK and no MCP server, so outside code and AI agents could not use
  objects, links and Actions with Silo's permissions, approvals and undo.
- **One history per object across systems.** An object's changes were readable only from a Capture Silo.
- **Full-text search in Explorer.** This is the one row the parity review rates partial.

## Order of work

| Stage | Scope | State |
|---|---|---|
| D423 | Metrics defined once on the ontology, with targets. Ask, apps, Home's scan and Crons all use the same definition. | Done, 3 Dec |
| D424 | Link properties. | Next |
| D425 | The ontology as an API: a typed SDK and an MCP server, with the same permissions, approvals and undo. | |
| D426 | Each object's history across systems. | |
| D427 | Full-text search in Explorer. | |

## D423: metrics defined once (3 December 2026)

**What a person sees.** Ontology › Metrics lists the organisation's metrics. Each one shows:
- its value now, worked out for the person viewing it;
- a badge saying whether it is on or off target;
- a sentence saying what it counts;
- a link to ask about it.

New metric defines one in words:
- what it is called;
- what it counts, from a list: how many, the total, average, lowest or highest of a number, or the share that meets a
  condition;
- which records count, with up to three conditions;
- its unit, which way is better, an optional target, and the date that places it in time.

An administrator's new metric is approved and applied at once. Anyone else's is proposed, and waits for an approver.

**What a metric is.** A new element of the ontology, kept as types, links and Actions are kept: on a branch, merged
through a proposal, versioned, and retired with a reminder. It holds:
- the object type it measures;
- the measure: count, sum, average, minimum, maximum or share;
- the numeric property it measures (for sum, average, minimum and maximum);
- up to three conditions on which records count, and for a share, the conditions that make a record part of it;
- its unit (count, number, money, percent or days), which way is better, a target, and a date property.

The checks refuse a metric that cannot be worked out:
- a sum or average of a property that is not a number;
- a share with no condition;
- a condition with the wrong kind of value;
- a percentage that is neither a share nor an average.

Changing what a metric counts is a breaking change, as changing a property's type is. Renaming it or changing its
target is not.

**How Ask uses it.** The question's vocabulary lists each metric by name, type and description. The model is told the
names, never a condition's values. When the model names a metric, the compiler expands it into the plan itself:
- a share becomes two counts, the part and the whole, and the share worked out from them;
- any other measure becomes one measure with its conditions.

So "open invoice share by supplier" is answered with exactly the metric's definition, grouped. A metric the model
names but the organisation lacks is sent back to the model once, then refused.

**Who sees what.** A reader may use a metric only if every part of it is visible to them: its type, the property it
measures, each condition's property and its date. Otherwise the metric is left out of their vocabulary, and its
measurement says it reads something they may not see. Working out a metric is not metered, because no model is asked.

**Where it is used.**
- **Ask:** as above.
- **Home's scan:** Home lists each metric that is off target beside the scan's findings, for example "Top rated share
  is 8.3%", with "Off target (at least 50%)" beneath it. It is worked out as the person may see it, and opens the
  metric on the Metrics page.
- **Crons:** a Cron condition names a metric. Its two forms:
  - "goes off target" holds when the metric is off target at a run and was not at the run before. On the first run, it
    holds if the metric is off target.
  - "is off target" holds at every run while the metric is off target.

  Such a Cron needs no question. It reads the connections behind the metric's type, and it notifies or escalates. A
  metric with no target cannot be watched. Each metric card has "Tell me when it goes off target", which makes a daily
  Cron (09:00) of the person's own. The Cron's notice gives counts only: how many of its metrics are off target.
- **Apps:** a Studio metric widget can show one of the organisation's metrics in place of a measure of a set. It shows
  the value and where it stands against the target, worked out for whoever opens the app. A metric the viewer cannot
  read whole is not shown to them, and the widget says why. Choosing a metric makes the widget at least four columns
  wide and three rows high, so its target line fits.

**One definition.** The definition is read each time a metric is used. So when a metric's definition or target
changes, Ask, Home, the Cron and the widget all follow it.

**Tests.**
- Server:
  - `tests/services/query.test.ts` (D423):
    - the checks refuse bad metrics;
    - a share and a sum are defined and merged;
    - their measurements and targets are correct;
    - a question compiled with them uses their definitions, and no condition value reaches the model;
    - an unknown metric is sent back to the model.
  - `tests/services/cronMetrics.test.ts` covers metric Crons, worked out as the Cron:
    - "goes off target" holds once, then not again while the metric stays off;
    - "is off target" holds at every run;
    - a metric on target never fires;
    - refused: an unknown metric, one with no target, and a report on a Cron with no question.
  - `tests/services/studioUnits.test.ts` covers the widget: a metric by id passes; a retired or unknown metric, both a
    metric and a set, or neither, is refused.
- Web:
  - `tests/metrics.test.ts` covers a metric's words.
  - `tests/ontology.test.ts`, in a browser:
    - a metric is defined in words and applied;
    - it shows 8.3% against a target of at least 50%;
    - it is watched, and its Cron reads "When Top rated share goes off target";
    - Home lists it, off target, and opens it.
  - `tests/studio.test.ts`: an app's metric widget picks the metric and shows 8.3%, "Off target (at least 50%)".

**Not yet built.**
- A metric is not yet counted among what depends on a type when the type is changed or retired.
- Metrics are not suggested from what Silo understands of the systems.
- The AI FDE does not use metrics when it drafts apps.
- There is no measure of the time between two dates; this is the gap behind benchmark question B09.
