# Adaptive ontology

The ontology is one model of the organisation, over every system it runs: what things exist, how
they relate, what can be done to them and what is calculated from them. It is derived from the
customer's own systems and confirmed by people. No industry template is shipped (invariant 3).
Each person can also have their own model over it, which adapts to how they work and never widens
what they can see.

## What the model holds

| Element | What it is |
|---|---|
| Object types and properties | Kinds of thing (customer, order, vessel) and their fields, each mapped to the systems that hold it. Money carries its currency (D401). |
| Link types | How things relate, each with routes that say how a link is found in the data, including across systems (spec 21.8). Links can carry properties of their own: the values on the record that joins two objects (D424). |
| Interfaces | Shapes several types share, so one view or Action serves them all. |
| Action types | The permitted changes, with their parameters, rules and approval policies (see Governed execution). |
| Functions | Calculated values: CEL expressions, AI functions that read text (D390), or sandboxed TypeScript or Python (D392). |
| Metrics | Defined once with their targets, and used the same way by Ask, apps, the scan and Crons (D423). |
| Markings | Classification, compartment and purpose on any element; they propagate along lineage. |

## How it is derived

1. **Derivation** reads each connected system's structure (keys, foreign keys, names, values) and
   proposes types, properties and links with evidence (spec 22).
2. **Automatic application** (D379): when a connection is verified or gains objects, confident
   derivations are applied. A super admin can require a second person to review what is drafted
   from a given system (D375).
3. **Links from values** (D408, amended by D441): Silo looks for links in the values themselves,
   inside one system and across systems. Confident ones are materialised so questions can follow
   them, and held on the relationship map (C.H.A.O.S) as Inferred: each is tested against its source
   records before any value crosses it, and used as fact only once validated within its scope or
   confirmed by a person. Weaker ones are Discovered: they wait for a person or a test.
4. **Meanings** (D409): codes (a status O or C) and abbreviated fields are asked about during
   setup, one at a time, with Silo's suggestion filled in. Nothing about a code's meaning is applied
   until it is answered; a new code is asked about again.
5. **Titles** (D410): each type gets a title, so a reference shows "Acme Ltd", not "S01".
6. **What Silo understands** (D411): a map per system and across the organisation of what is
   connected, linked, named and still unknown.

Concept templates hold names only. They are the only data shared between organisations, authored
and reviewed in the global tier, signed by Fleet and checked by each cell before use (D210).

## Resolution and field authority

When several systems hold the same thing (a supplier in the CRM and in the ERP), resolution decides
which records are one object (spec 23):

- **Exact match keys by default.** Unresolved pairs go to a model as proposals; a person confirms;
  the decision is stored as an exact mapping.
- **Probabilistic matching** is opt-in per organisation (D71 to D75); its matches are proposals.
- **Field authority** says which system wins for each property where they disagree. Disagreement is
  shown, never hidden.

## Change, safely

- **Versions and branches** (spec 25): a change is made on a branch, reviewed as a proposal, and
  merged. Breaking changes need `ontology.manage`. The author of a change may approve it (D375).
- **Compile checks**: a change that would stop a saved question or app compiling is flagged before
  it merges.
- **History**: each object's history across systems is kept where a Silo holds it (D426).

## Each person's own model

Decided 4 December 2026; all six stages built by 5 December (`docs/siloPersonalModel.doc.md`).

- **What it holds**: the person's own names for types and fields, their calculated fields and
  metrics, their saved sets used as types, and their own data (files or systems they connect
  themselves).
- **How it relates**: an overlay on the organisation's model, keyed by each element's identity.
  It can be shared with a team, or proposed into the organisation's model.
- **Learning from use** is on by default: what the person uses comes first. Each adaptation says
  why; the person can reset it or switch it off. Only counts and references are kept, never values.
- **It never widens access.** Markings and permissions apply as they always do.
- **Administrators can read** a person's own model and usage patterns. Each person is told so in
  Silo, and every such read is audited.

## Using the model from outside

The ontology is available as an MCP server for AI agents and a typed TypeScript SDK, under the same
permissions, approvals and audit as people (D425).

## Sources

Master specification Part IV; `docs/siloOntologyDepthProgramme.doc.md`;
`docs/siloDepthProgramme.doc.md`; `docs/siloPersonalModel.doc.md`.
