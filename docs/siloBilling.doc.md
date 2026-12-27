# Billing and contract deployments (technical design)

**Status:** asked for by Tommy on 25 December 2026; built in stages BL1 to BL5 under epic ENG-743, each logged in Jira
before work started. All five were built on 25 December 2026, each with an as-built note under its section. Tommy
answered D-46 to D-50 the same day, all as recommended (section 4). What remains is his to do: register Silo's Xero
app (D-48) and set Google Workspace up for staff sign-in (D-50), each step in section 4.
Launch is 11 January 2027.

## The brief (Tommy, 25 December 2026)

"invoicing through xero and bank transfer we then need to somehow track when its paid. we need a PO upload by us which
auto creates an invoice i can send from admin portal. self server will be at 200 pe rmonth per user paid yearly through
stripe. self serve will be shared cloud only. and all contract deployments need to be initiated on the admin server. it
will issue a URL link we then send to the customer once its ready"

He then set out three self-serve plans, each with fixed usage plus top-ups, priced plus VAT:

| Plan | Price | For | Includes |
|---|---|---|---|
| Starter | £100 per user a month | smaller teams and initial adoption | full core platform, lower credit allowances, standard support |
| Professional (recommended) | £200 per user a month | operational teams using Silo daily | higher credit allowances, higher compute limits, standard support |
| Business | £350 per user a month | data-intensive teams | highest credit allowances, higher concurrency, priority support |

Contract deployments: shared cloud fully automated; dedicated, VPC-linked and on-site guided by a checklist in the
portal (his choice of the recommendation).

## 1. What exists (25 December 2026)

- **Self-serve:** one plan, Business, whose price varies with the systems, tokens and simulations chosen (D301,
  `contracts/billing/pricing.contract.ts`), monthly or annual, on Stripe Checkout and subscriptions, with VAT
  (`PAYMENTS_VAT_TAX_RATE`). The paid pilot sits beside it (ENG-772): self-serve, two months at £200 per user per month plus VAT, or a contract pilot arranged with Silo, £7,500 plus VAT for eight weeks and five users.
- **Entitlements:** `billing.entitlements` (seats, tokens and simulations a seat a period, daily token limit, storage,
  live objects, connections, capabilities) are the only billing data the product reads. Plan gates read them.
- **Contracts:** quoted, margin-approved, activated and amended by staff through the admin portal's staff API
  (`contracts.service.ts`). A contract invoice is raised through **Stripe Invoicing**, or recorded by hand and marked
  paid by staff (`invoicing.service.ts`). The overdue sweep sets past-due.
- **The admin portal** is an API on its own listener, signed in to only through the staff identity provider (a hardware
  key by default). **It has no web interface.**
- **Deployments:** the four deployments exist as configuration (`docs/siloDeployments.doc.md`). No cell has been
  deployed from the repository yet. An organisation is placed on a cell at sign-up; staff cannot yet create one for a
  contract.

## 2. Design

### 2.1 Self-serve plans (BL1)

- **Plans:** three fixed plans replace D301's variable Business plan: `starter`, `professional` and `business`.
  - **Price:** per user a month, paid yearly through Stripe: £1,200, £2,400 and £4,200 a user a year, plus VAT.
  - **Seats:** 1 to 499; 500 and above is a contract.
  - **Discounts:** no seat ladder and no other discount; the price is the list price.
- **What each includes** (D-46, agreed by Tommy on 25 December 2026): per user a month, unless said otherwise. The figures carry D301's unit costs
  forward, so the margins it set still hold.

  | | Starter | Professional | Business |
  |---|---|---|---|
  | Tokens a person a month | 1,000 | 2,500 | 5,000 |
  | Simulations a person a month | 5 | 15 | 30 |
  | Connected systems (organisation) | 5 | 20 | 50 |
  | Data Silo storage included (organisation) | 50 GB | 200 GB | 500 GB |
  | Data Silo compute a month (organisation) | 10 hours | 40 hours | 120 hours |
  | Concurrency: Ask turns and background jobs at once, a person | 2 | 4 | 8 |
  | Support | standard | standard | priority (answered first) |

  - Daily token limits stay 4% of the month, at least 20.
  - Top-ups of tokens and simulations stay as now.
  - The core platform is the same on all three. SSO, SCIM, custom roles and the connector builders stay contract-only,
    as today.
- **Shared cloud only:** a self-serve organisation is placed only on a shared commercial cell. Dedicated, VPC-linked and
  on-site are contracts.
- **Changing plan:**
  - an upgrade or added seats take effect at once, charged pro rata for the rest of the year;
  - a downgrade or fewer seats take effect at renewal (D-47).
- **Where it shows:** sign-up's plan step, Settings › Plan and billing, the website's pricing, and the entitlement each
  plan writes. One table in code is the source, as now, and the web client's copy is checked against it.
- **Unchanged:** the paid pilot, which converts to a contract or to any of the three plans with its credit.

**As built (ENG-744):**

- **The source:** `PLANS` in `contracts/billing/pricing.contract.ts`. The web client's copy (`views/entry/plans.view.ts`) is
  held to it by `app/web/tests/plans.test.ts`, which also checks the entitlement each plan writes.
- **Stripe:** one subscription item, the plan's product (`silo_plan_starter`, `silo_plan_professional`,
  `silo_plan_business_user`), priced a user a year, with the seats as its quantity. A plan change swaps the price on the
  same item, so the seats carry over.
- **Changing plan** (`PUT /api/v1/billing/subscription/plan`, under billing.manage):
  - a dearer plan swaps the price at once, invoicing the rest of the year (`always_invoice`); the entitlement moves to
    the new plan, and this month's token and simulation allowances rise by the difference, prorated;
  - a cheaper plan is kept as `pending_plan` and changes nothing until the billing sweep moves the subscription,
    within two days of renewal, with no proration;
  - choosing the plan already held cancels a pending move.
  - Settings › Plan and invoices names a pending move and its date.
- **What the plan sets:** the entitlement carries the plan, its compute a month, its concurrency and its support.
  - **Compute:** the plan's compute applies when staff have set none; staff-set allowances still win.
  - **Storage:** the plan's storage is shown on the same terms.
  - **Concurrency:** a person's queued and running background jobs are counted when a job is asked for. Over the plan's
    number, the request is refused with `jobs.plan_concurrency_limit` (retry in 5 seconds).
  - **Support:** a ticket records the organisation's support level, and the staff queue lists priority tickets first.
- **Seats:** seat tiers are now `self_serve` and `enterprise`. More seats are invoiced pro rata at once; released seats
  stay billed to renewal.
- **Sign-up:** the plan step asks for a plan and a number of users, defaulting to Professional (recommended). A link
  may name a plan with `?plan=starter|professional|business|pilot|enterprise`.
- **The pilot:** while it runs it grants Professional's allowances, with Enterprise's features and unlimited
  connections.
- **The website:** shows no prices, so nothing changed there.

### 2.2 The staff console (BL2)

The admin portal gains a web interface, served on its own host (the staff host) by the admin portal itself, never by
the customer gateway.
- **Built from** the web client's code: the same components, shell and design, in its own build. A staff page cannot
  be reached from a customer's Silo, and the reverse.
- **Sign-in:** the staff identity provider, as the API already requires (OIDC, the strength it demands).
- **Pages:**
  - Organisations and enquiries;
  - Contracts (quote, margin approval, activation);
  - Purchase orders and invoices (BL4);
  - Deployments (BL5);
  - Settings › Xero (BL3).
- **Each action** checks the staff capability it needs, as the API does, and says whether it worked.

**As built (ENG-745):**

- **Where it lives:** `app/web/staff/`, a Next.js project of its own inside the web client's package, built with
  `npm run build:staff` into `app/web/staff/out`. It imports the web client's components, styles and design tokens,
  so it looks the same, but no customer page is in it.
- **How it is served:**
  - the admin portal serves the export on the staff host when `ADMIN_PORTAL_WEB_ROOT` is set, beside the staff API,
    which was already under `/staff/v1`;
  - page serving is shared with the gateway (`middleware/webPages.middleware.ts`): each page's policy allows only its
    own scripts, and staff pages are never framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`).
- **Sign-in:** the page asks the portal to start the flow and keeps the binding in that tab. The provider returns to
  `/sso/callback/`, which completes the flow once and goes back to the page first asked for.
- **Pages:**
  - Organisations, listed by name and searched by name or short name. This uses a new staff route, `GET
    /staff/v1/organisations`, and `GET /staff/v1/organisations/:id` reads one, through two security-definer functions.
    Silo's own organisation is never listed.
  - An organisation's page, with its contracts:
    - **New contract:** the terms are priced into a quote (value, Silo's cost, margin, floor) and then drafted. A
      change after pricing must be priced again.
    - **Below the floor:** the author's Approve margin is disabled, saying why.
    - **Activate:** asks for the customer's signatory; the member of staff activating countersigns.
  - Enquiries, filtered by state, marked contacted and closed.
- **Capabilities:** a control the signed-in member of staff lacks the capability for is disabled and names the
  capability. The portal still checks every call.
- **The term's dates:** a year's term defaults to ending the day before the anniversary, because billing counts both
  days and a term ending on the anniversary would be priced as 13 months.
- **Tested:**
  - the portal serving pages beside its API;
  - the organisation routes, including search, paging, refusals and Silo's own organisation;
  - the console's route table against the server's;
  - in a browser, with a stand-in identity provider and the real billing service: sales signs in, moves an enquiry
    on, then quotes and drafts a contract below the floor; finance signs in, approves its margin and activates it, and
    the organisation is on Enterprise.
- **Staff sign-in with Google Workspace (D-50 a, ENG-750, 25 December 2026):** Google's ID tokens say nothing of how
  the person signed in and carry no groups, so the portal does both itself:
  - **The security key, checked by the portal** (`ADMIN_PORTAL_KEY_CHECK=portal`): after Google, one of the person's
    own security keys must answer (WebAuthn, bound to the staff host) before any session exists. A first key, or one
    replacing a lost key, needs a one-time code another member of staff with `staff.manage` issues on the console's
    Staff page: four groups of five letters and digits, shown once, valid 72 hours, a new one revoking the last.
    Nobody issues their own or removes their own keys; each person adds a spare and removes a key while another
    remains, under Security keys.
  - **Groups from Google's directory** (`ADMIN_PORTAL_GROUPS_FROM=directory`): read at sign-in from the Cloud Identity
    Groups API for the person's verified email, as the cell's own service account with a token from the metadata server
    (no key file), and mapped to capabilities as before. Staff roles stay managed in Google (spec 13.4).
  - **The domain:** `hd` must be silohq.io and the email verified (`ADMIN_PORTAL_DEVICE_CLAIMS`).
  - **Someone new** signs in once and is shown their identity at Google, which a colleague adds on Staff.
  - **The first member of staff** is added, with their code, by `node src/scripts/staffKeys.script.ts first`.
  - **Not on the sovereign cell**, whose staff provider stays off US clouds: it refuses to start with the directory.
  - **Tested:** the admin portal against a stand-in provider without `amr` or groups, a stand-in directory over two
    pages and a stand-in metadata server, with a software key: an unknown person told their identity; the domain and a
    verified email required; a first key enrolled with a code, used once; the key opening the session with the
    directory's groups; a step used once, a stranger's key and a counter that did not move refused; a spare added, the
    last key kept; codes issued by a colleague, never for oneself, a new code revoking the last; a lost key's removal;
    a directory refusing the cell saying what it needs. In a browser with Chrome's virtual security key: the unknown
    person's identity to copy, the first key registered with the script's code, a colleague's code issued and shown
    once, the spare asked for, and signing in again with the key.

### 2.3 Contract invoices through Xero (BL3, ENG-714)

- **The ledger:** contract invoices are raised in Xero, not Stripe Invoicing. Stripe stays for self-serve. A small
  ledger interface keeps the rest of billing indifferent to which.
- **Connecting Xero:** Settings › Xero in the console runs Xero's OAuth 2.0 sign-in for Silo Technologies' Xero
  organisation.
  - **Scopes:** `accounting.transactions`, `accounting.contacts` and `offline_access`.
  - **Keeping it:** its refresh token is sealed by the credential service, and renewed as Xero rotates it.
  - **Status:** the page shows whether Xero is connected, to which organisation, and when it was last heard from.
- **An invoice in Xero:**
  - a sales invoice to the customer's contact, created if new;
  - lines from the contract: platform fee, seats × rate × months, and the pilot credit where it applies;
  - VAT at 20%, the PO number as its reference, and a due date from the contract's payment terms (net 30 unless set);
  - Silo's bank details come from Xero's own invoice template.
- **Paid, and how Silo knows:**
  - Tommy reconciles the bank transfer in Xero as usual;
  - Xero's webhook tells Silo the invoice changed, signed with the webhook key and checked;
  - Silo then reads the invoice back: paid, the amount paid and when;
  - a poll every 15 minutes catches anything a webhook missed;
  - paid settles the invoice in Silo and lifts past-due, as the Stripe webhook does now;
  - a part-payment shows as part-paid.
- **Amendments:** an amendment that reduces an invoice already sent raises a credit note in Xero.
- **Tested** against a stand-in of Xero's API (contacts, invoices, email, credit notes, webhooks, rate limits). The
  real organisation is connected once Tommy registers Silo's Xero app (D-48).

**As built, connecting (ENG-714, part 1):**

- **The adapter:** Xero's protocol lives in one place, `infra/ledger/xero.infra.ts`: sign-in, token exchange, refresh
  with rotation, revocation, the organisation a sign-in granted, and calls under `/api.xro/2.0/` only. Xero is Silo's
  own supplier, like the payment provider, so this adapter alone may name it (the provider rule allows `infra/ledger/`).
- **Settings:** `LEDGER_CLIENT_ID`, `LEDGER_CLIENT_SECRET`, `LEDGER_REDIRECT_URI` (default: the staff host's
  `/settings/xero/callback/`), `LEDGER_WEBHOOK_KEY`, `LEDGER_SALES_ACCOUNT_CODE` (200), `LEDGER_TAX_TYPE` (OUTPUT2) and
  `LEDGER_POLL_SECONDS` (900). Xero's own addresses are the defaults; tests point them at a stand-in.
- **Tokens:**
  - the credential service exchanges the code, seals the refresh token under Silo's system organisation (purpose
    `ledger_token`, no connection) and keeps the access token in memory;
  - each refresh is held apart from any other refresh of the same token by a transaction lock. Xero rotates the
    refresh token every time, and the new one is sealed over the old;
  - each opening is recorded with reason `ledger`;
  - a refresh Xero refuses shreds the token and marks the connection failed;
  - billing never sees a token.
- **Connecting:**
  - billing keeps the sign-in's state, by hash, for ten minutes, finished once and only by the member of staff who
    began it;
  - a new connection replaces the old one, which is revoked at Xero (`billing.ledger_connections`, one live);
  - disconnecting revokes and shreds the token.
- **Settings › Xero in the console:** shows whether Silo's app is configured, the connected organisation, who
  connected it, when Xero last answered, and how payments are noticed. It connects through Xero's sign-in and
  disconnects after a confirmation.
- **Tested:**
  - against the Xero stand-in: the flow's one use, the sealed token, refresh and rotation, the rate limit's wait,
    refusal, replacement, disconnection, and only the accounting API being reachable;
  - in a browser: finance connects, then disconnects.

**As built, invoices (ENG-714, part 2):**

- **Which ledger:** where Xero is connected, raising a contract invoice drafts it there. Otherwise it goes through
  Stripe Invoicing as before.
- **The draft in Xero:**
  - a sales invoice to the customer's contact, found by name or created, with its accounts email kept on the contract
    (`ledger_contact_id`, `billing_email`);
  - each line coded to `LEDGER_SALES_ACCOUNT_CODE` with `LEDGER_TAX_TYPE` (20% VAT), amounts before VAT;
  - the PO as its reference, due after the contract's payment terms, and the pilot credit as a line where it applies;
  - a retry with the same request key is the same invoice, through Xero's idempotency key.
- **The mirror in Silo:** the invoice is stored as `draft` with its Xero id and number (`ledger_invoice_id`,
  `ledger_number`). Each invoice now comes from exactly one source: Stripe, the ledger, or recorded by hand.
- **Sending:** staff send a draft from the console. Xero approves it and emails it to the contact, with its own
  template and Silo's bank details. Only then is it `open`, `invoice_raised` recorded, and the invoice shown to the
  customer: their billing page never lists drafts.
- **In the console:** each active contract has Raise invoice, its lines prefilled from the contract and editable. The
  organisation's Invoices list shows number, period, amount, paid so far, due date, PO and state, with Send on drafts.
- **Tested:**
  - against the Xero stand-in: the contact, lines, VAT, reference and due date; the retry; the draft hidden from the
    customer; sending (approved and emailed once); the next invoice reusing the contact; only staff;
  - in a browser: raise and send.

**As built, payments (ENG-714, part 3):**

- **The webhook:** Xero's webhook comes to the gateway at `/api/v1/hooks/ledger`, which forwards the raw body and its
  `x-xero-signature` to billing, as Stripe's does.
  - Billing checks the base64 HMAC-SHA256 against `LEDGER_WEBHOOK_KEY`. A bad signature is refused with 401, as Xero's
    intent-to-receive check expects.
  - A good one is acknowledged at once, and the invoices it names (this Xero organisation's only) are read back
    afterwards.
  - Registering the webhook URL and key in Silo's Xero app is part of D-48.
- **The poll:** every `LEDGER_POLL_SECONDS` (15 minutes), every Xero invoice sent and not yet settled is read back.
  Staff can also run it from Settings › Xero with Check for payments now.
- **Reading back:**
  - paid and credited amounts are kept (`amount_paid`, `amount_credited`), and a part-payment shows as Part paid;
  - paid in full, the invoice becomes `paid`, `invoice_paid` is recorded, and a past-due status is lifted once nothing
    else is overdue;
  - voided in Xero, it becomes `void`.
- **Credit notes:** staff raise one against a sent invoice from the console (an amount before VAT, and why). It is
  raised and allocated in Xero, `invoice_credited` is recorded, and the invoice is read back. An amendment that reduces
  an invoice already sent is credited this way; nothing raises one automatically.
- **Tested:**
  - against the Xero stand-in: a part-payment read back by Check for payments now, and a second check changing nothing;
    the rest arriving by a signed webhook and read back at once, with a forged signature refused and another
    organisation's events ignored; a credit note with its VAT, refused on a draft; and paying the rest of an overdue
    invoice lifting past-due;
  - in a browser: part-paid, then credited.

### 2.4 A purchase order becomes an invoice (BL4)

1. **Upload:** staff upload the customer's PO (PDF or image) against a contract in the console. It is kept as a
   document, readable by staff with the contract.
2. **Read:** Silo reads it, with the document extraction it already has: the PO number, the amount and currency, the
   buyer and their accounts contact and email, the billing address, and the period it covers. Staff see each field
   beside the document, and correct any.
3. **Check:** each field is checked against the contract.
   - The amount must match what the contract says is due for the period.
   - The currency, and the period within the term, must match too.
   - A mismatch is shown, and creating the invoice needs a reason.
4. **Draft:** Silo creates the contact and a draft invoice in Xero, and mirrors it.
5. **Send:** Tommy reviews it and chooses **Send** in the console. Xero emails it to the accounts contact, and it is
   marked sent.
6. **Track:** the console lists every contract invoice:
   - draft, sent, part-paid, paid or overdue, with the PO, amount and due date;
   - when each was sent and paid;
   - overdue ones first, with a reminder to send from Xero.

**As built (ENG-746):**

- **Upload:** staff upload a PDF, PNG, JPEG or text file, at most 10 MB, against a contract (Upload PO on each active
  contract). It is kept in `billing.purchase_orders` with its SHA-256, readable by staff alone. Billing takes bodies
  up to 16 MiB for this (`HTTP_MAX_BODY_BYTES`, operations doc).
- **Read:**
  - inside the cell, with the document text reading Silo already has (`utils/documentText.util.ts`: a PDF's text
    layer, OCR for a scan or an image). No model reads it, and nothing is charged to the customer;
  - the fields are picked out of the text by their usual labels (`purchaseOrderReading.service.ts`): PO number,
    amount, currency, buyer, accounts email, billing address, period. Nothing is guessed: a field the text does not
    give stays empty;
  - the fields as read are kept beside the fields as staff confirm them.
- **Review:** the document's text (an image shown too, a PDF opened from the console) sits beside the fields. Staff
  correct any, and the check follows what is saved.
- **Check against the contract:**
  - **amount:** the contract's platform fee for the period's months plus each seat at its rate, before VAT or with it;
  - **currency:** pounds;
  - **period:** within the term;
  - **PO number and accounts email:** present.

  Each mismatch is said in words.
- **Invoice:** the contract's lines for the period, the PO number as the reference, sent to the accounts email, and
  drafted in Xero where it is connected (as in BL3). A mismatch needs a reason, kept with the PO. Invoicing again
  returns the same invoice, and an invoiced PO's fields no longer change.
- **Track:** the console's Invoices page lists every contract invoice across organisations:
  - overdue first (with a reminder to chase from Xero), then drafts to send, then those sent;
  - each with its PO, amount, what is paid, the due date, and when it was sent and paid.
- **Tested:**
  - the reader on its own: a usual layout, other layouts, nothing guessed, UK dates;
  - end to end, against the Xero stand-in:
    - a PDF read natively and matching, invoiced with the right reference, email and lines, invoicing again
      returning the same invoice;
    - a mismatch named field by field, a correction re-checked, invoicing refused without a reason and then made
      with one;
    - a format refused;
    - the staff list, overdue first;
  - in a browser: upload, review, invoice, and the Invoices page.

### 2.5 Contract deployments (BL5)

Every contract deployment starts in the console, from an activated contract. Choosing the deployment creates a
deployment record:

| Kind | What Silo does |
|---|---|
| Shared cloud | Places the organisation on a shared commercial cell with room, applies the contract's entitlements, and issues the link at once. |
| Dedicated cloud | A checklist: cell set up, installation checks passed (operations doc), hostname and certificate, organisation created on the cell. Then the link. |
| VPC-linked | Shared or dedicated as above, plus the customer's private ranges added as a private link, and the link tested. |
| On site | A checklist: the customer's operators' installation, the installation checks, the organisation created on their install. Then the link. |

- **The link:** a one-time link for the customer's first administrator (D-49). It is valid for 14 days and can be
  issued again. Opening it, they name the organisation, set up their sign-in (password with MFA, or SSO where the
  contract has it), and land in their Silo as its first Admin.
- **The console** shows each deployment's kind, its steps, who did each and when, whether the link was sent and used,
  and copies the link to send.
- **Audit:** each step, issue and use is audited.
- **Self-serve** never creates a deployment: it is the shared cloud only, through sign-up.

**As built (ENG-747):**

- **A contract organisation:** New organisation in the console, optionally prefilled from an enquiry. Auth makes it
  on this cell with no members, on the Enterprise plan; Silo staff ask before access where the cell is not shared. Its
  contract is then quoted, approved and activated as before.
- **Deploying:** Deploy on an active contract starts a deployment (`platform.deployments`) of one kind:
  - **Shared cloud:** only on a shared commercial cell, and ready at once. Its steps (placed on this cell, entitlements
    applied) are done by Silo.
  - **Dedicated cloud:** cell set up, installation checks passed, hostname and certificate in place, then the
    organisation made on the cell (by Silo).
  - **VPC-linked:** placed on the cell (by Silo), the customer's ranges added as a private link, and the link tested.
  - **On site:** their operators installed Silo, its installation checks passed, then the organisation made on their
    install (by Silo).

  Staff tick each remaining step and are named against it. The deployment is ready once every step is done.
- **The link (D-49 a):**
  - **Issuing:** auth issues a one-time token (`silo_clm_`, only its hash kept in `iam.organisation_claims`), valid 14
    days. A new link revokes the last, and none is issued once the organisation has members. The URL is the
    customer's own Silo, `/claim/#token=…`. The console shows it once to copy; Silo does not email it.
- **Opening it:** the customer's first administrator sees the organisation they are setting up, names it, and gives
  their name, work email and a password. They are then signed in as its founding super admin, and SSO and two-step
  sign-in are set up in Settings afterwards. The token is taken out of the address, and the link works once.
- **The console:** shows each deployment's kind, steps (who and when), whether the link was issued and by whom, until
  when, and whether it was used (Its administrator has signed in).
- **Audit:** `deployment_started`, `deployment_step_done` and `organisation_claim_issued` are recorded in the
  organisation's log, naming the member of staff; `organisation_claimed` is recorded when the link is used.
- **Tested:**
  - through the staff API:
    - an organisation made with no members, and its short name refused when taken;
    - a dedicated deployment refused to sales, walked through its checklist by finance, and its link refused until
      ready;
    - the link issued, then replaced, the old one refused;
    - the link used once, making the first super admin and renaming the organisation, with a second use refused;
    - no link once claimed, and every step audited;
    - a shared deployment ready at once;
  - in a browser:
    - the console making the organisation, deploying it on the shared cloud and issuing the link to copy;
    - the customer's Silo setting it up from the link, then refusing the used link.

## 3. Stages

| Stage | What | Done when |
|---|---|---|
| BL1 (ENG-744) | Self-serve plans: Starter, Professional, Business, yearly on Stripe plus VAT, fixed allowances and top-ups, shared cloud only | each plan is bought through the Stripe stand-in, writes its entitlement, and is shown the same on sign-up and Settings (the website shows no prices) |
| BL2 (ENG-745) | The staff console: sign-in, shell, organisations, enquiries, contracts | staff sign in through the identity provider and run a contract from quote to activation in a browser |
| BL3 (ENG-714) | Contract invoices through Xero | an invoice raised in the console appears in the Xero stand-in with its lines, VAT and PO; a payment recorded there settles it in Silo |
| BL4 (ENG-746) | PO upload to invoice: read, check, draft, send, track | a PO uploaded is read, checked against its contract, drafted in Xero, sent from the console and tracked to paid |
| BL5 (ENG-747) | Contract deployments and the customer's link | a shared-cloud deployment issues a link that makes the customer's first Admin; a dedicated one is walked through its checklist to its link |

## 4. Decisions, 25 December 2026

Tommy: "agree with all your recommendations" (`decisionsNeeded.md`, D-46 to D-50).
- **D-46, what each plan includes:** the allowances in 2.1, as proposed. As built.
- **D-47, changing plan or seats mid-year: (a).** Upgrades and added seats at once, pro rata for the rest of the year;
  downgrades and fewer seats at renewal. As built.
- **D-48, connecting Xero:** the defaults confirmed, account 200 and tax type OUTPUT2. Registering the app is his to do,
  below.
- **D-49, the customer's link: (a),** a one-time link for the first Admin, valid 14 days. As built.
- **D-50, the staff identity provider: (a), Google Workspace for silohq.io** (its mail is on Google), with security
  keys. Built the same day (ENG-750), as 2.2 says.
- **A PO is reviewed before its invoice is made:** kept as built, since a misread amount would otherwise go straight to
  a customer.
- **D-59, storage bought upfront across every store: (a)** (the second set of answers, 25 December 2026). A contract
  commits all the storage Silo holds for it, every store, for its term; a self-serve plan carries its fixed allowance
  (D-46), with more bought upfront. The monthly charge for Siloes in arrears (provider cost plus 10%) is retired: each
  month's lines are recorded, as the provider's cost behind each Silo, and marked not billed (paid upfront), and the
  meters are a check against what was bought. Built the same day (ENG-671): the allowance covers every store, metering
  warns at 80% and 100% of everything held, Billing's Storage section shows it by store, and the Siloes usage page
  shows no money. Spec 74.1, 74.2 and 74.5 are amended in `docs/siloSpecAmendments.doc.md`.

### What Tommy does

**Register Silo's Xero app (D-48)**, at developer.xero.com under Silo Technologies' Xero login:
- a web app whose redirect URI is the staff host's `/settings/xero/callback/`; its client ID and secret become
  `LEDGER_CLIENT_ID` and `LEDGER_CLIENT_SECRET`;
- its webhook, the cell's `/api/v1/hooks/ledger`, for invoices; the key Xero gives becomes `LEDGER_WEBHOOK_KEY`;
- if Silo Technologies' chart of accounts differs, `LEDGER_SALES_ACCOUNT_CODE` and `LEDGER_TAX_TYPE`;
- then connect it from the console's Xero page.

**Set Google Workspace up for staff sign-in (D-50):**
1. **The OAuth client.** In the cell's Google Cloud project, APIs and Services: the consent screen *Internal* (silohq.io
   only); then a client ID of type *Web application* whose authorised redirect URI is the staff host's `/sso/callback`.
   Set `ADMIN_PORTAL_IDP_ISSUER=https://accounts.google.com`, `ADMIN_PORTAL_IDP_CLIENT_ID`, and the secret as
   `ADMIN_PORTAL_IDP_CLIENT_SECRET`, generated straight into Secret Manager.
2. **The directory.** Enable the Cloud Identity API in the same project. In the Google Workspace Admin console, Account
   › Admin roles › *Groups Reader* › Admins: assign the cell's service account.
3. **The groups.** Make a group for each kind of staff work, and map them in `ADMIN_PORTAL_GROUP_CAPABILITIES`. For
   example:

   | Group | Capabilities |
   |---|---|
   | staff-admins@silohq.io | staff.manage, staff.review |
   | finance@silohq.io | contracts.manage, payments.record |
   | sales@silohq.io | contracts.quote |
   | support@silohq.io | support.tickets, access.request |
   | approvers@silohq.io | access.approve |
   | operations@silohq.io | operations.view, operations.run |

4. **Security keys at Google.** Security › Authentication › 2-Step Verification: enforced for staff, with *Only
   security key* allowed.
5. **The portal's settings:** `ADMIN_PORTAL_KEY_CHECK=portal`, `ADMIN_PORTAL_GROUPS_FROM=directory` and
   `ADMIN_PORTAL_DEVICE_CLAIMS={"hd":"silohq.io","email_verified":true}`.
6. **The first sign-in.**
   - Sign in at the staff host. The portal refuses you and shows your identity at Google.
   - In the admin portal's pod, run `node src/scripts/staffKeys.script.ts first <that identity> "Tommy Rowe" <bpss|sc|dv> uk`.
     It prints your enrolment code.
   - Sign in again, enter the code and register your key. Then add a spare under Security keys.
7. **Everyone else.** Chris and Nick each sign in once and send you the identity they are shown. Add them on Staff, then
   issue each their enrolment code.

The work went ahead on the recommendations, each kept as configuration, so a changed answer is a small change.
