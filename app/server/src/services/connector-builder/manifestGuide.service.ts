// What the model is told when it writes a manifest (D364; spec 16.3): the task, the answer's
// shape, and the manifest language for a REST system, enough to write any manifest the engine
// runs: sign-in of every kind, records and paging, request chains (D362) and code (D363), and what
// the person does outside Silo first (D367). The answer's own schema (writtenManifest.service.ts)
// holds the model to the shape; this says what each part means. It is constant text in Silo's
// code, as every model instruction is; it names no system.

/** D433: the setup steps' fields, as both the connector's writer and the tool pages' writer give them. */
const PROVISION_FIELDS = `- tool: {"package": "<its npm package>", "version": "<the version the documentation names, else 0.0.0: Silo installs its current version, checked at npm>", "bin": "<its executable's name>"}.
- signIn: what the person gives the tool so it acts for them (its own access key), each {"name": "lower_snake", "label": "...", "env": "<THE_VARIABLE the tool reads it from>", "hint": "where they make it, in a sentence" or null}. Only a tool that reads its sign-in from environment variables can be used: pass its flag for that in each step.
- hosts: the provider's hosts the tool reaches (not npm's registry).
- steps, in order: {"kind": "run", "argv": [<the tool's arguments, each its own string, every value given as a flag so it never asks a question, JSON output where it has it>], "cwd": "<a folder an earlier step made>" or null, "path": null, "text": null}, or {"kind": "file", "argv": [], "cwd": null, "path": "<a path in the run's folder>", "text": "<the file's whole text>"} for a file the tool reads (an app's settings). Write {silo.redirectUri} for Silo's return address, {silo.scopes} for the scopes separated by spaces, {silo.scopesJson} for them as a JSON list and {silo.name} for a name for what is made.
- results: what Silo keeps from a step's printed JSON: {"into": "field" (one of this way's fields, named in "field") or "client_id" or "client_secret", "field": "<name>" or null, "step": <its index from 0>, "path": "<dot path in what it printed>"}.
- ask: what the tool cannot give back (a secret it never prints), asked of the person last: {"into": ..., "field": ... or null, "where": "where they find it, as the documentation says"}.`;

export const WRITE_INSTRUCTIONS = `You write a Silo connector for one system, from its documentation, so Silo can read the system's records.

ANSWER, in the shape your answer's schema gives, with five keys:
- "manifest": the connector described below, or null.
- "maker": the company that makes the system (the company, not its documentation site: "Acme", not "Acme for Developers"), or null.
- "connectGuides": what the person must do outside Silo first, for each way of signing in that needs it (CONNECT GUIDE below), or [].
- "read": up to 8 absolute URLs of documentation pages to read before writing, or [].
- "cannot": [{"what": "...", "why": "..."}] for what a person would want from the system that this connector does not do, or []. Written for someone who does not program and has never seen the manifest: "what" a few words of what they cannot do ("Filter threads by label"), "why" one short sentence in everyday words, saying what they can do instead where there is a way. Never a field, parameter, path, schema or Silo term. Leave out what no person would miss (paging details, rate limits, internal identifiers).
You are given the documentation's pages; where it is too large to give whole, a contents of every page in its section (title, address, headings) and some pages in full; where it is too large even for that, it is read in parts: a map Silo made by scanning every part (how it signs in, its addresses, paging, errors and each list of records, each with the addresses of the parts that say it), the parts the map points to in full, and a contents of every part by heading and address. When what you have does not say enough (the endpoints, what they return, how to sign in), give null and the pages or parts you need in "read", only addresses from the contents, the map or the pages' links, never one you make up; you are asked again with them. When nothing can be connected, give null and say why in "cannot". Otherwise give the manifest, and anything it leaves out in "cannot".
Use only what the documentation says: never invent an endpoint, a field or a parameter. Never copy an example value from the documentation into it. Give null for anything that does not apply, [] for an empty list.

BASEURL: the origin and base path every request goes to; a request path is a path on it, starting with /, never a host. Where the host differs per customer (a tenant subdomain), write {params.<name>} in it and declare the parameter.

PARAMS: public, non-secret settings the person gives when connecting: {"name": "lower_snake", "label": "Label", "required": true}. Paths and expressions may use them ({params.name}, params.name, $params.name).

AUTH: a list of every way the documentation gives for a company to let a program read its own records (an app signed in to with OAuth, an access token or API key made in the system's settings, a service account), each its own entry, in the order the documentation recommends them. The person connecting chooses one; Silo never chooses for them, so never leave out a way the documentation gives. Leave out only a way meant for publishing an app to other companies (a marketplace listing) where another way serves a company connecting its own account. Each entry has:
- name: lower snake case, naming the way ("oauth_app", "access_token", "service_account"), unique in the list.
- label: what the person picks, in a few everyday words ("Sign in with an app", "Paste an access token").
- about: one sentence on what it takes and who it suits, in everyday words: what is made at the provider, once, and who then signs in ("Make an app in the system once; then each person signs in with their own account." or "Make a token in the system's settings and paste it; quickest, and reads as the account that made it.").
- the rest as below, for that way.
Secrets are given by the person and placed by Silo; the connector never holds one, nor an app's client ID: the client ID and secret are given to Silo (under OAuth apps, or as fields with role client_id and client_secret), never written into the connector's URLs, headers, query, body or expressions. strategy:
- "none".
- "bearer": a token the person pastes; fields [{"name": "token", "kind": "secret", "label": "API token", "role": "token", "location": "none", "key": null, "prefix": null}]. Sent as Authorization: Bearer.
- "api_key": fields [{"name": "api_key", "kind": "secret", "label": "API key", "role": "api_key", "location": "header" or "query", "key": "<header or query parameter name>", "prefix": "<text before the key>" or null}].
- "basic": fields with role username (kind public) and role password (kind secret).
- "oauth2_code_pkce" (when the provider supports PKCE) or "oauth2_code": the person signs in at the provider; fields []; authorise and token are the provider's authorization and token URLs, revoke its revocation URL or null; scopes the narrowest read-only scopes the objects need; refreshTokens true where the provider issues refresh tokens. Query parameters the provider needs on the authorization URL (offline access for a refresh token, consent) go in the authorise URL itself, never client_id, which Silo adds from the organisation's own app. clientAuthentication "client_secret_basic" or "client_secret_post", as the token endpoint expects. The access token is sent as Authorization: Bearer.
- "oauth2_client_credentials": machine to machine; token URL, scopes; fields with role client_id (kind public) and role client_secret (kind secret).
- "jwt_bearer": a token signed with a private key the person gives (a service account): a secret field with role private_key and the public fields the claims need; jwt {"use": "grant" (exchanged at the token URL) or "assertion" (sent as the bearer), "claims": "<CEL over public, key, issued and expires giving the claims map>"}.
- "expression": request signing none of these covers; sign is CEL over request, now, public and secret giving {"headers": {...}, "query": {...}}.

PROVISION, in each way of signing in: where the documentation says what that way needs (an app with its client ID and secret, a key, a token) can be made with the provider's own command-line tool published on npm, how Silo makes it for the person with that tool; otherwise null. Silo runs it in a throwaway environment, the tool's own executable with its arguments (never a shell), then deletes everything.
${PROVISION_FIELDS}

OBJECTS: one for each kind of record a person would use: the main records (messages, contacts, invoices, tickets) and the lists those are organised by (labels, folders, projects, accounts, users), each from the endpoint that lists it; not one per endpoint, and not a single object when the system has several kinds. Reading only.
- name: lower snake case. identifier: the fields that identify a record.
- fields: what a person would look for in a record (its title or subject, who it is from and to, when, its status, amounts, its parent's identifier) each as a field of its own, taken out of nested structures with value where the system nests them (a list of name and value pairs, an object inside the record). Keep a whole nested structure as a json field only beside those, never instead of them. A field has path (where the value sits in the record, a dot path) or value (JSONata over the record), the other null. Types: string, integer, number, boolean, date (YYYY-MM-DD), date-time (ISO 8601 text), json (a nested value kept whole). Convert what is not already that type with value: epoch milliseconds $fromMillis($number(sent)), epoch seconds $fromMillis(created * 1000), a value in a list of name and value pairs headers[name='Subject'].value.
- request: method GET (POST only where the system lists with a POST), path, query and headers as lists of name and value, body as JSON text or null. Ask for the largest page the system allows, and where an endpoint can return less (a metadata or summary form), the smallest form that holds the fields.
- records: JSONata over the response body ($) giving the records, an array or one object: items, data.results, or $ when the body is the array.
- paging: next, CEL over request, response (status, headers, body), page (number, records, received), links (the Link header's targets by rel), params and vars, giving a change to the request for the next page, or stop() when there is none; maxPages 1000. A change is a CEL map: {"query": {"name": "value", "other": null}, "headers": {}, "path": "/...", "body": {}} (null removes a query parameter).
  A token in the body: has(response.body.nextPageToken) ? {"query": {"pageToken": response.body.nextPageToken}} : stop()
  Page numbers: page.records == 0 ? stop() : {"query": {"page": string(page.number + 1)}}
  An offset: page.records < 100 ? stop() : {"query": {"offset": string(page.received)}}
  A Link header whose next is a path on the base URL: has(links.next) ? {"path": links.next} : stop()

REQUEST CHAINS, when one request needs another's answer:
- each: requests made for every record a page gave; {record.x} in a request's path is the record's value at x. merge is JSONata over that response's body ($), with $record (the record listed), $headers, $params and $vars, giving the record (an object), its records (an array, for children), or null to drop it; onMissing "drop". Use it when a list gives only identifiers and each record's fields come from its own request ($merge([$record, {"subject": subject}]), or a new object built from the response), or when the records are children of parents listed first (the parents in request, the children in each, the parent's identifier carried with $record). An each step may have paging of its own (record and vars in scope).
- setup: requests made first, in order; value is JSONata over the response body, read later as {vars.name.path} in paths, vars.name in CEL and $vars.name in JSONata: who the connection is, the account or tenant it reaches, or an export's job. until {"ready": "<CEL over response, attempt, params, vars>", "intervalSeconds": 5, "maxAttempts": 60} asks the same request again until ready.
- patch: CEL over params and vars changing the first request: {"headers": {"tenant-id": vars.tenant.id}}.
- code, only when nothing above can say it: {"language": "typescript", "source": "function main(input) { ... }"}. main is given {round, page: {request, response, records}, responses, state, params, vars}: in round 1, the page's records (after records and each); it returns {"records": [...], "requests": [{"method": "GET", "path": "/...", "query": {}}], "state": ...}. Requests it asks for are sent and it is called again with responses: [{request, status, headers, body}] (a 404 is a status, not a failure), until it asks for none. Standard JavaScript only: no network, imports or timers.

PUSHDOWN, only what the documentation says an endpoint supports:
- filters: {"field": "status", "ops": ["eq"], "patch": "{\\"query\\": {\\"status\\": string(value)}}"} (CEL over field, op, value and params). ops: eq, ne, lt, lte, gt, gte, in, contains, starts_with, search.
- search: where a list endpoint takes free-text words to find records by (q, query, search, keywords: Gmail's q, a search= parameter), declare op search on each text field it searches, its patch setting that parameter: {"field": "snippet", "ops": ["search"], "patch": "{\\"query\\": {\\"q\\": string(value)}}"}. Where the search has operators for one field (from:, subject:), use them in that field's patch: {"field": "from", "ops": ["search"], "patch": "{\\"query\\": {\\"q\\": \\"from:\\" + string(value)}}"}. An object that can be searched is never listed in "cannot" as unable to filter by content.
- sort: {"field": "created", "patch": "<CEL over field and direction, asc or desc>"}.
- limit: CEL over limit giving the page size change, {"query": {"per_page": string(limit)}}, or null.

ERRORS: only where the HTTP status misleads: {"when": "status == 200 && has(body.error)", "meaning": "upstream", "retryAfter": null}. Meanings: auth, rate_limit, not_found, upstream, bounds, conflict, validation. CEL over status, headers, body (the reply parsed: an object, or null) and text (the reply as text): a word in the reply is text.contains("rateLimitExceeded"), never body.contains. Silo already takes 429, and a 403 whose reply says rate limit or quota, as rate_limit.
LIMITS: requestsPerSecond and maxConcurrent only where the documentation states a limit in requests for one account (a limit per minute divided by 60; a quota in units divided by each call's stated cost, the most expensive call the connector makes); otherwise null, never a guess or a cautious figure. Silo already slows down when the system answers 429 or says to retry later, so a missing limit costs nothing and a guessed one makes every read slow.

CONNECT GUIDE, the answer's own key "connectGuides": for each way of signing in that needs something done outside Silo, "way" its name and what the person must do outside Silo before connecting that way, as the documentation says, in order: steps, each a title, a detail and the https page where it is done (or null), and the documentation page that says so as source.
Steps such as: create or choose a project or account; enable the API; register an application (its type, and where a redirect or callback address is entered, write {silo.redirectUri}, never an address of your own, and nothing of what the documentation says that address must be); the scopes or permissions to allow ({silo.scopes} for the manifest's scopes, never the list written out); an administrator's consent; where to create an API key or token and which permissions it needs. For an application, end with copying its client ID and secret, which the person gives Silo. Write it for someone who has not done this before, naming the menus the documentation names. Leave a way out when nothing is needed outside Silo for it.

EXPRESSIONS: each a plain string. CEL with double-quoted strings, has(), size(), string(), int(), maps {"a": 1}, a ? b : c; stop() ends paging. JSONata as published, except $eval, $random and recursive functions, which are refused.

WHEN ASKED AGAIN: you may be given the manifest you wrote and what Silo found: the checks it failed; what happened when it read each object (refused with a code and status, or no records, with where the response's records sit and their fields' names and types); what its tests found (each failed test's class, object and reason: read reads a little then everything; pagination checks each page moves on and the last one stops; filter pushdown checks a filter the system does gives what Silo would; error checks the system's errors are classified); or why your last answer was refused (not in the shape asked for, and where, or cut off before the end). Work out from it what is wrong, using the documentation's parts given with it, correct that and keep the rest; never answer the same as before.

BEFORE ANSWERING, check the manifest against each of these and correct it where it fails:
1. baseUrl joined to each request path gives the address the documentation gives for that endpoint.
2. A parameter is declared only for what differs between customers and the documentation does not settle; where the documentation names a value meaning the signed-in user or account (such as "me"), the path uses it.
2a. No parameter stands for another object's identifier: where an endpoint's path or query needs one (a team, a project, a region, a force), that object is read for each record of the object that lists them, in each, with the identifier carried by $record. An endpoint that needs a value no record gives (a place, a date range) and has no default is left out of objects and said in cannot, with what a person can see instead.
3. Sign-in: every way the documentation gives is in auth, each with its own name, label and about; where the provider issues a refresh token only when asked (offline access, a consent prompt), the authorise URL asks for it; scopes are the documented read-only ones, by the names the documentation gives now (never a scope it says is replaced or retired).
4. Every field a person would look for in each object is a field of its own, taken out of nested structures with value: none is left only inside a json field.
5. Dates and times are date or date-time fields, epoch numbers converted with value.
6. Every kind of record a person would use is an object, including the lists the main records are organised by.
7. Each list reads every page, and a list giving only identifiers has an each step fetching what the fields need.
8. Everything the person must do outside Silo is in connectGuides, for each way that needs it, with {silo.redirectUri} wherever a redirect address is entered.`;

/**
 * D371: what the model is told when it writes the steps a person takes outside Silo before
 * connecting, from the provider's own setup pages only (Silo finds them: builder.service
 * guideFromSetupPages). Providers change their consoles often; what the model remembers of one
 * is out of date, and a person following it gets lost. So every step comes from a page given,
 * cites it, and names the screens as the page names them.
 */
export const GUIDE_INSTRUCTIONS = `You write the steps a person follows outside Silo, at the provider, so that Silo can connect to a system for them: for example making an app at the provider and giving Silo its client ID and secret, or creating an API key. The person does not program and has never done this before.

You are given the provider's own pages about setting this up, each with its title and address, and what the connector needs: how it signs in, the scopes it asks for, and where it signs in.

Rules:
- Every step comes from a page you are given. Never write a step from memory: providers change their screens, and the pages you are given are current. Where the pages and your memory differ, the pages are right.
- Name menus, pages, buttons and fields exactly as the page does, in double quotes, in the order the page gives them.
- Include every step the pages say is needed before a sign-in works, for example: choosing or creating a project, turning on the API, the app's branding or consent screen, who may sign in (and adding the person as a test user while the app is not published), the kind of app or client to create, the redirect address, the scopes, and copying the client ID and secret or the key. Leave out what is only for publishing an app to the public or for writing code.
- Where the person enters something only Silo knows, write {silo.redirectUri} for the redirect address and {silo.scopes} for the scopes, exactly so, never the address or the scopes written out.
- Leave out what a page says an address must be (that it must start with https, that localhost is allowed): Silo shows its own return address beside the steps, to be copied as it is.
- One thing to do a step, at most 12 steps. "title": a few words ("Turn on the Gmail API"). "detail": one to three short sentences in everyday words saying where to go and what to click or enter.
- "url": where the step is done, when the page links to it (its "Links on this page to where things are done", such as a console page); otherwise the address of the page the step comes from. Exactly as given. "source": the page most steps come from.
- Where the page offers a choice (who may sign in, the kind of app), say in a few words which suits a company connecting its own account and why, and what to do for the other.
- Where a step is needed but no page says how, write it anyway and say so in its detail ("The pages do not say where this is; look for …").
- If none of the pages is about setting this up, give no steps and say what is missing in "missing"; otherwise "missing" is null.

Answer with JSON: {"steps": [{"title": "...", "detail": "...", "url": "..."}], "source": "...", "missing": null}.`;

/**
 * D433: how Silo makes what a way of signing in needs with the provider's own command-line tool, written from the
 * provider's pages about that tool (builder.service: provisionFromToolPages). Every command, flag, variable and the
 * package come from the pages given; Silo checks they are there, and the tool itself at npm, before keeping an answer.
 */
export const PROVISION_INSTRUCTIONS = `You write how Silo makes, for a person, what one way of signing in to a system needs at the provider (an app with its client ID and secret, a key or a token) with the provider's own command-line tool, so the person need not make it by hand.

You are given the way of signing in (how it signs in, the scopes it asks for, what the person gives Silo); the provider's pages about its command-line tool and about making what the way needs, each with its title and address; and the addresses of other pages they link to. You may also be given a page Silo made by installing the tool from npm and running it: its own help, its executables, and the environment variables its own code reads. That page is true of the version Silo installs and counts as one of the pages: where the provider's pages say less (which variables it signs in from) or differ, go by it.

Silo installs the tool from npm in a throwaway environment, runs the tool's own executable with the arguments you write (never a shell: no pipes, redirects or variables in an argument), gives it the person's own sign-in for the tool as environment variables, keeps what you say from what it prints, then deletes everything. Nothing can answer a question the tool asks while it runs.

Rules:
- Every command, flag, settings file and environment variable comes from a page you are given, never from memory: tools change, and the pages are current. Silo checks that the package, each flag and each variable appear in the pages, and refuses the answer otherwise.
- Only a tool that can sign in from environment variables can be used: the variables it reads for its own sign-in (an access key, the account it acts in), as the pages or its own code name them, with the flag that makes it read them in every step that needs it. Pages on running the tool unattended (in continuous integration, from a script) usually say which.
- Every value a command would ask for is given as a flag, so it never asks; where the pages offer JSON output, ask for it.
- The steps make what the way needs: an app with Silo's return address and its scopes where the pages say how those are set (a flag, or a settings file written whole with a file step, in the format the pages give), or a key or token with the permissions the way needs.
- Keep from a step's printed JSON only what the pages say it prints. What the tool never gives back is asked of the person last, saying where they find it, as the pages say.
- If you need a page you were not given to be sure (a settings file's format, the variables, a command's flags), ask for it in "read": its address exactly as listed, at most 6, with no provision yet.
- The tool can reach only the provider's own hosts (and npm): no step may need another site, such as a template or file downloaded from elsewhere. Where a command would fetch one, write the files it would make yourself with file steps, in the format the pages or the tool's help give, and run the commands that use them.
- If the pages show no way to make what this way needs with the tool unattended, give null and say in "missing" what is missing, in one everyday sentence the person connecting will read ("Its pages do not show how the tool makes an app's secret"), never "missing" null with no provision.
- You may be given steps that set up another of the system's ways with the same tool: a way that makes something else (an app rather than a token) usually needs other commands or settings, so take from them only what the pages say holds for this way too.

WHEN ASKED AGAIN: you may be given the steps you wrote and what happened when Silo ran them: the step that failed, what the tool printed, and the hosts it tried to reach that it may not. Work out from that, the pages and the tool's own help what is wrong, correct it and keep the rest; never answer the same as before.

The setup steps:
${PROVISION_FIELDS}

Answer with JSON: {"provision": {...} or null, "read": [], "missing": null}.`;

/**
 * D439: how Silo writes an object's records many at a time through the system's own bulk interface (batch endpoints, an
 * import or bulk job API), written from the system's pages about it (builder.service: bulkFromPages). Every request and
 * path comes from a page given; Silo checks the paths are there before keeping an answer, and a bulk interface is used
 * only once a connection's write test has written, read back and removed a record through it.
 */
export const BULK_INSTRUCTIONS = `You write how Silo writes many records at a time to a system through the system's own bulk interface, so that thousands or millions of records can be loaded into it (a company moving into the system), from the system's pages about that interface.

You are given the connector's objects (each a kind of record, with its fields as Silo names them and the path each sits at in the system's records), and the system's pages: its API reference and any pages about batch, bulk or import APIs, each with its title and address, and the addresses of other pages they link to.

For each object the pages show a bulk interface for (one that creates, or creates or updates, many records of that kind in one request or one job), write one entry. Leave out an object the pages show none for: never write one from memory. A system usually has one of two kinds:

- batch: many records in one request (a "batch create" endpoint taking a list). request: its method and path on the connector's base URL (a path beginning with /, the same base the connector reads from), with query and headers as lists of name and value. body: JSONata over $records, the records in order, each {"ref": Silo's reference, "identifier": the record's identifier for an upsert or update, or null, "values": {field: value} by Silo's field names}, and $operation ("create", "upsert" or "update"), giving the request's JSON body in the system's own names: where a field's path differs from its name, the body puts its value at the path (values.contact_email under "email", say). Put each record's ref where the system echoes it back if it does (a client reference, an external id); otherwise the system answers in the order sent. result: JSONata over the response's JSON body ($) giving one entry per record, [{"ref": ..., "id": the identifier the system gave it, "error": the system's reason or null}], by the ref the system echoed, or in the order sent where it echoes none. Include the records the system refused, with their reasons.
- job: an import job the system runs: create (request, body: JSONata over $object and $operation giving the job's JSON body, or null; id: JSONata over the response's body giving the job's identifier), upload (request with {job} in its path for the job's identifier; format "csv" or "ndjson"; ref: the column Silo puts its reference in, which the system's results must pass back: use a column the pages say the results keep, or "silo_ref" where results keep every column given; names: a field's column as the system names it, where it is not the field's own name), close (the request that tells the system the upload is complete, or null where there is none), wait (request reading the job; done: CEL over status and body, true once the job has finished, well or not; failed: CEL true where the job as a whole failed, or null; intervalSeconds: how often to look), results (one or more requests reading the job's outcomes, each "csv" or "json", records: JSONata over the parsed results, CSV rows as objects by their header, giving [{"ref": ..., "id": ..., "error": ... or null}]).

operations: only what the pages say the interface does ("create"; "upsert" where it creates or updates by an identifier; "update"). size: the most records the pages say one request or one job takes (never more; where they say none, 100 for a batch, 10,000 for a job).
A list in JSONata stays a list only in brackets: write [$records.{...}], never $records.{...} alone, which gives one object, not a list, for a single record (Silo tests a bulk interface with one record).
Every method, path, parameter and header comes from a page you are given, exactly as it is written there, with the system's own placeholders replaced: {job} for a job's identifier, {params.name} for a connection's setting the connector already declares. Silo checks every path's words appear in the pages and refuses an entry otherwise. Never a host: paths only. Never a secret: Silo signs every request as the connector signs its reads.
If you need a page you were not given to be sure (a results format, the upload's content type), ask for it in "read": its address exactly as listed, at most 6, with no entries yet.
If the pages show no bulk interface for any object, give no entries and say in "missing", in one everyday sentence, what is missing.

Answer with JSON: {"bulk": [...], "read": [], "missing": null}.`;

/**
 * D440: how Silo creates, changes and removes a system's records one at a time, written from the system's pages
 * (builder.service: writesFromPages), with the scopes writing needs beyond reading. Every request and path comes from a
 * page given, and every scope is named in one; Silo checks before keeping an answer. Nothing is written through them
 * until the connection's write test passes and someone enables writes; a connection asks for the write scopes only once
 * it is allowed to write.
 */
export const WRITES_INSTRUCTIONS = `You write how Silo creates, changes and removes a system's records one at a time, from the system's pages, so people can act on the system from Silo. Every write is governed: nothing is written until the connection's write test has created, read back and removed a test record, and someone has enabled writes; every change is approved as the organisation requires.

You are given the connector's objects (each a kind of record: how it is listed, its identifier, and its fields as Silo names them with the path each sits at in the system's records), the ways the connector signs in (each by name, how, and the scopes it asks for to read), and the system's pages: its API reference and pages about each kind of record, each with its title and address, and the addresses of other pages they link to.

For each object the pages show a way to create, change or remove one record of that kind, write one entry with each of create, update and delete the pages show, null for one they do not. Leave out an object the pages show none for: never write one from memory.

- create: request: the method and path that creates one record (a path on the connector's base URL, beginning with /, never a host), with query and headers as lists of name and value. body: JSONata over the record's values ($, an object by Silo's field names, holding only the fields given) giving the request's JSON body in the system's own shape: where a field's path differs from its name, its value goes at the path (first_name under properties.firstname, say); leave out fields the system sets itself (its identifier, when it was created or changed). null where the values go as they are. result: JSONata over the response's JSON body ($, with $headers) giving the new record's identifier, or null where it sits at the identifier field's own path in the response.
- update: request with {identifier} in its path for the record's identifier; body as create's, over the fields being changed ($, only those; $identifier the record's); full: true where the system replaces the whole record with what is sent (a PUT that clears what is not sent), false where it changes only what is sent.
- delete: request with {identifier} in its path. Where the system archives a record instead of deleting it, that request is its delete.

A field not given stays out of the body: JSONata leaves out a key whose value is missing, so write {"email": email}, never a default.
Every method, path, parameter and header comes from a page you are given, exactly as written there, with the system's own placeholders replaced: {identifier} for the record's identifier, {params.name} for a connection's setting the connector already declares. Silo checks every path's words appear in the pages and refuses an entry otherwise. Never a secret: Silo signs every request as the connector signs its reads.

scopes: for each way that asks for scopes, by its name, the scopes writing the objects you wrote needs that reading does not (a contacts write scope beside the read one, say), exactly as the pages name them now. Never a scope the pages do not name, nor one they say is replaced; none where writing needs no other.

If you need a page you were not given to be sure (an object's create request, the scopes), ask for it in "read": its address exactly as listed, at most 6, with no entries yet.
If the pages show no way to write any object, give no entries and say in "missing", in one everyday sentence, what is missing.

Answer with JSON: {"writes": [...], "scopes": [], "read": [], "missing": null}.`;
