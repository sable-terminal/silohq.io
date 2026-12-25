# The API

Everything you can do in Silo, you can do through its API, as yourself. Each route is the one Silo's own pages call,
under the same permissions, markings, approvals, audit and limits.

## Where it is described

- **`/api/v1/openapi.json`:** the OpenAPI 3.1 specification of every route a token may call. For each it gives the
  scope, what it takes and returns, whether a retry needs an Idempotency-Key, and the error codes the gateway may
  answer with. It is generated from the routes Silo serves, so it is always current.
- **Developer › API explorer:** the same, searchable. Send any operation as yourself, and copy it as code.
- **`/api/v1/error-codes.json`:** every error code (see *Error codes*).

Neither document needs a token.

## Requests and answers

- **Base path:** every route is under `/api/v1`, at your Silo's address.
- **JSON:** bodies are JSON (`content-type: application/json`), and so are answers. A request is checked against its
  schema exactly: an unknown field is refused. An answer may gain fields, so read the ones you need.
- **Identifiers** are UUIDs. **Times** are ISO 8601 in UTC.
- **References:** every answer carries `X-Correlation-Id`. Quote it when asking about a request; it is also on the
  audit events the request made.

## Version 1 only grows

Routes, optional inputs and answer fields are added; nothing is removed or changed. A route due to go is marked
deprecated in the specification and answers with `Deprecation` and `Sunset` headers, naming its successor. It is served
for at least twelve months after that.

## Idempotency keys

A route that creates something or starts work takes an `Idempotency-Key` header. It is your own key for that request:
16 to 128 letters, digits, `_` or `-`.

- A retry with the same key returns the first result instead of doing it twice.
- The same key for a different request is refused (`idempotency.key_reused`).
- A keyed route sent without one is refused (`idempotency.key_missing`).
- The SDKs and the CLI make a key for each call and keep it across their own retries.

```sh runnable
TOKEN=$(curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
KEY=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')

# Opening a branch of the model twice under one key opens one branch.
for attempt in 1 2; do
  curl -sf -X POST "$SILO_URL/api/v1/ontology/branches" -H "Authorization: Bearer $TOKEN" \
    -H "Idempotency-Key: $KEY" -H 'content-type: application/json' -d '{"name": "From the guide"}'
  echo
done
```

## Lists that page

A list that may be long is answered a page at a time, with where the next page starts. Routes do this in one of two
ways, both described in the specification:

- `next` (or `nextCursor`) is a value: send it back as the route's `cursor`, `after`, `from` or `offset`;
- `next` is an object, such as `{"beforeOccurredAt": …, "beforeId": …}`: send its fields back as query parameters.

`null` means there are no more. Each SDK has a method for each such route that gives every page in turn, and the CLI
has `--paginate`.

## Errors

A refusal answers with its HTTP status and a body naming what happened:

```json
{ "error": { "category": "not_found", "code": "webhook.not_found", "message": "no such webhook", "retryable": false } }
```

`retryAfterSeconds`, `details` and `issues` (what was wrong with each field) appear where they apply. See *Error codes*.

## Background work

Slow work, such as asking a question, building a connector, a Data Silo load or a scan, runs as a background job. Its
request answers at once with the job. Follow it with `GET /api/v1/background-jobs/{id}` (`silo jobs show <id>`), or stop
it with `POST /api/v1/background-jobs/{id}/cancellation`.

- **It outlives your token:** it goes on after your access token ends, while your credential or sign-in may still be
  used.
- **Its time limit:** it runs up to your organisation's longest time for work from code, six hours unless set
  otherwise in Settings › Developer Mode. At that limit it stops with `jobs.time_limit`.
- **What stops it early:** your credential or sign-in being revoked or ending, or you being suspended or no longer
  having the Developer role. It then stops with `jobs.developer_access_ended`.
- **Checks as it goes:** each permission it needs is checked as you are then, and each charge counts against your
  budgets as it is made.
- **How many at once:** this may be limited for each person and each credential (see *Rate limits and budgets*).

## Changes wait for people

An Action proposed from code is checked, previewed and left for the people its policy names to approve, exactly as one
proposed in Silo. Its answer says where it stands. Follow it with `GET /api/v1/actions/mutations/{id}`, or hear about
it with a webhook.
