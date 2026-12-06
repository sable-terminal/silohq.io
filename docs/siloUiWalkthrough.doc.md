# Silo UI walkthrough: an admin setting up

Started 2026-12-01. Tommy asked for every page and feature to be used from the UI, as a
semi-technical admin setting Silo up with the support docs (Help) to hand: where they get stuck,
make it simpler; where something does not work, fix it; where it is not strong enough for defence,
strengthen it; where styling or flow is unfinished, repair it; every error easy to understand.

## How it was run

- A Silo of my own on this machine (`npm run try`, port 4100), separate from Tommy's (port 4000).
- A fresh Enterprise organisation of my own: Northwind Defence (`northwind`), 50 seats, signed in
  as its super admin, Alex Morgan, IT administrator. Its account file is in my scratchpad, not
  `tests/tryAccounts.local.json`, which I did not read (`SILO_TRY_ACCOUNTS_FILE`, added for this).
- A real Chrome driven page by page, as a person clicks: every control tried, every message read.
- The local Silo now also runs the audit log (with the outbox relay), lineage, undo, live object
  state, discovery, the AI FDE, exit exports, rendering and the expression evaluator, so their pages
  are used rather than saying they could not load. Still not here: billing, cell migrations and
  warehouses (they need a payment provider, a second cell and BigQuery).

## Before the walkthrough: one account for everyone, or each person their own (D376)

Finished first, as asked: a super admin chooses on a connection's Access tab whether it is read
through one shared sign-in (a parts database) or each person's own (their mailbox). Changing it ends
every sign-in held. The credentials tab becomes "Your own sign-in". Tested in the server suite and
the browser.

## Across the whole app

- **Errors when something typed is refused.** Every form showed "The request does not match its
  contract" with a reference number, and Zod's own wording ("Too small: expected string to have
  >=1 characters") beside fields. Now the server says each rule in plain words ("is required",
  "must be an email address, such as name@example.com", "may have at most 3 characters"), keeping a
  schema's own message where it has one, and the web says which field and what to change
  ("Domain must be a domain name."). The reference number shows only where support would need it.
  Tested: `tests/contracts/plainIssues.test.ts`.
- **The New button** in the header was named "Create" to screen readers while showing "New".

## What I did, area by area

### Home

- Found: the four setup steps all look equally urgent, with nothing marking the next one; "Derive
  the ontology" is offered before anything is connected; the Ask button covers the last Quick
  access tile. (Fixed in the Home pass below.)

### Settings

Walked every page as Alex, in order, doing each thing on it.

- **Name and logo.** Logo upload works and says so. "Address" was unclear: it is now "Sign-in
  name", with what it is for and that support changes it. The button says "Replace the logo" once
  one is set.
- **Calendar.** Works. The message now says what uses the calendar.
- **Domains.** Typing `https://northwind.example/` was refused with the contract message. Now it
  takes a web address, an email address or the domain, and shows any refusal beside the field.
  "Check its record" was hidden in a menu: it is a button on each waiting domain, with what to do
  at the DNS provider and how long DNS takes. Messages say which domain and what next.
- **Terminology.** With no object types, "New word" opened a dialog with an empty list and no way
  forward. It now says there are none yet and links to turning a connected system into object
  types.
- **Members and invitations.**
  - An invitation, once sent, appeared nowhere: no list, no way to resend or withdraw. An open
    invitation is a way into the organisation, so this mattered for defence. Built: an
    "Invitations waiting" list (to whom, as what, where, sent by, link valid until or expired),
    "Send again" (a new link; the old one stops working) and "Withdraw" (the link stops working
    at once). A scope admin sees the ones they sent; a super admin sees all. Each is an audit event
    (`invitation_revoked`, `invitation_resent`). An expired invitation no longer blocks inviting
    the same address again. Tested in `policy.test.ts`.
  - The table had no roles: it now has a Roles column (the members list returns each person's
    current roles).
  - Your own row offered Suspend (the server refused it, but it should not be offered); it now
    shows "You" and no actions.
  - Choosing a role now says what it lets the person do, for each built-in role.
- **Seats.** 49 identical "No one / Unassigned" rows buried the one that mattered. Free seats are
  now counted ("49 seats free to assign"), and listed only on request.
- **Roles.** The role builder listed 133 raw codes (`action.define`) with spec references ("(48.3)",
  "Part VII"). Now each permission is shown by what it allows, without spec references, with its
  code underneath; areas have plain names ("Changes to connected systems", "Markings and
  clearances"); there is a filter, and "Start from" copies an existing role to adjust. View buttons
  have distinct names for screen readers. A system role shows only what it holds.
- **Scopes.** A fresh organisation has no kinds of scope, so "Of type" was empty, and the place to
  add one was below the form that needed it. Now a fresh organisation is offered "Add Department,
  Site, Team, Programme" in one press, and the type field says to add a kind first. The scope
  drawer explains that being in a scope places someone, and where to give them a role there.
- **Sign-in and single sign-on (was "Single sign-on").** There was no way to require a second
  factor or single sign-on, or to shorten sessions, though the organisation record had all three
  and the Help guide promised "require it". Built "Sign-in rules":
  - Everyone must use a second factor (people without one set one up at their next sign-in).
  - Everyone must sign in through your identity provider.
  - Sign out after idle for N minutes, and after N hours however active (only ever shorter than
    the cell's).
  - Guards so an admin cannot lock the organisation out: a second factor only once they have one
    themselves; single sign-on only with a provider turned on and after they have signed in
    through it once. A change made meanwhile is not overwritten. Each change is an audit event
    (`sign_in_rules_changed`). Tested in `signInRules.test.ts`.
- **Markings and clearances.** Made OFFICIAL-SENSITIVE and SECRET classifications and a HAWK
  compartment, and cleared Alex for SECRET and HAWK. Works. Added "Add the UK classifications"
  (OFFICIAL-SENSITIVE, SECRET, TOP SECRET, ranked) for a fresh organisation, a hint on what rank
  means, and messages that say who was cleared for what and what to do next.
  - **Decided 6 Dec:** a super admin switch, "A second person approves each clearance" (off by
    default). With it on, a clearance clears nothing until someone else approves it; see below.
- **Declassifiers.** Works, and the server refuses self-approval. The page offered "Approve" to
  the person who made the grant; it now says "Someone else approves it" instead.
- **Change policy and freezes.** On a shared Silo none of it applies, yet the page offered change
  windows and a primary "Freeze changes" button. It now explains why, and how to get a dedicated
  Silo, instead of forms that would do nothing.
- **Approval routing, Sharing, Ask and the web, Siloes, Inference, Discovery, Organisation
  export, Field policies, Purposes, Silo staff access.** Read and tried; clear as they are.
  Field policies and Purposes need object types first, and say so.
- **Billing, Contracts, Move your organisation.** Their services are not in a local Silo (billing
  needs a payment provider). Cell migration now runs locally, so Move and residency load.
- **Pages with a setup screen** hid everything else while nothing was set up, including the new
  Sign-in rules (which need no identity provider), the UK classifications offer and the starter
  scope kinds. A section can now be marked to stay (`Section keep`), and those three are.

### Home, again

- The next setup step is now marked "Next" and is the only primary button; the others are
  secondary. "Model your ontology" says to connect a system first until one is live, instead of
  offering a button that leads nowhere. The last Quick access row is kept clear of the Ask button.

### Connect: connecting a real system from its documentation

As Alex, I connected UK Police data (data.police.uk, a public API that needs no sign-in, so no one's
account was touched) from its documentation, following each marked next step.

- **Half the documentation was never read.** "Reading every one" of 24 linked pages read 6: the
  site refused the rest with "slow down" (429) because Silo fetched six at once, and Silo treated
  each refusal as unreadable. The connector was written from what was left: 3 kinds of record.
  Now Silo fetches three at a time, waits and asks again when a site says to slow down (its
  Retry-After, or a growing pause), tries refused pages again one by one at the end, and says
  how many it still could not read. The same documentation now gives 14 kinds of record (forces,
  senior officers, neighbourhoods, crimes, outcomes, stop and searches).
- **Long work was cut off at 30 seconds.** Every service's listener stops a request at 30
  seconds unless its route declares longer; a read may run for a minute, and eleven routes are
  called with longer waits than their listener allowed: reading an object, schema inference (so
  the builder's automatic correction never ran), model calls, document extraction, exports,
  renders, file conversion, live subscriptions, agent and catalogue installs. Each now declares
  the bound its callers wait.
- **Rate limits gave up within a second.** A source that said to slow down without saying for
  how long was retried after 0.2 and 0.4 seconds, then the read failed. Now it waits a second,
  doubling, for up to six tries within the read's deadline.
- **Connectors asked for values a person cannot know.** The model made "force" and
  "neighbourhood" connection parameters, so most objects failed with "It failed
  (connection.parameter missing)". The builder is now told to read such objects for each record
  of the object that lists them, and to leave out (and say so) endpoints that need a value no
  record gives. The message for a missing value now says what it is and where to give it, and no
  failure is ever shown as a bare code.
- **Test results spoke to developers.** "Correct the connector in the connector builder" (now a
  developer tool) and "remove the guessed rate limit" became steps a person can take: run the
  tests again, or press Read it again so Silo corrects the connector. The test run has a "Run the
  tests again" button where its advice is. Objects show by name ("Police Force"), not key
  (`force`), in test results and the read step.
- **Empty catalogue** said "No connector matches" with nothing searched; it now says there are no
  ready-made connectors here yet, and offers the documentation route.
- **Reading a busy public API, round two.** Even with fewer pages at once, some requests were held
  for exactly 30 seconds, one in every few, and a held request was never asked again. Now:
  - a read waits 12 seconds on one request (unless the connector says otherwise), then asks again
    (reads change nothing, so asking again is safe);
  - every connection keeps to six requests in flight unless its connector states a limit;
  - when a system says to slow down, or holds a request until it times out, the whole connection
    halves its rate for a minute and eases back after, instead of only retrying that request;
  - objects a busy system would not give are tried again once, slower; if still refused they are
    kept (marked "not read yet") rather than deleted from the connector or sent to be rewritten.
  - A correction round kept objects but lost their names (`senior_officers`); names now carry
    over.
  - The read step says when it started and that it can take several minutes, and that the person
    can leave the page.
  - Objects that gave no records are named, not proposed as object types by default, and the
    person told why; the object-type proposals use the objects' names, and "Told apart by" is a
    choice of the object's fields instead of typing field names.
  - Tested: `restChains.test.ts` reads a system that refuses more than four requests a second.

### Explorer, and seeing nothing as a super admin

Switched to the built-in demo organisation (`acme`, with a CRM and an ERP) for data-heavy areas,
as its super admin.

- **"No object types yet", beside an ontology with five.** A person sees a type only with access
  to every connection it reads (need-to-know, right for defence), but nothing said so: Explorer,
  Search and Analysis said there were no types, Home said to model the ontology, Ask said there was
  nothing to ask about. Each now says the organisation has object types from systems the person
  has no access to yet, and how to get it (the connection's Access tab), without naming them.
  Granting the Super admin role read access on each connection's Access tab then showed all five.
- **Where a value comes from** read "orders · connector 1.0.0" (the object's key and connector
  version). It now names the system and what in it ("crm, its orders"), the version on hover.
- **Search found nothing anywhere.** Search asked each system to filter by title, and none of
  these could, so it searched no system at all, even for 12 suppliers. Now a system that cannot
  filter by title has its titles read (up to 2,000 records) and matched in Silo, and the page says
  which were searched that way. Tested in `search.test.ts`.

### Account and the second factor

- **Adding an authenticator app showed only a 32-character key to type.** It now shows a QR code
  to scan (drawn in the browser, so the key never leaves it), with the key underneath for anyone
  who cannot scan. Library added: `qrcode-generator` (MIT, no dependencies), under your standing
  library approval.
- Then, as Alex: added an authenticator, required a second factor for everyone, set 15 minutes
  idle and 8 hours at most, signed out and in: Silo asked for the code ("Confirm it is you") and
  let me in. The whole flow works and says what it did at each step.
- Profile, Notifications and devices, Allowance and Organisations read clearly.

### Clones, Studio, Scenarios, Governance, Files, Siloes

- **Estate map** now loads locally (see the local Silo below). It leaked a spec reference
  ("object counts are not taken (open decision 32.8)") and said "1 systems feeding"; both fixed.
- **Every refusal shown to a person** is now stripped of spec and decision references ("(spec
  56.4)", "(D375)"); 15 server messages carried them. Logs keep them for engineers.
- **Studio:** made an app from the "metrics, a chart and an exceptions table" template over
  Suppliers; the editor opens with live widgets. Found, not changed: the template's chart is a
  single count ("Objects, over 12 objects") with an unexplained "Incomplete: 1 value not counted".
- **Scenarios:** the list of what fails showed "Systems disagree on its name" for five suppliers
  with nothing to tell them apart. Each now shows its systems' own references beside that. Running
  a scenario was refused for a person with no seat, in words like "this membership has no
  simulations allowance"; every allowance refusal now says it plainly and where to act ("Ask an
  administrator to assign you a seat (Settings, Seats), or buy simulations (Settings, Tokens and
  allowances)").
- **Audit log** now fills locally and shows everything done in this walkthrough. Its "On" column
  showed raw kinds (`object_set`); it now reads "Connection: crm", "Scope: Engineering", "Object
  set". The event filter took codes (`mutation_executed`); it now takes words ("connection
  granted").
- **Ask** without a language model said "A system could not be reached… try again shortly", which
  trying again never fixes. It now says Ask is not set up in this Silo and what still works. The
  local Silo now runs Ask with the real engine on the same Vertex model as the builder, when a
  Vertex project is given.
- Files, Siloes (switched off: their pages lead to switching them on), Crons, Approvals, Changes,
  Lineage, Purposes, Staff access, Agents, Discovery, Industrial, Webhooks, OAuth apps and the AI
  FDE pages load cleanly with clear empty states.

### The local Silo itself

- Each local service knew only the services started before it, so calls the other way failed
  (the Estate map, policy's audit records). The local Silo now gives every service a fixed port
  known to all from the start, as a cell does.
- It now also runs the audit log (with the outbox relay), lineage, undo, live state, discovery,
  the AI FDE, exit exports, residency and cell migration, rendering and the expression evaluator.
  Still not local: billing (needs a payment provider) and the warehouse (needs BigQuery).
- `SILO_TRY_ACCOUNTS_FILE` lets a second local Silo use its own accounts file.
- One mistake of mine, corrected: I first passed `CONNECT_TEST_LOG=1`, which writes the services'
  error log to a file called `1`; it was committed by accident and removed in the next commit.

## Connecting UK Police data: where it ended

After all of the above, the same documentation writes a connector for 12 to 14 kinds of record,
reads Crime Categories and Available Data Sets, keeps Forces as "not read yet" when the site asks
Silo to slow down, and says why each other object was left out. It took 18 minutes, nearly all of
it Silo politely waiting on a site that refuses most bursts. Two things remain for this kind of
API, and I fixed the first: a sample read of children-of-parents now stops carrying rows between
chained steps once it has enough (it was fetching every force's every neighbourhood). The second
is the model's: its corrections reached for custom code steps, which failed; the failure is now
explained ("A custom step Silo wrote for it failed…"), but the builder could be told to prefer
plain steps.

## Decided and built (6 Dec 2026)

You said "go ahead on all of these"; these are the choices I made and built.

1. **Clearances: a second person, as a super admin switch** (like D375), off by default.
   Settings › Markings and clearances › Clearances has "A second person approves each clearance".
   With it on, a new clearance is shown as "Waiting for a second person" and clears nothing until
   someone else who may grant clearances approves it. The person who granted it cannot approve it,
   and neither can the person being cleared; the database refuses both too. Clearances already
   held stay in force. Events: `clearance_requested`, `clearance_approved`,
   `clearance_rule_changed`. Tested in `governance.test.ts` and the settings browser test.
   Granting a role access to a connection is not covered by this switch.
2. **Silo staff ask first on dedicated, sovereign and self-managed cells.** An organisation that
   signs up on one of those cells starts with "ask us first"; on a commercial cell it stays
   "begin straight away with an approved reason". Either can be changed afterwards in Settings.
   Tested in `identity.test.ts`.
3. **Admins rename the organisation** in Settings › Name and logo (needs the permission that sets
   the logo); the change is audited as `organisation_renamed` with the old and new names. The
   sign-in name still changes only through support, because saved links use it.

## Not done, and why

- **Billing, contracts and the warehouse** pages could not be exercised locally.
- **Identity providers (OIDC, SAML) and SCIM** were read but not configured end to end: that needs
  a real identity provider.
- **Writes back to a system** (Actions, approvals, receipts, undo) were not exercised: the demo
  systems are read-only here and the UK Police API has no writes.
- **The ontology derive flow** from my own connection was not reached: the public API never
  finished its tests under its rate limits. The demo organisation's ontology was used instead.
- **Phone-width layouts and dark mode** were not walked page by page.
- I did not try deliberately overloading data.police.uk to see its rate-limit headers: hammering
  someone else's API is not acceptable, so the fixes were made from the code and the logs.

## How to see it

Restart your Silo (`npm run try` in `app/web`) to pick up everything; your Silo on port 4000 was
left running throughout and still runs the old code. Commits on `studio-chart-archetypes`:
`bf1c90a` (D376), `6cbae81` and `3392231` (Settings), `3febbb3` (Connect), `2536720` (Explorer,
search, retries, local wiring), and a final one with this report.
