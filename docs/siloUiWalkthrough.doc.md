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
  - **For you to decide:** an admin can clear themselves for SECRET with no second person.
    Declassifiers already need a second approver. A two-person rule for clearances would match
    defence practice, but you preferred lenient defaults for 25.4, so I have not imposed one.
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

### The local Silo itself

- Each local service knew only the services started before it, so calls the other way failed
  (the Estate map, policy's audit records). The local Silo now gives every service a fixed port
  known to all from the start, as a cell does.
