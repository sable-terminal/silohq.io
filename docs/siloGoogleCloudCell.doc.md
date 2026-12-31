# Silo's first Google Cloud cell: infrastructure and its monthly cost (ENG-754, GC3)

For Tommy, to approve the monthly cost before anything is created (GC8, ENG-759), and for the engineers who bring the
cell up. Written 31 December 2026. Nothing has been applied and nothing has been spent.

The infrastructure is Terraform in `deploy/gcp/cell/`. It validates (`terraform validate`, Google provider 7.46.2).
It has not been planned against the project: `terraform plan` needs Google Cloud credentials for silo-507520, and the
application-default sign-in on the development machine has expired (Tommy: `gcloud auth application-default login`).

## 1. What it makes

One shared (commercial) cell, `uk-lon-1`, in London (europe-west2), across three zones.

| Part | What | Why |
|---|---|---|
| Network | A VPC with one subnet (nodes, pods and services ranges), private access to Google's APIs, Cloud NAT through two fixed addresses, flow logs | Customers can allow Silo through their firewalls by address. Every range is `CONNECT_CELL_NETWORKS`, so no connection can reach the cell's own stores. |
| GKE | Regional Standard cluster, private nodes, Workload Identity, Dataplane V2 (enforces GC2's NetworkPolicies), Secrets encrypted with a key of the cell's, Gateway API, Managed Prometheus | Fleet-control already rolls Deployments in a cluster (app/server README, Global tier). |
| Node pools | `general` for Silo's processes; `sandbox` on GKE Sandbox (gVisor) for the sandbox, browser and providers' tools | Untrusted code never shares a kernel with Silo (ENG-620). |
| pg-control | Cloud SQL Postgres 16, Enterprise Plus, regional (synchronous standby), point-in-time recovery for 35 days, encrypted with the cell's key, private address only | Operations doc section 5: zone loss RPO 0 and RTO 2 minutes; 35 days of recovery. Postgres 16 is what every local run uses. |
| Read replica | Enterprise Plus, zonal | `silo_report` reads the replica (`PG_REPORT_URL`, cell.bootstrap.sql). |
| Monthly snapshots | Cloud Scheduler exports pg-control to object-backup on the 1st of each month | Operations doc: monthly snapshots kept 12 months, write-once. |
| Redis | Three Memorystore instances, Standard HA, with AUTH and TLS: sessions, data, state | `REDIS_SESSION_URL`, `REDIS_DATA_URL`, `REDIS_STATE_URL`. None is persisted: each rebuilds (operations doc). |
| Cloud Storage | Buckets for files (versioned), Siloes, map tiles, the Data Silo's tables, and object-backup (versioned, 396-day retention, lockable) | `OBJECT_BUCKET_*`, `DATA_SILO_VAULT_BUCKET`. |
| Cloud KMS | The key-encryption key and the import key on HSM; keys for storage, Cloud SQL, Redis and GKE Secrets; the `silo-warehouse` ring for each organisation's Warehouse key | The credential service never creates keys; it checks they exist at start (infra/kms.infra.ts). |
| Secret Manager | A password for each service's database login (as `bootstrapLocal.script.ts` gives them locally), the Redis addresses, keys Silo generates, and empty secrets for what comes from other companies' accounts (GC6) | Generated values go straight in and are never printed. Each secret is readable only by the processes that use it. |
| Service accounts | One per kind of process, bound to its Kubernetes service account through Workload Identity | Each process holds only its own grants. |
| Edge | A global address, a Google-managed certificate and Cloud Armor (a per-address rate limit, and Google's injection rules in preview) for the gateway; regional addresses for the Silo Agent endpoint and the Data Silo proxy; a DNS zone for the cell with DNSSEC | GC2's Gateway and LoadBalancer Services use them. |
| Artifact Registry | One Docker repository, immutable tags | GC1's images, pushed by the release pipeline (GC4). |

**Not in this module.** The global tier (directory, status, fleet-control: GC4), the Data Silo's engines (GC5),
outside services (GC6) and monitoring (GC7). BigQuery datasets and Warehouse keys are made by Silo at run time.

## 1a. Monitoring and alerts (ENG-758, GC7)

`deploy/gcp/cell/monitoring.tf`, as the operations doc sets them.

- **What is measured.** Each process sends OpenTelemetry to the collector in the cell. The collector (GC2) sends
  metrics to Cloud Monitoring as `workload.googleapis.com/<name>`, and turns spans into a duration metric.
  - `silo.operations`, counted for every request a route answers, with its outcome: ok, refusal or error. A refusal
    (a bound, shedding, an unreachable source) is a correct answer, not a failure.
  - `silo.<gauge>` for each process signal: the same numbers the Fleet agent's release gates read.
- **Objectives**, each over 28 days, with the operations doc's burn-rate alerts (page at 14.4 times over an hour and
  five minutes, or 6 times over six hours and thirty minutes; ticket at once over three days):
  - API availability, the gateway's public routes: 99.9% (99.95% in a dedicated cell);
  - login availability, sign-in and the OIDC and SAML returns: 99.95%;
  - Standard compile latency: 95% under 8 seconds.

  The other latency objectives need two spans joined or source time taken out, which the collector cannot do. Until
  the code reports them as metrics, they are read from traces in the weekly review.
- **Pages:** the audit backlog (oldest event over 5 minutes, or anything dead-lettered), Redis keys without a TTL in
  each store, any redaction match, and credential unwraps over three times this hour's median of the previous four
  weeks. The release-gate page belongs to the global tier, where fleet-control holds the verdicts (GC4).
- **From outside:** an uptime check on the app every minute, which pages when it fails from two places.
- **Logs** are kept 90 days in a bucket in the cell's region, not in Google's global default bucket. Nothing in the
  specification or the operations doc sets the period, so 90 days is a starting point.
- **Paging.** Pages go to the paging tool when its key is set (`pagerduty_integration_key`), otherwise by email to
  `alert_emails`. Which tool, and who is on call at launch, is the company's (operations doc, section 11).

## 2. Monthly cost

Google's list prices for London (europe-west2), read from Google's pricing pages on 31 December 2026 in US dollars,
pay as you go, with no committed-use discount. Google bills a UK account in pounds at its own rates; at about
$1.27 to £1, the totals below are roughly £3,000, £5,400, £23,200 and £33,000.

Read from the price pages: GKE's cluster fee; N2 machines; balanced disks; Cloud SQL Enterprise Plus (HA and zonal
vCPU, memory, SSD, backups); Memorystore Standard; Cloud NAT; forwarding rules and load-balancer data; Cloud Armor
Standard; Cloud KMS; Cloud Storage Standard and Coldline. Estimated, not read: logs and monitoring, internet egress at
$0.12 a GiB, and the small services row.

The node pools scale between a floor and a ceiling, so each size is priced at both.

### Launch

The first organisations: a handful of pilots and self-serve customers.

| Item | At the floor (USD) | At the ceiling (USD) |
|---|---:|---:|
| GKE regional cluster fee | 73 | 73 |
| General nodes: n2-standard-8, 3 (floor) to 9 (ceiling) | 1,096 | 3,288 |
| Sandbox nodes (gVisor): n2-standard-4, 3 to 6 | 548 | 1,096 |
| Node boot disks, 100 GiB balanced each | 72 | 180 |
| pg-control: Enterprise Plus, regional, 4 vCPU, 32 GiB | 886 | 886 |
| pg-control storage: 200 GiB SSD, regional | 82 | 82 |
| pg-control backups, about 200 GiB | 19 | 19 |
| Read replica: 2 vCPU, 16 GiB, zonal | 221 | 221 |
| Read replica storage: 200 GiB SSD | 41 | 41 |
| Memorystore Redis, Standard HA: 2 + 5 + 2 GiB | 496 | 496 |
| Cloud NAT | 22 | 41 |
| Load balancers: one HTTPS, two TCP | 42 | 48 |
| Cloud Armor Standard | 46 | 83 |
| Cloud KMS | 35 | 35 |
| Cloud Storage | 3 | 3 |
| Secret Manager, Artifact Registry, Cloud DNS, Cloud Scheduler | 15 | 15 |
| Logs, monitoring and flow logs (estimate) | 100 | 150 |
| Internet egress (estimate) | 24 | 48 |
| **Total a month** | **3,822** | **6,806** |

### At the cell's limits

2,000 organisations and 50,000 connections (D203). These sizes are extrapolated from the local million-record runs
(ENG-651: Silo's resident memory 1.5 GiB and the cell database 455 MB for 100 systems and a million records), not
measured on a cell. A load test in the dedicated load cell sets them properly before a cell grows this far
(operations doc, section 7).

| Item | At the floor (USD) | At the ceiling (USD) |
|---|---:|---:|
| GKE regional cluster fee | 73 | 73 |
| General nodes: n2-standard-16, 12 to 24 | 8,769 | 17,537 |
| Sandbox nodes (gVisor): n2-standard-8, 6 to 12 | 2,192 | 4,384 |
| Node boot disks | 216 | 432 |
| pg-control: Enterprise Plus, regional, 32 vCPU, 256 GiB | 7,085 | 7,085 |
| pg-control storage: 4,000 GiB SSD, regional | 1,632 | 1,632 |
| pg-control backups, about 4,000 GiB | 384 | 384 |
| Read replica: 16 vCPU, 128 GiB, zonal | 1,771 | 1,771 |
| Read replica storage: 4,000 GiB SSD | 816 | 816 |
| Memorystore Redis, Standard HA: 10 + 50 + 20 GiB | 2,869 | 2,869 |
| Cloud NAT | 161 | 264 |
| Load balancers | 136 | 196 |
| Cloud Armor Standard, 1,000M to 1,500M requests | 758 | 1,133 |
| Cloud KMS, 2,000 Warehouse keys and 300M operations | 1,024 | 1,024 |
| Cloud Storage: 10 TiB of files, 12 TiB of backups | 378 | 378 |
| Secret Manager, Artifact Registry, Cloud DNS, Cloud Scheduler | 15 | 15 |
| Logs, monitoring and flow logs (estimate) | 600 | 900 |
| Internet egress (estimate) | 600 | 960 |
| **Total a month** | **29,478** | **41,854** |

### Not in these figures

- The Data Silo's engines on GKE (GC5, ENG-756), priced with that item.
- The global tier (GC4): directory, status and fleet-control in a project of their own.
- What customers' use spends, which their plans charge for: model tokens (Vertex AI), BigQuery for Warehouses, and
  Data Silo compute and storage.

### Lower prices

- **Committed use:** a one-year commitment takes about 28% off the nodes, 25% off Cloud SQL and 20% off the larger
  Memorystore sizes (the CUD columns of the same pages; the smallest Redis size has none). On the launch floor that is
  about $780 a month. Commit only after a month of real
  use shows the floor.
- **The read replica** could wait until reports need it: about $260 a month at launch. Silo's reports then read the
  primary, which the code allows only if `PG_REPORT_URL` names it.

**Proposed ceiling for approval (GC8):** $4,500 a month for the launch cell while the pools stay near their floor,
with a budget alert at $4,000 and at $6,000.

## 3. Open points, worked around

- **D-61, the durable bus** (decisionsNeeded.md). The module defaults to NATS JetStream in the cluster, which every
  local run and test uses. Pub/Sub would need every topic and subscription created ahead (the code publishes to
  existing topics and reads `<topic>.<consumer>` subscriptions), and nothing lists them yet.
- **D-62, the product's hostname** (decisionsNeeded.md). The module uses `app.uk-lon-1.silohq.io`, with the cell's
  own zone `uk-lon-1.silohq.io` delegated from silohq.io.
- **To check before GC8: `silo_migrate` needs BYPASSRLS** (cell.bootstrap.sql). Cloud SQL gives no superuser; its
  administrator role has CREATEROLE. Whether it may create a role with BYPASSRLS on Postgres 16 must be tried on a
  test instance before the cell is built. If it may not, the migrations must run without BYPASSRLS or the store moves
  to AlloyDB or Postgres in the cluster.
- **pg-capture is not separate yet.** The operations doc names it as its own store, but Capture's tables are in
  pg-control today (`siloes-capture` uses the control pool). The module makes no capture instance; one is added when
  the code splits Capture out.
- **The backup retention lock** stays unlocked (`lock_backup_retention = false`) until GC8, because locking cannot be
  undone.
- **Memorystore's London price** (Standard, $0.09 a GiB-hour for 1–4 GiB) is higher than other regions on the same
  page. It was read with London chosen, but should be checked in the pricing calculator before approval.
