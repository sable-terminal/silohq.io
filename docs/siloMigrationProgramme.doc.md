# Silo migration programme: check and load (D436 to D438)

Tommy, 12 December 2026, asked how a company going through a merger would move millions of records from many systems
into one, and told what Silo lacked for it:

> add these There's no ready-made reconciliation report comparing counts and totals between the old systems and the
> new one. Silo writes through each system's normal interface, at the rate that system allows. I found no code using
> the bulk loaders that ERPs and CRMs provide, so loading millions of rows through Silo would be slow.

## What a migration needs from Silo

A merger keeps its old systems while it moves to one: Silo already connects them all, maps them to one model and finds
the same customer or supplier in each. Two building blocks were missing, and both are general: nothing here names a
system, and every system Silo connects gains them through its manifest.

1. **Checking a move (D436)**: whether everything in the old systems arrived in the new one, and arrived right. Counts
   and totals on each side, per group (currency, status), and record by record: in the old system and not the new one,
   in the new one and from no old one, and arrived with a different value.
2. **Loading in bulk (D437, D438)**: writing a whole system's records into another through the target's own bulk
   interface (many records a request, or an import job it runs), at the size of a merger: millions, resumable,
   approved once as a whole, every record's outcome kept, and checked by D436 when it ends.

## Principles

- **The systems' own records, side by side.** A check compares each system's records as that system holds them
  (its connection's object, by its own field names), not the merged objects of the ontology, where a customer in both
  systems is one object. A side reads as the person who runs the check, and only a person who may read every side runs
  it.
- **Counted where the data is.** Counts and totals are asked of each system (its own aggregate, through the manifest's
  pushdown); where a system cannot count, Silo counts what it reads within the engine's bound, and says when it cannot.
  Records are compared page by page, each page asked of the system by its key, so no system is read whole at once.
- **Bounded, never truncated.** What cannot be read whole is said, with why; a check never reports a partial count as
  the count.
- **What Silo keeps.** Keys and figures, never record values (as resolution keeps keyed hashes, spec 23.3). A check
  keeps its counts and totals, and the differences it found as the identifiers of the records that differ and the
  names of the fields that differ (up to 100,000 a run, the newest five runs a check), readable by whoever may read
  every side, deleted with the check. A difference's values are read from both systems when a person opens it, as
  that person. During a run Silo holds each record's key and identifier and hashes of the values it compares, and
  drops them when the run ends.
- **A load is one governed write.** Approved as a whole under the target connection's approval policy (a new approval
  subject, `bulk_load`, by its row count and risk), recorded, stoppable, resumable, and every record's outcome kept
  (its new identifier, or why it failed). What it created can be withdrawn where the target deletes.
- **Each stage ships with its pages**, usable by someone who has never done a migration (docs/siloUiWalkthrough
  standard): what to choose, what happens next, what went wrong and what to do.

## Stages

| Stage | What | Status |
|---|---|---|
| D436 | Migration checks: the definition (old systems, new system, how a record finds its match, totals, fields compared), runs as background jobs, the report and its differences, a page | Built 12 Dec: resolution service (`migrationChecks.service.ts`), `migration.check` (members), Connections, Migration checks; tests/services/migrationChecks.test.ts, app/web/tests/migration.test.ts |
| D437 | Bulk writes in a manifest: `writes.bulk`, many records a request (`batch`) or an import job (`job`: create, upload, close, wait, results), for REST; SQL loads through its ordinary writes a transaction at a time; each record's outcome read back | Built 12 Dec: connect-runtime `bulkWrite` (steps batch, start, check, results), the credential service's plain bodies (CSV, lines of JSON); tests/services/bulkWrites.test.ts |
| D438 | Load runs: from a system's records into another's, by a field mapping, create or upsert; approved as a whole (`bulk_load`), checkpointed, rate-limited by the target, failures kept, then the migration check run; a page | Built 12 Dec: actions service (`bulkLoads.service.ts`), the approval subject `bulk_load`, Connections, Bulk loads; tests/services/bulkLoads.test.ts, app/web/tests/loads.test.ts |

## D436 as built

- **Where**: the resolution service (it reads keys across systems as the person asking already), tables
  `ontology.migration_checks`, `migration_check_runs`, `migration_check_differences` and, for a run alone,
  `migration_check_keys` (unlogged, deleted as the run ends). Permission `migration.check`, held by members; a check is
  seen, run and opened only by someone who may read every system it compares and every field it reads in full (a field
  policy that masks, redacts or denies one refuses the check, since the check would show it). Only its maker changes or
  deletes it.
- **Counting**: one aggregate read per side (count, and the sum of each total, grouped where asked), computed by the
  system where its manifest pushes aggregates down and by connect-runtime otherwise, within the engine's bound
  (`connect.rows_per_source_step` beyond it: said as "holds more records than Silo reads at once").
- **Reading**: in key order, 10,000 records a request (halved where a response would pass its bound), each request from
  the last key read (`gte`, records held once by identifier); records with no key counted apart. At most 10 million a
  system; a system that cannot be read whole stops record-by-record comparison for the run, which says why.
- **Comparing**: in Postgres, by hash (nested loops off, for the run's transaction: the keys are written moments before
  and have no statistics), with a 20-minute statement bound. Measured: 12,000 records a side compared in about 0.2 s.
- **Matching**: by key, with a prefix per old system. Where the new system holds one record for several old ones (two
  companies' records of one customer merged), only the one whose key it keeps is matched; the others show as not in
  the new system. Matching through resolution (the same Silo object) would follow.

## D437 as built

- **Declared, never written per system**: `writes.bulk` on a REST object, a batch or a job. Silo's reference (`ref`)
  travels with each record (in the batch body, or as a column of the upload) and each outcome is read back by it:
  applied with the system's identifier, failed with its reason, or unknown where the system never said.
- **A job's steps are separate calls** (start, check, results), so a load waiting on a long job keeps the job's id and
  carries on after a restart, never uploading twice.
- **Never sent again blindly**: a batch the system refused for now (429) is sent again; one that failed after the
  system may have taken it leaves its records unknown, for the load to read back before trying them again.
- **Checks first**, as every write: the connection active with writes earned, the operation declared, the records
  within the declared size, every field the object's, the manifest's value check (a record it refuses is not sent).
- **Budgets**: a call waits up to four minutes; the bulk expressions may take 10 seconds and 5 million steps (a page's
  are 100 ms), since one reshapes every record of a batch or a job.
- **SQL** loads through its ordinary writes, up to a thousand rows a transaction, under the grants actions signs.
- **Written by Silo's AI (D439, 12 Dec)**: see below.

## D438 as built

- **Made, counted, approved, started**: a load is checked against both systems as the person asking (the source read
  and every field it reads in full, the target written, its writes earned, mutation.propose there), counted on a
  background job, and given an approval chain whose subject is the load (`bulk_load`), resolved under the target
  connection's policy as a change of that many records (its floors; with no policy the bulk guardrails, two approvers
  at 100 records or more), decided by people holding mutation.approve on the target, never the asker, on the hash of
  the load as counted. Approved, a person starts it from its page (the asker, or one holding mutation.execute there):
  members act only within a live session, and an approval can come days later, so the load runs in the starter's.
- **Running**: the source read in key order, a page at a time (records with no key are counted and not loaded),
  each record mapped (a field, a fixed value, or a pattern such as `A-{cust_no}`, with old codes mapped), and sent
  through the target's batch or import job (D437), or its ordinary writes: a SQL target a transaction of up to a
  thousand rows under a grant signed for exactly its statements (`actionKind: bulk_load`), a REST target without a bulk
  interface 200 at a time. After each page it keeps the last key sent and the records of that key already sent, and a
  job the target is still running, so carrying on after a stop (a session that ended, a lost worker) sends nothing
  twice. A record the target never answered is unknown, kept, and never sent again blindly.
- **Kept**: counts, and up to 100,000 records not written for certain with the target's reason (which may quote a
  value, as a receipt keeps values; deleted with the load). A migration check it names runs when it ends, as the
  person who asked, and the page links to what arrived.
- **Since built**: loading only what a check found missing (ENG-558), withdrawing what a load created (ENG-557), and
  finding what is already in the new system through the organisation model (ENG-559), below.

## Loading only what a check found missing (ENG-558, 15 Dec)

After a first load and its check, the records the check found in an old system and not the new one (the ones the new
system refused, say) are loaded on their own, once what kept them out is put right, instead of loading everything again.

- **Asked for from the check**: a run's report says how many are not in the new system and offers, for each old system,
  "load the missing ones from" it. The load's form opens filled in: from that system, into the new one, the same check
  to run when it ends, and a note that it takes only those. A person fills the fields as for any load.
- **Checked as the person asking**: the run finished, of the check as it is now (one changed since asks for a new run),
  with the load's source among its old systems and its target as the new one. The person reads the check's differences
  as they read any check (every system it compares).
- **Read by their identifiers**: in the order the check kept them, a page of identifiers at a time (a list filter of up
  to 1,000, by the field the check named them by), within the load's own filters. Where it has got is the last
  difference sent, so a restart carries on from there. Counted and approved as their number, not the source's.
- **Said on its page**: "only the records its check found missing"; records the check listed that the system no longer
  has (or that the filters leave out) as "No longer there"; and, where the check kept only some of what it found (more
  than 100,000 differences), that the check should be run again after it.
- Tests: tests/services/bulkLoads.test.ts (the 25 the ERP refused, put right, loaded on their own; the check then finds
  none missing), app/web/tests/loads.test.ts (from the check's report to the load done, in a browser).

## Withdrawing what a load created (ENG-557, 15 Dec)

A load that went wrong (the wrong field mapped, the wrong records chosen) is taken back out of the new system.

- **Kept as it loads**: a load that creates keeps each record it created by the identifier the new system gave it
  (`action.bulk_load_created`; identifiers only, deleted with the load), from its batch's answers, its import job's
  results or its ordinary writes. A record the system created without saying its identifier is counted, not kept. An
  upsert keeps none: it cannot tell a record it made from one it changed, and withdrawing would delete records that were
  there before it.
- **A withdrawal is a load of its own** (`withdrawBulkLoad`; `withdraws_load_id`): asked for from the load's page once it
  has stopped (done, cancelled or stopped), counted as what it created, approved as one write of that many records under
  the target's policy (its hash names what it withdraws), started by a person, carried on from the last record deleted.
  Each record is deleted through the new system's own delete, a page at a time (a SQL target a transaction at a time,
  under a signed grant); one not deleted for certain is kept with why. Refused where the system does not delete, for an
  upsert, and while another withdrawal of it is open or done. A load being withdrawn is not carried on.
- **Said plainly**: the withdrawal's page says "Deletes from the new system what its load created", counts what it
  deleted, and links to its load; the load's page says it is being withdrawn, or was, and links to the withdrawal. A
  record deleted is deleted however it has changed since it was loaded; the confirmation says so before it is asked for.
- Tests: tests/services/bulkLoads.test.ts (the 25 loaded on their own, withdrawn: counted, approved, deleted through the
  ERP's delete; the sales cloud, which does not delete, refused), app/web/tests/loads.test.ts (from the load's page to
  the withdrawal done, in a browser).

## D439: Silo's AI writes the bulk interface

Tommy, 12 December 2026: "it should do this now" (that the AI writing connectors adds the bulk interface).

- **When**: every connector the AI writes from documentation, after its reads, guides and setup steps; and a rebuild
  (Read it again) of one it wrote, which now also keeps each object's writes (a person's, a bulk interface) rather than
  dropping them.
- **From what**: the documentation's pages whose addresses or words say bulk, batch or import, and those they link to
  (the writer may ask for one more it was offered). A system whose pages show none is said so, and loads write its
  records one at a time.
- **Checked before kept**: every word of every path it names must be in those pages (placeholders and versions aside),
  and the whole manifest must hold with it, its expressions compiled. No host, secret or path from memory.
- **Only a bulk interface**: the AI still adds no ordinary write (adding one stays a person's), so its bulk interface
  sits beside the writes a person or an OpenAPI description gives.
- **Tried before used**: the write test, given a test record, now also writes it through the object's bulk interface,
  reads it back and removes it (`bulk_create`, `bulk_undo`). A load uses a bulk interface only where the target's latest
  write test on its current version passed `bulk_create`; otherwise its ordinary writes, or it is refused saying the
  bulk interface needs its write test.
- **Found on the way**: JSONata gives a single record's list as one object, not a list; the writer is told to bracket
  lists, and a one-record write test would catch one that is not.
- **An upload's columns** can be named as the system names them (`upload.names`).
- **Walked on HubSpot's own reference (12 Dec, test Silo, no HubSpot account)**: the first run found none, because
  the reference links to every kind of record's batch pages and those of other kinds were read first. Pages are now
  ranked by fit (the connector's own kind in the address first, then bulk and create words). The second run wrote
  Contacts' batch create, `POST /crm/v3/objects/contacts/batch/create`, up to 100 records a request. Not yet tried by
  a write test against a live HubSpot account.

## D440: Silo's AI writes the ordinary writes too, and the scopes they need

Tommy, 12 December 2026: "yes" (that the AI also writes each kind of record's create, change and remove, so a load
into a connector it wrote can pass its write test). Spec amendment: docs/siloSpecAmendments.doc.md (D439, D440).

- **When and from what**: as D439, just before it: every connector written from documentation, and "Read it again"
  for records that have no writes. The pages are the documentation's own about each kind of record and those they link
  to whose addresses name one or say create, update or delete (batch pages are the bulk interface's, ranked last).
- **Checked before kept**: every path's words in the pages; a create names no record, a change or removal names one
  (`{identifier}`); the manifest holds with it. At most 100 records a write (an admin may raise it).
- **Write scopes**: written per way of signing in, only those the pages name; asked for only by a connection allowed to
  write (Tests, Writes: "Allowed to write to …"), which is then told to sign in again, or give a new token, so the
  system grants them. The write test waits until it is allowed where the system needs a write scope.
- **Tested**: a fake provider's pages and a fake model (tests/services/toolPages.test.ts), the scopes through "Set it up
  for me" (provision.test.ts) and the page in a browser (app/web/tests/loads.test.ts).
- **Walked on HubSpot's own reference (12 Dec, test Silo, no HubSpot account)**: from its contacts reference it wrote
  create `POST /crm/v3/objects/contacts`, change `PATCH /crm/v3/objects/contacts/{identifier}` and remove
  `DELETE /crm/v3/objects/contacts/{identifier}`, each body putting values under `properties` by HubSpot's names
  (firstname, lastname, mobilephone), and the write scope `crm.objects.contacts.write` beside the read one; then the
  batch create (D439). Not yet tried by a write test against a live HubSpot account.

## Finding what is already there, through the organisation model (ENG-559, 15 Dec)

Two companies' systems hold many of the same customers under different keys. A load from the second must not create a
customer the new system already holds from the first.

- **Asked for on the form**: for a load that creates, "If it is already in the new system": created anyway (as before),
  updated there, or left as it is.
- **The same thing, as Silo already knows it**: an object type of the organisation model that both systems' records
  belong to (resolvable), each of its match keys mapped in both. Refused, saying why, where there is none, a match key is
  not read from both, or (to update) the new system does not update.
- **Read once, as it starts**: the new system's records, in order of their identifier, a page at a time, each resolved by
  the resolution service (its normalisations and confirmed rules, the entity graph written as for any read) and kept by
  the Silo object it is (`action.bulk_load_matches`; identifiers only, deleted with the load). A stop before it finishes
  reads it again. Each page of the old system's records is resolved the same way: a record that is an object the new
  system holds is updated there (its ordinary partial update, before the page's new records are sent, so a restart
  updates it again rather than creating it) or left as it is; the rest are created.
- **Counted apart**: how many the new system held when it started, how many were updated, how many left. Only records
  it created are kept for a withdrawal: one it updated is never deleted by withdrawing the load.
- **Limits**: what the new system gains after the load starts is not in its index (a second load reads it again); two
  records of the old system that are one object, in the same load, are both created; a new system that cannot sort by
  its identifier is read within the engine's bound, and a load past it stops, saying so. A migration check still matches
  by key; matching a check's records through the organisation model would follow.
- Tests: tests/services/bulkLoads.test.ts (nine customers already in the ERP by email updated in place, a new one
  created, then all ten left; none twice), app/web/tests/loads.test.ts (chosen on the form, left as they were, only what
  the ERP lacked created, in a browser).
