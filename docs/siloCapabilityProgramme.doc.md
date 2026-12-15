# Silo capability programme: closing the scenario and data gaps

Written 27 November 2026, from Tommy's instruction after the five Foundry scenarios were checked
against the code (NHS theatre scheduling, Airbus join-up quality, sanctions and KYC screening,
shop-floor failure response, reinsurance threshold routing): "fix all the gaps. it needs to be
uber powerful and reliable. If fuzzy matching is not the absolute best way to possibly do this do
not do it it has to be powerful AF", then "also geospatial data and any other data a customer
might need must be accounted for", with Foundry's six data modalities as the measure.

Each item below is one decision (D303 onwards), built and tested in order, committed on its own,
recorded in `siloDatabaseDesign.doc.md` and, where it changes the specification, in
`siloSpecAmendments.doc.md`. Nothing here is claimed to a customer until its item is done.

## Where Silo stands against the six modalities

| Modality | Today | Gap |
|---|---|---|
| Structured | SQL (Postgres, MySQL, SQL Server, Oracle, Snowflake, Databricks, BigQuery), OData (SAP), REST, GraphQL, SOAP, SFTP (CSV, fixed width), Excel; Parquet in Siloes | Avro, Iceberg tables, a map data type |
| Semi-structured | JSON (REST), XML (SOAP only), CSV over SFTP | JSON, CSV and XML files over HTTPS; NDJSON; Avro; HL7v2 messages |
| Unstructured and media | Files and media sets (images, video, audio, PDF), facts from bytes, links to objects | text out of documents (PDF, Word, PowerPoint, email), OCR, transcription, search over their text, clause comparison |
| Time series and IoT | OPC UA and MQTT through the agent, Cron change triggers, analysis by calendar unit | a time-series property backed by historians and a series store, window queries, downsampling for charts |
| Geospatial and raster | geopoint and geoshape types; map layouts and tiles in the canvas | spatial filters (distance, area, bounding box) pushed to each database; coordinate systems (WGS84, British National Grid, UTM, MGRS); GeoJSON, KML/KMZ, GPX, Shapefile, GeoPackage; raster (GeoTIFF, NITF, JPEG 2000) and elevation |
| Ontology | objects, links, Actions, entity resolution, approvals, Crons, simulations, models | name screening; approvals by value; predictions as triggers |

## The order since 28 November 2026

Tommy, on the defence scenarios: "we cant keep building for specific scnarios if we are to cover
every industry ... how do we automate that thats the entire point of silo". So no item below is a
scenario's feature. Scenarios break down into patterns that recur in every industry (what a
failure reaches; demand netted against supply over time; capacity over time against a threshold;
eligibility that expires; ranking and choosing; optimising a plan under constraints; propose,
approve, write back, verify and undo; watch and trigger), and Silo builds the general building
blocks those patterns need, which the AI FDE then assembles for each customer, as Palantir's
forward-deployed engineers assemble Foundry's with code.

The order is now: D308 and D309, then the building blocks (D319 to D324), then the AI FDE as a
use-case compiler (D325), then the remaining data items (D310 to D318) and the copies and
connector items (D326, D327). The building blocks:

17. **D319 Richer pipelines** (done). Steps any analysis needs: a date range expanded into a series (a
    window into its weeks), running totals and window calculations (rank, lag, moving average),
    joins as of a time, and recursive traversal (a bill of materials exploded to every level).
    A pipeline's output is an object type built from the customer's data, as Foundry's
    transforms are.
18. **D320 Computed values everywhere** (done). An Action's values, and a Cron's, worked out per record
    (each record its own quantity, its own replacement); relative time in questions ("in the
    next 30 days"); totals and extremes across links (the earliest run-out over a programme's
    parts).
19. **D321 General what-if** (done). A scenario branch recomputes any measure, question, function or
    pipeline over its hypothetical state, stepped over a horizon (week by week), with thresholds
    flagged, and the dependency walk's buffers and edge kinds taken from each object's own data
    (its stock cover, whether it is single-sourced).
20. **D322 Optimisation** (done). Decision variables, constraints and an objective declared over the
    ontology and solved by an embedded solver; the plan it finds is staged Actions in a branch,
    approved as any change is. Scheduling, allocation, staggering and quantities, for any
    industry.
21. **D323 Sandboxed code** (done for pipeline and notebook steps; Tommy: "Yes go with the
    sandboxed code thing"). Pipeline steps in TypeScript or Python run in WebAssembly engines: no
    network, file or host environment, the same input always the same answer, bounded in time and
    memory, saved with the pipeline it belongs to. What the building blocks cannot express is
    written, by a person or the AI FDE. Not built: named functions with their own versions,
    callable from Action rules and computed values (they wait until the AI FDE needs them).
22. **D324 Version and range matching** (done). Versions compared as versions (semantic, PEP
    440, Debian, Alpine, RPM, Maven, RubyGems, generic) and ranges matched ("below 2.4.7",
    ">=1.2 <2", "[1.0,2.0)", "^1.2"), as expression functions wherever CEL runs (pipeline steps,
    object set filters, Action rules, Crons), so advisories meet deployed software; the advisory
    checks order Maven, RubyGems and RPM ecosystems too.
23. **D325 The AI FDE as a use-case compiler** (done: pipelines, then apps, Actions, Crons, a replay and the model). A person describes a use case in their own words;
    the AI FDE breaks it into patterns, checks the connected data can support it and names what
    is missing, and asks the people who know the business what it cannot know ("how is lifetime
    demand worked out?", "is this figure right for last quarter?"), waiting for their answers,
    before it builds anything: then every piece on a branch (types, links, pipelines, functions,
    code, scenarios, optimisations, Actions with their approval policies and undo, Crons, apps),
    verified (tests of each function, a replay against history, a reconciliation with figures the
    customer knows, writes tried in the sandbox) and presented stage by stage for approval.
    Built: the description compiled into building blocks with its gaps named and every name
    checked against the ontology; questions put to people (passed to whoever knows, who is told)
    and waited on; pipelines drafted from the answers (any step, code and optimisation included),
    run over the live data, a failing draft sent back once with why; each figure the pipeline
    computes put to a person, a wrong one sending it back to be built again with what they said;
    then each pipeline proposed with the answers as evidence and saved as the person who accepts
    it. Built since: an app that tracks it and Actions that fix it (D416); a Cron that tells people
    when records meet its conditions, written by Silo from the draft's conditions, counted against
    the data now and proposed notify-only (ENG-610), and replayed against the history Silo holds (its
    set as it stood at the start of each of the last 30 days, read from the Warehouse, the condition
    judged as a run would: "it would have told you on 4 days"; said, not refused, where no history is
    held) (ENG-611); and the object types and links it needs for records a connected system holds
    that the model lacks: drafted from the systems' structure (never a value), checked (fields real,
    data types from the fields, links only by declared keys), and proposed by the Ontology principal
    as the derivation's decisions corrected to the draft, each accepted as the person deciding, who
    holds ontology.confirm (ENG-612). What is built on new types comes in the next build, once they
    are accepted.

After the data items (D310 to D318):

24. **D326 Copies where the customer keeps them** (ENG-362). Copies stay optional (a Silo is made only when
    someone chooses one). A Silo's copy may be held in the customer's own cloud account or data
    centre (their bucket, warehouse or database), reached over a private VPC-to-VPC link from a
    hosted cell, as a self-managed install already keeps everything on site. The design, decided
    with Tommy on 14 December 2026, follows the list.
25. **D327 Screen scraping** (Tommy: "add screen scraping for worst case"). For a system with no
    API, database or file to read or write: a recorded, versioned browser session run by the Silo
    Agent on the customer's network, its reads and writes verified like any connector's, its
    login sealed as every login is. Used only where nothing else reaches the system.

## The items as first ordered (27 November 2026)

1. **D303 Approval by value** (done). An approval policy may carry a condition (CEL over the mutation's
   parameters, each target's values before and after, and its row count), and applies only where
   it holds: "an amendment over £1m also needs a senior underwriter". The approver sees the values
   the condition read. Closes the reinsurance routing without two Action types.
2. **D304 Standing approvals** (done) (Tommy: "Standing approvals"). A named person, holding the
   approval the writes would need, approves a rule once: which Action type, under which Cron,
   within which limits (a CEL condition over the same facts as D303, a cap on rows and on writes
   a day), until when. A write the Cron proposes inside the rule is approved under it, recorded
   with that approval and its approver; outside it, it waits for a person as now. Physical
   Actions never run under a standing approval. A rule is revoked at once by its approver or an
   admin, and lapses at its expiry.
3. **D305 Predictions as triggers** (done). A Cron condition on a published model's predictions over the
   watched set: a class predicted, or a score over a threshold, at a confidence. "Predictive
   failure" becomes a model, not only a threshold.
4. **D306 Files over HTTPS** (done). The REST engine reads CSV, TSV, NDJSON, XML (no DTDs, no
   entities) and fixed-width bodies as well as JSON, gzipped or from a zip, with ceilings on
   size. Sanctions lists (OFSI, UN, OFAC, EU) and other published feeds connect directly.
   Skipping an unchanged feed moved to D312, where a stored copy exists to compare against.
5. **D307 Name screening** (done). Not one fuzzy algorithm: the layered method screening engines use,
   inside Silo's existing probabilistic matcher. Names are normalised (Unicode, accents, case,
   punctuation, honorifics) and transliterated (Cyrillic, Greek, Arabic, Hebrew and others to
   Latin by recognised schemes), parsed into typed parts (given, family, particle, initial), and
   compared part by part with the best one-to-one alignment, so order does not matter and a given
   name never matches a family name. Each part pair is graded by several measures (exact,
   culturally equivalent by dictionary such as Mohammed and Muhammad or Alexander and Sasha,
   phonetic by Double Metaphone, Jaro-Winkler for spelling, initials), weighted by how rare the
   part is in the population (a shared rare surname counts for more than a shared common one).
   The graded name comparison joins the secondary identifiers (date of birth, nationality,
   jurisdiction, identifiers) in a Fellegi-Sunter model whose weights are learnt by EM from the
   data and corrected by analysts' decisions. Every score explains itself part by part. A
   screening run matches one type's objects (customers, owners) against another's (a sanctions
   list) and raises each candidate as a finding with its probability and evidence; those under a
   floor the organisation sets are cleared under a standing approval (D304). A labelled test set
   measures recall and precision, recall first.
6. **D308 HL7v2** (done). A protocol engine for HL7 version 2: messages parsed and written in ER7 with
   its escapes, fields addressed as `PID-5.1`, sent over MLLP through the agent inside the
   hospital's network with acknowledgements checked (AA, AE, AR), and inbound feeds (ADT, SIU)
   received into a Silo so their state can be read. Bookings write back as SIU messages.
7. **D309 Push to tablets without an app** (done). Silo's web client installs as an app (a web app
   manifest and a service worker) and receives Web Push (VAPID, encrypted per RFC 8291), so a
   technician's tablet gets the notification with its link.
8. **D310 Geospatial** (done; Databricks spatial filters are computed in Silo, not pushed down,
   until its spatial functions are confirmed; tracks are drawn whole, not yet stepped with the time
   control). Spatial filters (within a distance of a point, inside an area, inside a
   bounding box, intersecting a shape) in plans, pushed down to PostGIS, SQL Server, Oracle,
   MySQL, Snowflake, BigQuery and Databricks, evaluated in Silo where a source cannot; geometry
   read from GeoJSON, WKT and WKB; coordinates converted between WGS84, Web Mercator, British
   National Grid, UTM and MGRS; GeoJSON, KML/KMZ, GPX, Shapefile and GeoPackage files imported;
   positions over time drawn as tracks.
9. **D311 Time series** (done: the time-series property, windows, charts, SQL and REST
   historians (PI Web API by manifest, tested against its shape rather than a live server),
   OPC UA history through the agent, the series Silo with hourly and daily roll-ups, and Crons;
   OPC UA processed (aggregate) history and REST historians' summary endpoints are not used:
   Silo reduces raw values itself). A time-series property whose points come from a historian (OPC UA
   history, PI Web API and similar over REST, a SQL table) or a series Silo (Parquet by series
   and time, with roll-ups), queried by window (average, minimum, maximum, last, count),
   downsampled for charts so a billion points draw as a line, and watched by Crons.
10. **D312 Files from where they live** (done: folders on SFTP servers and file shares, and cloud
    drives and buckets declared in their manifests (S3 by a SigV4 expression), sync into media
    sets; virtual media sets read a listing where it sits; feeds are fetched conditionally; an
    upload on a record's page links at once. Not yet: Microsoft Graph's file content, served by
    redirect, which Silo's egress never follows; drives and S3 are tested against fakes, not the
    live services). Feeds and files are fetched with conditional requests
    (ETag, Last-Modified) and a content hash, so what has not changed is not read again. The agent syncs folders on shared drives and servers
    (new and changed files only, by size, time and hash, on a schedule) into media sets; cloud
    drives and buckets (SharePoint and OneDrive through Microsoft Graph, Google Drive, S3, Azure
    Blob, Google Cloud Storage) sync the same way over their APIs; a virtual media set reads a
    large bucket where it sits without copying it. An upload on a record's page attaches the file
    to that object at once.
11. **D313 Documents** (done: text read as each file is stored, OCR offline on the cell (English
    bundled; other languages' models are the cell's to provide), kept beside the file with its
    Silo's markings, searched by a blind index in Files and cited by Ask under the asker's access;
    clause comparison reads the same kept text in D314. Files stored before D313 have no text until
    stored again). Text out of Word, PowerPoint, Excel, email (EML and MSG), HTML, RTF and
    PDF, OCR for scans and images, run as each file arrives (synced, uploaded or attached), kept
    with the file's markings, searchable, and usable by Ask and by clause comparison.
12. **D314 Clause comparison** (done: clause libraries kept under Ontology; a twelfth detector compares
    each contract linked to an object with its library, word by word, and raises missing, changed and
    added clauses as findings that an approver reads beside the change; clause headings are read as
    people number them, so a contract laid out without numbers or capitals in its headings is read as
    one clause). A clause library per document kind; a contract split into
    clauses, each aligned to its standard clause and compared word by word; missing, changed and
    added clauses raised as findings and shown to an approver beside the change.
13. **D315 Point clouds and metrology** (done: the five formats read, PLY, LAS, LAZ and E57 kept in media
    sets; a scan aligned by its part's datums or a best fit; planes, holes, cylinders and spheres
    fitted and checked for true position, size, form and orientation; mating parts' gaps and shims at
    each fastener; results written as rows to an Import Silo the customer maps to objects linked to the
    part; the scan drawn coloured by deviation. Not yet: full ASME Y14.5 feature control frames
    (material condition, datum shift, surface profile), comparison against a CAD surface, scans over
    25 MB or past 2,000,000 points a run without thinning; text clouds (XYZ/PTS) are read but not kept
    in media sets). PLY, XYZ/PTS, LAS, LAZ and E57 scans read into a media
    set; a scan aligned to its part's datums; features fitted (planes, holes, cylinders) and
    compared with their nominal positions and tolerances; mating parts compared feature by feature
    to give the gap at each fastener and the shim each needs before the parts meet. Results are
    objects linked to the part, so Crons and Actions act on them; the 3D view colours the scan by
    deviation.
14. **D316 Raster and elevation** (done: GeoTIFF and NITF (uncompressed or JPEG 2000) kept in media sets,
    tiled for the map on arrival and drawn over the base map; elevation at a point and along a line
    with its profile. Not yet: NITF's other compressions and image segments after the first; rasters
    over 64 megapixels; smoothing or hillshade in tiles). GeoTIFF and NITF imagery (with JPEG 2000) tiled for the map,
    elevation read at a point and along a line.
15. **D317 Avro, Iceberg and maps** (done: Avro and Parquet files and zipped Iceberg tables imported into
    Import Siloes with definitions drafted from their own types; the map data type. Not yet: Iceberg
    tables with row-level deletes, Iceberg read live from a catalog or bucket, ORC). Avro container files, Iceberg tables read through their
    metadata into Parquet, and a map data type.
16. **D318 Audio and video transcription** (done: an audio or video file stored in an import Silo is
    transcribed once the Silo's carve-out is acknowledged, its sound cut into overlapping pieces
    without decoding (MP4, MOV, M4A, WebM, Matroska, Ogg, FLAC, WAV, MP3) and sent through the model
    gateway: Speech-to-Text v2 on Vertex AI in commercial cells, a speech server inside the cell
    behind the OpenAI-compatible API (faster-whisper, whisper.cpp, vLLM) on sovereign and air-gapped
    cells; each word kept once, the transcript searched, cited by Ask and read beside the player, a
    line playing from where it was said; a token per started ten minutes to whoever stored it. Not
    yet: speaker labels, translation, Speech-to-Text's batch API for long audio, AIFF, AVI, MPEG-TS,
    ASF and AMR, a language per recording; recordings over the import's 32 MB file bound), through
    the model gateway on commercial cells and a local speech model on sovereign and air-gapped cells.

## Tommy's decisions (27 November 2026)

- Libraries: "you have approval to add anything you need" (PDF text, OCR, LAZ and JPEG 2000 by
  name). Each is pinned to an exact version.
- Standing approvals: yes (D304).
- Transcription: through the model gateway, and a local model on sovereign cells (D318).

## Tommy's decisions (28 November 2026)

- Building blocks and the AI FDE before the remaining data items; never a feature for one
  scenario.
- Sandboxed code: yes (D323).
- Screen scraping for the worst case (D327).
- Writing back only where a system accepts writes: accepted.
- Copies optional, and storable on site or in the customer's own VPC (D326).
- The AI FDE asks people questions while it builds, so what it builds comes out right (D325).

## Write everything it reads (from 29 November 2026)

Tommy, after asking what Silo connects to and why it cannot write to everything it reads: "make
it write to all of them and tell a user when an undo is impossible. and makr it do everything
mentioned". This replaces 28 November's "writing back only where a system accepts writes": Silo
now writes to every kind of system it reads, and says plainly, before anything runs, when a write
cannot be undone. Decided with him the same day: Silo reads DWG with its own reader, built from
the Open Design Alliance's published specification (no paid licence, no GPL code), and writes
DWG as DXF; and Silo writes every file format it reads where it has data that fits the format.
Recordings and scans are not re-encoded, and an original file is never changed (chain of custody).

Each item is one decision, built and tested in order, committed on its own and recorded in
`siloDatabaseDesign.doc.md`. Nothing here is claimed to a customer until its item is done.

28. **D347 Undo, said before it runs** (done). Every write, from every writer, says in its preview, its
    approval, its receipt and its revert screen whether it can be undone: yes, only partly, or
    no, with the reason in words (the Action type is not revertible; a message once sent cannot
    be recalled; a command has no inverse; a delete cannot be recreated; a file may already have
    been taken; the receipt's values are past retention). A write that cannot be undone needs the
    person running or approving it to confirm, in so many words, that they understand; an
    unattended Cron is refused one unless its standing approval names it.
29. **D348 Actions write through every engine** (done). GraphQL, SOAP, OData (and so SAP) and HL7 v2 have
    write engines, tested through conformance, but the gate an Action passes allowed only REST,
    SQL, OPC UA and MQTT, so no person could write to them. Action types and proposals reach all
    of them; an HL7 v2 message is verified by its acknowledgement and undone only by an inverse
    message, as a command is.
30. **D349 Writes to the cloud warehouses** (done). Snowflake, Databricks and BigQuery written through
    their statement APIs as the other databases are: generated statements, every value bound
    and typed, each update and delete guarded by its prior state and changing exactly the one
    row it names, checked afterwards, and undone three-way. Not one transaction: the APIs give a
    transaction only without bound values (Snowflake) or do not document binding inside one, so
    each record reports its own outcome and the undo statement says so. A warehouse table marked
    as a copy of another system warns that the next load may overwrite the write. Tested against
    stand-ins of the documented APIs, not yet against live accounts.
31. **D350 Files written to SFTP and file shares** (done). A write puts a file in a folder: records
    written in the connection's format, read back to verify (size and hash). Undo removes the
    file while it is still there and unchanged; once it has gone or changed, the undo is
    impossible and says so.
32. **D351 Email sent** (done). An email connection sends messages to the addresses its manifest names,
    built from records, through the cell's mail route. Undo is always impossible, and says so.
33. **D352 EDI** (done). X12 and EDIFACT read (REST file feeds, SFTP and file shares, and imports)
    into records by segment and element, and written as file drops: documents built from records,
    each interchange numbered from the write's keys so a repeat is recognised; undone as a file
    drop is, while the file is still there. Not in it: AS2, and a cancellation document sent by
    an undo (a customer defines an Action type that sends one).
34. **D353 Tables written in every format** (done). Results, object sets and saved views written as CSV,
    TSV, fixed-width, JSON, NDJSON, XML, Excel, Parquet, Avro and Iceberg (a zipped table), and PDF.
35. **D354 Maps written** (done). Layers and object sets with geometry written as GeoJSON, KML, KMZ, GPX,
    Shapefile (zipped), GeoPackage, and rasters as GeoTIFF and NITF.
36. **D355 DXF** (done). Drawings read (lines, arcs, circles, polylines, text, blocks, layers) into site
    plans and their entities, and written from plans and their annotations.
37. **D356 IFC** (done). Building models read: elements as objects with their properties, and their
    geometry as a model for the canvas; and written from the canvas's site model.
38. **D357 3D and point clouds written** (done). Models as GLB; point clouds as PLY, XYZ, PTS, LAS, LAZ and
    E57.
39. **D358 Documents written** (done). Reports and dashboards as Word, PowerPoint, HTML, RTF, plain text
    and email (EML), beside PDF.
40. **D359 DICOM** (done). Medical images read (the Part 10 file, its tags indexed with the identifying
    ones marked, its frames shown) and written as de-identified copies (the standard's Basic
    Profile). Silo shows and indexes images; it is never a diagnostic tool, and says so.
41. **D360 DWG, AutoCAD 2004 to 2018** (done). Silo's own reader: the file's sections, decompressed, and
    its objects (lines, arcs, circles, polylines, text, blocks, layers) read into the same drawing
    as DXF, so a DWG becomes a site plan like any other.
42. **D361 DWG, AutoCAD 2000 and 2007** (done). The two layouts that differ from the rest.

## Tommy's decisions (29 November 2026)

- Write to everything Silo reads, and say when an undo is impossible.
- DWG: Silo's own reader from the published specification; DWG written as DXF.
- Every readable file format written where Silo has data that fits it; originals never changed;
  recordings and scans not re-encoded.

## Connections connect themselves (from 30 November 2026)

Tommy: "we cannot build explicitly for every single app that a user wants to connect. it needs to
connect itself." Connecting Gmail showed two gaps: the engine could not say "list, then ask about
each record", and the builder's model filled a small form (four paging styles; no OAuth) rather
than writing the manifest. A system that will not connect is a gap in the engine or the manifest
language, fixed once for every system; never a connector written for one app. Three layers:
declarations, request chains, and sandboxed code as the last resort, the engine making every
request.

43. **D362 Request chains** (done). Setup steps (who the connection is, a tenant, an export polled
    until ready) and each steps (a record's details, or its children over pages), in the manifest.
44. **D363 Code in a connection** (done). Sandboxed TypeScript or Python (D323's sandbox) that turns
    responses into records and asks for further requests; the engine sends them, through the
    credential service, on the manifest's host, within its limits. No network or secret in the
    code; reads only.
45. **D364 The builder writes the whole manifest** (done). The model writes any manifest the engine runs
    (OAuth, chains, expressions, code), each expression compiled for its block and the whole read
    against the live system before anyone uses it; what it cannot do it names.
46. **D365 OAuth clients by sign-in server** (done). An organisation's own application with a
    provider serves every connector of theirs that signs in there, built by hand or by the builder;
    a connector's own client still comes first. Silo's own applications serve its catalogue only.
47. **D366 Gmail connected, unaided** (draft proven; sign-in and probe to come). A local Silo with the OAuth and builder services and a real
    model; an application internal to silohq.io registered as the organisation's own; the builder
    given Gmail's documentation and nothing else.
48. **D367 Before you connect** (done). The builder writes, from the documentation, what the person
    does outside Silo first; Silo fills in its own return address and scopes, shows it only when
    they need it, and registers their application from the same page.
49. **D368 Reading the documentation whole** (done). Every page of the documentation's section read
    and given to the model (or its contents, when too large); drafting in the background, saying what
    it does; the maker read from the documentation; a scope made where the first connection needs it.
50. **D428 Several systems at once** (done, 10 December 2026). The person types a list of systems
    in Connections (Connect several). For each name Silo looks in the catalogue, searches the web
    for its API documentation where the cell searches, and asks the model which system the name
    means: one goes on; several wait for the person to choose; none, with no site that answers,
    tells the person to raise a ticket (the ticket filled in). A catalogue connector becomes a
    connection of it (or is said to be connected already); any other is written from documentation
    on its maker's own site (the same registrable domain as the website named for it). Then it
    waits for its settings and keys or sign-in, given on the list's own page; saving the keys tests
    it, and one that needs nothing is tested at once. Where the list says so, a connection that
    passes is confirmed (every proposed object accepted, as the person who typed the list) and
    activated; whoever may not do either leaves it to be confirmed. The work is background jobs
    (the list's first pass, several systems at once; one system again; one tested), and the person
    is told once, when the last of a list's work ends. `connect.connector_batches` and
    `connect.connector_batch_items`; `connector_batch_started` in the audit log. Documentation the
    model names off the maker's own site is offered to the person to read, never read alone.
    Walking it on real systems found a builder bug, fixed for every connector it writes: it sent
    up to 600,000 characters of documentation, and the model gateway refuses a request over 256 KB,
    so a large API reference failed to draft at all; what one request carries now stays within it.
51. **D429 Large documentation in parts, and failures investigated** (done, 10 December 2026).
    Tommy: "if documentation is too big why cant we sgement it. it scans to define what it needs
    across the full documentation and then pulls in what it needs and when", and "if a test fails it
    needs to automatically investigate why and make fixes". Documentation is read a heading at a time
    (each part addressed on its page). Where it is too large to give at once, every part is scanned,
    several groups at once, for how the system signs in, its addresses, paging, errors and each list
    of records, each note pointing at its parts; the writer is given that map, the parts it points to
    and a contents of every part, and asks for any other part by its address. A reference page whose
    own links sit beneath it is read as its own section, not its whole site's. When reading an object
    or a test fails, what failed (each test's class, object and reason) goes to the model with the
    parts the map gives for those objects; its correction is tested again. A round that fails the same
    way, or a correction that changes nothing, ends it; a refused sign-in is said to be the person's to
    put right (`build.sign_in_refused`) and never sent to be corrected. An answer out of shape is
    never asked for again blind: the model is told where it left the shape, or that it was cut off,
    and when the corrections are spent the last draft that failed only its checks is kept, less what
    it could not get right. Documentation pages are asked for as pages (HTML, then Markdown): a site
    that answers a request for JSON first with its own internal tree (Stripe's did) is read as people
    read it. Walked on 4100: the flood-monitoring API failed its first tests, was corrected from what
    they found and went live; Stripe's reference (250 pages, 362 parts, 69 lists found) was written
    from its address alone, reading its charges, customers, refunds, payouts and more.
52. **D430 Ways of signing in, the person's choice** (done, 10 December 2026). Tommy: "we should
    let users choose how they want to do it not default them to one". A connector lists every way
    its system's documentation gives to sign in (an app signed in to with OAuth, an access token or
    API key made in the system's settings, a service account), each named, labelled and said in a
    sentence, with its own steps outside Silo (`authOptions`; the first is the manifest's `auth`, so
    whatever reads a manifest without a connection reads a whole one). The connection keeps the way
    its person chose (`connect.connections.auth_option`); nothing is chosen for them. Settings and
    credentials, the builder and a list's Needs your input show the ways side by side, each with
    what it asks for; until one is chosen no keys are taken and no sign-in starts. The form, the
    steps, the OAuth app and every read, write and test are then that way's (`manifestForConnection`,
    held to by tests/architecture/authOptions.test.ts). Choosing another way asks first and revokes
    what was given for the one before. The writer is told to give every way the documentation gives,
    by the scope names it gives now; the steps from a provider's setup pages are written for each way.
    A choice is for systems reached over HTTP from the cell: through the Silo Agent a system has one
    login.
53. **D431 A refused sign-in is read, and the connector's fault corrected** (done, 10 December
    2026). Tommy: "silo needs to be able to recognise what doesnt work anymore and change it
    dynamically so every connector works after test". When a system refuses a sign-in, what it
    said is kept, short and with anything that could be a secret or a value removed
    (`providerWords`): the provider's sign-in page's error and description, its token endpoint's,
    and a refused read's reply (REST, GraphQL and SOAP engines). Whose it is to put right is read
    from that (`signInFault`): a scope the system no longer has or never had, or one a request
    needed that the connector did not ask for, is the connector's; declining, wrong keys, the app's
    ID or secret, or the app lacking Silo's return address is the person's. The person's is said
    to them with what to change. The connector's, on a connector Silo wrote whose connection is
    still being set up, is corrected in the background (`connector_sign_in_repair`): the writer is
    given what the system said, the scopes that way asks for and the documentation's parts on
    signing in, and only that way's sign-in is taken from its answer. A correction that changes
    nothing, or would send the person or their secrets to a host they were not shown, is not taken.
    The connection moves to the corrected version, and its build says what changed and that the
    person signs in again. Reading a new connection whose every object is refused for the
    connector's fault is corrected the same way. A provider whose page refuses and never returns
    to Silo: the person pastes what it said ("Example showed an error instead?") and Silo reads it
    the same way. Not done: a connection already in use is told to raise a ticket rather than
    corrected (its version moves only through a reviewed repair), and a catalogue connector is a
    ticket's.
54. **D432 A throwaway setup environment** (done, 10 December 2026). Tommy: "literally just into
    the users enviroment, create what they need and then drop it", and "we obvs wouldnt do that on
    an airgapped deployment". For one person's request, a provider's own command-line tool is
    installed from npm at the version the connector pins and its steps run, each the tool's own
    arguments (never a shell) or a file written for it; what each printed is read back, bounded;
    then everything is deleted, however it ended. The person's credential for the tool is given as
    environment variables for that run only. Its only way out is the connector builder's proxy:
    tunnels to the run's allowed hosts (the registry and the provider) on 443, with the run's own
    credential, refused once the run ends. On hosted and self-managed cells it is a Kubernetes pod in
    a namespace whose network policy lets it reach only the proxy, hardened (no service account
    token, not root, read-only root, no capabilities, a deadline, a sandboxed runtime where the cell
    names one), its Secret and pod deleted after. On npm run try it is a Docker container, pointed at
    the proxy but not held to it. Off unless configured; refused on an air-gapped install; production
    runs it on Kubernetes with the image pinned by digest. The person never needs Docker: it runs
    where Silo runs. Tested with a fake Kubernetes API, and in Docker for real: a tool installed from
    a registry through the proxy, its steps run with the credential, nothing left after.
55. **D433 "Set it up for me"** (done, 10 December 2026). Tommy: "if users have to create a key
    through a cli could we do that on our end if the user wanted to? like literally plug in the CLI
    and create a key for them if they selected that option". A way of signing in may say how Silo
    makes what it needs at the provider with the provider's own tool (`auth.provision`): the tool
    from npm at a pinned version, what the person gives it to act for them (each passed as an
    environment variable), the provider's hosts, its steps (the tool's arguments or a file written
    for it, with Silo's return address, the scopes and a name filled in), what Silo keeps from what
    the steps print (a key into the connection's credentials; an app's client ID and secret
    registered as the organisation's app for the connector), and what the tool cannot give back,
    asked of the person last with where to find it. The writer writes these from the
    documentation where the provider's tool is on npm. On Settings and credentials, where the cell
    runs such tools, "Let Silo set it up at <provider>" asks for the tool's own key and runs it in
    the throwaway environment (D432) as a background job. The person's value is sealed by the
    credential service at once, held sealed in redis-data for that job alone (minutes) and taken
    once; neither it nor what the tool made is in the job's record. A step the provider refuses for
    the connector's fault (a scope it no longer has) is corrected from the documentation where Silo
    wrote the connector (D431) and run again, once; anything else is said as the provider said it.
    HubSpot's tool, as found on 10 December, makes and deploys an app but never prints its secret,
    so its secret is asked last.

## Tommy's decisions (10 December 2026)

- Ways of signing in: "for keys like hubspot you can do the personal access key for your own account
  or the oauth through the cli, we should let users choose how they want to do it not default them
  to one" (D430).
- A connector that no longer works is recognised and changed by Silo itself: "silo needs to be able
  to recognise what doesnt work anymore and change it dynamically so every connector works after
  test" (D431).
- Setting up at the provider for the person: "literally just into the users enviroment, create what
  they need and then drop it": a throwaway environment for one person's request, the provider's own
  tool installed in it, deleted when done (D432, D433). Never on an air-gapped install ("we obvs
  wouldnt do that on an airgapped deployment"); the person never needs Docker.

- Large documentation: segment it; scan the whole to work out what is needed, then pull parts in
  as they are needed (D429).
- A failed test is investigated and fixed automatically, never the same test tried again and again
  (D429).
- Issues: "just flag them and build them last, and ask for users input on whats needed". On a
  list, what Silo cannot connect alone is listed last under Needs your input, each saying exactly
  what it needs (for a site that refuses automated readers: its API description file, which the
  person can give there and then, or an address Silo can read). A live connection whose last check
  found it unhealthy is flagged in Connections; its Health tab offers to let Silo investigate and
  fix it (one Silo wrote) or a ticket (a catalogue connector). Nothing is worked around or fixed
  unattended.

- Several systems at once: "type in a list of apps silo will then build everything on a background
  job then alert you when its done. and ask you for your api keys client stuff for oauth and it goes
  and finds its own documentation."
- A name that could mean more than one system: "just ask the user".
- No documentation: "if it literally has no context and cant ping the site tell the user to raise a
  ticket for this one."
- Cost: "we are high ticket ai cost shouldnt be an issue": no estimate or cap before a list starts;
  the first pass works on several systems at once.
- Safety as before: documentation found on the web is trusted only on the maker's own site; reads
  are approved by the live test; anything that writes waits for a person.

## Tommy's decisions (30 November 2026)

- Connections connect themselves: no backend change for one app, only for a kind of protocol, a
  common case made cheaper, or a bug.
- Code a connection's reads use is approved by passing its test against the live system; anything
  that shapes a write still waits for a person.
- OAuth applications: "the customer should always create their own oauth apps unless the apps are
  in our catalogue, we are not a directory." Silo's own applications serve catalogue connectors
  only; Google's review matters only if Gmail becomes one.
- When connecting needs anything outside Silo, Silo gives the instructions, written from the
  system's documentation, with the endpoints and return address the person needs.

## D326: copies where the customer keeps them (from 14 December 2026)

Tommy, on where a Silo's copy may be kept: "well account for pre existing lakes and warehouses. aws
azure and google customers in addition to onsite and our own data warehouse. -> basicallly well spin
up bigquery for a customer if they want one but do not have one". On marked data: allowed after a
super admin's acknowledgement.

**Connections are data, so the customer's store is one of their connections.** Silo writes its copy
through the connection's own protocol engine, login and route, as it reads and writes any connected
system: a database on site or in the customer's cloud through the Silo Agent (Postgres, MySQL, SQL
Server and Azure SQL, Oracle); Snowflake, Databricks and BigQuery over their statement APIs from the
cell, on AWS, Azure or Google; a bucket by its manifest (S3 and S3-compatible stores on site, Azure
Blob Storage and Data Lake, Google Cloud Storage), SFTP or a file share. No cloud SDK per provider,
and no new handling of logins: the login stays sealed in the credential service or held by the agent,
and the private link or the agent reaches what is not public. A customer with no warehouse who wants
one has Silo's own (the Warehouse, 69.12: a BigQuery project of their own), and Silo's storage stays
the default.

- **Chosen once.** Where a Silo is kept is chosen when it is made and never changes: Silo's storage, or
  the customer's: a rows store (a database or warehouse connection and a schema in it that Silo's
  login may create tables in) and a files store (a bucket or file connection and a folder). Moving a
  copy is making a new Silo. The store's connection must be active, the organisation's, and have
  earned writes (its write class passed).
- **Checked before it is made.** Silo creates a scratch table in the schema, writes a row, reads it
  back, deletes it and drops the table; and puts, reads, lists and deletes a scratch file in the
  folder. A failure names the step and what the system said, and nothing is made.
- **Marked data.** A copy in the customer's own store can be read by whoever runs that store, outside
  Silo's markings. A super admin acknowledges that when choosing it; the acknowledgement is kept on
  the Silo and in the audit log, as the document-extraction carve-out is.
- **Authorised writes.** A write through the Silo Agent needs an execution grant from actions (10.4).
  A store's grant is signed for exactly the statements connect-runtime generated for one of the
  Silo's own operations, on the Silo's own tables in its chosen schema; the choice of store is the
  standing authorisation. Statements are generated by the SQL engine through the SQL builder, per
  dialect, never written by hand.
- **Tables Silo owns.** In the customer's schema each table is named for its Silo and object
  (`silo_<12 hex of the Silo>__<object>`, shortened with a hash where a dialect's names are short),
  and recorded in the cell with its columns, so nothing depends on reading the customer's catalogue.
- **What each kind keeps where.** An Import Silo: rows in the rows store, its files (sources, texts,
  rasters, plans, models) in the files store. A series Silo: its Parquet files and roll-ups in the
  files store. The Warehouse: its tables in the customer's own warehouse. The Object Index stays in
  Silo's storage, as Silo's own search index. Capture stays in the cell: its values are sealed with
  the organisation's key and its history is a tamper-evident ledger the cell's database enforces.
- **Lakes.** A lake is a bucket: files and series go there as they are. Import rows may be kept there
  as Parquet, one file per source file and object, read back by Silo itself.
- **Purging and retention** delete in the customer's store what Silo put there: rows by file or date,
  tables, files. A store Silo can no longer reach leaves the purge failed and says why; it is never
  marked done.
- **Cost.** What is held in the customer's store is not billed by Silo; they pay their own cloud.

The stages, each its own ENG item under ENG-362:

1. Rows in a database or warehouse (ENG-584): the store's statements per dialect, run through the agent on a
   store grant or over the statement API; the Import loader writing through it; the Silo's source read
   from it; the store check; purge and retention. Built 14 December (99f3f61c).
2. Files in a bucket or file store (ENG-585): every file of a Silo, and a series Silo's files, through the
   connection. Built 14 December: buckets by their manifests (put, remove and ranged reads declared, proven
   against SeaweedFS's S3, fake-gcs-server and Azurite; read links the store signs; large files in parts),
   SFTP servers the cell reaches, and file shares and SFTP through the Silo Agent (the agent gained a Silo's
   own folder: replace, parts, unlink, ranged reads; it reaches customers with the next agent release).
3. Import rows in a lake as Parquet (ENG-586). Built 14 December: one typed Parquet file per source file
   and object beside the Silo's files, read back by Silo with the read's plan computed over them, whole
   files left out by their received time; at most a million rows a read before its plan.
4. The Warehouse kept in the customer's own warehouse (ENG-587). Built 14 December: chosen when the
   Warehouse is made (the store disclosure accepted by someone who may switch Siloes on, the store
   checked as them); then no project, dataset or key of Silo's, and provisioning makes the tables in the
   chosen schema and backfills them. Every Warehouse service reads and writes through one store
   interface: Silo's BigQuery as before, or Silo's own operations on its tables through connect-runtime,
   which generates each dialect's statements (rows deleted, updated and read by condition, tables
   emptied, columns retired, counts). A current row is replaced whole in one call (one transaction
   through the agent), carrying its first observation and the columns a write does not name; values
   read back as BigQuery renders them, so history means the same. A large aggregate is counted in Silo
   over one read of at most 100,000 rows with the engine's dispute rules, and declined past it, so the
   question is answered live. Direct SQL access, hand-over and export are the customer's own in their
   store, and refused saying so; purging drops the tables Silo made there and leaves the schema. A cell
   without BigQuery now runs the Warehouse services and makes only kept Warehouses. Proven against
   Postgres through the agent; the other dialects' statements are proven as rendered.
5. The Siloes page: where a Silo is kept, the check, the acknowledgement, and the setup guide
   (ENG-588). Built 14 December: making an Import or series Silo, or the Warehouse, offers Silo's storage
   (the usual choice) or the organisation's own store; the connected systems offered are those live and
   past their write tests; the store is checked step by step, each step saying whether it held and what
   the system said; the disclosure is accepted before anything is made, and the make button waits for
   both. A short guide says how to get a schema or folder ready. A Silo's page says where it is kept and
   who accepted it, when; its card says "your own store". Capture and the Object Index stay in Silo's
   storage, and the form offers them nothing else.

Then, Tommy, 14 December: "let a soverign build store on site" (ENG-593, amending 6.5 and 69.18). The
sovereign build carries the Warehouse services, kept only in the organisation's own store; Silo's
BigQuery stays out of it. In that build every copy kept in the customer's store is on site: a database
(Postgres, MySQL, SQL Server, Oracle), a file share, or an SFTP server, each reached through the
organisation's Silo Agent. A cloud warehouse (Snowflake, Databricks, BigQuery), a bucket, or an SFTP
server the cell reaches itself is refused when the store is checked and on every write, saying why;
reading and removing are never refused, so a purge always reaches what is there. A Capture Silo may still
hold the Action ledger there, or a kept Warehouse may (one of them). The page says "on site, through your
Silo Agent" and, without Silo's BigQuery, offers the Warehouse only the organisation's own store. Proven
by running the kept-Warehouse suite with connect-runtime and the Warehouse services as the sovereign
build.

## D327: screen scraping (from 14 December 2026)

Tommy: "add screen scraping for worst case" (28 November); built from ENG-363 on 14 December. For a
system with no API, database or file to read or write, and only then: its own web pages, used as a
person uses them, by a recorded browser session the Silo Agent runs on the customer's network.

**A protocol like any other, so a connection is data.** A browser connection's manifest names the
system's web address, the steps that sign in, and for each object the steps that read its records
(a page's table, its repeated elements, or single values) and, optionally, those that read one record
by its identifier; a write's steps fill and submit the system's own forms. The steps are kept in the
manifest, versioned and approved with it. Nothing in Silo knows a system: the steps do.

- **The browser is the customer's.** The agent's owner installs a Chromium-based browser on its host
  (Chrome, Chromium or Edge, updated as the host updates) and names it in the agent's configuration;
  without it no session runs. The agent drives it headless over the DevTools protocol on a pipe (its
  descriptors 3 and 4), never a debugging port another process could reach, with no library: the
  agent speaks the protocol itself.
- **Where it may go.** Only the origins the connection names, each on a host the agent's owner
  allows (`targets`). Two guards that do not depend on each other: the browser's resolver knows only
  those hosts (pinned to the address the agent checked where a host is allowed by its network, every
  other name and address not found, no proxy), and every request the page, its frames and its
  workers make is held and checked before it goes. WebSocket, WebTransport, WebRTC, service and
  shared workers are off; a window a page opens is closed before it loads.
- **A read cannot write.** After its sign-in, a read sends only GET requests: a form that would post
  is refused and the step fails as read-only, unless the agent's owner lets that connection's reads
  post forms (for systems whose every page is a form posted back). A write runs only on the
  execution grant actions signs for exactly its steps, and each write's expect steps must see the
  system's own confirmation; the record is then read back and compared, as for any connector.
- **The login stays sealed.** It is sealed to the agent for each piece of work, opened into locked
  memory and typed from there (or given to an HTTP login, once per origin); never put in a script,
  read back or returned. The steps name the login's username or password, never its value.
- **Nothing else leaves.** No screenshots, no downloads but the one export a read's step asks for
  (ENG-601), a fresh profile each run (removed after),
  dialogs dismissed unless a step accepts them. A failure is reported as the step (in the sign-in or
  the object's steps) and why: not found, what it expected did not show, the system's HTTP status, a
  page outside the connection's addresses, a form a read would send. Never the page's text.
- **Values as people read them.** A page shows "£1,234.50", "(20.00)", "14/12/2026" and "Yes"; the
  cell reads them as figures, dates and booleans, a field's format saying what the text leaves open
  (a date's order, a decimal comma).

The limits first stated, then fixed the same day (Tommy: "fix the limits first"), each its own ENG
item under ENG-363:

- Frames from another site, and framesets (ENG-599): a step names its frame as a chain; a frame in a
  process of its own is guarded as the page is and takes its own input. Built (6833722f).
- Windows a page opens (ENG-600): held, guarded, used by a window step; one that closes itself
  returns the steps to the first. Built (6833722f).
- Files (ENG-601): a write uploads (2 MB, on its grant); a read downloads the one file an export
  gives (up to 200 MB), read as CSV or JSON Lines. Built (6833722f).
- One-time codes (ENG-602): a login may carry an authenticator secret, sealed with the password; the
  agent types the TOTP code (RFC 6238). Codes by text or email, and push approvals, are not covered.
  Built (6833722f).
- Large systems (ENG-603): steps carry a read's filters and sort ({filter.<field>.<op>}, {sort.<field>},
  written as the page writes them) and its limit, so live questions and a Silo's watermark polls read
  part by part. A read that cannot be narrowed is still bounded by the step's wall time. Built (7a39fc98).
- Windows agent hosts (ENG-604): the browser started with the pipe in the C runtime's inheritance
  block, in a job object. Built and vetted; to be run on a Windows host at commissioning (45263f36).
- The systemd drop-in (ENG-605): proven under systemd with the agent's own hardening; its two
  settings each found needed (45263f36).
- Silo writes a browser connector itself (ENG-606): Connect a system, "Only its web pages": the
  agent outlines the pages; Silo writes the sign-in and each table's read from their structure, with
  no model, then reads, tests and proposes it as any connector. Writes from pages are still recorded
  (fa43b244).
- The recording dialog and the Steps tab walked in a browser (ENG-607): a Chrome Recorder export put
  into a connector in a real browser, the login's typed values never leaving the page or reaching the
  manifest; a browser connection's Steps tab read with its sign-in, one-time code, table, downloaded
  export and writes in plain words, and what fills in an address or a form said beside it ("filling
  in the branch setting, the lowest placed asked for and the order by placed"). Built.

The stages, each its own ENG item under ENG-363:

1. The agent runs a recorded browser session (ENG-594). Built 14 December (a40660ad): `browser.run`,
   the guards above, the steps (goto, fill, click, select, check, press, wait, expect, dialog, table
   and list with next pages, read), proven on Chrome (macOS) and Chromium (Debian, its sandbox on, as
   an unprivileged user) against a small system served in the tests.
2. A browser connection's reads (ENG-595). Built 14 December (dd04ec56): the manifest's protocol, steps
   and checks at save (pages only under its address or a named origin, placeholders only where their place
   has them, every field read), the read engine through the agent, a record by its identifier from its own
   page, values typed from the text the page shows.
3. Writes, on a grant, verified (ENG-596). Built 14 December (cf54f3da): create, update, delete, upsert and
   custom actions as steps, filled with the record's values; the sign-in's and each record's steps are the
   statements the grant covers; each write must see its confirmation; a read step takes the identifier the
   system gave a record it made; the first record that fails stops the run, naming its step.
4. Recording a session, and trying it (ENG-597). Built 14 December: in Connector code (for developers),
   "Start from a recording" reads a Chrome Recorder export in the person's own browser, maps its steps,
   replaces and drops what was typed into the login's fields (the person confirms which), and puts them in
   the manifest as the sign-in or an object's read from a table whose columns they name; a new connector
   becomes a browser connector reached through the agent. Try it runs it through a chosen agent and names
   the step a read stopped at. A browser connection's page has a Steps tab, in plain words. A fill chooses a
   list's option, as the Recorder records it. Silo writing a browser connector's steps itself came after,
   from the pages its agent outlines (ENG-606).
5. Docs (ENG-598): the agent's README (its `browser` setting, `browserReadsPost`, the systemd drop-in, what
   it never does), a spec amendment, the service catalogue and the connectivity architecture.
