# Getting started

Developer Mode lets you use Silo from code and tools as yourself. A script, a pipeline, one of your organisation's
tools, Silo's CLI or an AI tool does only what you can do in Silo, in the parts of Silo you choose. Every call is
checked, approved where it must be and recorded as yours, as it is in Silo itself.

## 1. Have the Developer role

An Admin gives it to you in Members, as any other role. Once you have it, the **Developer** area appears in the sidebar.

## 2. Make a credential

In **Developer › Credentials and tools**, choose **Make a credential**:

- give it a name, such as *Nightly export*;
- choose when it expires (at most a year, or less if your organisation says so);
- choose what it may read and change, area by area. It can never do more than you can.

The first time, you accept Developer Mode's terms (see *Terms*). You are shown the credential's id and secret once.
Keep the secret somewhere safe, such as your password manager or your pipeline's secret store.

## 3. Make your first call

Set the credential's id and secret, and your Silo's address, where your code runs:

```sh
export SILO_URL=https://acme.silohq.io
export SILO_CLIENT_ID=<the credential's id>
export SILO_CLIENT_SECRET=<its secret>
```

Exchange them for an access token, which lasts 15 minutes, then call Silo with it:

```sh runnable
TOKEN=$(curl -sf -X POST "$SILO_URL/api/v1/oauth/token" -u "$SILO_CLIENT_ID:$SILO_CLIENT_SECRET" \
  -d grant_type=client_credentials | sed -E 's/.*"access_token":"([^"]+)".*/\1/')

# Who the token is: you, in your organisation, and what it may reach.
curl -sf "$SILO_URL/api/v1/developer/identity" -H "Authorization: Bearer $TOKEN"

# Something to read: the events a webhook may send.
curl -sf "$SILO_URL/api/v1/webhook-events" -H "Authorization: Bearer $TOKEN"
```

Each request is in **Developer › Usage**, with its answer, how long it took and its reference.

## 4. Choose how to go on

- **Try any operation** in **Developer › API explorer**: find it by what it does, send it as yourself, and copy the
  same call as code.
- **Use an SDK**: TypeScript, Python, Go or Rust, from Developer › Credentials and tools, already pointed at your Silo. They sign
  in, renew tokens, retry when Silo is busy and page for you (see *SDKs*).
- **Use the CLI**: `silo`, from Developer › Credentials and tools (see *CLI*).
- **Hear about changes** with a webhook, in Connect › Webhooks (see *Examples*).

Everything you can call is in the specification at `/api/v1/openapi.json`, and every error code is in
`/api/v1/error-codes.json`.
