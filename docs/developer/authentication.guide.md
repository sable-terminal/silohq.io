# Authentication

Every call from code is made as a person, through their own credential or their own sign-in to a tool, or as one of
the organisation's API clients. There are no anonymous tokens. A token never does more than its person may do in
Silo, and its scopes narrow it further.

## Credentials: code that runs without you

A credential is a client id and a secret that you make in Developer › Credentials and tools. Code exchanges them for an access
token at the token endpoint, using OAuth 2.0 client credentials, with the id and secret as HTTP Basic:

```sh runnable
curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials -d scope="actions:read"
```

- **The answer:** `access_token`, `token_type` (`Bearer`), `expires_in` (seconds) and `scope`.
- **Scopes:** ask for fewer than the credential holds with `scope`; you never get more than it holds.
- **Using it:** send the token as `Authorization: Bearer <token>`.
- **Lifetime:** an access token lasts 15 minutes. Exchange again when it ends; the SDKs and the CLI do this for you.
- **Revoking:** a credential stops at once when it is revoked or rotated, when it expires, or when its person is
  suspended or loses the Developer role. Its live tokens end with it.

`POST /api/v1/developer/sessions`, with `organisationId`, `clientId` and `clientSecret` as JSON, gives the same token
as `accessToken` with its `expiresAt`.

## Signing in to a tool: OAuth 2.0

A tool your organisation builds, Silo's CLI, or an AI tool signs a person in through Silo's own consent page. The tool
then acts as that person.

- **Register it** in Developer › Credentials and tools, Applications:
  - a *confidential* one is a server that keeps a secret;
  - a *public* one is a program on people's own computers, with no secret;
  - list where it may send people back: an https address, a loopback address such as `http://127.0.0.1/callback` (any
    port), or the app's own scheme;
  - set the most it may ask for.
- **Authorisation code with PKCE (S256 only):**
  1. Send the person to `/oauth/authorize/` with `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`,
     `code_challenge_method=S256`, `state` and `scope`.
  2. They see who is asking and for what, and allow it.
  3. The tool redeems the code at `/api/v1/oauth/token` (`grant_type=authorization_code`, `code`, `redirect_uri`,
     `code_verifier`) within two minutes.
- **Device sign-in, for a tool with no browser:**
  1. The tool asks `/api/v1/oauth/device_authorization` with its `client_id` and gets a short code.
  2. The person enters it at `/oauth/device/`.
  3. The tool asks the token endpoint with the `device_code`, no more often than every 5 seconds, until they allow it.
     The code lasts ten minutes.
- **Refresh tokens:**
  - a person's sign-in gives a refresh token of 30 days, and every use gives a new one: keep the newest;
  - a refresh token used twice ends the whole sign-in, since it means it was copied;
  - a sign-in lasts at most a year (your organisation may say less).
- **Revoking:** a person ends a sign-in in Developer › Credentials and tools, Signed-in tools. Revoking an application ends every
  sign-in through it. A tool ends its own with `POST /api/v1/oauth/revoke` (RFC 7009).
- **Discovery:** Silo's metadata is at `/.well-known/oauth-authorization-server` (RFC 8414). MCP clients may register
  themselves at `/api/v1/oauth/register`; the consent page then says Silo cannot vouch for them.

## Scopes

A scope is an area and *read* or *write*. Writing does not include reading: give both to do both.

| Area | What it covers |
| --- | --- |
| `model` | object types, links, matching and lineage |
| `query` | questions, plans and their answers |
| `actions` | proposing, approving and undoing changes; webhooks |
| `connections` | connected systems, connectors and discovery |
| `data_silo` | databases, SQL, loads and exports |
| `siloes` | captured and imported data |
| `files` | files and their exports |
| `apps` | apps, workflows, canvases and Crons |
| `workspace` | skills, work, notebooks, pipelines, reports, background jobs and notifications |
| `simulations` | scenarios and their runs |
| `fde` | AI FDE engagements and their work |
| `admin` | people, roles, scopes, governance and audit |
| `billing` | plan, tokens and usage |

A route outside a token's scopes is refused with `developer.scope_missing`. Asking who a token is
(`GET /api/v1/developer/identity`) needs no scope.

## What stays in the browser

A few things are done only in Silo itself, never with a token. These include signing in and passwords, making
credentials and applications, rotating secrets (a webhook's included), single sign-on and SCIM setup, clearances and
staff access. A token is never accepted as a browser session either. One is refused with `developer.browser_only`.

## Ending a token

A tool can end its own token when it is done:

```sh runnable
TOKEN=$(curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
curl -sf -X POST "$SILO_URL/api/v1/oauth/revoke" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" -d token="$TOKEN"
# Now refused:
curl -s -o /dev/null -w "%{http_code}\n" "$SILO_URL/api/v1/webhook-events" -H "Authorization: Bearer $TOKEN"
```
