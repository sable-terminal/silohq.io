# Product vision

**Mission:** Silo is the source of truth for your business.

## What Silo is

Silo is an operational platform. It builds one model of an organisation (its ontology) over every
system the organisation already runs. It shows every thing in that model as a live digital clone,
and it turns decisions into governed, reversible Actions that write back to the source systems
and to the real world. It is deployed by AI forward deployed engineers (the AI FDE), not by
people on site. (Master specification 1.1.)

Silo connects to the warehouses, databases, business applications, file stores and industrial
systems an organisation runs. Rows become Objects, relationships become Links, permitted changes
become Actions, and logic becomes Functions. Each Object is a clone of a real thing: a vessel,
an invoice, a work order, a machine, a contract. It carries the thing's properties, its live
state, its history where history is kept, its dependencies and the Actions available on it.

People work on the clones directly. They search them, open them, see them on a canvas, ask
questions of them in plain English, simulate what happens if something fails, build applications
over them, and act on them. Every Action is previewed, approved by named people, executed
against the source, verified by reading the source back, receipted, and reversible.

Nothing is copied by default. Silo reads data where it sits. Storage is switched on only where
the customer chooses it, for a stated purpose.

## The founder's direction

On 2 December 2026, Tommy Rowe set the direction that governs the work since:

> "You own a company, it's huge… eroding margins, inefficiency everywhere hidden in hundreds of
> systems. Silo is to be something you can plug in, highlight those inefficiencies, and fix them
> from a single place."

And:

> "I want to keep the Ask, I want automations, I want every change to be reversible, and
> everything we have I like. But it needs to go further and deeper… I don't want an AI wrapper,
> I want Palantir but cheaper, faster and better."

He added, in that conversation and since:

- **Find anything by asking in human language.**
- **Build any app to track and act on any metric.**
- **Understanding is automatic.** The ontology and its meanings are derived, not hand-built.
- **A twin of every piece of information the organisation has access to**, not a likeness.
- **Language an apprentice and a genuine analyst both understand**: wide, and deep.
- **People do their jobs in Silo** (8 December 2026): "without designing for a specific job role",
  with Silo able to write its own skills, and "with no error, allowing users to define the exact
  outputs needed".
- The Ask experience: "As simple to enter as ChatGPT. As deep to explore as Palantir. As
  polished to use as Linear" (4 December 2026).

## The shape of the product

| Layer | What it holds |
|---|---|
| Source | The customer's own systems. Silo reads them where they sit and does not own them. |
| Ontology | Object types, properties, links, actions, functions, metrics, resolution between systems, markings and lineage. Derived from the sources; confirmed by people. |
| Operational | Home, Ask, Explore, Findings, Approvals, Scenarios, Canvas, apps and tools, Crons, Files. |
| Write-back | The governed path from a decision to a change in a source system or a physical system, and its undoing. |
| Deployment | The AI FDE, which builds the layers above for a customer while people confirm. |

The journey a customer is meant to have (spec 1.3; durations are targets, untested until
measured with a first design partner):

1. **Install**: connect the first systems; the Silo Agent reaches anything behind the firewall,
   with no inbound firewall rule.
2. **Survey**: the AI FDE maps the estate.
3. **Connect**: connectors are written, tested and probed read-only.
4. **Model**: object types, links and resolution are proposed with evidence; owners confirm.
5. **Clone**: confirmed types become live clones.
6. **Operate**: views, apps, dashboards and watches are drafted; teams publish them.
7. **Act**: Actions write back under approval policy, each receipted and reversible.
8. **Simulate**: confirmed dependencies show what a failure, or a staged change, does
   downstream before anything is written.

## What Silo will never be

- **An AI wrapper.** The engine computes; the AI explains and proposes. A figure in Silo is never
  a model's arithmetic or guess.
- **A product that copies data by default.** "Where is our data?" must have a short, true answer.
- **A shipped domain model.** No industry templates. The ontology comes from the customer's own
  systems.
- **A set of per-scenario features.** Scenarios are built from general building blocks the AI FDE
  composes for each customer (decision 28 November 2026).
- **A system that decides for people.** The AI proposes; a named person confirms; every change
  carries that name.
- **A product that hides its limits.** What Silo does not know, does not cover or could not read
  is said, with every value it affects.

## Sources

- Master specification, chapter 1 (`docs/siloMasterSpecification.doc.pdf`).
- The depth and production programmes: `docs/siloDepthProgramme.doc.md`,
  `docs/siloProductionUi.doc.md`, `docs/siloWorkProgramme.doc.md`.
