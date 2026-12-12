# Development standards

The rules code in this repository follows. Most are enforced by tests; the rest are enforced in
review. Each comes from a decision of the owner, with its date.

## Repository layout

| Folder | What |
|---|---|
| `app/server` | The cell's services, in Node.js and TypeScript |
| `app/web` | The web client (Next.js static export), and the local Silo scripts |
| `agent` | The Silo Agent, in Go |
| `website` | The marketing website (its own client and server) |
| `docs` | Specifications, designs, programmes and this handbook |

## Languages and settings

- **TypeScript, run directly by Node** (24 or later): erasable syntax only, ES modules,
  `allowImportingTsExtensions`. Strict, with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`
  and `noImplicitOverride`. `npm run typecheck` in each package must pass.
- **Go** for the agent: one static binary, cross-compiled; secrets in locked, zeroed memory.
- **British English** in user-facing text and documents.

## Naming

A file inside a folder is `fileName.layer.extension`: camelCase name, the folder's role in the
singular, then the extension. `models/` holds `organisation.model.ts`, `services/` holds
`builder.service.ts`, `docs/` holds `siloSpecAmendments.doc.md`. Files at a root keep plain names, as do
names tools require (`package.json`, `README.md`, Next's `page.tsx`). Migrations are
`0001Initial.migration.sql`; the runner refuses other names.

Code for a service lives in `src/<layer>/<service>/`: `services/`, `controllers/`, `routes/`,
`workers/`, `contracts/`.

## Layers

```
utils ← config ← infra ← repos ← services ← middleware ← controllers, workers ← routes ← app.ts, process.ts, server.ts
models (types only) ← schemas (Zod) ← contracts (endpoints) ← infra
```

An import that points the other way fails the build (`tests/architecture/layers.test.ts`). Middleware
never reads a repo.

## Data

- **No ORM** (28 October 2026). One generated model, one generated Zod schema and one hand-owned repo
  per table. After a schema change, regenerate with `npm run db:models`; never edit a model or schema
  by hand (`tests/db/models.test.ts` fails on drift).
- **No SQL outside models and repos** (1 November 2026). Services call repos.
- **Customer SQL is generated, never written**: only the SQL and BigQuery engines and the warehouse
  generator build it, through `src/utils/sqlBuilder.util.ts`, with every value bound and every
  identifier quoted by the dialect.
- **Row-level security** is forced on every tenant table; the build rejects a tenant table without
  `organisation_id`, forced RLS and a policy.
- **Times are `timestamptz`** (a lint rule); dates and big numbers are strings, so nothing is lost.
- **No date limits** (28 October 2026): every range-partitioned table has a default partition; a
  scheduled job is housekeeping, never a precondition for a write.
- **One migration, edited in place, until a cell applies it.** After that, changes go in new numbered
  migrations and the first is never edited again. `npm run try` carries a local Silo's data over a
  schema change.

## Service boundaries

- **One contract per endpoint** (`src/contracts/<service>/<name>.contract.ts`): its callers, the context
  it needs, its idempotency, and Zod schemas for request and response, built from the table schemas
  with `.pick()` and `.extend()`. Both sides validate.
- **Idempotency keys** match `^[A-Za-z0-9_.-]{1,200}$`.
- **Slow work is a background job**, never a long-held request. A contract's timeout is at most 270
  seconds.
- **Every endpoint has a caller** (`tests/architecture/reachability.test.ts`), and the web route list
  is regenerated after a gateway change (`node src/scripts/webRoutes.script.ts`).

## Connections are data

No code names a provider or branches on one (`tests/architecture/providers.test.ts`). A system that
needs something new gets a capability in the manifest language that every connector can use. Silo's
own deployment adapters (KMS, storage, buses, model providers, payments) are the only exception, in
`config/` and `infra/`.

## Security

- **No record value in a log, on the durable bus, or in a prompt** outside the disclosed carve-outs.
  The logger takes typed identifiers, counts and flags only; a `RecordValue<T>` does not compile as a
  log field.
- **Only the credential service touches a secret.** Never print, log or commit a key, token or
  password. Secrets are generated straight into the secret store.
- **Never hand-write cryptographic protocol checks** such as SAML XML signature verification: use the
  approved, maintained library.
- **Refusals are not errors.** A refusal (a bound, a permission, an unsupported request) is a correct
  answer with its reason and code; errors are logged by category, never by message.
- **The process refuses to start on bad configuration**, naming each problem by variable, never its
  value.

## Libraries

- **Ask before adding one**, naming it and why. Approved libraries are recorded with their decisions.
- **Pin exact versions.** Upgrades for security advisories are approved and pinned like any other.

## Web client

- Use the shared components (Page, Section, DataTable, EmptyState, the checklist, the tutorial setup
  screen) and the height rules (`data-grow`, `data-grow-host`).
- Every action reports success or failure (`useAction` with `said` and `failures`), enforced by
  `tests/messaging.test.ts`.
- Plain words on every page; no developer terms (see User experience standards).

## Comments

Say why, not what. Cite the specification section or D-number a rule comes from, so a reader can find
the decision before changing it.
