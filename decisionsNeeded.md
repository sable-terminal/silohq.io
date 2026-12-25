# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Developer Mode's dashboard (DM9, ENG-730), built as docs/siloDeveloperMode.doc.md 2.11 says, except where it sits.

**D-45 Where the Developer area sits.** 2.11 says "a Developer area in the workspace". The sidebar is spec 33.3's
fixed set of areas, in a fixed order the navigation tests hold, so a new area there changes the spec.
- (a) A Developer area in the sidebar, shown only to holders of `developer.use`, in Manage Silo after Files. Its tabs
  would be Getting started, Credentials and tools, Usage, Webhooks, API explorer and Code examples. *Recommended:* a
  developer finds everything in one place, as 2.11 means, and people without the role never see it.
- (b) Keep it in Account, beside the person's own things: Account › Developer (getting started, credentials,
  applications, signed-in tools, SDKs, CLI and reference), Developer usage, API explorer and Code examples, with
  Webhooks one link away in Connect.
- Until then: (b), which is how DM9 is being built. The pages link to one another, so moving them to (a) would change
  only the navigation.

Billing and contract deployments (epic ENG-743, docs/siloBilling.doc.md), asked for on 25 December 2026.

**D-46 What each self-serve plan includes.** Tommy set the plans and prices; the allowances are proposed, carrying
D301's unit costs forward so its margins hold. Per user a month unless said:

| | Starter £100 | Professional £200 | Business £350 |
|---|---|---|---|
| Tokens a person | 1,000 | 2,500 | 5,000 |
| Simulations a person | 5 | 15 | 30 |
| Connected systems (organisation) | 5 | 20 | 50 |
| Data Silo storage (organisation) | 50 GB | 200 GB | 500 GB |
| Data Silo compute a month (organisation) | 10 hours | 40 hours | 120 hours |
| Ask turns and background jobs at once, a person | 2 | 4 | 8 |
| Support | standard | standard | priority |

- *Recommended:* these figures. Top-ups as now; SSO, SCIM, custom roles and the connector builders stay contract-only.
- Until then: built with these, kept in one table in code.

**D-47 Changing plan or seats mid-year.** (a) Upgrades and added seats at once, charged pro rata for the rest of the
year; downgrades and fewer seats at renewal. *Recommended:* the customer never loses what they paid for mid-year, and
Silo is never owed a refund. (b) Every change at once, both ways, with credit for downgrades.
- Until then: (a).

**D-48 Connecting Xero (Tommy's to do).** Register Silo's app at developer.xero.com under Silo Technologies' Xero login,
then connect it from the console. It asks for `accounting.transactions`, `accounting.contacts` and `offline_access`.
- **The app:** a web app whose redirect URI is the staff host's `/settings/xero/callback/`. Its client ID and secret
  become `LEDGER_CLIENT_ID` and `LEDGER_CLIENT_SECRET`.
- **Its webhook:** the cell's `/api/v1/hooks/ledger`, for invoices. The key Xero gives becomes `LEDGER_WEBHOOK_KEY`.
  Without it the 15-minute poll alone notices payments.
- **The sales account and VAT:** each line is coded to account 200 with tax type OUTPUT2 (UK VAT at 20%). If Silo
  Technologies' chart differs, set `LEDGER_SALES_ACCOUNT_CODE` and `LEDGER_TAX_TYPE`.
- **Built and tested (ENG-714):** connecting, drafting and sending invoices, part-payments, credit notes, and lifting
  past-due, against a stand-in of Xero's API. Until the app is registered, contract invoices go through Stripe or are
  recorded by hand.

**D-49 The customer's link for a contract deployment.** (a) A one-time link for the customer's first Admin, valid 14
days, which can be issued again; opening it they name the organisation and set up their sign-in (password with MFA, or
SSO where the contract has it). *Recommended.* (b) Staff create the first Admin themselves and send an ordinary
invitation.
- Until then: (a).

**D-50 The staff identity provider (Tommy's to choose).** The admin portal signs staff in only through one OIDC
provider, requiring a hardware security key by default. (a) Google Workspace for silohq.io, with security keys
enforced for staff. *Recommended if silohq.io mail is on Google Workspace.* (b) Microsoft Entra ID. (c) Another OIDC
provider.
- Until then: a stand-in provider in tests and on the local Silo.

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.

Answered on 24 December 2026: D-28 to D-44, Developer Mode's, all as recommended except D-29 and D-30 (b, each) and D-44 (b
for launch), with requirements Tommy added. They are recorded in section 6 of docs/siloDeveloperMode.doc.md, and the work is
in ENG-732 and ENG-734 to ENG-741.
