# SDKs

Silo makes an SDK for TypeScript and JavaScript, Python, Go and Rust from its own specification. Each has a method for
every operation, typed. They sign in, renew the token before it ends, send again what was refused because Silo was busy
(after `Retry-After`), give each keyed call an Idempotency-Key, and page through lists. A refusal is an error carrying
Silo's code. Each is downloaded from your Silo and already points at it.

Download them from **Developer › Credentials and tools, SDKs**, or from code:

```sh runnable
curl -sf "$SILO_URL/api/v1/sdks/typescript" | tar -xz
curl -sf "$SILO_URL/api/v1/sdks/python" | tar -xz
ls silo-sdk-typescript-1.0.0 silo-sdk-python-1.0.0
```

Download them again after your Silo is updated, to have its newest operations.

## Signing in

Every SDK signs in one of three ways:

- **A credential** (client credentials): its id and secret. The SDK exchanges them, and again before each token ends.
- **A person's sign-in to your tool**: in the browser with PKCE (`signInWithBrowser`, `sign_in_with_browser`, …) or with
  a code entered on Silo's page (`signInWithDevice`, …). Keep the refresh token the SDK hands you each time it changes,
  since each one works once.
- **A token you already hold.**

## TypeScript and JavaScript

One file, `silo.ts`, with `silo.js` beside it for JavaScript. It uses fetch and has no dependencies: Node 20 or later,
Deno, Bun or a browser. Save this as `example.ts` beside `silo.ts`, and run it with Node 24 or later (`node example.ts`):

```ts runnable
import { Silo, isSiloError } from './silo.ts';

// A credential's id and secret: the SDK exchanges them, and again before each token ends.
const silo = new Silo({ credentials: { clientId: process.env['SILO_CLIENT_ID']!, clientSecret: process.env['SILO_CLIENT_SECRET']! } });

const { events } = await silo.listWebhookEvents();
console.log(events.map((e) => e.name).join(', '));

// Every page of a list, in turn.
let requests = 0;
for await (const page of silo.listDeveloperRequestsPages({ limit: 50 })) requests += page.requests.length;
console.log('requests so far:', requests);

// A refusal is a SiloError, with Silo's code and the request's reference.
try {
  await silo.getWebhook({ webhookId: '00000000-0000-7000-8000-000000000000' });
} catch (error) {
  if (!isSiloError(error, 'webhook.not_found')) throw error;
  console.log('not found; reference', error.correlationId);
}
```

- **Arguments:** each method takes its path and query parameters as one object, and its body after.
- **Paging:** a route that pages also has a method ending `Pages`.
- **Another Silo:** to use a different Silo, pass `url`.

## Python

The standard library only; Python 3.9 or later. Install the folder with `pip install ./silo-sdk-python-1.0.0`, or put
the `silo` folder beside your code. Save this as `example.py` there:

```python runnable
import os

from silo import ClientCredentials, Silo, SiloError

silo = Silo(ClientCredentials(os.environ["SILO_CLIENT_ID"], os.environ["SILO_CLIENT_SECRET"]))

events = silo.list_webhook_events()["events"]
print(", ".join(e["name"] for e in events))

requests = sum(len(page["requests"]) for page in silo.list_developer_requests_pages(limit=50))
print("requests so far:", requests)

try:
    silo.get_webhook("00000000-0000-7000-8000-000000000000")
except SiloError as refused:
    if refused.code != "webhook.not_found":
        raise
    print("not found; reference", refused.correlation_id)
```

- **Arguments:** path parameters come in order, query parameters by keyword, and the body after the path.
- **Answers** are dicts, which may gain keys.
- **Paging:** a route that pages also has a method ending `_pages`.

## Go

The standard library only; Go 1.23 or later; module `silohq.io/sdk/silo`. Add it to your module with
`go mod edit -replace silohq.io/sdk/silo=./silo-sdk-go-1.0.0`.

```go
client := silo.New(silo.Options{Credentials: silo.ClientCredentials{ClientID: os.Getenv("SILO_CLIENT_ID"), ClientSecret: os.Getenv("SILO_CLIENT_SECRET")}})
events, err := client.ListWebhookEvents(ctx)
for page, err := range client.ListDeveloperRequestsPages(ctx, silo.ListDeveloperRequestsParams{}) { /* … */ }
if silo.IsCode(err, "webhook.not_found") { /* … */ }
```

- **Arguments:** each method takes a context, its Params (path and query), its body and call options such as
  `silo.WithIdempotencyKey`.
- **Unions:** a field that may hold one of several shapes is `any`; read it into the variant's type, which is
  generated too.
- **Run-time calls:** `client.Call` calls any route by its description, for programs that read the specification at
  run time.

## Rust

Blocking calls over reqwest (the default `reqwest` feature) and serde, or over your own `Transport` with
`default-features = false`. Add it with `silo-sdk = { path = "silo-sdk-rust-1.0.0" }`; it is imported as `silo`.

```rust
let client = silo::Client::new(silo::Options::new(silo::Credentials::ClientCredentials {
    client_id: std::env::var("SILO_CLIENT_ID")?, client_secret: std::env::var("SILO_CLIENT_SECRET")?, scopes: vec![],
}));
let events = client.list_webhook_events()?;
```

Call it from ordinary threads. Inside an async runtime such as tokio, reqwest's blocking client panics: there, run the
call in `tokio::task::spawn_blocking`, or give the client your own `Transport`.

## For your organisation's own use

The SDKs let your organisation's people, scripts and internal tools work with your Silo. They do not grant permission to
build products or services for others on Silo, or to resell, redistribute or white-label it.
