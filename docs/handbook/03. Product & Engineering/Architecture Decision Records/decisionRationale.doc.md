# Decision rationale

The same reasons recur across Silo's decisions. Knowing them lets an engineer predict how a new
question will be decided, and spot a proposal that will not survive review. Each reason below names
decisions it produced.

## The reasons

### 1. Sovereignty is architecture, not a contract clause

Cells are sealed; the sovereign build runs without any US-owned provider; every cloud-specific
dependency sits behind an adapter that can be compiled out. So: Silo's own auth rather than WorkOS;
keys in a UK HSM; a local OSV mirror rather than a hosted service; a self-hosted model route; no
disposable setup environment on air-gapped installs.

### 2. A wrong answer that looks right is the worst failure

Silo refuses rather than truncates, and says why. Coverage, disagreement and uncertainty travel with
every value. Figures come from the engine, never from a model. Claims in documents and to buyers are
exact: built, built but not proven, or not built. So: bounds everywhere; money never added across
currencies; inferred outputs labelled; the benchmark protected from tuning.

### 3. General over special

Protocols, not connectors; building blocks, not scenarios; capabilities in the manifest language,
never a branch for one provider. A new system or a new industry must never need a release. So:
connections are data; the AI FDE composes; the builder writes from documentation.

### 4. People decide, and are named

The AI proposes and a person confirms; service principals execute and never authorise; every change
carries a human name. Where strictness has no safety value, the default is lenient, with a switch for
those who want it stricter. So: the AI FDE's forbidden set enforced by the database; standing approvals
bounded and named; an ontology change's author may approve it, with a per-system second-person switch.

### 5. Least data, least privilege

A model is never shown what the person cannot see, and never shown record values outside the disclosed
carve-outs. Nothing is copied by default. Access is asked for only when it is needed. So: the
vocabulary built before any model call; no values in logs or on the durable bus; write scopes asked only
by connections allowed to write.

### 6. Deterministic, testable, explainable

What executes can be explained and tested: plans, expressions with budgets, sandboxed code that is
deterministic and bounded, statistical matching that shows its working. Rules are enforced by tests,
not by memory. So: no model in the execution path; architecture tests; a failing test for every fix.

### 7. Every change can be undone

Writes capture prior state and revert with no time window; migrations expand and contract so any
release can roll back; releases are signed and rolled back automatically on a failed gate; a local
Silo's data is set aside, never deleted.

### 8. The best result for the user, not the easiest

When two options both work, choose the one that serves the user better and say why (15 November
2026). So: the OSV mirror; Fellegi-Sunter matching over plain fuzzy; background jobs over long
requests.

### 9. One mechanism per concern

One background job mechanism, one search box, one credential mediator, one release path (Fleet), one
approval path for every writer. A second way of doing the same thing is a second thing to secure and
maintain.

### 10. Honest about limits, and ask

What Silo cannot do alone is flagged, done last, and the person asked exactly what is needed. No
workaround that bypasses someone's controls; nothing unattended that should have a person present.

### 11. Mature libraries, pinned and approved

Use maintained, standard libraries for anything security-critical (never hand-written signature
checks), pin exact versions, and ask before adding one. Write Silo's own only where no library meets
sovereignty or quality needs, as with its own Avro, NITF and PMTiles code.

## Recording a new decision

Every decision gets a D-number and is written where its design lives: the design document for the
schema and platform, the programme document for programme work. If it changes the specification, its
wording goes into the amendments. Use this template.

```markdown
### D<number>: <the decision, in a sentence> (<date>)

- **Decided by:** <name>, in their words: "<quote>".
- **Status:** proposed | accepted | superseded by D<number> | deferred until <when>.
- **Context:** what prompted it, and what was true then (with measurements, if any).
- **Decision:** what is now the rule, stated as a rule.
- **Alternatives considered:** each option and why it lost.
- **Consequences:** what it changes; which invariants it keeps or amends; what it costs.
- **Defaults chosen by the builder:** anything the decision left open and the builder chose, open to change.
- **Verification:** the tests that hold it, and what was walked on the real thing.
- **Related:** earlier decisions it builds on or reverses.
```

## When a decision reverses an earlier one

Say so explicitly, name the decision reversed, and quote why. Examples: sandboxed code reversed the
specification's CEL-only functions; D364 reversed "the model never writes an expression"; D440
reversed D364's "adding a write is a person's"; the browser-drawn canvas image replaced the server
renderer decided nine days earlier. A reversal without its reason looks like an accident to the next
reader.
