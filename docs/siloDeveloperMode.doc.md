# Developer Mode (technical design)

**Status:** approved by Tommy on 23 December 2026 ("every single feature must be accessible via API"). Built in stages
DM1–DM10 below: epic ENG-721, with DM1 to DM10 as ENG-722 to ENG-731 in order. The product brief Tommy gave is reproduced at the end.

## The principle

Developer Mode is not a separate developer platform. It exposes the platform Silo already is, through one programmatic
interface that passes through the same gateway as the web client:

```
Workspace (web)   CLI   SDKs   MCP
        \          |     |     /
         Unified Silo API (/api/v1)
   authentication · permissions · markings · approvals · audit · metering
        |
   Connect · C.H.A.O.S. · Data Silo · Applications · Simulations · Execution
```

Every programmatic call is a public route call. It is decided by the policy service, filtered by markings, held for
approval where an Action needs it, audited and metered. Nothing a credential can do is out of reach of those checks,
because there is no second path.

## 1. What exists (23 December 2026)

- **The gateway's public routes:** 1,073 of them, each with its own input and output schemas.
  - 637 name a permission that the policy service decides.
  - 294 act on the caller's own records (`ownRecords`).
  - 112 are decided by the service they forward to.
  - 29 belong to signing in and the second factor (12 need no session, 17 accept an MFA-pending one).
  - 1 receives an inbound webhook.
- **API clients** (spec 60.4, `iam.service_principals`).
  - They are made by holders of `service_principal.manage` in Settings › Automations, and they expire.
  - A client's id and secret are exchanged for a bearer access session (`issueApiClientSession`).
  - Bearers are accepted only on complete-session routes that name a permission. That is the 637 above.
  - A route in the person's context answers `gateway.member_required`.
- **MCP server and typed SDK (D425):** `/api/mcp` with nine tools over the model, and `silo.ts`, a TypeScript client
  typed to the organisation's model. Both are for API clients only.
- **Signed outbound deliveries:**
  - `action.action_event_subscriptions` and `action.action_event_deliveries`: HMAC-signed, retried, dead-lettered.
  - Outbound webhook targets on connections.
- **Rate limits:** per session and per organisation in the gateway (`rateLimit.middleware.ts`).
- **Metering:** credits and token allowances in billing and metering.

**The gaps:**
- A person cannot use the API as themselves. API clients reach about 60% of routes, and none of a person's own ones.
- There is no OAuth 2.0: no authorisation code or PKCE, no device flow, no refresh tokens or rotation, no scopes.
- There is no published API specification, no versioned path, no error code reference, no CLI, and SDKs only in
  TypeScript (for the model only).
- There are no developer controls: per-credential limits, budgets, IP restrictions, alerts.
- Request history covers the audit trail for writes only; reads and errors are not kept per credential.
- Event subscriptions exist only for Action events.

## 2. Design

### 2.1 Who may use it

- **`developer.use`** (new): make and use one's own developer credentials, register OAuth applications for internal
  tools, subscribe to events, and see one's own usage. Held by the new system role **Developer**.
  - Admins (and Super admins) may grant the Developer role to anyone they manage.
  - A person holds it on the scope it is granted on, as with any role. Scopes (2.3) then narrow what each credential
    does.
  - The Admin role holds `developer.use` too, because a role can only be given by someone who holds every permission
    in it (spec 56.7). Members do not hold it, so a Member's access is a deliberate grant.
- **`developer.manage`** (new): see and revoke every credential in the organisation, and set the controls in 2.6.
  Held by Admin and Super admin.
- **Service accounts:** today's API clients, still managed under `service_principal.manage`.
- **Included in every plan.** The plan sets ceilings (2.6), not access.

### 2.2 Credentials

Every credential belongs to someone in the organisation: a person, or a service account an admin made. There are no
anonymous or public credentials.

| Kind | Acts as | Obtained by | Reaches |
| --- | --- | --- | --- |
| Personal access, through an OAuth application or the CLI | the person, narrowed by scopes | authorisation code with PKCE in the browser; device authorisation for a headless CLI | every route the person can use, except the browser-only ones (2.4) |
| Personal credential (client id and secret, for scripts and CI) | the person, narrowed by scopes | made in Developer › Credentials, shown once | the same |
| Service account | its service principal, with its roles, narrowed by scopes | made by `service_principal.manage`; client credentials grant | routes that name a permission or let the service decide |

- **Access tokens are short-lived:** 15 minutes, opaque, resolved by auth the way sessions are.
- **Refresh tokens:**
  - rotate on every use;
  - a refresh token used twice revokes its whole family and records `developer_refresh_reuse_detected` (OAuth 2.0
    Security BCP);
  - they last 30 days by default, within the organisation's maximum.
- **Every credential has an expiry.**
  - The organisation sets the longest allowed and whether rotation is required (2.6).
  - A credential near its expiry is flagged to its owner seven days before.
- **Revocation** takes effect on the next request: by the owner, by `developer.manage`, or by suspending the person.
  The OAuth revocation endpoint (RFC 7009) does the same for a token.
- **A credential stops at once if its person is suspended or loses `developer.use`.** Auth checks this on every
  resolution, not only at issue.
- **Secrets** are 256-bit random values, stored as their SHA-256 (as API client secrets and session tokens are), and
  shown once.

### 2.3 Scopes

- A scope narrows and never widens.
- **What a call is allowed:** the person's (or service account's) permissions, intersected with the credential's
  scopes, then filtered by markings and source-system permissions as always.
- **Every public route belongs to exactly one scope.** It is derived from the route's service and whether it writes,
  and an architecture test fails on a route with none. The scopes:
  - `model:read`;
  - `query:run` (query, investigate, Ask);
  - `actions:propose`, `actions:approve`;
  - `connections:read`, `connections:write`;
  - `data_silo:read`, `data_silo:write`;
  - `apps:read`, `apps:write`, which covers applications, workflows, pipelines and Crons;
  - `simulations:run`;
  - `jobs:read`, `jobs:manage`;
  - `files:read`, `files:write`;
  - `events:manage`, for subscriptions and webhooks;
  - `admin`, for organisation settings, people and roles.
- **The set of scopes is part of the versioned API.** A new scope is added, never repurposed.

### 2.4 Routes a credential never reaches

A route is browser-only when it would let a credential take over the account or mint itself more power:
- signing in;
- the second factor;
- passkeys and passwords;
- recovery codes;
- changing the account's email;
- switching membership;
- making developer credentials, except through the OAuth endpoints, which need a signed-in person's consent.

These routes are marked `browserOnly: true` in the route table. A test lists them, so a new one is a decision someone
made, not an accident. A credential that calls one is told `developer.browser_only`.

### 2.5 The versioned API

- **Path:** every public route is already at `/api/v1/<route path>` (`API_PREFIX`), and the web client calls the same
  paths, so code and Silo's own pages use one API.
- **Version 1 only grows.**
  - New routes, optional inputs and new response fields are additive.
  - Removing or changing anything is a new major version, served beside v1 for at least twelve months.
  - A route due to go is marked with `Deprecation` and `Sunset` headers.
- **The specification** is OpenAPI 3.1 at `/api/v1/openapi.json`, generated from the route table:
  - each route's own schemas, converted with zod's JSON Schema output;
  - its scope and permission;
  - whether it is keyed (an `Idempotency-Key` header);
  - its error codes.

  A committed snapshot of the specification fails the build on a breaking change to v1.
- **Errors** keep one shape everywhere: `{ error: { code, message, details } }`.
  - The error code reference is generated from the codes in the source.
  - A test fails on a code thrown but missing from the reference.
- **Rate limits** answer 429 with `Retry-After`. Every response carries `RateLimit-*` headers (IETF draft) for the
  credential's window.

### 2.6 Administrative controls

These are set in Settings › Developer Mode by `developer.manage`. Each change is audited.

- **Requests per minute:** for the organisation, per person and per credential. Each is capped by the plan's ceiling
  on self-serve plans, and by the cell's provisioned capacity on contractual ones.
- **Concurrent executions:** in-flight requests and running background jobs started by credentials, per credential
  and per person.
- **Credit budgets per period:** per credential and per person, one for tokens and one for simulations (D-29).
  - An alert at 80%.
  - At 100% the organisation chooses: alert only, or a hard limit that refuses work charged to that budget.
- **Credential permissions:** the scopes a credential may be given, per kind.
- **Expiry and rotation:** the longest lifetime allowed, and whether a personal credential's secret must be rotated
  within it.
- **Background work from code:** the longest a job asked for from code may run, whatever its token (D-34, ENG-732).
- **IP restrictions:** CIDR allow-lists for the organisation and per credential. A call from elsewhere is refused with
  `developer.ip_not_allowed`.
- **Usage alerts and hard limits:** people holding `developer.manage` are told, and so is the credential's or
  sign-in's owner (D-30), in the product and by email, as with the storage and compute allowances.

### 2.7 Usage and request history

- **One row per programmatic request** in `developer.requests`:
  - the credential and person;
  - the route's name, method and status;
  - the error code;
  - the duration;
  - the credits charged;
  - the IP address and user agent.

  It holds no inputs and no record values. Rows are partitioned by day and kept 90 days.
- **The owner sees their own usage;** `developer.manage` sees everyone's.
- **Usage and credits** are shown per credential, per person and per day.
- **Audit:** each request row keeps the request's correlation id, which every audit event of that request carries.
  "What did this credential do" is the audit events whose correlation ids are in the credential's rows. No audit
  event changes shape.

### 2.8 Webhooks and event subscriptions

- **Built on the Action event delivery that exists, generalised:**
  - a subscription chooses events from a published catalogue (the outbox messages that are safe to expose), with
    filters;
  - an HTTPS endpoint;
  - an HMAC-SHA256 signature over the timestamp and body, with a secret shown once;
  - retries with backoff, a dead letter, a delivery log, redelivery and a test ping.
- **A subscription is owned by a person or a service account.** Each delivery is checked against what the owner may
  see at the time it is sent, so an event the owner may no longer see is not delivered, and markings hold.
- **Live subscriptions** keep using the change streams and live subscriptions that exist. The SDKs wrap them.

### 2.9 SDKs

- **Generated from the one specification** by Silo's own generator: one pass over the OpenAPI document, one template
  set per language. It runs offline, so an air-gapped cell can serve its own SDKs.
- **Languages first:**
  - TypeScript/JavaScript (fetch);
  - Python (standard library HTTP, typed with dataclasses and TypedDict);
  - Go (net/http);
  - Rust (reqwest and serde, the language's standard choice).

  Java and C# follow on the same templates.
- **Each SDK offers:**
  - every operation, with typed inputs, outputs and errors by code;
  - sign-in by client credentials, by PKCE (with a loopback redirect) and by device authorisation;
  - access tokens refreshed with rotation;
  - retries on 429 and 503 that honour `Retry-After`;
  - idempotency keys made for keyed routes;
  - paging helpers.
- **The D425 model-typed `silo.ts`** becomes a layer over the generated TypeScript SDK.
- **Tests:** each SDK is compiled with its own toolchain (the compute toolchain image) and runs the same scenario
  against a local cell.
- **Publishing:** packages are downloadable from the cell. Publishing to npm, PyPI, crates.io and as a Go module is
  outward-facing, so it waits for Tommy.

### 2.10 CLI

- **`silo`:** a single Go binary built from `cli/`, on the Go SDK, using only the standard library. It is
  cross-compiled for macOS, Linux and Windows, and downloadable from the cell.
- **Commands:**
  - `silo login` uses the browser with PKCE; `--device` uses device authorisation. `silo orgs`, `silo use <org>` and
    `silo logout` manage the session.
  - `silo api <operation> [--field k=v | --input file.json]` calls every operation in the specification, so every
    feature is reachable from the command line on the day it ships.
  - Curated commands cover what people do most:
    - `query` and `ask`;
    - `model` (object types, links, metrics);
    - `connections`;
    - `apps`, `workflows`, `pipelines`, `crons`;
    - `datasilo` (sql, databases, tables, loads, exports);
    - `jobs`;
    - `webhooks`;
    - `credentials`.
- **Output:** a readable table by default, or `--output json`. `--no-input` makes a run non-interactive.
  `SILO_CLIENT_ID` and `SILO_CLIENT_SECRET` (or `SILO_TOKEN`) let it run in CI.
- **Exit codes** say what happened (usage, unauthenticated, forbidden, not found, conflict, limited, failed).

### 2.11 Developer dashboard

A **Developer** area in the workspace, for holders of `developer.use`:
- **Overview:** getting started, with the next step marked.
- **Credentials:** make, scope, rotate and revoke; when each was last used.
- **OAuth applications:** redirect URIs and scopes.
- **Service accounts:** for `service_principal.manage`.
- **Usage and credits.**
- **Request history and errors**, filterable by credential, route, status and code.
- **Webhooks:** subscriptions, deliveries, redelivery and test.
- **API explorer:** the specification, browsable and searchable. "Try it" runs a call as the signed-in person, under
  the same checks.
- **SDKs and CLI:** install instructions for this cell, and code examples per language for common tasks.

Settings › Developer Mode holds the controls in 2.6. Every page meets the non-technical standard: the next step is
marked, and every action says whether it worked.

### 2.12 Governance

Each of these holds by construction, and each has a test that a credential cannot get past it:
- role permissions: the policy service, on every route;
- source-system permissions: connection grants, as for the person;
- security markings: clearance filtering in every read;
- approvals: Actions are proposed and wait;
- audit: every write, naming the credential;
- organisation isolation: row-level security on the session's organisation;
- credit metering: the same charge steps.

The rule for every stage: if a credential can do something a person in the browser cannot, that is a bug.

### 2.13 Commercial terms

- Developer Mode is included in every plan. It is for the organisation's own internal use.
- It may not be used for public-facing applications on Silo's infrastructure, or for resale, redistribution or
  white-labelling.
- **How this is shown:**
  - when a person makes their first credential, they accept the terms, and the acceptance is recorded;
  - the terms appear in the documentation and the dashboard.
- **How the design enforces it technically:**
  - every credential belongs to a member or a service account;
  - there are no anonymous tokens;
  - no cross-origin browser access is offered;
  - limits are per credential and per person.

### 2.14 Where each part lives

It follows the service catalogue (docs/siloServiceCatalogue.doc.md) and spec chapter 60 (the public API and API
clients). There is no new service.

- **`auth`:** credentials, OAuth applications, grants and refresh token families, access sessions, and the request
  log.
  - Its tables are in the `iam` schema, beside `iam.sessions` and `iam.service_principals`.
  - A developer access session is a row in `iam.sessions` with the person's membership and the credential's id and
    scopes, so resolving it gives the gateway the person's session, as the cookie does.
  - `connect.oauth_clients` is a different thing: Silo as a client of other systems.
- **`gateway`:**
  - `/api/v1` and the specification;
  - the browser-only refusal and the scope check at the edge (it knows each route's scope);
  - requests per minute and concurrency in the Redis limiter it already has;
  - `RateLimit-*` headers.

  It holds no database. It hands request rows to `auth` in batches, about once a second, over the internal contract.
  The log is diagnostic: a row lost when a gateway dies before a batch goes is accepted and disclosed. Credits are
  counted by metering, not by this log.
- **`policy`:** unchanged. A credential's call is the person's call.
- **`metering`:** credit budgets per credential and per person, at the charge steps that exist, with the session's
  credential found from the request context's session id.
- **Webhooks:** the service that already owns the Action event deliveries, generalised. The tables stay in the
  `action` schema.
- **`notify`:** alerts for usage, budgets, expiry and refresh reuse.
- **Web:**
  - the Developer area is in the workspace, for holders of `developer.use`;
  - the controls are in Settings › Developer Mode;
  - service accounts stay in Settings › Automations, linked from Developer rather than copied;
  - granting the Developer role is done where roles are granted today.
- **CLI:** `cli/`, a Go module beside `agent/`, the platform's other Go binary, built and signed the same way.
- **SDK generator:** in `app/server/src/scripts/`, beside `webRoutes.script.ts`, reading the same route table.

## 3. Stages

Each stage is logged in Jira before work starts, built with its web pages and tests, and recorded in this document.

| Stage | What | Done when |
| --- | --- | --- |
| DM1 | Developer access: `developer.use`, `developer.manage`, the Developer role granted by Admins; personal credentials acting as the person with scopes; the gateway accepts them on every route except browser-only ones; audit names the credential; `developer.requests`; the Credentials page | a person with the Developer role makes a credential and, with it, calls a permission route, an own-records route and a service-decided route; a browser-only route, an out-of-scope route and a revoked or expired credential are refused; without the role there is no Developer area |
| DM2 | OAuth 2.0: token endpoint (client credentials, authorisation code with PKCE, device authorisation, refresh with rotation and reuse detection), revocation, server metadata (RFC 8414), consent page, OAuth applications, MCP clients signing in themselves | each grant works end to end; a reused refresh token revokes the family; consent names the scopes |
| DM3 | The versioned API: `/api/v1`, OpenAPI 3.1 from the route table, scope per route, breaking-change snapshot, error code reference, `RateLimit-*` headers | the specification validates, lists every route that is not browser-only, and the snapshot test catches a breaking change |
| DM4 | Administrative controls: limits, concurrency, budgets, scope policy, expiry and rotation, IP allow-lists, alerts and hard limits; plan ceilings | each control refuses or alerts as set; each change is audited |
| DM5 | Usage and request history pages; credits per credential and person | the dashboard shows a credential's calls, errors and credits |
| DM6 | Webhooks and event subscriptions over a published event catalogue | a subscription receives a signed event, retries, dead-letters and is redelivered; an event the owner may not see is not sent |
| DM7 | SDKs generated for TypeScript, Python, Go and Rust | each compiles and runs the shared scenario against a local cell |
| DM8 | CLI `silo` | login (both ways), organisation choice, `silo api` for any operation, curated commands, JSON and table output, CI mode |
| DM9 | Dashboard: API explorer, SDK and CLI instructions, examples | a person finds an operation, tries it, and copies working code |
| DM10 | Documentation: getting started, authentication, API reference, CLI, SDKs, error codes, rate limits, examples, terms | the guides work as written against a local cell |

## 4. Built

### DM1, 23 December 2026 (ENG-722)

**What a person sees**
- An Admin gives someone the Developer role in Members, choosing where (a scope), as with any role.
- That person then has Account › Developer, listed in the profile menu only for holders of `developer.use`. There:
  - they make a credential: a name, an expiry (at most a year), and what it may do. Each area of Silo can be ticked
    to read and to change, with "Read everything" chosen to start with;
  - the secret is shown once, with the credential and organisation ids and a working example of the exchange;
  - each credential's status and when it was last used are listed;
  - they can rotate a secret (the old one, and every session made with it, stops at once) or revoke a credential.
- Members describes the Developer role where roles are chosen.

**How it works**
- **Permissions:** `developer.use` and `developer.manage`.
  - The new system role Developer holds `developer.use`. Admin holds both, since a role can only be given by someone
    who holds every permission in it (spec 56.7). Super admin holds everything.
  - Kept organisations get the role from `iam.top_up_system_roles()`.
  - An AI FDE may never hold either permission.
- **Credentials:** `iam.developer_credentials` (auth).
  - Secrets are `silo_dev_` and 256 random bits, kept as their SHA-256. The token scan recognises the prefix.
  - Making a credential, and rotating it, need `developer.use` from the policy service. Listing everyone's, and
    revoking someone else's, need `developer.manage` across the organisation; anyone else is told it does not exist.
- **The exchange:** `POST /api/v1/developer/sessions`, from code, never a browser. It takes
  `{organisationId, clientId, clientSecret}` and returns a bearer access session of at most 15 minutes:
  - the session is an `iam.sessions` row (`auth_method developer`) carrying the credential and its scopes;
  - it gets a hot copy, which the policy service reads as it does any session's;
  - the person's membership and user must be active.
- **At the gateway:** a bearer is now resolved once (`resolveBearerSession`), either as an API client or as a
  person's developer session.
  - A developer session is the person's own session, so every route they may use is open to it, routes on their own
    records included.
  - It is refused on browser-only routes (`developer.browser_only`), outside its scopes (`developer.scope_missing`),
    and once the person no longer holds `developer.use` (`developer.access_removed`).
  - Each request, refusals included, is noted and sent to auth in batches about once a second, to be written to
    `iam.developer_requests`. Partitions are kept for 90 days.
- **Never a browser session:** a developer access token sent as a cookie is refused, whether from its hot copy or a
  rebuild. A bearer from a browser is refused, as an API client's is.
- **Stopping:** revoking or rotating a credential ends its live sessions and their hot copies. Suspending the person
  ends their membership's sessions.
- **Moving cells (spec 6.4):** an organisation moved to another cell takes its credentials and request history with it.
  A secret is kept only as its hash, so it works in the destination, as an API client's does. Sessions stay behind as
  every session does, and code exchanges its credential again.
- **Audit:** the credential's making, rotation and revocation are auth events. The making records the number of scopes
  and whether any can change things, never the list. Requests carry the correlation id that every audit event of the
  request carries.
- **Browser-only routes (23):**
  - changing one's password, and how the organisation signs in;
  - SCIM tokens and API clients;
  - giving an API client a role;
  - agent enrolment tokens, Data Silo tool credentials and change-stream webhook secrets;
  - making and rotating developer credentials;
  - clearances, declassifiers and purpose eligibility;
  - letting Silo's staff in.

  `tests/architecture/developerScopes.test.ts` lists them all.

**Tests**
- Server, `tests/services/developerMode.test.ts`, over a real gateway (10 tests):
  - the role is seeded, and an Admin of a scope gives it there;
  - without it, nothing can be made;
  - a credential with every scope can be made, and is audited as counts;
  - a credential reaches a permission route, an own-records route and a service-decided route;
  - out-of-scope and browser-only routes are refused, and so is the token as a cookie or from a browser;
  - revoked, rotated, expired and wrong-secret credentials stop;
  - another person's credential is not found, and a scoped Admin cannot see everyone's while a Super admin can and
    revokes it;
  - the request history keeps each request with its code, correlation id and keyed address;
  - the credential stops when the role is removed and works again when it is given back; after suspension it stops.
- Architecture, `tests/architecture/developerScopes.test.ts`:
  - every route has a scope and every area is used;
  - the browser-only routes are exactly the listed ones;
  - the database accepts exactly the scopes the code knows.
- Web, `tests/developer.test.ts`, in a browser:
  - there is no Developer page until an Admin grants the role from Members;
  - a credential is made, its secret is shown once, and it works from code as the person, never making another;
  - its last use is shown;
  - rotating it works, and revoking it stops it.

### DM2, 23 December 2026 (ENG-723)

**What a person sees**
- **Account › Developer** has three sections:
  - **Credentials**, as in DM1.
  - **Applications:** register an internal tool, giving its name, whether it is a server that keeps a secret or an app
    on people's own computers, where it sends people back, and the most it may ask for. Its client id, a server's
    secret (shown once) and Silo's sign-in addresses are shown. A secret can be rotated (people stay signed in) and an
    application revoked (everyone is signed out).
  - **Signed-in tools:** every tool the person signed in to: their organisation's applications, the Silo CLI and AI
    tools speaking MCP. Each shows what it may do and when it was last used, with "Sign it out".
- **The consent page**, `/oauth/authorize/`, in the sign-in frame:
  - it names the tool, who registered it (or that it registered itself and Silo cannot vouch for it), and where the
    person goes back to;
  - it lists what the tool asks for, ticked, and the person may untick some or tick others the tool may have;
  - "Allow" sends them back with a code; "Don't allow" sends them back with `access_denied`;
  - someone not signed in signs in first and comes back.

  A link Silo cannot send back safely (an unknown tool, or an address it did not register) is explained on the page and
  never followed. Without the Developer role the page says an admin can give it.
- **The device page**, `/oauth/device/`: a person types the code a device shows (the CLI on a server, say), and makes
  the same choice.

**How it works**
- **Clients:**
  - an organisation's application (`iam.oauth_applications`): confidential with a secret, or public;
  - Silo's own public clients `silo-cli` and `silo-mcp-bridge`: loopback redirects on any port, and the device flow;
  - a client that registered itself (RFC 7591, `iam.oauth_registered_clients`), as AI tools speaking MCP do. It is
    public, holds no secret and belongs to no organisation, and is removed after 30 days unused.

  Every token is still a person's, given on the consent page by someone holding `developer.use`. An application may be
  allowed only by its own organisation's people.
- **Redirects:** https; loopback http on any port (RFC 8252); or a private-use scheme in reverse-domain form. Never a
  fragment or credentials. Matching is exact except for a loopback port (`utils/oauthRedirect.util.ts`).
- **Grants:** `iam.oauth_grants` records each sign-in: the tool's name as the person saw it, the scopes allowed, and
  the flow. A grant lasts at most 365 days.
- **The token endpoint**, `POST /api/v1/oauth/token`, a form, with the client authenticated by HTTP Basic or the form:
  - `authorization_code` with PKCE: S256 only, for every client, with the same redirect;
  - the device code grant (RFC 8628): `authorization_pending`, then `slow_down` if polled faster than the interval,
    which then grows by five seconds;
  - `refresh_token`: it rotates on every use and lasts 30 days unused;
  - `client_credentials`, for a person's developer credential (optionally narrowed by `scope`) or an API client.

  Answers carry `Cache-Control: no-store`; refusals take OAuth's shape. A `resource` (RFC 8707) must be this origin's.
- **Reuse:** an authorisation code redeemed twice, or a refresh token presented twice (one after the other, or both at
  once), revokes the grant and every session it made, and records `developer_refresh_reuse_detected`.
- **Codes and device codes** live in redis-data, keyed by their hash, and are used once: codes for 120 seconds, device
  codes for 600.
- **Sessions:** a grant's access session is an `iam.sessions` row (`auth_method developer`, `oauth_grant_id`), at most
  15 minutes and never past the grant. It is resolved like a credential's: live while the grant and its application are
  and the person is an active member. The gateway checks scopes, browser-only routes and `developer.use` as in DM1, and
  the request history names the grant.
- **Revocation** (RFC 7009), `POST /api/v1/oauth/revoke`:
  - a refresh token ends its grant;
  - an access token ends that session;
  - an unknown token is not an error.
- **Discovery:**
  - `/.well-known/oauth-authorization-server` (RFC 8414);
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728), readable
    from any origin.
- **MCP:** `/api/mcp` now accepts a person's token as well as an API client's. A 401 names the protected resource
  metadata, so an MCP client can find Silo, register and send the person to the consent page. Each tool call is checked
  for scope and browser-only routes, re-resolved as a write when it writes, and kept in the request history.
- **Not for browsers:** the OAuth endpoints refuse a browser and answer no cross-origin request. A single-page tool
  uses its own back end, as API clients do.
- **Audit:**
  - applications made, rotated and revoked;
  - grants made, with counts of scopes, never the list;
  - grants revoked, saying by whom: the owner, a manager or the application;
  - reuse detected.
- **Moving cells:** applications, grants and refresh tokens move with an organisation (their secrets are hashes);
  sessions stay behind.
- **Housekeeping:** maintenance removes expired refresh tokens and unused self-registered clients.

**Tests**
- Server, `tests/services/developerOAuth.test.ts`, over a real gateway (11 tests):
  - the metadata, and MCP's 401;
  - redirect rules;
  - the code flow end to end, with consent naming the scopes and the session narrowed and recorded;
  - a code redeemed twice;
  - wrong verifier, redirect, code and secret;
  - errors on the page against errors sent back to the tool;
  - refresh rotation and reuse;
  - the device flow, with pending, slow down, allowed and denied;
  - a self-registered tool using MCP as the person, and a foreign `resource` refused;
  - client credentials;
  - revocation, signing out, and revoking or rotating an application.
- Unit, `tests/utils/oauthRedirect.test.ts`.
- Web, `tests/oauth.test.ts`, in a browser:
  - registering a tool;
  - the consent page and the code redeemed for the person's session;
  - signing out;
  - the device page;
  - sign-in and back;
  - an unknown tool explained.

### DM3, 24 December 2026 (ENG-724)

**What a person sees**
- **Account › Developer › Reference** links the two documents below, with a button to copy the specification's address
  for an API tool or a client generator.
- **`GET /api/v1/openapi.json`:** the OpenAPI 3.1 specification of everything a developer may call. It needs no session,
  is readable from any origin, is cached for five minutes, and is sent compressed (brotli or gzip) with an ETag.
- **`GET /api/v1/error-codes.json`:** every code Silo answers with, the categories it is raised under, and each
  category's HTTP status.
- **On every API answer:** `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (seconds until the window ends)
  and `RateLimit-Policy` (`<limit>;w=<seconds>`), the fields of the IETF draft (draft-ietf-httpapi-ratelimit-headers),
  for the tightest window the request counted against: per address, per session, per organisation. A refusal answers
  429 with `Retry-After`, now the seconds until the refusing window ends rather than a fixed minute, and the same fields
  at 0.
- **A deprecated route** answers with `Deprecation` (RFC 9745) and `Sunset` (RFC 8594). No route is deprecated yet.

**How it works**
- **The specification** (`services/gateway/openApi.service.ts`) is built from `PUBLIC_ROUTES`, once, on first asking:
  - it lists each route that is not browser-only, and the two token exchanges (1,030 operations), and leaves out
    browser-only routes and providers' webhooks;
  - each operation has its own schemas, from zod's JSON Schema output: what a request may send, closed; what a
    response holds, open, since responses may gain fields. A recursive schema's definitions sit under components;
  - its scope, as `security` for OAuth 2.0 and bearer tokens and as `x-silo-scope`;
  - what decides who may call it (`x-silo-access`: a permission, the person's own records, or the service's rule with
    its reason);
  - whether API clients may call it, whether it takes an `Idempotency-Key`, and whether it is refused while the
    organisation's changes are paused;
  - the codes the gateway may refuse it with (`x-silo-error-codes`, beside the document's
    `x-silo-common-error-codes`);
  - for a deprecated route, its dates and successor.

  The OAuth endpoints and metadata, the MCP server, the TypeScript client and the two reference documents are added
  in their own shapes (`contracts/gateway/sideEndpoints.contract.ts`). Device sign-in cannot be written as an OpenAPI
  3.1 flow, so the OAuth scheme's description names its endpoint.
- **Deprecation:** a route declares `deprecated: { since, sunset, successor? }`. `definePublicRoute` refuses a sunset
  less than twelve months after `since`.
- **Version 1 only grows:**
  - `src/contracts/gateway/apiV1.snapshot.txt` holds the specification as one line per operation and per field: about
    51,000 lines;
  - `tests/architecture/apiSpecification.test.ts` fails while the snapshot is not current, and fails on any change
    that would break a caller written against it:
    - a route removed before its sunset;
    - a changed success status or scope;
    - a field removed or its type changed;
    - a response field that may now be missing or null;
    - an input that became required, stopped taking null or lost an allowed value;
    - a new required input;
  - `node src/scripts/apiSnapshot.script.ts` records additions and refuses a breaking change.
    `--accept-breaking` records one (before v1 has callers outside Silo, or with a new major version beside it).
- **The error code reference** (`src/scripts/errorCodes.script.ts` writes `contracts/gateway/errorCodes.generated.ts`,
  2,485 codes) is found in the source with the shared source scanner (`utils/sourceScan.util.ts`):
  - codes written out in an AppError, a subclass or a ContractViolation, with category and message;
  - codes built from a value, as patterns (`oauth.<error>`);
  - codes passed to a file's own helper or error class, with its prefix;
  - codes kept in an object: a refusal or finding inside an answer, or a constant an error takes its code from.

  Computed families (the rate limits) are listed in full. Categories are given where the source shows them, and left
  empty for a code carried inside an answer or raised under a category chosen at run time.
  `tests/architecture/errorCodes.test.ts` fails until the reference is current, and the specification's test fails
  on a code it names that the reference lacks.
- **Rate limit headers:** the limiter reads each window's count and time left together (`incrementWithTtl` in
  redis-data) and the edge shows the tightest window: the fewest left, and of two alike the one ending later. The
  OAuth, MCP and reference endpoints show theirs too.
- **Library:** `@seriousme/openapi-schema-validator` 2.12.0 (development only) validates the document in the test.

**Tests**
- `tests/architecture/apiSpecification.test.ts` (8 tests):
  - the document validates as OpenAPI 3.1 and every `$ref` resolves;
  - every route that is not browser-only is listed with its scope, and none that is browser-only;
  - idempotency keys, open responses and closed requests;
  - every code the document names is in the reference;
  - the snapshot is current and nothing breaks;
  - breaking changes caught on a synthetic surface and on a field removed from a real route;
  - deprecation's rules, and a route removed once its sunset has passed.
- `tests/architecture/errorCodes.test.ts` (3 tests): current, found however raised, well formed.
- `tests/services/gateway.test.ts`: the headers on 40 requests and on the 429; the documents served, cached
  (304), compressed and listing the right routes.
- `tests/services/gatewayUnits.test.ts`: the tightest window, the refused window, and `Deprecation` and `Sunset`.
- `tests/infra/redis.test.ts`: a window's count with its time left.
- Web, `tests/developer.test.ts`: the Reference section, both documents current, and a credential's answers carrying
  the headers.

### DM4, 24 December 2026 (ENG-725)

Built as 2.6 says. The choices 2.6 leaves open are D-28 to D-33 in `decisionsNeeded.md`, each built as recommended
until Tommy decides: the cell's limits are the ceiling until billing; budgets count tokens; people holding
`developer.manage` are told; changing the controls is browser-only; a change applies at once and can be undone; and
the organisation's and each person's limits count only Developer Mode's traffic.

**What a person sees**
- **Settings › Developer Mode**, listed for holders of `developer.manage`:
  - requests per minute for the organisation, each person and each credential or tool;
  - how many may run at once: requests and background jobs;
  - credit budgets: a month or a day, per person and per credential or tool, and whether reaching one only tells or
    stops work done from code;
  - what each kind may be given (personal credentials, the organisation's applications, Silo's CLI and MCP bridge,
    tools that registered themselves), each changed with the same area-by-area picker the Developer page uses.
    Nothing ticked turns the kind off;
  - the longest a credential and a sign-in last, and whether secrets must be rotated, and how often;
  - the addresses credentials and tools may be used from.

  It shows who last changed it and when. Saving says it applies from the next request.
- **Account › Developer:**
  - making a credential offers only the scopes the organisation allows and an expiry within its longest lifetime, and
    takes optional addresses;
  - each credential shows when it must be rotated by (overdue in amber) and where it may be used from;
  - "Where it may be used from" changes a credential's own addresses.
- **A budget at 80% or 100%** is a notification, in the product and by email, to the holders of `developer.manage`.
- **Refusals say why:** `developer.ip_not_allowed`, `developer.rotation_due`, `developer.lifetime_exceeded`,
  `developer.kind_not_allowed`, `developer.scope_not_allowed`, `developer.concurrency_limit`,
  `developer.job_concurrency_limit`, `metering.developer_budget_reached`, and `gateway.rate_limited.developer_*`
  with the window in the RateLimit fields.

**How it works**
- **The policy:** `iam.developer_policies`, one row per organisation, owned by auth
  (`services/auth/developerPolicy.service.ts`, `contracts/auth/developerPolicy.contract.ts`). With no row, the defaults
  hold: no limits beyond the cell's, every scope for every kind, a year, no rotation, any address.
  - Reading needs `developer.use` or `developer.manage`; it is `GET /api/v1/developer/policy`, open to code.
  - Changing needs `developer.manage` across the organisation, is browser-only (`PUT /api/v1/developer/policy`), and
    names the version it was read at. A change made since is refused (`developer.policy_changed`), and so are a finer
    limit above a coarser one and an entry that is not an address (`developer.policy_invalid`,
    `developer.address_invalid`).
  - Each change is an auth event (`developer_policy_changed`) naming each limit changed and its new value, and counts
    for scopes and addresses.
- **Addresses:** IPv4 and IPv6 ranges held as Postgres `cidr[]`. An address alone is its own range, and a range given
  with host bits is kept as its network (`utils/cidr.util.ts`). A credential's own list
  (`iam.developer_credentials.ip_allow`) narrows within the organisation's, set when it is made or later by its owner
  or a manager (`PATCH /api/v1/developer/credentials/:id`, browser-only, audited as `developer_credential_updated`).
  - Checked at each exchange.
  - Checked by the gateway on every request, from the session's controls, before anything else is checked. Refused
    requests are still kept in the request history.
- **Scopes, lifetimes and rotation, applied live:**
  - when a credential or application is made, its scopes must be ones the policy allows its kind, and a credential's
    expiry within the longest lifetime;
  - the consent and device pages offer a tool only what its kind is allowed, and explain a kind turned off;
  - every exchange, token and request (`resolveBearer`) narrows the session's scopes to what the policy allows now,
    and refuses a kind turned off, a credential or sign-in older than the longest lifetime, and a credential overdue
    for rotation;
  - at the OAuth token endpoint these are OAuth refusals (`invalid_grant`, or `unauthorized_client` for client
    credentials);
  - a grant is issued for no longer than the policy allows.
- **Requests per minute:** fixed one-minute windows in redis-data for the organisation's developer traffic, the person
  and the credential or grant, counted only where set, beside the cell's own windows. The tightest window is shown in
  the RateLimit fields.
- **In flight:** a leased slot per credential or grant and per person (`developerSlotKeys`, the model gateway's
  pattern), held until the response closes. If a gateway is lost, its slot frees itself after 15 minutes.
- **Background jobs:** `enqueueJob` asks `iam.developer_job_admission` for the bounds and for the jobs still to finish
  in the person's developer sessions and in this credential's or grant's. It holds a lock on the person, so two jobs
  queued at once are counted one after the other. Over a bound, nothing is queued. A person's own work in the browser
  is not counted.
- **Budgets** (`services/metering/developerBudgets.service.ts`):
  - metering's charge finds a developer session from the request's session id (`iam.developer_session_controls`);
  - in the charge's transaction, it locks the period's counts for the credential or grant and for the person
    (`billing.developer_budget_usage`);
  - where the organisation refuses, it refuses a charge that would pass a budget, before anything is applied;
  - afterwards it adds the tokens, and records each 80% and 100% reached once per subject and period
    (`billing.developer_budget_warnings`, audited as `developer_budget_reached`);
  - then it tells the holders of `developer.manage` (`developer_budget_reached`, in the product and by email);
  - a refusal records the 100% warning too;
  - every charge in a developer session names its credential or grant in the ledger
    (`billing.token_transactions.developer_credential_id`, `oauth_grant_id`), for DM5's usage pages.
- **Ceilings:** the cell's own limits (`GATEWAY_REQUESTS_PER_SESSION`, `GATEWAY_REQUESTS_PER_ORGANISATION`) always
  hold beside the organisation's. Plan ceilings come with billing (D-28).

**Found while building it (D-34, ENG-732):** work asked for from code runs in the session it was asked in. A developer
access session lasts 15 minutes, so a background job asked for through a credential stops at most 15 minutes after the
exchange. The recommended fix is that such work runs while its credential or sign-in is live. It waits for Tommy;
nothing is changed yet.

**Tests**
- Server, `tests/services/developerControls.test.ts`, over a real gateway (9 tests):
  - reading open to code, changing browser-only and audited, version and validation refusals;
  - requests per minute per credential, person and organisation, with the RateLimit fields, and undone at once;
  - requests in flight bounded, and the slot given back;
  - background jobs bounded per person, and a person's own work not counted;
  - a budget telling at 80% and 100% and refusing past it, the managers notified, the ledger naming the credential,
    alert-only carrying on, and charges outside developer sessions not counted;
  - scopes narrowed live, and a kind turned off and back on;
  - self-registered tools narrowed and turned off on the consent page;
  - lifetime and rotation, and undone;
  - addresses, the organisation's and a credential's own.
- Architecture: the browser-only routes now include changing the controls and a credential's addresses; the snapshot
  and error code reference are current.
- Database: the conventions test, including the new tables.
- Web, `tests/developer.test.ts`: an admin sets limits, lifetime, rotation and addresses and turns self-registered tools
  off in Settings; the Developer page holds a new credential to the organisation's lifetime, shows its rotation date,
  and its owner narrows where it may be used.

### DM5, 24 December 2026 (ENG-726)

Built as 2.7 says. A person sees their own usage; a holder of `developer.manage` across the organisation can also see
everyone's. Days are the organisation's calendar days, as its budgets' are. The choice 2.7 leaves open, how an MCP
tool call counts against the limits, is D-35 in `decisionsNeeded.md`. It is built as recommended until Tommy decides:
each route a tool calls counts, as the history keeps each one.

**What a person sees**
- **Account › Developer usage**, listed for holders of `developer.use`, and linked from the Developer page and from
  each credential's menu ("See its requests"). It shows:
  - four figures: requests, failed or refused (with the share), tokens charged, and how long the slowest 5% took;
  - requests per day as bars, failures the darker part of each, every day of the period shown;
  - each credential and signed-in tool with its kind, requests, failures, slowest 5%, tokens charged and last
    request. Choosing one narrows the whole page to it;
  - the routes called most and the errors seen most. Choosing one filters the history;
  - the request history, newest first, 50 at a time. Each request shows when, which credential or tool, the method
    and route, the answer (status and error code), how long it took, what it was charged, the client that sent it,
    and its reference: the correlation id every audit event of the request carries, with a button to copy it. It
    can be filtered by outcome, route and error.

  The period is 7, 30 or 90 days. A holder of `developer.manage` can choose "Everyone in your organisation", which
  adds a Person column. With no requests yet, the page says so, with "Make a credential" as the next step.
- **From code:** `GET /api/v1/developer/usage` and `GET /api/v1/developer/request-history` need `admin:read`.
  `GET /api/v1/developer/credits` needs `billing:read`. Each scope is the area of the service that answers.

**How it works**
- **auth** (`services/auth/developerUsage.service.ts`, `contracts/auth/developerUsage.contract.ts`) reads
  `iam.developer_requests` under the organisation's row-level security:
  - `listDeveloperRequests` filters by credential or sign-in, person, route, outcome, status, error code and time.
    Pages are keyset pages on (time, id), within the 90 days kept;
  - `readDeveloperUsage` gives, for 1 to 90 days, per day, per credential or sign-in (the 95th percentile of
    duration and the last request), per person, the ten routes called most and the ten error codes seen most;
  - names come from the credential, the grant's client and the person's profile.
- **metering** (`services/metering/developerCredits.service.ts`, `contracts/metering/developerCredits.contract.ts`):
  `listDeveloperCredits` sums the ledger rows that name a developer credential or grant (DM4) per day, per credential
  or grant, and per person. Per person means the credential's or grant's owner, whatever the row's source; a
  contract's debit names no member. It also gives the charges of up to 200 requests by correlation id: those a request
  made itself. Work a request queued is charged under its job's correlation id, so it is counted per day and per
  credential, but not against the request.
- **Whose:** the caller's membership is the filter, so asking for someone else's credential finds nothing rather than
  telling it exists. `every=true` needs `developer.manage` across the organisation, asked of the policy service.
  Another person's usage without `every` is refused (`auth.developer_usage_whose`, `metering.developer_credits_whose`).
  Reading one's own needs no `developer.use`, so someone whose role was taken away can still see what their
  credentials did.
- **Audit:** `listAuditEvents` takes a `correlationId`, so the events of one request are found from its history row.
- **The client:** the gateway now keeps each request's User-Agent, at most 200 characters, beside its keyed address
  hash, as 2.7 says.

**Closed from the DM4 review**
- **Refusals by the organisation's controls are kept in the history.** `resolveBearer` returns a kind turned off, a
  lifetime passed or a rotation overdue as `refusal`, with no scopes, instead of throwing it. The gateway and MCP throw
  it only after the request is noted, so it is in the history with its code.
- **A credential left with none of its scopes** once the policy narrows them is refused at the exchange as
  `developer.scope_not_allowed`, saying none of its scopes is allowed any more. Before, it said its kind was turned off.
- **MCP tool calls are held to the organisation's controls**, as REST calls are. Before, each tool call checked only
  browser-only routes and scopes. Now each call also checks the organisation's and the credential's addresses, the
  refusal above, and the requests per minute and in flight. A write's re-resolve honours a refusal too.

**Tests**
- Server, `tests/services/developerUsage.test.ts`, over a real gateway (8 tests):
  - a person's own requests, newest first, filtered by outcome, route, status and code, and paged;
  - usage per day, per credential, per person, per route and per error code;
  - someone else's not told, and everyone's needing `developer.manage`;
  - code reading its own history and usage under `admin:read`;
  - credits per day, per credential, per person and per request, with only charges made from code counted;
  - a rotation-overdue refusal kept in the history;
  - a credential left with no scopes saying so;
  - MCP tool calls refused from an address not allowed and over the requests per minute, each kept in the history.
- Server, `tests/services/audit.test.ts`: the events of one request found by its correlation id.
- Web, `tests/developer.test.ts`: from a credential's menu to its usage, which shows its three requests, its failure,
  its error and the tokens its work was charged, against the request that was charged. Filtering to failures leaves
  one. An admin sees everyone's; a member is not offered the choice.

### DM6, 24 December 2026 (ENG-727)

Built as 2.8 says, on the Action event subscriptions and deliveries that already existed (spec 48.3). Their tables stay
in the `action` schema. Three choices 2.8 leaves open are in `decisionsNeeded.md`. Each is built as recommended until
Tommy decides:
- D-36, which events come first: Actions' events only;
- D-37, what "may see" means: the owner could read the change through the API at that moment;
- D-38, who may make a webhook: anyone with the Developer role, or action.define, makes their own, in the browser.

**What a person sees**
- **Connect › Webhooks, Events out**, linked from Account › Developer ("Webhooks"). It lists the person's webhooks.
  Those who manage everyone's (`developer.manage` or `action.define`) can choose "Everyone in your organisation".
  For each webhook it shows:
  - its name and address;
  - the events it sends and any filter;
  - its state: active, paused, or stopped after a day of failures;
  - its last delivery;
  - its owner.
- **Each webhook's menu:** see its deliveries, send a test, change it, pause or resume it, rotate its secret, delete
  it.
- **Add a webhook:** a name, an HTTPS address, and the events to send. The events come from the catalogue, each
  with what it means. "An Action ran" is chosen to start with. Filters are optional: risk, outcome (for an Action
  that ran), Actions or undos, Action types, object types. Someone with `service_principal.manage` may make a
  service account the owner. The secret is shown once, with a few lines of Node.js showing the receiver how to check
  a delivery and refuse a replay. Without the Developer role or `action.define`, the button says why it is refused.
- **Deliveries:** each one, newest first, filterable by state and event. Each shows:
  - when it was sent, and the event;
  - the result: delivered, waiting, gave up, or held back with why (for example "its owner cannot see a system this
    change touched");
  - its attempts and its next try;
  - its reference, to copy;
  - "Details": every attempt, with what the endpoint answered and how long it took, and the body that was sent;
  - "Send again", once the webhook is active.
- **A test** posts a signed `ping` at once, paused or not, and says what the endpoint answered.

**The catalogue** (`contracts/notify/eventCatalogue.contract.ts`, `GET /api/v1/webhook-events`)
- **Events:** `action.executed`, then a change waiting for approval, approved, rejected, expired or failed, and an undo
  asked for (`mutation.*`).
- **Each entry:** a version, a label and a description, the outbox message it comes from, the filters that apply to
  it, and what decides who may see it.
- **Bodies:** every body is JSON with `id` and `type`, then the event's own identifiers, names, outcomes and times,
  never a record's values. A stage event carries the change, its Action type and version, its object type, risk,
  origin and row count.
- **Headers:** `Idempotency-Key` and `Silo-Event-Id` (the event's id, the same on every retry), `Silo-Event`,
  `Silo-Delivery`, `Silo-Timestamp`, and `Silo-Signature`, which is `v1=` and the hex HMAC-SHA256 of
  `${timestamp}.${body}`.
- **Growth:** an entry is added, never repurposed; a changed body is a new version.

**How it works**
- **actions** (`services/actions/webhooks.service.ts`, `contracts/actions/webhook.contract.ts`) keeps the webhooks.
  - **Ownership:** a webhook belongs to its maker, or to a service account (`owner_service_principal_id`, an API
    client or automation that is live). Its maker manages it. `service_principal.manage` manages a service account's.
    `developer.manage` (organisation-wide) and `action.define` manage everyone's. Anyone else is told there is no such
    webhook.
  - **Secrets:** making a webhook and rotating its secret ask the credential service for a new one. The old secret, or
    a deleted webhook's, is crypto-shredded through the new `retireActionEventSecret`.
  - **Deleting** keeps the webhook's history and sends nothing more.
- **notify** (`services/notify/actionEvents.service.ts`) delivers.
  - **Taking events in:** it takes `action_executed` and the published `mutation_stage` stages from bus-durable. For a
    stage it asks actions for the change's identifiers (`describeMutationEvent`), and only if some webhook wants that
    event. It makes one delivery per webhook that chose the event and whose filter passes it.
  - **Checking the owner:** before each attempt it asks actions, as the owner, whether they may see the change
    (`checkEventAudience`). A person must be active and hold `mutation.propose`, the permission the API's read of a
    change needs. They must also see its object type and every connection it touches, markings and grants included.
    A service account is decided as itself.
  - **Withheld:** if the owner may not see the change, the delivery is withheld. Nothing is sent, and the code says
    why. A withheld delivery is not retried, but it can be sent again.
  - **Sending and retrying:** sending, retrying and dead-lettering are as before: 30 seconds doubling to an hour,
    for 24 hours. A redelivery starts a new 24 hours (`window_started_at`).
  - **Attempts:** each attempt is kept in the new append-only `action.action_event_attempts`, with its outcome,
    status, a code (never the endpoint's text) and duration.
  - **Tests:** a test delivery (`test`, event `ping`) is sent at once through `sendWebhookPing` and never swept or
    retried.
- **policy:** a person who owns a webhook is not present when it sends. `authorise` and `resolveAccess` now take
  `asMembershipId` from actions. That decides for the person as their access is now, without a session, as recognition
  and a Data Silo stream's owner already are. Clearances count and purpose sessions cannot. Every other caller is still
  refused.
- **The API:** twelve routes under `/api/v1/webhooks` and `/api/v1/webhook-events`.
  - **Scope:** they need the Actions scope, because the actions service answers them. Reading needs `actions:read`
    and changing needs `actions:write`. 2.3's `events:manage` was folded into the area scopes when DM1 built them.
  - **Browser-only:** making a webhook and rotating its secret.
  - **Deprecated:** the three Action event subscription routes, with these as their successors and a sunset of
    24 December 2027. They still make and list webhooks that receive executed Actions. Making one is browser-only too
    (D-38). That took it out of the published API, which was recorded as a breaking change, since v1 has no callers
    outside Silo yet.
- **Audit:** webhook changes, resumes, deletes, secret rotations, withheld deliveries, redeliveries and tests are
  audit events, beside the existing ones.

**Tests**
- Server, `tests/services/webhooks.test.ts` (8 tests):
  - the catalogue;
  - making one, its secret shown once, others not told it exists, everyone's for those who manage it;
  - a change waiting, approved and run, delivered three times, each signed and named, with identifiers only and an
    attempt log;
  - an event withheld when the owner loses the connection, sent again once they have it, and withheld while they are
    suspended;
  - a failing endpoint retried, dead-lettered with the webhook, refused redelivery until resumed, then delivered, with
    every attempt kept;
  - test pings, delivered and refused, while paused, never retried;
  - a rotated secret signing from then on and the old one shredded, then a deleted webhook sent nothing;
  - a service account's webhook delivered while it is live and withheld once it is revoked.
- Server, `tests/services/actionEvents.test.ts`: the deprecated routes still work.
- Web, `tests/developer.test.ts`: from Developer to Webhooks, a webhook added with two events, its secret shown once.
  A test is delivered signed with that secret. One the endpoint refuses says it answered 500, and its attempt is
  shown. `tests/connect.test.ts` makes one with a filter.

### DM7, 24 December 2026 (ENG-728)

Built as 2.9 says. Three choices 2.9 leaves open are in `decisionsNeeded.md`. Each is built as recommended until Tommy
decides:
- D-39, how the Rust SDK's reqwest transport gets tested: a small SDK toolchain image with the crates vendored;
- D-40, whether Rust calls block or are async: blocking;
- D-41, the names to publish under: `silo-sdk` on PyPI and crates.io, the Go module `silohq.io/sdk/silo`, and
  `@silohq/sdk` on npm since Tommy's answer (ENG-738). Nothing is published.

**What a person sees**
- **Account › Developer, SDKs:** TypeScript and JavaScript, Python, Go and Rust, each a download with what it needs.
  The cell makes each one from its own specification, so each has every route the Reference lists. The page says to
  download again after Silo is updated.
- **`GET /api/v1/sdks/<language>`:** `typescript`, `python`, `go` or `rust`, a `.tar.gz` of the SDK's files under
  `silo-sdk-<language>-1.0.0/`. Like the OpenAPI document, it needs no session, is readable from any origin, is
  limited per address, is built once on first asking and carries an ETag. The OpenAPI document lists it as
  `downloadSdk`.

**What each SDK offers**
- **Every operation:** 1,043 routes, plus the OpenAPI document and the error codes. Each takes its path and query
  parameters as one typed value and its body after.
  - TypeScript `silo.getWebhook({ webhookId })`;
  - Python `silo.get_webhook(webhook_id)`, query parameters by keyword;
  - Go `client.GetWebhook(ctx, silo.GetWebhookParams{WebhookId: id})`;
  - Rust `client.get_webhook(&GetWebhookParams { webhook_id })`.
- **Types:** one for each body, response and parameter set, and one for each object inside them. The same object is
  kept once under its shortest name: 4,125 types, against 9,200 without merging.
  TypeScript and Python have real unions. Go and Rust give a field that may hold several shapes as `any` or a
  `serde_json::Value`, with each shape's type generated to read it into.
- **Sign-in:**
  - a developer credential's or an API client's id and secret, as OAuth client credentials;
  - a person's sign-in in their browser with PKCE, the redirect to a loopback port on their machine;
  - device sign-in, the code shown however the tool chooses;
  - a token already held.
- **Tokens:** a person's access token is refreshed a minute before it ends. The refresh token that replaces it is
  handed to `onTokens` to keep. One refresh runs at a time, since a refresh token used twice ends the sign-in.
- **Retries:** a request refused for load (429, 503) and said to be retryable is sent again after `Retry-After`, up to
  three times. A wait longer than a minute ends the retries. A request that never reached Silo is sent again only if
  it reads, or carries an Idempotency-Key.
- **Idempotency:** a route that takes an Idempotency-Key is given one, or the caller's, and it is kept across that
  call's retries.
- **Paging:** each of the 16 routes that page has a second method (`…Pages`, `…_pages`) that gives each page in turn.
  Routes page in two ways, both found from the document: `next` is an object of the query that asks for the next page,
  or a value for the first of `cursor`, `after`, `from` or `offset`.
- **Errors:** a refusal is the SDK's error with Silo's code, category, HTTP status, message, details, retryability and
  correlation id. Every fixed code and each category's status are in the SDK.
- **MCP:** `mcp(message)` sends one MCP message to Silo's MCP server, signed in as the client is.

**The four SDKs**
- **TypeScript** (`silo.ts` and `silo.js`): one file on fetch with no dependencies, for Node 20 or later, Deno, Bun or a
  browser. Signing in with a browser needs Node, for its loopback redirect. `silo.js` is `silo.ts` with its types
  stripped by Node.
- **Python** (`silo/`, `pyproject.toml`): the standard library only, Python 3.9 or later. Bodies and responses are
  TypedDicts, so a response is a dict that may gain fields. Credentials and tokens are dataclasses.
- **Go** (`silohq.io/sdk/silo`): the standard library only, Go 1.23 or later, gofmt-clean. Methods take a context and
  call options, and paging ranges over `iter.Seq2`. Silo's CLI (DM8) is built on it.
- **Rust** (`silo-sdk`, imported as `silo`): blocking calls over a `Transport`. reqwest's blocking client with rustls is
  the default feature, or a transport of the caller's own. Base64, SHA-256 and the encodings are written on std, so the
  crate needs only serde and serde_json beyond reqwest. A type that holds itself is boxed where the cycle closes.

**How it is made**
- **One model** (`services/gateway/sdkModel.service.ts`): it reads the OpenAPI document once into operations and named
  types. Each language's emitter writes from that model: `sdkTypescript`, `sdkPython`, `sdkGo` and `sdkRust`.
- **The hand-written runtimes** are real source files: `services/gateway/sdkRuntime/typescript.runtime.ts`,
  `python.runtime.py`, `go.runtime.go`, and `rust.runtime.rs` with `rust.transport.rs`. The TypeScript one is checked
  by the server's own strict typecheck. Each emitter puts its runtime first, with the cell's address and the SDK's
  version.
- **Offline:** the cell needs nothing else to make them, so an air-gapped cell serves its own.
- **The D425 `silo.ts`** (typed to the organisation's model, served at `/api/v1/developer/typescript-sdk`) is now a layer
  over the TypeScript SDK's runtime, which it carries at the top of the file.
  - **Sign-in:** it signs in as the SDK does, an API client's id and secret now going to the token endpoint as client
    credentials, and renews and retries as the SDK does.
  - **What did not change:** its methods, its MCP bridge and the way it is made.

**Tests**
- Server, `tests/services/sdks.test.ts` (6 tests). Each SDK is downloaded from a test cell's gateway, built with its own
  toolchain and run through one scenario against the cell. The test plays the person on the consent and device pages.
  - **The scenario:**
    - sign in with a developer credential;
    - read the webhook catalogue;
    - open a model branch twice under one Idempotency-Key and get one branch;
    - a refusal by its code (`webhook.not_found`, 404);
    - page through request history a request at a time;
    - a request refused with 429 by a stand-in Silo and sent again after `Retry-After` under the same key;
    - a person's refresh token used and replaced;
    - device sign-in with Silo's CLI client;
    - sign-in in a browser with PKCE.
  - **TypeScript:** strict tsc (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), then the scenario in Node;
    `silo.js` answers too.
  - **Python:** byte-compiled and run under Python 3.9.
  - **Go:** `go vet`, then built and run.
  - **Rust** (D-39): compiled in the compute toolchain image with its serde for wasm32-wasip1, every warning an error,
    then run in Node's WASI with the test lending it HTTP through the SDK's Transport trait. Instead of the loopback
    listener, its PKCE step uses `start_authorisation` and `finish_authorisation`, the redirect handed back.
  - **The model:** every published route is an operation, paging is found, and it comes out the same each time. The
    archives are served with ETags and a 404 for a language Silo has no SDK for.
- Server, `tests/services/mcp.test.ts`: the D425 file typechecks and works on top of the runtime.
- Web, `tests/developer.test.ts`: the SDKs section links each download, and the Python archive is served.

### DM8, 24 December 2026 (ENG-729)

Built as 2.10 says. Three choices 2.10 leaves open are in `decisionsNeeded.md`. Each is built as recommended until
Tommy decides:
- D-42, where sign-ins are kept: a file only the person can read, until the OS keychain is chosen;
- D-43, signing the binaries: unsigned, each download's SHA-256 shown;
- D-44, package managers: downloads from the cell only.

**What a person sees**
- **Account › Developer, Silo CLI.** It lists the builds this Silo serves, each with its SHA-256 to copy, the likely
  platform first. Then it gives the command to sign in to this Silo (`silo login <its address>`), with the one-time
  steps on a Mac or Linux (`chmod +x`, and macOS's quarantine while the binaries are unsigned, D-43). Where the CLI
  was not built, it says so.
- **`GET /api/v1/cli`** lists the builds (platform, name, file, size, SHA-256). **`GET /api/v1/cli/<platform>`** is
  one build, for `darwin-arm64`, `darwin-amd64`, `linux-amd64`, `linux-arm64` or `windows-amd64`, with its SHA-256 in
  `X-Content-SHA256`; a platform not built is `cli.not_built`. Like the SDKs, these need no session, and the OpenAPI
  document lists them (`listCliBuilds`, `downloadCli`).

**The CLI** (`cli/`, module `silohq.io/cli`)
- **One Go binary** on the generated Go SDK and the standard library, about 7 to 8 MB.
- **Signing in:**
  - `silo login <address>` signs in as Silo's own public client `silo-cli`: PKCE in the person's browser with a
    loopback redirect, or `--device` for a code to enter. `--scope` asks for less.
  - It then asks the Silo who that is and keeps the sign-in for that organisation. A token is for one organisation,
    so each organisation is its own sign-in: `silo orgs` lists them, `silo use <organisation>` picks one, `--org` uses
    another for one command, and `silo logout` (`--all`) revokes and forgets.
  - A refresh token that replaces itself is kept the moment it changes.
- **`silo whoami`** reads the new `readDeveloperIdentity` (`GET /api/v1/developer/identity`): the person, their
  organisation and short name, whether the token came from a credential, a sign-in or the browser, its scopes and
  when it ends.
  - **Any scope:** any token may ask, whatever its scopes (`EVERY_TOKEN_ROUTES`, the only route without one), and it
    learns nothing of the person's other organisations.
  - **Names:** auth's new `describeIdentity` gives the person's and the organisation's names. The gateway adds what
    the session says.
- **`silo api <operation>`** calls any operation the Silo describes.
  - **Run time:** it reads the Silo's own `/api/v1/openapi.json` at run time, kept by its ETag, so a binary older than
    the Silo still reaches every operation.
  - **Fields:** `-f key=value` (text) and `-F key=value` (typed: true, false, null, numbers, JSON, `@file`) go to the
    path, the query or the body, whichever the operation takes. A dotted key reaches into the body.
  - **Other options:** `--input` sends a JSON body from a file or stdin, `--paginate` follows the pages, and `--list`
    and `--describe` show what there is.
- **The commands for what people do most:**
  - `query` (a plan in the model's names) and `ask` (a question in words): rows as a table, and a refusal or a
    clarification exits non-zero;
  - `model` (types, links, metrics) and `connections`;
  - `apps`, `workflows` (Silo's Work), `pipelines` (and run one) and `crons`;
  - `datasilo`: databases, tables, statements, loads and exports, and `sql`, which waits for the statement and shows
    its rows under their columns;
  - `jobs`, `webhooks` (list, show, events, deliveries, test, delete) and `credentials` (list, revoke).
  Each takes `-f` and `-F` too, so nothing a command leaves out is out of reach.
- **Output:** a table for people, its columns the command's own or a row's fields one level deep, or
  `-o`/`--output json` for scripts, exactly as Silo sent it.
- **CI:** `SILO_CLIENT_ID` and `SILO_CLIENT_SECRET`, or `SILO_TOKEN`, with `SILO_URL`. `--no-input` (or `CI`) never
  asks.
- **Exit codes:**
  - 0: done;
  - 1: failed;
  - 2: used wrongly, or refused as invalid;
  - 3: not signed in;
  - 4: not permitted (with how to ask for a missing scope);
  - 5: not found;
  - 6: in conflict;
  - 7: limited.
  Every refusal says Silo's code and the request's reference.

**How it is built**
- **The Go SDK's runtime** gains `Route`, `Call` and `CallPages`, for a program that reads the specification at run
  time; the CLI is built on them. The generated methods share the same paging.
- **`npm run cli:build`** (`src/scripts/cliBuild.script.ts`) writes the Go SDK into `cli/sdk`, then builds every
  platform into `cli/dist` (`--here` for this machine only). Both folders are generated, never committed. It fetches
  nothing, so it builds air-gapped. `src/scripts/sdk.script.ts` writes any SDK to a folder.
- **Serving:** the gateway serves `GATEWAY_CLI_ROOT`. `npm run try` sets it to `cli/dist` where it exists.

**Tests**
- Server, `tests/services/cli.test.ts` (8 tests). The CLI is built from `cli/` on the SDK a test cell generates, then
  run against the cell, the test playing the person on the device page and the consent page. It covers:
  - not signed in (exit 3);
  - device sign-in, kept for the organisation;
  - whoami and orgs;
  - `api` by name; `webhooks events`, `model types` and `query` as tables and JSON (a count of 12);
  - connections, jobs, credentials and webhooks;
  - exit codes, with Silo's code and reference;
  - CI with a developer credential, a route outside its scopes exiting 4;
  - a renewed sign-in kept;
  - browser sign-in with PKCE, then sign-out.
- CLI, `go test ./` in `cli/` (7 tests), against a stand-in Silo with a small specification of its own:
  - fields sorted into path, query and body, typed, dotted;
  - a keyed route given a key;
  - exit codes;
  - tables with nested columns, and JSON;
  - `--paginate` over three pages;
  - the specification kept by its ETag;
  - organisations listed and chosen, the file readable by its owner only and never the tokens shown;
  - `datasilo sql` waiting for its rows.
- Server architecture: the identity route is the only one without a scope; the snapshot and error codes are current.
- Web, `tests/developer.test.ts`: the CLI section offers only what was built, with its SHA-256 and the login command,
  and the download is the file built.

### DM9, 24 December 2026 (ENG-730)

Built as 2.11 says, except where it sits: the sidebar is spec 33.3's fixed set of areas, so a Developer area there is
D-45 in `decisionsNeeded.md`. Until Tommy decides, the pages are under Account, beside Developer and Developer usage,
and link to one another, so moving them changes only the navigation. Tommy chose the Developer area on 25 December (D-45 a, section 7):
the pages moved there the same day (ENG-749). Credentials, applications, signed-in tools, usage,
request history, webhooks, the SDKs and the CLI were built in DM1 to DM8; DM9 adds what was missing.

**Getting started** (Account › Developer): a checklist with the next step marked.
- **Required steps**, each read from Silo itself:
  - a credential that can be used (its list);
  - a first call from code (the request history).
- **Optional steps:** an SDK or the CLI, and a webhook (done once there is one). Each has its one action.

**The API explorer** (Account › API explorer, `/account/api-explorer/`)
- **Finding:** every operation in this Silo's own `/api/v1/openapi.json`, found by any word of its name, path, area or
  description, grouped by area. The operation, the search and the language are kept in the URL, so a link opens the
  same place.
- **Each operation:** its method and path, whether it only reads or changes things, the scope it needs, whether it
  takes an Idempotency-Key, its deprecation, and what the specification says of it.
- **Try it** sends the call as the signed-in person, from their browser session, under the same checks as Silo's own
  pages.
  - **Inputs:** each path and query parameter is a field (a list where it has values), and the body is JSON, started
    with its required fields.
  - **Changes ask first:** a call that changes something says it will be recorded as theirs. A keyed call is given
    its own Idempotency-Key.
  - **The answer:** its status, how long it took and its reference to copy.
  - **Browser-only routes** are not in the specification, so they are not offered.
- **Code:** the same call, as it was filled in, for Silo's CLI, curl (with how to get a token), and the TypeScript,
  Python and Go SDKs this Silo serves, each with a copy button. The SDKs already point at this Silo. Go uses the SDK's
  `Call`.

**Code examples** (Account › Code examples, `/account/code-examples/`): the tasks the ticket names, each in TypeScript,
Python and Go and with the CLI (`help/codeExamples.help.ts`).
- **The tasks:** a count in the model's names, proposing an Action and reading it back, Data Silo SQL waiting for its
  rows, a simulation run to its end, following a background job, and receiving events (checking each delivery's
  signature and refusing a replay, then sending a signed test).
- **Inputs:** each example names what it reads from the environment, so it runs as it is once those are set.
- **How to run them:** how to run each language is said once, at the top.

Account › Developer's description, the SDK READMEs and the CLI say Developer Mode is for the organisation's own use
(D-41, ENG-738).

**Tests:** web, `tests/developer.test.ts`.
- **The explorer test is the ticket's done-when.** A person finds `listWebhookEvents` by "webhook events", sends it
  and sees its answer. They copy its TypeScript (the clipboard holds what is shown), and that copy runs as it is
  beside the TypeScript SDK the cell serves, with a credential of theirs, listing the events. A call that changes
  something asks first.
- **The examples:** every example's TypeScript passes strict tsc against `silo.ts`, every Python one compiles beside
  the `silo` package, and every Go one passes `go vet` on the Go SDK.
- **Getting started:** it shows both required steps done once a credential has called Silo.
- **Also passing:** coverage, navigation, accessibility and contrast.

### DM10, 24 December 2026 (ENG-731)

**The guides** are Markdown in `docs/developer/`, written once and shown in Silo:
- **The nine guides:** getting started, authentication, the API, SDKs, the CLI, error codes, rate limits and budgets,
  examples, and terms.
- **What they cover:**
  - OAuth's flows, scopes and lifetimes, and what stays in the browser;
  - idempotency, paging and deprecation;
  - each SDK's sign-in and arguments, with the Rust caveat (D-40);
  - the CLI's sign-in, CI mode and exit codes;
  - the error body, categories and statuses, and the codes met first;
  - the `RateLimit-*` fields, the cell's and organisation's limits, and budgets;
  - checking a webhook's signature and refusing a replay.
- **Runnable blocks:** a block marked `runnable` (sh, ts or python) is run by the test below.
- **The generator:** `src/scripts/developerDocs.script.ts` turns the guides into
  `app/web/src/help/developerDocs.generated.ts`. Every guide must be in its list, so none is left out.

**Developer docs** (Account › Developer docs, `/account/developer-docs/`)
- **Layout:** the guides beside their list, the chosen one in the URL, each code block with a copy button, and the
  next guide at the foot.
- **Every error code:** this Silo's `/api/v1/error-codes.json`, found by any word of the code, its category or its
  message, each with its HTTP status.
- **Links:** Developer, the API explorer and Code examples link to it.

**The terms are accepted** (2.13, D-41)
- **When:** before a person's first credential or OAuth application, once for each version of the terms
  (`DEVELOPER_TERMS_VERSION`, now 2026-12-24).
- **How:** `createDeveloperCredential` and `createOAuthApplication` take `acceptTerms`. Without it, a person who has
  not accepted this version is refused with `auth.developer_terms_required`.
- **What is recorded:** the acceptance is kept in the new append-only `iam.developer_terms_acceptances` (organisation,
  membership, version, when), and audited as `developer_terms_accepted`.
- **Reading them:** `GET /api/v1/developer/terms` returns the terms, their version and when the person accepted them.
- **In Silo:** the dialogs that make a credential or register an application show the terms and a box to accept them
  until the person has.

**A bug the guides found (ENG-742).** Exchanging a credential counted against the login guard, successes included.
That meant 10 per credential and 30 per address in ten minutes, so CI running `silo` more than ten times was refused.
- **Now, for credentials and API clients:** only failures count. While they are used up, the credential is refused
  before its secret is checked.
- **Successes** have their own ceiling: `SESSIONS_PER_CREDENTIAL`, 600 in the window.

**Tests**
- **Server, `tests/services/developerDocs.test.ts` (the ticket's done-when):**
  - every runnable block in the guides runs against a test cell, in order, in one folder;
  - it runs as the person a credential belongs to, with curl, the CLI built from `cli/`, and the TypeScript and
    Python SDKs the cell serves;
  - each block must succeed and show what its guide says (who the token is, one branch for one key, 401 after
    revoking, exit 5 for not found, the `RateLimit-*` fields, a signature checked and an altered one refused).
- **Server, other tests:**
  - `tests/architecture/developerDocs.test.ts`: the guides Silo shows are the current ones;
  - `developerMode.test.ts`: the terms are accepted once, kept and audited; a credential exchanges 25 times, and ten
    wrong secrets lock it for the window;
  - `authGuard.test.ts`: the guard counts a credential's failures only.
- **Web:** the first credential's dialog shows the terms and waits for them; registering an application ticks them.

### After the decisions: separate simulation budgets, and owners told, 24 December 2026 (ENG-734)

As Tommy answered D-29 and D-30.

**A simulation budget beside the token budget (D-29)**
- **Settings › Developer Mode:** for each person and each credential or tool, in whole simulations. A run counts one; a
  re-run counts the part of one the plan charges.
- **Shared settings:** the token budget's period and its choice at 100% (only tell, or refuse) apply to both.
- **The policy:** `iam.developer_policies` gains `budget_simulations_person` and `budget_simulations_credential`. A
  credential's may not be more than a person's (`developer.policy_invalid`), and `iam.developer_session_controls`
  returns both.
- **Metering:** a charge in a developer session counts against its pool's budgets, in the same locked transaction.
  - **Usage:** `billing.developer_budget_usage` gains `simulations`.
  - **Warnings:** `billing.developer_budget_warnings` names its `pool`, with `used` and `budget` in that pool's units.
  - **Refusals:** `metering.developer_budget_reached`'s details name the pool.
- **Account › Developer usage:** shows the simulations charged beside the tokens, for each credential, tool and request
  and in the figures.

**The owner told (D-30)**
- **Who:** at 80% and 100% the credential's or sign-in's owner is told, besides the holders of `developer.manage`.
- **The new notification kind** is `developer_budget_yours`, in the product and by email. It leads to their usage,
  where `developer_budget_reached` leads to the settings.
- **An owner who manages Developer Mode** is told once, as one of those who manage it.

**Tests**
- **Server, `developerControls.test.ts`:**
  - the token budget's owner is told of both thresholds;
  - a new test holds simulations to their own budget: five charged, the sixth refused naming the pool, tokens
    unaffected;
  - each threshold is told to the owner and the Super admin, and a credential's simulation budget above a person's is
    refused.
- **Web, `developer.test.ts`:** the simulation budget is set in Settings and saved; Developer usage shows a charged
  simulation beside the tokens.

### After the decisions: background work from code outlives its token, 24 December 2026 (ENG-732)

As Tommy answered D-34 (a), with his requirements of its own time limit and budgets held as it runs.

**The problem:** a job ran in the session it was asked in. For work asked for from code, that is a 15-minute access
session, so the job stopped when the token did.

**The work session.** When a job asked for in a developer session first starts, its worker asks auth for one
(`openJobSession`, `services/auth/developerJobs.service.ts`).
- **What it is:** a session of the same credential or grant, with the same scopes.
  - It is marked with the job (`iam.sessions.background_job_id`, one per job), and the job records it
    (`platform.background_jobs.work_session_id`).
  - Its token is never given out, so nothing outside the job can use it.
- **How long it lasts:** the organisation's longest job time, a new control in Settings › Developer Mode (5 minutes
  to a day, 6 hours by default), never past the credential's or grant's own expiry. A job claimed again keeps the same
  work session, so its time counts from when it first started.
- **What runs in it:** the job's work and its closing step. Policy decides every permission on the person's authority
  as it is then, and metering counts every charge against the credential's and person's budgets as it is made.

**As it reports in,** the worker asks auth whether the work may go on (`checkJobSession`). It is decided as an access
token's request is:
- **Access ended** (`jobs.developer_access_ended`) when:
  - the credential is revoked, rotated or expired, or the grant or its application is revoked;
  - the organisation's controls hold it back;
  - the person is suspended or no longer holds `developer.use`.
- **Time limit** (`jobs.time_limit`) at the longest job time.
- **Refused at the start:** a job whose credential can no longer be used when it starts is refused before it begins.
- **Unchanged:** work asked for in Silo itself still runs in, and stops with, its browser session.

**Tests**
- **Server, `tests/services/developerJobs.test.ts` (5 tests):** a test cell with a service of the test's own, whose
  worker runs a job a step at a time, checking a permission as the person and charging if asked:
  - the job runs in its own work session, of the same credential and scopes, for six hours;
  - it goes on after its access token has ended (the token itself refused);
  - revoking the credential, losing the Developer role and suspension each stop it, as does a revoked credential
    before it starts;
  - the time limit set to 5 minutes is applied and, when passed, stops it;
  - a budget of three tokens that refuses stops it at the fourth charge, after its token ended.
- **Web:** Settings › Developer Mode sets the longest job time.

### After the decisions: the CLI keeps sign-ins in the keychain, 24 December 2026 (ENG-739)

As Tommy answered D-42 (a): the operating system's own credential store wherever possible, and a disclosed, securely
permissioned file only as the fallback.

**Where sign-ins are kept** (`cli/keychain*.go`): each sign-in's tokens are one item, named by its Silo and
organisation, with the tokens as its value.
- **macOS:** the Keychain, through `security`. A secret is written on stdin, never on a command line, and read back to
  confirm it was kept.
- **Linux:** the Secret Service, through `secret-tool`, the secret again on stdin.
- **Windows:** Credential Manager, through `CredWriteW`, `CredReadW` and `CredDeleteW` from the standard library's
  `syscall`.
- **What stays in the file:** `cli.json` keeps which Silos and organisations are signed in to, and which is current.

**The fallback**
- **When:** where no keychain can be reached (a server, a container, CI), or with `SILO_KEYCHAIN=off`, the tokens stay
  in `cli.json`, readable by its owner alone.
- **How it is disclosed:**
  - `silo login` says where the sign-in is kept, and says when no keychain could be reached;
  - `silo whoami` names it (`keptIn`);
  - the help, README and CLI guide say so.

**Behaviour**
- **Moving sign-ins:** tokens an older file holds move into the keychain on the next run, and leave the file.
- **Renewal:** a renewed refresh token is written to the keychain the moment it changes.
- **Signing out:** removes the item.
- **A missing item:** a sign-in whose item has gone asks the person to sign in again.

**Tests** (`cli/keychain_test.go`, with every other CLI test run against the file so no person's keychain is touched)
- **With a test store:**
  - tokens move out of an older file;
  - they are read when needed;
  - a renewal is kept in the store only;
  - signing out removes the item;
  - a missing item asks to sign in again.
- **Without a keychain:** the file, 0600, is used, and said.
- **On this Mac, the real Keychain:** a set, read, replace and remove, then through the CLI's own config, under a
  service of the test's own that is removed afterwards.
- **Builds:** the Linux, Windows and FreeBSD builds compile and vet.

### After the decisions: a webhook pointed elsewhere meets every check a new one does, 24 December 2026 (ENG-736)

As Tommy required with D-38: a change of destination must not get round network restrictions or administrative
controls.

**What already held**
- **HTTPS:** making and changing a webhook share one schema, and the table's check, which allow HTTPS only.
- **At send time:** each delivery goes through the egress, which resolves the name as the socket connects, reaches
  public addresses only, and follows no redirect. So a name that later resolves somewhere refused is not reached.

**What was added**
- **The destination check** (`createDestinationCheck` in `infra/egress.infra.ts`) runs both when a webhook is made and
  when its address changes, from code or in Silo, which use the same route.
  - It applies the delivery's own rules: every address the name resolves to must be one the egress would reach.
  - That means public addresses, or the networks an on-site install names; never the cell's own networks; and
    nothing public on an air-gapped install.
  - Link-local addresses, including the cloud's metadata service, are refused always, even in development.
  - A refused address answers `webhook.destination_not_allowed`, naming the host.
  - A name that does not resolve yet is left to the check each send makes.
- **Who may point it elsewhere:** pointing a webhook somewhere else needs what making one does (the Developer role
  or `action.define`), or managing everyone's. A maker who has lost the role may still rename their webhook, but not
  point it anywhere else.
- **Audit:** a change of address records the previous host and the new one.

**Tests**
- **Server, `tests/infra/destinationCheck.test.ts`:**
  - public addresses only, a name judged by every address it gives;
  - in development, private addresses are allowed but never link-local, the metadata service or the cell's own
    networks;
  - on site, the named networks; air-gapped, nothing public.
- **Server, `webhooks.test.ts`:**
  - private, loopback and link-local addresses, and the metadata service, are refused on making and on changing;
  - `http` is refused;
  - a change is audited with both hosts;
  - a maker without the role may rename but not redirect.

### After the decisions: the Rust SDK tested as customers get it, 24 December 2026 (ENG-737)

As Tommy answered D-39 (a): a dedicated Rust SDK test image, testing what customers actually get.

**The image** (`images/sdk/rust.Dockerfile`, `npm run sdk:images`, `silo-sdk-rust:dev`, 1.7 GB)
- **Base:** Rust, from the same pinned base as the compute toolchain image, but kept apart from it, since that one
  compiles customer code.
- **Crates:** the Rust SDK's own dependencies (reqwest's blocking client over rustls, serde, serde_json), pinned by
  `images/sdk/rust/scenario/Cargo.lock`. They are fetched and built once, for the dev profile, against a stand-in crate
  with exactly the generated SDK's `Cargo.toml`, so nothing is fetched at test time. Mirror it for air-gapped cells.
- **Tools:** `socat` and `curl`, which the test uses as below.

**The test** (`tests/services/sdks.test.ts`)
- **The build:** the crate the cell serves is mounted at `/sdk`, and built with its default features, offline. Only
  the SDK and the scenario compile, in about 80 seconds. Their old artifacts are cleaned first, since the download's
  sources are older than the image's stand-in.
- **The run:** the shared scenario runs natively in the container, on reqwest, against the cell. It covers a
  credential, a keyed write, a refusal, paging, a retry after `Retry-After`, a refresh, device sign-in and browser
  sign-in through its own loopback listener.
- **Networking:** the container reaches the cell and its stand-in at the same addresses as the host. On Linux that is
  the host's network; on Docker Desktop, `socat` relays each port from `host.docker.internal`. The test plays the
  person's browser by following Silo's redirect inside the container, with `curl`.
- **What went:** the wasm32 build, with HTTP lent through a host import, is gone.

### After the decisions: signing the CLI, 24 December 2026 (ENG-740)

As Tommy answered D-43 (a): binaries are signed and notarised before any customer is given them. The pipeline is
built; signing itself waits for the company's certificates.

**`npm run cli:build`** (`src/scripts/cliBuild.script.ts`) signs each build whose platform has an identity in the
environment. Identities are never in the repository.
- **macOS** (`SILO_SIGN_MACOS_IDENTITY`, a Developer ID Application identity in the building Mac's keychain):
  - `codesign` with the hardened runtime and a secure timestamp, then verified;
  - with an App Store Connect API key (`SILO_NOTARY_KEY_FILE`, `SILO_NOTARY_KEY_ID`, `SILO_NOTARY_ISSUER`), submitted
    through `notarytool` and waited for;
  - a bare executable cannot have its ticket stapled, so Gatekeeper looks it up online the first time it runs.
- **Windows** (`SILO_SIGN_WINDOWS_PFX`, with `SILO_SIGN_WINDOWS_PASSWORD_FILE`): Authenticode through `osslsigncode`,
  SHA-256, timestamped (`SILO_SIGN_TIMESTAMP_URL`, DigiCert's unless set).
- **Linux:** checked by its SHA-256, shown for every build.
- **Without an identity,** a build stays unsigned and the build says why. `dist/signatures.json` records each build's
  signing.

**Where it shows**
- **The API:** `GET /api/v1/cli` gives each build's `signed` and `notarised`.
- **Account › Developer:** each build is marked *Signed*, *Signed and notarised* or *Not signed yet*. The macOS
  quarantine advice appears only while a Mac build is not notarised. The CLI guide says the same.

**Needed from the company (Tommy's):**
- an Apple Developer Program membership for Silo Technologies Ltd, with a Developer ID Application certificate and an
  App Store Connect API key;
- a Windows code-signing certificate (OV or EV), or a signing service.

Until then the builds stay unsigned, with their SHA-256 shown, and nobody outside Silo is pointed at them.

**Tests** (`tests/services/cliBuild.test.ts`, with stand-ins for the signing tools that record what they were asked)
- **macOS:** signed with the hardened runtime and a timestamp, verified, notarised and waited for, the archive
  removed; signed only without a key; nothing without an identity.
- **Windows:** Authenticode with the certificate, password, SHA-256 and timestamp, the signed file in the build's
  place.
- **A real build:** of three platforms, signing what it could, recorded, and the gateway's list of builds showing it.
- **Web:** the download page shows each build's signing.

### After the decisions: the Developer area, 25 December 2026 (ENG-749)

Developer Mode's pages moved from Account into a **Developer** area of the sidebar, as 2.11 says (D-45 a).
- **Where it sits:** in Manage Silo, after Files. It is listed only for holders of `developer.use`, once their
  permissions are known, in the sidebar, the split screen's areas and search; others never see it.
- **Its tabs**, each its own address:

  | Tab | Address | Was |
  |---|---|---|
  | Getting started | `/developer/start/` | the top of Account › Developer |
  | Credentials and tools | `/developer/credentials/` | Account › Developer: credentials, applications, signed-in tools, the CLI, the SDKs and the reference |
  | Usage | `/developer/usage/` | Account › Developer usage |
  | Webhooks | `/developer/webhooks/` | a link to Connections › Webhooks |
  | API explorer | `/developer/api-explorer/` | Account › API explorer |
  | Code examples | `/developer/code-examples/` | Account › Code examples |
  | Docs | `/developer/docs/` | Account › Developer docs |

- **Webhooks** is the same page as Connections › Webhooks. Its capabilities' home stays Connections, where people who
  are not developers manage them; here a developer stays in their own area.
- **Old addresses:** each `/account/` address sends the browser on to the new one with its parameters, so bookmarks,
  notifications and older guides still work. `/developer/` opens Getting started.
- **Getting started** can make the first credential where it is, its secret shown once, as Credentials and tools does.
  Its "Get an SDK or the CLI" step opens Credentials and tools at the CLI.
- **Words:** the guides in `docs/developer`, the CLI, the TypeScript SDK's comments, the error a credential overdue for
  rotation answers with, the consent page and Settings name the new places.
- **The specification:** 33.3 gains the area (`docs/siloSpecAmendments.doc.md`).
- **Tested:** web navigation (every capability still has one home; the areas in order, Developer after Files), developer
  (no area without the role; given the role, the area appears with its seven tabs in order; an old address with its
  parameters opens the new page; every flow through the new addresses), OAuth, coverage and accessibility.

## 5. The brief (Tommy, 23 December 2026)

"Admin can grant developer permissions to users. Every single feature must be accessible via API."

The brief asks for:
- **API:** versioned REST, covering C.H.A.O.S. and the organisational model; querying, investigation and reasoning; Data
  Silo; applications and workflows; simulations; governed actions; background jobs; webhooks and event subscriptions.
- **Authentication:** OAuth 2.0, short-lived access tokens, refresh token rotation, service accounts, granular scopes,
  expiry and revocation, and usage history.
- **CLI:** authentication and organisation selection; query and execute; managing connections, applications and
  workflows within permissions; inspecting models; Data Silo; JSON and readable output; interactive and
  non-interactive runs.
- **SDKs:** Python, TypeScript/JavaScript, Rust, Go and others, generated from one versioned specification.
- **Developer dashboard:** credentials, usage and credits, request history and errors, webhooks, an interactive
  explorer, SDK installation and code examples.
- **Administrative controls:** requests per minute, concurrency, credit budgets, credential permissions, expiry and
  rotation, IP restrictions, alerts and hard limits. Plan ceilings apply on self-serve plans and cell capacity on
  contractual ones.
- **Governance:** roles, source-system permissions, markings, approvals, audit, isolation and metering enforced on
  every call. Developer Mode must never be a way around governance.
- **Documentation:** the guides listed in DM10.
- **Commercial:** included in every plan, for internal use only, with no public-facing applications, resale,
  redistribution or white-labelling.

## 6. Decisions, 24 December 2026

Tommy answered every decision raised while building DM4 to DM8 (`decisionsNeeded.md`, D-28 to D-44). He approved the
recommendations, with two different choices (D-29, D-30), D-44 kept as built for launch, and the requirements below.
Launch is 11 January 2027: nothing public that is not needed for it goes in before then. Each piece of work is under the
ticket named.

**The admin controls (DM4)**
- **D-28, plan ceilings: (a).** Self-serve limits come from billing's entitlements (ENG-714). Contractual customers
  set their own within the cell's capacity. As built.
- **D-29, what a budget counts: (b), tokens and simulations, each with its own budget** (ENG-734).
- **D-30, who is told at 80% and 100%: (b), those who manage Developer Mode and the credential's owner** (ENG-734).
- **D-31, code changing the controls: (a), never.** A credential must not raise its own privileges. As built.
- **D-32, tightening a control: (a), at once and undone by loosening.** As built.
  - *Requirement:* a credential, sign-in or application that was revoked never becomes active again because a policy
    is relaxed (ENG-735).
- **D-33, what the limits count: (a), Developer Mode's traffic only.** People in the browser are not slowed. As built.
- **D-34, background work from code: (a).** It survives the access token's expiry and is stopped by revocation,
  suspension or losing the role, its permissions checked as it goes (ENG-732).
  - *Requirement:* it has its own execution time limit, and the budgets are enforced while it runs.

**Usage and webhooks (DM5, DM6)**
- **D-35, MCP and the limits: (a), each route a tool calls counts.** As built.
- **D-36, the first events: (a), Actions first, the rest in the order written in 2.8,** each with its own check of who
  may see it. As built.
- **D-37, "may see": (a), checked at each delivery as the owner could read it through the API then.** As built.
- **D-38, who makes webhooks: (a), in the browser, where the secret is shown once.** As built.
  - *Requirement:* changing a webhook's destination, from either place, cannot get round the network restrictions or
    the administrative controls a new one meets (ENG-736).

**The SDKs (DM7)**
- **D-39, testing the Rust SDK's transport: (a), a dedicated SDK toolchain image with reqwest,** the scenario run
  natively, as customers build it (ENG-737).
- **D-40, blocking or async Rust: (a), blocking first, async later.**
  - *Correction:* the recommendation said reqwest's blocking client also works inside programs that use tokio. It
    does not: `reqwest::blocking` panics when called within an async runtime. The Rust SDK's README says so, and how
    to call it from such a program (ENG-738).
- **D-41, publishing names: (a), with `@silohq/sdk` on npm from the outset** (ENG-738). Nothing is published yet.
  - *Requirement:* the SDKs do not grant permission to build external commercial products on Silo's infrastructure.
    Developer Mode is for a customer's internal organisational use, as 2.13 says. Every SDK's README, the CLI and
    Developer › Credentials and tools say so (ENG-738).

**The CLI (DM8)**
- **D-42, where sign-ins are kept: (a), the operating system's keychain wherever there is one** (ENG-739).
  - *Requirement:* a file readable only by its owner is a fallback, said plainly where it is used.
- **D-43, signing: (a), signed and notarised binaries before any customer is given them** (ENG-740). This needs Silo's
  Apple Developer ID and a Windows code-signing certificate. Until then the builds are for Silo's own use.
- **D-44, package managers: (b) for launch, downloads from the cell only.** Homebrew and winget follow after
  11 January, once the binaries are signed (ENG-741).

## 7. Decision, 25 December 2026

Tommy: "agree with all your recommendations" (`decisionsNeeded.md`, D-45).
- **D-45, where the Developer area sits: (a), a Developer area in the sidebar,** shown only to holders of
  `developer.use`, in Manage Silo after Files, with the tabs 2.11 names. Built the same day (ENG-749): see *After the
  decisions: the Developer area*.
