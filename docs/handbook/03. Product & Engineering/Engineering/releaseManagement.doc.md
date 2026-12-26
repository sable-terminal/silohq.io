# Release management

## Fleet: how software reaches a cell

Fleet is the only path by which software, configuration and schema changes reach a cell, an agent or an
air-gapped install. Every change is signed, staged in waves, gated on health, and reversible (master
specification, chapter 11). Fleet is **built** (D119 to D122, D131, D196 to D202) and tested in the
suites. **It has not yet run a production release, because no production cell exists.**

### A release

An immutable, signed set: images by digest, the cell template version, configuration, migrations,
flags, model routing, agent binaries, and an SBOM per image and binary. A cell refuses any artefact
whose signature fails. SBOMs are checked for vulnerabilities against a local mirror of OSV (no SBOM
leaves Silo), with VEX statements for reachability; a critical, reachable vulnerability blocks stable
(D119).

### Channels

| Channel | Receives | Cadence |
|---|---|---|
| dev | Every merge, internal cells only | Continuous |
| canary | Releases passing internal test cells | Daily |
| stable | Releases passing 48 hours of canary | Weekly |
| sovereign | Builds after 14 days in stable and the sovereign review | Monthly or per change window |
| agent-stable, agent-sovereign | Agent binaries | As above |

### Waves for stable

Internal test cells with synthetic tenants (4 hours); the canary cell with Silo's own organisation and
opted-in design partners (48 hours); then each commercial cell (24 hours each); then dedicated cells in
each customer's order and window. Within a cell, services roll one at a time, one zone first. A security
fix may skip the canary soak on the security officer's approval.

### Health gates

Error rate, latency against the SLO targets, refusal rate against the previous release, crash loops,
the audit outbox backlog, and synthetic question, subscription, Action and revert tests run through the
public API in the cell's synthetic organisation. **A failing or missing signal stops the rollout and
takes the cell back automatically.**

### Schema changes

- Migrations run as a job under the migration role, the only role with DDL; application pods never hold
  its credentials.
- **Expand and contract**: an expand step works with the previous and next release; a contract step
  ships only in a later release. So every release can roll back without a schema change.
- Large rewrites run as background backfills. Migrations never read tenant values.

### Agents and air-gapped installs

- Agents update in waves (Silo's own, then 5%, 25%, all), 24 hours apart, gated on heartbeat and error
  rate. Customers can pin a version.
- An air-gapped bundle is one archive of everything since the last supported release, with SBOMs and a
  manifest of hashes signed by Silo's release key (and countersigned by the sovereign key for sovereign
  customers). The install's own Fleet checks both signatures and every hash before loading anything,
  loaded by two people; any mismatch refuses the whole bundle (D201).
- Sovereign, on-premises and dedicated customers set change windows and freezes; in a freeze only a
  security fix their named change authority approves is applied (D120, D121).

### Who may do what

| Permission | Covers | Held by |
|---|---|---|
| `fleet.release.promote` | Promote between channels | Release engineers, two people |
| `fleet.release.expedite` | Skip the canary soak for a security fix | The security officer |
| `fleet.rollout.halt` | Halt or roll back | On-call, the incident commander |
| `fleet.sovereign.countersign` | Countersign sovereign releases | Sovereign cleared release engineers |
| `org.change_window.manage` | Set windows and freezes | The customer's super admin |

## Today (12 December 2026)

- `main` is the release line. Packages are versioned `0.0.0`; nothing is tagged.
- Each D-number is its own commit; the design document, programme documents and the amendments are the
  release notes.
- The marketing website is the only thing deployed (Cloud Run; steps in `website/README.md`).
- Decided to wait until deployment: the GPU test of an open model, and the UK cell's Claude region.

## Before the first release

| Step | Why |
|---|---|
| Continuous integration on `main`: the quick suites on every push (D-60, built 25 December 2026, `.github/workflows/ci.yml`); still to add, the long suites on a schedule and the Cloud KMS test against its throwaway project | The long suites run only by hand |
| Build the first cell from the cell template, through Fleet | Cells are never built by hand |
| Freeze `0001Initial.migration.sql` once the first cell applies it; later changes as `0002…` | Until then it is edited in place |
| Fleet's signing key in an HSM, and the release public keys built into the agent | A build without release keys takes no updates |
| Decide the UK cell's model routes (Claude in the EU, Gemini in London, or the EU cell) | The UK cell refuses routes outside the UK |
| Status pages, paging, rotas, monitoring SLOs and backup jobs | `docs/siloOperations.doc.md`, section 11 |
| VAT on subscriptions, contracts and usage invoices; a sales contact | Open company decisions |
| Prove the HSM on real hardware where a customer needs it | Built, tested only against a simulated Luna |
| Release notes from the D-list since the previous release | Customers on dedicated cells are told in advance with the SBOM difference |
