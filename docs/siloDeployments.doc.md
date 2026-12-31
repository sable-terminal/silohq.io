# Silo's four deployments (ENG-702)

Tommy, 22 December 2026, with decision D-20: "some users will be on a shared cloud, some on a dedicated cloud, some VPC
to VPC and some on site so we need to make sure the whole app honours this."

This document records, for every service and the web client, what works in each deployment, what is unavailable and
why, and what is still to decide. It was written on 23 December 2026 by reading the code and the configuration. It is
checked by `tests/config/deployments.test.ts` (5 of 5): each deployment loads as itself, and an air-gapped install
refuses what needs the internet. No cell has yet been deployed from this repository: only the website runs today.
"Works" below means the code and its configuration provide for it, not that it has run in that deployment. A
deployment's first installation still needs the installation checks in docs/siloOperations.doc.md.

## 1. The four deployments as configuration

| Deployment | Cell kind (`SILO_CELL_KIND`) | Hosting (`SILO_HOSTING`) | Organisations | Internet | Who runs it |
|---|---|---|---|---|---|
| **Shared cloud** | `commercial` | `gke` (Silo's Google Cloud) | many | yes | Silo |
| **Dedicated cloud** | `dedicated` | `gke` | one customer | yes | Silo |
| **VPC-to-VPC** | `commercial` or `dedicated`, with a private link per organisation | `gke` | as the cell | yes | Silo |
| **On site** | `self_managed` | `customer_premises` (or `conformant_kubernetes`, `customer_cloud`) | the customer's | optional: `SILO_AIR_GAPPED=true` for none | the customer's operators, with Silo |

- VPC-to-VPC is not a kind of cell. It is a private link (connect-registry, `privateLinks.service.ts`): the private
  ranges of an Enterprise organisation's VPC, which the cell's egress may then reach. Silo staff add links from the admin
  portal. On a shared cell a link carries Silo's connections out to the customer's systems only. A dedicated cell may
  also be reached only over its customer's link, for people, tools and webhooks (`SILO_PRIVATE_INGRESS=true`, D-25).
  A shared cell refuses to start with that set.
- The sovereign cell (`sovereign`, the sovereign build) is a shared cloud cell of its own for UK sovereign customers.
  It is covered by spec 6.5 and the sovereign build's own checks. It is not one of the four, but it behaves as shared
  cloud below except where its build leaves a capability out.
- Only a self-managed install can be air-gapped (checked).

## 2. What differs between them, and where it is decided

- **Capabilities** (`cell.config.ts`): `bigquery`, `gcs`, `vertex_ai`, `cloud_kms`, `stripe`, `telemetry_export` need the
  internet (`INTERNET_CAPABILITIES`). Shared, dedicated and connected on-site cells carry the whole commercial build.
  An air-gapped install never carries those six: they are left out by default, and naming one is refused (ENG-702).
  The cross-checks (`index.config.ts`) then refuse Cloud KMS, Google storage, BigQuery, Vertex AI, billing and telemetry
  leaving the cell wherever the capability is missing.
- **Air-gapped installs** also refuse, at start and saying why (ENG-702):
  - a model route other than `self_hosted`;
  - web search;
  - mobile push and browser push;
  - Google Pub/Sub as the durable bus;
  - fleet-control's default advisory feed (OSV's public exports): a `file:` copy brought in on media, or an internal
    mirror, instead;
  - the setup environment for providers' own tools (D432).

  At run time, the egress refuses any public address at once, in words ("this Silo is installed without internet
  access"), instead of waiting for a connection that cannot come (`egress.no_internet`).
- **Shared versus one customer:**
  - the Data Silo puts organisations in their plan's shared workload group only in a shared (commercial) cell. Dedicated
    and on-site cells give each organisation its own group (D-20);
  - a new organisation in a dedicated, sovereign or self-managed cell requires Silo staff to ask before operator access
    (walkthrough, 6 December 2026);
  - text tables found in a system are kept without asking only in a shared cell; elsewhere they wait for a person (D400).
- **The global tier** (directory, status, fleet-control): shared and dedicated cells use Silo's. The sovereign cell and
  a self-managed install run their own (spec 6.5, review D6). A self-managed install without a directory registers no
  one. An air-gapped install is updated by bundles loaded by two of its operators (`fleet:load-bundle`, spec 11.4).
- **Reaching the customer's systems:**
  - from a cloud cell: public HTTPS, a private link (VPC-to-VPC), or the Silo Agent in the customer's network;
  - on site: directly, inside the networks the install's operator names (`CONNECT_SITE_NETWORKS`, D-24), or through
    the Silo Agent. Every other private address is refused, the install's own networks (`CONNECT_CELL_NETWORKS`)
    included, and says to ask the operator to add it or to use the agent.
- **People reaching Silo:** the gateway's one public origin (`GATEWAY_PUBLIC_ORIGIN`). On site, behind the customer's own
  ingress on 443 (docs/siloOperations.doc.md section 10). On a dedicated cell reached only privately (D-25), that
  origin is the cell's private hostname, served through a Private Service Connect endpoint in the customer's VPC, with
  no public load balancer.

## 3. Every service in each deployment

Legend: **Works**: the same in that deployment. **Off**: not available there, and says so. Shared is shared cloud,
Dedicated is dedicated cloud, VPC is VPC-to-VPC, Site is on site connected to the internet, Air-gapped is on site
without it.

### 3.1 The same in all four

These need only Postgres, Redis and NATS, which every deployment runs, and no outside service. They work in shared,
dedicated, VPC-to-VPC, connected on-site and air-gapped on-site installs alike:

actions, approvals, audit, canvas-layout, change-stream, compile, conformance, connect-registry (private links as
noted), connector-maintenance, discovery (through the Silo Agent), executor, expression-evaluator, lineage, maintenance,
ontology, outbox-relay, planner, policy, pushdown-compiler, recognition, render, resolution, revert, scheduler,
schema-inference, search, simulation, state-plane, studio, visual-builder, workspace (found tables as in section 2).

- **files, org-export, canvas-layout, audit's archive:** the cell's object storage: Google Cloud Storage in Silo's cells,
  any S3-compatible store on site. The base map is a PMTiles archive in the cell's own storage, so maps work offline.
- **outbox-relay, audit, metering:** the durable bus is Pub/Sub or NATS JetStream in Silo's cells, JetStream on an
  air-gapped install.

### 3.2 Where they differ

| Service | Shared | Dedicated | VPC | Site | Air-gapped |
|---|---|---|---|---|---|
| **gateway** | Works | Works | Works; people come in at the public origin, or on a dedicated cell reached privately only over the link (D-25) | Works behind the customer's ingress | Works behind the customer's ingress |
| **auth** (passwords, MFA, passkeys, SAML, SCIM) | Works | Works | Works | Works | Works |
| **auth: OIDC sign-in** | Works with any provider on the internet | Works | Works | Works, an internal provider inside the named networks included (D-24) | Works with an internal provider inside the named networks (D-24) |
| **credential** (connections' secrets, OAuth to providers) | Works | Works | Works, over the link to the customer's systems | Works; systems inside the named networks directly, others through the agent (D-24) | Works for systems on site, inside the named networks or through the agent; providers on the internet are refused in words |
| **oauth** (connecting to SaaS providers) | Works | Works | Works | Works | Off: no provider is reachable |
| **connect-runtime** | Works | Works | Works, over the link | Works, through the agent | Works, through the agent |
| **connector-builder** | Works: finds providers' documentation on the web | Works | Works | Works | From what Silo knows and documents people give it; no web search, and the setup environment (D432) is off |
| **catalogue** (prebuilt connectors) | Works, releases from Fleet | Works | Works | Works, releases from Fleet | Works: each release carries its catalogue, in bundles |
| **model-gateway** | Vertex AI (Gemini, Claude on Vertex) | Vertex AI | Vertex AI | Vertex AI, or the customer's own models | The customer's own models only (`self_hosted`) |
| **ask** | Works; web search where configured | Works | Works | Works | Works; no web search |
| **fde-orchestrator** (the AI FDE, its browser runner) | Works | Works | Works | Works | Works on its own models; the browser reaches only the install |
| **notify** | Email, in-product, mobile and browser push | All | All | All, through the customer's mail relay | Email through the customer's relay, and in-product; no push |
| **billing** | Works (Stripe) | Works, or a contract | Works; a dedicated cell reached only privately carries no `stripe` (Stripe's webhooks cannot reach it), and its pages say its plan is set under its agreement (D-25) | Not run: entitlements by the staff path (spec 71.4) | Not in the install (no `stripe`) |
| **metering** | Works | Works | Works | Works | Works |
| **bigquery-metering, import-loader, index-builder** | Works (BigQuery) | Works | Works | Works where the install may reach BigQuery | Off: no BigQuery |
| **siloes-capture, siloes-import** | Works (BigQuery, Data Silo, object storage) | Works | Works | Works | Without BigQuery: the Data Silo and the cell's own stores |
| **warehouse-provisioner, -schema, -sync, -reconcile** | Works: BigQuery, the Data Silo, or the organisation's own store | Works | Works | Works | Works in the Data Silo on site or the organisation's own store; BigQuery off |
| **warehouse-access** (the Data Silo, SQL, exports, the tools proxy) | Works; the plan's shared compute group | Works; its own group | Works; tools at the public address (D-25) | Works; its own group | Works; its own group |
| **tenant-migrations** | Works, between Silo's cells, by bundle | Works | Works | Off without a directory: it starts and refuses to move an organisation | Off without a directory, as on site |
| **directory, status** | Silo's global tier | Silo's global tier | Silo's global tier | The install's own, or none | The install's own, or none |
| **fleet-control** | Silo's | Silo's | Silo's | The install's own Fleet agent, from Silo's Fleet | Bundles loaded by two operators; advisories from a `file:` copy or an internal mirror |
| **admin-portal** | Works (Silo's staff identity provider) | Works | Works | The customer's own operators, through their provider, inside the named networks; every session needs the organisation's approval and none is an emergency (D-26) | As on site, with the provider on the customer's network |

### 3.3 The web client

The same in every deployment. It is served by the gateway from the cell and loads nothing from the internet: no fonts,
scripts or tiles from elsewhere, and maps from the cell's own PMTiles (checked: the only outside addresses in its source
are hint text). Where a service says a feature is off, its page shows those words (for example "Connecting your own
tools is not set up in this Silo"). Checked on 23 December for what an install may leave out:
- **Billing**, where the cell carries no payments (the sovereign build, an air-gapped install, and a dedicated cell
  reached only over its private link, D-25; a connected on-site install of the commercial build keeps the page, and
  buying a plan there is refused as shared cloud only, ENG-744): the gateway answers its routes
  itself, "plans and invoices are not part of this Silo: your organisation's plan is set under its agreement with
  Silo", and the page shows that under "Not part of this Silo", with no "Try again". Before, it said billing could not
  be reached.
- **Browser and mobile notifications:** without Web Push the devices page says so; it mentions the mobile app only
  where this Silo sends to it.
- **Web search:** the sharing settings say there is no web search on this cell.
- **BigQuery:** the Warehouse page offers only the places this cell lets a Warehouse be kept.

**Every page walked in each deployment (25 December 2026, `app/web/tests/deployments.test.ts`).** The same cell was
started as each of four deployments:
- a shared cloud cell;
- a dedicated cell reached only over its private link;
- an install on the customer's premises;
- an air-gapped install.

VPC-to-VPC is a private link per organisation to a shared or dedicated cell, so it is covered by those. In each, all
121 pages (Home and every place) were opened in a browser, signed in as an administrator. The test checks three things:
- every page shows its heading, with no script error and nothing failing to load;
- each page shows the same states as on a shared cloud, unless it says the part is not in this Silo;
- the billing page says "Not part of this Silo" exactly where the cell carries no payments.

All four passed, with nothing more found to fix. Services the walk does not run show their own error state in every
deployment alike, so this compares deployments with each other. It does not prove those services. First installations
still need the checks in section 4.

## 4. What each deployment needs at installation

- **Every deployment served at an address other than `app.<cell id>.<SILO_DOMAIN>`** (an on-site install's own name, a
  private hostname): that origin in `SILO_APP_ORIGIN`, https and with no path (ENG-852). Every link Silo makes to its
  own pages, outside email, goes there: a checkout's way back, a pilot's billing page, an organisation's claim. Email
  links use `NOTIFY_LINK_BASE_URL`, and the gateway serves at `GATEWAY_PUBLIC_ORIGIN`; all three name the same address.
- **Shared and dedicated cloud:** Silo's cell set-up. For the Data Silo proxy for tools (ENG-693), a TCP load balancer
  passing its port straight through (TLS ends at the proxy), the cell's certificate for it
  (`DATA_SILO_PROXY_TLS_CERT_FILE`, `DATA_SILO_PROXY_TLS_KEY_FILE`) and its address (`DATA_SILO_PROXY_ADDRESS`).
- **VPC-to-VPC:** the cell's networks named (`CONNECT_CELL_NETWORKS`, required in production) so no link may overlap
  them; staff add each organisation's ranges from the admin portal.
- **A dedicated cell reached only privately (D-25):**
  - `SILO_PRIVATE_INGRESS=true` on a `dedicated` cell;
  - the gateway's origin is the private hostname (`GATEWAY_PUBLIC_ORIGIN`), resolved in the customer's VPC to a Private
    Service Connect endpoint for the cell's load balancer, with the agent and the Data Silo proxy beside it;
  - no public load balancer, and no Stripe (plans under the agreement).
- **On site:**
  - the customer's ingress on 443 to the gateway and the agent (operations, section 10), and the proxy's port if tools
    are to connect;
  - Postgres, Redis, NATS JetStream and an S3-compatible store;
  - the HSM (`pkcs11_hsm`) for keys;
  - models served on site for an air-gapped install;
  - a mail relay for email;
  - the customer's networks the install should reach (`CONNECT_SITE_NETWORKS`, private ranges, comma separated), and
    the install's own (`CONNECT_CELL_NETWORKS`), which may not overlap them.
- **Air-gapped on site:** `SILO_AIR_GAPPED=true`; the checks in section 2 tell the operator what to change before the
  services start.

## 5. Decisions, 23 December 2026

Tommy took the recommendation on each, with two requirements of his own.

- **D-24, an on-site install's networks (ENG-709): B.** The operator names the customer's networks
  (`CONNECT_SITE_NETWORKS`), and the install reaches systems and identity providers inside them directly. Everything
  else stays refused, the install's own networks included. Only a self-managed install may name them. The Silo Agent
  still works where the operator prefers it.
- **D-25, VPC-to-VPC into the cell (ENG-710): C.** A dedicated cell may be reached privately over the customer's link,
  for people, tools and webhooks, and that may be its only way in. Shared cells keep their public way in, with links
  for Silo's connections out only. Tommy's requirement: "No private ingress exceptions for shared cells for now. Fully
  private networking is a benefit of contractual dedicated deployments."
- **D-26, the admin portal on a self-managed install (ENG-711): A.** The portal signs in the customer's own operators
  through their identity provider. Tommy's requirement: "Silo must not retain implicit administrative access to
  self-managed installations. Any support access must be explicitly authorised, time-limited, revocable and audited."
  So on a self-managed install every break-glass session needs the organisation's approval, and there is no
  emergency access that skips it. Sessions run for at most four hours, can be revoked at any time and are recorded
  in the organisation's audit log.

## 6. Changes made for ENG-702 (23 December 2026)

- An air-gapped install carries none of the capabilities that need the internet, refuses settings that would need it,
  and its egress refuses public addresses at once in words (`cell.config.ts`, `index.config.ts`, `egress.infra.ts`).
- The deployment tests (`tests/config/deployments.test.ts`).
- The gateway answers a service the build leaves out in words (`forwarding.service.ts`, `leftOutOf`; tested in
  `gatewayUnits.test.ts`); the push key says whether this Silo sends to the mobile app (`notify.test.ts`).

## 7. Changes made for the decisions of 23 December 2026

- **D-24 (ENG-709):**
  - `CONNECT_SITE_NETWORKS` (`connect.config.ts`) takes private ranges only. Start-up refuses it on any cell but a
    self-managed install, and refuses any range overlapping the install's own networks (`index.config.ts`).
  - The egress counts the named networks as a link every request carries: HTTPS, the TCP used for SFTP and Kafka, and
    OpenID Connect's discovery and token calls (`egress.infra.ts`).
  - A private address outside them is refused, with words telling people to ask the operator or use the agent.
  - Tested in `tests/config/deployments.test.ts`.
- **D-26 (ENG-711):**
  - On a self-managed install, the portal signs in through the provider its operator configures
    (`ADMIN_PORTAL_IDP_ISSUER`), so the customer's own operators run it. Its egress reaches that provider inside the
    named networks (`CONNECT_SITE_NETWORKS`), never the install's own networks.
  - Break-glass on a self-managed install (`breakGlass.service.ts`) needs the organisation's approval for every
    session, whatever the organisation's own setting. An emergency session, which would skip that approval, is refused
    in words. Sessions still last at most four hours, can be revoked at any time and are recorded in the
    organisation's audit log.
  - The organisation's staff access page says approval is "Required on this Silo".
  - Tested in `tests/services/adminPortal.test.ts`.
  - The operator should set `ADMIN_PORTAL_IDP_REQUIRED_AMR` to the strong methods their provider reports. The default
    is a hardware key (`hwk`).
    Where their provider reports none, as Google Workspace's tokens do not, `ADMIN_PORTAL_KEY_CHECK=portal` has the
    portal check each member of staff's own security key instead (D-50, ENG-750).
- **D-25 (ENG-710):**
  - `SILO_PRIVATE_INGRESS` (`cell.config.ts`) is for a dedicated cell only. A shared cell or an on-site install refuses
    to start with it, saying why.
  - Such a cell carries none of `INBOUND_CAPABILITIES`, the capabilities a service on the internet must call into the
    cell for (today Stripe, for its webhooks), and naming one is refused. Billing's routes are then answered as not
    part of this Silo (ENG-702's `leftOutOf`).
  - The stream status (`privateOnly`) and the SCIM token list (`privateOnly`) say when the cell is reached only over
    the private link.
  - A connection's webhook then says only systems on the customer's network can call it, and to poll the others.
  - The SCIM page says the identity provider must reach the cell over the link (an on-premises provisioning agent), or
    people join at first sign-in.
  - The email fallback's addresses take mail only where the customer's own mail system delivers to the cell's relay over
    the link; mail from the internet cannot reach it. The stream page says so when the address is made.
  - The private endpoint itself is infrastructure, not in this repository.
  - Tested in `tests/config/deployments.test.ts`. The two `privateOnly` fields are read straight from the setting; the
    stream and SCIM suites pass with them.

## 8. The infrastructure as code (31 December 2026)

What builds a cell and the global tier now lives beside the code, written and checked, nothing applied:

| Folder | What | Jira |
| --- | --- | --- |
| `deploy/gcp/cell/` | A Google Cloud cell (network, GKE with a gVisor pool, Cloud SQL, Memorystore, buckets, keys, secrets, edge, monitoring). Priced in `docs/siloGoogleCloudCell.doc.md`. | ENG-754, ENG-758 |
| `deploy/k8s/` | A cell's Kubernetes manifests, generated from the services the build defines, with overlays for the deployments above: `gke-public` (shared and dedicated cloud), `gke-private` (D-25) and `on-site`. | ENG-753 |
| `deploy/gcp/global/` | The global tier: directory, status and fleet-control on Cloud Run, the release key in Cloud KMS, the image registry and the status page. | ENG-755 |
| `docs/siloLaunchAccounts.doc.md` | What the first cell needs from other companies' accounts. | ENG-757 |

Open choices are D-61 (the durable bus) and D-62 (the hostname) in `decisionsNeeded.md`.
