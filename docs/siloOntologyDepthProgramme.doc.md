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
| D424 | Link properties: values the record joining two objects holds, shown on the link, beside each object it reaches, and asked about. | Done, 3 Dec |
| D425 | The ontology as an API: an MCP server for AI agents and a typed TypeScript SDK, with the same permissions, approvals and undo. | Done, 3 Dec |
| D426 | Each object's history across systems. | Done, 6 Dec |
| D427 | Full-text search in Explorer. | Done, 6 Dec |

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

**Benchmark after D423** (3 December, fresh 4100 test Silo, clean renderings; D423 changed what the model returns):
- **Harrowgate: 26 of 27.** Q14 was refused in the run because a system did not answer. Asked three more times, it
  was right each time.
- **Brackenridge Water: 22 of 25,** as before D423:
  - B05 left out a supplier. It did the same in an earlier run; the answer depends on which links are confirmed during
    set-up.
  - B09 needs the number of days between two dates. That measure does not exist yet.
  - B24 needed more keys than one step may carry. Before D423 it asked a clarifying question instead; it was not right
    either time.

**Not yet built.**
- A metric is not yet counted among what depends on a type when the type is changed or retired.
- Metrics are not suggested from what Silo understands of the systems.
- The AI FDE does not use metrics when it drafts apps.
- There is no measure of the time between two dates; this is the gap behind benchmark question B09.

## D424: link properties (3 December 2026)

**What it is.** A link can have properties of its own: values held by the record that joins two objects, beside the
key. Examples:
- the share of a vendor's supply that goes to a region, on the vendor-region junction;
- the units an order is for, on the link from a supplier to its orders;
- a role on "works on", or a date on "since".

Silo keeps no copy of them. Each one is read, route by route, from a field of the record holding that route's key:
- for a many-to-many route, the junction (the table between the two);
- otherwise, the record that holds the foreign key.

A route with no field for a property has no value for it.

**Defining one.** Ontology › Types and links › a link › Edit has a section called "Its own properties". Each property
has:
- a name;
- a type: text, a whole number, a decimal, money, yes or no, a date, or a date and time;
- on each route, the field it is read from.

It is saved on a branch and merged through a proposal, like any change to the model. The checks refuse:
- a field the record does not have;
- the route's key itself;
- a route the link does not have;
- a property read twice on one route.

How changes are classed:
- adding a property is additive;
- renaming it, changing its type, or changing or removing the field it is read from is breaking;
- changing its label or description is compatible.

A link with no properties is stored exactly as before, so manifest hashes made before D424 are unchanged.

**What a person sees.**
- The link's page lists its own properties, each with the field it is read from (for example `orders.units`).
- The object view lists, beside each linked object, the values of the record joining the two, for example
  "o1 · Units 4". Where several records join the same two objects, each record's values are listed.

**Asking about them.** The model is told each link's own properties, by name and type, under the link. A question that
narrows by one puts the condition on the hop. Only pairs whose joining record meets the condition are linked, and the
from side narrows to those reached, as a filter on the far node would narrow it. Examples:
- "Which vendors send more than 70% of their supply to one region?" filters on the junction's share.
- "How many suppliers billed us 200 or more at once?" filters on the invoice holding the key.

How it is worked out:
- Conditions are compared, never searched.
- Values are typed as a property of that type would be; money is compared as a number.
- Junction values are read with the junction's keys.
- Values on the record holding the key are read with that record.
- A link condition is never sent to the Warehouse's link table, which holds keys only, so such a question is worked
  out by the engine.
- A link property the model names that the route does not hold is sent back to the model once, then refused.

**Tests.**
- Server:
  - `tests/services/query.test.ts` (D424):
    - the checks;
    - the merge;
    - the object view's values on a junction route (V1: North 70, South 30) and on a key-holding route (invoice
      totals);
    - compiled questions narrowed on both kinds of route;
    - the model is told the properties;
    - an unknown one is sent back.
  - `tests/services/ontologyContent.test.ts`: how link properties are classed, and the unchanged hash of a link
    without them.
- Web:
  - `tests/linkValues.test.ts`: the values in words.
  - `tests/ontology.test.ts`, in a browser:
    - the link's page lists Units read from `orders.units`;
    - the editor opens with the property filled in;
    - Acme's orders read "o1 · Units 4" and "o2 · Units 3".

**Not yet built.**
- Actions cannot yet set a link's own properties (writing the junction record).
- An answer's table cannot yet show them as columns.
- Studio widgets cannot yet show them.

## D425: the ontology as an API (3 December 2026)

**What it is.** Outside code and AI agents can use the organisation's model directly, by its own names: objects,
links, Actions and metrics. They do it as an API client (a service principal, spec 60.4), with the roles it holds:
- they see only what the client may see;
- an Action they propose waits for people to approve it;
- every Action can be followed and undone.

There are two ways in, and both reach Silo the same way.

**The MCP server** is at `<origin>/api/mcp`. It speaks the Model Context Protocol (Streamable HTTP, versions
2025-11-25, 2025-06-18 and 2025-03-26):
- It is stateless: each POST carries one JSON-RPC message and gets one JSON reply.
- There is no event stream, so GET and DELETE answer 405.
- Only an API client's bearer access session is accepted. No session, a forged one, or a browser is refused.
- Each tool calls a public route exactly as the REST API does:
  - the route's own input schemas;
  - its permission, decided by the policy service for the client's principal;
  - the forward with the principal's context;
  - the reply checked against the route's schema.

  A route that names no permission is refused to a principal, as it is at the edge. A write re-resolves the session
  as a write, so an organisation whose writes are paused refuses it.
- A refused or failed tool comes back as a tool result marked as an error, which the agent reads and acts on.

The tools:
- `describe_model`: object types and their properties, links with their own properties, the Actions the client may
  propose, and the metrics with their targets.
- `query`: an exact answer from a plan in the model's names. This is the plan language Ask's own model writes,
  translated and checked the same way. No model is asked and it is not metered. Each object comes with the records it
  is read from, so an Action can be proposed on it.
- `ask`: a question in words, put to Silo's AI and charged as a question.
- `get_object`: one object, live, with each system's readings where they disagree, its links (and their own values),
  and the Actions available on it.
- `search`: objects found by words.
- `measure_metrics`: the organisation's metrics, worked out now.
- `propose_action`: one of the organisation's Actions, proposed on records. It is checked, previewed and left for
  approval.
- `action_status`: where a proposal stands: its approval, what was applied, its receipt, whether it can be undone.
- `undo_action`: the revert of an Action that was carried out, itself approved as the Action was.

**The typed SDK** is `silo.ts`. It is generated for the model as the person downloading it may see it, from
Settings › Automations › an API client › Use from code or an AI agent. It is one TypeScript file with no
dependencies, using only TypeScript that Node.js runs as it is. It contains:
- each object type's properties as types, so a filter on a property suppliers do not have fails to compile;
- the links with their own properties;
- the Actions with their parameters;
- the metric names.

Its client exchanges the client's id and secret for an access session and exchanges again before the session ends.
Every method is one of the MCP tools above, so code and agents follow one path.

`node silo.ts mcp` runs it as a local MCP server over stdio for Claude Desktop or Claude Code, relaying each message to
`/api/mcp`, so the agent needs no token of its own. The dialog shows the configuration to paste.

**Also fixed.** Settings › Automations could not make an API client: the contract requires one to expire, and the
dialog sent no date. It now asks for one, ninety days ahead by default.

**Tests.**
- Server, `tests/services/mcp.test.ts`, over real HTTP as an API client whose role holds ontology.view and
  mutation.propose, granted the connections:
  - the protocol: initialise, the tools listed with their schemas, a notification answered with 202, no batches, and
    an unknown protocol version, no bearer, a forged bearer and a browser all refused;
  - the tools:
    - the model in its names;
    - a filtered plan (Kilo, rated 95) with its records;
    - a grouped count (twelve suppliers);
    - an unknown type refused by the plan;
    - an object opened;
    - no metrics;
    - an unknown Action, and bad arguments, returned as tool errors;
    - `ask` refused without query.compile;
  - the SDK:
    - generated with the model's types;
    - typechecked under strict TypeScript in a folder of its own, where a wrong property name fails to compile;
    - used from code (suppliers rated 50 or more: 95);
    - run as an MCP server over stdio, answering initialise and a count, and staying silent on a notification.
- Web, `tests/ontology.test.ts`, in a browser: an API client is made in Settings › Automations; "Use from code or an
  AI agent" downloads `silo.ts`, typed with suppliers, their ratings and the link to orders, and shows the agent's
  configuration with the client's id.

**Not yet built.**
- OAuth for MCP clients that sign in themselves (an authorisation server). Today a client uses the bridge, or holds
  and renews an access session itself.
- An SDK for languages other than TypeScript.

## D426: one history per object across systems (6 December 2026)

**What a person sees.** An object's Timeline is its one history, newest first, each entry saying where it came from:
- the dates each system holding it records (ordered in one, shipped in another, invoiced in a third), read live now, one
  entry per system's own reading, so two systems dating it differently both show; dates still to come are listed first,
  under Ahead;
- the changes a Capture Silo observed, where one holds the type;
- the Actions that changed it (who, which fields, whether the system now holds something else, and undos);
- the findings naming it.

Below it, a line says what was read: from how many systems; whether changes are kept (and from when), or that they are kept
only for kinds of thing captured in a Silo; and any part that could not be read just now. A part that fails never hides
the rest.

**How.** compile's `readObjectHistory` reads, as the reader: the object live (executor `readObjectView`, without AI
values), its Capture changes (siloes-capture `readObjectChanges`), its commits (actions `listObjectCommits`) and its
findings (recognition `listObjectFindings`), each under the reader's access and field policy, and merges them. A date is
taken only from a property the reader sees in full. Values are the reader's alone, never kept. Agents read it through
MCP's `object_history` and the SDK's `history()`.

**Not yet:** dates of the objects linked to it (its orders' dates on a supplier) are on those objects' own timelines.

## D427: full-text search in Explorer (6 December 2026)

**What a person sees.** The search box on a kind of thing in Explore searches everything written in its objects, not only
their titles: every word, in any of their text the person sees in full, in any case, in any system.

**How.** A plan's root may name words (`text`, a parameter as every value is, so a kept plan never holds them). The
planner reads every recorded text property the reader sees in full; the engine keeps the objects holding every word
somewhere in their text, after merge and within the read bounds (beyond them the read is refused, never cut short). It is
Silo's own test, so it is never pushed to a system, answered from the Object Index, or totalled by a source. Words on a
linked node, or as of a past moment, are refused with a reason.

**Not yet:** words searched across every kind of thing at once still go through the search at the top of each page
(D402), which uses each system's own search where it has one.
