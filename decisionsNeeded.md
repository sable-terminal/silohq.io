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

Developer Mode's webhooks (DM6, ENG-727), built on the Action event delivery that exists, as
docs/siloDeveloperMode.doc.md 2.8 says.

**D-36 Which events webhooks offer first.** The design says the catalogue is "the outbox messages that are safe to
expose". Every event sent carries identifiers, names, outcomes and times, never a record's values.
- (a) Actions only, for now: an Action executed (as today), and a change waiting for approval, approved, rejected,
  expired, failed, and an undo asked for. More follow in this order, each added to the catalogue with its own check of
  who may see it: background jobs finished, findings raised, a connection's health changing, Data Silo loads finished.
  *Recommended:* each of these has a clear read that decides who may see it, which is what keeps the "may see" check
  exact.
- (b) Everything in the outbox that carries no values from the start.
- Until then: (a), with the order above written in the design.

**D-37 What "an event the owner may see" means, checked each time a delivery is sent.**
- (a) The owner could read the change through the API at that moment: they are still an active member (or the service
  account is still live), they hold the permission the API's read needs (mutation.propose), and markings and grants let
  them see the change's object type and every connection it touches. If any fails, the delivery is withheld: nothing
  is sent, the log says why, and it can be sent again once the owner can see it. *Recommended.*
- (b) Only that the owner is still an active member.
- Until then: (a).

**D-38 Who may make a webhook, and whether code may.**
- (a) Anyone with the Developer role makes their own, as do those who could already (action.define). Making one, and
  rotating its secret, stay in the browser, because the secret is shown once, as webhook secrets already are. Code with
  the Actions scope may list, change, pause, resume, test, redeliver and delete them. Those who manage Developer Mode,
  and holders of action.define, see and manage everyone's. *Recommended.*
- (b) Code may make webhooks too, the secret returned once in the answer.
- (c) Only holders of action.define make webhooks, as today.
- Until then: (a). The old route that made Action event subscriptions (now deprecated, replaced by the webhook routes) is
  browser-only too, so code cannot make a secret through it. That took it out of the published API, which the snapshot
  check counts as a breaking change. It was recorded as one, since v1 has no callers outside Silo yet. With (b) it would
  go back.

Developer Mode's SDKs (DM7, ENG-728), built as docs/siloDeveloperMode.doc.md 2.9 says and generated by the cell
(Account, Developer, SDKs; /api/v1/sdks/<language>). TypeScript, Python and Go run the whole shared scenario against a
test cell. Rust is compiled with serde and runs the same scenario, but only through a stand-in transport (D-39).

**D-39 How the Rust SDK's own transport, reqwest, gets tested.** The design says each SDK is compiled with the compute
toolchain image. That image holds serde and serde_json built for wasm32 (for customer functions), but no reqwest and no
crates for this machine, and it fetches nothing at run time.
- (a) A small SDK toolchain image, built like the compute images (crates fetched and pinned by Cargo.lock when the image
  is built, never at run time; mirrored for air-gapped cells): Rust with reqwest, rustls and serde for the host. The
  Rust test then builds the crate as customers will, with its default features, and runs the scenario natively.
  *Recommended:* it tests exactly what customers get, keeps the compute image (which compiles customer code) free of
  crates it does not need, and stays offline at test time.
- (b) Add reqwest and its crates to the compute toolchain image.
- (c) Let the test fetch crates from crates.io when it runs.
- Until then: the crate is compiled with the image's serde for wasm32-wasip1, with every warning an error. The scenario
  runs in Node's WASI with the test lending it HTTP through the SDK's Transport trait, so everything but
  src/transport.rs (about 40 lines over reqwest) is compiled and run. Building the image is about 100 crates and a few
  hundred MB, so it waits for the choice.

**D-40 Whether the Rust SDK's calls block or are async.** reqwest offers both. Python's and Go's SDKs block, as is usual
for each. TypeScript's are async, as fetch is.
- (a) Blocking (reqwest::blocking), with an async client added behind a feature when a customer asks. *Recommended:*
  it needs no runtime choice from the caller and suits scripts, CLIs and pipelines, the first users. reqwest's blocking
  client runs its own small runtime, so it also works inside programs that use tokio elsewhere.
- (b) Async only (tokio), the more common choice for Rust network libraries.
- (c) Both from the start.
- Until then: (a).

**D-41 The names the SDKs are published under.** Publishing waits for you either way (it is outward-facing), but each
name is in the generated files. Today: npm `silo-sdk`, PyPI `silo-sdk` (imported as `silo`), crates.io `silo-sdk`
(imported as `silo`, `publish = false` for now), and the Go module `silohq.io/sdk/silo`, which needs silohq.io to answer
Go's `?go-get=1` with where the code lives.
- (a) Keep these, checking each is free on its registry before publishing. Use a scoped npm name (`@silohq/sdk`) if
  `silo-sdk` is taken. *Recommended.*
- (b) Other names you choose.
- Until then: the names above. Nothing is published.

Developer Mode's CLI (DM8, ENG-729), built as docs/siloDeveloperMode.doc.md 2.10 says.

**D-42 Where the CLI keeps a person's sign-ins.** Each sign-in holds a refresh token that lasts 30 days unused and
replaces itself on every use.
- (a) The operating system's keychain where there is one, and a file only the person can read otherwise. macOS's
  keychain is reached through its `security` tool and Linux's secret service through `secret-tool`. Windows'
  Credential Manager needs system calls the standard library does not have, so it would mean Go's `x/sys`, already
  approved for the agent. *Recommended:* a token at rest in the keychain is not readable by every program the person
  runs, which is what the GitHub CLI and cloud CLIs do.
- (b) A file only, readable by the person alone (0600, in the system's config folder), as many CLIs keep tokens.
- Until then: (b), `cli.json` in the config folder (`~/Library/Application Support/silo` on a Mac, `~/.config/silo`
  on Linux, `%AppData%\silo` on Windows, or `SILO_CONFIG_DIR`), written whole so it is never half-written.

**D-43 Signing the CLI's binaries.** A download of an unsigned binary is held by macOS (Gatekeeper: "cannot be
checked") and warned of by Windows (SmartScreen). Signing needs Silo's Apple Developer ID, notarised by Apple, and a
Windows code-signing certificate. Both are the company's, and getting them is outward-facing.
- (a) Get both, and sign and notarise each release as it is built. *Recommended* before any customer is pointed at the
  CLI.
- (b) Stay unsigned, with each download's SHA-256 shown.
- Until then: (b). Account › Developer shows each build's SHA-256 and the one command that lets macOS run it.

**D-44 Package managers.** Homebrew, winget, Scoop and apt would let people install and update the CLI the usual way.
Each is a public listing, so it waits for you, as publishing the SDKs does (D-41).
- (a) Homebrew (a Silo tap) and winget first, when the binaries are signed. *Recommended.*
- (b) Downloads from the cell only.
- Until then: (b).

Answered on 22 December 2026: D-1 and D-9 to D-13, D-15 to D-20, and D-23 (the REST catalog: Apache Polaris). They are
recorded in section 8 of docs/siloDataSilo.doc.md.

Answered on 23 December 2026: everything else, all as recommended.
- D-14, D-21, D-22 and D-27, with D-2 to D-8 confirmed as built: section 9 of docs/siloDataSilo.doc.md.
- D-24, D-25 and D-26, with Tommy's two requirements: section 5 of docs/siloDeployments.doc.md.

They are in Jira under the tickets named there, and the ones that need building are ENG-708 to ENG-711.
