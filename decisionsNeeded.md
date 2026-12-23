# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are recorded in section 8 of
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

### D-24. How an on-site install reaches the customer's own systems (ENG-702)

The cell never reaches a private address except through the Silo Agent or a private link (production refuses
`CONNECT_EGRESS_ALLOW_PRIVATE`), and private links are added by Silo staff, for Enterprise organisations. On a
customer's premises every system the install should read is on a private address.

- **A.** As now: on site, systems are reached through the Silo Agent (run beside the install, or where the systems are),
  or through private links staff add.
- **B.** The install's own operator names the customer's networks in its configuration (for example
  `CONNECT_SITE_NETWORKS=10.20.0.0/16,…`), and the install reaches systems there directly. Its own networks stay
  refused, and nothing else changes.
- **C.** B, but each organisation's admins name its ranges on the page, as staff name private links.

The same rule holds for the cell's own calls to the customer's identity provider. Single sign-on by OpenID Connect
fetches the provider's keys and tokens through the cell's egress, so an internal provider (ADFS, Keycloak, Entra on
premises) is refused on site, with or without the agent. SAML is not affected: its exchange goes through the person's
browser.

**Recommendation:** B. An install on the customer's own premises sits on their network, so the agent's hop adds a
component without adding protection, and the operator who installed it is the one who knows its networks. B also opens
OpenID Connect against the customer's own provider on site.

**Meanwhile:** A, which works today for systems: the agent reaches them on site. On site, single sign-on against an
internal provider works by SAML only. Nothing is built for B.

### D-25. Whether VPC-to-VPC carries people and tools into the cell, or only Silo out (ENG-702)

A private link today carries Silo's connections out to systems in the customer's VPC. People, their tools (the Data
Silo's proxy, ENG-693) and webhooks from the customer's systems still reach the cell at its public address.

- **A.** Out only, as now.
- **B.** In as well: the customer reaches the cell over the link (a private endpoint into the cell, with its own
  hostname), for people, tools and webhooks. On a dedicated cell this can be the cell's only way in. On a shared cell it
  is a per-organisation entry beside the public one.
- **C.** B on dedicated cells only, A on shared cells until a customer asks.

**Recommendation:** C. A dedicated cell can be private end to end with no change to how a shared cell works. A
per-organisation private entry into a shared cell means the gateway accepts a second origin for that organisation,
which is worth building when one asks.

**Meanwhile:** A. Nothing is built for B.

### D-26. The admin portal on a self-managed install (ENG-702)

The admin portal signs Silo staff in through Silo's staff identity provider. An air-gapped install cannot reach it, and
on site the portal's egress refuses the private address an internal provider would have.

- **A.** On site, the portal signs in the customer's own operators through their identity provider (its private
  address allowed for that one configured issuer), and Silo staff act only when the operator lets them in.
- **B.** No admin portal on a self-managed install: staff work through bundles and the customer's operators, by
  procedure.
- **C.** Silo staff's own identity provider reachable from the install (connected installs only).

**Recommendation:** A, as the install is the customer's: their operators run it, and the existing break-glass and
operator-access rules still hold Silo staff out unless let in.

**Meanwhile:** as built. The portal reaches only a public identity provider, so on an air-gapped install it cannot sign
anyone in. Recorded in docs/siloDeployments.doc.md.

### D-27. When an Iceberg table's deleted rows leave the store, and whether Iceberg becomes the default (ENG-690)

D-11 kept the engine's own tables as the default until deleting rows of an Iceberg table was shown to remove their
bytes. That is now shown locally: Silo rewrites the table, expires its history and deletes the files it no longer
names (11 files in 444 ms on the test table; docs/siloDataSilo.doc.md). Removing them takes the table's history before
then with it (reading as at an earlier time), and a query reading the table at that moment may need running again.
Rows a tag or branch holds stay until the tag or branch is removed.

When it runs:

- **A.** After every delete or update of an Iceberg table, at once: deleted means gone, history is lost each time.
- **B.** Nightly, keeping a set window of history (for example 7 days), with "remove now" for an erasure request.
- **C.** Only when someone asks (an owner's "remove deleted rows now"), history kept otherwise.

And the default for a new database:

- **i.** The engine's own tables stay the default; Iceberg chosen where time travel or clones are wanted.
- **ii.** Iceberg becomes the default.

**Recommendation:** B with i. A window keeps reading as at an earlier time useful, the nightly run bounds how long
deleted bytes stay, and "remove now" answers an erasure request at once. The engine's own tables are faster for
grouped sums (17–37 ms against 33–58 ms measured) and load in bulk, which Iceberg databases do not yet, so they stay the
default until those are built.

**Meanwhile:** the removal is built and tested but nothing calls it; Iceberg databases keep their full history, and
the engine's own tables stay the default.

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
