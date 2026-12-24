# Error codes

A refusal answers with an HTTP status and a body that names what happened:

```json
{
  "error": {
    "category": "not_found",
    "code": "webhook.not_found",
    "message": "no such webhook",
    "retryable": false
  }
}
```

- **`code`** names the refusal exactly. It never changes meaning, so branch on it rather than on the message.
- **`category`** is its kind, and sets the HTTP status.
- **`retryable`** says whether sending the same request again may work. **`retryAfterSeconds`**, where present, says
  when.
- **`details`** holds facts about the refusal, such as the scope that was missing. **`issues`** lists what was wrong
  with each field of a request that was not valid.
- **The answer's `X-Correlation-Id`** is the request's reference. Quote it when asking about a request; Account ›
  Developer usage finds it, and its audit events carry it.

```sh runnable
TOKEN=$(curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
curl -s -i "$SILO_URL/api/v1/webhooks/00000000-0000-7000-8000-000000000000" -H "Authorization: Bearer $TOKEN" \
  | grep -i -E '^HTTP|^x-correlation-id|"code"'
```

## Categories

| Category | Status | Meaning |
| --- | --- | --- |
| `validation` | 400 | the request is not valid: see `issues` |
| `unauthenticated` | 401 | no token, or one that has ended |
| `forbidden` | 403 | not permitted, outside the token's scopes, or browser-only |
| `not_found` | 404 | no such thing, or not one you may see |
| `conflict` | 409 | it changed since you read it, or is already so |
| `bounds` | 422 | valid, but over a limit, such as too many rows |
| `rate_limited` | 429 | too many requests: wait for `Retry-After` |
| `capacity` | 503 | Silo is busy: try again shortly |
| `source_unreachable` | 503 | a connected system could not be reached |
| `unavailable` | 503 | a part of Silo is not available just now |
| `upstream` | 502 | a connected system answered with an error |
| `timeout` | 504 | it took too long |
| `integrity`, `configuration`, `internal` | 500 | something went wrong in Silo: quote the reference |

Something you may not see answers as not found, so that it does not say it exists.

## Every code

All the codes Silo can answer with are at `/api/v1/error-codes.json`, with their categories and, where it is fixed,
their message. It needs no token. Account › Developer docs lets you search them.

```sh runnable
curl -sf "$SILO_URL/api/v1/error-codes.json" | head -c 300; echo
```

## Codes you will meet first

| Code | What to do |
| --- | --- |
| `developer.scope_missing` | the token's scopes leave the route out: make a credential, or sign in, with that scope |
| `developer.browser_only` | do it in Silo itself |
| `developer.access_removed` | you no longer have the Developer role |
| `auth.session_invalid` | the token ended: exchange again (the SDKs do) |
| `gateway.not_permitted` | you do not hold the permission in Silo: ask an Admin |
| `idempotency.key_missing`, `idempotency.key_reused` | send a new Idempotency-Key for each new request |
| `metering.developer_budget_reached` | the credential or person reached the credit budget your organisation set |
| `contract.request_invalid` | the body or query does not match the route's schema: see `issues` |

The CLI's exit code follows the category (see *CLI*).
