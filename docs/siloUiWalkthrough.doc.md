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
