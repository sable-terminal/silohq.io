# Roadmap principles

How the order of work is decided. Each principle below is a decision the owner has taken, with its
date, not a general rule borrowed from elsewhere.

## The principles

1. **The owner sets direction; work lands as numbered decisions.** Every piece of work has a
   D-number, a design entry and a place in an approved order. Programmes are written down before
   they start (`docs/silo*Programme.doc.md`), and their order is agreed.

2. **Foundations before features.** Utilities, configuration and infrastructure came before
   services (October 2026); the backend was completed before the web client resumed
   (17 November 2026); background jobs came before the personal model (4 December 2026).

3. **General building blocks, never per-scenario features** (28 November 2026). A scenario a buyer
   describes is broken into recurring patterns (reach, netting, capacity over time, eligibility
   with expiry, rank and choose, optimise a plan, propose and approve and undo, watch and
   trigger). Silo builds the pattern; the AI FDE composes it.

4. **A new system never needs a release** (1 and 30 November 2026). When a real system cannot be
   connected, the gap is fixed in the engine or the manifest language, and the connector builder
   is left to write the connector from the system's own documentation.

5. **Match Foundry, then go deeper** (1 and 2 December 2026). "I don't want to be closer to
   Palantir, I want to match Palantir", then "it needs to go further and deeper". The
   comparison is `docs/siloPalantirParity.doc.md`.

6. **Measure against a benchmark nobody tuned for** (D407). Two invented companies with real
   messiness are asked the same questions after each change. Their names, codes and question
   wording never appear in a prompt, instruction or fixture.

7. **Prove on the real thing before claiming it.** Real providers' documentation is walked on a
   test Silo; a real HSM, a real customer ingress and real systems (D403) are tested before go-live.
   Claims stay exact for defence buyers.

8. **The best result for the user, not the easiest** (15 November 2026). When choosing between an
   easy way and the best one, choose the best and say why it is best.

9. **What Silo cannot do alone is flagged, done last, and asked about** (10 December 2026). No
   workaround that bypasses someone's controls, and nothing unattended that should have a person.

10. **Deployment-only work waits for deployment** (12 December 2026). For example, the GPU test of an
    open model, and the UK cell's Claude region.

## Where the work stands (12 December 2026)

Done, in order:

- every service in the catalogue (61, plus the Go Silo Agent), the server gaps, the agent,
  industrial transports and Fleet;
- the eight Foundry-gap features (D229 to D242);
- the web client, rebuilt (U1 to U17) and made production-ready (production UI stages 1 to 4);
- the capability programme (D303 onwards), write-everything (D347 to D361), connections that
  connect themselves (D362 to D367);
- depth (D377 onwards), parity (D383 to D398), the best data app (D399 to D406), the depth
  programme (D407 to D417);
- Ask makes things (D418 to D422), the deeper ontology (D423 to D427), the personal model and
  background jobs (4 to 6 December);
- the AI app builder, the work programme (J1 to J7) and workspaces (WS1 to WS6);
- connecting several systems at once and sign-in (D428 to D435);
- the merger programme: migration checks, bulk writes, bulk loads, and Silo's AI writing a
  connector's writes (D436 to D440).

Next, needing the company:

- proving Silo on real systems (D403): real accounts, a hosted cell with a warehouse, a writable
  sandbox;
- HubSpot test projects and a token walk;
- the deployment work in Release management (first cell, CI, certification);
- the operations owned outside the code: rotas, paging, status pages, backups, HSM commissioning,
  VAT, auditors and counsel.

Not yet built in the migration area: undoing what a load created, loading only what a check found
missing, and matching records across systems as they load.

## How the roadmap is kept

- Programme documents carry each programme's order and status.
- Jira is being set up (12 December 2026); each D-number or programme item becomes an issue that
  links back to its design entry.
- A finished D-number is recorded in its programme document, the coverage document where it
  touches a chapter, and the amendments where it changes the specification.
