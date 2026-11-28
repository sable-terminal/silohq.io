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

## The items, in order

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
7. **D309 Push to tablets without an app.** Silo's web client installs as an app (a web app
   manifest and a service worker) and receives Web Push (VAPID, encrypted per RFC 8291), so a
   technician's tablet gets the notification with its link.
8. **D310 Geospatial.** Spatial filters (within a distance of a point, inside an area, inside a
   bounding box, intersecting a shape) in plans, pushed down to PostGIS, SQL Server, Oracle,
   MySQL, Snowflake, BigQuery and Databricks, evaluated in Silo where a source cannot; geometry
   read from GeoJSON, WKT and WKB; coordinates converted between WGS84, Web Mercator, British
   National Grid, UTM and MGRS; GeoJSON, KML/KMZ, GPX, Shapefile and GeoPackage files imported;
   positions over time drawn as tracks.
9. **D311 Time series.** A time-series property whose points come from a historian (OPC UA
   history, PI Web API and similar over REST, a SQL table) or a series Silo (Parquet by series
   and time, with roll-ups), queried by window (average, minimum, maximum, last, count),
   downsampled for charts so a billion points draw as a line, and watched by Crons.
10. **D312 Files from where they live.** Feeds and files are fetched with conditional requests
    (ETag, Last-Modified) and a content hash, so what has not changed is not read again. The agent syncs folders on shared drives and servers
    (new and changed files only, by size, time and hash, on a schedule) into media sets; cloud
    drives and buckets (SharePoint and OneDrive through Microsoft Graph, Google Drive, S3, Azure
    Blob, Google Cloud Storage) sync the same way over their APIs; a virtual media set reads a
    large bucket where it sits without copying it. An upload on a record's page attaches the file
    to that object at once.
11. **D313 Documents.** Text out of Word, PowerPoint, Excel, email (EML and MSG), HTML, RTF and
    PDF, OCR for scans and images, run as each file arrives (synced, uploaded or attached), kept
    with the file's markings, searchable, and usable by Ask and by clause comparison.
12. **D314 Clause comparison.** A clause library per document kind; a contract split into
    clauses, each aligned to its standard clause and compared word by word; missing, changed and
    added clauses raised as findings and shown to an approver beside the change.
13. **D315 Point clouds and metrology.** PLY, XYZ/PTS, LAS, LAZ and E57 scans read into a media
    set; a scan aligned to its part's datums; features fitted (planes, holes, cylinders) and
    compared with their nominal positions and tolerances; mating parts compared feature by feature
    to give the gap at each fastener and the shim each needs before the parts meet. Results are
    objects linked to the part, so Crons and Actions act on them; the 3D view colours the scan by
    deviation.
14. **D316 Raster and elevation.** GeoTIFF and NITF imagery (with JPEG 2000) tiled for the map,
    elevation read at a point and along a line.
15. **D317 Avro, Iceberg and maps.** Avro container files, Iceberg tables read through their
    metadata into Parquet, and a map data type.
16. **D318 Audio and video transcription**, through the model gateway on commercial cells and a
    local speech model on sovereign and air-gapped cells.

## Tommy's decisions (27 November 2026)

- Libraries: "you have approval to add anything you need" (PDF text, OCR, LAZ and JPEG 2000 by
  name). Each is pinned to an exact version.
- Standing approvals: yes (D304).
- Transcription: through the model gateway, and a local model on sovereign cells (D318).
