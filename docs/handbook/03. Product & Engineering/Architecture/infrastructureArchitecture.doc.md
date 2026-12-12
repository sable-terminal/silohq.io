# Infrastructure architecture

## Cells

A cell is an isolated deployment of the whole platform in one jurisdiction (master specification,
chapter 6).

| Cell | Where | Residency | Status |
|---|---|---|---|
| uk-lon-1 | London, Google Cloud europe-west2 | UK | Designed; not yet deployed |
| eu-fra-1 | Frankfurt, Google Cloud europe-west3 | EU | Designed; not yet deployed |
| us-va-1 | Northern Virginia, Google Cloud us-east4 | US | In the specification |
| uk-sov-1 | A UK sovereign provider | UK only | The provider is an open decision; until it is chosen, sovereign means on-premises variants |
| ded-&lt;name&gt; | Any commercial region, a customer's cloud account, or premises | As contracted | Enterprise only |

**Cells are sealed.** No service calls a service in another cell; no store or bus is shared; every
cell has its own key hierarchy, OAuth callback address, webhook host, agent endpoint and backups.
Each cell spans three zones of its region and holds about 2,000 organisations and 50,000 connections
(placement limits; other sizing figures are untested until load tests report).

Each cell's endpoints: `app.<cell>.silohq.io`, `oauth.<cell>.silohq.io/callback`,
`hooks.<cell>.silohq.io`, `agent.<cell>.silohq.io:443`.

## The global tier

Outside every cell, holding no customer data: the **directory** (login routing by a keyed hash of the
email address, and organisation slugs), **fleet-control** (releases) and **status**. Every flow between
it and a cell is listed in the specification (6.2) so the claim can be checked.

## Sovereignty

Decided 9 November 2026: the sovereign cell stays off US-owned clouds. No US-owned provider for
compute, storage, keys or models; a UK HSM; a self-hosted model; UK-resident cleared staff on its own
rota. The sovereign build refuses Cloud KMS, Pub/Sub, GCS, BigQuery, Vertex AI and an out-of-cell
collector at start-up. Cloud-specific dependencies sit behind adapters that this build compiles out.

## Running on the customer's own servers

The same software runs self-managed, on premises and air-gapped (decided 28 October 2026). For
these installs:

- Silo sits behind the customer's existing ingress on 443, routed by server name: the agent's
  hostname passes through untouched (mutual TLS ends at Silo); the web hostname is terminated and
  re-encrypted with the client address forwarded (D285; proved by test, not yet tried on a real F5,
  HAProxy or NGINX).
- Releases arrive as signed air-gapped bundles (see Release management).
- Keys come from the customer's own HSM over PKCS#11.
- Models are self-hosted, through an OpenAI-compatible endpoint.

## Stores and buses

| Component | Commercial | Sovereign and self-managed | Locally |
|---|---|---|---|
| Control plane | PostgreSQL with pgvector, PgBouncer in transaction mode | The same | Docker |
| Data and state planes | Redis, by role, never persisted (an instance that persists is refused) | The same | Docker |
| bus-live | NATS core | NATS core | Docker |
| bus-durable | Pub/Sub | NATS JetStream | Pub/Sub emulator, JetStream |
| Object storage | GCS | S3-compatible | fake-gcs-server, SeaweedFS |
| Siloes warehouse | BigQuery, a project per organisation, customer-managed keys | Compiled out by default | A stand-in kept on disk for `npm run try` |
| Keys | Cloud KMS (Cloud HSM) | Thales Luna over PKCS#11 (`PKCS11_PROFILE=luna`), or the customer's HSM | Vault in development mode |

**Keys.** Secrets are sealed with envelope encryption (spec 61). Only the credential service opens,
seals or re-wraps a secret. It refuses to start if a key is missing, and never creates a key: keys come
from infrastructure code only. The Luna profile is built and tested against a simulated Luna; it has
not run on real hardware. `docs/siloOperations.doc.md`, section 9, is the commissioning procedure.

## Network

- **Outbound from a cell** goes through its egress, which reaches only what a connection needs.
- **Into customer networks**: the Silo Agent opens every connection outbound; no inbound firewall rule.
- **Private links**: an Enterprise organisation's VPC joined to its cell; its private ranges are
  reachable only for that organisation's connections, and never overlap another organisation's.
- **Disposable setup environments** (D432): a fresh container per request for a provider's
  command-line tool, egress only to that provider and its package registry, deleted afterwards. Never
  on air-gapped installs.

## Reliability and operations

`docs/siloOperations.doc.md` is the operations handbook. In short:

- **Service level objectives** (targets until a cell has run a month): API availability 99.9% monthly
  in commercial cells (99.95% where contracted); login 99.95%; live deltas p99 under 2 seconds;
  standard compile p95 under 8 seconds; Action execution p95 under 30 seconds from approval to receipt,
  excluding source time. Burn-rate alerts page on-call.
- **What pages**: SLO burn, a failed release gate, the audit backlog, Redis keys without a TTL, any
  redaction match (treated as a security incident), and credential unwrap anomalies.
- **Backups and restores**, with a restore manifest, a check and a replay of purges before the gateway
  reopens; recovery exercises.
- **Load shedding and quotas**: each process refuses the lowest class of work first as it nears its
  limit; per-organisation request and change-event bounds.
- **Staff access** to a tenant is approved, time-limited, and every request is an audit event the
  customer can read.

## What exists today (12 December 2026)

- All of the above is built in code and tested in the test suites. **No production cell is
  deployed yet.**
- Deferred until deployment: the GPU test of an open model, and the UK cell's Claude region.
- The company's own: paging tool and rotas, monitoring SLOs and alerts, status pages, backup jobs and
  recovery exercises, the load cell, the vetting programme, the HSM, and VAT
  (`docs/siloOperations.doc.md`, section 11).
- **The marketing website** runs separately: Google Cloud project `silo-507520`, London, Cloud Run
  services `silo-website` and `silo-website-api` behind the load balancer `silo-lb`, enquiries in the
  Cloud SQL instance `silo-pg` (`website/README.md`).
