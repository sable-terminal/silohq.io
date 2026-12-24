# silo: Silo's command line

One Go binary on Silo's Go SDK (`silohq.io/sdk/silo`) and the standard library (Developer Mode DM8, ENG-729;
`docs/siloDeveloperMode.doc.md` 2.10). It acts as the person signed in, doing only what they may do in Silo.

## Using it

```sh
silo login https://acme.silohq.io     # PKCE in your browser; --device for a code to enter instead
silo whoami
silo webhooks                         # what people do most: silo help lists them
silo api --list webhook               # any operation this Silo has
silo api getWebhook -f webhookId=…    # -f text, -F typed (true, 12, JSON, @file); --input file.json; --paginate
silo orgs; silo use beta; silo logout
```

`--output json` prints exactly what Silo sent. In CI set `SILO_URL`, and `SILO_CLIENT_ID` and `SILO_CLIENT_SECRET` (a
developer credential or an API client), or `SILO_TOKEN`. Exit codes:
- 0: done;
- 1: failed;
- 2: used wrongly, or refused as invalid;
- 3: not signed in;
- 4: not permitted;
- 5: not found;
- 6: in conflict;
- 7: limited.

Each sign-in's tokens are kept in the operating system's keychain: the macOS Keychain, the Secret Service on Linux
(through `secret-tool`), or Windows Credential Manager. Where none can be reached, such as on a server, in a container
or in CI, they are kept in `cli.json` instead, readable by the person alone; `silo login` says so and `silo whoami`
names where. `cli.json`, in the system's config folder (`SILO_CONFIG_DIR` to put it elsewhere), holds which Silos and
organisations are signed in to. `SILO_KEYCHAIN=off` keeps tokens in the file. The Silo's own specification is read at run time and kept by its ETag, so `silo api` reaches operations
newer than the binary.

## Use

For your organisation's own use. Developer Mode, the SDKs and this CLI let your organisation's people, scripts and
internal tools work with your Silo, as the person or credential signed in. They do not grant permission to build
products or services for others on Silo, or to resell, redistribute or white-label it.

## Building

The Go SDK is generated from Silo's route table, never edited, and not committed (`sdk/` is ignored). From `app/server`:

```sh
npm run cli:build                     # the SDK into cli/sdk, then every platform into cli/dist
```

Or by hand: `node src/scripts/sdk.script.ts go ../../cli/sdk`, then `go build -o silo .` here. `go test ./` runs the
CLI against a stand-in Silo. `tests/services/cli.test.ts` in app/server runs the built binary against a test cell.
