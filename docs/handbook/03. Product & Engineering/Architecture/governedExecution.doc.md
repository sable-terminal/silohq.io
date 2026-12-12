# Governed execution

**Every write is an Action** (invariant 6): typed, policy gated, previewed as a diff, approved by
named people, executed per connection, verified by reading the source back, receipted, and reversible
by a three-way revert with no time window. Finding a problem and fixing it happen in one governed
place. (Master specification Part VII, chapters 42 to 48.)

## The path of a change

```
intent → policy gate → prior state → plan → preview → approval → signed execution grant
       → execution per connection → read-back verification → receipt + audit (one transaction)
       → undo available
```

| Step | What happens |
|---|---|
| Intent | A person (or a Cron, an app, Ask, a skill or a bulk load) asks for a change through an Action type, never a free-form write. |
| Policy gate | The person's permissions, the connection's grant, field policies and markings are checked. Writes must be enabled on the connection. |
| Prior state | The current value of every touched property (and the identifier) is read and kept before anything is written. |
| Preview | The diff, record by record, and what undoing it would do (D347). Values an AI function read are shown here, so approvers see them before anything is written (D394). |
| Approval | By the people the approval policies name. A policy can carry a value condition (D303), so a large amount goes to more senior approvers without another Action type. A condition that cannot be evaluated holds the change. |
| Execution grant | Signed, naming exactly what may be written. The Silo Agent checks it before writing inside a customer's network. |
| Execution | Per connection, through the protocol engine. Silo is not atomic across systems, and says so. |
| Verification | The source is read back to confirm the change took. |
| Receipt and audit | Written in one transaction with the outcome. Receipts are kept 730 days by default. |
| Undo | A new Action on the same path. A three-way comparison of prior state, what was written and the source now, with a per-field decision on any conflict. Deletes can be undone. |

## Thresholds

- Under 100 records: the policy's approvers.
- 100 or more: an additional approval.
- 10,000 or more: a canary sample first, with a stated upper bound on the remainder's failure rate.
- Physical actuation: two people, every time.
- An AI-written connector's writes change at most 100 records at a time unless an admin raises it.

## Before a connection can be written to

1. **The write test** creates a test record the person describes, reads it back, changes it if asked,
   and removes it; for a bulk interface it does the same through that interface (D439). Steps that
   cannot run are "not applicable", never passed.
2. **Allowed to write** (D440): where writing needs scopes reading does not, the connection asks the
   system for them only once someone who may give it secrets allows it, and it signs in again.
3. **Writes enabled**: switched on by someone who may, only after the write test passes on the
   connector's current version. Turning off "allowed to write" disables writes.

## Unattended writes

A Cron (scheduled automation) proposes changes by default. It writes on its own only under a
**standing approval** (D304): a person holding both the Cron's execute permission and
`mutation.approve` approves a rule once, bounded by records, properties, connections, a value
condition, a daily maximum and an expiry. Each change made under it is recorded against that approval.
Anything outside the bounds waits for people, with the reason. A physical Action is never carried out
by a Cron.

## Bulk loads

A load of thousands or millions of records from one system into another (D438) is counted and
previewed, then approved once as a whole under the target connection's policy, as a change of that many
records. It is started afterwards by a person, in their own session, and carries on from where it got
to after an interruption. Each record the target refuses is listed with the system's reason. A
migration check can run at the end (D436).

## Physical actuation

Setpoints, commands and messages to industrial systems (spec 47) are a separate risk class:
allow-lists bound which points and methods may be written and their argument ranges; dry runs where the
device supports them; two-person approval; verification by acknowledgement; and an inverse command for
revert where one is declared. Each connection can be rate-limited.

## Who may do what

- **People decide.** Service principals (Crons, the AI FDE, API clients) execute and never authorise.
- **The AI FDE** can never hold `mutation.approve`, nor execute on a live record: a database constraint
  makes the grant impossible, not merely refused.
- **Scenario branches** never write: staged Actions have no execution path.
- **Code** never shapes a write without a person approving it.

## Beyond source systems

- **Writeback to warehouses and the Action ledger** (spec 48): Actions' outcomes can be kept as a ledger
  copied to the customer's warehouse.
- **Webhooks**: an Action can post to a declared endpoint, receipted.
- **Publishing from skills and apps** goes through the same Action types (see Skills framework).

## Sources

Master specification Part VII; `docs/siloCapabilityProgramme.doc.md` (D303, D304, D347);
`docs/siloMigrationProgramme.doc.md` (D436 to D440).
