# Testing strategy

## Principles

- **Test against real infrastructure, not mocks of it.** Service tests run real services in-process
  against real Postgres, Redis and NATS in containers. What is faked is what Silo does not own: a
  provider's API, a model, a customer's system.
- **A test must fail without the change it covers.** When fixing a bug, run the new test against the
  old code first and see it fail.
- **Rules are tests.** Architecture, security and naming rules are enforced by tests, so they cannot
  be forgotten.
- **Real things are walked, then recorded.** A feature that meets the outside world (a provider's
  documentation, a browser, a benchmark company) is tried on the real thing on a test Silo, and the
  result written into its programme document.
- **Never against a customer's or the owner's own accounts.** Real walks run on the test Silo
  (port 4100) with test accounts.

## What is tested, and where (12 December 2026)

| Suite | Where | Files | Needs | What it covers |
|---|---|---|---|---|
| Unit | `app/server/tests/{utils,config,schemas,contracts,architecture}` | 52 | Nothing | Pure logic, configuration rules, generated schemas, contracts, and the architecture rules. 375 tests. `npm run test:unit` |
| Database | `app/server/tests/db` | 9 | Postgres | Conventions and the catalogue linter, models and schemas against Postgres, row-level security isolation, delegation, ledgers, credentials |
| Infrastructure | `app/server/tests/infra` | 17 | Containers | Adapters: buses, storage, keys (Vault; Cloud KMS when configured; PKCS#11 against a simulated Luna), setup environments |
| Services | `app/server/tests/services` | 275 | Containers | Each service through its contracts, in a test cell of real services; fake providers and a fake model served over HTTP |
| Web | `app/web/tests` | 42 | Containers, Chrome | API client and types, contrast, every page's accessibility, and browser tests of each area in the installed Chrome (playwright-core) against the built export served by a real gateway. 238 tests. |
| Agent | `agent/` | 33 | Go | The Go agent's units; `tests/services/agentBinary.test.ts` builds and runs the real binary against a cell |

## The architecture tests

In `app/server/tests/architecture/`, each with self-tests so it cannot pass vacuously:

- `layers.test.ts`: imports point down the layers; only the credential service touches secrets.
- `sql.test.ts`: no SQL outside models and repos; customer SQL only through the SQL builder.
- `providers.test.ts`: no provider named or branched on.
- `reachability.test.ts`: every endpoint has a caller, or is listed with why it waits.
- `authOptions.test.ts`: every service reads a connection's manifest with its choices applied.
- `lineage.test.ts`: a service that creates an artefact also writes its lineage (spec 59.6).
- `webRoutes.test.ts`: the web client's route table matches the gateway's routes.

## Fakes

- **Fake providers**: small HTTP servers in the test that behave as a provider documents (pages, APIs,
  sign-in, refusals).
- **A fake model**: a self-hosted model route pointed at a local server that answers by what it is
  asked. Tests assert both Silo's behaviour and what Silo sent the model.
- **Scripted setup environments** for the provider-tool runs, plus a real Docker run of a fake tool.
- **Fixture sources** for the synthetic organisation the Fleet health gates use.

## Product-level tests of connectors

The conformance suite and the write test are tests too, run against each connection: a sample, every
page, filters, errors, change streams, and a test record written, read back and removed. They are what
lets a connector be confirmed and writes be enabled.

## The benchmark

Two invented companies (Harrowgate, and Brackenridge Water, made deliberately awkward) with clean and
legacy versions of their systems, asked fixed questions after each change to Ask or understanding
(D407). Score: questions right, and steps a person had to take. Their names, codes and question wording
never appear in a prompt, instruction or fixture meant to stand for unseen data.

## Running them

```sh
cd app/server
npm run test:unit                          # no containers
npm run db:up && npm run infra:up          # then:
node --test --test-concurrency=1 --test-force-exit tests/services/<suite>.test.ts
npm test                                   # everything (long)
cd ../web && npm test                      # the web suite, browser tests included (long)
```

- Run suites one file at a time (`--test-concurrency=1`) and with `--test-force-exit`, so one stuck
  file cannot stall a run.
- Do not edit server code while a server suite runs, or any code while the browser suites run.
- Stop a second local Silo (4100) before the web browser suites: together with the local Silo and a
  browser test cell they can exhaust Postgres connections.
- `SCREENSHOTS_DIR` makes the browser tests save screenshots.

## Known gaps

- **Continuous integration covers the quick suites only** (D-60, 25 December 2026; `.github/workflows/ci.yml`): every
  push to `main` and every pull request typechecks each package and runs the server's unit and architecture tests, the
  database tests, the web client's tests that need no browser, the website's tests and the Go agent's and CLI's. The
  service suites and browser suites run when started by hand, and still run on a developer's machine before each
  commit. Nothing in CI had run on GitHub when it was written: it first runs on the next push.
- The Cloud KMS test skips without its throwaway project, and the PKCS#11 test without a real module.
- The compile stage's seeded-defect gate (spec 26.13: each test must fail against a planted defect) is
  not built.
- No load tests yet; scale figures are targets.
- Real systems end to end (D403) and the Luna on real hardware are still to be proven.
