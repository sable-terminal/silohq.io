# Development environments

Everything runs on a developer's Mac. There is no shared development cell.

## What to install

| Tool | Why |
|---|---|
| Node.js 24 or later (25 in use) | Every TypeScript package runs on Node directly |
| Docker | Postgres, Redis, NATS, Vault and the storage emulators; the setup environment's containers |
| Go (Homebrew) | The Silo Agent, and the tests that build and run it |
| Google Chrome | The web browser tests drive the installed Chrome |
| Google Cloud CLI, signed in | Only to use Vertex AI from a local Silo |

Run `npm install` in `app/server`, `app/web`, `website/server` and `website/client`.

## The containers

From `app/server`:

```sh
npm run db:up        # Postgres 16 with pgvector (127.0.0.1:55432) and PgBouncer (127.0.0.1:56432)
npm run infra:up     # Redis, NATS with JetStream, Vault, SeaweedFS (S3), the Pub/Sub emulator, fake-gcs-server
npm run sources:up   # optional: MySQL, SQL Server and Oracle, as customer systems for the SQL engine
npm run db:bootstrap # roles and databases; then see src/db/README.md
```

`app/server/README.md` ("Running locally") covers provisioning a local cell, key and organisation by
hand, and running single services.

## A local Silo

From `app/web`:

```sh
npm run try
```

builds the web client, starts every service in one process against the containers, and serves Silo at
http://localhost:4000/, signed in with the accounts it prints.

- **It keeps its data.** Stop it with Ctrl-C; the next `npm run try` carries on. When the schema has
  changed, saved data is carried over and the count of rows is printed.
- `npm run try -- --fresh` sets the saved data aside (never deletes it) and starts empty;
  `npm run try -- --restore` brings the latest set-aside data back.
- Models: `SILO_TRY_CLAUDE_KEY_FILE` names a file holding an Anthropic API key (Claude Sonnet for Ask,
  Claude Opus for hard questions and the connector builder); `SILO_TRY_VERTEX_PROJECT` names a Google
  Cloud project for Vertex AI (embeddings, transcription). Anthropic's API keeps what it is sent for a
  time, which is acceptable for local testing only.
- **A second, test Silo** runs beside it: `PORT=4100 SILO_TRY_NO_ACCOUNTS=1 npm run try`. Real
  providers' documentation is walked there, never on the first.
- `npm run try:demo` serves the invented systems of the presentation demo organisation;
  `npm run try:aerospace` serves invented ERP and PLM systems for the configuration control reference
  (port 4195); the second benchmark company is chosen with `--company brackenridge`, and the trap company for
  links found from the values (ENG-640) with `--company tarnwick --links-only`.

Restart the local Silo after every change, and check that its data carried over.

## Secrets on a developer machine

- An API key lives in a file outside the repository (for example under `~/.config/silo/`), readable by
  its owner only. It is never printed, pasted or committed.
- Test account details for real providers live in `app/web/tests/tryAccounts.local.json` and
  `app/web/tests/tryData.local/`, which are not committed. Do not open them in a shared screen.
- Vault runs in development mode for local keys; it is never used in production.

## The Silo Agent

From `agent/`:

```sh
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.Version=1.2.3 -X main.ReleaseKeys=<keys>" \
  -o silo-agent ./cmd/silo-agent
```

Cross-compile with `GOOS` and `GOARCH` (Linux x86-64 and ARM64, Windows). A build without release keys
takes no updates. `agent/README.md` covers enrolling and running it.

## The website

`website/server` (`npm start`, port 4300) and `website/client` (`npm run dev`, port 3300). See
`website/README.md`.

## Known traps

| Symptom | Cause and fix |
|---|---|
| "Records cannot be matched just now", Postgres error 53300 | Too many connections: the local Silo, the test Silo and a browser test cell together. Stop the test Silo before running the web browser suites. |
| The Mac's disk fills; Docker's disk breaks; a suite hangs for hours | Replication slots left by a killed change-capture test held WAL. The dev Postgres runs with `max_slot_wal_keep_size=2GB`. Check `pg_isready -h 127.0.0.1 -p 55432` and `df -h` first; `docker compose up -d` in `app/server` restarts the stack. |
| Storage writes fail in Files, Canvas or scheduler tests | SeaweedFS out of volumes. Tests drop their buckets; check for leftovers with `weed shell`. |
| Vertex AI calls fail from the local Silo | The Google Cloud sign-in expired: sign in again. |
| A stuck test file stalls a whole run | Always pass `--test-force-exit`. |

Stop a process you started by its process id, never by a name pattern: other projects' containers and
processes run on the same machine (the `gro-*` containers belong to another project).
