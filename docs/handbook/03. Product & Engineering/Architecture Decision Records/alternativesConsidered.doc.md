# Alternatives considered

For the decisions where other options were weighed, what they were and why they lost. Only
alternatives that were actually considered are listed; where a record names none, none is invented
here.

## Platform

### Delivery: hosted and self-managed, not a desktop app (28 October 2026)

| Option | Outcome |
|---|---|
| A desktop application | Rejected. Approvals by several people, Crons running unattended, live clones holding source connections, fixed OAuth callback addresses and one shared ontology all need an always-on shared server. |
| Hosted cells, and the same software on customers' servers (Palantir Apollo and GitLab self-managed as the reference patterns) | **Chosen.** Defence and sovereign buyers need it inside their own environment; the Silo Agent already keeps reads inside the customer's network. |

### Authentication (28 October 2026)

| Option | Outcome |
|---|---|
| WorkOS | Ruled out for core use: it is US-hosted, which breaks the sovereign cell (invariant 11). |
| Keycloak | Considered: self-hostable. Not chosen. |
| Silo's own auth service on mature, standard libraries | **Chosen.** Built in order: passwords and MFA, OIDC, then SAML and SCIM. |

### Database access (28 October 2026)

| Option | Outcome |
|---|---|
| An ORM or a query builder | Rejected by the owner. |
| Generated models and Zod schemas, hand-owned repos with plain SQL | **Chosen.** Generation keeps types aligned with the database; a test fails on drift. |

### Keys (29 October 2026)

| Option | Outcome |
|---|---|
| Vault in production | Rejected: development only. |
| Cloud KMS everywhere | Rejected for the sovereign cell: a US-owned provider. |
| Cloud KMS (commercial), a UK HSM (sovereign), the customer's HSM (on premises) | **Chosen**, behind one adapter interface. |

### The Silo Agent's language (16 November 2026)

| Option | Outcome |
|---|---|
| Rust | The specification left Rust or Go open (10.1). Not chosen. |
| Go | **Chosen.** Best fit for one static binary; pure-Go drivers for Oracle, SQL Server, Postgres logical replication and MySQL binlog with no client libraries; mature OPC UA and MQTT; cross-compiles to Linux and Windows. Cost: the garbage collector can copy memory, so secrets are kept in locked, zeroed memory. |

### Sovereign hosting (9 November 2026)

| Option | Outcome |
|---|---|
| A US cloud's UK region with sovereign controls | Rejected: a US-owned provider in a UK region remains subject to US legal process. |
| Off US-owned clouds entirely | **Chosen.** The sovereign tier exists for independence from US legal process. The UK provider is still open. |

## Connecting systems

### How connectors are written (30 November 2026, D364)

| Option | Outcome |
|---|---|
| The model fills a small form (four paging styles, four sign-in kinds) that Silo compiles; "the model never writes an expression" (spec 16.3) | Replaced: too narrow for real systems. |
| The model writes the whole manifest in the engine's full language | **Chosen.** Every expression is compiled for its block and the whole checked as a save would be, then read against the live system before anyone uses it. Machine-readable descriptions are still compiled without a model. |

### OAuth apps (30 November 2026)

| Option | Outcome |
|---|---|
| Silo registers an app with every provider | Rejected: "we are not a directory". |
| The customer registers their own, except for catalogue connectors | **Chosen.** Silo's own apps serve catalogue connectors only (enforced by a database check). |

### When a source counts as live (15 November 2026)

| Option | Outcome |
|---|---|
| Treat any source as live | Rejected: a silent downgrade to polling hides staleness. |
| Live only after passing change-stream conformance; polling only where an admin allows it, shown as "Not live, refreshed every N minutes" (Salesforce's split as the reference) | **Chosen.** |

### Write scopes (12 December 2026, D440)

| Option | Outcome |
|---|---|
| Add write scopes to every connection's sign-in | Rejected: every read-only connection would hold write access. |
| A connection asks for write scopes only once someone allows it to write, then signs in again | **Chosen** (least privilege). |

### Starting an approved bulk load (12 December 2026, D438)

| Option | Outcome |
|---|---|
| Start it automatically when approval lands | Rejected: a member's access needs a live session, and an approval may come days later. |
| A person starts it, in their own session | **Chosen**, open to the owner's change. |

## Intelligence

### What compile is given (15 November 2026, D103)

| Option | Outcome |
|---|---|
| The whole schema every time | Rejected: large prompts and wrong-table errors. |
| The 20 types nearest the question by embedding, widened once on failure (schema linking, as text-to-SQL tools do) | **Chosen.** |

### Record text and the AI (1 December 2026, D381)

| Option | Outcome |
|---|---|
| Off unless a super admin opts in | Offered; not chosen. |
| On by default per connection; a super admin can switch it off; every use recorded | **Chosen by the owner.** |

### Links between systems (2 December 2026, D408)

| Option | Outcome |
|---|---|
| Links never inferred (the specification) | Rejected: the benchmark found 0 of 10 joins across systems, and 0 of 12 in a legacy database with no declared keys. |
| Inferred links as proposals only (opt-in, D71 to D75) | Superseded. |
| Always looked for; confident ones applied, marked inferred and undoable; weaker ones wait for a person | **Chosen by the owner** ("On; apply confident ones"). |

### Matching names (27 November 2026, D307)

| Option | Outcome |
|---|---|
| Plain fuzzy matching | Rejected: "if fuzzy matching is not the absolute best way to possibly do this do not do it". |
| A layered, explainable method inside the Fellegi-Sunter matcher: transliteration, typed name parts, aligned comparison, phonetic and Jaro-Winkler and variant dictionaries, rarity weights, learnt probabilities | **Chosen.** |

### Customer logic (28 November 2026)

| Option | Outcome |
|---|---|
| CEL expressions only (the specification's security choice) | Kept for most logic, but too narrow on its own. |
| Sandboxed code: TypeScript and Python compiled to WebAssembly, no network, deterministic, bounded, written by the AI FDE and approved like any change | **Chosen** ("Yes go with the sandboxed code thing"). |

### Scenarios (28 November 2026)

| Option | Outcome |
|---|---|
| Build the features a buyer's scenario needs | Rejected: "we can't keep building for specific scenarios if we are to cover every industry". |
| General building blocks the AI FDE composes | **Chosen.** |

## Product and operations

### Ontology change approval (30 November 2026, D375)

| Option | Outcome |
|---|---|
| The author never approves their own change (spec 25.4) | Relaxed: "lenient by default is better, it's a silly rule". |
| The author may approve; a super admin can require a second person per connected system | **Chosen** (the per-system switch was the owner's proposal). |

### Slow work (4 December 2026)

| Option | Outcome |
|---|---|
| Hold the browser request for up to 270 seconds | Rejected: waits block people, and long requests die on sleep, proxies and redeploys. |
| A queue per feature | Rejected. |
| One background job mechanism, run as the asker with permissions re-checked live | **Chosen.** |

### Each person's own model (4 December 2026)

| Option | Outcome |
|---|---|
| A branch of the ontology per person | Not chosen. |
| An overlay keyed by each element's identity, on the one organisation model | **Chosen.** |

### Canvas images (23 November 2026, D225)

| Option | Outcome |
|---|---|
| A headless browser on the server renders the canvas as the person (decided 14 November) | Replaced. |
| The person's own browser saves the canvas it draws, filed as their export | **Chosen** (the simpler option). |

### Pricing (27 November 2026, D301)

| Option | Outcome |
|---|---|
| Standard and Business at fixed prices | Replaced: "remove the standard plan altogether". |
| One self-serve plan, priced by the systems, tokens and simulations chosen | **Chosen.** The figures were set so the old prices still hold; the £20 system price has no earlier basis. |

### The marketplace (23 November 2026, D224)

| Option | Outcome |
|---|---|
| A marketplace for connectors, with payouts | Dropped: "it doesn't fit". |
| Connectors stay their organisation's own; in commercial cells, public web API connectors can be shared into the catalogue without naming their author (D406) | **Chosen.** |

### Vulnerability data for SBOM checks (15 November 2026, D119)

| Option | Outcome |
|---|---|
| A hosted vulnerability service | Rejected: SBOMs would leave Silo, and the sovereign tier cannot use Google-hosted services. |
| A local mirror of OSV, updated incrementally, with VEX statements for reachability | **Chosen**: "whichever would be the best result for the user, not whichever is easiest". |

## Libraries

- **@peculiar/x509 2.2.0, not 3.1.0**: version 3 put a second copy of a shared ASN.1 library beside the
  one passkeys use, and both broke at load.
- **@gltf-transform core and extensions, not its functions package**: the functions package pulls in a
  native image library.
