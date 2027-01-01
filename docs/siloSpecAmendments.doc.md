# Silo specification: amendments

For the specification's owner, to bring the master specification (28 October 2026) into line
with the decisions taken since and with what is built. Each entry names the section, the change,
and wording to paste where wording is needed. Design decisions are in
`docs/siloDatabaseDesign.doc.md` (the D numbers); `docs/siloSpecCoverage.doc.md` records the
build against each chapter. Settled 23 November 2026.

## Wording to add or replace

### 10: Silo Agent, the private-link exception

Chapter 10's opening says the agent "is the only Silo component that reaches systems the
internet cannot". End that sentence with the words below, and add the rest as a new subsection,
10.x Private links (decision 9 November 2026; D44).

> …and it is the only Silo component that reaches systems the internet cannot, but for an
> Enterprise organisation's private link (10.x).
>
> **10.x Private links.** An organisation on the Enterprise plan may connect its own network to
> its cell by a VPC-to-VPC link: VPC peering, or a Private Service Connect endpoint in the cell's
> network. The customer and Silo set up the link between the two networks; then a member of Silo
> staff holding `network.private_links` records each private address range the link carries,
> and removes it when the link ends. A range is private address space only (10/8, 172.16/12,
> 192.168/16, 100.64/10 or fc00::/7), no wider than a /8 (IPv4) or a /16 (IPv6). It never
> overlaps the cell's own networks, and no two live ranges overlap, whichever organisations hold
> them, so a private address belongs to one organisation at most. The cell's egress reaches a
> private address only for a request of the organisation whose live link carries it. Everything
> else in this chapter holds: the agent remains the way to reach systems no link carries, and the
> sovereign build has no private links (6.5). Adding and removing a range are audited
> (`private_link_added`, `private_link_removed`).

### 13.3 and 63.6: staff access

Decided 23 November 2026: the audit trail is the record of a staff session. In 13.3, replace
"Every request is tagged with the session; terminal sessions are recorded and kept 12 months."
with the paragraph below, and read "recorded session" in the session's steps as this:

> Every request is tagged with the session and is an audit event, written before the request is
> made and kept for at least 12 months. Staff have no terminal and no database login, so the
> audit trail is the session's recording; no separate recording is kept.

In 63.6's data model, `access_level` reads "metadata_only, connection_diagnostics. No level reads
record values". Replace it with 13.3's levels `metadata_read`, `tenant_read` and `tenant_act`,
and say what `tenant_read` reads:

> `tenant_read` reads any tenant table the reporting role may read, on the reporting replica,
> never a sealed column; each read is recorded in the customer's audit log, naming the table.

Also say, in 13.3 or 63.6, which of the two approval orders applies when. In a normal session
the customer approves after the staff approval, where the customer's policy requires it. An
emergency session is approved by a second member of staff instead of the customer, is disclosed
to the customer at once, and is never `tenant_act`.

### 77: the audit event catalogue

- **Remove** `subscription_refused_bounds` (24.9's spelling) and use `subscription_refused_bound`
  in 24.9, as chapter 30 does and the code raises.
- **Remove** `connector_promotion_requested`, `connector_promotion_reviewed` and
  `trust_tier_promoted`: the marketplace is dropped (decision 23 November 2026; D224).
- **Add** these 132 events, which the code raises. Each is standard retention (seven years)
  unless marked high volume (400 days).

- **Connections, connectors and agents (chapters 10, 14 to 20):** `connection_parameters_changed`, `connection_probing`, `connection_verified`, `connection_activated`, `connection_renamed`, `connection_version_changed`, `private_link_added`, `private_link_removed`, `outbound_webhook_revoked`, `industrial_endpoint_verified`, `agent_target_refused`, `agent_update_policy_set`, `agent_update_approved`, `inference_settings_changed`, `stream_paused`, `stream_resumed`, `polling_fallback_enabled`, `polling_fallback_disabled`, `connection_sign_in_changed` (D376: whether a system is read through one account for everyone or each person's own), `connection_ai_text_changed` (D381: whether Silo's AI may read the text of a system's records).
- **Governance: scopes, roles, purposes, declassifiers, principals (56 to 58):** `operator_access_policy_changed`, `scope_renamed`, `role_defined`, `role_changed`, `role_retired`, `purpose_retired`, `purpose_session_approved`, `declassifier_granted`, `declassifier_approved`, `declassifier_revoked`, `service_principal_role_removed`.
- **Ontology and resolution (21 to 25):** `ontology_change_committed`, `resolution_run_started`, `resolution_run_completed`, `connection_draft_review_changed` (D375: whether a second person reviews what is drafted from a system).
- **Actions, actuation and Siloes (42 to 48, 66 to 70):** `generic_edit_policy_set`, `canary_sample_set`, `purge_rejected`, `allowlist_entry_requested`, `allowlist_entry_rejected`, `physical_dry_run_policy_set`, `purge_failed`.
- **Billing and sovereign terms (6.5, 71 to 75):** `sovereign_terms_entered`, `sovereign_terms_approved`, `sovereign_terms_rejected`, `silo_charges_invoiced`, `silo_charges_not_billed`.
- **Workspace, Crons and Files (33 to 41):** `view_archived`, `automation_run_completed`, `automation_run_condition_indeterminate`, `automation_escalation_acknowledged`, `automation_shared`, `file_renamed`, `folder_created`, `folder_moved`, `detector_configured`, `canvas_view_updated`, `canvas_view_archived`, `clone_layout_set`.
- **Studio apps: branches, releases, packages (35; beyond the spec, D229 to D231):** `app_branch_opened`, `app_branch_merged`, `app_branch_abandoned`, `app_release_started`, `app_release_stage_released`, `app_release_completed`, `app_release_rolled_back`, `app_package_exported`, `app_package_imported`, `app_opened` (high volume).
- **Workbooks, reports, process analyses (beyond the spec, D232 to D234):** `workbook_created`, `workbook_saved`, `workbook_archived`, `workbook_shared`, `workbook_share_revoked`, `workbook_exported`, `report_created`, `report_saved`, `report_archived`, `report_shared`, `report_share_revoked`, `report_exported`, `process_analysis_created`, `process_analysis_saved`, `process_analysis_archived`, `process_shared`, `process_share_revoked`, `process_analysis_exported`.
- **Pipelines and their schedules (beyond the spec, D235, D241):** `pipeline_created`, `pipeline_saved`, `pipeline_archived`, `pipeline_run_started`, `pipeline_run_completed`, `pipeline_run_failed`, `pipeline_schedule_set`, `pipeline_schedule_removed`, `pipeline_schedule_paused`, `pipeline_schedule_resumed`, `pipeline_run_skipped`.
- **AI agents (beyond the spec, D236):** `ai_agent_created`, `ai_agent_saved`, `ai_agent_archived`, `ai_agent_shared`, `ai_agent_share_revoked`.
- **Media sets and media links (beyond the spec, D237, D238):** `media_set_created`, `media_set_saved`, `media_set_archived`, `media_set_shared`, `media_set_share_revoked`, `media_item_added`, `media_item_removed`, `media_link_rule_set`, `media_links_applied`, `media_item_linked`, `media_item_unlinked`.
- **Notebooks (beyond the spec, D239):** `notebook_created`, `notebook_saved`, `notebook_archived`, `notebook_shared`, `notebook_share_revoked`, `notebook_exported`, `notebook_question_compiled`.
- **Machine learning models (beyond the spec, D240):** `ml_model_created`, `ml_model_saved`, `ml_model_archived`, `ml_model_shared`, `ml_model_share_revoked`, `ml_model_trained`, `ml_model_training_failed`, `ml_model_published`, `ml_model_predicted`.
- **AI FDE (49 to 54):** `fde_owner_named`, `fde_system_listed`, `fde_system_withdrawn`.

## Sections to bring into line with decisions already taken

Short notes only; each has its decision and design entry.

- **25.4 (who approves a model change).** The person who proposes a change to the ontology may
  approve it, and confirm the decisions of a derivation they asked for; the approval names them as
  its author. A super admin may require a second person for the object types drafted from a
  connected system, on that connection: then its author neither confirms its decisions nor
  approves it. Breaking changes still need ontology.manage. Decision 30 November 2026 (Tommy:
  "lenient by default is better, it's a silly rule"); D375.
- **6.4 (tenant migration).** The window is read-only for every write, not only Actions and Crons.
  From the window until the directory moves the organisation, every write is refused to people
  and API clients alike. SCIM changes are refused as temporarily unavailable. Scheduled
  pipelines wait. The export starts 11 minutes after the window opens (D244).
- **16.5 (marketplace).** Remove. A connector an organisation builds stays its own
  (decision 23 November 2026; D224).
- **20.3 and 47.7 (OPC UA methods).** A method's input arguments are declared in the manifest
  and bounded in its allow-list entry: a number's range, text's allowed values. They are checked
  at intent and by the agent against the method's own declaration. The data model gains
  `actuation_allowlists.arguments` (D245).
- **21.8 (link routes).** A route may read its referenced end in another system than its key.
  The data model gains `link_type_routes.referenced_connection_id` and `referenced_object`. This
  is how 66.9's links between Siloes are made (D248).
- **29.5 (3D asset view).** Close the open decision: the 3D view is in the first release (D228).
  Compression and levels of detail are generated at upload (D249).
- **29.10 (canvas export).** A PNG is drawn by the exporting person's own browser and filed as
  their export (decision 23 November 2026; D225).
- **41.4 (opening an upload).** Opening a Files upload or a media item needs the file's own
  access (or the set's share) and every marking on its Silo, but not `silo.import`
  (decision 23 November 2026; D243).
- **68 (who uploads into an Import Silo).** A person, or a scheduled pipeline's own principal
  bounded by its owner; no other principal, whatever role it holds (decision 23 November 2026;
  D243).

- **71.2 and 71.3 (Enterprise, and a paid pilot; decision 27 November 2026; D298, D299).**
  Enterprise stays on contract and is sold as Palantir sells Foundry: the sign-up page offers it,
  and choosing it sends an enquiry to Silo instead of buying anything. Add a fourth way in, a
  fixed paid pilot:
  - eight weeks, five seats, £7,500 plus VAT, paid by card at checkout or by invoice with a
    purchase order and 30 days' terms; one per organisation;
  - Enterprise's features (unlimited connections, SSO with SCIM, custom roles, the AI and no-code
    connector builders) with Business's allowances, on a shared cell; dedicated and sovereign
    hosting stay on contract;
  - bought at sign-up, from the billing page, or set up by Silo staff for an enquiry (invoiced);
  - at its end the organisation is read-only (billing status suspended) for 30 days. Choosing a
    plan in that time, or while it runs, credits the £7,500 against the first year of that plan;
    after it, the organisation is cancelled.
  The audit catalogue (77) gains `pilot_started`, `pilot_ended`, `pilot_converted`,
  `pilot_lapsed`, `pilot_credit_applied` and `pilot_credit_expired`.

- **71.2, 71.5, 72.1, 73.3 and 73.7 (one self-serve plan, priced by what it buys; decision
  27 November 2026; D301).** Remove Standard. The one self-serve plan is Business, and its
  customer chooses how many systems it connects and how many tokens and simulations each person
  gets a month; the price follows:
  - £14 a person a month (the seat, which the 72.1 ladder discounts), plus £5 for each 100
    tokens a person a month, plus £3 for each simulation a person a month, plus £20 for each
    connected system a month. So 300 tokens and no simulations is £29 a person, Standard's old
    price, and 1,000 tokens and 5 simulations is £79, Business's. The system price is new; all
    four figures are untested with customers.
  - Offered: 300, 500, 1,000, 2,000, 3,000 or 5,000 tokens a person; none, 5, 10, 25 or 50
    simulations a person; 1 to 50 connected systems. More systems than 50 is Enterprise.
  - The daily token limit (73.3) is 4% of a person's month, and never under 20 (20 at 300, 40 at
    1,000).
  - Annual (72.1): two months free on everything, and a further 20% off the seat price only.
  - All prices are plus VAT, as the pilot's is.
  - A running subscription's choices are changed in Silo, not the provider's portal: more systems
    apply at once; more tokens or simulations a person are invoiced now for the rest of the
    period and raise each person's allowance this period by as much, prorated; less applies from
    the next invoice and refunds nothing (as releasing a seat does, 72.2).
  - 71.5's `subscriptions.plan` is `business` only, and the table records the tokens and
    simulations a person and the systems bought. Seats' and seat pools' `plan_tier` lose
    `standard`. 73.7's "Standard: none" no longer applies: none is one of the choices.

- **33.2 to 33.5 (the workspace, rebuilt 24 November 2026).** The web client was rebuilt from
  the design of 24 November (`docs/siloWebClient.doc.md`). Bring chapter 33 into line:
  - **33.2.** The top bar becomes the header. On its left: the search field, a + menu for making
    anything, and the Lens selector (38.9). On its right, from the outside in: the person's
    profile menu at the edge, then support tickets, the help centre, notifications and Settings.
    The organisation and cell move from the top bar to the head of the left sidebar, where the
    organisation is switched.
  - **33.3.** The rail becomes the sidebar. It keeps the eleven items in their fixed order; each
    opens into its sections (Connect into Connections, Connector builder, Agents and so on), and
    a section the person may not use is shown disabled with the permission it needs, as an item
    is. It still collapses to icons; collapsed, an item opens its sections beside it.
  - **33.4.** Settings moves from the rail's foot to the header. What it holds is unchanged,
    grouped as Organisation, People, Sign-in, Security, Approvals and change, Sharing, Data and
    Billing. The person's own settings (password, second factors, devices, allowance,
    organisations) are account pages, reached from the profile menu.
  - **33.5.** Search opens with `/` as well as Cmd-K. Its list also finds every page and setting by
    name and by what it does, and everything the + menu makes; the rest of 33.5 holds, with "Ask:
    typed text" last and object search still a typed filter.
  - **New: help centre and support tickets.** The help centre ships with the client, so it works
    the same on sovereign and air-gapped cells: what each page is for and what can be done on it,
    guides, keyboard shortcuts. Support tickets are raised and followed inside Silo; a ticket
    holds references, never record values (8.5), and a Silo staff access request (13.3) names
    the ticket it serves.

- **44.2 and 44.3 (approval by value; 27 November 2026; D303).** An approval policy may carry a
  value condition: CEL over the mutation's parameters, each record's values before and after by
  property, its row count and its risk class. It applies only where the condition holds, so a
  limit on an amount routes to more or more senior approvers without another Action type. The
  condition is evaluated when the change is previewed; one that cannot be evaluated holds, and a
  policy changed since the preview applies, so a condition never weakens the approval a write
  needs. The approver is shown the condition that asked for them.

- **40.5, 43.11 and 44 (standing approvals; 27 November 2026; D304).** A Cron's execute
  authorisation is a standing approval: the person who gives it holds mutation.approve as well
  as automation.execute, and may bound it by a value condition over each change and by the most
  records a day, besides its rows, properties, connections and expiry. A change runs unattended
  only inside every bound and where the approval policies that apply ask for no approver or for
  one whom the authoriser could be; otherwise it is proposed and waits for people, recorded with
  the reason. The approval record names the person whose standing approval covered it. A
  physical Action is never carried out by a Cron.

- **40.3 (predictions as Cron triggers; 27 November 2026; D305).** A Cron's condition may be a
  published model's predictions over its object set: a class predicted at a probability or
  above, or a score above or below a threshold. The predictions are made as the Cron, held for
  the run and kept nowhere. Where the condition holds, the Cron's Actions act on the objects the
  model flagged.

- **38.2 (name screening; 27 November 2026; D307).** An eleventh detector: name screening, which
  screens a type's objects (customers, owners, suppliers) against a list type (a sanctions or
  watch list) by names, dates of birth, countries and identifiers, and raises a match at the
  organisation's floor or above with its probability. Names are transliterated, parsed into
  typed parts and compared part by part (exact, equivalent by a curated variant dictionary,
  phonetic, spelling, initial), aligned so order does not matter; each field is graded and the
  probability comes from a Fellegi-Sunter model refined by the run's own pairs and the
  organisation's decisions. A finding records grades and figures, never a name; why it matched is
  worked out from both records when an analyst opens it. A dismissed match is not raised again
  while nothing about it changes. Unlike the other detectors, a model takes part, a statistical one
  and no language model; its result is a probability, stated with its evidence.

- **14.4 and 20.1 (HL7 version 2; 28 November 2026; D308).** A protocol for hospitals' systems,
  run by the Silo Agent inside the hospital's network. A feed (ADT, SIU, ORU and the rest) is
  received where the agent's owner configures a listener for the connection, from the senders
  they list; each message is stored on the agent's host before it is acknowledged, then decoded
  into records by the manifest and published on the change stream (a Capture Silo keeps its state
  to read). Messages Silo writes (bookings as SIU, for example) are custom actions: sent by the
  agent on their execution grant, in order, each acknowledged, a rejection the outcome with its
  error code. A connection is verified by sending its message as a training message (processing
  id T) before writes are enabled.

- **7.5 and 85 (Web Push; 28 November 2026; D309).** The web client installs as an app (on a
  tablet's Home Screen) and receives notifications through Web Push, encrypted end to end for
  each browser (RFC 8291) and signed by the cell (RFC 8292), carrying a title, a count and a link
  only, as mobile push does. A person turns it on per browser under their notifications and
  devices. A cell sends only to the browsers' push services it knows; a sovereign cell, to
  Apple's only.

- **33.3 and 33.7 (sidebar categories and a fuller Home; 27 November 2026; D302).** Tommy, with
  screenshots of Foundry's home: "we need category seperation in the sidebar on different parts.
  Home needs to be more detailed".
  - **33.3.** The sidebar's eleven items keep their fixed order in three categories: Home on its
    own; **Work** (Explorer, Clones, Studio, Ask, Scenarios); **Platform** (Governance, Connect,
    Ontology, Files, Siloes). Each category after the first has a rule above it and a small
    capitalised label; collapsed, the rule alone. On the dark sidebar Silo's wordmark keeps its
    dot in the sidebar's lighter violet, since the brand violet reads at 2.3:1 there.
  - **33.7.** Home keeps the briefing's five sections in their order, and adds above them a
    search across the connected systems and the organisation at a glance: its connections, its
    ontology's object types, its people and its published apps, each a figure, or while there is
    none the step that starts it with its button. Below, two columns under headings on one line:
    "What needs your attention" (approvals, Crons, findings and favourited clones, then unread
    notifications, connections that are halted or not yet live, open support tickets and
    invitations not yet accepted) and "Apps and tools" (favourited apps as tiles, the apps
    published to the organisation, the dashboard, and Silo's tools: every area but Home and
    Siloes, as tiles with what each does, one the person may not use shown disabled). An empty section shows its heading and one line
    saying so. A figure the person may not read is not shown. Home spans the full width beside
    the sidebar, with a larger greeting and a faint drawing behind its top (Tommy: "i dont mind
    some light background graphics on home").

## A new part: features beyond the specification

The specification has no chapter for the eight features built on 23 November 2026 at the owner's
request. Each is designed in the design doc, and each Studio or Files feature adds a `*.save`
permission to chapter 76:

- app branches, staged releases and app packages (D229 to D231);
- workbooks and reports (D232, D233);
- process mining (D234);
- data pipelines and their schedules (D235, D241);
- customer-built AI agents (D236);
- media sets and media linked to objects (D237, D238);
- notebooks, with predictions from models (D239, D242);
- machine learning models (D240, D246).

The coverage doc's "Beyond the spec" section summarises each, and is the starting point for that
part.

## Depth for questions about what text says (D377 to D382, 2026-12-01)

Tommy: "be real you need to get this up to palantir level depth… robust enough to work in defence environments", after
"how much have I spent at the Royal Mint" over Gmail went unanswered.

- **62.5, the carve-out from "no record values in a prompt", gains a second case (D381).** Besides a file a person imported
  into an Import Silo, the text of records read for a question may be sent to the AI to read a named value from it
  (request type record_extraction): only from the executor, only text the asker sees in full, at most 100 records a
  question, and only from a connection whose super admin has not switched it off (connect.connections.ai_reads_text, on
  by default by Tommy's decision, set on the Access tab and recorded as connection_ai_text_changed). The model gateway
  checks the switch again itself, and records each call (caller, connections, record count, never the text). A value the
  text does not state is empty, one not read is unknown and the answer says how many and why; such answers are never
  served again from the result cache.
- **26, the query plan gains extracted values (D381).** A plan may name up to five values read from the root's text, each
  with a type, the text properties it reads and what to find, used like properties by its filters, select, aggregate and
  sort. Their lineage is the text they were read from.
- **14.3 and 27.3, a source's own search (D380).** A filter operator, search: words found by the system's own search
  (Gmail's q, a search= parameter). Conformance tests it by finding records for a word from one and none for a word no
  record holds. Revised 2026-12-01 (checking against Foundry): a system with no search of its own is read within the row
  bounds and matched afterwards, as a type several systems feed already was: search is every word in any case (as the
  Object Index tests it, D397), contains and starts_with exactly. Beyond the bounds the read is refused, never cut short.
  Text compared in order (gt, lt) stays refused, as each system orders text by its own collation.
- **16 and 22, building and the ontology (D378, D379).** A live connection Silo wrote may be read again: its connector
  built again from its documentation as a candidate, tested on the connection while it serves its current version, and
  moved to in one step once it passes. Confirming a build, or a read again that gains objects, makes the new objects
  object types and applies them as the person who confirmed it, unless the connection asks for a second person (D375),
  the person may not decide and apply, or the change is breaking.
- **36, Ask threads (D377).** A thread nobody named takes the subject of its first answer, from the ontology's words
  only, never the sealed question; a person renames it from its title.

## Matching Palantir: the AI step in pipelines (D383, 2026-12-01)

Tommy: "i dont want to be closer to palantir i want to match palantir." The line-by-line comparison and the order of work
are in docs/siloPalantirParity.doc.md.

- **Pipelines (D235) gain an AI step (D383), as Foundry's Pipeline Builder "Use LLM".** extract names one to five text
  columns and one to five values, each a new column with a type (text, number, whole number, date, yes or no) and what to
  read. Each row's text, its columns labelled by name and read as people read it (decoded, markup reduced), goes to the
  model gateway in tens, from the workspace as the person or the schedule's principal. The 62.5 carve-out's second case
  (D381) covers it: the gateway refuses unless every system the pipeline's inputs read lets Silo's AI read its text
  (one switched off fails the step: a joined column's text may be from any of them), and records each call (caller
  workspace). A value the text does not state, or one not of its type, is empty. The step is whole or not at all: a call
  that fails fails the step, and a run writes nothing. At most 2,000 rows a step. A preview reads the first 20 rows with
  text and says so (pipelinePreview.sampled); a run reads every row. A person's run with an AI step is answered once
  recorded as running and goes on; its run says how it ended. A run still running an hour after it started is shown as
  stopped by a restart, and recorded so when the pipeline next runs. A notebook's transform has no AI step. The AI FDE
  may build one (building block extract).
- **What an AI step read is kept with its pipeline (D384), as Foundry's incremental pipelines.** A saved pipeline keeps
  each value its AI steps read (workspace.pipeline_text_reads), sealed under the organisation's data key, by the step (a
  hash of the columns it reads and the values it reads) and a SHA-256 of the text, never the text. A preview or run sends
  only text the pipeline has not read; the same text in two rows is read once. A run reads at most 2,000 new texts: more,
  and it keeps those it read and fails, saying to run it again for the rest, so a large mailbox is read over several
  runs. A completed run keeps only what its rows still need; a changed step reads again; archiving the pipeline lets it
  all go. Switching a system off stops Silo's AI reading its text from then on; values read before stay with the
  pipeline, as they stay in the output it wrote.
- **A pipeline's rows kept as a table (D385), as Foundry's pipeline outputs backing object types.**
  - *66 and 68, a source that keeps only its newest file.* An upload point may keep every file (as before) or only its
    newest: each file read replaces the rows of the earlier ones. Their rows are deleted after its own load, so for a
    moment both answer, never neither. The files are kept, superseded, naming the file that replaced them
    (file_superseded). A file older than one already there is superseded without being loaded. Pipelines' runs no longer
    pile up as duplicate rows.
  - *24.4, a set over a type may search.* A set over a type may carry a search: words found by the system's own search
    (D380) in one property. A pipeline input of a type may carry one, so a mailbox is read for its receipts, never whole.
    The words are checked as a predicate's literals are: never what looks like a record value.
  - *Pipelines, keep as a table (makePipelineTable).* One of the person's pipelines with no output of its own gets:
    - a new Import Silo of the table's name, marked with every marking of what its inputs read;
    - a definition made from its rows' columns, each typed as its property or as the AI step declares it, anything
      else a number only where every value is one;
    - an upload point keeping its newest file;
    - its output set to it, and a daily schedule;
    - a run started now;
    - the Silo's connection made an object type (D379, as the person, or left for review, saying why).
    Making it reads the inputs; it never sends their text to the AI.
  - *Remove duplicates may keep rows whose columns are all empty (keepEmpty)*, so emails with no order number are not
    taken for one another.
  - *36, an answer kept as a table.* An answer whose values Silo's AI read from text offers "Keep as a table".
    compile's draftPlanTable, through Ask's draftTurnTable (the asker's own turn only), drafts the pipeline. It reads:
    - the answer's type;
    - only what its search found (the words the asker gave);
    - every property the answer read;
    - the same AI step.
    Where it reads an amount, Silo adds a reference, so one order mailed twice counts once, and its currency, so two
    currencies are never summed. Each addition says why. Duplicates of the reference are removed, keeping rows with
    none. The answer's other filters are not carried, and each is said. The pipeline opens in Studio to check, preview
    and keep.

## Ask converses (D386, 2026-12-01)

Tommy: "it should be like talking to an ai it doesnt have to search your systems every time. treate ask like talking to
claude", after "hi" was refused as not a question over the data.

- **36.3, a fifth outcome: a reply.**
  - Where a message is not a question over the organisation's records, Silo's AI answers it in words: a greeting,
    thanks, what Silo can do, what an earlier answer meant or how it was worked out, help thinking something through,
    general knowledge.
  - A reply never states a fact about the records. Anything about the data is still a plan, read from the systems.
  - A reply is charged as a compile and reads nothing.
  - It is kept sealed as the question is (ask_turns.reply) and purged with it. It is shown as Silo's AI's, not read
    from the data.
  - With nothing in the model yet, a greeting is still answered, saying how to begin; a question about data is
    refused as before.
- **36.8, the conversation is the asker's to read again.**
  - A thread shows its owner their own questions and Silo's replies, opened for them alone.
  - The model is given the conversation so far: the person's messages, Silo's replies, and for an answer only that it
    was answered from the data, with its earlier plan in names, never a value it read.
  - A line that looks like a record value is left out.
- **26.5, a refused plan is sent back once.** A plan the vocabulary refuses for a name or a shape the model got wrong is
  sent back to the model once, saying what was refused (names and structure, never a value): for example, a sort that
  named a measure as a property. A plan is still never repaired by compile itself.
- **Web client: a limit the cell says not to retry, or one longer than the client waits, is said at once.** Too many
  sign-ins showed a spinner for up to a minute before saying so.

## Claude as a model provider (D387, 2026-12-01)

Tommy: "can we use claude locally instead of vertex for more power and then request access to claude through vertex",
and on Anthropic's API keeping what it is sent for a time: "its fine for local testing".

- **7.8 and 62.7, two more model providers.** Claude reaches the gateway through Anthropic's official TypeScript SDK in
  two ways:
  - *Anthropic's own API (`anthropic`)*, with an API key read from a file.
  - *Claude on Vertex AI (`vertex_claude`)*, with the cell's workload identity, as Gemini's routes use. It is held to the
    residency check as Vertex AI's other routes are.
- **Generation only.** Claude routes generate: never embeddings or transcription.
- **What is sent.**
  - The caller's schema goes as structured output where Claude takes it: constraints it does not take are removed and
    every object is closed. A map of any keys, or a schema that refers to itself, goes in the instructions instead.
  - Every reply is checked against the full schema, as on every route.
  - Each route may name an effort.
  - On Anthropic's API a refusal is answered by the fallback model Anthropic chooses (server-side fallbacks).
- **62.7, a route for local testing only (`localTesting`).** It may keep what it is sent (no zero retention), and
  production refuses it.
  - Anthropic's own API is allowed only on such a route until a zero-retention agreement is in place.
  - A cell reaches Claude on Vertex AI, and the sovereign cell never reaches Anthropic's API.
- **36, Ask says when the model is unreachable.** A turn refused because the AI model could not be reached, or refused
  Silo's credentials, is refused as `model_unavailable`, saying who renews the key or sign-in. Before, it read as
  "something went wrong".

## Answers name what they point at (D388, 2026-12-01)

Tommy, after "orders by supplier" was answered "s01 (2), s02 (1)": "supplier names are obviously needed… if someone goes
where did i get my amplifier from and they go S01 how is that going to help them write a compliance report", and not as a
fix for one question.

- **31 and 27, a reference is shown by its title.**
  - Which properties point where comes from the link types alone, for every type and question: a property whose mapping
    is a link route's foreign key holds keys of the other end.
  - After an answer is worked out, its distinct values for each such column (at most 500) are looked up at the other
    end as the asker, by the engine. They are found by the property holding the key there, or, where none does, by the
    source records' identifiers (reading at most 5,000 of that type).
  - Each found object's title is carried beside the column: `columns[].references`, the type and the titles by value.
    The values themselves stay the identifiers, for grouping, filtering and following.
- **What is shown.**
  - A title the asker may not see is not shown; the identifier stays.
  - Where the systems disagree on a title, each value is shown ("Acme Ltd / Acme Ltd (erp)").
  - The web shows the title wherever an answer shows the value: its table, its chart labels and its sentence.
  - In an answer's table the title opens the object it names (`references.objects`).
- **34, the object view names its references.** A property holding another object's key is shown by that object's title
  (`properties[].reference`: its type, id and title, read as the reader), opening it.

## Search by meaning (D389, 2026-12-01)

Palantir parity: search over objects by meaning, as well as by their words.

- **69, an Object Index type may be searched by meaning.** A nomination may carry `meaning`.
  - At each refresh, each object's title and nominated text (labelled, read as people read it, decided values only) is
    embedded where it changed since it was last embedded (its SHA-256 says so).
  - It goes through the model gateway's `embedRecords`, the second case of 62.5's carve-out, as values read from text
    are (D381): only where every system the type reads lets Silo's AI read its text. The gateway checks this again, never
    screens the record's own text, and records each call as `record_embedding`, never the text.
  - The vectors are kept in `siloes.index_embeddings` with the index's Silo. An object a refresh no longer observes lets
    its vector go; switching meaning off, removing the type or purging the index lets them all go.
  - A failure to embed leaves the entries refreshed and the vectors as they were, and the refresh says why.
- **Search by meaning.** A search may ask `meaning`.
  - A type indexed for it is answered with the objects nearest the text's meaning (the question embedded as a query),
    most similar first, each with its similarity and its refresh time.
  - It goes through the same gates as a search by title: the type, its title, the reader's connections, and every marking
    on each entry.
  - Every other type is searched by its title as before.
  - Explorer's search has a "By meaning" switch, and the index's type dialog a "Search it by meaning too" switch.
- **Local Silo.** `npm run try` routes embeddings to Gemini's embedding model on Vertex AI in London, where a project is
  named.

## AI functions (D390, 2026-12-01)

Palantir parity: AIP Logic's functions that read text and give a typed value, made without code.

- **Spec 21, a function may be of kind `ai`.** Its body is instructions (at most 500 characters), not CEL.
  - It reads one to five properties of one type: their text, as the reader sees it. It reads no links and takes no parameters.
  - It gives text, a whole number, a decimal, a date or yes/no: what a value read from text can be.
  - The instructions say what to find, never a value: one holding what looks like a record value is refused
    (`ontology.value_in_definition`), as an extracted value's are.
  - Each save is a new version, reviewed on a branch like any function. The ontology's function dialog offers "Read by
    Silo's AI", with "What to find", the type it reads and the text it reads.
- **A property computed by an AI function** is read wherever the property is read: an answer, a saved view, an app, the
  object's own page.
  - It is read through the model gateway as values read from text are (D381): only where every system the type reads lets
    Silo's AI read its text, recorded as `record_extraction`, and never from the cache.
  - The answer says it was read by Silo's AI, how many were read and how many stated it. The object page labels the value
    "read by Silo's AI".
  - An answer over more than 100 objects reads the first 100 and says the rest are unknown (`too_many`), with how to read
    them. It is not refused: a question that asked for values from text is still refused past 100, saying how to narrow it.
- **Pipelines.** A value in a pipeline's AI step may name an AI function.
  - Its instructions and type are the function's as they are when the pipeline is saved (or previewed or run with a
    draft), with the version recorded. A saved pipeline keeps that version until it is saved again.
  - A pipeline's input naming a property computed by an AI function is refused, saying to read its text and use the
    function in an AI step, so every row is read (`workspace.pipeline_ai_property`).
  - An answer that read one, kept as a table (D385), reads its text and drafts an AI step using the function.
- **The object page** reads a property computed by an AI function for the one object shown, unless the caller asks it not
  to (`aiValues: false`, used by D391). Where it could not be read it says so; where the text does not state it, it says
  that, never "empty".

## Checks of AI functions (D391, 2026-12-01)

Palantir parity: AIP Evals, evaluating an AI function against known answers, by version.

- **An evaluation** is a person's, of one AI function (D390): its cases and its runs. Only its owner reads, changes or runs
  it. Making one, adding a case and running it need `ontology.branch`, as making an AI function does. The page calls it
  "checking" the function.
- **A case** is taken from an object: the function's text properties, read now through the executor as the person adding
  it, labelled as the executor labels them for the function, and only what they see plainly.
  - The text, the value it should give (or that the text does not state one) and the object's title are kept sealed
    (`workspace.function_eval_cases`). The systems the text came from are kept with it.
  - The same text is one case; an evaluation has at most 100.
  - A case is added from an object picked on the function's page, or with "Add as a check" beside a value read by Silo's
    AI on the object's page (the value as read, corrected where it is wrong).
- **A run** sends every case's text with the function's instructions and type, as it is on main or on a branch the
  person may compile against, through the gateway's `extractRecords` as a pipeline's AI step does.
  - Only while each system the text came from lets Silo's AI read its text. A system switched off fails the run, nothing
    sent, saying why.
  - What was read is compared with what was expected: text regardless of capitals and spacing, numbers as numbers, dates and
    yes/no exactly, "not stated" only where nothing was read.
  - Each run is kept (`workspace.function_eval_runs`): the version and where it ran, the model, how many were right, each
    case's outcome by id, and sealed, what was expected and read.
- **Drift.** A run that gets wrong a case the run before it with the same version got right is said to have drifted: the
  model's reading changed under the version. The page says so in words.
- **A branch's version** may be checked before it is proposed, beside main's: each run says its version and where it ran.

## Code functions (D392, 2026-12-01)

Palantir parity: functions written in TypeScript or Python, used by object types, apps and Actions.

- **Spec 21.11, a function may be of kind `code`.** Its body is TypeScript or Python (at most 20,000 characters; its
  `language` on the version), run in the cell's sandbox (D323): no network, no files, the clock the run's moment, seeded
  randomness.
  - `main(items)` is given every object at once and gives a list with one value for each.
  - Each item is `{ object, params }`: the properties it reads (at most 50, of one type) by API name, and what an Action
    gives it (its declared parameters).
  - It is run once with no items before it is kept: code that does not parse, defines no main, fails or does not give a
    list is refused, with the sandbox's own words and line.
  - CEL functions stay at most 4,000 characters.
- **A property computed by a code function** is read as any computed property is: in answers, apps, saved views and the
  object's own page.
  - The function runs once over each node's objects after they are read and merged; filters on the property apply after
    that (never pushed down).
  - As with CEL, an object with an input disputed, unchecked or empty is not given, and its value is unchecked.
  - Code that fails, runs past 10 seconds or gives the wrong number of values leaves every value unchecked.
- **Spec 42.4, an Action rule's value may come from a code function** of the Action type's ontology version
  (`{ function: name }`), checked when the version is published.
  - The function runs once over every target of the proposal, each item `{ object: current, params, row }`.
  - Code that fails, or gives a different number of values from the targets, refuses the Action at plan, saying why.

## Agents that run pipelines, and the Action types an agent may use (D393, 2026-12-01)

Palantir parity: AIP Agent Studio's tools: an agent's Actions chosen by its builder, and pipelines run from a conversation.

- **An AI agent (D236) may name the Action types it proposes changes with** (`actionTypeIds`, at most 50, each one its
  owner may see when it is saved).
  - A change asked of it binds only to those. Where none makes the change it is refused, saying so; never the generic edit.
  - Naming none keeps D236's rule: any confirmed type that fits.
- **A pipeline run, asked for in Ask** (`run_pipeline`, an agent tool and a thread's own).
  - Where a change may be asked for, Ask sends compile the asker's own pipelines by name. A name that looks like a record
    value is left out.
  - The model may answer `run_pipeline` with a name as listed. Compile finds it among them (a name not there is refused),
    charges a standard compile and returns it.
  - Ask keeps it as a proposal turn (tool `run_pipeline`), recorded as `ask_pipeline_run_proposed`. Nothing runs: the
    turn offers "Run it", which runs it as the asker, through runPipeline (pipeline.save, silo.import on its output
    Silo).
  - An agent without the tool is not told of the pipelines, and a run asked of it is refused.

## Action values read by an AI function (D394, 2026-12-01)

Palantir parity: AIP Logic functions used by Actions.

- **Spec 42.4, an Action rule's value may come from an AI function** (D390) of the Action type's ontology version, as
  it may from a code function (D392). It is checked when the version is published.
  - Each target's text (the function's input properties as read now, labelled) is read by Silo's AI through the
    gateway's `extractRecords`, as a question's values are (D381). The targets of one system go ten to a call, only where
    that system lets Silo's AI read its text. Recorded as `record_extraction` with caller `actions`.
  - Where the text does not state it, there is no value. A system switched off, or the AI not answering, refuses the Action
    at plan, saying why.
  - The values are in the preview, so the approvers see what Silo's AI read before anything is written.

## AI agents in apps (D395, 2026-12-01)

Palantir parity: an AIP agent used from a Workshop app.

- **Spec 35.5, an app's Ask panel may name an AI agent** (D236), chosen by the app's author from their own agents and
  those shared with them.
  - Each viewer's thread in the panel is made with that agent: its brief, types and tools, under the viewer's own access,
    as any agent's thread is.
  - A viewer the agent is not shared with is told so in the panel, and asks in Ask instead. Nothing is widened by the app.

## Checks of Ask (D396, 2026-12-01)

Palantir parity: evaluations of AI outputs, for the questions people ask.

- **An answer kept as a check.** Under an answer of the person's own, "Keep as a check" keeps a reference to its turn and
  the plan it compiled to (`workspace.ask_checks`).
  - The question stays sealed on the turn, and goes with it when purged; the check is then gone.
  - Only answers from the data are kept, at most 50 a person.
- **A run** (Ask's "Your checks") compiles each question again as the person: the plan only, nothing read, each charged
  as a question.
  - Compile's `comparePlans` puts each plan's bound values in their parameters' places and compares the two plans part by
    part, the ontology version aside. It says which parts differ, by name, never a value.
  - Each check is same, changed (with the parts, or that it now asks which was meant, or compiles to a chain), refused now,
    or gone. Where changed, both plans are shown in words.
  - Every run is kept (`workspace.ask_check_runs`).
- **For** a change of AI model (D387) or of the ontology: what a person's questions mean is checked before their answers
  are trusted. Recorded as `ask_check_kept`, `ask_check_removed` and `ask_checks_run` (counts only).

## Searching across systems from the Object Index (D397, 2026-12-01)

Palantir parity: search over objects whatever system they come from, answered from the indexed objects.

- **69.6, the Object Index applies text filters**: `contains` and `starts_with` as written, and `search` as every word in
  any case, exactly as the engine applies them after merge (values.service).
  - A disputed value is left out and counted, as for every other filter.
  - The test is in the index's own SQL: a value not null, with none of the words missing from it in lower case.
- **So a word search over a type several systems feed** (a supplier in the CRM and the ERP) is answered by the fresh
  index, as of its refresh, and says so. Before, every record of every system was read within the row bounds and searched
  afterwards, and was refused beyond them.
- Where the type is not indexed, or the index is not fresh within the tolerance, it is read live as before. A type one
  system feeds still searches that system natively (D380).

## Counting one thing once (D398, 2026-12-01)

- **26, the query plan gains `distinct`**: up to five of the root's properties or values read from text (extract ids)
  whose values together name one thing. Of the root's objects naming the same thing the first (by identifier, the same at
  every reading) is kept; one naming nothing stays. Applied after filters and linked narrowing, before select, aggregate and
  sort; never pushed to a source, the Warehouse or the Object Index. The answer says what was counted once and how many
  records repeated one. So the Royal Mint question counts each order once, not its confirmation and its dispatch email.

## Speed (D399, 2026-12-01)

Tommy, 2026-12-01: "turn this into the most important data app that's ever existed". The first of seven (D399–D405, D406
the connector network effect).

- **7.3, model routes by difficulty.** Every question is compiled first on the cell's `compile` route (a fast model) and
  goes to `compile_advanced` (the strongest) once when the fast model could not plan it, said the vocabulary cannot answer
  it, made a plan refused for a wrong name or shape, or planned a total or count over values read from text (where whether
  a record repeats another or is the thing asked about decides the answer). A question worked out in steps starts on the
  strongest. A cell with no strongest route asks nothing again. Recorded as `compile_escalated`.
- **Values read from text are kept while results are.** The model gateway keeps what it read from each record's text, by
  the hash of the text with the model and the values asked, for as long as a result's pages (15 minutes, redis-data, the
  result class): an Explorer page's several reads, a follow-up question and a preview reuse it; a changed text is a new
  key; a system's switch-off still refuses before anything is used. A check of an AI function (D391) always reads afresh.
- **Text is read in small batches side by side**: four records a call, six calls at once, for a question; five and four for
  a pipeline.
- **The instructions and vocabulary are cached by Claude**: what precedes the question is marked for its prompt cache.
- **Ask shows its plan while it reads**: the plan is compiled, recorded in the question's progress, shown in words, then
  run as the person's question (`authored`). A question's route waits as long as the work does (4.5 minutes), and the
  browser waits for a request it already sent rather than saying it is still running.
- **Search and contains take a list**: any of the alternatives (from Ocado or Amazon), applied by Silo after the read.
- Measured on the demo mailbox: a question over properties 1.5–2.2 s (was 4–6 s); the Royal Mint total 12 s, its plan shown
  at 9 s (was a minute and more).

## Silo builds the table itself (D400, 2026-12-01)

- **What a system's text holds is found**: `findTextTables` reads a sample of forty records of each of a connection's types
  (its text properties, the body first) as the person it is found for, through the model gateway (a system whose super
  admin switched it off is never read), asking each what kind of record it is (purchase, invoice, booking, payment,
  refund, subscription, shipping, other), the amount and the reference. A kind three or more of them are is found
  (`workspace.text_findings`, counts only, one a type). The builder asks once a confirmed connection's types are made; a
  person asks from the connection's page ("What its text holds").
- **Kept as a table**: a pipeline reading every record's text the same way (who was paid, amount, currency, reference,
  then the date), keeping the kind, each reference once (a record with none kept, each), made a table by makeTable (a
  Silo of its own, marked as what it reads, written daily, made an object type). In a commercial cell with Siloes on,
  Silo keeps it without being asked; in a sovereign, dedicated or self-managed cell, or with Siloes off, it waits for a
  person ("Keep Purchases"), saying why. Recorded as `text_tables_found`, `text_table_kept`, `text_table_declined`.
- **So a question about it reads the table**: every record, at once. On the demo mailbox: eight purchases found and kept
  in eight seconds; "how much have I spent at the Royal Mint" then answers £3,787.45 in under four seconds, nothing read
  from any email.
- **Along the way**: a database's word search compares in any case (`lower(column) like`), as Silo and the Object Index
  do; a question whose system could not be read is refused saying so (`source_unavailable`), never an answer without a
  result; names are searched, not matched exactly; a Claude request sending nothing back for ten seconds is sent again
  beside it (`hedgeAfterMs`), the first answer taken.
- **npm run try keeps a stand-in warehouse** (`tests/tryWarehouse.helper.ts`): Import Siloes load into it and are read
  through it, kept on disk, so kept tables, Import files and pipeline outputs work on one machine.

## The evidence at once (D401, 2026-12-02)

- **Money in its currency** (amends 21.6, 27.7, 31.2): an integer or decimal property is an amount of money where its
  `typeParams` say in which currency: `currency` (an ISO 4217 code, one for every value) or `currencyProperty` (the API
  name of a text property of the same type holding each object's, read as written: `GBP`, `gbp`, `£`, `€`, `US$`). A type
  naming a currency wrongly is refused as it is saved (`ontology.currency_params`, `ontology.currency_property`).
  Derivation sets it itself: a number named for money (amount, total, price, cost, paid, fee, balance, tax and the like)
  beside a field named `currency`, `currency_code` or `ccy` is money in it, so a table Silo keeps from text (D400) is
  money in each purchase's currency without anyone saying so. A person says it of any number in the type editor
  ("Money": not money, in one currency, or in each one's own currency from a text property); a type made before this
  is changed the same way. Saying an amount is money, or in which currency, is a compatible change
  (`property_currency_changed`): no plan stops compiling. The review page says each change in words.
- **Never pounds added to euros**: a total, average, lowest or highest over amounts names its currency with the answer
  (`group.currencies[measure] = { code }`); over amounts in several it is not added (its value empty) and lists them
  (`{ code: null, mixed: ['EUR', 'GBP'] }`), and the answer says "not added: the amounts are in EUR and GBP. Ask for one
  currency, or by currency." Such a measure is always computed by Silo, never pushed to a system or a warehouse, which
  cannot know. A listed amount says where its currency is (`column.currency`: `{ code }` or `{ from }`), and the
  currency property is read with it though not asked for. The client writes every figure, sentence, chart label and
  table cell in its currency, to the currency's own minor units ("£3,787.45", "€12.50"); a composition over several
  currencies is drawn as a ranking, never as parts of one whole.
- **The records behind a figure** (amends 31.5, 36.10): `runPlanBehind` (compile) runs a stored figure's plan with the
  values bound when it was asked, under the asker's access now, as the list of what it measured: the same conditions,
  links, values read from text and each thing counted once, narrowed to one group by its key; by title, with the
  group's and the measures' properties, the largest amount first, at most 100 listed and the count of all said. No
  model is asked; never charged. A figure grouped by period or by a linked record is not listed this way, and says so.
  Ask lists them right under an answer's figure, and under a group when one is selected (`listTurnBehind`), each row
  opening its object's page; the asker's own answers only.
- **Not yet**: a row of a table Silo kept from text opens that row, not the email it was read from; a link from a kept
  table back to the records it was read from (across systems) is not built.

## One box that searches everything (D402, 2026-12-02)

- **Titles in any case** (amends 24.5, 33.5): a type's titles are searched by its system's own word search where the
  system declares one on the title's field (every word, in any case: "royal mint" finds "The Royal Mint"), else by a
  contains or starts-with it declares, else (as before) by reading a bounded number of titles.
- **The words in a record's text** (amends 24.5, 34.1): asked to (`inText`), each type's main text property (its body,
  description, notes, content or summary; else its subject) is searched too, by the system's own word search or a
  contains it declares, as the person may read it there (the property's markings, the field's policy, the connection's
  grant). A system that cannot search its text is never read whole for it: it is named (`in: 'text'`,
  `no_search_capability`) and its count stays exact. Each result says how it was found (`found`: title, text or
  meaning); a record found both ways is found by its title, once. No model is asked; never charged.
- **By meaning, and by title** (amends D389): a search by meaning asks an Object Index for its types by their titles and
  by their meaning, both; what has nothing in common with the words (similarity 0) is not a match.
- **The one box**: the search at the top of every page shows titles as they are typed and, once typing settles, records
  whose text mentions the words, what is near in meaning (where an index holds it) and the person's own files that hold
  them, each in its own group saying how it was found; a type with more matches than fit offers all of them in Search.
  Explorer's Search searches titles and text at once, with a column saying how each was matched, and says apart which
  systems cannot search their text.
- **Along the way**: every route the client calls has its page in the navigation (function evaluations, keeping text as
  a table, checks of Ask, the records behind a figure, a connection's AI text setting and rebuild, Import Silo files).

## The first five minutes (D405, 2026-12-02)

- **First questions from the person's own data** (amends 36.2): `suggestQuestions` (compile) writes up to four questions
  to start from. For a type holding amounts of money (an amount the system holds, never one Silo's AI computes) and a
  property naming who was paid (or a title that names, not an identifier), the five names most spent with are read now,
  as the person, within six seconds: "How much has been spent at The Royal Mint?", "How much was spent at John Lewis and
  Ocado?"; a name the systems disagree on is left out, and a name pointing at another object is said by its title. Then
  "Where has the most been spent?" and "How much was spent each month?" from the names alone, and for other types the
  counts as before. A type holding no money is never read for this; no model is asked; never charged. Ask's first page
  shows them, and the types' names only until they arrive.
- **The plan's limits before a form** (amends D76, 71.2): `getPlanRoom` (connect-registry) says to whoever may connect a
  system what the plan allows: systems used of the limit, prebuilt connectors only, whether building connectors is
  included, and what would give more room. New connection and the connector dialog say it at the top before anything is
  filled in ("Every system on your plan is in use… Add systems to your plan"; "Building connectors is included in
  Enterprise"), and their buttons do not send a form the plan would refuse. The gates themselves are unchanged.
- **Not yet: a mailbox in one click.** A Silo-registered OAuth app serves catalogue connectors only (2026-11-30), so one
  click needs a mailbox connector in the catalogue with Silo's own app, verified by Google for Gmail's restricted scope;
  or a mailbox protocol that reads any mailbox with an app password (IMAP), which Silo does not have (the email protocol
  sends only).
- **Decided, 6 Dec 2026, and corrected the same day.** I first recorded a catalogue route with Silo's own Google and
  Microsoft applications. Tommy: "the point is its supposed to go through the customers credentials because otherwise it
  doesnt fit the building your own connection idea". So a mailbox connects through the organisation's own application,
  as every connection does (2026-11-30), and one click is per person: the organisation's admin registers its own
  application once, by the connection's guide (D367) (a Google Workspace application marked Internal needs no Google
  review, since only the organisation's own people use it; a Microsoft 365 one is registered in the organisation's own
  tenant and consented for its users), and then each person connects their own mailbox with one sign-in at the provider
  (each person signs in with their own account, D376). In a commercial cell the mailbox connector itself is already in
  the catalogue once any organisation has built it (D406); client IDs are never shared. IMAP is not built for this:
  Microsoft 365 no longer accepts a password over it. No Silo-registered application is needed.

## The connector network effect (D406, 2026-12-02)

Tommy, 2026-12-01: "once someone adds a connector, that connector then exists in catalogue (ONLY FOR NON SECURE
ENVIROMENTS)". Amends 16.2 and 16.5 (the marketplace stays dropped: nothing is reviewed, promoted or paid for) and
the decision of 2026-11-14 that a self-serve plan connects certified connectors only.

- **What joins**: in a **commercial cell only** (never a sovereign, dedicated or self-managed one, whatever is asked), a
  connector an organisation built (with Silo's AI or by hand), once a connection of it goes live, is copied by the
  catalogue as a global connector of kind and tier `shared` that every organisation in the cell may connect. Only its
  manifest is copied, under the system's own name: never a credential, a record, a parameter's value, or who built it
  (the catalogue row names no author; `connect.shared_connectors` records the organisation, readable by it alone).
- **What never joins**: a connector that is not a product's public API (only REST, GraphQL, SOAP and OData, over https:
  a database's, file share's or plant's describes the organisation's own estate); one reached through an agent; one
  whose address is a private network (localhost, an IP address, .local, .internal, .corp and the like); one whose
  address names the organisation (its slug or a word of its name; a tenant's part written as a parameter is the
  product's); one held in Silo.
- **No client ID is ever shared** (Tommy, 2026-12-02: "client IDs should not be shared"; "not be in the manifest and
  stored somewhere else"): an app's client ID and secret live only where the organisation keeps them, its OAuth apps
  (`connect.oauth_clients`, its own rows) or a connection's sign-in fields (role `client_id` and `client_secret`, sealed
  with the connection's credentials); a manifest only names those fields. Every save of a manifest, in any cell,
  refuses a client ID or secret written in (`manifest.client_inline`): a `client_id` or `client_secret` in the base or
  a sign-in endpoint's address, a Client-Id or Client-Secret header with a value, any client secret with a value; the
  AI builder is told the same. Sharing is stricter, since a refusal only keeps the connector private: it also refuses
  any client or consumer ID, key or secret with a value anywhere, one written in an address or an expression, and any
  of the organisation's own registered client IDs (live or revoked) found anywhere in the document
  (`carries_a_client_id`). Signing in to a shared connector resolves the client as the organisation connecting: its own
  app for the connector, then its own for the sign-in server, then Silo's where Silo registered one, then dynamic
  registration; never the organisation that
  shared it, whose apps stay its own rows under row-level security.
- **One per system**: the first live connector for a system (its provider and address) is listed; another
  organisation's for the same system is not listed again. A newer version of the same connector updates it.
- **Who decides**: the organisation's switch, on by default in a commercial cell, is a super admin's (Settings, Sharing
  policy, "Share connectors your organisation builds"); off, nothing it builds joins, and what joined stays until
  withdrawn. A super admin stops sharing one connector from its page ("In the catalogue", Stop sharing): no new
  connection is made from it, those made keep working, and it is not offered again on its own. Recorded as
  `connector_shared`, `connector_share_withdrawn` and `connector_sharing_changed`.
- **What a person sees**: the catalogue lists a shared connector as "Shared by another organisation", saying it was
  built and used by another organisation, not checked by Silo, and the addresses a connection of it sends its sign-in
  to; connecting one says the same first. A connection of it keeps its own sign-in (its organisation's own OAuth app,
  as for any connector Silo has not registered an app for). A self-serve plan may connect a shared connector: it is in
  the catalogue, not built by the organisation.
- **Its page says why**: a connector built here and live says whether it is in the catalogue, since when, or why it
  stays the organisation's own (its address names the organisation; it reaches a private address; a client ID or
  secret is written into it; sharing is off; another connector for the system is listed already).

## The depth programme begins (D407 to D413, 2026-12-02)

Tommy, 2026-12-02: "Silo is to be something you can plug in, highlight those inefficiencies, and fix them from a
single place … I don't want an AI wrapper, I want Palantir but cheaper, faster and better." The programme and its
measure are in docs/siloDepthProgramme.doc.md.

- **The benchmark (D407)**: `app/web/tests/benchmark/`: one fictional manufacturer in a clean and a legacy rendering,
  connected cold in a fresh organisation, scored on what Silo understood and on 27 questions marked against answers
  computed from the company. It found that a declared unique key cost a system all its types: derivation proposed it
  as a match key on a type read from one system, which may have none. Now the key is the evidence for a match key
  candidate, and a decision refused when resolved is left for a person while the rest is applied.
- **Links found from the values (D408)**: amends 21.8 and the decision of 2026-11-11 (D75) for links only. Tommy chose
  "On; apply confident ones": Silo always looks, inside one system and across systems, for a field holding another
  object's keys (its identifier, a declared unique field, or one profiled all different). Many values: credibly keys
  (90% with 0.9 confidence). Few: every one a key, and the field named for it, or the values distinctive codes (then
  left for a person). Whole numbers count only where the name says what they refer to. Confident ones are applied by
  the automatic route, each marked inferred with its counts, and undoable; the rest wait for a person. The link
  inference switch is gone (`iam.organisations.inference_links` is read by nothing and goes when the schema next
  changes); simulation priors, probabilistic resolution and finding probabilities stay opt-in. A field whose values
  repeat never joins its records to another system's type (spec 22.4): it refers to that type's records instead.
  *Amended by D441 (17 December 2026, C.H.A.O.S): a confident link is no longer applied as fact. It is materialised so
  questions can follow it, held on the relationship map as Inferred, and used as fact only once validated against its
  source records within its scope, or confirmed by a person. See "C.H.A.O.S" below.*
- **What fields mean (D409)**: amends 22.3. Derivation reads a bounded sample of text fields (values in memory only):
  dates written YYYYMMDD (ISO 8601's basic form, all zeros a date not set) become dates carrying `typeParams.written`,
  read by the engine and compared by Silo, never pushed to the source in its own form; Y/N becomes yes/no through a
  code map; a column of currency codes (or named CURR, CCY) makes the amounts beside it money, PRC, VAL and AMT read as
  price, value and amount. The usual time is named for when a record happened, abbreviations too (RCV_DT, BUILD_DT).
  Codes only a person can name (a usage decision A, C or R) are not guessed.
- **Titles people read (D410, first part)**: a name, written out or abbreviated (VEND_NM, MATL_DESC), titles a record
  only where it names that record (CUST_NM on a build is its customer's); never a description over 80 characters; with
  no name, the record's own number (3 to 24 characters) before another field that happens to be unique.
- **The filtered side leads a chain (D412)**: amends 26.11. With no filter on the root, the deepest filtered node on
  its path is read first and each hop back reads the side before it by identity, so a question about one lot never
  follows every build. A filter on the root keeps the root leading.
- **A period's end (D413, first part)**: the model is told a between's end is the first day not included; it had
  written "before 1 December" as ending 30 November.

## Silo asks, finds and watches (D409 to D416, 2026-12-02)

- **Setup questions (D409)**: Tommy: "ask during the setup like how you ask mid way through writing code". With a
  system's types made, its page asks the person setting it up, one question at a time, what Silo cannot tell alone:
  what the codes in a coded column mean (a status O or C, with how many records hold each) and plain names for a
  table's records and its abbreviated columns. Silo's AI fills in a suggestion: column names always; a column's short
  code list (twelve values or fewer, each short) only where the connection lets Silo's AI read its records, a disclosed
  carve-out, request type `field_naming`. Nothing changes until the person confirms; each answer is their own change to
  the model (a code map making the column an enum of the meanings given, or names), proposed, confirmed and merged,
  with a manager's approval where it breaks what exists and theirs to give, undoable. Amends 62.1: an enum's declared
  values (what a person said its codes mean) are vocabulary the planner is given, so "failed" is asked as "rejected".
- **What Silo understands (D411)**: a connected system's page lists every type Silo made of it and, for each column,
  what Silo takes it to mean and how it knows (the system says, found from the values, a person said, or read from its
  name and type), with how many setup questions still wait.
- **The scan (D414)**: six detectors of a new family, configured by Silo on every type from what it understood and run
  on request ("Look for problems") or by a Cron watching one: late against plan, price creep, failure rate, overdue,
  single source (from sourcing lists only) and the reach of a problem (an open, critical record traced through the lot
  it names to everything that used the lot, what that belongs to and what hangs off it, and the customers named). Each
  finding names what it is about by Silo object id and carries figures, and the currency of an amount at stake where
  every record names the same one (a unit, like days); never a record value. Home's inbox says what the scan found as
  sentences, whatever the person follows, the subject named by its title as the reader may see it.
- **Measures with a condition, and shares (D415)**: amends 26.2. A measure may count or total only the objects meeting
  a condition on its own node; an aggregate may give one measure as a percentage of another per group, sorted like any
  measure. Computed by Silo, never pushed down.
- **From a finding to watching it (D416, first part)**: a scan finding's page offers to watch it (a daily Cron that
  tells the person while it is still found; a Cron watching a scan detector runs it first, as the Cron) and to ask a
  question of its own about it.
- **Ask**: amends 26.2: what a question asks for each of is the plan's subject; "which customers" groups by the
  property naming them; a search word finds its singular too ("bolts" finds "bolt"); a between's end is the first day
  not included. The Claude routes take no temperature (the API refuses it on these models), so a question can still be
  planned two ways on two askings.

## From finding to fix, and a second industry (D411 to D417, 2026-12-03)

- **The same question, the same plan (D413)**: amends 26.2. A standalone question asked again in the same words against
  the same vocabulary reuses the plan the model gave it for eight hours (`COMPILE_KEEP_PLANS`, on by default); a reply
  that does not match the structure is sent back naming where it went wrong, and twice wrong on the standard compile the
  advanced one is asked.
- **Actions write through code maps (D416)**: amends 42.5. What an Action reads of a record is the code's meaning (open,
  yes), so criteria and CEL over current read as everywhere else; what it sets goes back to the system as the code (on
  hold to H, true to Y); a code given as it is, or a value with no code, is sent unchanged; a revert puts back the code.
- **From a finding to the fix (D416)**: amends 49 and 51. A use case's build drafts, beside pipelines, an app that tracks
  it (a monitor over a type, previewed in Studio, proposed only if it renders with no finding) and Actions that fix it
  (properties set to a value a person gives or to one value fixed; stored on a system that has earned writes and
  declares an update; never a delete). An Action its system cannot write yet is reported with why, never proposed. With
  no pipeline to check, what was verified is proposed at once; an app drafted beside an Action carries its button once
  the Action is accepted. The Application principal proposes a use case's Action types; a use case's own proposals do
  not stop a stage proposing its own. A scan finding's Fix it describes the use case to the organisation's AI FDE in
  words naming the pattern and the types, never a record's values.
- **What Silo understands, across the organisation (D411)**: Ontology, What Silo understands: every system, how many of
  its columns Silo knows and how, how the systems connect link by link and how Silo knows each, the types linked to
  nothing, and the questions waiting, system by system.
- **Links asked while setting up (D409, D417)**: a link Silo found from the values but would not make alone (a few codes,
  all another table's keys) is a setup question, yes or no with its evidence; its column is never asked about as codes.
  Answered, the decision is confirmed as the person and merged. The suggestions for codes are worked out from what the
  table is for, the column's other codes and how many records hold each; every example the naming and planning prompts
  give is from a line of business in neither benchmark company.
- **The scan, more exact (D414)**: a lot's reach follows every place the lot is kept and whoever records the same lot in
  a field naming a batch, never back up through the lot itself; late against plan raises a subject only where its recent
  lateness stands three standard errors above everyone's; overdue groups only by a key the overdue records gather under,
  two or more to a subject.
- **Ask and understanding (D417)**: a plan may group a date by a calendar unit, and does where the asker says each month;
  "still open", where a record has only a completion date, is that date empty; a word that is one type's name means that
  type. A name or description repeated on many records names a kind, not a record (the record's number titles it);
  compensation, refunds and payments beside a currency are money.

## Ask makes things (D418, 2026-12-03)

Tommy, 3 December: Ask should work like Claude, "spinning up editable documents, tables graphs even videos as needed",
instead of a fixed card for each kind of answer. The programme is `siloAskMakesProgramme.doc.md` (D418 to D422).

- **What Ask made (D418)**: amends 36.5 and 36.8.
  - **Opening:** an answer opens as a thing of its own beside the conversation. A single figure stays in the
    conversation.
  - **Versions:** its owner renames it, shows an answer another way, and adds, edits, moves and removes headings and
    paragraphs. Each edit is a new version made from the one shown; none is lost. Undo and redo move which version is
    shown, and any version can be shown again.
  - **What it keeps:** references only (each answer's turn and plan, and how it is shown), and its words sealed under
    the organisation's data key, opened for its owner alone, like a question.
  - **Integrity:** an edit names the version it was made from and is refused if another was shown since. Its answers
    are its thread's own answered turns.
- **An answer kept in a report (D418)**: amends 37.4.
  - A report holds an answer block: its plan, run with a binding of the report's own, as whoever opens the report, and
    shown as its author chose.
  - Only Ask adds one, by keeping what it made. The owner moves, re-captions, re-shows or removes it. A copy copies its
    binding.
  - Kept again, the same report is brought up to date, unless it was edited in Studio since. Then it is kept as a new
    report only when asked.
- **Changed by asking (D419)**: amends 26.4, 36.5 and 36.8.
  - **How a question can change the open thing:** with something open, it may change it in one of two ways:
    - how it is shown or composed: an edit of named operations, nothing read, charged as a compile;
    - what one of its answers asks: a plan that replaces that answer.

    Either way the result is a version made by Ask, undone like any other.
  - **What the model is told:** the open thing's blocks and plans, never its words.
  - **Figures:** the model's words never state a figure. They refer to an answer, which is drawn as its own sentence,
    worked out for whoever reads it. Words carrying a figure are sent back once, then refused.
  - **How a new answer is first shown:** decided from the question's words and the plan's shape, never by the model;
    otherwise on its table.
- **Tables worked on by hand, and kept as a workbook (D420)**: amends 31.5, 37.4 and 42.
  - **Columns and sort:** an answer's table keeps its shown columns and sort as a version, by name only. A sort orders
    the rows only where the whole answer is on one page.
  - **Changing a value:** a row's record is changed through its Actions, never by typing into the table.
  - **Answers in workbooks:** a workbook holds answer ranges, each an answer's plan with the workbook's own binding,
    read live as whoever opens it and calculated over. Only Ask adds one.
  - **Keeping:** what Ask made is kept as a report or a workbook, and kept again only where it was not changed since.
- **Kept an eye on, built into an app, kept as a notebook (D421)**: amends 36.4 and 37.
  - **Keep an eye on it:** each answer is saved as a view, with a daily Cron telling the person on Home when it changes.
  - **Build an app from it:** what the answers are about is described to the AI FDE in the vocabulary's names only, and
    the AI FDE proposes the app.
  - **Kept as a notebook:** each answer becomes a question cell over the notebook's own binding.
- **Replays (D422)**: amends 31 and 41.
  - An answer that is one figure over time plays as a picture drawing itself from its own figures, never generated
    footage.
  - It is recorded in the person's browser, and kept in Files as an export carrying the markings of what it read,
    printed on every frame.
  - Reading aloud is the browser's and is not in the video.


## Deepening the ontology (D423 onwards, 2026-12-03)

Tommy, 3 December: "once these are done we need to deepen the ontology". The programme is
`siloOntologyDepthProgramme.doc.md` (D423 onwards).

- **A metric is an element of the ontology (D423)**: amends 21 and 25.
  - **What it holds:**
    - one object type;
    - a measure: count, sum, average, minimum, maximum or share;
    - for a sum, average, minimum or maximum, a numeric property;
    - up to three conditions in all, counting the conditions that say which records count and, for a share, those
      that make a record part of it;
    - a unit, which direction is better, a target, and a date property.
  - **How it changes:** like any element. It is put on a branch, merged through a proposal, versioned, deprecated and
    retired.
  - **Breaking changes:** changing what it counts is breaking. Its name, description, unit, direction and target are
    not.
  - **Checks:** it is refused when it cannot be worked out. Examples: a total of text, a share with no condition, or a
    percentage that is neither a share nor an average.
  - **Manifest:** a manifest lists metrics only when it has some, so manifest hashes made before D423 are unchanged.
- **Ask works a metric out as defined (D423)**: amends 26.2 and 26.4.
  - **What the model is told:** each metric the reader may use, by name, type and description. Never its conditions'
    values.
  - **How a named metric enters the plan:** the compiler expands it:
    - a share becomes its part and its whole counted, and the share of one in the other;
    - any other measure becomes one measure with its conditions.
  - **An unknown name:** a metric name the vocabulary does not list is sent back to the model once, then refused.
  - **Who may use one:** a reader may use a metric only when they may read every property it reads. Otherwise it is
    left out for them, and its measurement says so. Measuring metrics asks no model and is not metered.
- **Watched by a Cron, shown on Home and in apps (D423)**: amends 33, 35.5 and 40.3.
  - **Crons:** a metric condition holds when the metric goes off its target (off now, and not at the last run) or
    while it is off.
    - The metric is worked out as the Cron, and must have a target.
    - A Cron on metric and finding conditions alone needs no question. It reads the connections behind the metric's
      type, and it notifies or escalates.
    - Its notice counts the metrics off target, never their values.
  - **Home:** lists each metric off its target beside the scan's findings, worked out as the person may see it.
  - **Studio:** a metric widget shows one of the organisation's metrics in place of a measure of a set, worked out for
    the viewer with its target. A widget naming both, or neither, is refused, and so is a metric the bound version does
    not hold or has retired.
- **Link properties (D424)**: amends 21.8, 25 and 26.2.
  - **What they are:** a link type may declare up to twenty properties of its own. Each is read, route by route, from a
    field of the record holding the route's key: the junction for a many-to-many route, otherwise the record holding
    the foreign key. Silo keeps no copy of them.
  - **Changes:** adding one is additive. Renaming one, retyping it, or changing or removing its field is breaking.
  - **Where they are shown:** the object view shows each linked object with the values of the record joining the two.
  - **In questions:** a plan's hop may hold conditions on them. Only pairs whose joining record meets the conditions
    are linked, and the from side narrows to those reached. Such a hop is never computed from the Warehouse's link
    table.
- **The ontology as an API (D425)**: amends 60.4 to 60.6.
  - **The MCP server:** at `/api/mcp`, for API clients' bearer access sessions only. Each tool calls a public route
    under that route's own permission, as the client's principal: never as a person, never approving.
  - **Plans in names:** a public route runs a plan written in the model's names (`POST /api/v1/plans/named`), checked
    as a model's plan is. It is not metered.
  - **The typed SDK:** a TypeScript SDK typed to the model as the downloader may see it, from
    `/api/v1/developer/typescript-sdk`. It holds the client's id and secret and runs as a local MCP server over stdio.
  - **Expiry:** an API client made in Settings › Automations names its expiry (ninety days by default), as 60.4
    requires.

## The AI app builder (8 Dec 2026)

Tommy: "app builder would be better if it was an ai builder which creates a draft and you can edit it later allow for
more powerful and customisable pieces". The programme is docs/siloAppBuilder.doc.md.

- **Apps drafted by Silo's AI**: amends 35.7 and 62.1.
  - **What it does:** a person describes an app, or a change to the draft they have. Studio's worker drafts it as
    them, from their own vocabulary in names, and saves it as the draft under the lock they read.
  - **What the model is told:** names only (the person's vocabulary, confirmed Action types, the organisation's
    metrics), and the app as it stands for a change.
  - **Models and charging:** Studio may use the compile and compile_advanced roles, and is charged as Ask is.
  - **Review:** a draft goes to review as any other does.
  - **Undo:** a change can be undone while nobody has saved since.
  - **Generated apps:** `apps.generated_by` takes `ai_builder`.
- **Custom pieces**: amends 35.4 and 35.5.
  - **What one is:** an app widget whose drawing is code, `main(data)` in TypeScript returning HTML and CSS.
  - **Where the code runs:** never in the page. Studio runs it in the sandbox (D323: QuickJS in WebAssembly, no network,
    no host, 3 seconds, 64 MB) over the rows its sources hold as the viewer may see them.
  - **How it is shown:** the page cleans the HTML (allowed elements and attributes only) and shows it in a frame
    sandboxed without scripts. The frame's own policy runs no script and loads nothing but data: images and Silo's own
    fonts.
  - **What it can do:** a click picks one of the rows it was given, or opens one of its declared Actions in Silo's own
    form. It never writes.
  - **Review:** it is reviewed with its app before anyone else runs it.
- **Filters read today**: amends 21.13. An object set's filter may read `today`, the date in UTC as text, beside
  `now`.

## Several systems at once (D428, 2026-12-10)

- **A list of systems**: amends 16.3 (the AI route's inputs). Besides documentation, an address or a
  description, the route takes a list of up to 50 systems' names. Each is found, written and tested
  as one connector is, in the background, as the person who typed the list.
- **Finding documentation**: amends 16.3 and 36.7. Where the cell searches the web (never the
  sovereign build), the builder sends a search for each name's API documentation, the name alone,
  and gives the model the results with the catalogue's matching connectors. The model names the
  system, its maker, the maker's website and its documentation; documentation is used only on the
  maker's own site (the same registrable domain). A cell without web search works from the catalogue
  and the model alone.
- **Asking**: a name that means more than one system waits for the person to choose. One with no
  documentation Silo can read asks for its address; where nothing is known and no site answers, the
  person is told to raise a ticket.
- **Finishing**: amends 16.6. A list may say that each system passing its tests is confirmed (every
  proposed object accepted, the person who typed the list recorded as deciding) and activated. The
  registry's own rules still decide: without connector.verify, or the right to activate, it waits to
  be confirmed.
- **Telling**: amends 7.5 (background work). A list's jobs tell the person once, when the last of
  the list's work ends, not once a system.

## Documentation in parts, and failures investigated (D429, 2026-12-10)

- **Reading documentation**: amends 16.3 (parse). Documentation is read a heading at a time, each
  part addressed on its page. Where it does not fit one request to the model, every part is scanned
  first (several requests at once) and the writer is given a map of the whole with the parts it
  points to; any other part is asked for by its address. What one request carries stays within the
  model gateway's request bound.
- **Correcting**: amends 16.3 (reconcile, conform). A failed read or a failed conformance test is
  investigated: what failed, with the documentation's parts for those objects, goes to the model,
  and its correction is tested again, a few rounds at most. A round that fails the same way, or a
  correction that changes nothing, ends it. A failure that is the system refusing the sign-in is
  never sent to be corrected: the build stops, saying the keys or sign-in were refused.
- **Issues flagged, last, with what is needed** (10 December 2026): amends 14.7 and 16.3. A system
  Silo cannot connect alone is flagged and listed after the rest, saying what would unblock it; its
  API description file may be given on the list itself. A connection whose newest re-check found it
  unhealthy is listed as needing attention, and nothing is done about it until a person chooses.

## Ways of signing in (D430, 2026-12-10)

- **The manifest**: amends 14.1 and 15.1. A manifest may list every way its system offers to sign in
  (`authOptions`, two to six), each with a name, a label, a sentence on what it takes, its auth and
  its steps outside Silo. Its `auth` and `connectGuide` are the first way's. Only for a system reached
  over HTTP from the cell; every way's strategy must be one its protocol's engine runs.
- **The connection**: amends 14.7. A connection keeps the way its person chose
  (`connect.connections.auth_option`); none is chosen for them. Until one is, it takes no secrets and
  starts no sign-in. It signs in, reads, writes and is tested by the way chosen. Whoever may give it
  its secrets chooses; choosing another way revokes every credential it has, and
  `connection_auth_option_chosen` records it, from and to.
- **Writing**: amends 16.3. The writer gives every way the documentation gives, by the scope names it
  gives now, and the steps for each way that needs them.

## A refused sign-in, read and corrected (D431, 2026-12-10)

- **What the system said**: amends 15.3 and 14.5. A refused sign-in keeps what the system said
  (the OAuth error and its description, a token endpoint's error, a refused read's reply), at most
  400 characters, with any long opaque run and any value pattern removed. It is shown to the person
  and given to the writer; it is never a secret or a record value.
- **Whose it is**: a scope the system no longer has or never had, or one a request needed that the
  connector did not ask for, is the connector's; anything else is the person's, said to them with
  what to change. `oauth_flow_completed` records the closed-set reason.
- **Correcting**: amends 16.3. On a connector Silo wrote whose connection is still being set up,
  the connector's fault is corrected from its documentation as a background job, the refused way's
  sign-in only; never to a host the person was not shown. The person is told what changed and signs
  in again. A connection in use, or a connector Silo did not write, is told to raise a ticket.

## A throwaway setup environment (D432, 2026-12-10)

- **New**: amends 16 and 10. A cell may run, for one person's request, a provider's own command-line
  tool (from npm, at a pinned version) in an environment made for that request and deleted when it
  ends. It is given the person's credential for the tool for that run only, and reaches only its
  registry and the provider, through the cell's allowlisting proxy. Hosted and self-managed cells run
  it on Kubernetes (hardened pod, network policy to the proxy alone); it is never run on an
  air-gapped install.

## "Set it up for me" (D433, 2026-12-10)

- **The manifest**: amends 14.1 and 15.1. A way of signing in may carry `provision`: how Silo makes
  what it needs at the provider with the provider's own command-line tool (npm, a pinned version),
  in the setup environment (D432). Its steps are arguments or files, never a shell; the person's
  values reach the tool only as environment variables; what is kept is read from the steps' printed
  JSON into the way's fields or the organisation's app for the connector; what the tool cannot give
  back is asked of the person last.
- **The person's values**: sealed by the credential service when given, held sealed for the one job
  that runs the tool (at most 30 minutes) and taken once. Never in a job's record, a log or an
  event; nor is anything the tool made.
- **Where the steps come from** (11 December 2026, found walking HubSpot): an API reference rarely
  says how to make an app with the provider's tool, so after the sign-in guides the builder follows
  the links from the documentation and setup pages to the tool's own pages (an address naming a CLI,
  a command line or its commands) and on to those about running it unattended (continuous
  integration, environment variables). Where those pages say to install an npm package, the tool
  describes itself: installed at its current version in the setup environment with no credential,
  its help for the commands the pages run, its executables, and the environment variables its own
  packages read (HubSpot's pages never say which variables its CLI signs in from; its code does).
  The writer is given these, may ask once for pages they link to, and writes the steps from them
  alone.
- **What is kept**: steps only where the package, every flag and every variable appear in those
  pages or the tool's own description, every host is on one of the provider's own domains (those it
  is read at and signs in at), and the tool is at npm with that executable. The version kept is the
  one npm has when the connector is written, never one the writer gave. A way with no scopes of its
  own (a token the tool makes) is made with the scopes the other ways ask for.
- **When a run fails**: the tool's errors are read before what it printed as JSON. A scope the
  provider no longer has is corrected in the way the scopes belong to and the run made again (D431);
  a host the tool may not reach, or a failure that says nothing of signing in, goes back to the
  writer with the steps and what happened, corrected from the same pages read again and run again;
  at most two corrections a run. Keys the provider did not take, and a scope it has but withholds
  from this app until asked ("contact support to request access"), are the person's: said as the
  provider said them, with what to do, never worked around.


## Connecting without a scope the provider withholds (D434, 2026-12-11)

Tommy, 11 December 2026, after the HubSpot walk stopped at "crm.objects.emails.read isn't available to this app":
"yes set it up without".

- **The choice**: amends 14.1 and 15.1. Where a provider says, setting up (D433) or signing in, that it
  will not let this app have a scope Silo asks for until it allows it, and names the scope, the
  person is told so and offered to connect without it: "Set it up without crm.objects.emails.read"
  beside the setup form, "Sign in without it" where they report what a sign-in page showed. Nothing
  is left out unless they choose it; where the provider names no scope, they are told to ask it for
  access, or to raise a ticket naming the scope.
- **Where it is kept**: on the connection, not the connector (`connect.connections.scopes_left_out`,
  who chose it and when; `connection_scopes_left_out` records from and to). It is this account's
  app that the provider holds the scope back from, and a connector may be shared (D406). Only a
  scope the connector asks for may be left out; whoever may give the connection its secrets decides
  (as D430). Nothing it already signed in with is revoked.
- **What it changes**: every service reads a connection's manifest through `manifestForConnection`,
  which now asks, by every way of signing in, for none of the scopes left out: the sign-in page, the
  steps the setup tool runs, the scopes shown in the guide. A correction (D431, D364) that adds the
  scope back changes nothing the connection asks for.
- **The records that need it**: left out by the read that follows, as any object that cannot be
  read is, and named with why (reason `scope_left_out`, the scopes). They are never sent to the
  writer to be corrected, and a refusal naming a scope left out is never the connector's to correct.
  Silo does not guess beforehand which objects need it: the read names them.
- **Asking for it again**: the connection's setup says what it connects without, with "Ask for it
  again". Once emptied the scope is asked for from the next sign-in or setup; reading it again
  (Read it again) brings back what needs it.


## Connect guides and "Set it up for me", the same for every connector (D435, 2026-12-12)

Tommy, 12 December 2026, on the three faults the HubSpot walk left (scopes written out in its guide, a step saying the
return address "must start with https" beside `http://localhost`, and setup steps written for both ways in one run and
for one in another, with no reason): "yeah work through each". None is HubSpot's alone; each is fixed for every connector.

- **A guide's scopes**: amends 14.9 (D367, D371). A guide names the scopes to allow as `{silo.scopes}`, filled in
  where it is shown with those the connection asks for now: after a correction, and without those it connects
  without (D434). The writers were told so already; now whatever they write is held to it. Each version saved
  (`createManifestVersion`, however it was written) has the scopes its guides list put back as the placeholder, those
  the version before asked for included, so a retired scope is not left in the text; a version saved before is shown
  the same way. Only a list is put back (two or more, written as a list, at least one plainly a scope's name) or the
  one scope a connector asks for: a word that is also a scope ("oauth", "email") in a sentence is left alone.
- **The scopes a way is given**: the setup view gives each way of signing in the scopes allowed at the provider
  (`scopes`): its own, or for a way that asks none (a token made in the provider's settings), those the other ways
  ask for. Its guide's writer is told them; the page fills the placeholder with them and shows them as "Scopes to
  allow".
- **The return address**: the guides' writers leave out what a page says the address must be (https, localhost):
  Silo shows its own beside the steps.
- **Setup steps for each way**: amends D433. Where Silo sets up one way with the provider's tool and its writer
  declined another from the same pages, the declined way is asked about once more, given the steps that worked. A
  way still without steps keeps why (`cannotSetUp` on the way, an everyday sentence; never beside steps), kept
  through corrections as steps are, and the connection says it where "Set it up for me" would be: "Silo cannot set
  this way up for you with HubSpot's own tool. … Follow the steps below instead."


## Migration checks (D436, 2026-12-12)

Tommy, 12 December 2026, on a merger moving millions of records into one system: "add these There's no ready-made
reconciliation report comparing counts and totals between the old systems and the new one." Programme and design:
docs/siloMigrationProgramme.doc.md. A new permission (`migration.check`, members), a new section (Connections, Migration
checks) and new audit events (`migration_check_created`, `_changed`, `_deleted`, `_run_started`, `_run_completed`:
references and counts only). Silo keeps a check's figures and the identifiers and field names of what differs, never a
record value; values are read live, as the person, when a difference is opened.


## Bulk writes and bulk loads (D437, D438, 2026-12-12)

Tommy, 12 December 2026: "Silo writes through each system's normal interface, at the rate that system allows. I found
no code using the bulk loaders that ERPs and CRMs provide, so loading millions of rows through Silo would be slow. add
these". Design: docs/siloMigrationProgramme.doc.md. Amends 14.4 and 42.5 (a manifest's `writes.bulk`: a batch, or an
import job), 44 (a new approval subject, `bulk_load`, resolved under the target connection's policy as a change of
that many records), 10.4 (an execution grant may name `bulk_load`), and adds Connections, Bulk loads, and the events
`bulk_load_requested`, `_approved`, `_rejected`, `_started`, `_completed`, `_failed`, `_cancelled` (counts and codes
only). A load runs in the session of the person who starts it, after approval, and carries on from where it got.


## Silo's AI writes a connector's writes, and the scopes they need (D439, D440, 2026-12-12)

Tommy, 12 December 2026: "it should do this now" (that the AI writing connectors adds a connector's bulk interface,
D439), then, on its ordinary writes: "yes". Amends D364, which took out every write the model offered ("adding a write
is a person's"), and 14.4 and 15 (scopes).

- **What is written**: for a connector written from documentation, after its reads, guides and setup steps, each kind of
  record's create, change and remove requests (D440) and its bulk interface (D439), from the documentation's pages
  about them and pages they link to. An entry is kept only where every word of each path is in the pages, a create
  names no record while a change or removal names one, and the whole manifest holds with it. "Read it again" writes them
  for records that have none; writes a person or an OpenAPI description gave are kept.
- **Write scopes**: each way of signing in may carry `writeScopes`, the scopes only writing needs, each one the pages
  name (others are left out and said). A connection asks for them only once it is allowed to write
  (`connect.connections.write_access`, set by whoever may give it its secrets; event `connection_write_access`):
  `manifestForConnection` adds them to every way's scopes, so signing in, "Set it up for me" and the guides follow.
  Otherwise a connection asks for what reading needs alone. Stopping it disables writes.
- **Unchanged**: nothing is written through any of this until the connection's write test has created, read back and
  removed a test record (and, for a bulk interface, done the same through it) and someone has enabled writes; every
  change is approved under the connection's policy; an AI-written connector's writes change at most 100 records at a
  time unless an admin raises it.

## A sovereign Warehouse kept on site (ENG-593, 2026-12-14)

Tommy, 14 December 2026: "let a soverign build store on site". Amends 6.5 (what the sovereign build compiles
out) and 69.18 (the Warehouse "is never available in the sovereign cell"); follows D326 (copies where the
customer keeps them).

- **The Warehouse in the sovereign build**: carried, but only kept in the organisation's own store. Silo's
  BigQuery stays compiled out, so the sovereign cell never has a Warehouse of Silo's own; its releases carry
  the Warehouse services and the `warehouse` capability, never `bigquery`.
- **On site only**: in the sovereign build every copy kept in the customer's store (Import rows, a lake,
  files, a series Silo's files, the Warehouse) is on site: a database, file share or SFTP server reached
  through the organisation's Silo Agent. A cloud warehouse, a bucket, or a server the cell reaches itself is
  refused when the store is checked and on every write. Reading and removing are never refused, so a purge
  or retention sweep always reaches what is there.
- **The Action ledger** (48.2): in a cell without Silo's BigQuery, a Capture Silo may still hold it (D205),
  or a Warehouse kept in the organisation's own store may; one Silo holds it.
- **Unchanged**: choosing a store still needs `silo.enable`, a passing store check and the store disclosure
  accepted; direct SQL access, hand-over and export of a kept Warehouse are refused, as anywhere.

## Screen scraping, for a system with no API, database or file (D327, ENG-363, 2026-12-14)

Tommy, 28 November 2026: "add screen scraping for worst case". Adds a protocol to 14.4 (the connectors
by kind: after email fallback, for a system with nothing else to read) and to 10.4 (what the agent runs);
follows connections-are-data (14.5): the steps are the manifest's, versioned and approved with it.

- **What it is**: a browser connection's manifest names the system's web address, its sign-in steps and,
  for each object, the steps that read its records (a table, repeated elements or single values) and,
  optionally, one record's page; a write's steps fill and submit the system's own forms. The Silo Agent runs
  them in the Chromium-based browser its host's owner installs and names (configuration `browser`): headless,
  driven over the DevTools protocol on a pipe, never a debugging port.
- **Reach (10.7)**: only the origins the manifest names, each on a host within the agent's `targets`; the
  browser's resolver knows only those hosts, and every request is checked before it goes.
- **Reads (10.4)**: after signing in, a read sends only GET requests, unless the agent's owner lets the
  connection's reads post forms (`browserReadsPost`). Writes (45.2) run only on the execution grant for
  exactly their steps; each must see the system's confirmation, and Actions reads the record back.
- **The login (10.7)**: a username and password, sealed to the agent for each piece of work and typed from
  locked memory; the steps name it, never hold it. No screenshots, no downloads but the one export a read's
  step asks for, a fresh profile each run.
- **Where a step fails**: reported as its place (the sign-in's or the object's) and why, never the page's text.
- **Recording**: a session recorded in Chrome's Recorder (DevTools) is imported in the connector builder, in
  the person's own browser; the login's typed values are dropped, never sent.
- **Also covered (the limits first stated, fixed 14 December, ENG-599 to ENG-607)**: frames of another
  origin and framesets; windows a page opens; a write's file uploads and a read's downloaded export;
  one-time codes from an authenticator secret sealed with the login; reads narrowed at the source by the
  steps (filters, sort, limit), so a Silo copies a large system part by part; Windows agent hosts (built,
  to be run at commissioning); Silo writing a browser connector from the pages it sees through the agent.
- **Not covered**: codes sent by text or email, and push approvals; writes written from pages (they are
  recorded); a read the system cannot narrow is bounded by the step's wall time.

## C.H.A.O.S: links proposed, then proven against the source (D441, ENG-636, ENG-637, 2026-12-17)

Tommy, 17 December 2026: "this is how we are doing data now is chaos." C.H.A.O.S (Contextual Heterogeneous Accelerated
Ontology System) is how Silo establishes relationships between records: **discover probabilistically, validate
deterministically, learn continuously, evolve safely.** The controlling specification is confidential (Tommy's
C.H.A.O.S full specification and its Confluence engineering record); the design and build stages are in
`docs/siloChaos.doc.md`. Amends 21.8, 22.4, D75 and D408, and invariant 4.

- **Invariant 4 (approved by Tommy, 17 December)**: "exact resolution only" stays for declaring two records the same
  entity. Links are proposed by C.H.A.O.S and used as fact only once validated against source data within their scope,
  or confirmed (D441).
- **The map**: `ontology.relationship_patterns` holds one row per pattern (how one kind of record refers to another,
  never an instance): its state (Discovered, Inferred, Validated, Confirmed, Rejected), a separate stale flag,
  confidence from independent evidence, provenance and the route that materialises it.
  `ontology.relationship_evidence` holds each test or decision, counts and keyed fingerprints only, never values;
  `ontology.relationship_pattern_events` its history. The database refuses a validation without a passing test of the
  pattern's own, a rejection without a failing test or a person, and a found link confirmed without a person.
- **Discovery** enters what D408 finds on the map, Inferred where D408's rule found it credible, Discovered otherwise,
  and links read from matching names (D75) as Discovered. A declared key or a link a person declared is Confirmed: it
  is deterministic (CH-21).
- **Validation on use**: every answer, saved view, app and Cron runs through the executor, which, before reading
  anything, tests each inferred route the plan crosses that is neither Confirmed nor Validated for the connector
  versions it is read through: the holder's distinct values across the whole object (or both ends of them in sort
  order where they cannot be had), up to 1,000 spread across them, looked up exactly in the target system;
  uniqueness, chance matches and coverage. A link that fails is Rejected and refused (`query.link_failed`), naming
  what was found; one that cannot be tested is refused as unchecked (`query.link_unchecked`) and its confidence is not
  lowered. The answer's lineage names the validation each hop stood on.
- **Compile** tells the model which inferred links are proven, tests the links a plan crosses before it is answered,
  and sends a plan whose link failed back to the model once to try another route.
- **Independence (CH-34)**: each value tested is fingerprinted under the organisation's keyed hash (credential
  service, purpose `relationship_evidence`); only values never tested before change confidence. A test's verdict stands
  on every value it read: its exact lookup in the target is not discovery's containment in a sample of keys.
- **Links applied before D441** are held as Inferred until tested; each is tested the first time a question crosses it.
- **Stage 2 (ENG-638)**: links tested in the background after a system's types are applied; anyone who sees the
  ontology may dispute a found link (tested again before its next use) and a person with `ontology.confirm` confirms
  or rejects it; answers name how each link they followed is known; links found but not in the ontology are offered
  to the model and followed only once proven, and a plan cannot carry a link the map does not hold.
- **Stage 3 (ENG-639)**: a source change found by connector maintenance makes the found links there stale and re-tested;
  every re-check re-tests proven links on a fresh read; a failing test looks for a shared cause and keeps the link for
  the rest where it finds one; the owners of what uses a link that stops holding are told (notice
  `relationship_devalidated`); a person's latest decision can be undone; background tests are ranked by what they teach.
- **Stage 4 (ENG-640)**: measured. The benchmark counts wrong links used as fact before (D408) and now, and a
  synthetic trap company plants four traps; the DCL acceptance test runs on synthetic systems. On 18 December 2026,
  across three companies, wrong links used as fact went from 4 to 2, and no right link was rejected. The two left are
  coinciding codes and dates matched as keys, which are for meaning (stage 6). Measuring found and fixed two flaws:
  first validations could not pass on large tables, and a test read one end of the values in sort order.
- **Stage 5 (ENG-641, CH-78, CH-79)**: Silo learns the mechanism.
  - The same key written differently is converted both ways: prefix, zero padding, check digit, case.
  - Keys of two or three fields are found and followed whole.
  - A group of records keyed in another field is learned when a test finds the link holds except for that group, and
    is followed for its records alone.
  - Chains of links an answer crossed are kept and offered again while every link stands; each record is still
    checked.
  - Links between records of the same kind are measured as hierarchies (depth and loops).
  - The object view checks link standing as answers do.
- **Stage 6 (ENG-642; v1.2 items 1 and 2)**: meaning and time.
  - Each found link carries a meaning: its role (what the field holding the key calls the record it names), its
    direction and its authority (the source's names, a person's confirmation in their own words, or a declared key).
  - A found link is used as fact only once its values hold and its meaning is established. One whose field names
    something else (a station holding store codes) waits for a person's confirmation.
  - A link into a date, time, amount or flag that is not its records' declared key fails on its meaning.
  - Compile names every link's meaning, so two links between the same types are never taken for each other.
  - A key held once per period (revisions in effect from a date) is followed at each record's own date, never the latest
    by default. A record in no period then is said to be unknown, and a record that changed after the date naming it is
    said to be shown as it is now. A new period makes nothing stale.
  - Measured on 18 December 2026 across five benchmark runs: wrong links used as fact went from 5 to 0, and no right
    link was rejected. Five true links named for a role (a tool's maker, an asset's manufacturer, a premises' zone) wait
    for a person's word.
- **Stage 7 (ENG-643; v1.2 items 3 and 5)**: discover from everything.
  - Joins already written down (a report's or view's SQL, query history, an integration's mapping, a data dictionary)
    are read for their structure and entered as candidates; the text is dropped. A dictionary documents meaning.
  - Signed vendor schema packs from public documentation, reviewed by two people and verified by the catalogue,
    propose a product's own links where an organisation holds its tables.
  - A fingerprint index (keyed hashes, never values) finds exact keys across every system, past D408's bounds.
  - A scorer fitted on synthetic companies only, moved by each organisation's independent labels, orders tests and
    never decides use.
  - Every candidate is validated against the values before it is used.
- **Stage 8 (ENG-644; v1.2 items 9, 7 and 4)**: findings and proof.
  - An answer's links' evidence is shown as an auditor reads it, and each link can be tested again now, with the
    differences from then said. A replay of the sources as they were is unavailable: Silo keeps no copy of them.
  - Links something depends on are tested before anyone asks.
  - A reference, by a link proven as fact, to a record that does not exist is a finding; an unproven link raises
    nothing, and a source that does not answer is never a finding.
- **Stage 9 (ENG-645; CH-15 to 17, CH-90 to 95)**: wherever the data lives.
  - A link on the map is shown only to someone who may read both its systems and every field it names. What its
    evidence found is shown only where those fields are shown plainly and the reader holds every marking on its
    evidence. Others are counted, never named.
  - Evidence keeps the markings on what it read, as they were when it was made, and the pattern gathers them.
  - Where what Silo may read in a system changes, the proof is out of scope and the link is tested again.
  - The Warehouse may answer across a found link only from a copy of a time from which the link has stood unbroken.
  - Copies count once in the scorer's labels.
- **Stage 10 (ENG-646; CH-80 to 87), D442: workflows evolve safely.** Tommy, 17 December 2026 (ENG-617, ENG-636 v1.1):
  a newly validated relationship may trigger a check of the workflows it could improve or correct; read-only workflows
  update automatically only within limits their owner set, where both checks pass and nobody gains access to new data;
  writes, Actions, approvals, access and results beyond the limits wait for a person; with no limits, or a check that
  is inconclusive, a person reviews.
  - Built for pipelines (`docs/siloChaos.doc.md`, "Evolve safely"): a join on unproven or rejected fields is offered the
    link's key, written by Silo (no model), the result keeping its columns. Two checks: the link holds, and both
    versions compared over one fresh reading (rows, totals, rows into and out of the join, columns, what more is read).
  - Each update is a new immutable version; the owner is told; restoring a version whose join stood on a link that no
    longer holds is refused.
  - Invariant 9 is read as met: the owner's limits are their standing decision, as a schedule runs on its owner's
    authority (D241), and a service principal executes within it. Pending Tommy's confirmation of that reading.
- **Stage 11 (ENG-647; CH-107, CH-108): the deployment test.** CH-107 and CH-108 are Decided (v1.1). The definitions
  of a verified connection and a useful initial map were fixed on 18 December 2026, before the test
  (`docs/siloChaos.doc.md`, "At scale"). They are Proposed until Tommy confirms them.
  - Result on the local test Silo, with 100 synthetic systems and the connectors given: 100 of 100 verified in 5
    minutes 43 seconds, and no wrong link used as fact. Of 185 true links, 88 are proven and 93 wait for a person's word.
  - The scale milestones wait for paid capacity, which needs Tommy's approval. CH-100 to CH-106 stay Proposed.
- **Tommy's answers on stage 11, 19 December 2026** (ENG-647). Pipeline updates are autonomous within boundaries the
  owner approved: validated, versioned, auditable, reversible, with no new write authority. The CH-108 definitions stay
  as the deterministic baseline, with his proposed targets (not engine thresholds): at least 95% verified on its own, at
  least 99% discovered, at most 10 human confirmations, no wrong link used as fact. No paid cloud capacity yet; the 1
  million-entity run is local and isolated; the Silo-written connector test is costed first. Synthetic results are
  reported apart from production capability.
  - **Invariant 9, clarified** (ENG-648; proposed 19 December, approved by Tommy on 25 December 2026, D-52): a standing decision, made explicitly by the person who owns what it governs and stating its bounds, is that
    person's decision. Silo may act under it without asking each time only on what stands as fact, with the owner's
    authority and nothing more, within the bounds and with checks passing, as a new audited and reversible version the
    owner is told of, while the decision has no default, is the current owner's, and can be withdrawn. Wording in
    `docs/siloChaos.doc.md`. Built against it: stage 10 counts only links that stand as fact (validated with their meaning
    established, or confirmed), and limits count only while their setter owns the pipeline.
  - **Stage 12 (ENG-649): more proven without a person.** Abbreviations of the record or key a field refers to (PRJ_CD
    for a project code) are names that say its meaning, read deterministically. Links whose values hold but whose
    meaning only a person can give are asked about once for each name, a kind of record at a time, those a task needed
    first; one answer decides every field shown under that name.
  - **Stage 13 (ENG-650): incomplete source data.** Decided by Tommy on 25 December 2026 (D-54): containment measured
    over rows as well as distinct values, with D408's own numbers, the values naming no record raised as findings.
  - **A name's answer for systems connected later** (D-53, 25 December 2026): a person's answer about a field name is a
    standing decision under invariant 9 for fields of that name connected later, listed where it can be withdrawn.
  - **A pipeline version Silo released on a link that stops holding** (D-55, 25 December 2026) is not run; its owner is
    told and offered the version before it. A version a person saved or approved keeps the caution.
  - **Stages 14 to 17** (ENG-651 to ENG-654): the isolated 1 million-entity run; a costed plan for the scale milestones;
    the cost of the Silo-written connector test; task accuracy and fault tolerance in two layers (structured plans, no
    model; then Ask, paid, after an estimate).
- **Thresholds**: D408's (90% of the values keys, with 0.9 credibility, from ten or more values; a few values all keys
  and named or distinctive), configurable; the specification leaves final values open until measured.

## The Developer area (D-45, ENG-749, 2026-12-25)

Tommy chose D-45 (a) on 25 December 2026, as `docs/siloDeveloperMode.doc.md` 2.11 proposed. Amends 33.3.

- **33.3.** The sidebar gains a **Developer** area in Manage Silo, after Files. Unlike the other areas, it is listed
  only for holders of `developer.use` (the Developer role an Admin gives), not shown disabled to everyone else: it holds
  the person's own credentials and signed-in tools, as Account does. Its sections are Getting started, Credentials and
  tools, Usage, Webhooks, API explorer, Code examples and Docs. Webhooks is the same page as Connections › Webhooks,
  whose home stays in Connections.

## Storage at a rate per TB, bought upfront (ENG-671; decided 20 and 25 December 2026)

Tommy decided on 20 December 2026 how storage in a Silo-managed Data Silo is priced (docs/siloDataSilo.doc.md, section
2, item 1), and on 25 December 2026 (D-59 (a), "agree with all your recommendations") that storage paid for upfront
covers every byte Silo holds for an organisation, not the Data Silo alone. Amends 74.1, 74.2 and 74.5.

- **74.1.** Storage is bought upfront, for everything Silo holds for the organisation: the Data Silo, Capture's
  Postgres, Import files, BigQuery and the Object Index. A contract commits to it for its term, one or more years, and a
  self-serve plan includes a fixed amount (D-46) with more bought upfront. It is priced at one rate per TB-month, not at
  provider cost plus 10%, and is never billed monthly in arrears: each month's measurements are recorded against what
  was bought (the provider's cost behind each Silo kept for margin), and every line is recorded as not billed. For the
  Data Silo, the measured amount is stored table data after compression, before Silo's own replicas and backups,
  averaged over each day; standard replicas and backups are inside the rate. Compute is priced apart, within the Data
  Silo package. A customer-hosted Data Silo and the organisation's own warehouse carry no Silo storage fee.
- **74.2.** The storage bought is the allowance, across every store. Everything held past 80% and 100% of it is warned
  of, more is offered for the rest of the term, and Silo keeps writing; it never stops at the limit (ENG-682; D-59).
- **74.5.** A contract states the storage it commits (every store) and its Data Silo compute, invoiced upfront with the
  contract for one or more years. The meters are then a check against what was bought, not the bill.
- **The figure** stays internal (a planning figure of £25 to £30 per TB-month) until a representative load has shown
  that compressed table bytes are measured reliably and what a retained TB costs with backups and replication.
- **Built on 25 December 2026 (ENG-671):** the allowance covers every store (`billing.storage_allowances.store` 'all';
  one recorded for the Data Silo alone before is read as the whole); metering checks everything held after any store's
  measurement; the month's Silo lines are recorded as not billed, paid upfront; Billing's Storage section shows
  everything held against what was bought, by store, and the Siloes page that showed charges shows usage, with no money.


## Sign-in and sign-up as Microsoft's flow, with every way to sign in (ENG-761, 2026-12-26)

Tommy, 26 December 2026: "copy microsoft ensure all aisng in options are there". The flow and layout follow Microsoft's
sign-in; Silo's own wordmark, colours and type are kept, so the page never reads as someone else's.

- **55.3 (sign-in).**
  - **Email first.** The person's address comes first, on a card of its own, with "Sign-in options" under it.
  - **Single sign-on found from the address.** Where the address's domain is verified by an organisation that signs in
    through an identity provider turned on, the page goes to that sign-in (home realm discovery). This is decided by the
    domain alone, never by whether anyone has the address.
  - **Otherwise the password.** The address is shown at the top, with a way back.
  - **The organisation's short name is no longer asked for.** A person is one in the cell, with one password, so
    address and password are enough. A person in several organisations chooses one, and only once the password is
    right. Every failure answers as before, an organisation named or not. A failure is recorded in each organisation the
    person belongs to.
  - **Password reset by address alone.** It is recorded in each organisation the person belongs to.
- **55.4 (second factors).**
  - **Passkey sign-in with no password.** A passkey signs a person in with no password: user verification is required,
    so the session starts with its second factor satisfied (session method `passkey`). Security keys and passkeys
    registered from now on are discoverable where the authenticator can be.
  - **Recovery codes.** Ten at a time, shown once and kept only as SHA-256 hashes. They are made from the account's
    Security page once a second factor is set up and verified, and each works once in place of the second factor.
    Making new ones ends the unused old ones.
  - **Verifying lists every way the person has.** "Verify your identity" lists each one: authenticator code, passkey or
    security key, recovery code.
- **Sign-up (decision 2026-11-14)** uses the same cards, one thing a card: the work email, the name, the
  organisation, then the plan on a wider card. The emailed link's page is "Create a password".
- **Not built:** a Silo-wide "Continue with Microsoft / Google" for people whose organisation has no identity provider
  of its own. It needs Silo's own app registrations with Microsoft and Google; this is Tommy's decision.

## A connection's team, and who may add connections (ENG-762, 2026-12-26)

Tommy, 26 December 2026, of "Team that owns it" on a new connection:

> default it to the team the creator is in. super admin assigns to a team or themselves. So an admin can create
> departments, with a departmental admin which can add connectors or any user can create connectors or only super admin
> depending on organisation settings.

- **14.7 (a connection's owning scope).**
  - **Not asked.** A new connection belongs to its maker's team, their primary team first, where they may add
    connections there. Someone in several such teams may pick another of theirs.
  - **Super admins** may give a connection to any team, or keep it organisation-wide.
  - **The organisation-wide team:** one per organisation, at the top, named after it. It is made the first time it is
    needed, and is where a super admin's connection goes when they are in no team, so a new organisation's founder is
    asked nothing.
  - **API and CLI:** `createConnection` takes the team as optional and applies the same default.
- **56/57 (who may add connections).** An organisation setting, which only a super admin changes, decides who may add
  connections. The policy service applies it wherever `connection.create` is decided and in the teams offered.
  - **Anyone** holding the permission. This is today's behaviour and the default.
  - **Team admins and super admins.** A team admin is someone with `scope.manage` at the team, which is a department's
    Admin role given in it.
  - **Super admins only.**
- **Departments and their admins** are teams in Settings › Teams (formerly Scopes), with the Admin role given within a
  team. The setting is on that page.

## The AI engineer: a simpler start, its kind from the deployment, a monthly limit, and its steps shown (ENG-763, 2026-12-26)

Tommy, 26 December 2026, of the "Start an AI FDE engagement" form:

> its all a little complicated and for example those who are on a shared cloud should [not] be able to do a soverign
> engagement and token budget is confusing. im not sure it neccerarily belongs in connecotrs and process it must follow
> should be enforced

**Where it lives (49).** It is called the AI engineer in the product and is under Apps and tools at `/studio/engineer/`,
since its work ends in Actions, apps, checks and dashboards. The old address `/connect/fde/` opens it there with its
parameters kept. The service, its permissions (`fde.*`) and its API paths keep their names.

**Starting it (49.1).** It asks for two things: a name, and "What should it build or improve?". The person who starts it
is its owner, who signs off each step and may hand that to someone else.

**Its kind (49.2) is never chosen.** It follows the deployment and the organisation's settings:

| Kind | When |
|---|---|
| Sovereign | On a sovereign cell (its kind or its build), where the cell's model routes already keep every call to the models it allows. An organisation on a shared cell is never sovereign. |
| Regulated | Where the organisation has regulatory review on (below). |
| Enterprise | Where its entitlement is a contract. |
| Standard | Otherwise. |

Before this change the kind was stored and shown but changed nothing. The form's claim that "Regulated requirements are
escalated to your compliance officer" was not true until this change built it.

**Regulatory review (53.4).**
- **The setting.** An organisation setting, changed only by a super admin, on Settings › Tokens and allowances.
- **What it does.** A requirement that comes from a law, regulation, licence or industry standard has the concern
  `regulatory`. The model may propose one, and a person may add one. With the setting on, it goes to the named
  compliance officer:
  - An escalation (`regulated_requirement`, to `compliance_officer`) is raised as it is proposed.
  - The officer is told once, in the product and by email.
  - The officer alone confirms, changes, withdraws or waives it, and their decision closes the escalation.
- **Effect on building.** Nothing is built for the use case until they have decided, since a proposed requirement holds
  the use case at asking.
- **Where the officer sees them.** On the AI engineer's page, under "Waiting for you as compliance officer".
- **With the setting off,** a regulatory requirement is the use case owner's, as a business one is.

**Budgets (52.5, 52.6).**
- **Payment.** Unchanged: the contract allocation, else the starter's bought tokens.
- **No budget on the form.** An engagement has no token or model-cost budget of its own unless one is set through the
  API.
- **The monthly limit.** It works within the organisation's monthly limit for the AI engineer:
  - **Set:** in pounds at the top-up price of £20 per 100 tokens.
  - **Default:** £500.
  - **Who changes it:** someone who manages billing, or a super admin, on Settings › Tokens and allowances.
- **Enforcement.**
  - Metering refuses a charge to an engagement past the limit, holding the organisation's settings row for the
    charge.
  - The orchestrator pauses at the limit and the page says so.
  - Nothing starts or resumes until the limit is raised or the month turns. The month is the calendar month, UTC.

**The steps (50).** The page shows its work as six steps in a fixed order over the ten stages the server runs:

| Step | Stages | Signed off |
|---|---|---|
| Systems ready | 0 to 4 | Stages 0 to 3 pass on their own once their checks are met, since connecting a system now does that work. The owner signs off at stage 4. |
| Actions | 5 | By the owner, who needs `mutation.policy` on each connection in scope, as before. |
| Apps | 6 | By the owner. |
| Checks and detectors | 7 | By the owner. |
| Scenarios | 8 | By the owner. The only step that may be skipped. |
| Hand-over | 9 | Ends with the hand-over. |

- **What the server enforces.** The order, the checks and who signs off.
- **A stage that passes on its own** is recorded as such (`exit_automatic`, with no confirmer). The database allows that
  only for stages 0 to 3.

## Connecting a database from the app, on every plan (ENG-768, 2026-12-27)

Found in the new-engineer walk (ENG-765). An engineer's first wish, connecting the company's Postgres, had no way in:
- the catalogue had no such connector;
- "from its documentation" asked for API documentation;
- the database protocol (spec 14.4) was reachable only through Discovery.

**The flow.** "Connect a database" sits on New connection, in the New menu, and in the catalogue's empty state.
- **The engine:** PostgreSQL, MySQL or MariaDB, SQL Server, or Oracle. These are the dialects the Silo Agent runs. Cloud warehouses keep their own routes.
- **Where it is:** host, port (the engine's usual one by default), database name and, for PostgreSQL, encryption.
- **The Silo Agent pool on its network.** If there is none, the dialog explains what an agent is and links to set one up.
- **A read-only login,** given on the connection's page. The cell keeps it (custody cell) and seals it to the agent for each piece of work, with the host, port and database (spec 10.7).
- **A suggested login.** The dialog shows the statements a database administrator can run to make a read-only login.

**Its connector is made from what the database declares.** No model writes it.
- Its first version (0.1.0) declares the ANSI information_schema views.
- Once the login is given, "Read its tables" reads them through the agent, using schema inference's catalogue mode.
- That makes the next version:
  - an object per table with a primary key;
  - its columns as fields;
  - its declared single-column foreign keys as links.
- A table with no primary key, or no columns, is left out and said.
- Read again while the connection is being set up, it makes another version (1.1.0, 1.2.0…). These are releases, never drafts, so the page never takes it for a connector Silo's model is writing.
- It is then tested and connected like any connection.

**On every plan.** This amends the D76 plan gates.
- The connector's source route is `database`.
- Self-serve plans still build no connectors of their own and connect only listed ones, except this route.
- **Why:** nothing here is "building a connector" in D76's sense. A self-serve customer could otherwise connect nothing, since the certified catalogue is empty (ENG-769).
- **No back door:** the registry accepts only a SQL manifest for a `database` connector.
- **Tommy may reverse this.** One line in each plan gate (`requireBuilder`, `requireListed`) restores the old rule.

**Also:**
- The settings the agent opens a database with (host, port, database, sslmode) count as read, so they are shown and checked although no expression names them.
- The catalogue's search no longer suggests systems it may not hold.

## Two kinds of pilot: self-serve per user, contract at £7,500 (ENG-772, 2026-12-27)

Tommy, 27 December 2026: "a pilot is always paid at 7.5k btw there is no free option", then "on self serve make the pilot 2 months and make it cost 200 per user per month", then "all contract pilots are at 7.5k". This amends 71.2 and 71.3 (D299). A pilot is never free.

**Self-serve pilot.** Started by the organisation, at sign-up or from the billing page.
- It runs 2 calendar months from payment (by card) or from when the account is set up (by invoice).
- It costs £200 per user per month plus VAT, paid up front for both months: £400 per user. Three users cost £1,200 plus VAT.
- The organisation chooses its users, 1 to 499, as for a plan.
- While its card payment is still awaited, paying again may change the users, and the fee follows.

**Contract pilot.** Arranged with Silo: staff set it up in the admin portal for an Enterprise enquiry, or after "Request a pilot".
- It costs a fixed £7,500 plus VAT.
- It lasts eight weeks, for five users.
- It is always invoiced.

**Both kinds, as before:**
- Enterprise features with Business allowances, on a shared cell.
- Paid by card or by invoice; one per organisation.
- The whole fee is credited against the first year of a plan chosen while it runs or within 30 days of its end.
- After it ends, the organisation is read-only for 30 days, then closed.

**What changed in the schema and API (recorded in the v1 snapshot before launch):**
- `billing.pilots` takes up to 499 users.
- It has a length in `months` (self-serve) or `weeks` (contract, and a self-serve pilot started before this change), never both.
- Its users, length and fee are fixed once it is no longer awaiting payment.
- The API's `startPilot` takes `seats`. It is required when the organisation starts the pilot and refused from staff.
- A pilot sign-up names its users.
- The pilot view gains `kind` (`self_serve` or `contract`), `months` and `pricePerUserMonth`. Its `weeks` may now be null.

## Sign-up: one user to start, sent to whoever approves it, a pilot request, a walkthrough (ENG-771, 2026-12-27)

Tommy, 27 December 2026, on why an engineer trying Silo would stop at the plan step (payment up front, five users filled in): "do 1 and 2 100% and well add a request a pilot option and a watch a video walk through option". This amends D78 and D300.

**One user to start.** The plan step's Users starts at 1, for a plan and for the self-serve pilot (ENG-772).

**Sent to whoever approves it ("Not paying yourself?").** Under the plan, "Who pays" offers "I do" or "Someone else".
- **Naming the approver.** The person names the approver (first name, last name, work email) and may add a note. The button reads "Send for approval".
- **Their own address first.**
  - The person confirms their own address first, from an emailed link that says who the request goes to.
  - Only then is the approver emailed, so nothing an unconfirmed sender wrote reaches someone else through Silo's mail.
  - The person's link then stops working.
- **The approver's link.** It works for 7 days, not 24 hours.
  - **What it shows:** who asked (name, job title, email), the organisation and short name, the plan, users, price, how it is paid, and the note. The note is shown on the page, never in the email.
  - **Changes:** the approver may change the plan or pilot, its users, and how a pilot is paid. Enterprise is not offered there.
- **Approving:**
  - The approver chooses a password, with their name as given, which they may correct, or gives their existing account's password.
  - The organisation is created with them as its founding super admin, on the plan as they left it.
  - They pay at checkout. A pilot by invoice starts at once, with the invoice going to them.
  - The person who asked is invited as an Admin.
  - If that invitation fails, the organisation still stands and the founder can invite them.
- **Declining:**
  - Nothing is created.
  - The link stops working.
  - The person who asked is emailed, with the approver's reason if they gave one.
- **Limits:** requests to an approver are limited like sign-up links to an address.

**A pilot arranged with Silo.** "Request a pilot" sends an enquiry with the need "pilot". It quotes the contract pilot up front: £7,500 plus VAT for eight weeks and five users, invoiced (ENG-772). It is never presented as free.

**A walkthrough video.**
- "Watch a video walkthrough" sits on the first card and the plan step. It opens a player in a dialog, with captions, from the web client's own files (`public/walkthrough/`).
- The gateway serves video by byte ranges so the player can seek.
- The link shows only in a build that has the video. No video has been made yet: what it shows and how it is recorded is Tommy's call.

**What changed in the schema and API (pre-launch):**
- `iam.signups` gains `approver_email`, `approver_first_name`, `approver_last_name`, `approval_note`, `approval_requested_at`, `declined_at` and `decline_reason`.
- The approver's names are cleared on completion, like the founder's.
- `startSignup` takes `approver`.
- `readSignup` says what the link is for (`create`, `send_for_approval` or `approve`), with the plan, who asked, the approver and the note.
- New routes:
  - `confirmSignupRequest` (POST /signups/request);
  - `declineSignup` (POST /signups/decline).
- `completeSignup` takes the approver's name and `changes`, and answers who was invited.
- notify sends the request, approval and declined emails.

## An organisation signed up and not yet paid for waits for payment (ENG-773, 2026-12-27)

Found during ENG-771. Before this change, completing a sign-up made the organisation `active`, and it held no entitlement until the payment provider's webhook arrived. The plan gates treat "no entitlement" as ungated, so a sign-up whose checkout was abandoned had unlimited connections, the no-code builder and everything unmetered, with no end date. Tommy, 27 December 2026: "block unpaid sign-ups as you recommend". This amends 75.1 (billing status) and D78.

**A new billing status, `awaiting_payment`.**
- A self-serve sign-up makes its organisation `awaiting_payment`. That covers a plan, a pilot, and one an approver approves (ENG-771).
- Only billing moves it on, to `active`, when it records the payment:
  - the subscription's webhook;
  - a pilot's start: at once by invoice, when paid by card;
  - an Enterprise contract's activation.
- Silo staff can also set the status, as before.
- Hand-provisioned and contract organisations are unaffected.

**What waiting means:**
- **Writes:** every write in the organisation is refused with `billing.payment_required` ("pay for it in Settings › Billing to start using Silo"). This covers the browser, API clients, developer credentials and MCP.
  - The exceptions are the writes that pay. Routes marked `paying`: starting a checkout, starting a pilot, the provider's billing portal.
  - Auth checks this with the session, as it checks a cell move's paused writes. Reads go on.
- **Background work:** Crons skip their firings, as for a suspended organisation, and Actions are refused.
- **The web client** does not open the workspace on it.
  - Every page shows "Pay for your plan to start", with the way to pay for whoever may (`billing.manage`).
  - Anyone else is told Silo opens once whoever bought it pays.
  - The billing page opens on its own, saying what to do, with "Choose a plan and pay" (or the pilot's "Pay for the pilot").
  - The standing is read again every 15 seconds, so Silo opens once the payment arrives.

**API:**
- `readPaymentStanding` (GET /billing/standing, any member) answers whether payment is required and whether the caller may pay.
- `readBilling.billingStatus` may be `awaiting_payment`.
- `resolveSession`, `resolveClientSession` and `resolveBearerSession` take `paying`.

## Fixes from the multi-role walk (ENG-775 to ENG-782, 2026-12-27)

From the walk of 27 December 2026 (ENG-774): five people of one organisation (a super admin, an engineer, procurement, business development and the chief executive) tried every page. Tommy: "make the fixes", with these decisions.

**Joining a team makes a person a Member everywhere (ENG-777).** Decision: "Member everywhere, Admin in team". Amends 55.6 and 56.7.
- Someone invited into a team holds Member across the whole organisation and belongs to that team. A role other than Member, given with the invitation, applies in that team and the teams beneath it.
- A team admin may not grant organisation-wide, so the Member role is given by a definer function (`iam.grant_member_on_joining`), once, for the invitation just accepted. It is given as the inviter, and only while the inviter can still give what they invited with; otherwise the invitation fails as before (`invitation.inviter_lacks_authority`).
- So a field policy or connection grant aimed at the Member role now reaches an Admin invited into a team as well.
- The Admin role gains `ontology.propose`: an engineer who connects a system may propose its types and links, and someone who may confirm and merge approves them.

**Who uses a connected system is asked when it is connected (ENG-775).** Decisions: "Ask at connect", and super admins have no implicit access ("No, one-click self-grant"). Amends 57.3.
- A connection's page asks who should use it: just its team, everyone in the organisation, or chosen teams.
  - What the person may grant themselves is given at once.
  - The rest is asked of the organisation's super admins (`iam.connection_access_requests`, `requestConnectionAccess`), who are told in Silo and by email and give it with one click from Approvals (`decideConnectionAccess`).
  - The asker is told the answer.
  - A super admin's own request is given at once.
- "Everyone in the organisation" is a read grant to the Member, Admin and Super admin roles.
- The delegation rules are unchanged: a team admin still grants only within their own team.
- Where Ask says the systems behind the model are not given to someone, a super admin may give themselves every live one at once; anyone else is told whom to ask.
- The Grant form offers only the teams the person may grant to.

**Refusals in words, and pages a person cannot use are not listed (ENG-780).** Amends 33.3 and the walkthrough's rule that such places show disabled.
- Areas, tabs, settings pages and New-menu items a person cannot use at all are not listed. Settings says how many more are for administrators, and whom to ask.
- A page reached directly that the person cannot use says so once: what it would let them do, and who can give it.
- No permission code is shown in anything a person reads.
- `listMyPermissions` says, for each permission held, whether it is held organisation-wide or only in some teams, and which. It also names the organisation's super admins and says whether the caller is one.
- So a refusal can say "you may do this only in Engineering, and this is for the whole organisation: ask Rachel Moore", or "only a super admin may…".
- The audit log opens on a team admin's own team.

**Checks are on by default once a system is modelled (ENG-778).**
- When Silo makes a system's types as it goes live, it then sets up the checks it understands on them and runs them (the scan, D414). It does this as whoever modelled it, when they may configure and run checks.
- Findings says when no check is on yet, rather than "nothing found going wrong". It offers "Look for problems" to someone who may, and names who may to anyone else.
- `listScanFindings` answers `checksOn`.

**A first day that fits each person (ENG-781).**
- When a pilot, a plan's seats or a contract's seats arrive, members already in the organisation who hold no seat take one, its founder first, as joining would have given them.
- The invitation page names the organisation, who invited them, the role and the team. Someone who already has an account joins with its password.
  - `readInvitation` (POST /invitations/read) reads this with the link's token alone.
- Home gives a Member their own first steps ("Ask your first question", an app) rather than the administrator's set-up.
- "Scope" is "team" wherever a person reads it.
- A team can be made without first choosing kinds of team.
- Roles are described in words on the Roles page.
- Granting and revoking a role say what was given to whom, and where.

**The local Silo takes payment (ENG-782).** `npm run try` runs billing against a stand-in payment provider. Its checkout is a page whose Pay button does what the provider would, and tells Silo by a signed webhook, so a sign-up opens once paid. No card is taken.

**Proposals and Ask (ENG-779, ENG-776).**
- A follow-up proposal whose branch nobody has touched is brought up to the model it follows before its decisions are confirmed, so its links find the types already applied.
- Proposals' choices are recorded when Approve is pressed.
- Drafted type names are in sentence case.
- A question's plan may work out its own figures (days between dates, days since or until one, arithmetic, comparisons) per object and filter or sort on them. They are marked as the question's own (`origin: 'question'`) and never become the organisation's.
- How an answer was worked out shows the values the person gave, to them alone (`readAskTurnValues`).
- A refusal says what to do in words, never the planner's internals.

## Ask and the mapping proved on systems Silo had never seen (ENG-783, 2026-12-27)

Tommy asked for Ask and the mapping to be proved reliable on clean systems and databases, and fixed until they are. The proof ran on three invented companies on the local Silo:
- Harlow Freight: three REST systems.
- Ashby Medical Supplies: a PostgreSQL database through a real Silo Agent.
- Kestrel Building Services: a PostgreSQL database in its own schema, with timestamps, a site's parent site, a key not named for its table and a two-column key.

Each company has questions written in a person's words, with true answers from the data. Questions written after the fixes, and never used to make one, test that they generalise. What changed:

**An answer is never "none" for a value nothing holds.**
- A question giving a value that no record holds is refused (`query.value_unmatched`, Ask's `no_match`), rather than answered with a count of none. "Suppliers in Great Britain" where the records hold GB is one such question.
- So is a question excluding a value nothing holds ("outside the UK"), which would exclude nothing.
- The refusal names the property, never the value.

**Compile checks a question's text values before keeping its plan.**
- The plan is run, and its answer then comes from the result cache.
- Where a value matches nothing, the model is told once where the value is held instead ("gloves" asked of a product's name, which its category holds: property names only), and plans again.
- The same words written another way ("in transit" where the system keeps `in_transit`) are asked again as the system writes them, with no model involved, so the filter still goes to the system.
- A value still unmatched is refused.
- The executor's `unmatched` says, for each value, how the property itself writes the same words, the type's other text properties holding it, and the property's values where it holds few (at most 40, which the asker may read).

**62.5's carve-out gains a third case: planning values (request type `planning_values`).**
- A question's vocabulary may list a few of the values a category column holds (`held`). Examples: a status's new, picking and dispatched; a country's GB and FR. The model can then write "waiting to be dispatched" or "outside the UK" as the system writes them.
- A column qualifies only where all of these hold:
  - its profile counts at most 25 distinct values, none longer than 80 characters, among more records;
  - it is not the type's key or a link's field;
  - its system lets Silo's AI read its records (`connect.connections.ai_reads_text`).
- The values are read as the asker, through the executor, so their policies apply.
- A column holding anything shaped like personal data is never listed.
- Values are kept an hour per person and ontology version.
- The model gateway refuses a vocabulary holding values that names no system they come from (`recordValuesFrom`), or names one whose super admin switched Silo's AI reading its records off. It records each such call as `planning_values`. Compile records `compile_values_shown` with counts, never the values.
- **Decided by Tommy, 27 December** ("non soverign stuff is okay for a shared cell btw soverign stuff is only 100% required on contract if they ask for it"): on by default, in shared cells too. Sovereign handling applies only where a contract asks for it: there the switch is turned off on the connections, or the cell runs its own model (the sovereign cell's model already runs inside it, so nothing leaves). With the switch off, only names reach the model, as before (ENG-786).

**Plans hold together more often.**
- A value worked out for the question goes on the node whose type holds what it is worked out from, when the model names none or the wrong one.
- A comparison worked out and still unused after a correction is applied as the condition it states, on the one node of its type.
- A hop to a node the plan did not list adds the link's other end.
- A calculation missing an input is corrected in the terms of the model's own output.
- A count over nothing is 0, never an empty answer.

**A link from a type to itself is followed either way.** For example, a site and its parent site.
- A plan's hop may say `along`: forward by the link's forward name (a campus to the sites under it), or reverse by its reverse name (a site to the one it belongs to).
- Before, every such hop went from the record holding the key to the one it named, so "sites under Northgate Campus" could not be asked.

**Databases.**
- A table keyed by several columns is identified by all of them: `row_key`, a SQL field worked out from its columns once read (manifest `key`), never pushed down. Before, it was identified by its first column alone, which merged a visit's part lines into one.
- A database's own catalogue (`pg_catalog`, `information_schema` and the like, by engine) is neither offered nor said as left out.
- A connection still declaring the catalogue views is never confirmed or made live (`connection.tables_unread`): its tables are read first.
- PostgreSQL's statements for a read-only login add REFERENCES, without which it hides a table's keys from the login.
- Types made from a database's tables are named in sentence case without underscores ("Purchase order").

**Computations.** A computation's expression that does not check says why ("unknown variable"), so whoever writes it again knows.

**Connections stay in their makers' teams (ENG-777 with ENG-762).** Since joining by a team's invitation gives Member organisation-wide, the permission to add connections is held everywhere. A connection named for a team is therefore made only in a team the page would offer: any team for a super admin, one of their own for anyone else.

## A pilot paid by card can buy tokens (ENG-784, 2026-12-27)

- A self-serve pilot's checkout keeps the card on its customer for later charges made without them (`setup_future_usage`).
- Tokens bought, and an auto top-up, are charged to the live subscription's customer, else to the customer of a pilot running now that was paid by card. A pilot paid by invoice has no one to charge, and the refusal says to choose a plan or a pilot paid by card.
- A one-off charge pays with the customer's default for invoices, else the card kept on them. A subscription's card is attached to its customer but is not the customer's default, so this holds for subscriptions too. A customer with neither is refused before any invoice is made.

## The UK cell's harder questions on Gemini 3.5 Flash (ENG-786, 2026-12-27)

Tommy, 27 December: "set up as recomended". `compile_advanced` in the UK cell runs on Gemini 3.5 Flash on Vertex AI in europe-west2, replacing Gemini 2.5 Pro (ENG-776), which is not served in London; nor are Gemini 3.6 Flash or 3.8 Flash (checked that day). Ask was proved on this route (ENG-783). At list price it costs about what 2.5 Pro would ($1.65 in and $9.90 out per million tokens at a regional endpoint), so the choice keeps questions in the UK, not cost.

## A question's model chosen by how hard it is (ENG-787, 2026-12-27)

Tommy, 27 December: "i think we should auto select models based on task complexity".

- **How hard, before any model is asked** (`compile/difficulty.service.ts`, pure). A question is hard where its words show a shape the fast model gets wrong, or where it reaches widely:
  - two fields of one record compared ("later than expected", "past their due date");
  - a "never" or "without";
  - a share;
  - a condition on how often;
  - days worked out between dates;
  - a value worked out from a quantity and a price;
  - two questions in one;
  - three or more kinds of record, or two or more systems, named.
- **Routing.**
  - At medium effort, the default, a hard question goes to the strongest route first and an easy one to the fast route.
  - Low effort keeps every question on the fast route; high effort sends every question to the strongest.
  - A plan the first route gets wrong still goes to the strongest, as before.
  - Each choice is recorded (`compile_routed`: the route, the difficulty and its signals).
- **Measured on 27 December.** The ENG-783 harness: 64 questions on three companies, every one planned afresh, on Gemini 2.5 Flash and 3.5 Flash in London.

  | | Before | Routed |
  |---|---|---|
  | Right | 63 of 64 | 63 of 64 (a different one missed) |
  | Time a question | 6.1 s | 4.1 s |
  | Model calls | 85 | 67 |
  | Model cost for the 64 | £0.69 | £1.05 |

  32 questions went to the strongest route first, and 2 were sent on. Faster, same accuracy, about 0.6p a question more.

## A link's meaning read by Silo's AI, put right in one press (ENG-788, 2026-12-27)

Tommy, 27 December, on letting Silo's AI read what a link's field name means: "okay but we need to let a user fix it if its wrong make the fix easy and not treat it as 100% unchangable fact". This amends his 19 December rule for C.H.A.O.S ("AI interpreting a field name is not evidence by itself"): the values must still hold first, and the reading is never the only evidence.

- **What is read.** Links whose values hold (validated) and whose meaning nothing else establishes. After each background pass, Silo's AI is asked, on the harder-questions route (`compile_advanced`, now callable by the ontology service), what each such field name means in its kind of record: whether it holds that kind of record, the role, why, and whether it is sure. Names and kinds of record only are sent, never a value.
- **Only a sure reading is used.** Sure: the name has no other sensible reading in that kind of record. Read surely, the link's meaning is established with authority `ai` (after declared, a person, documentation and the name itself). Otherwise it waits for a person, the AI's reading shown with the question.
- **Put right in one press.** "What Silo understands" lists what the AI read and used under "Read by Silo's AI", with Right (confirmed in the person's name) and Wrong (rejected, no longer used, not read again). An answer using such a link says so in its lineage. Each reading is evidence of kind `ai` (the `relationship_evidence` kind check gains `ai`) and audited (`relationship_meaning_read`).
- **Measured on 27 December** (100 synthetic systems, 185 true joins, six planted traps): proven with no person's word 159 of 185 (85.9%, from 62.2%), 44 of them on the AI's reading; no wrong link used as fact; 185 of 185 after 22 answers in 8 questions. Using every reading, not only sure ones, proved 181 but used one trap as fact, so it was not kept. Recorded in `docs/siloChaos.doc.md`, stage 18.

## How a link's records behave, as evidence of what it means; a realistic test estate (ENG-790, 2026-12-27)

Tommy, 27 December, on a test estate with the evidence real ones carry: "yes well build a real one".

- **Time.** A record names something that existed on its date. Each of the holder's dated records is set against the life of the record its value names (from one of its dates to another, or from one on) and compared with chance, among all records and among those whose keys are next to it (codes numbered in date order agree with time by their numbering alone). Supported where the records fall outside a life at most half as often as chance, at most 3% of the time, over at least 30 records naming at least 10, beyond chance by a Chernoff bound below one in a billion. Within five points of chance, where chance is at most 70%, the records contradict it.
- **Agreement.** Another path of established links from the same records reaches the same record (a despatch's order's customer and its consignee): supported where at least nine in ten agree and chance at most three in ten. Disagreement contradicts nothing.
- **What they settle.** Read after each background pass, before Silo's AI. Supported, the link's meaning is established with authority `behaviour` (after a name that says it, before the AI's reading); contradicted, the AI's reading cannot settle it and it waits for a person. Evidence of kind `behaviour` (the `relationship_evidence` kind check gains it), counts and names only, audited (`relationship_behaviour_read`). What the records settled is listed with what the AI read under "Settled by Silo", with Right and Wrong, and the answer that used it carries the same one-press fix (ENG-788).
- **Measured on 27 December** on a realistic estate of 21 systems with three years of history (42 true joins, six traps): 38 of 42 proven with no person and no model (from 9 by names alone), 40 of 42 with Silo's AI (95.2%), no wrong link used as fact; the two traps the AI read surely as references were contradicted by their records. 50 end-to-end tasks: no wrong answer before or after a person's answers, nor under faults but the one planted. Recorded in `docs/siloChaos.doc.md`, stage 19.

## Silo's AI never settles a link on its own (ENG-794); key transforms between codes only (ENG-795), 2026-12-27

After a held-out estate, scored once against frozen rules, used five wrong links as fact on Silo's AI's sure reading (ENG-793), Tommy said "yeah fix these issues".

- **ENG-794.** This amends ENG-788. A sure reading settles a link's meaning only where the link's records could have contradicted it and did not: a time test ran over enough records against lives chance misses often enough (chance at most 70%). Elsewhere the reading waits for a person, shown ready to confirm in one press, with the AI's role going with the answer.
- **ENG-795.** A numbered key transform holds only between code-shaped values on both sides: no white space, a short prefix and suffix. It is never a name or address with a number in it.
- Measured once on a third held-out estate (`docs/siloChaos.doc.md`).

## General fixes for C.H.A.O.S, for any system (ENG-792, ENG-796 to ENG-799), 2026-12-27

Tommy, 27 December: "we shouldnt be building anything specific to the test companies we should be building a fix that can be applied to Sap and a CRM or any system for any company on any use case. find the fixes and build them all".

- **ENG-796.** A field's name is a reading, checked against its records like any other. A contradiction overrules it and the link waits for a person. Every link Silo settled without a person is listed for review, and can be put right in one press there or from an answer. Where nothing could check a name, it stands, listed, with the risk stated.
- **ENG-797.** Dates are read as systems write them, however typed:
  - forms read: ISO, SAP `YYYYMMDD`, OData `/Date(ms)/`, epoch milliseconds;
  - `99991231` means no end;
  - `00000000` means none.
- **ENG-798.** Links whose keys are written differently on each side are checked by time too.
- **ENG-799.** Readings that fail or are left over are retried by a follow-up pass asked for later (minutes to a day, then no more). Background jobs gain `not_before`.
- **ENG-792.** Links within one kind of record (parent, replaces, follows) are discovered where the values are codes with letters and digits, never bare numbers.

## C.H.A.O.S learns from a few questions at setup (ENG-800), 2026-12-27

Tommy, 27 December: "could on system setup silo ask if its correct and a user select yes or no or somewhat", "not neccersarily for every data aspect but a few questions so it can learn the patterns", and "everything that makes silo understand an estate should be apart of chaos not a seperate system".

- **The questions.** At the end of connecting a system, and first on "What Silo understands", Silo asks the up-to-five questions whose answers teach it most. It ranks first what it uses but could not check, and what decides the most links and patterns.
- **The answers.** Yes / No / Some of them / Not sure.
- **What it learns** (`ontology.relationship_lessons`, names and keys only):
  - fields of that name holding that key are read as the answer said, now and in systems connected later;
  - from a No, that the system holds other parties' look-alike codes, so its unchecked names wait.
- **Lessons are readings, never a person's decision.** They are listed, checked by records, one press to undo on each link, and forgettable as a whole. Every lesson learned, applied or forgotten is audited.

## C.H.A.O.S makes the checks a person building a pipeline makes (ENG-801), 2026-12-27

Tommy, 27 December: "basically human FDEs cant build pipelines we dont have the recources as a company it has to be automated but just as accurate". There is no person building pipelines at any stage; the customer's own people answer at most the few questions Silo asks. The checks a person would make from the data alone are general C.H.A.O.S evidence, for any system.

- **Copied details.** Records carrying a detail of the record their value names (an invoice's billing city, a work order's site) agree nine times in ten, where chance and neighbouring keys agree at most three in ten. That supports the link as its records' behaviour. It holds only for a link into the named records' key (identifier, declared unique, or codes), never into a detail that happens to be unique (an address), which may be that detail copied.
- **Two fields claiming one record.** Two of a record's fields both named for the same kind of record (not for roles), linked to the same key, that name different records in most records cannot both be it. Neither stands on its name; a person says which.
- **Dates that say nothing.** A date at least half the named records share (a load or migration day) is a stamp and is never read as a life. A test from a start alone, where under 5% of records fall in any life by chance, contradicts nothing.
- **Names.** A record's name followed by a detail word (`rental_duration`, `customer_name`, `order_date`) does not say the field names that record.
- **Reading dates.** A date field written with its midnight (`2009-01-01 00:00:00`), and a date-time field holding a day alone, are read as written, not as type mismatches failing the connection's tests. A database time with no zone is read as UTC.

## C.H.A.O.S finds whole-number fields named for a role (ENG-802), 2026-12-28

Found by ENG-801's public sample databases: `SupportRepId`, `ReportsTo` and `ShipVia` were never proposed. Discovery (D408) counts whole numbers only where a field's name says what they refer to, because they fall within any run of record numbers.

- **Collected.** A whole-number field named as a reference (two words or more, the last a key's word: id, no, ref, code; or a relation's: to, by, via, from, for, of), matching no kind of record by name, is collected with every kind whose whole-number key (identifier or declared unique) holds all its values, its own kind included.
- **Chosen by name.** Silo's AI reads which of those kinds, if any, the name refers to. It sees names only, never a value, in one call for a derivation. Only that one is proposed, as a candidate (confidence 0.5, never applied untested), its evidence saying it was chosen so and among how many.
- **Tested and given meaning as any link.** For the coincidence test, the AI's choice stands for the name (`meaning.chosen`), so its values are tested. Its meaning still rests on the AI's reading, so it waits for a person unless its records check it (ENG-794).
- **No model, nothing proposed,** as before.

## A UK cell's AI calls may go to the EU (ENG-577), 2027-01-01

Tommy decided on 1 January 2027: AI calls for UK customers go to an EU location, because Claude is not offered in London. This amends spec 7.8's "never leave the residency" for model routes only.

- **Where.** A UK cell's model routes may name London (europe-west2), another European region, or Vertex AI's `eu` multi-region. Claude's models on Vertex AI are offered at `eu`, not in single European regions (checked on 1 January 2027). An EU cell's routes stay in Europe outside London, and a US cell's in the US (`us` or a `us-` region).
- **Unchanged.** Every route is still zero-retention (spec 62.7), and the sovereign cell's models still run in the cell (spec 6.5).
- **Cost.** Claude at a regional or multi-region endpoint costs 10% more per call than at Google's global endpoint. Local runs price it so (ENG-577, ENG-653, ENG-654).
