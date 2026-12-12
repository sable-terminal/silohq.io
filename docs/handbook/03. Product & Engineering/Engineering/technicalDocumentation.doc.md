# Technical documentation

Which document holds what, who owns it, and when to update it.

## The documents

### Specification and design

| Document | Holds | Update when |
|---|---|---|
| `docs/siloMasterSpecification.doc.pdf` | The master specification (28 October 2026): every system's purpose, binding rules, data model, permissions, audit events and open decisions | Only the owner edits it, from the amendments |
| `docs/siloSpecAmendments.doc.md` | Every change to the specification decided since, with wording to paste in | A decision changes a rule, a price, an event or a section |
| `docs/siloDatabaseDesign.doc.md` | The schema, table by table, and the numbered design decisions (D1 to D406 so far; later ones are in the programme documents) | A table, column, constraint or design decision changes |
| `docs/siloDataModel.doc.html` | An older rendered view of the data model | Not maintained; use the design document |
| `docs/siloServiceCatalogue.doc.md` | The services and what each does | A service is added or its job changes |
| `docs/siloSpecCoverage.doc.md` | What is built against each chapter, and what is beyond the specification | A chapter's build status changes |

### Programmes

Each programme's requirements in the owner's words, its order and its status:

| Document | Programme |
|---|---|
| `docs/siloCapabilityProgramme.doc.md` | "Fix all the gaps" (D303 onwards), connections that connect themselves |
| `docs/siloPalantirParity.doc.md` | Line-by-line Foundry parity, and the best data app programme |
| `docs/siloDepthProgramme.doc.md` | Depth: the benchmark, understanding, the scan, finding to fix |
| `docs/siloAskMakesProgramme.doc.md` | Ask makes things |
| `docs/siloOntologyDepthProgramme.doc.md` | Deeper ontology: metrics, link properties, MCP and SDK, history |
| `docs/siloPersonalModel.doc.md` | Each person's own model |
| `docs/siloBackgroundWork.doc.md` | Background jobs |
| `docs/siloAppBuilder.doc.md` | The AI app builder |
| `docs/siloWorkProgramme.doc.md` | Silo does the work: skills |
| `docs/siloWorkspaceProgramme.doc.md` | Workspaces |
| `docs/siloMigrationProgramme.doc.md` | Migrations between systems |
| `docs/siloWebClient.doc.md`, `docs/siloProductionUi.doc.md`, `docs/siloUiWalkthrough.doc.md` | The web client, its production stages, and the admin walkthrough |

### Operating and assuring

| Document | Holds |
|---|---|
| `docs/siloOperations.doc.md` | SLOs, paging, incidents, runbooks, backups, recovery, capacity, staff access, HSM commissioning, running behind a customer's ingress, and what the company owns outside the code |
| `docs/siloCertificationReadiness.doc.md` | For each certification target, what the platform already gives an auditor and what remains |
| `docs/siloDisclosureReview.doc.md` | Every storage disclosure the product shows, word for word, for legal review before the first Silo is enabled |
| `docs/siloWarehouseHandover.doc.md` | For a customer's administrator taking their Silo Warehouse into their own Google Cloud organisation |
| `docs/siloWebsite.doc.md` | The website's positioning and claims, and what the founders must confirm |

### In the code

| Document | Holds |
|---|---|
| `app/server/README.md` | Layers, the service shell, each service area, running locally, choices the specification left open |
| `app/server/src/db/README.md` | The database: migrations, models, schemas, repos, rules |
| `agent/README.md` | Building and running the Silo Agent |
| `website/README.md` | The website, and its hosting |
| `app/web/src/help/` | The help centre that ships with the client (works on air-gapped cells) |
| `docs/handbook/` | This handbook |

## Conventions

- **Names**: documents in `docs/` are `fileName.doc.md`, like every file in a folder.
- **D-numbers**: one per decision or feature, in order, never reused. Each has an entry where its
  design lives, and its commit is named for it.
- **The owner's words are quoted**, with the date, wherever a decision comes from him.
- **Status words**: built; built, not proven on the real thing; not built. Targets are labelled
  targets; anything unmeasured is labelled untested.
- **Claims are exact.** A document never says more than was tested. Defence buyers check.
- **Plain English**, British spelling. Short sentences; one idea each. Name the thing, not a pronoun
  for it.
- **Cite sources**: the specification section, the D-number, the file.
- **Never include a secret, a password or a customer's record value** in any document.

## When something changes

1. Write the decision where its design lives (design document or programme document), with its
   D-number.
2. If it changes the specification, add its wording to the amendments.
3. If it changes a chapter's build status, update the coverage document.
4. If it changes how something here is described, update this handbook.
5. If people need to know how to use it, update the help centre.

## Ownership

The owner (Tommy Rowe) owns the specification and decides what it says. Engineers keep the design
document, the programme documents, the coverage document, the READMEs and this handbook current as part
of each change, in the same commit as the code where they can.
