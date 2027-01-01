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
the operator's gcloud token, on the laptop's loopback only. `mac.sh down` deletes it.

## Checked

- `app/server/tests/config/manifests.test.ts`: every process starts with the configuration the rendered manifests give
  it, and every service is reached by its own name with its own identity in its process's certificate.
- `app/server/tests/db/bootstrapCell.test.ts`: the database bootstrap gives each login its own password and only its roles.
