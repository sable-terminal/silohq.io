# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20. They are recorded in section 8 of
docs/siloDataSilo.doc.md and in Jira, and are being built.

### D-14. PIVOT and UNPIVOT in people's SQL (ENG-694)

The engine has neither.

- **A.** Silo rewrites them into the engine's SQL (conditional sums; a union of selects). This needs a SQL parser
  library to rewrite a person's statement safely: a new dependency, and Silo would then change what people write.
- **B.** Refuse them, saying what to write instead.

**Recommendation:** B for people's own SQL (no rewriting of what they wrote); A only inside Silo's own SQL builder,
where Silo writes the statement.

**Meanwhile:** B is built: the refusal says "write a pivot as sum(case when … then … end) for each value".

Not answered on 22 December, when the rest were. B stays as built.

### D-23. Which REST catalog: Apache Polaris or Lakekeeper (ENG-690, D-10)

Both were measured against the engine on 22 December (docs/siloDataSilo.doc.md, "The REST catalog measured"). Both:
- work with the engine;
- give it short-lived credentials for one table at a time, where the store has STS;
- refuse conflicting writes cleanly;
- run with no route out.

The differences:
- **Polaris** is an Apache Software Foundation project backed by several companies. It is larger: 1.18 GB image,
  about 250 MiB of memory. It needs two settings to work with MinIO's STS (no role ARN, a content grant).
- **Lakekeeper** is smaller: 304 MB image, about 40 MiB of memory. It keeps its catalog in the Postgres Silo already
  runs, and needed no workaround. It is one company's project.

**Recommendation: Lakekeeper.** On-site and air-gapped installs and dedicated cells favour the smaller service on the
Postgres Silo already runs and backs up. The risk is its single maintainer. Both speak the same protocol and keep
tables' metadata in the store, so a later swap is possible.

**Meanwhile:** nothing is built; D-11 (format per database) and D-12 (point-in-time reads) follow the pick.

### D-21. How long a Data Silo export is kept (ENG-703)

An export's Parquet files sit in Silo's own object storage until the person downloads them.

- **Now:** kept for seven days after it is made (`DATA_SILO_EXPORT_KEPT_DAYS`), then removed; the export's row stays and
  says so, and it can be made again at any time.
- **Why seven:** it keeps Silo from holding a second copy of the data for long, at Silo's cost, while giving the person
  a week to download it. The organisation export is kept with no limit.
- **Alternatives:** longer, or until the person removes it; or counted against the storage allowance.

Built and tested; changing it is a setting.

### D-22. How many workload groups one Data Silo engine holds (ENG-692, D-20)

Shared cells now share a group per plan; dedicated cells and on-site installs give each organisation its own, and
staff can give a large shared-cell customer its own.

- **Now:** at most 24 groups per engine (`DATA_SILO_MAX_GROUPS`): the engine's own, the three plans' and twenty
  organisations' own. Past that an own group is refused in words.
- **Measured:** each group costs every backend about 84 threads and 5 MB as the engine makes it (a 4 GB backend failed
  at about 250); twenty own groups are about 1,700 threads and 100 MB.
- **To confirm:** the number, once measured on the cell's own hardware before launch.

Built and tested; changing it is a setting.

## Made overnight on 21–22 December: please confirm or change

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
