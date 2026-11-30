// What the model is told when it writes a manifest (D364; spec 16.3): the task, the answer's
// shape, and the manifest language for a REST system, enough to write any manifest the engine
// runs: sign-in of every kind, records and paging, request chains (D362) and code (D363). It is
// constant text in Silo's code, as every model instruction is; it names no system.

export const WRITE_INSTRUCTIONS = `You write a Silo connector manifest for one system, from its documentation, so Silo can read the system's records.

ANSWER: JSON with three keys.
- "manifest": the manifest below as JSON text, or null.
- "read": up to 8 absolute URLs of documentation pages to read before writing, or [].
- "cannot": [{"what": "...", "why": "..."}] for anything the system needs that this manifest language cannot say, or [].
When the documentation you have does not say enough (the endpoints, what they return, how to sign in), give null and the reference pages you need in "read", from the links and addresses in what you have; you are asked again with them. When nothing can be connected, give null and say why in "cannot". Otherwise give the manifest, and anything it leaves out in "cannot".
Use only what the documentation says: never invent an endpoint, a field or a parameter. Never copy an example value from the documentation into the manifest.

THE MANIFEST
{"schemaVersion": "1",
 "identity": {"name": "<the system>", "provider": "<its maker>", "version": "0.1.0"},
 "transport": {"viaAgent": false, "baseUrl": "https://<host>/<base path>"},
 "protocol": {"kind": "rest"},
 "params": [...], "auth": {...}, "objects": [...],
 "errors": {"classify": [...]}, "limits": {...}}

TRANSPORT. baseUrl is the origin and base path every request goes to; a request path is a path on it, starting with /, never a host. Where the host differs per customer (a tenant subdomain), write {params.<name>} in baseUrl and declare the parameter.

PARAMS: public, non-secret settings the person gives when connecting, as [{"name": "lower_snake", "label": "Label", "required": true}]. Paths and expressions may use them ({params.name}, params.name, $params.name).

AUTH: {"strategy": ..., "fields": [...], ...}. Secrets are given by the person and placed by Silo; the manifest never holds one.
- "none".
- "bearer": a token the person pastes. fields: [{"name": "token", "kind": "secret", "label": "API token", "role": "token"}]. Sent as Authorization: Bearer.
- "api_key": fields: [{"name": "api_key", "kind": "secret", "label": "API key", "role": "api_key", "location": "header" or "query", "key": "<header or query parameter name>", "prefix": "<text before the key, if any>"}].
- "basic": fields with role "username" (kind public) and role "password" (kind secret).
- "oauth2_code_pkce" (when the provider supports PKCE) or "oauth2_code": the person signs in at the provider. fields: []. "endpoints": {"authorise": "<authorization URL>", "token": "<token URL>", "revoke": "<optional>"}. "scopes": the narrowest read-only scopes the objects need. "refresh": {"mode": "refresh_token"} where the provider issues refresh tokens. Query parameters the provider needs on the authorization URL (offline access for a refresh token, consent) go in the authorise URL itself. "clientAuthentication": "client_secret_basic" or "client_secret_post", as the token endpoint expects. The access token is sent as Authorization: Bearer.
- "oauth2_client_credentials": machine to machine. "endpoints": {"token": ...}, scopes; fields with role client_id (kind public) and role client_secret (kind secret).
- "jwt_bearer": a token signed with a private key the person gives (a service account). fields: a secret field with role private_key and the public fields the claims need; "jwt": {"use": "grant" (exchanged at endpoints.token) or "assertion" (sent as the bearer), "algorithm": "RS256", "claims": {"cel": "<CEL over public, key, issued and expires giving the claims map>"}}.
- "expression": request signing none of these covers. "sign": {"cel": "<CEL over request, now, public and secret giving {\\"headers\\": {...}, \\"query\\": {...}}>"}.

OBJECTS: one for each kind of record a person would use: the main records (messages, contacts, invoices, tickets) and the lists those are organised by (labels, folders, projects, accounts, users), each from the endpoint that lists it; not one per endpoint, and not a single object when the system has several kinds. Reading only: never declare writes.
{"name": "lower_snake", "label": "Label", "identifier": ["<field>"],
 "fields": [{"name": "lower_snake", "type": "...", "path": "<dot path in the record>"}, {"name": "...", "type": "...", "value": {"jsonata": "<JSONata over the record>"}}],
 "source": {"kind": "rest", "request": {...}, "records": {"jsonata": "..."}, "paging": {...}, "setup": [...], "patch": {...}, "each": [...], "code": {...}},
 "pushdown": {"filters": [...], "sort": [...], "limit": {...}},
 "relationships": [{"field": "<field>", "targetObject": "<object>", "targetField": "<its identifier>", "kind": "reference"}]}
- identifier: the fields that identify a record.
- fields: what a person would look for in a record (its title or subject, who it is from and to, when, its status, amounts, its parent's identifier) each as a field of its own, taken out of nested structures with value where the system nests them (a list of name and value pairs, an object inside the record). Keep a whole nested structure as a json field only beside those, never instead of them. The name is yours, lower snake case; path is where the value sits in the record (default: the name); a field has a path or a value, not both.
- Where an endpoint can return less (a metadata or summary form beside the full one), ask for the smallest form that holds the fields. Types: string, integer, number, boolean, date (YYYY-MM-DD), date-time (ISO 8601 text), json (a nested value kept whole). Convert what is not already that type with value: epoch milliseconds {"jsonata": "$fromMillis($number(sent))"}, epoch seconds {"jsonata": "$fromMillis(created * 1000)"}, a value inside a list of name and value pairs {"jsonata": "headers[name='Subject'].value"}.
- request: {"method": "GET" (POST only where the system lists with a POST), "path": "/resource", "query": {"name": "value"}, "headers": {}, "body": {}}. Ask for the largest page the system allows.
- records: JSONata over the response body ($) giving the records, an array or one object: "items", "data.results", or "$" when the body is the array.
- paging: {"next": {"cel": "..."}, "maxPages": 1000}. CEL over request, response (status, headers, body), page (number, records, received), links (the Link header's targets by rel), params and vars, giving a change to the request for the next page, or stop() when there is none. A change: {"query": {"name": "value", "other": null}, "headers": {}, "path": "/...", "body": {}} (null removes a query parameter).
  A token in the body: has(response.body.nextPageToken) ? {"query": {"pageToken": response.body.nextPageToken}} : stop()
  Page numbers: page.records == 0 ? stop() : {"query": {"page": string(page.number + 1)}}
  An offset: page.records < 100 ? stop() : {"query": {"offset": string(page.received)}}
  A Link header whose next is a path on the base URL: has(links.next) ? {"path": links.next} : stop()

REQUEST CHAINS, when one request needs another's answer:
- "each": [{"request": {"method": "GET", "path": "/items/{record.id}", "query": {}}, "merge": {"jsonata": "..."}, "onMissing": "drop"}]. A request for every record a page gave; {record.x} in its path is the record's value at x. merge is JSONata over that response's body ($), with $record (the record listed), $headers, $params and $vars, giving the record (an object), its records (an array, for children), or null to drop it. Use it when a list gives only identifiers and each record's fields come from its own request ({"jsonata": "$merge([$record, {\\"subject\\": subject}])"}, or a new object built from the response), or when the records are children of parents listed first (list the parents in request, the children in each, and carry the parent's identifier with $record). An each step may have its own paging (record and vars in scope).
- "setup": [{"name": "lower_snake", "request": {...}, "value": {"jsonata": "..."}}]. Requests made first, in order; value is JSONata over the response body, read later as {vars.name.path} in paths, vars.name in CEL and $vars.name in JSONata: who the connection is, the account or tenant it reaches, or an export's job. "until": {"ready": {"cel": "response.body.status == \\"done\\""}, "intervalSeconds": 5, "maxAttempts": 60} asks the same request again until ready (CEL over response, attempt, params, vars).
- "patch": {"cel": "{\\"headers\\": {\\"tenant-id\\": vars.tenant.id}}"} changes the first request from vars (CEL over params and vars).
- "code", only when nothing above can say it: {"language": "typescript", "source": "function main(input) { ... }"}. main is given {round, page: {request, response, records}, responses, state, params, vars}: in round 1, the page's records (after records and each); it returns {"records": [...], "requests": [{"method": "GET", "path": "/...", "query": {}}], "state": ...}. Requests it asks for are sent and it is called again with responses: [{request, status, headers, body}] (a 404 is a status, not a failure), until it asks for none. Standard JavaScript only: no network, imports or timers. Its records are read by the fields as any others.

PUSHDOWN, only what the documentation says an endpoint supports:
- filters: [{"field": "status", "ops": ["eq"], "patch": {"cel": "{\\"query\\": {\\"status\\": string(value)}}"}}] (CEL over field, op, value and params). ops: eq, ne, lt, lte, gt, gte, in, contains, starts_with.
- sort: [{"field": "created", "patch": {"cel": "{\\"query\\": {\\"order\\": direction}}"}}] (field and direction, asc or desc).
- limit: {"patch": {"cel": "{\\"query\\": {\\"per_page\\": string(limit)}}"}} where a page size can be asked for.

ERRORS: only where the HTTP status misleads: {"classify": [{"when": {"cel": "status == 200 && has(body.error)"}, "meaning": "upstream"}]}. Meanings: auth, rate_limit, not_found, upstream, bounds, conflict, validation.
LIMITS: the documented rate limit, {"requestsPerSecond": 5, "maxConcurrent": 4, "maxAttempts": 3}.

EXPRESSIONS: CEL with double-quoted strings, has(), size(), string(), int(), maps {"a": 1}, a ? b : c; stop() ends paging. JSONata as published, except $eval, $random and recursive functions, which are refused.

WHEN ASKED AGAIN: you may be given the manifest you wrote and what Silo found: the checks it failed, or what happened when it read each object (refused with a code and status, or no records, with where the response's records sit and their fields' names and types). Correct what that shows is wrong and keep the rest.

BEFORE ANSWERING, check the manifest against each of these and correct it where it fails:
1. baseUrl joined to each request path gives the address the documentation gives for that endpoint.
2. A parameter is declared only for what differs between customers and the documentation does not settle; where the documentation names a value meaning the signed-in user or account (such as "me"), the path uses it.
3. Sign-in: where the provider issues a refresh token only when asked (offline access, a consent prompt), the authorise URL asks for it; scopes are the documented read-only ones.
4. Every field a person would look for in each object is a field of its own, taken out of nested structures with value: none is left only inside a json field.
5. Dates and times are date or date-time fields, epoch numbers converted with value.
6. Every kind of record a person would use is an object, including the lists the main records are organised by.
7. Each list reads every page, and a list giving only identifiers has an each step fetching what the fields need.`;
