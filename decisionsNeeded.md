# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Raised on 25 December 2026, from the ENG board ("finish everything in the Jira board"). Each is what keeps a Jira item
open; the item is named.

**D-51 Measuring the connector builder's prompt caching (ENG-663).** The caching and its metering are built and pushed.
What is left is measuring the saving, and no connector has been built on either local Silo since (no model calls after
20 December), so measuring needs a real build, which is paid.
- (a) Measure it in ENG-653's first step (D-57): its ten connectors are real builds, so their metered cache reads and
  writes give the saving at no extra cost. ENG-663 closes when that step has run. *Recommended.*
- (b) A build of its own now: one large vendor's connector, about $5 to $10, ceiling $15.
- Until then: ENG-663 stays In Progress.

**D-52 Invariant 9, standing decisions (ENG-648).** The clarification proposed on 19 December, unchanged since. In full:
"People decide. AI proposes; a person confirms; service principals execute and never authorise. A person may decide in
advance: a standing decision, made explicitly by the person who owns what it governs and stating the bounds within
which Silo may act for them, is that person's decision. Silo acts under it without asking each time only while all of
these hold: it rests only on what stands as fact (a link validated within its scope with its meaning established, or
confirmed by a person), never on a proposal; it acts with the owner's authority and needs no permission, input, scope
or write authority the owner's current version does not already have; its checks pass and its results stay within the
bounds; it makes a new version, recorded in the audit with the standing decision it relied on, reversible, and the owner
is told; the standing decision has no default, was made by the current owner, and is withdrawn by them at any time.
Anything else goes to a person. The service principal executes; the standing decision authorises."
- (a) Approve it as written. Stage 10's pipeline releases already meet every condition (checked and hardened on
  19 December). *Recommended.*
- (b) Approve it with changes (say which).
- (c) Keep invariant 9 as it is; pipeline updates then wait for the owner each time.
- Until then: the invariant's wording is unchanged and owner limits are built as the clarification describes.

**D-53 A person's answer about a field name, for systems connected later (ENG-648, from ENG-649).** "approved_by is a
person" now decides the fields the person was shown. Fields with that name in systems connected later are asked about
again.
- (a) Keep asking again for each new system.
- (b) Let the answer stand for fields of that name connected later, as a standing decision under D-52: made by the
  organisation model's owner, listed where they can see and withdraw it, each use recorded. It cuts the confirmations
  toward the target of at most ten. *Recommended, if D-52 (a).*
- Until then: (a).

**D-54 Links whose values partly name no record (ENG-650).** Four true joins were missed because 1% of rows name a
record that does not exist and each such code is different, so fewer than 90% of the field's distinct values are keys.
- (a) Also measure containment over rows, with D408's numbers (90%, 0.9 credibility, at least ten distinct keys), in
  discovery and validation. The values naming no record become findings, never part of the link. Measured: the four
  found, nothing wrong added across the stage 11 group and 46 earlier benchmark companies. *Recommended.*
- (b) Keep distinct values only.
- Until then: (b); the rule is not built.

**D-55 A pipeline run whose join Silo wrote on a link that no longer holds (ENG-662).** Runs and previews now caution.
- (a) Caution only, as built, for every version.
- (b) Where Silo itself released the version on that link (a stage 10 update), refuse the run, tell the owner, and offer
  the previous version: the evidence Silo acted on is gone, so under D-52 it goes back to a person. A version a person
  saved keeps the caution. *Recommended.*
- Until then: (a).

**D-56 The scale milestones (ENG-652).** The costed plan is in docs/siloChaos.doc.md ("The scale milestones, costed").
ENG-658, which the plan said must come first, is done.
- (a) 10 million on this laptop, at no cost, isolated as the 1 million runs were, when the Mac has the disk free (it runs
  near full). The paid milestones wait for deployment.
- (b) 10 million on one rented VM for a day, about $15, ceiling $25. *Recommended:* the Mac's disk is too tight to run
  it safely.
- (c) Wait for the deployed cell for all of them.
- Until then: nothing runs.

**D-57 The cost ceiling for testing connectors Silo writes (ENG-653).** First step, ten systems through "Connect several",
estimated about $28 (range $5 to $103).
- (a) A $100 ceiling for step 1; the runner stops at it. The full 100 is asked again afterwards, with a ceiling from what
  step 1 measured. *Recommended.*
- (b) Another ceiling (say which).
- Until then: nothing paid runs.

**D-58 The Ask layer of the task benchmark (ENG-654).** 472 questions through Ask.
- (a) The default route first, ceiling $30; High effort only if the default misses tasks High might get. *Recommended.*
- (b) Both routes at once, ceiling $75.
- Until then: I build the runner, which costs nothing to write, and it does not run.

**D-59 Upfront storage, across Silo or the Data Silo only (ENG-671).** On 20 December storage became committed upfront for
the Data Silo. Since 25 December self-serve is yearly, and contracts are invoiced from purchase orders.
- (a) Everywhere: a contract commits all the storage Silo holds for it (every store) for its term; self-serve plans carry
  fixed allowances (D-46) with top-ups bought upfront; Siloes' monthly charge in arrears (provider cost plus 10%, spec
  74.1) is retired and the meters become checks against what was bought. *Recommended:* one way of paying, as Tommy
  described it ("customers pay once yearly or multiple years, this is not SaaS subscriptions").
- (b) The Data Silo only; other Siloes' storage stays monthly in arrears.
- Until then: Data Silo storage is left out of billing, and other Siloes' storage is billed as before.

**D-60 The handbook's three proposals (ENG-578, ENG-579, ENG-580),** in docs/handbook/03:
- the pull request review procedure;
- CI;
- the Jira prioritisation scoring table.
- (a) Adopt all three. *Recommended:* CI first, since every push today relies on my running the suites by hand.
- (b) Adopt some (say which).
- Until then: none is adopted.

**Needed from Tommy, not decisions.** Accounts, hardware or spending only he can provide:
- ENG-439: a mailbox, a write-back sandbox and a hosted test cell.
- ENG-560: a test HubSpot account, not Silo's own data.
- ENG-570: a real Thales Luna HSM.
- ENG-572: approval to run a real Google Cloud cell (paid cloud).
- ENG-573: test tenants for Entra, Google, SAML and SCIM.
- ENG-574: real or vendor-supplied plant for OPC UA and MQTT.
- ENG-740: Silo's Apple Developer ID and a Windows code-signing certificate.
- Parked until deployment, as agreed: ENG-576, ENG-577 and ENG-713.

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
