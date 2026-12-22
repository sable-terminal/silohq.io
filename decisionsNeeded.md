# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open: work is waiting on these

### D-1. Kafka loads (ENG-688): does the engine reach customers' Kafka itself, or does Silo read it?

Tonight's file loads keep one rule: **the Data Silo's engine never reaches customer storage and never holds a
customer's key**. Silo reads the file through the connection and streams it into the engine (ENG-688, ENG-696).
Kafka loads force a choice about that rule.

- **A. The engine's own Kafka load (Routine Load).**
  - The engine connects to the customer's brokers and consumes the topic continuously, exactly once.
  - It is fast, and runs inside the engine.
  - But the brokers' address and login are held in the engine's job definition, and the engine reaches outside the
    cell's network.
  - The cell's network must then let the engine reach customers' brokers, and refuse everything else.
- **B. Silo reads the topic and loads it in batches.**
  - A Silo worker consumes the topic through a connection, with the login held by Silo's credential service. It
    streams each batch into the engine (every few seconds, or every N rows).
  - It keeps the rule above, and Silo records each batch's offsets with the batch.
  - It is more code, and throughput is bounded by Silo's worker rather than the engine.

**Recommendation:** B. It keeps the security rule found tonight, and works the same on a customer-hosted Data Silo
with no outbound network.

**Measured on the engine (4.2.0), 22 December 2026,** against a local broker (`npm run streams:up` in app/server):
- **A works:** strict mode held, and the 'abc' value was rejected.
- **A masks the password:** it was shown as `******` when the job was listed.
- **A is not whole or not at all.** With no rejected rows allowed, it still committed the 2 good rows of the batch,
  then paused the job with the bad row recorded. Every load tonight lands whole or not at all; a continuous load
  can only promise that batch by batch, and A does not even give that.
- **B** can give it per batch: each batch is staged first, as file loads are.

**Meanwhile:** the broker is set up for tests (the `streams` profile in app/server/docker-compose.yml). Neither
option is built; the rest of the programme carries on.

### D-9. Scheduled SQL (ENG-689): a kind of Cron, or a schedule of its own on the Data Silo page?

The ticket says scheduled SQL runs on Silo's own schedules, as the person who set it up, with their access when it
runs, and stops when they lose it. Two ways to build that:

- **A. A Cron whose question is a Data Silo statement.**
  - It reuses everything Crons already have:
    - the schedule in the organisation's time zone;
    - missed-run and overlap rules and the failure policy;
    - pausing when its owner leaves;
    - notify and report actions on the result, such as emailing a CSV of the rows.
  - It would run as the Cron's own automation principal, limited to what both it and its owner may do. In the engine
    it runs as the owner's engine user, their roles brought into line first.
  - It appears in Crons alongside the organisation's other scheduled work.
- **B. A schedule on the Data Silo page.**
  - A statement saved with "run every …", run as the person, listed with their statements.
  - It is simpler, but repeats schedules, missed runs, failures and owner-left handling that Crons already have,
    and keeps scheduled work in two places.

**Recommendation:** A. One place for everything that runs unattended, with its governance already built.

**Meanwhile:** not built. Materialised views (the rest of ENG-689) are built, and refresh as the engine schedules
them (see the note in the 13.3 section of docs/siloDataSilo.doc.md).

### D-10. Where the organisations' Iceberg catalogs live (ENG-690)

Time travel and clones need Iceberg tables, and an Iceberg table needs a catalog recording its snapshots. Measured
tonight with a catalog kept on the object store (docs/siloDataSilo.doc.md, 13.4); the choice is between:

- **A. A JDBC catalog on the cell's Postgres** (the design doc's first idea).
  - It adds no service.
  - But the engine needs a Postgres driver added to its image, a network path to the cell's database, and a database
    login held in the engine. The customer-hosted build would carry the same.
- **B. A REST catalog service** (Apache Polaris or Lakekeeper).
  - It is the Iceberg standard, and vends short-lived storage credentials per table, so the engine holds no storage
    key.
  - But it is a new service in every cell and in the customer-hosted build.
- **C. A catalog kept on the organisation's own storage** (Hadoop catalog).
  - No service, and it worked tonight.
  - But Iceberg warns it is unsafe when several writers commit at once on S3-compatible storage, which is exactly a
    shared Data Silo.

**Recommendation:** B, for the credential vending and because it is what Iceberg is built around; A if another
service per cell is too much to run.

**Meanwhile:** nothing is built. The probe used C on the test store only.

### D-11. The format of the organisations' own tables (ENG-690)

Measured tonight, 2 million rows on the laptop:

| | Engine's own tables | Iceberg tables |
|---|---|---|
| Load | 613 ms | 287 ms |
| A grouped sum | 17–37 ms | 33–58 ms (about twice as slow) |
| Time travel | No | Yes, proven |
| Clone | No | Yes (branches and tags) |
| Format | The engine's own | Open (export and hand-over need no conversion) |

Purge to physical deletion is proven only for a dropped table, not yet for deleted rows.

- **A.** The engine's own tables only (as today).
- **B.** Iceberg only.
- **C.** Both: the person chooses per database, for example "keep history and allow clones" making it Iceberg.

**Recommendation:** C, with the engine's own tables as the default until purge to deletion is proven on Iceberg.

**Meanwhile:** today's databases stay the engine's own; nothing changes.

### D-12. Allowing point-in-time reads only where they are right (ENG-690)

The engine refuses `FOR TIME AS OF` and `FOR VERSION AS OF` for everyone (ENG-675), because on its own tables it
answers with the present without saying so. On Iceberg tables they were correct tonight. The engine's rule reads only
the statement's text, so it cannot tell the two kinds of table apart.

- **A.** Silo allows the clause only when every table in the statement is in the organisation's Iceberg catalog
  (named catalog.database.table), and the engine's global rule becomes one bound to everything but those reads.
- **B.** Point-in-time reads go only through a Silo control on the page ("as of …"), which writes the clause
  itself.
- **C.** Wait for the engine's own fix (apache/doris#72124, #72125) and allow it everywhere.

**Recommendation:** A, once D-10 and D-11 are settled.

**Meanwhile:** refused everywhere, as now.

### D-13. Updating rows in the organisation's own tables (ENG-694)

The engine updates and merges only into tables with a unique key. Tables made by a load have no key (any first
column may be text), and so do most made by hand. Snowflake updates any table.

- **A.** The load dialog offers "these columns identify a row", making a unique-key table that can be updated.
- **B.** Tables made by Silo get a hidden row id as their unique key.
- **C.** As now: update a table made with a unique key, or delete and insert.

**Recommendation:** A, with C's plain-words message where a table has no key (already built).

**Meanwhile:** C. An update on a table without a key is refused with what to do instead.

### D-14. PIVOT and UNPIVOT in people's SQL (ENG-694)

The engine has neither.

- **A.** Silo rewrites them into the engine's SQL (conditional sums; a union of selects). This needs a SQL parser
  library to rewrite a person's statement safely: a new dependency, and Silo would then change what people write.
- **B.** Refuse them, saying what to write instead.

**Recommendation:** B for people's own SQL (no rewriting of what they wrote); A only inside Silo's own SQL builder,
where Silo writes the statement.

**Meanwhile:** B is built: the refusal says "write a pivot as sum(case when … then … end) for each value".

### D-15. People's own functions (ENG-694)

The engine makes functions only for its administrator.
- A Java function is loaded from a jar file named by a path or address, which is a way out of the cell.
- A Python function needs a Python environment on every backend.
- An alias function (one expression) is the least risky.

- **A.** Offer alias functions only, made by Silo for a person, checked as statements are.
- **B.** Offer Python functions too, with the environment in Silo's engine images and the code checked.
- **C.** None (as now).

**Recommendation:** A now; B with 13.7.

**Meanwhile:** C. Making a function is refused as a statement kind Silo does not run.

### D-16. What the Data Silo's compute budget counts, and what a cap does (ENG-692)

Compute is priced apart from storage (decision 1, 20 December), and its price waits on ENG-671. A budget needs a
unit first. Measured tonight (docs/siloDataSilo.doc.md, 13.6):
- The engine's per-query record (CPU time, bytes scanned, peak memory: its audit table) does not exist on this
  install, even with its loader turned on.
- Its live usage per workload group (CPU %, memory, scan rate) is readable.
- A per-session time limit stops a query. A workload policy ("cancel after 2 s") was accepted, but in the first
  probe it did not stop one.
  - Measured again later that night: a policy acts once it has reached the backend, which took some seconds. Made 5 s
    before, it cancelled at about 2 s. Used straight after it was made, it did not act.
  - A materialised view's refresh ran outside the organisation's share. That is now fixed (ENG-699), so refreshes
    count in the organisation's group.
  - While a query runs, its CPU time is readable per query. It is gone once the query ends, so option A still needs
    the engine's audit table working.

- **A. Count the engine's CPU time per statement, load and refresh**, from its audit table once it is made to
  work. This is closest to cost, and it is what a per-hour compute price would be built on.
- **B. Count Silo's own elapsed time per statement and load**, which Silo already records. It is simple and exact
  for what people wait for, but not for what the engine spends (a refresh runs without Silo).
- **What a cap does:**
  - **(i)** refuse new statements and loads until it is raised;
  - **(ii)** only warn (as storage does: warnings at 80% and 100%, never stopping work).

**Recommendation:** A, with (ii) as storage has it, plus an optional (i) per organisation for those who ask.

**Meanwhile:** not built. Each statement's elapsed time is already recorded.

### D-17. Views that read another database (ENG-697)

**Found tonight:**
- The engine checks rights on a view only, never on the tables under it.
- So a view in one database over another lets everyone who may read the view read the other database.
- It also goes on reading after its maker loses access to the other database, and a materialised view goes on
  refreshing from it.
- The bug was in the own databases built last night (not pushed), and is fixed by the workaround below.

- **A. Views read only their own database** (built as the workaround). A copy (a new table made from a query) is
  how rows come from another database. Simple and safe, but stricter than Snowflake.
- **B. Like Snowflake, the maker's rights.**
  - A view across databases works while the person who made it may still read what it reads.
  - Silo records who made each view. When someone loses read access to a database, Silo removes, or stops, the
    views they made that read it.
  - Readers of the view need no access to the other database. That is how Snowflake's owner's-rights views work.
- **C. The reader's rights.**
  - A view across databases is read only by people who may also read every database it reads.
  - Silo checks this per statement from the statement's plan.
  - It works on the SQL page only: the engine can't hold it for customers' own tools (13.7).

**Recommendation:** A now. B if people ask for views across databases, since it is what Snowflake users expect.

**Meanwhile:** A is built and tested. Such a view is removed and refused in plain words.

### D-18. How organisations share data with each other (ENG-691)

Measured tonight (docs/siloDataSilo.doc.md, 13.5). A view granted to another organisation's users works: they read
the view only, a revoke ends it at once, and only Silo can grant.

**Already set by the ticket:**
- both sides approve the share, and it can be withdrawn at any time;
- the sending side needs `org.sharing.manage`;
- marked data is never shared;
- the receiver sees the share as a database it gives its own people access to;
- both sides audit it.

**Open:**
1. **Where the shared views live.**
   - **A. In the sharing organisation's own database.** The receiving side sees that database's real name (e.g.
     `acme_sales`), with only the shared views in it.
   - **B. In a database made for the share** (e.g. `acme_share_orders`). Silo makes its views, which read the
     sharer's tables. The receiving side sees only the share, and the sharer's database names stay private.
2. **Copies.** The receiving organisation can copy a share into its own database, and the copy stays after a
   withdrawal, as with Snowflake. Allow, or refuse copies of shares? The engine can't refuse a copy and allow a
   read, so refusing would mean Silo refusing any copy statement that reads a share.
3. **Across cells.** Grants work only within one engine. Sharing across cells or regions would be by Iceberg read
   access or a copy, later.

**Recommendation:**
- 1B: it matches "seen as a database" and keeps names private;
- 2 allow, as Snowflake does, said plainly when the share is offered;
- 3 later.

**Meanwhile:** nothing is built.

### D-19. The Warehouse's tables in SQL, and customers' own tools (ENG-693)

Measured tonight (docs/siloDataSilo.doc.md, 13.7).

**How the engine can hold Silo's policy:**
- views granted without their tables, which filter rows and mask or leave out columns;
- row policies;
- column grants, which hide columns but can't mask them.

**Connecting customers' own tools:**
- Arrow Flight is configured but not published, and TLS on the MySQL protocol is off.
- A person's engine user, used directly, would bypass Silo's statement checks (the engine's rules hold only
  queries).

1. **How the policy reaches SQL.**
   - **A. Silo generates per-person policy views** in a database of their own, from markings, clearance and row
     rules, regenerated when policy or access changes. Masks and row filters both work.
   - **B. Engine row policies and column grants** on the Warehouse's tables directly. No masks.
   - **C. The Warehouse's tables only through Silo's own query path** (Silo compiles the policy into each query, as
     it does now), with no engine-level policy.
2. **Customers' own tools** (BI tools, notebooks, drivers).
   - **A. A Silo proxy** that speaks the MySQL protocol (or Arrow Flight) and signs people in with Silo tokens. It
     applies the same statement checks as the page, and forwards to the person's engine user. This needs a protocol
     library or a proxy of our own.
   - **B. The ticket's plan: the engine's port opened with TLS, and per-person credentials issued and revoked in
     Silo.** A person's engine user then bypasses Silo's statement checks, and the engine's own rules don't hold
     exports and loads (ENG-696). B is safe only if the engine is also cut off from every network but its own
     storage, and its file functions are closed. Not proven.
   - **C. Not offered:** the SQL page, exports and Silo's own API only.

**Recommendation:**
- 1A: it is what makes direct SQL safe, and it keeps masks.
- 2A, built after D-17 and D-18.
- 2B only once the network limits are built and tested.

**Meanwhile:** nothing is built. The Warehouse's tables stay out of people's SQL.

### D-20. How many organisations one Data Silo engine holds (ENG-692, ENG-676)

**Found tonight:**
- Each organisation in a Data Silo has its own workload group: its share of the engine's CPU and memory (ENG-676).
- The engine refuses a 15th workload group (`workload_group_max_num` = 15), so it holds 14, its own `normal` among
  them. One engine holds at most **13 organisations** as it stands; the 14th organisation's Data Silo could not get
  its group. Checked on the local engine.
- It also allows at most **25 workload policies** (`workload_max_policy_num`). That matters if a compute cap is
  built from policies (D-16, cap (i)).
- Both limits can be changed in the engine's settings. Nothing yet says how the engine behaves with hundreds of
  groups.
- Changes to groups and policies reach the backends at the engine's publish interval, every 30 s
  (`publish_topic_info_interval_ms`).

**Options:**
- **A. Raise both limits** in the engine's settings for each cell, to the number of organisations a cell is
  planned to hold. Measure the engine with that many groups before launch.
- **B. Share groups:** one per plan or size of organisation, not one each. This loses each organisation's own
  share and its own budget.
- **C. More engines:** a new compute group, or a new engine, for each block of up to 13 organisations.

**Recommendation:** A. It keeps each organisation's share, and it is only settings. It needs the number of
organisations per cell, and a measurement at that number.

**Meanwhile:**
- Nothing is changed. The local engine keeps 15, which is plenty for tests.
- There is no deployed engine configuration yet.

## Made tonight, before Tommy's instruction: please confirm or change

Each was built and tested. Changing one is a small change.

### D-2. Who sees a person's SQL statements and loads (ENG-687, ENG-688)

- **Now:** only the person who ran them, like a private worksheet.
- **Alternative:** people who manage the Data Silo (`data_silo.manage`) also see everyone's. The audit log already
  records each one, without the SQL text.

### D-3. How long things are kept (ENG-687, ENG-688)

- **Now:**
  - a statement's result: 24 hours, at most 10,000 rows and 8 MB;
  - the statement itself: 30 days;
  - a load's reasons for rejected rows: 30 days;
  - a statement's time limit: 15 minutes (`DATA_SILO_STATEMENT_TIMEOUT_SECONDS`).
- **Snowflake for comparison:** results 24 hours, query history 14 days in the web interface.

### D-4. Uploads and rejected rows (ENG-688)

- **Now:**
  - a file uploaded on the page is at most 48 MiB, and larger files go through a bucket;
  - a load may leave out at most 50% of its rows, and none by default.

### D-5. A Warehouse purge leaves the organisation's own databases (ENG-687)

- **Now:** purging the Warehouse wipes only what the Warehouse keeps. The organisation's own databases, with the
  storage and compute share they use, stay until they are dropped.
- **Why:** a purge is approved and replayed after a restore, so refusing it part-way would leave it stuck.
- **Alternative:** the purge drops them too. That destroys data the organisation made itself, so the purge request
  would have to say so.

### D-6. Statements a person may run (ENG-696)

- **Now:**
  - queries;
  - inserts, updates, deletes and merges;
  - making, changing and dropping tables, views, materialised views and indexes;
  - DESCRIBE, EXPLAIN and SHOW of their own objects.
- **Refused:** EXPORT, LOAD, COPY, SET, USE, transactions, KILL, grants and administration.
- **Why:** the engine lets any user reach storage and the network through these, and its own rules cannot stop
  them. Loads go through the page instead.
- **To decide:** whether any refused kind should be offered, through Silo rather than the engine.

### D-7. Database access, and the permission (ENG-687)

- **Now:**
  - access is given to a person, a team (a scope and those beneath it) or everyone, to read or to write, using the
    share dialog used elsewhere;
  - roles cannot be given access;
  - `data_silo.manage` (make, share, drop) is held by Admin and Super admin, and never by an AI FDE.

### D-8. Marked data is never loaded (ENG-688)

- **Now:** a file or connection carrying any marking is refused, because the organisation's own databases cannot
  keep a marking until 13.7.
- **Alternative:** allow it, the loaded table then marked in Silo's records only.
