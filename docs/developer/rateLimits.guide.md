# Rate limits and budgets

Silo keeps one organisation from slowing another, and lets your Admins decide how much of your organisation's use comes
from code.

## Each answer says where you stand

Every answer carries the limit it counted against most tightly, in the IETF RateLimit fields:

| Header | Meaning |
| --- | --- |
| `RateLimit-Limit` | requests allowed in that window |
| `RateLimit-Remaining` | requests left in it |
| `RateLimit-Reset` | seconds until it ends |
| `RateLimit-Policy` | the window, as `<limit>;w=<seconds>` |

```sh runnable
TOKEN=$(curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
curl -sf -D - -o /dev/null "$SILO_URL/api/v1/webhook-events" -H "Authorization: Bearer $TOKEN" | grep -i '^ratelimit'
```

## Too many requests

A request over a limit is refused with **429** and `Retry-After`, the seconds really left in that window. Its code
names the limit, and `details` says which. Wait that long and send it again. The SDKs and the CLI do this for you, up to
three times when the wait is a minute or less, and keep the same Idempotency-Key, so nothing happens twice.

## The limits

- **The cell's own:** requests a minute for each session (a token is a session) and for each organisation: 600 and
  30,000 unless whoever runs your Silo set them otherwise.
- **Your organisation's, for Developer Mode** (Settings › Developer Mode, set by those who manage it):
  - requests a minute for the organisation, for each person and for each credential or signed-in tool;
  - how many requests and background jobs started from code may run at once, for each person and each credential
    or tool;
  - budgets a day or a billing period, for each person and each credential or tool: one for tokens and one for
    simulations (a run counts one, a re-run the part of one your plan charges).
  These count only work from code: people working in Silo itself are not slowed by them.

## Budgets

Work from code is charged as it is in Silo, and each charge names the credential or sign-in behind it. Tokens and
simulations each count against their own budget.

- At **80%** and **100%** of a budget, the people who manage Developer Mode are told, and so is the credential's or
  tool's owner.
- At 100%, your organisation chooses either only to be told, or to refuse further work charged to that budget (with
  `metering.developer_budget_reached`, whose `details` name the budget) until the next day or period.

**Account › Developer usage** shows each credential's and tool's requests, failures, speed, and the tokens and
simulations it was charged.
