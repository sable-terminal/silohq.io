# Platform architecture

## In one paragraph

Silo is one platform deployed as a set of sealed cells. Each cell runs the whole product: about
sixty services grouped by the three layers (source, ontology, operational), four planes of state,
two message buses, and tunnels to Silo Agents inside customer networks. A small global tier outside
every cell routes logins, delivers releases and reports status, and holds no customer data.
(Master specification, chapters 5 to 9.)

## Technology

| Part | Technology |
|---|---|
| Services | Node.js (24 or later) and TypeScript, run directly (erasable syntax only); Express; Zod for every body crossing a service boundary, checked on both sides |
| Control plane | PostgreSQL with pgvector, through PgBouncer in transaction mode; row-level security forced on every tenant table; `pg` with no ORM |
| Data and state planes | Redis (separate instances by role), never persisted to disk |
| Buses | bus-live on NATS core (value-carrying deltas, not persisted); bus-durable on Pub/Sub (commercial) or NATS JetStream (sovereign, self-managed) for audit, metering and control, never values |
| Storage plane (opt-in) | Capture in Postgres, the Warehouse and Import tables in BigQuery (commercial), files in object storage (GCS, or S3-compatible) |
| Keys | Envelope encryption; Cloud KMS (commercial), a UK HSM over PKCS#11 (sovereign), a customer HSM (on premises); Vault for local development only |
| Web client | Next.js 16 and React 19 as a static export, served by the gateway at the cell's own origin |
| Silo Agent | One static Go binary in the customer's network |
| Models | Through the model gateway only (see Intelligence and reasoning) |

## The three layers and their services

- **Source layer**: connect-registry, connect-runtime (with the protocol engines), credential,
  oauth, discovery, change-stream, connector-builder, visual-builder, schema-inference,
  conformance, connector-maintenance, catalogue, pushdown-compiler, expression-evaluator.
- **Ontology layer**: ontology, resolution, compile, planner, executor, state-plane, search,
  lineage.
- **Operational layer**: actions, approvals, revert, recognition, simulation, scheduler, studio,
  workspace, render, files, notify, fde-orchestrator.
- **Cross-cutting**: gateway, auth, policy, admin-portal, model-gateway, audit, metering, billing,
  the Siloes services (capture, import, warehouse, index), outbox relay and maintenance.
- **Global tier**: directory, fleet-control, status.

The full list, with each service's job, is `docs/siloServiceCatalogue.doc.md`; `src/app.ts`
lists all 61 Node services. The Silo Agent is a separate program in `agent/`.

## The planes

| Plane | Store | Holds | Persistence |
|---|---|---|---|
| Control | pg-control | Metadata, sealed credentials, policy, ontology, mappings, markings, lineage, audit (references and counts), receipts | Persistent |
| Data | redis-data | Query results in flight | Never on disk; expires |
| State | redis-state | Live object state for subscribed sets | Never on disk; expires |
| Storage | Capture, Warehouse, Import, Object Index, files | Siloes | Opt-in per purpose; compiled out of the sovereign build by default |

The cell schema is one migration (`app/server/src/db/migrations/0001Initial.migration.sql`):
16 schemas and 451 tables on 12 December 2026, every range-partitioned table with a default
partition. It is edited in place until a cell first applies it; after that, changes are new
numbered migrations.

## Request paths

**A question** (spec 5.4):

gateway → auth (session) → policy (the person's vocabulary) → compile → model-gateway → compile
(schema and reference checks) → planner → policy (plan check) → metering (charge) → executor →
connect-runtime → credential or agent → source → executor (merge, resolve, bound) → lineage →
redis-data → client

The vocabulary is built before any model call, so a field the person may not see is never named to
the model. A plan naming anything not offered is refused. Results beyond bounds are refused, not
cut short. Every value carries its source, field path and connector version.

**A live clone** (spec 5.5): the client subscribes over WebSocket; viewers with the same effective
permissions share one group; state arrives from change streams (webhooks, CDC through the agent,
or polling where allowed) into redis-state and out over bus-live. Nothing is written to disk.

**An Action** (spec 5.6; see Governed execution): intent → policy gate → prior state → plan →
preview → approval → signed execution grant → execution per connection → read-back → receipt and
audit in one transaction → undo available.

**Slow work** (4 December 2026): anything that can take long (Ask answers, connector builds,
scans, loads) is a background job in `platform.background_jobs`. The route answers at once with a
working record; the owning service's worker claims the job, runs it as the person who asked, with
permissions re-checked live, and notifies when it ends.

## The service shell

Every service runs in the same shell (`src/process.ts`, `src/middleware/`,
`src/infra/serviceClient.infra.ts`):

1. **Caller**: checked by mTLS workload identity (`spiffe://<cell>/service/<name>`) against the
   contract's allowed callers.
2. **Context**: organisation, membership, principal and user, set in the database session.
3. **Validation**: parameters, query and body against the contract; refusals name paths, never
   values.
4. **Idempotency**: a keyed operation claims its key; a retry replays the result by reference.
5. **Handler**, under a timeout; **response** validated before it is sent.

One error shape everywhere: `{ error: { category, code, message, retryable, retryAfterSeconds?,
details?, issues? } }`.

## Rules the build enforces

`app/server/tests/architecture/` fails the build when:

- an import points up the layers (`utils ← config ← infra ← repos ← services ← middleware ←
  controllers, workers ← routes`);
- SQL for Silo's databases appears outside models and repos, or customer SQL is built without the
  SQL builder;
- code names a provider or branches on one (connections are data);
- an endpoint has no caller (invariant 12);
- a service reads a connection's manifest without the connection's own choices applied;
- anything but the credential service opens, seals or re-wraps a secret.

Other rules are enforced at run time: the process refuses to start on bad configuration; no record
value reaches a log or the durable bus; every Redis key belongs to a declared keyspace with a TTL
and a size bound.

## Sources

Master specification chapters 5 to 9; `app/server/README.md`; `app/server/src/db/README.md`;
`docs/siloBackgroundWork.doc.md`.
