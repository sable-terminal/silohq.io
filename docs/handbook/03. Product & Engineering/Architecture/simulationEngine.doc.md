# Simulation engine

Simulation is Silo's second engine. Everything else retrieves; simulation asks what happens if
something fails or changes. That needs a model of how things depend on each other that the customer
has confirmed, because a link type says an invoice points at an order, not that the order waits on
a supplier, by how long, or whether it can go ahead without it. (Master specification, chapter 39.)

It was asked for by the defence customer on 6 September 2026; failure scenarios were the first form
delivered.

## The dependency graph

An **edge** runs from one object type to another, over a link type, and carries:

| Field | Meaning |
|---|---|
| kind | **Hard**: the downstream thing cannot happen without the upstream one. **Soft**: it goes ahead degraded, at a stated cost or delay. **Resource**: several things compete for one upstream capacity. |
| lead time, buffer | Each with its value, unit and source |
| confirmed by, at | The person who confirmed it |

**Where edges come from:** the ontology's links propose them (never usable unconfirmed); history in
a Silo gives observed lead times with their distribution and sample size; a person can state a lead
time. Every edge records its source, and the source travels with every result it contributed to.

**Confirmation:** no edge is live until a person holding `graph.confirm` confirms it. The AI FDE
proposes edges and prepares the queue, and never confirms. Every confirmation, revision or
retirement increments the organisation's graph version.

**Binding rule:** an unconfirmed edge is reported, never ignored. A path that crosses one stops
there and says so.

## Modes

- **Deterministic propagation** (the default): from a stated failure or change, walk the confirmed
  graph and return every downstream object reached, with its path and accumulated delay. Bounded per
  hop; fan-out beyond the bound stops and names the hop. Output is named objects (these orders,
  these jobs), never proportions. Paths through a soft edge are reported apart from hard-only paths.
- **Probabilistic propagation**: Monte Carlo over the confirmed graph, sampling each edge's lead time
  from its observed distribution only. The iteration count is stated. Each affected object gets its
  probability, median delay and spread, with every edge's sample size beside it. There is never one
  headline probability for a whole scenario. Edges are sampled independently, and every result says
  that this understates the tail.
- **Inferred priors** (opt-in per organisation, D71 to D75): with inference on, stated lead times can
  be combined with observations. This is the only case in which Silo goes beyond observed evidence,
  and the result says it is inferred and what it assumed.

**Binding rules:** simulation never says one thing caused another; it says a failure reaches these
objects through these confirmed edges. Silo never invents a distribution from an estimate unless the
organisation has switched inference on.

## What can be asked

| Form | Meaning in the walk |
|---|---|
| Unavailable | Hard edges fail; soft edges apply their degradation |
| Delayed by a duration | Delay added at the origin and accumulated, less each edge's buffer |
| Unavailable for a period | Things whose dependency falls outside the period are unaffected |
| Reduced capacity | Resources have a capacity per period; each dependant whose demand cannot be met is flagged with the share unmet (D83, D86) |

## Scenarios and branches

- **A scenario** saves the stated failure or staged Actions, the graph version, the mode and the
  bounds. Re-running uses current data and the current graph; runs on different graph versions are
  marked as not comparable. Comparison shows which objects entered or left the affected set, and
  whether data or the graph moved. Private by default; a shared scenario runs under the opener's
  permissions.
- **A scenario branch** stages Actions against the clone state without executing them: "if we do
  this, what happens?" Staging runs the policy gate in check mode, so a refusal is learned then. The
  touched properties' current values are kept as the branch's base. The branch's state is computed
  on opening, never stored. **Nothing in a branch ever writes to a source**: the executor and
  connect-runtime refuse any request carrying a branch reference. A staged Action is promoted only
  by proposing it for real, with a staleness check against its base.

## What-if and optimisation

Built in the capability programme (28 November 2026):

- **General what-if** (D321): a branch recomputes any measure, question, function or pipeline over
  its hypothetical state, stepped over a horizon (week by week), with thresholds flagged, and the
  walk's buffers and edge kinds taken from each object's own data.
- **Optimisation** (D322): decision variables, constraints and an objective declared over the
  ontology and solved by an embedded solver (HiGHS). The plan it finds is staged Actions in a branch,
  approved as any change is: scheduling, allocation, staggering and quantities, for any industry.

## Where results appear

On the Canvas as an overlay, and as a table of affected objects with path, edge sources, delay,
probability and sample sizes (the table is the export source). Selecting an object opens it with the
path that reached it. Stated lead times are flagged as stated; stopped paths as incomplete, with the
reason.

## Data handling

Input is fetched once through the federated engine under the runner's permissions, held for the run,
and discarded. Results persist as references, paths, delays and probabilities, never record values.
Simulations are metered: each plan includes simulations a person per month.

## Sources

Master specification chapter 39; `docs/siloCapabilityProgramme.doc.md`; `docs/siloSpecCoverage.doc.md`
(chapter 39).
