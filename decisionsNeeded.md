# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed newest first within each part. Answered ones move to the design doc they belong to, and their entry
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
