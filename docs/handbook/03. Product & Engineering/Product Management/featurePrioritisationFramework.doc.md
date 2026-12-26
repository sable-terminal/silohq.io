# Feature prioritisation framework

How a request becomes a numbered decision, gets its place in the order, and gets built. The first
part describes the practice in force; the scoring table at the end has been in use for the Jira
backlog since 25 December 2026 (D-60).

## From request to release

1. **Capture the request in the requester's own words**, dated. A request from a buyer or a
   walkthrough is written down as it was said, not as a solution.
2. **Find the general pattern.** If the request describes one scenario, name the building block it
   needs (see Roadmap principles, principle 3). If the block exists, the work is composing it;
   if not, the block is the feature.
3. **Check it against the invariants** (Product requirements). A request that breaks one needs the
   owner's explicit decision to amend it, recorded with its reason.
4. **Give it a D-number and a design entry**: what it does, what it refuses, its data, permissions,
   audit events, bounds and tests.
5. **Place it in the order** (criteria below), and agree the order with the owner when it changes
   a programme.
6. **Build it with its tests**, including a test that fails without the change.
7. **Walk it on the real thing where one exists**: a provider's real documentation, the local Silo
   in a browser, a benchmark company.
8. **Record it**: the programme document, the coverage document, the amendments, and the commit
   named for its D-number.

## Criteria, in the order they are usually applied

| # | Question | Why it comes here |
|---|---|---|
| 1 | **Is it blocked by something else?** | Foundations first: a feature built on a missing block is rebuilt later. Background jobs came before the personal model; the backend before the client. |
| 2 | **Does it serve "plug in, find, fix from one place"?** | The vision is the filter. Work that serves none of the three waits. |
| 3 | **Is it general?** | A building block serves every industry; a scenario feature serves one buyer and must be maintained forever. |
| 4 | **Does a buyer's trust depend on it?** | Evidence, sovereignty, reversibility and security are what defence and regulated buyers check first. A gap there outranks a convenience. |
| 5 | **Was a gap measured?** | A benchmark miss, a failed walk, a walkthrough finding or a real system that could not connect is evidence; an imagined need is not. |
| 6 | **What does the first five minutes feel like?** | Speed, no setup, and a first useful answer from the customer's own data decide a demo (D399 to D405). |
| 7 | **What does being wrong cost?** | Writes, credentials, policy and migrations are built and tested first and most thoroughly, because a mistake there reaches a customer's systems. |
| 8 | **What does it cost to build, and to keep?** | Effort, new libraries (each needs approval and an exact pinned version), and the surface it adds to maintain. |

## Who decides

- **The owner (Tommy Rowe)** decides direction, product rules, prices and anything that amends the
  specification.
- **The builder** proposes an order with reasons when asked to choose, and records any default it
  chose as its own, open to change.
- **A question that only the owner can answer is asked**, with the options and a recommendation.
  Choices with a conventional answer are made and stated.

## Scoring, for the Jira backlog (adopted 25 December 2026, D-60)

Each new ENG item is scored on a 1 to 5 scale when it is created:

| Factor | 1 | 5 |
|---|---|---|
| Vision fit | Serves none of plug in, find, fix | Serves all three |
| Generality | One customer's scenario | Every industry |
| Trust | No buyer would ask | A buyer's evaluation fails without it |
| Evidence | Imagined | Measured miss on a benchmark or a real system |
| Unblocking | Nothing waits on it | Several items wait on it |
| Effort (inverted) | Weeks, new libraries | Hours, existing blocks |
| Risk (inverted) | Touches writes, keys or migrations with little test cover | Isolated and fully tested |

Order by the total, then apply criterion 1 (dependencies) as a hard rule: nothing is started
before what it depends on. Record the scores on the issue, so a later reordering can be explained.
