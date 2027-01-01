# The pilot host (ENG-866)

Silo for pilots and self-serve at launch, on one machine until revenue pays for the full cell (decision 1 Jan 2027). It
is a real commercial cell in production mode: the cell's own manifests and image, on single-node k3s, with the rules a
cell keeps (TLS to every store, mTLS between processes, Cloud KMS, sandboxed code in its own namespace).

## What runs

| Part | Where |
| --- | --- |
| The cell's services, grouped into 11 processes by database login (`SILO_SERVICES`) | `deploy/k8s/overlays/pilot/processes.json` → `processes.yaml` (generated) |
| Postgres with pgvector, Redis, NATS JetStream, each over TLS from the cell's CA | `deploy/k8s/overlays/pilot/stores.yaml`, `shared/infra.yaml` |
| The gateway on 443, its certificate from Let's Encrypt (or self-signed on a laptop) | `deploy/k8s/overlays/pilot/edge.yaml` |
| Models: Gemini on Vertex AI in London (Claude on Vertex AI's eu once its quota is granted) | `deploy/k8s/overlays/pilot/routes.json` |
| The sandbox runner (no container tier yet) | from `app/server/src/infra/sandboxPods.infra.ts`, by the installer |
| The Pwned Passwords dataset, on the machine's disk | `breachList.mjs`, run once by the installer |

Left out, each with its reason in `processes.json`: the Warehouse and Silo's own BigQuery, fleet-control (no global tier
yet), the staff console (until the staff Google sign-in exists, ENG-750), the OpenTelemetry collector and the Data Silo.

## Installing and updating

```sh
cd app/server && npm run image:server            # the image (pushed where the host pulls from, by its digest)
node deploy/pilot/install.ts <values> [--supplied <suppliers' keys>]
```

The installer is safe to run again; an update is the same command with the new image. It makes the cell's own secrets
once and keeps them in the cluster (`silo-pilot-master`), never printing them or writing them to disk, runs the database
bootstrap and migrations as Jobs from the release's image, registers the cell and its key, and restarts a process only
when what it reads changed. Values are listed at the top of `install.ts`; the suppliers' keys file (never committed)
holds `payments-api-key=…`, `payments-webhook-secret=…`, `smtp-password=…` and the rest as they are given.

## Proving it on a laptop

`deploy/pilot/mac.sh up <values>` (from `mac.values.example`): k3d with a local registry, the same installer, the
gateway at https://localhost:8443. `metadataStandIn.mjs` stands in for the host's metadata server, handing the cluster
the operator's gcloud token, on the laptop's loopback only. Mail goes to Mailpit in the cluster (`macMail.yaml`), which
keeps it and delivers none: `kubectl --context k3d-silo-pilot -n silo port-forward svc/mail 8025`. `mac.sh down`
deletes it all. It needs the Cloud KMS key ring `silo-pilot` (keys `kek`, `import`) and the `silo-pilot-proof-*`
buckets in silo-507520, made for it on 1 Jan 2027.

Proven on 1 Jan 2027: every process but billing starts (billing needs the payment provider's keys, test or live); a
sign-up's verification mail reaches the relay over STARTTLS with a link to the gateway's address; the sign-up completes
(the organisation awaits payment, its checkout started again once billing runs); sign-in, the session and a wrong
password behave; the credential service's Cloud KMS round trip passes at start. Idle, the containers hold about 1.8 GiB
and the k3s node about 4.4 GiB, so the host needs 8 GB, not 4.

What the first bring-up found, now fixed for every install:

- Kubernetes gives a pod `<SERVICE>_PORT=tcp://…` for every Service in its namespace; `gateway-public` set
  `GATEWAY_PUBLIC_PORT` over the cell's own. Every Deployment now has `enableServiceLinks: false`, and the manifests test
  adds those variables wherever a pod does not turn them off.
- Redis must keep nothing on disk (spec 8.3, checked by every process at start): no AOF, no RDB, no volume.
- k3s's Traefik holds 443 unless told not to (`HelmChartConfig` in `edge.yaml`); it keeps 80 for Let's Encrypt.
- A model route's timeout must be below `HTTP_REQUEST_TIMEOUT_MS`: 300 s for model-gateway and connect, as a local Silo
  runs them; the manifests test checks every route.
- The Fleet agent's rights are not made (fleet-control is left out); the import key's URI names its version.
- Installer Jobs wait for Postgres to answer: a new pod's address reaches k3s's network policy a moment after it starts.

## Checked

- `app/server/tests/config/manifests.test.ts`: every process starts with the configuration the rendered manifests give
  it, and every service is reached by its own name with its own identity in its process's certificate.
- `app/server/tests/db/bootstrapCell.test.ts`: the database bootstrap gives each login its own password and only its roles.
