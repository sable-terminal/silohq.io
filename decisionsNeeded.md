# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Raised 31 December 2026, while Tommy was out ("work around them and log"). Each is worked around as recommended.

**D-61. The durable bus in the first Google Cloud cell (ENG-754).**
- (a) NATS JetStream in the cluster, as every local run and test uses.
- (b) Google Pub/Sub. The code publishes to topics that must already exist and reads subscriptions named
  `<topic>.<consumer>`, so every topic and subscription would first have to be listed and created by Terraform.
- **Recommended: (a)** for the first cell: it is the path that is tested, and it keeps the bus inside the cell. Move to
  (b) later only if running NATS becomes a burden.
- **Until decided:** `deploy/gcp/cell` defaults to `durable_bus = "jetstream"`.

**D-62. The product's hostname (ENG-754, ENG-757).**
- (a) One host per cell: `app.uk-lon-1.silohq.io`, with the cell's own DNS zone `uk-lon-1.silohq.io` delegated from
  silohq.io. A second cell gets its own (`app.eu-fra-1.silohq.io`), and the directory sends each person to theirs.
- (b) One host for every cell: `app.silohq.io`, with the global tier routing each organisation to its cell.
- **Recommended: (a).** It is what the code expects (one `GATEWAY_PUBLIC_ORIGIN` per cell, cells never calling each
  other), and the sign-up redirect already used this form in the checkout fix.
- **Until decided:** the Terraform's defaults are (a).

**D-63. What a self-serve customer can connect at launch (ENG-769).** Self-serve plans connect only listed connectors and
build none (D76). No Silo-certified connector exists yet (they arrive only in a signed catalogue release), so on Starter,
Professional and Business a customer can connect databases and nothing else.
- (a) A launch catalogue: the connector builder writes connectors for the systems customers name most (about 20: CRM,
  finance, ERP, HR, service desk, project tools), each tested against a real sandbox account, signed and shipped in the
  first release. Model cost is small (about $0.50 to $10 a connector); the sandbox accounts are the company's to open.
- (b) Let self-serve plans write connectors from documentation at launch, paid from their token allowance (relaxing D76).
- (c) Both: (b) at launch, and (a) as each sandbox account arrives.
- **Recommended: (c).** (b) alone makes every first customer wait for a connector to be written; (a) alone cannot be
  ready by 11 January without the accounts.
- **Until decided:** nothing changes; self-serve plans connect databases and shared connectors only.

**D-64. The sign-up page's walkthrough video (ENG-771).** The player is built and shows only in a build that holds a video.
- (a) Recorded from the demo organisation in a browser, with captions, by Silo's own tooling (a few minutes, no voice).
- (b) Made professionally, with a voice-over.
- (c) Launch without it.
- **Recommended: (a) for launch, (b) later.**
- **Until decided:** the link stays hidden.

**D-65. Is the Data Silo sold at launch on 11 January (ENG-756)?** Locally it runs as five containers; in a cell it
needs its engines on GKE, tables on Cloud Storage, its catalog, the proxy behind its own load balancer, nightly cleanup and
backups (ENG-715, not built).
- (a) Yes: GC5 and ENG-715 come before launch.
- (b) After launch: a cell opens with BigQuery and the customer's own store as the places a Warehouse may be kept, and
  the Data Silo follows once its backups exist.
- **Recommended: (b).** The Data Silo has no backups yet (ENG-715), and selling a store that cannot be restored is the
  larger risk.
- **Until decided:** GC5 waits; the cell's Terraform makes the Data Silo's bucket only.

**Needed from Tommy, not decisions.** Accounts, hardware or spending only he can provide:
- ENG-439: a mailbox, a write-back sandbox and a hosted test cell.
- ENG-560: a test HubSpot account, not Silo's own data.
- ENG-570: a real Thales Luna HSM.
- ENG-572: approval to run a real Google Cloud cell (paid cloud).
- ENG-573: test tenants for Entra, Google, SAML and SCIM.
- ENG-574: real or vendor-supplied plant for OPC UA and MQTT.
- ENG-740: Silo's Apple Developer ID and a Windows code-signing certificate.
- Parked until deployment, as agreed: ENG-576, ENG-577 and ENG-713.
- ENG-754: `gcloud auth application-default login` on silo-507520, so `terraform plan` can run; then approval of the
  cell's monthly cost in docs/siloGoogleCloudCell.doc.md (proposed ceiling $4,500 a month at launch).
- ENG-754: a small Cloud SQL test instance for about an hour (under £1) to check that BYPASSRLS can be granted there.
  It is paid cloud, so it waits for a yes.

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.

Answered on 24 December 2026: D-28 to D-44, Developer Mode's, all as recommended except D-29 and D-30 (b, each) and D-44 (b
for launch), with requirements Tommy added. They are recorded in section 6 of docs/siloDeveloperMode.doc.md, and the work is
in ENG-732 and ENG-734 to ENG-741.

Answered on 25 December 2026: D-45 to D-50, all as recommended ("agree with all your recommendations").
- D-45, the Developer area in the sidebar: section 7 of docs/siloDeveloperMode.doc.md, built under ENG-749.
- D-46 to D-50, billing and contract deployments: section 4 of docs/siloBilling.doc.md. D-50 (Google Workspace for staff
  sign-in) was built under ENG-750.

Two of them need Tommy to do something: register Silo's Xero app (D-48), and set Google Workspace up for staff sign-in
(D-50). Each step is in section 4 of docs/siloBilling.doc.md.

Answered on 25 December 2026, the second set: D-51 to D-60, all as recommended ("agree with all your recommendations").
- D-51 to D-58, C.H.A.O.S's: the Decisions section of docs/siloChaos.doc.md. Invariant 9's clarification (D-52) is in
  the product requirements and docs/siloSpecAmendments.doc.md; D-53, D-54 and D-55 were built the same day (ENG-648,
  ENG-650, ENG-662).
- D-59, storage paid for upfront across every store: docs/siloBilling.doc.md and the spec amendment for ENG-671.
- D-60, the handbook's three proposals adopted, CI first: `.github/workflows/ci.yml` and the handbook (ENG-578 to
  ENG-580).

