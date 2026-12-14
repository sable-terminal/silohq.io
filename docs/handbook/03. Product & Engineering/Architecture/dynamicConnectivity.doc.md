# Dynamic connectivity

## Protocols are code; connections are data

> "We are not building connections to APIs or databases. We are building protocols. A connection
> to a specific system… is never code. It is data… Adding a new system must never require a code
> change." (Tommy Rowe, 1 November 2026)

> "We cannot build explicitly for every single app that a user wants to connect. It needs to
> connect itself." (30 November 2026)

A connector is a **manifest**: a validated document that one generic engine runs. Provider quirks
are expressed in the manifest, in bounded expression languages (CEL for predicates and requests,
JSONata for reshaping) and, where needed, sandboxed code in reads (D363). No file in the codebase
names a provider or branches on one; `tests/architecture/providers.test.ts` fails the build if one
does. When a real system cannot be connected, the gap is fixed generically in the engine or the
manifest language.

## The manifest

| Part | Holds |
|---|---|
| identity, transport | Name, provider (display only), version; base URL or host; whether it is reached through the Silo Agent |
| protocol | Which engine runs it, and its settings |
| params | A connection's public settings (a tenant subdomain, a region) |
| auth, authOptions | Every way the system offers to sign in (D430), each with its fields, endpoints, read scopes, write scopes (D440), the steps a person takes at the provider, and how Silo can set it up with the provider's own tool (D433) |
| objects | Each kind of record: identifier, fields and where each sits, how it is read and paged, what filters and sorts push down, and how it is written (create, update, delete, custom actions, bulk) |
| errors | How the system's errors map to Silo's meanings |

Expression blocks are a closed list, each with a step and time budget. Client IDs and secrets never
appear in a manifest; they live in OAuth apps or a connection's sealed fields.

## Protocol engines (built)

In `app/server/src/services/connect-runtime/protocols/` and the agent:

- **REST**, **GraphQL**, **SOAP**, **OData**.
- **SQL**, in the dialects postgres, sqlserver, oracle, mysql, snowflake, bigquery and databricks,
  always generated through `sqlBuilder` with bound values and quoted identifiers.
- **SFTP** and **file shares** (through the agent), including file drops for writes and EDI
  (X12, EDIFACT).
- **Email**, for systems whose only output is notifications.
- **MQTT** and **OPC UA** (with history) through the agent, for industrial systems.
- **HL7 version 2** through the agent, for hospital feeds.
- **Series**, Silo's own time series.
- **Recorded browser sessions** through the agent (D327), for the worst case: a system with no API,
  database or file. The agent runs the connector's steps in the browser its host's owner installs,
  reaching only the hosts that owner allows; reads send no form after signing in, writes run on their
  grant and must see the system's confirmation, and the login is typed from sealed memory, never stored
  in the steps.

The specification also names SAP RFC and IDoc; no engine exists for them. SAP is reached through
its OData, SOAP or REST interfaces, or its database.

## How a connector is built

| Route | How |
|---|---|
| A machine-readable description | OpenAPI, GraphQL introspection, WSDL or OData metadata is compiled to a manifest without a model |
| Documentation | Silo's AI writes the whole manifest from the system's documentation (D364), read whole or in parts with a map of the whole (D429). It may ask for more pages. Each expression is compiled and the manifest checked as a save would be. |
| Several at once | A list of system names: Silo finds each one's documentation, writes, asks for keys, tests, and sends one notice (D428) |
| By hand | The visual builder, with a live test panel |
| Email fallback | Forwarded notifications, for systems with no API |
| Its web pages | For a system with only web pages: its address and the Silo Agent on its network; the agent outlines its pages and Silo writes the sign-in and each list's read from their structure, with no model (D327) |
| A browser recording | For a system with only web pages: a session recorded in Chrome's Recorder, imported in the builder (the login's typed values dropped in the person's own browser), with the table its records are in (D327) |

After the reads, the builder writes from the provider's own pages:

- the steps a person takes at the provider, with Silo's return address and scopes filled in
  (D367, D435);
- how Silo sets up each sign-in with the provider's command-line tool, in a throwaway environment
  (D432, D433);
- each record type's create, change and remove, and the scopes writing needs (D440);
- the bulk interface (D439).

Every request path must appear in the pages it was written from.

## Verification

1. A read-only probe of the sandbox connection.
2. The **conformance suite**: sample, every page, filters, errors and, for live sync, change-stream
   ordering, deduplication, resumption and deletes.
3. A person confirms the objects and mappings.
4. Private to the organisation by default.
5. **Writes stay off** until the write test has created a test record, read it back and removed
   it (and done the same through the bulk interface where there is one), and someone enables writes.

A rejected sign-in goes back to the writer with the provider's own error and current pages, is
corrected and retested; the person is asked only for what Silo cannot do (D431). A scope the
provider withholds can be left out for that connection, and what needs it is named (D434).

## Keeping connectors working

- **Read it again** rebuilds a live connector from its documentation without downtime, keeping how
  it signs in (D378).
- **connector-maintenance** watches failing tests and drift, and repairs renames and lost pushdowns.
- **Change streams** keep clones live: webhooks, polling with a watermark where a super admin
  allows it (shown as "Not live, refreshed every N minutes"), and change data capture through the
  agent. A source is subscribable only once it passes the change-stream conformance class.

## Reaching private systems

- **The Silo Agent** (`agent/`, Go): one static binary inside the customer's network. It connects
  out only, on 443, over TLS 1.3 with its own client certificate; no inbound firewall rule. Pools,
  single-use enrolment tokens, a certificate authority per cell, targets and file roots the
  customer lists, Postgres CDC, drivers for Oracle, SQL Server, MySQL, OPC UA and MQTT, and signed
  updates through Fleet.
- **Private links**: an Enterprise organisation's network joined to its cell VPC to VPC, its
  address ranges reachable only for that organisation's connections.

## Sign-in rules

- Customers register their own OAuth apps, except for connectors in Silo's catalogue (decision
  30 November 2026): "we are not a directory".
- A connection asks for its read scopes; it asks for write scopes only once it is allowed to write
  (D440).
- Credentials are sealed by the credential service, the only code that opens a secret.

## The connector network effect

In commercial cells only, a connector an organisation builds for a public web API can be shared
into the catalogue for others, never naming the organisation or a private address (D406). A super
admin controls sharing.

## Migrations between systems

For a company moving systems (D436 to D440): migration checks compare counts, totals and records
between old and new systems; bulk writes use a system's own batch or import interface; bulk loads
move one system's records into another, approved once. Not yet built: undoing a load, loading only
what a check found missing, and matching records as they load.

## Sources

Master specification Part III; `docs/siloCapabilityProgramme.doc.md`;
`docs/siloMigrationProgramme.doc.md`; `agent/README.md`.
