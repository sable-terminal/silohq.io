# Code review procedures

This document has two parts. **In force** describes how changes reach the repository today. **Pull request review**
was proposed for when more people commit, and the owner adopted it on 25 December 2026 (D-60), with continuous
integration: it governs every change that reaches `main` as a pull request. The owner's own instruction for changes
committed for him on `main` (below) stands until he changes it.

## In force (12 December 2026)

### How a change reaches main

1. **The change has a D-number** and a design entry (see Feature prioritisation framework).
2. **Checks before committing**, every time:
   - `npm run typecheck` in each package touched;
   - `npm run test:unit` in `app/server`;
   - every server suite the change touches, and the suites of services that read what it changed;
   - the web unit tests if a route changed, and the web suite with its browser tests if the web client
     changed;
   - for a bug fix, the new test run against the old code, and seen to fail.
3. **Look at the diff.** Read every changed line before committing; check that no secret, key file,
   `.env`, or local data file (`tests/tryAccounts.local.json`, `tests/tryData.local/`) is included.
4. **Commit by feature**, one D-number (or one fix) to a commit.
5. **Restart the local Silo** after a change, and check its data carried over.

### Commit messages

- Subject: the D-number and what the change does for a person, in plain words. For example:
  `D440: Silo's AI writes a connector's create, change and remove, and the scopes writing needs`.
- Body: a short paragraph on what changed and why, and anything left out on purpose.
- No tool attribution lines or co-author trailers. The author is the committer's own git identity.

### Branches and pushing

- Work is committed on `main` for now (the owner's instruction).
- A branch, when used, is offered back as a fast-forward.
- **Nothing is pushed to GitHub without the owner's say-so**, and history on `main` is never
  rewritten.

### What a reviewer checks

Today the owner reviews what is built through walkthroughs of the running product and the programme
documents, rather than line by line. The tests carry the line-by-line rules (see Development
standards).

## Pull request review (adopted 25 December 2026, D-60)

In force for every pull request, together with continuous integration (`.github/workflows/ci.yml`).

### Flow

1. A branch per D-number or fix, named `d440-ai-writes` or `fix-<what>`.
2. A pull request whose description gives: the D-number and its design entry, what changed, how it was
   tested (suites and their counts), what was walked on the real thing and the result, and anything
   deliberately left out.
3. CI runs typecheck, the unit and architecture tests, the database tests and the affected suites. A red
   check blocks merging.
4. Review by at least one other engineer. Merge by fast-forward or squash, keeping one commit per
   D-number.

### Two reviewers

Changes in these areas need two approvals, one of them from someone who did not write the change:

- the credential service, keys and envelope encryption;
- auth, sessions, SSO and SCIM;
- policy, markings and row-level security;
- the write path: Actions, approvals, execution grants, revert, bulk loads;
- migrations on a schema a cell has applied;
- Fleet signing and release artefacts.

### The reviewer's checklist

- [ ] **Invariants.** Does the change keep all twelve, as amended? If it amends one, is the owner's
      decision recorded?
- [ ] **Connections are data.** No provider named or branched on.
- [ ] **No record values** in logs, the durable bus, caches outside their class, or prompts outside the
      carve-outs.
- [ ] **Permissions and markings** apply on every new path, including exports and prompts.
- [ ] **Bounds.** Every new read or loop is bounded and refuses beyond its bound, saying why.
- [ ] **Writes** go through an Action, with prior state, preview, approval, read-back, receipt and undo.
- [ ] **Tests.** Each behaviour has a test that would fail without it; fakes stand in only for what Silo
      does not own.
- [ ] **Audit events** for each state change, with references and counts only.
- [ ] **Plain words** in the interface; every action says how it went.
- [ ] **Docs.** Design entry, programme document, coverage, amendments and this handbook updated where
      the change touches them.
- [ ] **Claims exact.** Nothing in the change, its messages or its documents says more than was tested.
