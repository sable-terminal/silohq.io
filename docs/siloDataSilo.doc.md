# Data Silo: Silo's own warehouse (technical design)

Status: discovery, 20 December 2026 (ENG-666, ENG-667, ENG-668). Nothing here is built or tested yet;
each Doris fact below is from its own release records and 4.x documentation as read on that day, not
from a running instance.

**Names.** *Data Silo* is the customer-facing name. A customer can use a *Silo-managed Data Silo* or a
*customer-hosted Data Silo*, and Silo still connects to warehouses they already use. Quotes and contracts
say *Data Silo — Managed Capacity* (the recurring storage and compute package) and *Data Silo —
Customer-Hosted Deployment* (installation and support). Apache Doris is named only in technical
documents like this one, never in the product or in sales material.

**Programme.** Confluence "Silo Warehouse — Native Data Warehouse Specification" (15 December 2026,
WH-01 to WH-10) governs. Its open choices were settled by Tommy on 20 December 2026:

- Engine: **Apache Doris**. StarRocks and ClickHouse are not evaluated.
- It must be **as functional as Snowflake**. This is tracked row by row in the parity matrix below.
  Parity is claimed only when every row has a passing test on a real Doris instance.
- **Billed apart from the rest of Silo**: Data Silo — Managed Capacity covers storage and compute.
- It is wanted **before launch**. The Confluence page (15 December) still calls it a post-launch
  workstream, so the page needs updating.

**Where an organisation keeps warehouse data is its own choice** (Tommy, 20 December 2026). Any
warehousing is optional, and the options sit side by side:
- none: Silo reads in place, as it does by default;
- a **Data Silo**, managed by Silo or hosted by the customer;
- a **Silo-managed warehouse on BigQuery**, kept as a permanent option, not a stage on the way to Doris;
- **their own warehouse**: connected to read from (D349), or used to keep Silo's Warehouse tables in
  (D326).

So the backend is chosen per organisation, not set for the whole cell. Today
`siloes.warehouse_projects` infers it: a Google Cloud project means BigQuery, and none means the
organisation's own store. A Data Silo needs that choice recorded explicitly, for example as a `kept_in`
column with the values BigQuery, Data Silo and own store. The sovereign build offers the Data Silo and
the organisation's own store, never BigQuery (spec 6.5).

**Price:** a blanket price per TB (Tommy, 20 December 2026). This replaces spec 74.1's provider cost
plus 10%, which is written as binding ("never a blended rate"), so 74.1, 74.2 and 74.5 need amending
before billing changes. Still to settle: which storage the price covers, whether compute is inside it,
and the figure (section 7).

## 1. What exists today

- **One store interface.** Every Warehouse service reads and writes its tables through `WarehouseStore`
  (`app/server/src/services/warehouse-schema/store.service.ts`): about twenty typed operations, such as
  create and alter tables, merge current rows, insert history, read current rows, as-of reads, changes
  between instants, aggregates, the Action ledger and purge.
  - It already has two backends: Silo's BigQuery, and the organisation's own database (D326), reached
    through connect-runtime's SQL engine and the Silo Agent.
  - A Data Silo becomes a **third backend**. The services above it do not change.
- **What is shaped around Google, beyond the store.** The BigQuery adapter (`app/server/src/infra/bigquery.infra.ts`,
  25 importing files across 11 services) also owns:
  - provisioning: a Google Cloud project per organisation, a Cloud KMS key and a dataset (warehouse-provisioner);
  - dataset-level grants for a customer's own access (warehouse-access);
  - the hand-over: moving the project under the customer's organisation (69.17);
  - metering: job statistics and dataset storage (bigquery-metering);
  - batch loads from object storage (import-loader);
  - the Object Index (index-builder) and Import Silo tables (siloes-import).

  Each of these gets the same treatment as the store: one typed backend contract, with BigQuery and Data
  Silo behind it, chosen by configuration and capability (spec 4). No provider branches go into product
  code.
- **Customers' own warehouses are separate.** BigQuery, Snowflake and Databricks *connections* (D349) are
  connect-runtime protocols and stay as they are (WH-01).
- **Billing already keeps storage apart.** Each Silo store's storage is its own invoice line, at provider
  cost plus 10% with included storage (spec 74.1, 74.2; `billing/siloCharges.service.ts`). Managed
  Capacity adds compute to that package; how it is priced is open (section 7).
- **No MySQL-protocol client in the cell yet.** Customers' MySQL databases are reached by the Silo Agent
  (Go), so the cell server has no MySQL client. Doris speaks the MySQL protocol, so the cell needs one
  (`mysql2`, under the standing library approval of 27 November 2026), plus Stream Load over HTTP for
  bulk loads. Arrow Flight SQL for large reads is optional and comes later.

## 2. Apache Doris, as checked on 20 December 2026

- **Licence and releases.**
  - Apache-2.0, an Apache Software Foundation project.
  - Latest release 4.2.0 (14 December 2026). The previous line, 4.1, is at 4.1.5 (15 October 2026).
- **Images.** `apache/doris` publishes `fe-`, `be-` and `ms-` images for both amd64 and arm64. For 4.2.0
  they are 1.6 GB, 3.1 GB and 0.7 GB compressed. There are all-in-one images for 4.1.x.
- **Binaries.**
  - x64, x64-noavx2 and arm64 builds, served from Alibaba Cloud object storage with ASF signatures and
    SHA-512 sums. The source tarball is on dist.apache.org.
  - The customer-hosted and defence builds mirror signed artefacts or build from the signed source.
    Nothing is fetched at install time (WH-09).
- **Version.** Build against the 4.2 line, which adds Python UDFs and lets VARIANT values take part in
  joins, grouping and windows; both matter for parity. Pin a patch release before the pilot.
- **Two modes.**
  - **Colocated** (frontend + backend nodes, local disks): for small customer-hosted deployments and for
    development.
  - **Storage-compute separated**: frontends; a meta service on **FoundationDB**, which is a new
    operational dependency; compute groups; data in object storage through storage vaults, with local
    file caches.
- **What it does not document**, which matters below:
  - automatic suspend and resume of compute;
  - time travel or cloning on its own tables (only on lake tables);
  - stored procedures;
  - QUALIFY and PIVOT;
  - built-in column masking (row policies are built in, masks only through Apache Ranger);
  - encryption at rest beyond the object store's own;
  - data sharing between accounts.
  - Its row-level change stream ("Table Stream") is documented as *Coming Soon (Preview)*.

## 3. Proposed architecture

- **Tenancy.**
  - Each organisation gets its own Doris database(s), its own roles, and its own storage vault on its
    own bucket. The bucket's default encryption uses that organisation's key, replacing today's per-project
    Cloud KMS key.
  - Compute is either a shared compute group with a workload group per organisation, or a dedicated
    compute group; dedicated groups are the Snowflake "virtual warehouse".
  - Shared versus dedicated is the spec's open topology decision. It needs the isolation tests (WH-08)
    before any shared commercial cluster.
- **Table format: to be decided by measurement.**
  - *Doris internal tables*: fastest, with indexes, high concurrency, materialised views and MERGE on
    Unique Key tables. No time travel and no clone.
  - *Iceberg tables written by Doris*: time travel, branches and tags (a clone that shares data files),
    MERGE/UPDATE/DELETE, schema evolution and an open format for export and hand-over (WH-07). A JDBC
    Iceberg catalog can sit on the cell's existing Postgres, so it adds no service.
  - The likely answer is Iceberg as the record for customer tables, with internal tables and async
    materialised views as acceleration. That is a hypothesis for ENG-669 to measure, not a decision.
- **Purge must mean the bytes are gone.**
  - On Iceberg: delete the rows, rewrite the data files, expire snapshots and remove orphan files.
  - On internal tables: delete, then compaction.
  - How long each takes to remove the bytes physically is measured, and purge receipts say exactly that
    (spec 70).
- **Compute lifecycle** (spec 5): requested → provisioning → ready → draining → suspended → resuming →
  ready, plus failed and retiring.
  - Silo builds this itself, because Doris does not document suspend and resume. It keeps desired and
    observed state and wakes compute on a query, a load, scheduled work or maintenance. It coalesces wake
    requests and drains before suspending.
  - Scale-to-zero is a target to prove.
- **Policy.**
  - Every query Silo compiles already applies markings and row and column policy before it reaches a
    store.
  - Direct SQL access for a customer's own tools (WH-06) needs the same policy enforced at the engine:
    row policies natively; column masks through Ranger or through per-role views. Until that is tested,
    direct SQL access stays off.
- **AI functions in SQL.** Doris's own LLM and embedding functions call models directly. They stay off,
  so every model call goes through Silo's model gateway, its policy and its metering.

## 4. Snowflake parity matrix (first draft)

Each row's *Doris 4.x* column states what Doris's documentation says. *Silo's part* is what Silo builds
for the row. No row is tested yet.

| # | Snowflake capability | Doris 4.x | Silo's part | Tested |
|---|---|---|---|---|
| 1 | Separate storage and compute; virtual warehouses | Compute groups in the separated mode | Provision compute groups per organisation and size | no |
| 2 | Auto-suspend and resume; multi-cluster scaling | Not documented | The compute lifecycle above | no |
| 3 | Workload isolation; resource monitors | Workload groups and workload policies (limits) | Budgets, alerts and spend caps in metering and billing | no |
| 4 | Joins, windows, CTEs (recursive), MERGE, transactions | Documented, including recursive CTEs, MERGE on Unique Key and Iceberg tables, BEGIN/COMMIT/ROLLBACK | — | no |
| 5 | QUALIFY, PIVOT/UNPIVOT | Not found | The SQL builder rewrites them (window subquery; conditional aggregation) or says they are unsupported | no |
| 6 | VARIANT, ARRAY, OBJECT, FLATTEN | VARIANT, ARRAY, MAP, STRUCT, JSON; table functions (explode, json_each); 4.2 joins and windows on VARIANT | — | no |
| 7 | Time travel | Lake tables only (FOR VERSION/TIME AS OF) | Customer tables as Iceberg, if measurement confirms | no |
| 8 | Zero-copy clone | Iceberg branches and tags | Clone exposed as a branch or tag | no |
| 9 | Fail-safe | None | Backups (BACKUP SNAPSHOT to a repository), retained and disclosed | no |
| 10 | Streams (table change data) | Table Stream in preview only | Silo records the changes it writes (it already keeps history and change ledgers); Doris streams once GA | no |
| 11 | Tasks | CREATE JOB scheduler | Or Silo's schedules, for governance | no |
| 12 | Materialised views; dynamic tables | Async MVs with transparent rewrite and partition-incremental refresh; sync MVs | — | no |
| 13 | Stages, COPY INTO, Snowpipe | Stream Load, S3 and broker loads, S3 table function, Routine Load (Kafka), group commit | Import and the loaders feed it; a load screen for customers | no |
| 14 | External and Iceberg tables | Catalogs: Iceberg (REST, HMS, Glue, S3 Tables, JDBC, DLF, Hadoop), Hive, Paimon, Hudi (read), JDBC, Lance | — | no |
| 15 | UDFs, UDTFs, stored procedures | Java UDF/UDAF/UDTF; Python UDF (4.2); no stored procedures | Procedures as Silo pipelines and Actions | no |
| 16 | Row access policies | CREATE ROW POLICY | Silo's policy compiled into its queries; engine policies for direct SQL | no |
| 17 | Masking policies | Masking functions; column masks only through Ranger | Masks in Silo's queries; Ranger or views for direct SQL | no |
| 18 | Roles, SSO | Users, roles, privileges; LDAP; pluggable authentication | Silo identities mapped to Doris roles | no |
| 19 | Customer-managed keys | Object store encryption only | A storage vault and bucket key per organisation | no |
| 20 | Data sharing | None | Sharing between organisations (grants on views; Iceberg read access) | no |
| 21 | Replication and failover | Cross-cluster replication | Recovery design and exercises | no |
| 22 | Query history and profile | `__internal_schema.audit_log`; query profile | Shown in Silo, alongside Silo's own audit | no |
| 23 | Drivers, SQL API | MySQL protocol (JDBC, ODBC, any MySQL driver), Arrow Flight SQL, HTTP | Direct access only under Silo's policy (WH-06) | no |
| 24 | Search optimisation, clustering | Inverted, bloom filter and n-gram indexes; partitions, buckets, cluster keys | — | no |
| 25 | Geospatial | ST_ functions (a smaller set) | Gaps listed after testing | no |
| 26 | Unstructured data | Files through EMBED; Lance catalog | Silo's files service | no |
| 27 | AI in SQL | LLM and embedding functions | Kept off; Silo's gateway instead | no |

## 5. Phases and their checks

1. **Doris locally (ENG-669).**
   - First colocated, in its own Docker project with memory and CPU limits, apart from the 4000 and 4100
     Silos.
   - Then storage-compute separated, with FoundationDB, the meta service, and the test environment's
     S3-compatible store as the vault.
   - Checks: arm64 images; install with no network from local images; the warehouse generator's
     statements translated and run.
2. **The Data Silo store backend.**
   - A Doris adapter (`mysql2`, Stream Load) and a Doris dialect for the warehouse generator.
   - The existing Warehouse tests run against both backends. Results are compared across them (WH-03),
     on real Doris, never mocked.
3. **Table format, decided by measurement.** Internal versus Iceberg tables, compared on Silo's workloads:
   speed, time travel, clone, purge to physical deletion, export and hand-over.
4. **Provisioning, tenancy, keys, purge, metering and billing.**
   - The backend contract for provisioner, access, metering and hand-over.
   - A database, roles, a storage vault with its own key, and compute per organisation.
   - Storage byte-hours and compute time metered apart, reconciled with the infrastructure actually used
     (WH-10).
   - Invoice lines "Data Silo — Managed Capacity".
   - Cross-organisation denial tests (WH-08).
5. **The Snowflake surface.**
   - Customer-facing databases, tables, SQL, loads, time travel, clone, tasks, materialised views,
     sharing, budgets, and direct SQL access under policy.
   - Every matrix row tested.
6. **Managed pilot.** Short-lived rented infrastructure, and the scale steps of spec 9 (100 GB, then
   1 TB, and so on). Each step's cost is agreed first.
7. **Customer-hosted Data Silo.** Offline signed packages through Fleet, mirrored images, the Doris
   operator or plain installs, and disconnected upgrade and rollback.

## 6. Spec and decision records

- A D-number for the Data Silo (the next free number when work is committed).
- Spec amendments, to be drafted once phase 3 settles the table format:
  - 69.13 to 69.19: provisioning, keys, access, hand-over and metering, written per backend;
  - 74: Managed Capacity;
  - 6.5: the customer-hosted Data Silo in the sovereign build. The Confluence page requires an approved
    amendment before sovereign storage is enabled; ENG-593 already stores the sovereign Warehouse on
    site, which needs reconciling.

## 7. Open questions for Tommy

1. **The blanket price per TB** (decided 20 December). Still open:
   - Does it cover every byte Silo holds for an organisation (Warehouse on BigQuery or a Data Silo,
     Capture, Import, the Object Index), or only warehouse storage?
   - Is warehouse compute inside the per-TB price, or priced apart within Managed Capacity?
   - The figure itself.
2. **BigQuery** (decided 20 December): it stays as a permanent option for organisations that want it,
   beside the Data Silo and their own warehouse. All warehousing is optional.
3. **Names in the interface.** The product already calls Capture and Import "Siloes" and has "the
   Warehouse". Does "Data Silo" replace "Warehouse" everywhere customers see it?
4. **Doris's AI functions.** Keep them off, so every model call goes through Silo's gateway?
   (Recommended.)
