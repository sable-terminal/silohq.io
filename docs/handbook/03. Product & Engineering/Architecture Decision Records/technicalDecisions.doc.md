# Technical decisions

The decisions that shape the platform, in date order. Each was taken by the owner (Tommy Rowe), or
proposed and accepted on his instruction. The full record is longer: the numbered design decisions
(D1 to D406) in `docs/siloDatabaseDesign.doc.md`, later ones (D407 to D440) in the programme
documents, and every change to the specification in `docs/siloSpecAmendments.doc.md`. This page is
the index a new engineer reads first.

Status: **Accepted** unless marked. **Amended** means a later decision changed part of it.

## Foundations (October and November 2026)

| Date | Decision | Status | Recorded |
|---|---|---|---|
| 28 Oct | Silo is a hosted web platform (cells) and the same software runs on customers' own servers, on premises and air-gapped. No desktop app. | Accepted | Spec 6; `agent/README.md` |
| 28 Oct | Start clean: no archived code carried forward; every component built from the specification. | Accepted | Design document |
| 28 Oct | Silo's own authentication on mature, standard libraries. Order: passwords and MFA, then OIDC (Entra, Google), then SAML and SCIM. | Accepted; all three built | Spec 55; `app/server/README.md` |
| 28 Oct | No ORM. One generated model, one generated Zod schema and one hand-owned repo per table. | Accepted | `app/server/src/db/README.md` |
| 28 Oct | The whole cell schema as one initial migration, edited in place until a cell applies it. | Accepted | `app/server/src/db/README.md` |
| 28 Oct | Files in a folder are named `fileName.layer.ext`. | Accepted | Development standards |
| 28 Oct | No date limits: default partitions; scheduled jobs are housekeeping, never preconditions. | Accepted | Design document |
| 29 Oct | One-way layering (utils, config, infra, repos, services, middleware, controllers, routes), enforced by a test. | Accepted | `tests/architecture/layers.test.ts` |
| 29 Oct | Keys: Cloud KMS in commercial cells, a UK HSM in the sovereign cell, the customer's HSM on premises; Vault for development only. | Accepted; Luna profile built (D90, D206), not proven on hardware | Spec 61; operations, section 9 |
| 1 Nov | No SQL outside models and repos; customer SQL only generated, through the SQL builder. | Accepted | `tests/architecture/sql.test.ts` |
| 1 Nov | Protocols are code; connections are data. No code names a provider. | Accepted | `tests/architecture/providers.test.ts` |
| 1 Nov | The service catalogue: 61 Node services plus the Silo Agent; protocol engines are modules of connect-runtime and the agent. | Accepted | `docs/siloServiceCatalogue.doc.md` |
| 9 Nov | Commercial cells on Google Cloud europe-west. The sovereign cell stays off US-owned clouds. Enterprise may connect privately, VPC to VPC (D44). | Accepted | Amendments, 10.x |
| 11 Nov | A Bayesian layer: opt-in per organisation for priors, probabilistic matching and finding probabilities; always on for confidence bands, canary bounds, tuning and intervals (D71 to D75). | Amended 2 Dec (links) | Design document |
| 14 Nov | Open decisions settled: self-serve sign-up, SAML certificate from the deployment, SCIM group mapping, providers (MapLibre with self-hosted tiles, push), lens sharing, declassifiers (D76 to D90). | Accepted | Design document |
| 15 Nov | Description embeddings narrow what compile is offered (D103). A source is subscribable only once it passes change-stream conformance (D104). SBOMs checked against a local OSV mirror with VEX (D119). | Accepted | Design document |
| 16 Nov | The Silo Agent is written in Go, in `agent/` (settles spec 10.1). | Accepted | `agent/README.md` |
| 17 Nov | Backend before frontend: no web client work until every backend gap is closed. | Completed | Coverage document |
| 23 Nov | The marketplace is dropped (D224). The eight Foundry-gap features are built (D229 to D242). | Accepted | Amendments |
| 24 Nov | The web client is rebuilt from scratch against the design (U1 to U17), a static export served by the gateway (D138). | Completed | `docs/siloWebClient.doc.md` |

## Capability and depth (late November and December 2026)

| Date | Decision | Status | Recorded |
|---|---|---|---|
| 27 Nov | Enterprise is sales-led; a fixed paid pilot (D298, D299); one self-serve plan priced by systems, tokens and simulations (D301). | Accepted; figures untested with customers | Amendments 71 to 73 |
| 27 Nov | Approval by value (D303); standing approvals for Crons (D304); name matching by a layered, explainable Fellegi-Sunter model (D307). | Accepted | Amendments 44, 40, 38 |
| 28 Nov | General building blocks composed by the AI FDE, never per-scenario features. | Accepted | `docs/siloCapabilityProgramme.doc.md` |
| 28 Nov | Sandboxed code: TypeScript and Python compiled to WebAssembly, no network, deterministic, bounded (D323). Reverses the specification's CEL-only rule. | Accepted | Capability programme |
| 28 Nov | Screen scraping approved as the worst-case connector; storage copies may live on site or in the customer's VPC. | Accepted | Capability programme |
| 30 Nov | The connector builder's model writes the whole manifest, every expression compiled and checked (D364). Reverses "the model never writes an expression". | Accepted | Amendments |
| 30 Nov | Customers register their own OAuth apps, except for catalogue connectors ("we are not a directory"). | Accepted | Amendments |
| 30 Nov | The author of an ontology change may approve it; a super admin can require a second person per system (D375). | Accepted | Amendments 25.4 |
| 1 Dec | Silo's AI may read record text for a question, on by default per connection, switchable by a super admin (D381). | Accepted | Amendments 62.5 |
| 1 Dec | Claude as a model provider, through Anthropic's API for local testing and through Vertex AI in cells (D387). | Accepted; UK region deferred | Amendments 7.8 |
| 2 Dec | Links are always looked for in the values; confident ones applied, marked inferred and undoable (D408). | Accepted | Depth programme |
| 17 Dec | C.H.A.O.S: links are proposed, then proven against their source records before use; confident ones are no longer fact on their score (D441, amends D408 and invariant 4). | Accepted | `docs/siloChaos.doc.md`, ENG-636 |
| 3 Dec | Ask makes editable things (tables, charts, documents, apps, replays); the AI never types a figure (D418 to D422). | Accepted | `docs/siloAskMakesProgramme.doc.md` |
| 4 Dec | Slow work runs as background jobs, through one mechanism. | Accepted | `docs/siloBackgroundWork.doc.md` |
| 4 Dec | Each person's own model, as an overlay on the organisation's; learning from use on by default; admins can read it, audited and disclosed. | Accepted | `docs/siloPersonalModel.doc.md` |
| 8 Dec | Apps drafted by AI and changed by asking, custom pieces in a sandbox; skills that do a person's job, tested before trusted (J1 to J7). | Accepted | `docs/siloAppBuilder.doc.md`, `docs/siloWorkProgramme.doc.md` |
| 10 Dec | Sign-in: every way a provider offers, chosen by the person (D430); rejected sign-ins repaired from the provider's own error (D431); a disposable setup environment, never on air-gapped installs (D432); "Set it up for me" (D433). | Accepted | Amendments |
| 10 Dec | What Silo cannot do alone is flagged, done last, and asked about. | Accepted | Roadmap principles |
| 11 Dec | A connection can be set up without a scope the provider withholds (D434). | Accepted | Amendments |
| 12 Dec | Guides and setup held the same for every connector (D435). Migration checks, bulk writes and bulk loads (D436 to D438). The AI writes a connector's bulk interface (D439) and its create, change and remove, with write scopes asked only by a connection allowed to write (D440). | Accepted | `docs/siloMigrationProgramme.doc.md` |
| 12 Dec | Deferred until deployment: the GPU test of an open model, and the UK cell's Claude region. | Deferred | Release management |
