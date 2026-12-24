# Decisions needed

Choices that are Tommy's to make. Each lists the options, what I recommend, and what the code does until he decides.
They are listed in the order they were raised within each part. Answered ones move to the design doc they belong to, and their entry
here is removed.

## Open

Developer Mode's admin controls (DM4, ENG-725). The controls are built as docs/siloDeveloperMode.doc.md 2.6 says. These are
the choices that design leaves open; each is built the way I recommend until Tommy says otherwise.

**D-28 Plan ceilings on requests per minute.** Self-serve plans should cap what an admin may set; billing (ENG-714) comes
after Developer Mode.
- (a) Each plan carries its ceilings in billing's entitlement, set when billing is built. *Recommended.*
- (b) One ceiling for every plan.
- Until then: the cell's own limits (`GATEWAY_REQUESTS_PER_SESSION`, `GATEWAY_REQUESTS_PER_ORGANISATION`) are the ceiling
  for every organisation, which is what the design says for contractual customers.

**D-29 What a credit budget counts.** Silo meters two pools: tokens, and simulations.
- (a) Tokens only.
- (b) Tokens and simulations, each with its own budget. *Recommended:* otherwise a script can run simulations without
  limit.
- Until then: (a), tokens only. Adding simulations later is a second column and the same check.

**D-30 Who is told when a budget reaches 80% or 100%.**
- (a) People holding `developer.manage`, in the product and by email, as the design says.
- (b) Those people and the credential's owner. *Recommended:* the owner is the one who can slow down. They are told
  anyway when they are refused, in the refusal.
- Until then: (a), as designed.

**D-31 Whether code may change the controls.**
- (a) Only in a browser: a credential could otherwise raise its own limits, add its own address, or widen what
  credentials may be given. This is the rule for making credentials (2.4). *Recommended.*
- (b) A credential with `admin:write` may change them.
- Until then: (a). Code may read them (`GET /api/v1/developer/policy`), so a tool can say why it was refused.

**D-32 What happens to existing credentials and sign-ins when a control is tightened.**
- (a) It applies at once and can be undone: scopes outside the new policy stop working on the next request; a credential
  past the new longest lifetime, or overdue for rotation, is refused until it is rotated or replaced; self-registered
  tools are refused while they are turned off. Loosening the control brings them back. *Recommended.*
- (b) Everything that no longer fits is revoked.
- (c) Only new credentials and sign-ins are held to it.
- Until then: (a).

**D-33 What "the organisation" and "per person" count in requests per minute and budgets.**
- (a) Only Developer Mode's traffic: credentials and signed-in tools. A person's own use in the browser is held only by
  the cell's limits, as today. *Recommended:* an admin setting Developer Mode limits cannot slow people working in Silo.
- (b) All traffic, including people in the browser.
- Until then: (a).

**D-34 Background work asked for from code, past the 15-minute access session.** Found while building DM4. A job (Ask,
connector work, scans) runs in the session it was asked in and stops when that session ends. A developer access session
lasts at most 15 minutes, so work asked for from code gets at most that, and less if asked late in the session.
- (a) Work asked for from code runs while its credential or sign-in is live: revoking it, or suspending the person, still
  stops it, and each permission is checked again as the work goes, on the person's authority as the sessionless path does.
  *Recommended.*
- (b) Keep today's behaviour and document it: exchange again just before long work.
- (c) Extend the access session while it has work running.
- Until then: (b), unchanged. In Jira as ENG-732.

Developer Mode's usage and request history (DM5, ENG-726), built as docs/siloDeveloperMode.doc.md 2.7 says.

**D-35 How an MCP tool call counts against the requests per minute and in flight.** A tool such as describe_model calls
several of Silo's routes; the request history keeps each one, as a REST call would be kept.
- (a) Each route a tool calls counts as one request, as the history shows it. An agent's describe_model uses three of a
  credential's requests a minute. *Recommended:* the limits mean the same load whether it comes from REST or MCP, and
  what an admin sees in the history adds up to what was limited.
- (b) Each tool call counts as one request, however many routes it calls.
- Until then: (a).

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.
