# Data Silo: Silo's own warehouse (technical design)

Status, 20 December 2026: discovery (ENG-666, ENG-667, ENG-668) was done from Doris's release records and
4.x documentation as read that day. The sections of chapter 2 dated 20 December record what has since been
built and tested on a running instance (ENG-669 to ENG-686). Snowflake parity (ENG-681) began on 21 December
with stage 13.1 (ENG-687, the organisation's own databases and SQL in them). Anything without such a record is not
built.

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

### On a running instance, 20 December 2026 (ENG-669)

Doris 4.2.0 ran colocated on the laptop:
- one frontend and one backend from the official arm64 images;
- in its own Docker project, network and volumes, with ports on localhost only;
- memory capped at 2.5 GiB for the frontend and 4 GiB for the backend.

Silo's test environment and the 4000 and 4100 Silos were not running. Silo's client was `mysql2` 3.27.0
(MIT). The probes are in the trial's scratch folder; the results:

- **It reports** `doris-4.2.0-rc06` (build 2eed2654d, AArch64, built 10 December 2026). The images take
  15.4 GB on disk unpacked (frontend 4.25 GB, backend 11.1 GB).
- **The defaults don't fit a small host.**
  - The frontend's default Java heap is 8 GiB, set for both minimum and maximum, so it is lowered by
    configuration.
  - The backend refuses to start unless `vm.max_map_count` is at least 2,000,000, swap is off and the
    open-file limit is high. The trial used the image's skip switch; real installs must set all three.
  - The start scripts write to the configuration files, so those files must be mounted writable.
- **Works, as the documentation says:**
  - Unique Key merge-on-write tables, upsert by key, MERGE INTO;
  - window functions and recursive CTEs (with explicit casts where the two halves' types differ);
  - VARIANT paths in GROUP BY, and JSON arrays exploded with LATERAL VIEW;
  - BEGIN … ROLLBACK, which discards the insert, and DELETE;
  - async materialised views, which the planner picks for a matching query on its own;
  - CREATE JOB;
  - row policies and per-table privileges for an ordinary user: the policy hid its row, and a table not
    granted was refused. Row policies cannot be placed on the system user.
  - The audit log fills `__internal_schema.audit_log` once its loader runs (51 rows after a few minutes).
- **QUALIFY works**, though the documentation did not show it. **PIVOT is a syntax error.**
- **Time travel on Doris's own tables is silently ignored.** This is a wrong answer that looks right.
  - `FOR TIME AS OF` with an instant between two writes, and `FOR VERSION AS OF 1`, both returned the
    table as it is now, with no error.
  - So Silo must never send a time-travel clause to Doris's own tables. Any direct SQL access needs a SQL
    block rule against it on internal tables.
  - Time travel is offered only on Iceberg tables, where it is real.
- **Python UDFs** need a conda or venv Python environment on every backend, and the image has none.
  With the setting on and no environment, the backend exits at start. CREATE FUNCTION succeeds even
  while the feature is off; calls then fail.
- **Encryption.** The backend's build line lists `-TDE` and `-TLS`. Doris's TLS page says the open-source
  package has the TLS framework but "does not include a complete TLS runtime implementation for every
  protocol".
  - Client connections to the frontend can use SSL (`enable_ssl`).
  - Traffic between Doris's own nodes needs an encrypted network underneath (for example the cluster
    network's own encryption) or a TLS module.
  - Data at rest relies on the object store's and the disks' encryption.
  - This is a design point for WH-08 and for the defence build, not a detail.
- **Storage figures**: `information_schema.tables` and `SHOW DATA` still showed 0 bytes and 0 rows ten
  minutes after the writes, on these tiny tables. Which figure metering uses, and how fresh it is, is
  measured with a real load in phase 4.

### Storage separated from compute, 20 December 2026 (ENG-669)

Doris 4.2.0 ran in its own Docker project:
- FoundationDB 7.1.67, single process. 7.1 is the series Doris documents, and its official image is
  amd64 only, so it ran emulated.
- The meta service (with the recycler).
- One frontend.
- One backend, which joined `default_compute_group` by itself.
- SeaweedFS (the S3 store the test environment already uses) for two storage vaults on separate paths,
  one each for two trial organisations, A and B.

The results:

- **It works with no extra steps** beyond writing the settings and initialising FoundationDB once
  (`configure new single ssd`). The meta service bundles FoundationDB clients 7.1.57 (main) and 7.3.69.
- **Vault isolation holds for an organisation's own user:**
  - naming another organisation's vault is refused ("USAGE denied");
  - with no default vault set, a table that names no vault is refused;
  - copying a table granted to them from another vault (`CREATE TABLE … LIKE`) is refused;
  - reading the other organisation's table is refused;
  - `SHOW STORAGE VAULTS` lists only the vaults the user may use, showing the access key ID with the
    secret masked.
- **`CREATE TABLE … LIKE` copies the source table's vault.** For an account that may use every vault,
  which means Silo's own, a copy lands in the source organisation's vault unless one is named. So Silo
  names the vault on every table it creates and checks it after, and no cluster-wide default vault is
  set.
- **There is no per-vault key setting.** An organisation's own encryption key comes from its own bucket's
  default encryption: one bucket per organisation, not one prefix. The vault record has an undocumented
  `sse_enabled: false` field.
- **Stored vault credentials** are encrypted in the metadata with `AES_256_ECB` under a key the meta
  service holds (key id 1). Where that key comes from is not documented. To check before production,
  with the meta service's fixed default admin token (`http_token = greedisgood9999`), which installs must
  change.
- **Meter for the billable unit** (compressed table bytes, before Silo's replicas and backups):
  - The sum of `RemoteDataSize` from `SHOW TABLETS` is exact. For B (250,000 rows) it was 8,090,426
    bytes, exactly what the object store held under B's path. It is not immediate: the frontend refreshes
    tablet sizes every `tablet_stat_update_interval_second` (60 s by default; measured 58 s after a write,
    ENG-677).
  - `SHOW DATA` and `information_schema.tables` still showed 0 bytes and 0 rows in both modes, so they are
    not the meter.
  - For A, 1,000,000 synthetic rows (about 136 MB of raw values) are stored as 32,488,936 bytes, about
    4.2 times smaller on this data.
- **What Silo pays for is more than the billable unit.** A's path held 64,575,679 bytes: the live data
  plus files superseded by the backend's own rewrites, not yet recycled.
  - The recycler deletes compacted files after 30 minutes and dropped data after 3 days by default
    (`retention_seconds` 259,200), sweeping every hour (`recycle_interval_seconds` 3,600).
  - So the object store's bytes run above the billable bytes for a while after heavy writes. That
    overhead, with backups, is the cost the per-TB rate has to cover (decision 1).
- **Purge timing follows the recycler.** Dropped or deleted data is physically removed only after its
  retention period and the next sweep. A purge in a Data Silo must set those periods for its tables (or
  call the recycler), and its receipt must state when the bytes are gone (spec 70).

### Phase 2: the Data Silo store, 20 December 2026 (ENG-672)

Built and run against the engine (Doris 4.2.0, storage separated from compute):

- **The adapter** (`app/server/src/infra/doris.infra.ts`): the `mysql2` client, under the architecture
  rule it shares with the BigQuery adapter (its own client only, no statements of its own, never Silo's
  database).
  - A statement with values runs as a server-side prepared statement.
  - A statement with none (a table's definition, a change to it, SHOW) runs as text: it has nothing to
    splice, and the engine's answer to preparing one is a packet the client cannot read.
  - It refuses any point-in-time clause before sending (decision 5).
  - Engine messages never leave it, only codes.
- **The statements** (`generator/doris.generator.ts`):
  - every store operation, through the same SQL builder, with every value bound and cast to its
    column's type;
  - Unique Key merge-on-write tables for current rows and the ledger, Duplicate Key tables for history
    and links;
  - each column's Warehouse type in its comment;
  - bounded reads use QUALIFY row_number(), since the engine takes no placeholder after LIMIT.
- **The store** (`dataSiloStore.service.ts`): a third `WarehouseStore`. It renders values as BigQuery's
  TO_JSON_STRING does, orders aggregate groups by their JSON text, and checks each new table's vault,
  dropping a table that landed in another.
- **Test environment:** `npm run datasilo:up` and `datasilo:down` start and stop the engine as a compose
  profile, using the test environment's S3 store for vaults.
  - `tests/services/dataSiloStore.test.ts` runs every operation on the engine and the same operations
    through Silo's BigQuery store over its stand-in, compared as values (WH-03). 14 of 14 pass. It
    skips when the engine is not running.
- **Found on the way:**
  - The frontend and the meta service must reach the object store too: the frontend tests a vault when
    it is made, and the recycler deletes from it.
  - A frontend records its identity in the meta service when it first starts. Changing its network
    afterwards left it unable to find itself, and only a fresh start recovered it.
  - The BigQuery stand-in sums numbers bound as text by joining them ('100' + '250.25'), never answers
    count_distinct (its pattern misses a space), and gives 0 where BigQuery's left join gives null. The
    comparison checks those cases against the values themselves (ENG-673).
- **Not done yet:** choosing the backend per organisation (ENG-670); provisioning, users, roles and keys
  per organisation (phase 4); bulk loads over Stream Load; Iceberg tables; and the parity matrix's
  remaining rows.

### Choosing where a Warehouse is kept, 20 December 2026 (ENG-670)

- **The record.** `siloes.warehouse_projects` names each place by its own reference: Silo's BigQuery by its
  project, a Data Silo by `data_silo_database` and `data_silo_vault`, the organisation's own store by its
  Silo's connection. A rule allows at most one of the first two.
  - `placeOf` reads the place, and `storeOf` picks the store from it.
  - The view says `keptOn: 'bigquery' | 'data_silo' | 'own_store'`.
- **Creating.** `createWarehouse` takes `dataSilo: true`, refused alongside `keptIn` and where the cell has
  no Data Silo. Provisioning then runs `vault_created` and `database_created`:
  - the vault is created under the organisation's own path in the cell's vault store;
  - the database is created naming that vault;
  - then the tables and the backfill.
- **The SQL builder** gained a limited literal for settings the engine takes only as quoted text: letters,
  digits and `. _ : / + = @ -`, so a literal cannot close its quotes.
- **Configuration.**
  - `DATA_SILO_*` (engine, credentials, vault store), with TLS required in production. The two secrets are
    read as other secrets are.
  - Build capability `data_silo`: commercial only, so the sovereign build refuses it until an amendment.
  - The Siloes setting says `dataSilo` for the web client.
- **What a Data Silo does not do yet**, refused saying so:
  - direct SQL access (until the engine is shown to apply Silo's policy to queries Silo did not write);
  - hand-over and export (until its open export);
  - moving cells with the organisation.
  - Purge drops the tables and then the database. The recycler removes the bytes after its retention.
- **Web client.**
  - The Warehouse form's choice is titled **Warehousing**, offering **Data Silo** and **Silo-managed
    BigQuery** where the cell has them and always **Your own warehouse**. Silo's own place is chosen
    first until someone picks.
  - The page says "Data Silo, in …" and names a stopped step in plain words ("its storage set up").
  - It offers no export, hand-over or direct access for a Data Silo.
  - The create form had been hidden behind the setup screen since D341/D342, so no Warehouse could be
    created in the web client. That is fixed here (ENG-674).
- **Checks.**
  - `tests/services/warehouseDataSilo.test.ts`, on the engine: 8 of 8. It creates, provisions, backfills,
    changes at the source, does as-of and history reads, aggregates, reconciles, writes observations and the
    ledger, checks the refusals, sweeps and purges.
  - The Warehouse, Siloes, architecture, config and contract tests: 188 of 188.
  - The storage browser test: 10 of 10, including the Warehousing choice.
- **Not done:** a price beside each choice (ENG-671 is blocked), moving a Warehouse between places, one bucket
  and key per organisation (the vault uses a path in a shared bucket for now), and engine users, roles and
  compute groups per organisation.

### The engine's own guards, 20 December 2026 (ENG-675)

Tommy: "we kinda need doris to work now". So the engine refuses these itself, without waiting for the
upstream fix (apache/doris#72124, filed the same day). Two global SQL block rules are ensured each time a
Data Silo is provisioned:
- **`silo_point_in_time`** refuses `FOR TIME AS OF` / `FOR VERSION AS OF`. It also blocks them on Iceberg
  tables until time travel there is enabled, when the rule is narrowed.
- **`silo_ai_functions`** refuses `AI_*` and `EMBED` (decision 4). The distance functions stay.

On the engine:
- both are refused for the administrator and for an ordinary user, sent directly, around Silo's adapter;
- ordinary and prepared queries are untouched, and a bound value containing the words passes;
- ensuring the rules twice keeps them current. The engine reports an existing rule as "already create".

**The backend's memory.** In the laptop profile, the backend outgrew the 2.3 GB limit I had set (2.29 GB
in use, against a 2.25 GB engine limit) and refused ordinary queries. Part of it is a Java runtime the
backend embeds, which defaults to up to 2 GB. The profile now gives the backend 4 GiB, a 3.3 GB engine
limit, and 512 MB for that Java. A real install sizes backends properly; Doris's guidance is several times
this.

### Each organisation as its own engine user, 20 December 2026 (ENG-676)

- **Two kinds of connection.** The cell reaches the engine as its administrator only to provision: the
  engine's guards, vaults, databases, users and purge. Every Warehouse operation for an organisation runs
  as that organisation's own engine user, named as its database.
  - The user may do everything in its own database (create, read, write, alter, drop) and nothing outside
    it.
  - It may use its own vault and the cell's compute group.
  - It has its own workload group as its default, holding it to a share of the compute group's CPU and
    memory (`DATA_SILO_ORGANISATION_CPU_PERCENT` and `_MEMORY_PERCENT`, 50% each by default).
- **Passwords are derived, never stored.** Each password is derived from the cell's secret
  (`DATA_SILO_USER_KEY`) and the user's name, so the provisioner and every Warehouse service arrive at the
  same one.
  - It reaches the engine only when the user is made or its password set again. It goes as a literal, and
    it appeared in none of the engine's logs.
  - Changing the cell's secret means provisioning sets every password again.
- **What the engine enforces**, as organisation A's user, sent around Silo's store:
  - B's database is refused (its tables do not exist for A);
  - creating in B's database, A's database with B's vault, or a new database is refused;
  - granting itself more is refused.
  - After purge, the user cannot sign in.
- **Checks:**
  - `dataSiloStore.test.ts`: 18 of 18.
  - The end-to-end Warehouse test runs as the organisation's user: its grants name only its own database,
    its default workload group is its own, and purge removes the user.
  - Warehouse, Siloes, architecture, config and contract tests: 171 of 171. The storage browser test: 10 of
    10.
- **Not done:** a compute group of its own for an organisation (dedicated compute; it needs nodes the cell
  can add), and a bucket and key of its own.

### Storage metering, 20 December 2026 (ENG-677)

- **What is measured:** the billable bytes of decision 1 (compressed table data, before Silo's replicas
  and backups). That is the sum, over every table in the organisation's database, of each tablet's data
  size in object storage and on local disk, read as the administrator.
  - The engine refreshes tablet sizes every `tablet_stat_update_interval_second`, 60 s by default; sizes
    appeared 58 s after a write. So a measurement trails writes by up to a minute.
  - `SHOW DATA` and `information_schema.tables` are not used: they read 0.
- **How it is recorded:** a pass in warehouse-reconcile measures each active Data Silo every
  `DATA_SILO_METERING_INTERVAL_SECONDS` (3,600 by default). It uses the same windows as every other Silo
  store (`measureStore`), so a month's mean is the organisation's average use.
  - The measurements go out as `storage_measured` with store `data_silo` and zero cost.
  - `billing.storage_measurements` accepts the new store.
- **Not charged:** billing leaves the `data_silo` store out (`chargeable`), so it is neither charged at
  cost plus 10% nor counted against included storage, until ENG-671 sets the per-TB price.
- **The cost side** (ENG-678, 23 December 2026): what the vault store physically holds.
  - Once a day the metering pass lists every object under the organisation's vault path (`<cell>/<vault>`), so it
    covers files awaiting the recycler and the organisation's Iceberg tables.
  - It records the count and the bytes beside that pass's billable bytes, in `siloes.data_silo_vault_measurements`.
  - It is never billed and never shown to the organisation. It is for the margin check: decision 1's replicas and
    backups inside the per-TB rate, their cost measured internally.
  - Silo reaches the store at `DATA_SILO_VAULT_SILO_ENDPOINT`, or otherwise the engine's endpoint, through its S3 API
    with the vault's keys.
  - A listing past 2,000,000 objects is recorded as truncated: the true figures are at least those recorded.
  - Backups join it once the Data Silo's backups exist.
  - Tested on the engine (`warehouseDataSilo.test.ts`): every object counted and summed; at least the billable bytes;
    at most one measurement a day; nothing billed.
- **Checks:**
  - In the end-to-end test, the meter records exactly the tablets' sum, at zero cost.
  - Billing's unit test pins the exclusion.
  - Warehouse, Siloes, metering, billing, architecture, config, contract and model tests: 239 of 239.

### Bulk loading, 20 December 2026 (ENG-679)

- **Why:** a statement binds at most 20,000 values. A current table of about 30 columns therefore takes
  roughly 670 rows per MERGE, and 50,000 rows took 66 s.
- **How:** a large write goes as a Stream Load over HTTP. Rows travel as lines of JSON, one transaction per
  load.
  - The frontend refuses a load without `Expect: 100-continue`, which fetch cannot send. The adapter uses
    `node:http`/`node:https`.
  - The frontend answers with a redirect to a backend before any row is sent. The redirect address carries
    the user's password; it is dropped and never logged, and the credentials go as a header.
  - Each load has a label made once and kept across retries. A retry after an uncertain failure is answered
    "Label Already Exists" for a load that landed, and that counts as success. So a load lands once.
  - Strict mode with no filtered rows: a value the engine cannot read as its column's type fails the whole
    load and never becomes a null. The engine must report every row sent as loaded.
  - With TLS on, a redirect to a backend without TLS is refused (decision 2). Both the frontend and the
    backend have HTTPS settings (`enable_https`, certificate paths), but HTTPS loads are not exercised yet.
- **Values:** each value is sent as the engine reads it for its column, matching the cast a statement binds
  it with. This was checked value by value on the engine: 64-bit extremes, 38-digit decimals, microsecond
  times, JSON scalars, quotes, line breaks and a null byte all matched.
  - A JSON value is sent as its text. The engine parses a JSON string as JSON text, so a bare JSON string
    would be read as its content.
- **Appends** (history, links) load straight into their table.
- **Merges** (current rows, the Action ledger) go through a staging table:
  - The staging table is made in the organisation's database, never LIKE the target (that would copy the
    target's vault), and its vault is checked.
  - It is loaded, then counted until every row is visible: a load can be committed before it is shown
    ("Publish Timeout").
  - One MERGE runs from it, then it is dropped. The rules are the statement path's: columns not named are
    left, the first observation is kept, and a ledger row is inserted once with the count it added.
  - A staging table left behind by a failed drop holds only the organisation's own rows and goes with the
    next purge.
- **When:** from 5,000 rows (`DATA_SILO_BULK_ROWS`), and only where `DATA_SILO_HTTP_PORT` is set. Smaller
  writes stay statements, because a load's table and transaction cost more than they save.
  - `DATA_SILO_LOAD_REDIRECT` picks the backend address the frontend redirects to (public, private, or the
    engine's default).
  - One load carries at most 100,000 rows.
- **Measured** on the laptop's test engine (one backend in a 4 GB container), 50,000 rows, both paths
  ending with the same counts and values:

  | Write | Statements | Bulk load |
  |---|---|---|
  | New current rows (30 columns) | 65.9 s | 2.2 s |
  | The same rows changed | 65.5 s | 2.1 s |
  | History rows | 7.9 s | 1.45 s |

  Real hardware is not measured.
- **Found on the way:**
  - *ENG-683:* text read back from the engine turned any character outside the Basic Multilingual Plane
    (an emoji) into four replacement characters. The engine labels text columns MySQL's three-byte utf8
    (charset 33), and the client decoded that as CESU-8. Text columns are now read as UTF-8. Stored bytes
    were always right.
  - *ENG-684:* the engine keeps JSON text that is not JSON as a null. A statement's cast gives SQL NULL,
    and text starting with `n` parses as JSON null on either path. BigQuery refuses such text, so Silo now
    checks JSON text before either path sends it.
- **Test environment:** with the engine's default memory allocator settings, the backend's allocator held
  1.5 GB at rest in per-thread caches, and the backend refused every query after a few loads. The test
  container now runs without per-thread caches, returns freed pages within a second, and has a 5% page
  cache. It idles at 1.6 GB and peaked at 2.7 GB of its 3.2 GB limit during the timing run. A real
  backend keeps the defaults.
- **Not done:** loading from files and object storage for customers (stages, COPY, matrix row 13); HTTPS
  loads on a real install.
- **Checks:**
  - Store tests on the engine: 27 of 27.
    - The statement path and the bulk path write the same rows into two databases and read back the same
      values, emoji included.
    - Loads span several pieces.
    - Staging tables are gone afterwards.
    - A bad value fails the whole load.
    - A staging table outside the organisation's vault is removed and refused.
  - Pure tests: the line encoding, and a name a load cannot carry refused before anything is sent.
  - End-to-end Warehouse test with every write a bulk load (`DATA_SILO_BULK_ROWS=1`), run as the
    organisation's own engine user: 9 of 9. The backend logged the loads in the organisation's database.
  - Related set (Warehouse, Siloes, billing, metering, architecture, config, contracts, models): 240 of 241.
    The one failure was the architecture rule against `.join()` in the generator. The line encoding (data,
    not SQL) moved into the store, and the architecture tests (22 of 22) and store tests (27 of 27) passed
    when rerun.

### The Warehouse as a clone of the business, 20 December 2026 (ENG-680)

- **Decisions (Tommy, 20 December 2026):**
  - "Chaos should be always on its the core part of the product. the data silo itself is optional." There is
    no clone switch: an organisation that keeps a Warehouse keeps the whole business as the C.H.A.O.S map has
    it.
  - A system connected after the Warehouse exists is granted to it automatically, in the name of the person
    who connected it, and audited.
  - My reading, open to correction: this applies wherever the Warehouse is kept (a Data Silo, Silo-managed
    BigQuery or the organisation's own warehouse), since they share one store.
- **What it keeps:**
  - Every active object type that has an active property and is read through systems the Warehouse may
    read, with all its active properties.
  - A captured type records who decided on it: `origin` is `person` or `map`.
  - Made with no types named, the Warehouse starts with everything on the systems its creator may grant. A
    system the creator may not grant is left out, with its types.
- **What it may read:** the connections its principal was granted, each recorded in
  `siloes.warehouse_connections` with the person in whose authority it was granted.
  - Granted when the Warehouse was made, or when a person connected a system later: connect-registry asks
    warehouse-provisioner (`keepWarehouseConnection`) after the connection is created. That call is best
    effort: if it fails, the failure is logged and the system is not read until it is granted.
  - The map is followed only into types the Warehouse can read, so it never makes a table it cannot fill.
- **Following the map:** a worker (`WAREHOUSE_FOLLOW_INTERVAL_SECONDS`, 900 by default), running as each
  active Warehouse's principal:
  - adds new types;
  - keeps each type's properties to its active ones;
  - stops keeping a type the ontology retired (its tables and history stay, under the Silo's retention);
  - applies the schema;
  - backfills what is new, including the type a new link table starts from;
  - records `warehouse_map_followed` with the counts.
- **Links follow the map's standing (invariant 4):**
  - Sync reads a link through the executor, which follows an inferred link only where it stands, testing it
    first where it is not yet proven.
  - A link the executor will not follow is not written. Its table keeps its rows, records `link_standing`
    (`unproven` or `failed`) and an audit event, and is no longer read as fact or offered as coverage, so
    questions go to the systems, which test the link.
  - The type the link starts from carries on syncing (before, its whole sync failed). The link is written
    again once it stands.
- **Found while testing:** a Validated link that fails a later test becomes stale rather than rejected at
  once (rejection waits for the evidence to settle). So the executor refuses it as unproven, and the
  Warehouse records `unproven`.
- **Web:** the create form asks only for a purpose, a retention and where the Warehouse is kept. The page
  lists the kinds of record kept and shows each link table as Proven, Not proven now or Did not hold.
- **Checks:**
  - Pure tests: which types the map gives, and what a pass adds, restores and removes.
  - End-to-end over three systems linked only by inferred links: 6 of 6.
    - Made whole, on the systems its creator granted.
    - A system connected later is granted in the connecting person's name, and followed into its types and
      link.
    - A link disputed after its source re-keyed is tested again, does not hold, is recorded `unproven`, and
      is kept but not answered from, while its from type's sync completes.
    - A narrowed property list is restored.

### New sources: authorised, and never silently missing, 20 December 2026 (ENG-685, ENG-686)

- **Decisions (Tommy, 20 December 2026):**
  - Connecting a system gives a person access; copying its records into shared storage needs its own
    authorisation check.
  - The initial copy and every new source must respect the Warehouse's purpose, retention and permissions
    before rollout to customers.
  - A source the Warehouse could not take shows as pending and is retried: a failure only in logs leaves a
    copy people may think is current.
- **How a new source arrives:**
  - connect-registry queues a background job (`warehouse_keep_connection`, run by warehouse-provisioner) in
    the same transaction that creates the connection, where the organisation keeps a Warehouse.
  - While warehouse-provisioner is unavailable the job waits, and the source shows as **pending**. It runs
    once the service is back.
- **Authorisation:** the job runs as the person who connected the system, in their session, with their
  authority checked as it stands then.
  - With `silo.manage` (the authority to add a type to a Silo), the source is kept at once in their name.
  - Without it, the source is **awaiting approval** (`siloes.warehouse_source_requests`), and nothing of it is
    copied.
  - Someone with `silo.manage` approves it (kept, in their name) or declines it, on the Warehouse page,
    which shows the purpose and retention being approved against. The person who connected it cannot
    approve it.
- **Not a sessionless impersonation:** only recognition may check a person's authority without a live
  session. If the session ends before the Warehouse takes the source, the job ends and the source shows as
  **not kept**, for someone who may add data to keep it with one click. A source that is pending, not kept
  or declined can be kept the same way.
- **The page:** the Warehouse page lists each system as kept, pending, awaiting approval, declined or not
  kept, with who and since when. It says the copy is incomplete while any system is not kept.
- **Checks** (end-to-end test, 9 of 9), in addition to ENG-680's:
  - A member without `silo.manage` connects a system: it awaits approval; the Warehouse cannot read it and
    takes none of its types; that member cannot approve it; an admin approves it and it is kept in the
    admin's name and followed.
  - A system connected while warehouse-provisioner takes no new systems shows as pending and unread. Once
    the service is back it is kept.
  - Retention: history written for a type the map added is removed by the Silo's retention sweep.
  - Permissions: a field policy redacting a property of a type the map added means the next sync stores
    no value for it.

### Storage allowances, 20 December 2026 (ENG-682)

- **Decisions (Tommy, 20 December 2026):**
  - Billing is upfront, for a year or several (not a SaaS subscription).
  - Silo staff record the committed storage in the admin portal from the signed contract: the allowance, its
    effective date and the contract reference, with an audit trail of changes.
  - Customer admins see usage and the allowance, and are warned at 80% and 100%. Writing never stops.
  - "Add more storage" requests a quote. It shows the current usage, the allowance and the increase asked
    for. Staff update the allowance once the customer approves the change. There is no automatic charge.
- **Allowances** (`billing.storage_allowances`):
  - Set only on billing's staff path (`setStorageAllowance`, admin portal route
    `POST /staff/v1/organisations/:organisationId/storage-allowances`, capability `contracts.manage`). The
    table's row-level security refuses a write without a member of staff.
  - Never changed or removed: each change is a new row with the member of staff and the reason, and an
    audited `storage_allowance_set`.
  - The one in force is the latest to have taken effect, so a change dated ahead waits for its date.
  - Amounts are bytes, shown in Silo's 1,024-based units: an allowance of "2 TB" is 2 × 1024⁴ bytes.
- **Warnings:**
  - Metering compares each Data Silo measurement with the allowance in force. Reaching 80% or 100% is
    recorded once per threshold per allowance (`billing.storage_allowance_warnings`), so a new allowance
    warns afresh, and audited as `storage_allowance_reached`.
  - Holders of `billing.view` are told, in the product and by email (notification
    `storage_allowance_reached`).
  - A notice that does not go out stays marked unsent and goes with the next measurement, or when the
    message is redelivered.
- **Quote requests** (`billing.storage_quote_requests`):
  - A holder of `billing.manage` asks for more from Settings → Plan and invoices. The request records the
    usage and allowance as they stood.
  - Staff list open requests across organisations and answer them (quoted, then approved or declined as
    the customer decides). Only staff can change a request; the customer cannot answer their own.
  - The allowance changes only when staff set a new one, and nothing is invoiced.
- **The page:** Settings → Plan and invoices has a "Data Silo storage" section: used, with its percentage;
  the allowance, its date and contract; a warning past 80% and past 100%; past requests with Silo's notes;
  and "Add more storage".
- **Checks:**
  - Billing: staff set and change allowances (with refusals without a member of staff, by the service and
    by the database); the history; a customer's standing and quote request; staff answers; a closed
    request refused; the customer cannot answer; nothing invoiced.
  - Metering: below 80% nothing; 80% warned once and told; 100% warned once more; a new allowance warns
    afresh; every measurement is still recorded. Contracts and metering tests: 37 of 37.
  - Related server set (database, admin portal, billing, contracts, metering, notify, gateway, Warehouse
    follow, architecture, config, contracts): 288 of 289. The one failure was a gateway test fixture
    missing the notification's new field; fixed, and that file passes (15 of 15).
  - Browser: the billing page shows the warning, usage, allowance and contract, and a request is recorded
    as open.

### Snowflake parity, from 21 December 2026 (ENG-681)

Tommy, 21 December 2026: "start snowflake parity". ENG-681 is built in eight stages, in this order:

| Stage | Jira | What | Matrix rows |
|---|---|---|---|
| 13.1 | ENG-687 | The organisation's own databases and tables, people's access to them as engine roles, and a SQL page | 4, 6, 18, 22 |
| 13.2 | ENG-688 | Loads from the organisation's buckets (Parquet, CSV, JSON), uploaded files and Kafka | 13 |
| 13.3 | ENG-689 | Scheduled SQL and materialised views | 11, 12 |
| 13.4 | ENG-690 | Time travel and clone on Iceberg tables; the table format decided by measurement | 7, 8, 14 |
| 13.5 | ENG-691 | Sharing between organisations | 20 |
| 13.6 | ENG-692 | Budgets: compute limits, spend caps and alerts | 3 |
| 13.7 | ENG-693 | The Warehouse's tables in SQL under Silo's policy, and customers' own tools | 16, 17, 23 |
| 13.8 | ENG-694 | The rest of the SQL surface (PIVOT, functions, geospatial, indexes) | 5, 15, 24, 25 |

Rows 1, 2, 9, 10, 19, 21 and 26 need infrastructure the cell does not have yet: compute groups per
organisation, suspend and resume, backups, per-organisation keys and replication. They belong to phases 4,
6 and 7.

#### 13.1 Design: own databases, engine roles and the SQL page (ENG-687)

**Probed on the engine (4.2.0), 21 December 2026, with throwaway users, roles and databases:**
- **Names and creation:**
  - Database and table names are at most 64 characters.
  - Creating a database that exists is refused, so names never silently merge.
- **Roles hold:**
  - A role with `SELECT` on a database reads it, and cannot insert, create or drop there.
  - A role with write privileges and `USAGE` on the vault can create tables. Each table lands in its
    database's vault, including tables made with `CREATE TABLE … AS SELECT`.
  - Revoking a role takes effect at once, even on an open connection.
- **What a person cannot do:**
  - See databases they have no grant on, in `SHOW DATABASES` or `information_schema`.
  - Use another organisation's vault, or copy the structure of a table they cannot read.
  - Create databases, grant anything, set global variables or change their own properties.
- **The engine's guards:** time travel and AI functions are refused for a person's user too, by the guards
  (ENG-675).
- **Cancelling:** `KILL QUERY <connection>` stops a running query when sent as the administrator or as the
  same user. Another user is refused.
- **Row cap:** `sql_select_limit` caps the rows a query returns, per session.
- **Two holes Silo closes itself:**
  - **The engine runs every statement in a request**, even when the client did not ask for several.
    "set sql_select_limit = 1; select …" ran both, and the client misread the replies ("packets out of
    order").
  - **A `SET_VAR` hint overrides the session for its statement.** `/*+ SET_VAR(sql_select_limit = 5) */`
    returned 5 rows under a session limit of 2.

  So Silo sends a person's text only when it holds exactly one statement and no `SET_VAR` hint. It reads
  where statements end as the engine does:
  - `'…'` and `"…"` take a backslash escape and a doubled quote;
  - `` `…` `` takes a doubled backtick;
  - `--` (with or without a space) and `/* */` are comments, and `#` is not;
  - a semicolon inside a comment is refused too, so a difference in how comments are read cannot hide a
    second statement.

  Rows are also read as a stream that stops at the cap.
- **Errors:** they come back as code 1105 with the engine's message. Two of them disclose more than they
  should:
  - "Table [t] does not exist in database [d]" and "Permission denied … on [d].[t]" differ;
  - so does "Database [d] does not exist".

  Together they show whether a database or table exists in another organisation. Silo answers all of
  these with one message and never passes the engine's text on for them.

**Names.**
- An organisation's own database is named in the engine as `<prefix>_<name>`. Tommy chose the prefix on
  21 December 2026: it comes from the organisation's slug (`ravensmere_sales`).
- The prefix:
  - is the slug in lower case, with hyphens as underscores, repeats collapsed, and at most 20 characters;
  - starts with a letter (`o` is put in front of a slug that starts with a digit);
  - is never `ds`, which Warehouse databases use.
- The name the organisation chooses starts with a letter and has at most 40 letters, digits and
  underscores, so the whole fits in 64.
- The engine name is fixed when the database is made, and is unique in the cell. In the rare case that two
  organisations' prefixes and names produce the same engine name, the second is told the name is taken
  and to choose another.
- The SQL page sets a default database, so table names need no prefix there.

**Records** (schema `siloes`):
- `data_silo_databases`: the organisation's own databases. Each has its name, engine name, description and
  state (active or dropped), and who made and dropped it.
- `data_silo_database_access`:
  - who may use each database: a person, a team (a scope, and those beneath it) or everyone in the
    organisation, as other things are shared in Silo (the same share dialog);
  - each grant reads or writes. A person's access is the highest of their grants;
  - grants are never changed, only revoked.
- `data_silo_engine_users`: the engine user made for each person who has run SQL.
- `data_silo_statements`:
  - each statement a person runs: its text, default database, state, rows, timings and the reason it
    failed;
  - only the person who ran it reads it;
  - results go in `data_silo_statement_results`, kept for a day.

**Engine identities.**
- Each database has two roles, `dsr_<id>` (read: `SELECT`, `SHOW_VIEW`) and `dsw_<id>`.
  - Write adds `LOAD`, `ALTER`, `CREATE` and `DROP`, and `USAGE` on the organisation's vault.
- Each person has their own engine user, `dsp_<membership>`.
  - Its password is derived from the cell's secret, as the organisations' users' are (ENG-676).
  - It uses the cell's compute group, with the organisation's workload group as its default.
- **Before each statement:**
  - Silo works out which databases the person may read or write;
  - reads the roles their user holds from the engine;
  - grants and revokes the difference.
- **When a grant is revoked:** every engine user in the organisation is brought into line at once, so
  access ends even for a statement already running.
- The Warehouse's own database is in none of these roles. It is read in SQL only once 13.7 puts Silo's
  policy on it.

**Who may do what.**
- **`data_silo.manage`** (new, held by Admin): create the organisation's own databases, give and take away
  access, and drop them.
- **Running SQL:** any person with access to at least one of the organisation's databases, or who holds
  `data_silo.manage`.
- What they can then read and change is what their engine roles allow. The engine enforces it, not Silo's
  checks.

**Running a statement.**
- It runs as a background job of warehouse-access in the person's session (`data_silo_statement`).
- The job:
  - brings the person's roles into line;
  - opens one connection as their user, on the chosen database;
  - sets the row cap (10,000 rows shown, one more read to know there are more) and the time limit
    (`DATA_SILO_STATEMENT_TIMEOUT_SECONDS`, 900 by default);
  - records the connection's id, then runs the statement.
- Only one statement is sent at a time. The client splits a script into statements and runs them in
  order.
- Cancelling it, or the session ending, sends `KILL QUERY` as the administrator.
- **Values come back as text.** Numbers too large for JavaScript and decimals stay exact. Times are kept
  as the engine gave them, and JSON is shown as written.
- **Results are kept** for 24 hours, up to 10,000 rows and 8 MB. A housekeeping pass removes them after
  that.

**Errors in plain words.**
- **Not found or no access** to a database, table or column: one message for all of them, with no engine
  text.
- **Read-only access:** "you can read this database but not change it".
- **Another vault named:** told that tables are kept in the organisation's own storage.
- **Point in time:** "not yet available on these tables".
- **AI functions:** "not available in SQL; Silo's AI goes through its gateway".
- **Syntax:** the engine's own description of the problem.
- **Cancelled, or over the time limit:** said so.
- **Anything else:** the engine's message, which names only the person's own SQL.

**Around it.**
- **Metering** (ENG-677) sums the organisation's own databases with its Warehouse's. They count against
  its storage allowance (ENG-682).
- **A Warehouse purge** wipes what the Warehouse keeps and nothing of the organisation's own.
  - Its database and the organisation's engine user go.
  - Its own databases stay, with the vault and workload group they use. Its people can still use them
    and drop them.
  - A purge is approved and replayed after a restore (D251), so refusing one part-way would leave it stuck.
  - Once the Warehouse is purged and the last of its own databases is dropped, the workload group and the
    people's engine users go too.
- **Dropping a database** drops it in the engine (`FORCE`, so the bytes go), revokes its grants and
  removes its roles.

**The page:** *Siloes → Data Silo*.
- **Databases:** each with its full name to copy, its description and your access. Managers can create a
  database, give and take away access, and drop it (typing its name to confirm).
- **SQL:**
  - an editor with the default database chosen, Run (Ctrl or ⌘ + Enter) and Cancel;
  - the state ("ran in 0.4 s, 2 rows");
  - the results, or the error in plain words.
- **History:** your recent statements. Open one to put its SQL back, and its result if it is still kept.
- **Without a Data Silo:** the page says the organisation's Warehouse is not kept in a Data Silo, and where
  to choose one.


#### 13.1 Built, 21 December 2026 (ENG-687)

Built as designed above, with these additions:
- **Code:**
  - schema: `siloes.data_silo_databases`, `data_silo_database_access`, `data_silo_engine_users`,
    `data_silo_statements` and `data_silo_statement_results`, the housekeeping function
    `siloes.sweep_data_silo_statements` and the meter's `siloes.data_silos_to_measure`;
  - the permission `data_silo.manage`, held by Admin and never by an AI FDE principal;
  - the service `services/warehouse-access/dataSilo.service.ts`, with its routes on `/v1/data-silo`, the
    statement job `data_silo_statement`, and an hourly housekeeping worker;
  - the adapter's path for a person's own statement (`runAuthored`, `runAs` in `infra/doris.infra.ts`);
  - the statement reader `utils/sqlScript.util.ts`;
  - the page `views/siloes/dataSilo.view.tsx`.
- **The statement time limit** is `DATA_SILO_STATEMENT_TIMEOUT_SECONDS`, 900 by default.
- **Keyed:** running a statement and making a database are keyed. A retried request returns the first
  result, so a statement never runs twice for one request.
- **A semicolon inside a comment** is refused with its own message: take it out of the comment.
- **No database chosen:** a change refused because no database was chosen says so ("choose one, or write
  the table's name in full").
- **The page:** it chooses the first database a person can use until they choose one themselves. With no
  database yet, it opens on making one.
- **Column types** are shown as people write them: `decimal(12, 2)`, not the engine's `decimalv3(12, 2)`.
- **The purge,** as designed above: people's engine users are dropped before the workload group, because the
  engine will not drop a workload group a user still has as their default.
- **The spec 8.2 rule** ("nothing outlives a transaction") now exempts the Data Silo generator's session
  `SET`. It covers only the row cap and time limit, which go on a connection the adapter opens for one
  statement and then closes.

**Found while building:**
- **Statements that return no rows hung** (create, insert). The client reports no columns for them, and
  reading that empty list failed inside the client's event handler, so the statement never ended. Each
  handler now turns its own mistake into a failure.
- **A keyed route needs its service to hold Redis** (warehouse-access now does).

**Checks:**
- **On the engine** (`tests/services/dataSiloSql.test.ts`, 8 of 8):
  - Without a Data Silo, the page says so. A member without access can neither make a database nor run
    SQL.
  - A database is made as `acme_sales` in the organisation's vault. Its maker writes and reads it, and the
    values come back exactly (decimals and JSON included).
  - Read access cannot insert, create, drop or delete.
  - The Warehouse's database, another organisation's table, a missing table and a missing database all
    get one identical answer.
  - The guards:
    - several statements, a semicolon in a comment and `SET_VAR` are refused;
    - time travel, AI functions and another vault stay refused;
    - a syntax error keeps the engine's own words.
  - Rows stop at 10,000 and say so. A running statement is cancelled within seconds. History is a person's
    own.
  - Revoking access empties the person's engine roles at once. Access given to everyone in the
    organisation works.
  - The meter's measurement is exactly the Warehouse's tablets plus the organisation's own.
  - Dropping a database:
    - needs its name typed;
    - removes its bytes and its roles.
  - After a Warehouse purge:
    - the own database stays usable;
    - dropping the last one takes the people's engine users with it.
- **Without the engine:**
  - names, roles, the generator's statements, one statement at a time and the plain words
    (`tests/services/dataSiloSqlRules.test.ts`, 9 of 9);
  - the statement reader (`tests/utils/sqlScript.test.ts`, 4 of 4).
- **Related server set** (architecture, contracts, config, database, Warehouse, Data Silo, metering,
  gateway, jobs):
  - first run: 678 of 684, with 4 skipped and 2 failing. The 2 were the spec 8.2 rule above and the schema
    rules (two foreign keys without indexes, and the results table's key); both fixed;
  - the rule, schema and Data Silo tests then passed: 80 of 80.
- **Browser** (`app/web/tests/dataSilo.test.ts`, on the engine):
  - a database made from the page;
  - a three-statement script, with its rows read back exactly;
  - a refusal in plain words, and the history;
  - screenshots checked.
- **Web:** API, navigation and splitter tests, 15 of 15.


#### A person's SQL kept inside the organisation's databases, 22 December 2026 (ENG-696)

Found while probing loads for 13.2. Fixed before 13.1 was pushed.

**What the engine allows any ordinary user**, as a person's engine user is (4.2.0, 22 December 2026):
- `s3()` and `file()` with an endpoint and keys written in the statement. The test reached the cell's own
  storage service.
- `http()` and `hdfs()` requests to any address.
- `SELECT … INTO OUTFILE` and `EXPORT TABLE … WITH S3` to any store (the test wrote to the vault bucket).
- `LOAD … WITH S3` with inline keys.
- `frontends()`, `backends()` and `SHOW FRONTENDS`: the engine's internal addresses.
- Already refused: `local()`, resources, catalogs, repositories, jobs and old-style external tables.
- **Invalid values:** a value that is not of its column's type (`'abc'` into a decimal) became a null even
  in strict insert mode. The engine's casts return null unless `enable_strict_cast` is on.
- **The engine's own rules (SQL block rules)** hold queries only. A rule refusing these patterns stopped
  `SELECT` and `INTO OUTFILE`. `INSERT … SELECT`, `CREATE TABLE … AS SELECT`, `EXPORT` and `LOAD` passed it.

**What Silo does:**
- **Only the kinds of statement it runs for a person** (`utils/sqlScript.util.ts statementKind`):
  - queries, inserts, updates, deletes and merges;
  - making, changing and dropping tables, views, materialised views and indexes, emptying tables and
    recovering dropped ones;
  - `DESCRIBE`, `EXPLAIN`, and `SHOW` of the person's own tables, columns and settings.

  Everything else is refused, naming the word it starts with: `EXPORT`, `LOAD`, `COPY`, `SET`, `USE`,
  transactions, `KILL`, grants and administration. Comments, backticks and brackets before the first word
  change nothing.
- **Nothing outside the organisation's databases**, read with comments and backticks taken out:
  - table functions that reach out or describe the engine's nodes;
  - storage named in the statement (`INTO OUTFILE`, `WITH S3`, `s3.*`, `aws_*` settings);
  - the engine's addresses and everyone's running queries.

  Each is refused in plain words. Files and buckets come in through loads (13.2).
- **The engine's rule as a second check:** one rule, `silo_person_bounds`, not global and bound to every
  person's engine user as it is made, holds the same patterns. They are written to allow comments and
  backticks between a name and its bracket, and a test holds the rule and Silo's patterns equal. Silo's
  own identities (the administrator, the organisation's user) are not bound.
- **Strict casts:** every person's session sets `enable_strict_cast`, so an invalid value fails the
  statement ("a value could not be read as its column's type, so nothing was changed").

**Not closed by the engine:** a statement sent straight to the engine as a person's user (around Silo) can
still `EXPORT` or `LOAD` from storage it names. Today no one can do that: a person's engine password is
derived from the cell's secret and never given out. Before direct SQL access (13.7), the engine's nodes need
network egress limited to approved storage, and the engine's endpoint allow-list
(`s3_load_endpoint_white_list`) set.

**Checks:**
- **On the engine** (`tests/services/dataSiloSql.test.ts`, 9 of 9):
  - Silo refuses each route, a disguised `` `s3` /* … */ ( `` included, and every statement kind it does
    not run.
  - Straight to the engine as the person's own user, the rule refuses every query form, the disguised one
    included. The person's own tables still read, and the administrator is not bound.
  - An invalid value fails the statement.
- **Without the engine:** the statement kinds, the disguised forms, and the rule held equal to Silo's
  patterns (`tests/utils/sqlScript.test.ts` and `dataSiloSqlRules.test.ts`, 20 of 20).
- **Architecture:** 33 of 33.


#### 13.2 Loads: files from the page and from buckets, 22 December 2026 (ENG-688)

**Probed on the engine (4.2.0), 22 December 2026:**
- **Credentials:**
  - An async S3 load (`LOAD … WITH RESOURCE`) is refused ("Unknown load job type"), so the engine could load
    from a bucket only with keys written into the statement.
  - ENG-696 refuses exactly that, so Silo reads the file itself and the engine never reaches customer
    storage.
- **Stream Load as a person's own engine user:**
  - It takes CSV (with a header, RFC 4180 quoting), JSON (a line each, or an array) and Parquet.
  - It holds strict mode, and a ratio of allowed failures (`max_filter_ratio`).
  - It reports total, loaded and rejected rows, and an error log quoting each rejected line. The log is
    named at the backend's internal address and read at the one Silo reaches.
- **Strict mode only holds for direct columns.** A table column filled through an expression in the columns
  header (`amount=src_3`) is not checked: 'abc' loaded as a null. Strict mode holds only where a file column
  loads into a column of the same name.
- **Parquet is read by its own column names:** renamed, it fails.
- **Staging and new tables:**
  - `CREATE TABLE … AS SELECT … WHERE 1 = 0` makes a staging table with the target's types, vault and no
    key.
  - A duplicate table with no key takes `enable_duplicate_without_keys_by_default`, so any first column may
    be text.

**How a load runs:**
- **Sources:**
  - a file uploaded on the page (at most 48 MiB, kept in object storage until it is loaded, then removed);
  - a file in Files, as the person may open it;
  - a bucket connection the person may read: one key, or a prefix ending `*` for every file under it, at
    most 1,000.

  Silo reads a bucket through connect-runtime (`readConnectionBucket`), so the credential service places the
  login and the engine never sees a key. A marked file or connection is refused: its marking could not be
  kept in the organisation's databases.
- **Preview:** the first 20 rows, and each column's type, the narrowest all its values fit. CSV is read from
  its first 256 KB with its separator found, JSON lines likewise, and Parquet from its footer and first rows,
  read in ranges.
- **The load:**
  - It runs as a background job in the person's session, as their own engine user, so the engine enforces
    their write access. Read access is refused before it starts.
  - Each table column is filled from one file column.
  - A new table is made from the chosen columns and types.
  - Every file is streamed into a staging table whose columns are the file's own: `s_<n>`, or for Parquet
    the file's names. So strict mode holds for every value.
  - Then one `INSERT … SELECT` from the staging table into the table.
- **Whole or not at all:**
  - A load lands whole or not at all: one bad file of several, or more rejected rows than the person
    allowed (none by default, at most 50%), loads nothing.
  - A table the load made is dropped again.
  - The engine's reasons are kept with the load for 30 days, the staged column named back to the table's
    own, and shown only to the person.
- **Records:** `siloes.data_silo_loads`, audited as `data_silo_load_started` and `data_silo_load_finished`.

**The page:**
- "Load a file" on a database's tables, for people who may write it.
- The dialog reads the file, shows its first rows, offers a new table or one that exists (columns matched by
  name), and the choice of what happens to rows that do not fit. Then it starts the load and says how it
  went.
- "Your loads" lists each load with its outcome.

**Not yet:**
- **Kafka (continuous loads):** built the same day as streams (D-1); see "Streams from Kafka" below.
- **A file from Files** is loaded by the API but not yet offered on the page, and not yet tested end to end.
- **Files over 48 MiB** go through a bucket: an upload larger than one request is not built.

**Checks:**
- **On the engine and a real S3 store** (`tests/services/dataSiloLoad.test.ts`, 7 of 7):
  - previews of CSV (separator `;` found), JSON lines and Parquet, with types;
  - a new table made from an upload, with values exact;
  - a bad value stops the load with its reason (the table's own column named), and allowed 50% the rest
    lands;
  - Parquet and JSON into an existing table with renamed columns;
  - a bucket prefix of two files lands together, a prefix with one bad file lands nothing, and one Parquet
    key into a new table;
  - a failed load into a new table leaves no table;
  - read access cannot load;
  - a connection the person cannot read, and a marked one, are refused;
  - the person's SQL still cannot reach the bucket.
- **Without the engine:** format, separator and type detection (`dataSiloSqlRules.test.ts`, 13 of 13).
- **Browser** (`app/web/tests/dataSilo.test.ts`, 2 of 2, on the engine):
  - an upload into a new table, then a file with a bad value into it, refused with why;
  - the loads list;
  - screenshots checked.
- **Related server set** (architecture, contracts, schema rules, delegation, utils, Silo files against the
  real stores, connect-runtime, gateway routes, Data Silo SQL and store):
  - 512 of 517, with 4 skipped. The one failure was the web client's route table, regenerated and then
    passing.
- **Rule, reader and architecture tests** after the last changes: 44 of 44.


#### Streams from Kafka, built 22 December 2026 (ENG-688, D-1)

Tommy decided (D-1 B): Silo reads the topic. The engine's own Kafka loader (Routine Load) is not used: it would reach
customers' brokers from the engine and hold their login there.

- **Kafka in connect-runtime:** a Kafka connection is a manifest like any other, read from the cell (never through the
  agent):
  - the protocol names the brokers, whether they speak TLS (yes by default), and how the login is sent (SASL PLAIN or
    SCRAM, or none);
  - each topic is an object: its messages decoded with JSONata from `{ key, value, partition, offset, timestamp }`, the
    value parsed as JSON or kept as text;
  - a read for a question (Ask, a pipeline) gets each partition's latest messages, more than a step may read refused.
- **Only the credential service connects** (`sendKafkaRequest`), through kafkajs 2.2.4, so the login never leaves it:
  - every broker socket, including those of the brokers a broker names, goes through the cell's egress rules: a public
    address, or a private one only inside the organisation's private link;
  - Confluent's client (librdkafka) was not used: it opens its own sockets, which the egress rules could not check;
  - nothing is committed to the brokers: Silo keeps the offsets.
- **A stream** loads one topic into one table of the organisation's own databases. It is made by a person who may write
  the database and read the connection, which must not be marked:
  - into a new table made from the topic's fields (with the columns that identify a row, D-13, if chosen), or into
    one that exists, matched to its columns by name;
  - from the topic's first message, or from the messages that arrive after it is made;
  - one stream fills a table at a time.
- **Each batch** (up to 5,000 messages or 2 MiB, every 10 seconds, sooner while more are waiting):
  - its range is recorded before it is loaded, with the label its load carries. The engine takes a label once, so a
    batch tried again after a failure or a restart reads the same messages and lands at most once (tested by
    reopening a batch the engine had taken);
  - it is loaded as the owner's own engine user, strict, whole or not at all, within the share of rows the owner
    allowed to be rejected. Messages that do not decode count against that share;
  - before it, as for any load, Silo checks that the owner is still active and may write the table and read the
    connection. The owner's access to the connection is decided as it is now, without a session: the policy service
    now lets warehouse-access ask for a member who is not present, as only recognition could before;
  - its time counts against the compute allowance (D-16). While the allowance is used the stream pauses, and runs
    again by itself once there is compute;
  - a date and time with a zone is written in UTC, to the microsecond.
- **When a batch cannot be loaded:** the stream pauses, says why (by each message's place in the topic, or the engine's
  words) and tells its owner. Its owner, or someone with data_silo.manage, tries the batch again (allowing a share of
  rows to be left out, if they choose) or goes on past it, its messages then counted as passed over.
  - Brokers that cannot be reached are tried again a minute later, with the problem shown on the stream.
  - Messages the topic's retention removed before Silo read them are counted and shown, never passed over in silence.
- **On the page:** "Stream from Kafka" on a database's tables, beside "Load a file". It finds the connection's topics,
  shows what the chosen one holds and its latest records, then the table and its columns, where to start and what to do
  with rows that do not fit. "Streams" lists each stream with its state, rows and last batch. Opening one shows its
  batches, and pauses, resumes or stops it.
- **Tests:**
  - the mediator against a real broker (`kafka.test.ts`, 6 of 6): offsets, reading from offsets and before an end,
    expired offsets said, a private address refused; the engine's latest-messages read, its bound and a bad message;
  - streams on the engine with the stores and a real broker (`dataSiloStream.test.ts`, 7 of 7): preview; a stream from
    the first message into a new table, values exact and both partitions read; one from now on into a table that
    exists; one stream a table; a stopped stream loads nothing; a message that is not JSON pauses the stream, its owner
    told, resumed allowing a share and then past a batch; a reopened batch lands once; the compute allowance pauses and
    resumes it; read access, connection access and who sees which streams;
  - in the browser (`app/web/tests/dataSilo.test.ts`, 5 of 5): a stream made from the page, its rows checked in the
    engine, then stopped from the page.

#### 13.3 Materialised views, 22 December 2026 (ENG-689)

**Probed on the engine (4.2.0), as an ordinary engine user, 22 December 2026:**
- **Making and refreshing:**
  - A person's user makes asynchronous materialised views, refreshed when asked (`ON MANUAL`), on a schedule
    (`ON SCHEDULE EVERY …`), or when their tables change (`ON COMMIT`).
  - They are correct after an insert, and the planner answers a matching query from them.
- **Listing:**
  - `information_schema` lists a materialised view as a base table.
  - `mv_infos()`, `jobs()` and `tasks()` say how each refreshes and how its last refresh went.
- **Isolation:** another organisation's person sees none of them, nor their refresh jobs, in any of these
  listings.

**Built:**
- **New statement kinds:** a person may refresh a materialised view, pause and resume its refresh job, and stop a
  refresh.
- **On the page:** materialised views are listed as such, with how each keeps up to date (when its tables change,
  every …, or when refreshed) and a failed or running refresh, read as the person's own engine user.
- **Refreshes** run as the engine schedules them, within the view's database. The view's query was checked when
  it was made: making it is a statement like any other, and its query passes the same bounds (ENG-696).

**Not built:**
- **Scheduled SQL:** a Cron whose question is a Data Silo statement (D-9), built: see "Scheduled SQL as a Cron".

Which workload group a refresh runs in was measured on 22 December. Each refresh is now held to the organisation's
own group (ENG-699, after 13.6).

**Checks:**
- **On the engine** (`tests/services/dataSiloSql.test.ts`, 10 of 10). Made through the SQL page:
  - one view refreshed when its table changes, and one when asked, each correct after an insert;
  - the planner answers from the view, through EXPLAIN on the page;
  - both are listed as materialised views with their refresh;
  - pausing and resuming the refresh job.
- **Browser** (2 of 2): a view made on the page is listed as one, "When its tables change". Screenshot checked.
- **Statement kinds** (`tests/utils/sqlScript.test.ts`): 9 of 9.


#### Scheduled SQL as a Cron, built 22 December 2026 (ENG-689, D-9)

Tommy decided (D-9 A): scheduled SQL is a Cron whose question is a Data Silo statement. So it has everything a Cron
already has:
- the schedule, in the organisation's time zone;
- missed-run and overlap rules;
- the failure policy;
- pausing when its owner leaves or the organisation is suspended;
- sharing, and its run history.

- **Making one:** a Cron's subject may be `{ dataSilo: { databaseId, sql } }`. As it is made, warehouse-access checks
  the statement as the page does (one statement, of the kinds Silo runs, nothing that reaches outside) and that the
  owner may use the database. It runs on a schedule only.
  - Its conditions are on its rows: whether there are any, how many, whether they changed. Finding and metric
    conditions may sit beside them.
  - Its actions notify, report or escalate. It has no objects to mutate: changes are written in the statement itself.
- **Each run:** the scheduler asks warehouse-access to start the statement as the owner (`runDataSiloCronStatement`),
  then reads it until it ends (`readDataSiloCronStatement`). A statement may run longer than a service call may wait
  (270 seconds).
  - It goes into the owner's statement history, marked as run by the Cron.
  - It is checked again before it runs, and refused once the compute allowance is used (D-16).
  - It runs as the owner's engine user with their access brought into line first, so the engine holds what they may
    read and write now. Its time counts against the compute allowance.
  - A failed or refused statement fails the run with its code, and the failure policy says what follows. One a restart
    leaves unfinished is failed by the statements' sweep after two hours, and the Cron runs again at its next time.
- **Report:** a report action writes the rows kept with the statement (at most 10,000) as CSV in Files, through Files'
  own export as the Cron's principal (`reportDataSiloCronStatement`). It is a Cron report, named from the
  organisation's Warehouse Silo for lineage.
- **On the pages:**
  - New Cron: "It asks" offers "SQL in the Data Silo" for each database the person may use, with the SQL.
  - A Cron's page shows the SQL.
  - The Data Silo page marks statements run by a Cron.
- **Tests** (`dataSiloSql.test.ts`, on the engine, with the scheduler and Files running):
  - a SQL Cron made;
  - two statements and a figure condition refused;
  - run now: condition met, report filed as CSV with the rows' count;
  - the statement in the owner's history, marked as the Cron's.

#### 13.4 Iceberg measured, 22 December 2026 (ENG-690)

Measured on the local engine (4.2.0), with an Iceberg catalog kept on the test object store (a Hadoop catalog, for
the probe only). Nothing is built: where the catalog lives, the tables' format and how point-in-time reads are
allowed were decided as D-10, D-11 and D-12 (section 8).

- **Changes:** Iceberg v2 tables take inserts, updates and deletes.
- **Time travel is correct.** `FOR TIME AS OF` a moment between two inserts returned exactly that moment's rows,
  with the amount before a later update. (The `silo_point_in_time` guard was paused for the probe only, then
  turned back on.)
- **Clone by branch:** a branch made and written to; the main table unchanged by it.
- **Clone by tag:** a tag at a past snapshot read the rows as they were, while the main table moved on. Snapshot
  ids are 19-digit numbers: clients must read them as text.
- **Purge:**
  - Deleting rows writes delete files and leaves the data files.
  - `rewrite_data_files` then `expire_snapshots` reported the data files deleted, but the store's listing still
    showed them. Physical deletion of deleted rows is **not yet shown**. (Measured again on 23 December: the engine's
    expiry drops the files from the table but leaves them in the store; Silo now deletes them itself, below.)
  - Dropping the table removed every file (2.1 s).
  - `remove_orphan_files` is not available in 4.2.
- **Speed, 2 million rows, laptop:**
  - loads: 613 ms into the engine's own table, 287 ms into Iceberg;
  - a grouped sum: 17–37 ms on the engine's own, 33–58 ms on Iceberg.
- **Catalog:** the Hadoop catalog needs no service, but Iceberg warns it is unsafe for concurrent writers on
  S3-compatible storage. See D-10.


#### The REST catalog measured: Apache Polaris and Lakekeeper, 22 December 2026 (ENG-690, D-10)

Tommy decided (D-10): a REST catalog service in every cell and in the customer-hosted build, Apache Polaris and Lakekeeper
measured against the engine first, then he picks. Measured on the local engine (4.2.0) with Apache Polaris 1.9.1 (its
catalog in memory, for the probe) and Lakekeeper 0.15.3 (its catalog in Postgres). Both images are Apache-2.0.

| | Apache Polaris 1.9.1 | Lakekeeper 0.15.3 |
|---|---|---|
| The engine makes, writes and reads tables through it | yes | yes |
| Short-lived credentials for one table, handed to the engine (store with STS: MinIO) | yes: 60 minutes, that table's files only (another table's, and the rest of the bucket, refused). Only without a role ARN: with one, Polaris puts a KMS rule in the STS policy and MinIO refuses it. Creating tables needs `CATALOG_MANAGE_CONTENT` granted. | yes: 60 minutes, that table's files only. No workaround |
| A store without STS (the test SeaweedFS as set up) | no credentials to hand out: the engine needs keys of its own | the same. Its other way, signing each request itself (remote signing), is not used by the engine: its writes were refused |
| Writers at once on one table | conflicting commits refused cleanly ("branch main has changed"); the table holds exactly the rows committed (16 at once: 6 committed) | the same (16 at once: 7 committed; 8 at once: all 8) |
| No route out (air-gapped) | starts, serves, issues tokens; no outbound attempt logged | starts, serves, bootstraps; no outbound attempt logged |
| Its own store | in memory (probe), or Postgres (JDBC) or MongoDB | Postgres, which Silo already runs |
| Size | image 1.18 GB; 230–280 MiB of memory idle (Java) | image 304 MB; 22–51 MiB of memory idle (Rust) |
| Project | Apache Software Foundation, several companies | one company (Vakamo), open source |

**What follows for Silo, whichever is picked:**
- **Per-table, short-lived credentials need a store with STS.** GCS (commercial cells) has its own way, which both
  document and neither was measured with: that needs a real Google Cloud project, which costs money. On-site, the store must
  offer STS: MinIO does; the test SeaweedFS answers STS but needs an identity provider set up first. Without STS, the
  engine is given keys to the organisation's prefix, as now.
- **The engine does not retry a refused commit.** Silo retries writes to Iceberg tables, or queues them per table.
- **Swapping later is possible:** both speak the Iceberg REST protocol and keep tables' metadata in the store, so a table
  can be registered with the other.

**Decided (Tommy, 22 December 2026, D-23): Apache Polaris**, its catalog kept in Silo's Postgres. Lakekeeper was first
recommended for its size; asked which makes the better product, Polaris was recommended instead and chosen:
- the Apache Software Foundation's governance and several companies behind it (procurement, defence buyers);
- Snowflake's own managed catalog (Open Catalog) is Polaris, which suits Snowflake parity;
- its image already holds add-ons Silo may use later (OPA and Apache Ranger authorisation, events, OpenLineage,
  federation, non-Iceberg tables);
- its size is about a tenth of the engine's, even on site.
D-11 and D-12 are built on it (next section).

#### Iceberg databases on Polaris, built 22 December 2026 (ENG-690, D-10, D-11, D-12, D-23)

- **The catalog in every cell:**
  - compose runs Apache Polaris 1.9.1 (`datasilo-catalog`) with its catalog in the cell's Postgres (database `polaris`,
    schema `polaris_schema`), bootstrapped first by Polaris's admin tool (`datasilo-catalog-init`; run again, it
    skips);
  - `npm run datasilo:up` makes the database and schema;
  - Silo reaches it with `DATA_SILO_CATALOG_URI`, the engine with `DATA_SILO_CATALOG_ENGINE_URI`, signed in as the
    realm's root (`DATA_SILO_CATALOG_CLIENT_SECRET`);
  - `DATA_SILO_CATALOG_VEND` says whether the store gives short-lived credentials;
  - without the catalog, databases are the engine's own only, and the page offers no choice.
- **Each organisation's catalog**, made on its first Iceberg database:
  - in Polaris, a catalog over its own prefix (`<cell>/<vault>/iceberg` in the cell's store), allowed to delete a
    table's files when it is dropped;
  - a principal and principal role of the same name, holding that catalog's admin role alone. Polaris answers "not
    found" for any other catalog;
  - the principal's secret is set by Silo (Polaris's reset) from the cell's key, so it is never stored;
  - in the engine, a catalog `ice_<prefix>` signed in as that principal: short-lived credentials per table where the
    store gives them (measured), the vault's keys otherwise. The engine masks the sign-in and the keys.
- **D-11, chosen per database:**
  - "New database" offers the engine's own tables (the default) or Iceberg tables;
  - an Iceberg database is a namespace in the organisation's catalog, named `ice_<prefix>.<name>` in SQL, with the same
    read and write roles;
  - statements run in it as in any database. Its tables are listed by Silo, the reader's access to it checked first,
    since their access covers the whole namespace;
  - dropping it drops its tables and deletes their files: no Iceberg file was left in the store after the tests;
  - not yet for Iceberg databases, refused in plain words: loading files, streams, alias functions and sharing.
- **D-12, point-in-time reads:**
  - the engine's own guard now accepts FOR TIME AS OF and FOR VERSION AS OF only straight after a table named in full
    in an organisation's Iceberg catalog (`ice_<prefix>.<database>.<table>`, quoted or not), and refuses them anywhere
    else;
  - Silo also reads the engine's analysed plan of a person's statement first, and refuses it when it also reads one of
    the engine's own tables, which would answer with the present. The analysed plan is used because the final plan
    leaves out an empty table (found on 4.2.0).
- **Clones:** a branch is written apart from its table (`INSERT INTO t@branch(name)`), and a tag reads the table as it
  was (`t@tag(name)`).
- **The catalog goes with the Data Silo** (23 December 2026): once the Warehouse is purged and the last of the
  organisation's own databases is dropped (or the Warehouse is purged when none is left), its catalog is removed from the
  engine and from Polaris, with its principal and role. While any of its databases is kept, so is the catalog.
- **Deleted rows' bytes** (23 December 2026, 13.4): Silo removes them from the store itself, since the engine's expiry
  does not:
  - it lists every file the table names (data and delete files, manifests, manifest lists), rewrites the data files
    without the deleted rows, expires every snapshot but the latest, lists again, and deletes exactly the files named
    before and not after, every version of each;
  - only files inside the organisation's own Iceberg prefix are touched, and a file elsewhere stops it;
  - measured on the local engine and store: a deleted row's file, its delete file and the old manifests, 11 files,
    gone in 444 ms; nothing unnamed left under the table but its metadata files, which hold the schema and each
    snapshot's counts, not rows;
  - the table's history before then goes with it: reading as at an earlier time, unless a tag or branch holds it, and
    rows a tag or branch holds stay until it is removed;
  - a query reading the table while this runs may fail and need running again, as with any Iceberg expiry.
- **When deleted rows' bytes go** (D-27, ENG-708; decided 23 December 2026, section 9):
  - **Each night**, at 02:00 UTC, every organisation's Iceberg tables are cleaned (`iceberg.worker.ts`):
    - a table whose current version holds deleted rows is rewritten without them;
    - its history older than seven days is expired (`older_than`, keeping the latest version always);
    - the files no longer named are deleted, as above.
    So a deleted row's bytes leave the store within seven days and a night, and reading as at an earlier time works
    for the last seven days. Each database is worked on by one replica at a time (a lock in redis-data). A table that
    fails is logged and the rest go on. Each table that lost files is recorded in the organisation's audit log
    (`data_silo_deleted_rows_removed`, nightly).
  - **"Remove deleted rows now"**, on an Iceberg table in the database's Tables, is for a person who manages the Data
    Silo, for an erasure request:
    - the table is checked to be one of the database's, and the request is queued as background work;
    - the table is then rewritten and every version but the latest is expired, so it can no longer be read as it was;
    - its files are deleted, and the person is told when it ends;
    - the start and the end are recorded in the audit log.
  - Silo reaches the vault's store at `DATA_SILO_VAULT_SILO_ENDPOINT` where that is not where the engine does (local
    development); otherwise at the engine's `DATA_SILO_VAULT_ENDPOINT`, through the store's S3 API with the vault's keys.
  - **The sweep** (ENG-712) runs after the tables each night, for every organisation with an Iceberg catalog. It covers a
    run that stops between expiring and deleting (a process lost at that moment): the files it was about to delete are
    named by no version, and no later removal would find them.
    - Silo lists the organisation's prefix with when each file was written, refreshes the engine's view of the catalog,
      and reads every live table: the files it names in any version, and its location from its metadata log.
    - Under a live table, a file it does not name is deleted, apart from its metadata files (schema, snapshot summaries,
      statistics), which hold no rows. Under a location no live table has, everything is deleted.
    - Each file is deleted with every version of it.
    - A file written less than 24 hours ago is never deleted, so a write still in flight is safe.
    - If any database or table can't be read, nothing is deleted for that organisation that night.
    - One replica sweeps an organisation at a time. A sweep that deletes files is recorded in the audit log
      (`data_silo_unreferenced_files_removed`).
    - So a removal cut short leaves its files for one night at most.
  - The engine's own tables stay the default for a new database.
- **Not yet:**
  - credentials handed out on Google Cloud Storage (not measured);
  - the cell and on-site deployment files, which are not in this repository: they need the two services and the
    settings above.
- **Tests:**
  - on the engine and Polaris (`dataSiloIceberg.test.ts`, 10 of 10). ENG-712's test, added 23 December: a leftover data
    file under a live table, and a folder with no table, are kept while under a day old and gone a day later; an old
    metadata file of the live table stays; every file the tables name stays, and they read as before. D-27's two, also
    added 23 December: tonight a deleted row
    is rewritten out of the table while its earlier versions keep it, and eight days on its file is gone with them;
    "remove now" refused to a member, for a table the database does not hold and for the engine's own tables, then run
    as a job that takes the row's file and the table's history, both ends audited; ENG-690's two, also 23 December: a deleted row's file
    gone from the store, the rows left right, one snapshot left and nothing unnamed under the table; the catalog kept while
    the organisation's databases are, and gone from the engine and Polaris with the last): the catalog made on the first Iceberg database and
    shared by the next; tables written and read; an earlier version read by its full name, refused unqualified, on the
    engine's own table and beside one; a branch and a tag; read access reads and cannot write; loads and functions
    refused; a dropped database takes its tables;
  - in the browser (`dataSilo.test.ts`, 7 of 7): an Iceberg database made from the page and marked so;
  - the guard's text (`dataSiloStore.test.ts`); every other Data Silo suite unchanged (68 of 68).

#### The Warehouse in SQL under Silo's policy, built 22 December 2026 (ENG-693, D-19 1A)

Tommy decided (D-19): per-person policy views (1A); a Silo proxy for customers' own tools (2A, not yet built); the
engine's own port opened only once network limits are proven (2B).

- **Where the Warehouse is kept, active, in the Data Silo, anyone in the organisation may read it in SQL:**
  - only through views of their own: a database `<prefix>_wh_<their id's last twelve>`, made by Silo as the engine's
    admin and granted to them alone;
  - its views read the Warehouse's tables, on which the person holds no right. The engine checks their rights on the
    view alone (13.7), so the table under it is refused.
- **What a view shows follows Silo's own Warehouse reads** (`warehouse-schema/read.service.ts`):
  - an object type's view exists only where the type is visible, every marking on what is held of it is satisfied,
    and every connection feeding it is readable;
  - each held property is shown as policy has it: its value; masked as Silo masks it (`****` and at most the last
    four characters of text, nothing of any other type); null where withheld (redact); or not there (deny, not
    visible);
  - `<type>__history` holds only the changes of properties shown in full;
  - a link type's view exists where the link type and both object types' views do.
- **Kept current:**
  - before each of the person's statements, Silo asks warehouse-schema what the Warehouse holds
    (`describeWarehouseTables`: names and ids only) and the policy service what the person may see now (without a
    session, as for a stream's owner);
  - the views are made again only when a fingerprint of the two has changed, so a grant, a mask or a marking takes
    effect at their next statement;
  - where they cannot be made current, the person's read on them is taken away until they can.
- **On the page:** "The Warehouse in SQL" names the person's view database. A person with no database of their own
  may now run SQL, reaching only their views (and anything else they are given).
- **Not yet:**
  - the Action ledger in a view (its rows carry markings each);
  - the views listed with their tables on the page.
- **Tests on the engine** (`dataSiloPolicyViews.test.ts`, 3 of 3):
  - each person reads their own views exactly, and another's are refused;
  - the Warehouse's table under a view is refused;
  - a mask shows `****` and the last four characters, a withheld property is null, a denied one is not there, and its
    history holds no changes of them;
  - a retired policy takes effect at the next statement;
  - a type whose marking the person does not hold is not there, until they are cleared.

#### People's own tools through Silo's proxy, built 23 December 2026 (ENG-693, D-19 2A)

Tommy decided (D-19) that customers' own tools connect through a Silo proxy, with the page's statement checks, never to
the engine. Power BI, Tableau, Excel, notebooks and the mysql client all speak the MySQL protocol, so the proxy speaks it
too.

- **The proxy** (`infra/mysqlServer.infra.ts`, run by `workers/warehouse-access/toolsProxy.worker.ts`):
  - listens where the cell says (`DATA_SILO_PROXY_PORT`); no port, no proxy, and the page says tools cannot connect;
  - TLS is required: a client that does not ask for it is refused (error 3159) before it can send a password;
  - it proves itself with the cell's certificate (`DATA_SILO_PROXY_TLS_CERT_FILE`, `DATA_SILO_PROXY_TLS_KEY_FILE`;
    production requires them, and `DATA_SILO_PROXY_ADDRESS`); elsewhere it makes one for the machine at start;
  - sign-in is `caching_sha2_password`'s full authentication, which over TLS sends the password itself; a client
    starting with another method is switched to it;
  - statements are the text protocol, one at a time. Server-side prepared statements are refused in words, so drivers
    prepare them themselves (their usual setting). LOAD DATA LOCAL and several statements at once are never offered.
- **Sign-ins for tools** (`siloes.data_silo_tool_credentials`), made by each person on the Data Silo page:
  - a user name with the organisation's prefix (`acme.k3x9q2m7ab`) and a password shown once (`silo_sql_…`, 256 random
    bits), kept only as its SHA-256;
  - a label, 30, 90 or 365 days, revocable; at most ten of a person's at once;
  - one signs in only while its person is an active member, the organisation active and its Data Silo available,
    checked again before every statement;
  - a wrong user name and a wrong password are refused alike, after the same wait; ten failures from one address in
    ten minutes, and that address waits ten minutes.
- **Each statement is the person's**, run by the page's own path (`executeStatement` in `dataSilo.service.ts`): one
  statement, the kinds the page allows (ENG-696), the compute allowance (D-16), their own views of the Warehouse made
  current (1A), the point-in-time check (D-12), views on their maker's rights (D-17), compute counted. It is listed
  with their statements, marked "From a tool".
- **Results** go straight back to the tool and are not kept: all of a result or none, at most 100,000 rows or 32 MB
  (a tool cannot be told its result was cut). Errors use MySQL's numbers and states (1045 sign-in, 1049 database,
  1064 syntax, 1146 not found, 1227 not allowed, 1235 not available, 3024 timeout), in Silo's words.
- **Answered by the proxy itself**, not run:
  - SET (`autocommit = 0` refused, as each statement is committed as it runs);
  - BEGIN refused for the same reason; COMMIT and ROLLBACK, with nothing open;
  - USE, to a database the person has access to, their views of the Warehouse, or information_schema;
  - SHOW VARIABLES and SHOW WARNINGS;
  - SELECTs of only system variables, `DATABASE()` and the like, and literals (`SELECT 1`). Variables carry the
    engine's own time zone, SQL mode and case of names, read at start.
- **Limits:** 200 connections at once, ten per person (`DATA_SILO_PROXY_MAX_CONNECTIONS`,
  `DATA_SILO_PROXY_MAX_PER_PERSON`); ten seconds to sign in; an hour idle; a statement of at most 1 MB.
- **Who may use it:** access to one of the organisation's databases, or the Warehouse read through their own views. The
  page also lets `data_silo.manage` run SQL; a permission is decided in a person's session, which a tool has not, so a
  manager is given access to a database as anyone is.
- **The four deployments (ENG-702):** the proxy is part of the warehouse-access service wherever it runs. Each deployment
  exposes its port its own way: a TCP load balancer passing it straight through (TLS ends at the proxy) on shared and
  dedicated cloud, the private link on VPC-to-VPC, and the install's own network on site. No cell is yet deployed from
  this repository; what each deployment needs is in docs/siloDeployments.doc.md (ENG-702), and whether VPC-to-VPC
  carries tools into the cell is decision D-25.
- **Server-side prepared statements (25 December 2026, ENG-716).** A tool that prepares (JDBC with useServerPrepStmts,
  BI connectors, mysql2's execute) works through the proxy. COM_STMT_PREPARE counts the statement's placeholders (each ?
  outside quoted text, quoted names and comments) and keeps it, at most 256 to a connection. COM_STMT_EXECUTE reads the
  values bound in their binary types, long data included, and the statement runs through the same path as any other:
  one statement, the allowed kinds, the compute allowance, the person's views brought up to date, point-in-time checks
  and metering. The values are bound only as it runs (`utils/sqlScript.util.ts`, `bindPlaceholders`: each written as the
  engine reads one, so none can end its quotes or add a clause), and the history keeps the statement as written,
  placeholders and all, never the values. Rows come back in the binary protocol: integers, floating point, dates and
  date-times in their types, decimals and everything else as text. COM_STMT_RESET and COM_STMT_CLOSE as MySQL has them.
  Tested with mysql2's execute and with MySQL's own JDBC driver preparing on the server (`tests/infra/mysqlServer.test.ts`),
  and the binding rules on their own (`sqlScript.test.ts`). The same through the real engine is written in
  `dataSiloTools.test.ts`; it waits for the local engine to be reset, as its metadata service lost its registration.
- **Not yet:** results larger than 100,000 rows (an export
  instead); the engine's own port (2B, once network limits are built and tested).
- **Tests:**
  - on the engine (`dataSiloTools.test.ts`, 4 of 4, with mysql2 as the tool):
    - a sign-in made, its password shown once and kept as its hash, the person's own only;
    - no sign-in without TLS; a wrong password and an unknown name refused alike;
    - the person reads what they may, cannot write what they only read, cannot see the engine's machinery;
    - one statement at a time; transactions refused in words; statements listed with theirs, results not kept;
    - a revoked sign-in ends at the next statement and cannot sign in again;
  - in the browser (`dataSilo.test.ts`): a sign-in made on the page, a tool reading through it, its statement marked
    "From a tool", revoked from the page;
  - the protocol against MySQL's own 8.0.44 command-line client: TLS 1.3; results, including non-English text and
    nulls; errors with their numbers; a database at connect, and an unknown one refused; a wrong password; no TLS
    refused; a client starting with `mysql_native_password` switched over.

#### 13.8 The SQL surface, 22 December 2026 (ENG-694)

Probed as an ordinary engine user, then tested through the SQL page.

**Works:**
- **Grouping and order:** windows, `QUALIFY`, grouping sets and rollup.
- **Pivots:** written as conditional sums.
- **Semi-structured data:** JSON paths and exploding a JSON array (Snowflake's FLATTEN), `VARIANT` paths, arrays,
  maps and structs.
- **Functions:** regular expressions, dates, approximate percentiles and distinct counts.
- **Geography:** distance on the sphere, from WKT, contains, intersects, area.
- **Indexes:** full-text indexes with `MATCH_ANY`, bloom filter and n-gram indexes (`LIKE '%…%'`).
- **Writes:** `MERGE` into a unique-key table; auto-increment and generated columns.
- **Also:** `TABLESAMPLE`, `EXPLAIN`, and recursive CTEs whose literals are cast.

**Does not, and what people are told:**
- **`PIVOT` and `UNPIVOT`** are not the engine's. Refused, saying to write conditional sums or a union. Decision
  D-14.
- **`UPDATE` and `MERGE` into a table without a unique key:** refused, saying to delete and insert, or make the table
  with a unique key. That can be done in SQL, or by loading a file into a new table and choosing the columns that
  identify a row (D-13, built below).
- **`ST_BUFFER` and `ST_ASGEOJSON`** do not exist: "the Data Silo has no function by that name", with the engine's
  words.
- **People's own functions** need the engine's administrator. In SQL they are refused, pointing to the database's
  Functions on the page, where Silo makes alias functions (D-15, built below).
- **A recursive CTE with untyped literals** fails on type: cast them.

**Checks:**
- **On the engine** (`tests/services/dataSiloSql.test.ts`, 11 of 11): each item above that works, and each
  refusal's code and words, through the SQL page.
- **The plain words** (`dataSiloSqlRules.test.ts`): 14 of 14.

**Built 22 December 2026 (Tommy's decisions D-13 and D-15):**
- **A row's key from a load (D-13).** When a load makes a new table, the person may tick the columns that identify a
  row. The table is made with them as its unique key, merge-on-write.
  - The engine requires the key's columns first, in their order. Text among them is written as `VARCHAR(65533)`,
    because the engine keys on neither `STRING`, floating point nor JSON (checked on 4.2.0). The dialog offers only the
    types a key may hold, and says why for the rest.
  - A row whose key is already there replaces it, so the table can be updated and merged into.
  - A table that exists keeps the key it was made with.
- **Alias functions (D-15).**
  - **Who:** whoever may write a database makes one from the page: a name, up to ten typed parameters, and a body.
    Whoever may read the database calls it in SQL.
  - **How:** the engine makes functions only for its administrator, so Silo makes it. The person's body never reaches
    the engine as text. The warehouse generator's `aliasExpression` reads it into tokens and writes it again through the
    SQL builder, from new token kinds only:
    - a closed list of expression words;
    - function names of letters, digits and underscores;
    - numbers;
    - quoted text, escaped by the dialect's rule.

    Brackets and commas are written as they are, and every other word is spaced, so two minus signs never form a
    comment.
  - **What a body may hold (measured):** one call of the engine's functions at the top, such as `round(x * 1.2, 2)`
    or `if(x > 1, 'big', 'small')`. The engine refuses a bare operator or `CASE` at the top, and any table read.
  - **What Silo refuses first, in words:**
    - more than one call;
    - names with dots;
    - comments, semicolons and backticks;
    - words that read;
    - the AI functions;
    - unknown words;
    - backslashes in text (the engine drops them from an alias).
  - **Once made:** the function is tried once as its maker, and taken away again if it cannot run. An alias named like
    a built-in does not hide the built-in. A database's functions go with it when it is dropped.
  - **Tests:**
    - `aliasExpression.test.ts`;
    - on the engine, `dataSiloSql.test.ts`: made and called by a reader, refused bodies left nothing behind, text kept
      exactly, removed;
    - `dataSiloLoad.test.ts` for keys;
    - `app/web/tests/dataSilo.test.ts`: a keyed load and a function made from the page.


#### 13.6 Compute limits measured, 22 December 2026 (ENG-692)

Probed on the local engine (4.2.0). What is counted, and what a cap does, was decided as D-16 (section 8).

- **A workload group's limits are accepted:** CPU, memory, at most one query at once, no queue. A person's user
  runs in the group set as its default.
- **Per session:** `query_timeout` stops a statement at its limit ("query timeout"). Silo already sets it on every
  person's statement (`DATA_SILO_STATEMENT_TIMEOUT_SECONDS`).
- **Workload policies** stop queries, once they have reached the backend:
  - A policy is named in cloud mode as `<compute group>.<workload group>`, and is listed in
    `information_schema.workload_policy`.
  - A policy used straight after it was made did not act: the query ran on to its session limit. That is what the
    first probe saw.
  - Made 5 s or 10 s before, "cancel after 2 s" cancelled the query at 2.0–2.3 s. The error names the policy and
    the time.
  - It acts the same with the group as the user's default or set on the session. The live query listing showed the
    query in the group.
  - So a policy made or changed for a budget takes some seconds to act. A cap built on one must allow for that.
  - The reason: the engine sends its workload groups and policies to the backends at a publish interval, 30 s
    here (`publish_topic_info_interval_ms`). A change can take up to that long to act, and a removed policy goes on
    acting until then.
  - Sources: [workload policy](https://doris.apache.org/docs/admin-manual/resource-admin/workload-policy),
    [CREATE WORKLOAD POLICY](https://doris.apache.org/docs/4.x/sql-manual/sql-statements/cluster-management/compute-management/CREATE-WORKLOAD-POLICY/).
- **How many there may be:**
  - The engine refuses a 15th workload group ("Workload group number in Compute Group … not exceed 15";
    `workload_group_max_num` = 15). It held 14, its own `normal` among them: 13 organisations per engine as it
    stands.
  - It allows at most 25 workload policies (`workload_max_policy_num`).
  - Both can be changed in its settings. How many organisations one engine holds is decision D-20.
- **Materialised view refreshes** run as the engine's admin, in the engine's own group, unless the view names one
  (ENG-699, below).
  - With a group named, the refresh ran in it, and that group's policy cancelled it (the refresh task failed with
    the policy's message).
  - A person may name the engine's own group, or clear it, though their use of it is taken away. They may not
    name another organisation's group.
- **Records:**
  - The engine's per-query audit table (`__internal_schema.audit_log`: CPU time, bytes scanned, peak memory) does
    not exist on this install, even with `enable_audit_plugin` on.
  - Live usage per workload group is readable (`information_schema.workload_group_resource_usage`).
  - While a query runs, its CPU time, rows and bytes scanned, and memory are readable per query and group
    (`information_schema.backend_active_tasks`). They are gone once it ends, so they are no record.
  - Silo records each statement's own elapsed time.
- **A probe's runaway query:** a query with no limit ran 218 s until killed. A person's statements always carry the
  session limit.

#### 13.6 The compute allowance, built 22 December 2026 (ENG-692, D-16)

Compute is priced apart from storage (decision 1), and Silo must not carry compute it has not been paid for (Tommy, 22
December: "we can't risk fronting the bill at this stage"). So the compute allowance is a cap, where the storage
allowance only warns.

- **What is counted:** the time Silo spends running each statement and load, from when it starts in the engine to when
  it ends. A cancelled or interrupted one counts the time it ran. One that never reached the engine counts nothing. A
  materialised view's refresh is the engine's own and is not counted (D-16 B).
  - When a run ends, warehouse-access writes `data_silo_compute_used` to the outbox in the same transaction.
  - Metering records it once in `billing.compute_usage`, which is never changed or removed. So it outlives the
    statements' own 30 days and every period an allowance is counted over.
- **The allowance:** Silo staff record it from the signed contract through the admin portal (`setComputeAllowance`).
  It holds the time allowed and the period it is counted over, as the contract says:
  - a calendar month (UTC);
  - or a year from the day it takes effect.

  Each change is a new row, and the one in force is the latest to have taken effect.
- **Before one is recorded:** the cell's starting allowance applies (`DATA_SILO_STARTING_COMPUTE_SECONDS`, three hours
  by default). It is counted from the organisation's first statement and never renewed (Tommy, 22 December: a small
  default allowance).
- **At 80% and 100%:** the organisation's admins (`billing.view`) are told in the product and by email, once per
  allowance and period, so each new month, year or allowance warns afresh.
- **At 100%:** new statements and loads are refused until the allowance is raised (D-16 (i)).
  - The refusal says what was used of what, and that an admin can ask for more under Settings, Billing.
  - A statement or load still queued when the allowance runs out fails with the same words.
  - What is already running finishes. Its time is counted, so usage can end a little past the allowance.
- **Billing page:** "Data Silo compute" shows:
  - the use this period, with its share;
  - the allowance and its period;
  - when the period started and when it starts again;
  - "Add more compute", which asks Silo for a quote and charges nothing.
- **Exports:** an export is never refused by the cap and not counted against it (D-16). The refusal and the Billing page
  say so. See "Exports" below (ENG-703).

Tests:
- `tests/services/computeAllowanceRules.test.ts`: periods, thresholds and wording.
- `tests/services/metering.test.ts`: each run recorded once, warnings, the starting and then a monthly allowance, and
  the refusal.
- `tests/services/contracts.test.ts`: staff only, history, quotes, nothing invoiced.
- `tests/services/dataSiloSql.test.ts`: on the engine, each run's time is sent and a statement is refused at the cap
  until the allowance is raised.
- `app/web/tests/storageAllowance.test.ts`: the Billing page in a browser.

#### Workload groups by plan in a shared cell, built 22 December 2026 (ENG-692, D-20)

**Measured on the local engine (4.2.0, one 4 GB backend):**
- Each workload group makes the backend start thread pools of its own:
  - two pipeline schedulers (16 and 8 threads, by cores);
  - local scan (48 at least);
  - remote scan (8 to 512);
  - memtable flush (4 to 32).
- That is about 84 threads and 4.8 MB per group as the engine makes it. With `scan_thread_num` 1 and remote scan 1 to 2,
  it is 30 threads and 1.7 MB; the 24 scheduler threads cannot be set lower.
- At about 250 default groups the backend ran out of memory and stopped.
- So a group per organisation in a shared cell of 2,000 organisations would hold 60,000 threads or more on every
  backend. The limits alone (D-20 A, which assumed it was only settings) do not carry that.

**Decided (Tommy, 22 December 2026, D-20 revised):**
- In a shared (commercial) cell, organisations share their plan's group: `ds_plan_pilot`, `ds_plan_business` or
  `ds_plan_enterprise`.
  - The plan comes from the source of the entitlement in force: a pilot, the Business subscription, or Enterprise (a
    contract, or sovereign terms). With none, it is a pilot's.
  - Silo staff may give an organisation its own group (`setOrganisationDataSiloOwnGroup` on the admin portal), and take
    it away.
- In a dedicated cell, VPC-linked or not, and on site, each organisation has its own group, named as its database.

**Built:**
- **Recording the group:** the group is recorded on the Warehouse (`data_silo_group`) when the Data Silo is made. Every
  person's engine user is given it as their default, and materialised views refresh in it (ENG-699).
- **Moving an organisation:** a sweep every ten minutes moves organisations whose plan changed. A staff change applies
  at once. A move gives the organisation's user and every person's the new group as their default, and holds the views'
  refreshes there. The old group is then no longer theirs, and an own group they left is dropped.
- **Limits:** Silo makes at most `DATA_SILO_MAX_GROUPS` groups in an engine (24 by default: the engine's own, the three
  plans' and twenty organisations' own; to be measured on the cell's hardware, D-22). Past that, an own group is
  refused in words. The engine's `workload_group_max_num` returns to fe.conf's on a frontend restart, so Silo raises it
  to one past its own most whenever it makes a group.
- **Each group's share:** each group, shared or own, has the same share of the compute group
  (`DATA_SILO_ORGANISATION_CPU_PERCENT`, `DATA_SILO_ORGANISATION_MEMORY_PERCENT`). Each organisation's own use is held
  by its compute allowance (D-16).

Tests:
- `dataSiloGroupsRules.test.ts`: the rules.
- `dataSiloStore.test.ts`: a shared cell's organisations in the pilot group, the engine's limit raised, and the group
  past Silo's most refused.
- `dataSiloSql.test.ts`: the plan's group recorded and used; staff give the organisation its own and take it away, its
  people and its materialised view moving each time, and the own group dropped.
- `warehouseDataSilo.test.ts`: provisioning records the plan's group.

#### Exports, built 22 December 2026 (ENG-703)

Tommy, 22 December (D-16): "still allow the user to export their data at any stage".

- **What can be exported:**
  - one of the organisation's own databases the person may read. It is read as their own engine user, so the engine
    holds their access.
  - the Warehouse, by a person who manages its Silo (`silo.manage`, as the BigQuery Warehouse's export). It is read as
    the organisation's engine user.
- **What is left out, and named:**
  - a Warehouse table holding marked data: an object type with a marking on it, its properties or its connections;
  - link tables, wherever any marking is held;
  - everything, where the Silo itself is marked.

  Views are not exported, since their rows are their tables'. A materialised view keeps rows of its own and is
  exported with them.
- **How:**
  - A background job in the person's session.
  - Silo reads each table's rows in batches (the engine adapter's `readAs`, which pauses the connection while each
    batch is written). It writes them as Parquet parts of at most 100,000 rows to Silo's own object storage, with
    `schema.json` beside them: each column's engine type, rows and parts.
  - The engine reaches nothing and holds no key.
  - Whole numbers, floating point and booleans are written as such. Every other value (decimals, dates, times, JSON,
    integers too large for 64 bits) is written as the engine's own text, exactly.
- **The cap:** an export is never refused by the compute allowance and not counted against it.
- **Downloading:** only the person who asked sees an export. Each file is downloaded in pieces through the gateway and
  checked against its SHA-256 in the browser, as the organisation export is.
- **Keeping:** files are kept for `DATA_SILO_EXPORT_KEPT_DAYS` (seven days, to be confirmed, D-21 in
  `decisionsNeeded.md`). Then the hourly sweep removes them, and the export's row says so.
- **On the pages:**
  - Data Silo page: "Export" beside each database's tables, and "Your exports".
  - Warehouse page, for a Warehouse kept in a Data Silo: "Export the Warehouse".

Tests:
- `tests/services/dataSiloSql.test.ts`, on the engine, with the compute allowance used up:
  - every base table and materialised view of a database exported;
  - every row read back with hyparquet;
  - a decimal kept exact;
  - downloaded in 4 KB pieces against the SHA-256;
  - only its maker sees it;
  - the Warehouse exported by its manager and refused to a member, each table exported or named as left out.
- `app/web/tests/dataSilo.test.ts`: exported from the page and a file downloaded, checked.

#### Refreshes in the organisation's share of compute, 22 December 2026 (ENG-699)

Found while measuring 13.6. It was a gap in 13.1 and 13.3 (not yet pushed), closed in line with ENG-676: each
organisation's share of compute is its own workload group.

- **The gap:** a materialised view's refresh runs as the engine's admin, so in the engine's own group, outside the
  organisation's CPU and memory share. A person can also name that group for a view, or clear the setting.
- **Built:** after any statement that makes or changes a view or materialised view, every materialised view in the
  databases the person writes is set, as the engine's admin, to refresh in the organisation's group. This runs in
  the same step as the check that views read only their own database.
- **Only those statements can change it.** `ALTER TABLE` refuses the property. Naming another organisation's group
  is refused by the engine.
- **Checks:**
  - On the engine (`tests/services/dataSiloSql.test.ts`): a view made naming no group, made naming the engine's
    own, or changed to it or to none, ends in the organisation's group. One made earlier is held too.
  - A policy in the organisation's group cancels its refresh.
  - Reading the property: `tests/services/dataSiloSqlRules.test.ts`.

#### Views read only their own database, 22 December 2026 (ENG-697)

Found while measuring sharing (13.5). It was a gap in 13.1's own databases, closed before they were pushed.

**What the engine does** (4.2.0): it checks a person's rights on a view, never on the tables under it.
- Person P writes database 1 and reads database 2, and makes a view in database 1 over database 2.
- Q, who reads database 1 but not database 2, reads database 2's rows through the view.
- After P loses database 2, P still reads it through the view, builds views on that view, and copies it.
- A materialised view P made over database 2 goes on refreshing after P loses it, and picks up new rows.
- Between organisations, a view the receiving organisation builds on a share goes on reading after the share is
  revoked.

**Built (the workaround until decision D-17, replaced the same day; see the next section):** a view or materialised view reads only tables in its own database.
- After any statement that makes or changes one, Silo reads the engine's own definitions of the views in the
  databases the person can write. The engine keeps every table and column named in full
  (`` `internal`.`database`.`table` ``), so no SQL of the person's is parsed.
- One that is new or changed and reads another database is removed. The statement is refused
  (`data_silo.sql.view_other_database`), saying to copy the rows into a new table with a query instead.
- A copy stays allowed: it holds what the person could read when they made it, and does not follow the other
  database afterwards.
- Silo can't put a changed view back as it was: its old definition would have to be sent to the engine as
  text, and the SQL builder takes none. So a view changed to read another database is removed. The person's
  statement history keeps what they wrote.

**Checks:**
- **On the engine** (`dataSiloSql.test.ts`, 12 of 12): views and a materialised view over another database are
  refused and not kept; one over a view in the same database works; a view changed to read another database is
  removed; a copy and a view over the copy work.
- **Without it** (`dataSiloSqlRules.test.ts`, `sqlScript.test.ts`): reading the engine's definitions (aliases,
  another catalog, backticks in a name), and which statements are checked.

#### Views across databases on their maker's rights, built 22 December 2026 (ENG-701, D-17)

Tommy decided (D-17 B): the maker's rights, Snowflake's way. This replaces the workaround above.

- **What is allowed:** a view or materialised view may read another of the organisation's databases while its maker
  may read it. Its readers need only access to the view's own database, which is what the engine already does.
- **Checked as it is made:** after any statement that makes or changes one, Silo reads the engine's own definitions,
  as above.
  - A view reading only its own database is left alone.
  - One reading other databases its maker may read is kept, and recorded in `siloes.data_silo_views` with who made it
    and which databases it reads.
  - One reading anything else is removed and refused in words. That includes a database the maker may not read, and
    another organisation's.
- **Checked again** (`enforceViewMakers`) when access to a database is taken away, when a database is dropped, and
  every `WAREHOUSE_ACCESS_CHECK_SECONDS` (5 minutes) for changes made elsewhere: a person suspended or gone, a team
  left.
  - A view whose maker may no longer read a database it reads is removed from the engine and recorded with why, and
    its maker is told in the product (`data_silo_view_removed`).
  - A view whose maker dropped it, or whose own database was dropped, is recorded as gone.
- **What is still true:** a materialised view refreshes as the engine's administrator, so it follows the other
  database's rows only while its maker may read them. It is removed with the rest once they may not.
- **Tests** (`dataSiloSql.test.ts`, on the engine):
  - two views and a materialised view across databases are kept and recorded;
  - a reader of the view's own database reads it, though not the other database;
  - a view over another organisation's database is never kept;
  - taking away the maker's access removes all three at once, with why, and raises three notices.

#### 13.5 Sharing measured, 22 December 2026 (ENG-691)

Probed on the local engine. Built the same day as decided (D-18): see "Sharing between organisations" below.

**What works:**
- **A view granted to another organisation's users:** they read it, and not the tables under it.
- **The organisation can't grant it itself:** granting needs the engine's grant right, which only Silo holds.
- **Shares by role:** a role holding the view, given to the other organisation's users, works the same.
- **A revoke ends reading the view at once.**
- **The receiving organisation's views on a share** can't be kept since ENG-697: they read another database. Before
  that fix, they went on reading after the share was revoked.
- **Copies:** the receiving organisation can copy a share into a table of its own when it has a database to write.
  The copy stays after the share is revoked, as a copy from a Snowflake share does.

**What it shows:**
- The receiving users see the sharing organisation's database by name (e.g. `acme_sales`) in `SHOW DATABASES`,
  with only the shared views listed in it.
- If the sharing organisation changes the view, the share follows. If it drops the tables under the view, the
  share fails with "does not exist".
- **Column grants:** select on named columns of a table works. Any other column, and `SELECT *`, is refused.
- **Engine limits:**
  - grants work only between users of one engine, so only within one cell;
  - sharing across cells or regions needs another route (Iceberg read access, or a copy).

#### Sharing between organisations, built 22 December 2026 (ENG-691, D-18)

Tommy decided (D-18, as recommended): each share is a database made for it, so the sharer's database names stay private;
the receiver may copy what it reads, and is told so; sharing across cells comes later. The ticket set the rest: both
sides approve, the sender needs `org.sharing.manage`, marked data is never shared, and both sides audit it.

- **Offering:** a super admin (`org.sharing.manage` held across the organisation) chooses tables or views of one of the
  organisation's own databases, and which of their columns. Silo gives a code once and keeps only its SHA-256.
  - Nothing names the other organisation until it accepts, so no organisation learns which others are in the cell. The
    code is sent to them outside Silo, and works once, for seven days.
  - Only the organisation's own databases are shared, never the Warehouse's. Loads refuse marked data, so these
    databases hold none. A share received cannot be shared on.
- **Accepting:** the receiving super admin enters the code and sees who shares what before accepting. They name the
  database it becomes, and are told plainly that their people may copy it and that a copy stays if the share ends.
  - Silo makes that database in the engine: a view, made as the engine's admin, over each shared table with only the
    shared columns. The engine checks a reader's rights on the view alone (measured, 13.5), so the receiver reads what
    was shared and nothing else of the sharer's database.
  - The person who accepts can read it at once. Others are given read access as for any database; write is refused.
  - Reads count against the receiver's compute allowance. The sharer's changes to its rows show at once.
- **Ending:** either side ends it at any time, and the views go from the engine first, so access ends at once.
  - The sharer withdraws it (an offer not yet accepted stops working).
  - The receiver drops its database for the share ("End the share" on the page).
  - The sharer drops the database it shares, which ends that database's shares and offers.
- **Across organisations:** the receiver's side never reads the sharer's rows directly. Security-definer functions find
  an offer by its code (never the receiver's own), accept it once, and end it from either side. Each step is audited in
  both organisations: `data_silo_share_offered`, `data_silo_share_accepted` and `data_silo_share_ended`.
- **On the page:** "Share" on each of the organisation's own databases, and "Accept a share" beside "New database". A
  received database shows "Shared by …" and offers "End the share" instead of "Drop". "Shares" lists what the
  organisation shares, its state and with whom, and withdraws them.
- **Not built:**
  - changing what an active share holds (withdraw it and offer it again);
  - sharing across cells (Iceberg read access or a copy; later, as decided);
  - being told when the other side ends a share (it is audited on both sides).
- **Tests:**
  - on the engine with two organisations in one cell (`dataSiloShare.test.ts`, 6 of 6): offer permission, unknown table
    and column refused, only the code's hash kept and never shown again; offer read and accepted by the code, never by
    the sharer and never twice; the receiver reads only the shared columns, nothing else of the sharer's database, and
    cannot write or be given write; a copy into its own database stays after a withdrawal; withdrawal ends access at
    once and is audited on both sides; the receiver ending it; dropping the sharer's database ends its shares and
    offers; a share received cannot be shared on; an offer runs out;
  - in the browser (`app/web/tests/dataSilo.test.ts`, 6 of 6): tables and columns shared from the page, the code shown
    once, accepted by the other organisation, withdrawn from the page; a share from the other organisation accepted on
    the page and shown as shared by it.

#### 13.7 Silo's policy in the engine measured, 22 December 2026 (ENG-693)

Probed on the local engine. Nothing is built: how the Warehouse's tables are offered in SQL, and whether customers'
own tools connect, is decision D-19.

**Ways the engine can hold Silo's policy:**
- **A view granted without its tables:**
  - the person reads the view's rows only (a row filter);
  - a column can be masked (`concat(left(email, 1), '***')`) or left out;
  - the table under it is refused;
  - the view's definition is refused, so the rule isn't shown;
  - a filter of the person's own can't widen what the view returns.
- **A row policy** (`create row policy … as restrictive to <user> using (…)`) hides rows on the table itself, from
  counts too.
- **Column grants** hide whole columns, but can't mask them.

**Connecting from customers' own tools:**
- **Arrow Flight SQL** is configured inside the engine (front end 8070, backend 8050) but not published from the
  containers.
- **TLS on the MySQL protocol is off** (`experimental_enable_ssl` false, fixed at start).
- **A person's engine user directly would bypass Silo's checks.** The engine's own rules hold only queries
  (ENG-696). Connected directly, a person's user could export or load through storage it names. So customers' own
  tools must not get the engine user's password; today it is derived and never given out.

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

Each row's *Doris 4.x* column states what Doris's documentation says, corrected where the running
instance disagreed. *Silo's part* is what Silo builds for the row. A row probed on 20 December has
worked once by hand on the trial instance. It is *tested* only once an automated test runs it
against a real instance. Tested so far: rows 3, 5, 7, 8, 11, 12, 13 (Kafka included), 14, 16, 17, 20, 23, 24 and 25 (ENG-679,
ENG-688 to ENG-694), parts of rows 4, 6, 15, 18 and 22 through the SQL page (ENG-687), and row 1 by hand. Updated
23 December 2026; the rows still "no" are the open gaps.

| # | Snowflake capability | Doris 4.x | Silo's part | Tested |
|---|---|---|---|---|
| 1 | Separate storage and compute; virtual warehouses | Compute groups in the separated mode (FoundationDB + meta service) | Provision compute groups per organisation and size | probed 20 Dec: separated mode, one compute group |
| 2 | Auto-suspend and resume; multi-cluster scaling | Not documented | The compute lifecycle above | no |
| 3 | Workload isolation; resource monitors | Workload groups and workload policies (limits) | Budgets, alerts and spend caps in metering and billing | tested 22 Dec (ENG-692, D-16, D-20): each statement's and load's time metered, warnings at 80% and 100%, a cap that refuses new work (exports never), workload groups by plan or the organisation's own, a 15-minute statement limit (`metering.test.ts`, `dataSiloSql.test.ts`, `dataSiloGroupsRules.test.ts`) |
| 4 | Joins, windows, CTEs (recursive), MERGE, transactions | Recursive CTEs, MERGE on Unique Key and Iceberg tables, BEGIN/COMMIT/ROLLBACK | — | tested 21 Dec through the SQL page (ENG-687): tables made, written and read, grouping, a window; recursive CTE, MERGE and rollback probed 20 Dec only |
| 5 | QUALIFY, PIVOT/UNPIVOT | QUALIFY works (not in the docs); PIVOT is a syntax error | PIVOT and UNPIVOT refused, saying what to write (decision D-14 on a rewrite) | tested 22 Dec (ENG-694): QUALIFY, grouping sets, rollup, conditional-sum pivots; PIVOT refused in words |
| 6 | VARIANT, ARRAY, OBJECT, FLATTEN | VARIANT, ARRAY, MAP, STRUCT, JSON; table functions (explode, json_each); 4.2 joins and windows on VARIANT | — | tested 21 Dec (ENG-687): JSON values read back exactly as written; VARIANT path in GROUP BY and LATERAL VIEW explode probed 20 Dec only |
| 7 | Time travel | Lake tables only. On Doris's own tables the clause is accepted and silently ignored | Customer tables as Iceberg; Silo never sends the clause to internal tables; block rule for direct SQL | tested 22 Dec (ENG-690, D-12): Iceberg tables in the organisation's Polaris catalog, read as of a time or version by their full name; refused on the engine's own tables and beside them |
| 8 | Zero-copy clone | Iceberg branches and tags | Clone exposed as a branch or tag | tested 22 Dec (ENG-690): a branch written apart from its table, a tag read as it was |
| 9 | Fail-safe | None | Backups (BACKUP SNAPSHOT to a repository), retained and disclosed | no |
| 10 | Streams (table change data) | Table Stream in preview only | Silo records the changes it writes (it already keeps history and change ledgers); Doris streams once GA | no |
| 11 | Tasks | CREATE JOB scheduler (administrators only) | Silo's own schedules, for governance | tested 22 Dec (ENG-689, D-9 A): a Cron whose question is a Data Silo statement, run as its owner on the Cron's schedule, its report filed in Files (`dataSiloSql.test.ts`) |
| 12 | Materialised views; dynamic tables | Async MVs with transparent rewrite and partition-incremental refresh; sync MVs | Made and refreshed on the SQL page, listed with their refresh | tested 22 Dec (ENG-689): refreshed on change and when asked, chosen by the planner, listed |
| 13 | Stages, COPY INTO, Snowpipe | Stream Load, S3 and broker loads, S3 table function, Routine Load (Kafka), group commit | Import and the loaders feed it; a load screen for customers | tested: Silo's own bulk writes (ENG-679); customers' CSV, JSON and Parquet from the page and from buckets, strict, whole or not at all (ENG-688, 22 Dec); Kafka streams read by Silo, each batch landing at most once (ENG-688, D-1, 22 Dec) |
| 14 | External and Iceberg tables | Catalogs: Iceberg (REST, HMS, Glue, S3 Tables, JDBC, DLF, Hadoop), Hive, Paimon, Hudi (read), JDBC, Lance | — | tested 22 Dec (ENG-690, D-11): an organisation's databases may be Iceberg, in its own catalog on Polaris (D-23); other catalogs not offered |
| 15 | UDFs, UDTFs, stored procedures | Java UDF/UDAF/UDTF; Python UDF (4.2, needs a conda or venv environment on every backend); no stored procedures | Procedures as Silo pipelines and Actions; alias functions made by Silo for a person (D-15) | tested 22 Dec (ENG-694, D-15): alias functions made from the page and called in SQL by readers; functions in people's own SQL refused, pointing to the page. Java and Python functions not offered; procedures are Silo's pipelines and Actions |
| 16 | Row access policies | CREATE ROW POLICY (not on the system user) | Silo's policy compiled into its queries; engine policies or views for direct SQL (decision D-19) | tested 22 Dec (ENG-693, D-19): the Warehouse in per-person views: a type not visible, unmarked for them or fed by a connection they cannot read is not there |
| 17 | Masking policies | Masking functions; column masks only through Ranger | Masks in Silo's queries; views for direct SQL (decision D-19) | tested 22 Dec (ENG-693, D-19): masked as Silo masks, withheld as null, denied not there, in each person's own views; effective at their next statement |
| 18 | Roles, SSO | Users, roles, privileges; LDAP; pluggable authentication | Silo identities mapped to Doris roles | tested 21 Dec (ENG-687): each person an engine user, each database a read and a write role; read cannot write; a revoke ends access at once. Sign-in is Silo's own |
| 19 | Customer-managed keys; encryption in transit | Object store encryption only; open-source build lists -TDE and -TLS (client SSL only) | A storage vault on its own bucket, with its own key, per organisation; an encrypted network between Doris nodes | probed 20 Dec: vault permissions held; no per-vault key |
| 20 | Data sharing | None | Sharing between organisations (grants on views; Iceberg read access), decision D-18 | tested 22 Dec (ENG-691, D-18): a database per share of views over the sharer's tables and chosen columns, both sides approving by a one-time code, read only, copies allowed, ended at once from either side, audited on both; same cell only |
| 21 | Replication and failover | Cross-cluster replication | Recovery design and exercises | no |
| 22 | Query history and profile | `__internal_schema.audit_log`; query profile | Shown in Silo, alongside Silo's own audit | tested 21 Dec (ENG-687): each person's own statements and results in Silo, an audit event per statement; the engine's query profile is not shown yet |
| 23 | Drivers, SQL API | MySQL protocol (JDBC, ODBC, any MySQL driver), Arrow Flight SQL, HTTP | Direct access only under Silo's policy (WH-06), decision D-19 | tested 23 Dec (ENG-693, D-19 2A; `dataSiloTools.test.ts` with mysql2 as the tool): any MySQL driver through Silo's proxy, TLS required, each person's own sign-in, the page's checks on every statement; server-side prepared statements since 25 Dec (ENG-716; mysql2 and JDBC); not yet Arrow Flight or HTTP; the engine's own port stays closed (2B) |
| 24 | Search optimisation, clustering | Inverted, bloom filter and n-gram indexes; partitions, buckets, cluster keys | Made on the SQL page | tested 22 Dec (ENG-694): full-text index with MATCH_ANY; bloom and n-gram probed |
| 25 | Geospatial | ST_ functions (a smaller set) | Gaps listed | tested 22 Dec (ENG-694): distance, WKT, contains, intersects, area; no ST_BUFFER or ST_ASGEOJSON |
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

## 7. Decisions, 20 December 2026

Tommy answered the open questions the same day.

1. **Price.**
   - A per-TB price applies only to storage in a **Silo-managed Data Silo**. Compute is priced
     separately.
   - The internal planning figure is **£25–£30 per TB-month**, prorated by average daily use. £50 was
     dropped as set before any measurement. Against the earlier £20 per TB-month cost assumption, £25
     gives a 20% storage margin and £30 gives 33%. That holds only if £20 really covers storage,
     backups and replication.
   - The managed package includes a storage allowance.
   - The billable unit is stored table data after compression, before Silo's own replicas and backups.
     Standard replicas and backups are inside the rate, and their cost is measured internally.
   - Managed BigQuery keeps its existing basis (74.1). Customer-hosted Data Silos and the organisation's
     own warehouse carry no Silo storage fee.
   - First contracts quote an **annual Data Silo package with agreed storage and compute capacity**. The
     per-TB figure stays internal until the load test gives a real cost and a meter Silo trusts.
   - ENG-671 stays blocked until spec 74.1 is amended for this rate and a representative Doris load has
     confirmed the economics.
   - The first load must show two things: whether compressed table bytes can be measured reliably, and
     what a retained TB costs once backups and replication are counted.
2. **Encryption.**
   - Traffic between Doris nodes runs over an encrypted network.
   - TLS between Silo and Doris.
   - Encryption at rest for data, metadata, local disks and backups.
   - Before a deployment is called ready, a test shows that all node traffic takes the encrypted path,
     and that no node can fall back to a plaintext route.
3. **Names.**
   - Customers see *Data Silo* wherever the native warehouse appears.
   - The screen where they choose is titled **Warehousing**, with the choices **Data Silo**,
     **Silo-managed BigQuery** and **Your own warehouse**.
   - Internal service and API names stay as they are.
4. **Doris's AI functions stay disabled.** Model calls go through Silo's gateway, so policy, budgets and
   audit apply. A test shows that SQL sent through Silo cannot reach a model by another route.
5. **Time travel.**
   - Report it upstream: a minimal reproduction on 4.2.0 with synthetic rows, the exact SQL, and the
     expected and actual results, with nothing about Silo or customers.
   - In Silo, a point-in-time query on a native Doris table is rejected explicitly.
   - Point-in-time queries are enabled on Iceberg tables only once an integration test proves the right
     snapshot comes back.
   - Related upstream work: time travel for internal tables in the separated mode (#65422, PR #65431, both
     open), and TLS on internal paths (PR #68054, open).

**Next milestone:** Doris with storage separated from compute, and the Data Silo backend.

## 8. Decisions, 22 December 2026

Tommy answered the decisions raised while building the Snowflake parity programme (`decisionsNeeded.md`, D-1 and
D-9 to D-20). Each is built under the ticket named.

- **D-1, Kafka loads (ENG-688): Silo reads the topic.** A Silo worker consumes the topic through the connection,
  with its login held by Silo's credential service. Each batch is staged and loaded whole or not at all, and its
  offsets are kept with it. The engine never reaches customers' brokers and never holds their login.
- **D-9, scheduled SQL (ENG-689): a Cron.** A Cron's question can be a Data Silo statement. It uses the Cron's
  schedule, missed-run and failure rules, and pauses when its owner leaves. In the engine it runs as the owner's
  engine user.
- **D-10, Iceberg catalogs (ENG-690): a REST catalog service** in every cell and in the customer-hosted build, for
  short-lived storage credentials per table. Apache Polaris and Lakekeeper are measured against the engine first,
  and the one that passes is chosen and recorded here.
- **D-11, table format (ENG-690): both, chosen per database.** The engine's own tables stay the default until
  purging deleted rows is proven to remove their bytes on Iceberg.
- **D-12, point-in-time reads (ENG-690):** allowed only when every table in the statement is in the
  organisation's Iceberg catalog. Refused everywhere else, as now.
- **D-13, updating rows (ENG-694):** the load dialog offers "these columns identify a row", making a table with a
  unique key. A table without one keeps the plain-words refusal.
- **D-14, PIVOT and UNPIVOT (ENG-694):** not answered that day; kept as built on 23 December (section 9).
- **D-15, people's own functions (ENG-694): alias functions only**, made by Silo for a person and checked as
  statements are.
- **D-16, the compute budget (ENG-692): Silo's own elapsed time per statement and load is counted, and a cap
  stops work.** Reaching the cap refuses new statements and loads until it is raised, so Silo never carries
  compute it cannot charge for. Exporting the organisation's data is always allowed, capped or not.
- **D-17, views across databases: the maker's rights** (Snowflake's way). A view may read another database while
  its maker may still read it. Its readers need only access to the view's own database. When the maker loses
  read access to a database, Silo removes the views they made that read it.
- **D-18, sharing between organisations (ENG-691):**
  - each share is a database made for it, so the sharer's database names stay private;
  - the receiving organisation may copy a share, and is told so plainly when it is offered;
  - sharing across cells comes later.
- **D-19, the Warehouse's tables and customers' own tools (ENG-693):**
  - Silo generates per-person policy views, with masks and row filters;
  - customers' own tools connect through a Silo proxy, with the page's statement checks;
  - opening the engine's own port comes only once the network limits are built and tested.
- **D-20, organisations per engine (ENG-692):** first decided as raising the engine's limits. The same day Silo
  measured each workload group at about 84 threads and 5 MB on every backend (a 4 GB backend failed at about 250), and
  Tommy decided instead:
  - in a shared cell, organisations share their plan's group (Pilot, Business, Enterprise), moving when the plan
    changes;
  - staff may give a large customer its own group;
  - dedicated cells, VPC-linked or not, and on-site installs give each organisation its own group.

  Built; see "Workload groups by plan in a shared cell".

**Deployments (Tommy's note with D-20).** Customers will be on four kinds of deployment, and the whole app must
honour each:
- **shared cloud:** a commercial cell, shared by many organisations;
- **dedicated cloud:** a dedicated cell, for one customer;
- **VPC-to-VPC:** one of Silo's cells (shared or dedicated), privately linked to the customer's VPC;
- **on site:** a self-managed install on the customer's premises, which may be air-gapped.

## 9. Decisions, 23 December 2026

Tommy answered the rest (`decisionsNeeded.md`): the recommendations throughout, and the choices made overnight on
21–22 December confirmed as built.

- **D-27, deleted rows on Iceberg (ENG-708): nightly, with seven days of history, and "remove now".**
  - Each night every organisation's Iceberg tables are rewritten without their deleted rows, history older than
    seven days is expired, and the files no longer named are deleted from the store.
  - "Remove now" does the same to one table at once and keeps none of its history, for an erasure request.
  - The engine's own tables stay the default for a new database.
- **D-14, PIVOT and UNPIVOT (ENG-694): kept as built.** People's own SQL is refused with what to write instead.
  Silo never rewrites what a person wrote.
- **D-21, exports (ENG-703): kept seven days** after they are made, then removed. An export can be made again at any time.
- **D-22, workload groups (ENG-692): 24 per engine for now.** The number is to be confirmed by testing on the
  production hardware before launch.
- **D-2 to D-8: confirmed as built.**
  - D-2: a person's statements and loads are theirs alone.
  - D-3: results are kept 24 hours; statements and the reasons for rejected rows are kept 30 days; a statement's
    time limit is 15 minutes.
  - D-4: uploads on the page are at most 48 MiB. A load leaves out no rows by default, and at most half where allowed.
  - D-5: a Warehouse purge leaves the organisation's own databases.
  - D-6: the statements people may run, and those refused.
  - D-7: access goes to people, teams or everyone, never to roles. `data_silo.manage` is held by Admin and Super admin
    only, and never by an AI FDE.
  - D-8: data carrying a marking is never loaded.

The deployment decisions answered the same day (D-24 to D-26) are in docs/siloDeployments.doc.md.
