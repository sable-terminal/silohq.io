# The CLI

`silo` is Silo's command line: one program for macOS, Linux and Windows, acting as you and doing only what you can do
in Silo.

## Install it

Download it from **Developer › Credentials and tools, Silo CLI**, choosing your computer. Each build shows its SHA-256 to check.

- **macOS and Linux:** make it executable with `chmod +x ./silo`, and put it on your path.
- **Signed builds:** Developer › Credentials and tools says whether each build is signed. A signed macOS build is notarised by
  Apple, and a signed Windows build carries Silo's Authenticode signature.
- **An unsigned build:** check it by its SHA-256. On a Mac, the first time you run a build that is not notarised, macOS
  may say it cannot check the download: run `xattr -d com.apple.quarantine ./silo`, or open it from Finder with
  Control-click, Open.

## Sign in

```sh
silo login https://acme.silohq.io     # your browser opens; allow it, as yourself
silo login https://acme.silohq.io --device   # no browser here: enter the code it shows on Silo's page
```

- `--scope model:read --scope query:read` asks for less than everything you may do.
- A sign-in is for one organisation. Sign in again while you are in another organisation to add it:
  - `silo orgs` lists those you are signed in to;
  - `silo use <organisation>` picks one;
  - `--org <organisation>` uses another for a single command.
- `silo whoami` says who you are signed in as and what that sign-in may reach.
- `silo logout` signs out (`--all` for every organisation).
- **Where sign-ins are kept:** in your computer's keychain: the macOS Keychain, the Secret Service on Linux (through
  `secret-tool`), or Windows Credential Manager.
  - Where none can be reached, such as on a server or in a container, they are kept in `cli.json` in your system's
    config folder instead, readable by you alone. `silo login` says so.
  - `silo whoami` names where yours is kept.
  - `SILO_CONFIG_DIR` puts the file elsewhere, and `SILO_KEYCHAIN=off` keeps sign-ins in it.
  - Each refresh token is replaced every time it is used.

## In CI, or anywhere without a person

Set your Silo's address and a credential's id and secret (or an access token in `SILO_TOKEN`). `silo` then never asks
for anything:

```sh
export SILO_URL=https://acme.silohq.io SILO_CLIENT_ID=<id> SILO_CLIENT_SECRET=<secret>
```

```sh runnable
silo whoami --output json
silo webhooks events
```

## Any operation

`silo api` calls any operation the Silo describes, by its name. It reads the Silo's own specification, so it reaches
operations newer than the program itself.

- **Fields:** `-f key=value` sends text; `-F key=value` sends `true`, `false`, `null`, a number, JSON, or a file's
  contents with `@file`.
- **Where fields go:** each goes to the path, the query or the body, wherever the operation takes it. A dotted key
  reaches into the body: `-f filter.risk=high`.
- **Other options:** `--input body.json` (or `-` for stdin) sends a body, `--paginate` follows a list to its last page,
  `--list` shows what there is, and `--describe` shows what one operation takes.

```sh runnable
silo api --list webhook
silo api --describe getWebhook
silo api listWebhookEvents --output json
```

## Commands for what people do most

| Command | What it does |
| --- | --- |
| `silo query plan.json` | an exact answer from a plan in your model's names |
| `silo ask "…"` | a question in words, as Ask answers it |
| `silo model types` · `links` · `metrics` | your organisation's model |
| `silo connections` · `show <id>` | the systems connected to Silo |
| `silo apps`, `workflows`, `pipelines` (and `run <id>`), `crons` | apps, work, pipelines and Crons |
| `silo datasilo sql "select …"` | runs a statement and shows its rows; also `databases`, `tables`, `loads`, `exports` |
| `silo jobs` · `show <id>` · `cancel <id>` | background work you asked for |
| `silo webhooks` · `events` · `deliveries <id>` · `test <id>` | webhooks |
| `silo credentials` · `revoke <id>` | your credentials |

`silo help <command>` lists each one's commands. Every command also takes `-f` and `-F`, like `silo api`.

## Output and exit codes

Tables for people; `--output json` for scripts, exactly as Silo sent it. The exit code says what happened:

| Code | Meaning |
| --- | --- |
| 0 | done |
| 1 | failed |
| 2 | used wrongly, or refused as invalid |
| 3 | not signed in |
| 4 | not permitted (a missing scope says how to ask for it) |
| 5 | not found |
| 6 | in conflict |
| 7 | limited: too many requests, or over a budget |

A refusal names Silo's code and the request's reference:

```sh runnable
silo webhooks show 00000000-0000-7000-8000-000000000000 || echo "exit $?"
```

## For your organisation's own use

`silo` lets your organisation's people, scripts and internal tools work with your Silo. It does not grant permission to
build products or services for others on Silo, or to resell, redistribute or white-label it.
