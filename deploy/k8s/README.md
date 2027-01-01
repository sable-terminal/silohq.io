# A Silo cell on Kubernetes (ENG-753, GC2)

The manifests for one cell. They are made from the services the build defines, so they cannot drift from the code:
`generate.ts` loads every service's definition (`app/server/src/app.ts`) and writes a Deployment, Service,
PodDisruptionBudget, certificate and NetworkPolicy for each, with the secrets its declared needs call for.

| Part | Where |
| --- | --- |
| Every service: Deployment (label `silo.io/service`, spread across zones), Service on the mTLS port 8080, PDB, cert-manager certificate (`spiffe://<cell>/service/<name>`), NetworkPolicy | `base/services/`, generated |
| What each kind of process may read from Secret Manager, as files | `base/secrets.yaml`, generated |
| Kubernetes service accounts, bound to the Google ones by Workload Identity | `base/serviceAccounts.yaml`, generated |
| The cell's private CA, the Fleet agent's permissions, default-deny ingress, the cell's settings, NATS (JetStream) and the OpenTelemetry collector | `shared/` |
| The four deployments | `overlays/` |

## The four deployments

| Overlay | Deployment (docs/siloDeployments.doc.md) | What differs |
| --- | --- | --- |
| `gke-public` | Shared cloud, dedicated cloud (and VPC-to-VPC, a private link per organisation on either) | Google's global HTTPS load balancer with Cloud Armor; the agent endpoint on a regional TCP load balancer |
| `gke-private` | Dedicated cloud reached only privately (D-25) | An internal load balancer, and Private Service Connect into the customer's VPC; `SILO_PRIVATE_INGRESS=true` |
| `on-site` | Self-managed, on the customer's Kubernetes | The cluster's own Secrets, the customer's HSM, their storage class, and their ingress on 443 (operations doc, section 10) |

The cell's kind (`commercial` or `dedicated`) is a value in `cell.env`, not an overlay.

## Making and installing a cell's manifests

1. **Generate** after any change to the services: `cd app/server && node ../../deploy/k8s/generate.ts`.
2. **Values:** `cell.env`, one `NAME=value` a line, from `deploy/gcp/cell`'s outputs: `PH_CELL_ID`, `PH_CELL_KIND`, `PH_RESIDENCY`,
   `PH_PROJECT_ID`, `PH_GATEWAY_HOST`, `PH_KMS_IMPORT_KEY_URI`, `PH_KMS_DIRECTORY_KEY_URI`, `PH_CELL_NETWORKS`, `PH_AGENT_ADDRESS`. `gke-private`
   adds `PH_CUSTOMER_PROJECT`; `on-site` adds `PH_REGISTRY` and `PH_STORAGE_CLASS`.
3. **Render:** `deploy/k8s/render.sh gke-public cell.env > cell.yaml`. It refuses while any value is missing.
4. **Install, in this order:**
   1. cert-manager (the cluster's add-on or its release manifest).
   2. The sandbox: `SERVER_IMAGE=… COMPUTE_PYTHON_IMAGE=… COMPUTE_TOOLCHAIN_IMAGE=… node src/scripts/sandboxManifests.script.ts | kubectl apply -f -`.
   3. The browser namespace: `node src/scripts/browserManifests.script.ts | kubectl apply -f -`.
   4. The migration Secret, straight from Secret Manager, never written to a file:
      `kubectl -n silo create secret generic silo-migrate --from-literal=url="$(gcloud secrets versions access latest --secret=silo-<cell>-db-svc_maintenance)"`.
   5. `kubectl apply -f cell.yaml`.
   6. The first release through fleet-control (GC4): it sets every Deployment's image by digest, runs the migration
      Job and keeps the release ConfigMaps.

## The pilot host

`overlays/pilot` runs the same services on one machine (ENG-866; `deploy/pilot/README.md`), grouped into processes by
`overlays/pilot/processes.json`, which `generate.ts` turns into `processes.yaml` and `secrets.json`. Making it run found
what the cell's manifests lacked, now fixed here for every overlay: `SILO_RESIDENCY` and `SILO_BUILD_TARGET`, NATS over
TLS (production refuses `nats://`), the sandbox runner's address (it serves plain HTTP in its own namespace), and the
cell's two signing keys (execution grants and discovery scans, also made by `deploy/gcp/cell/secrets.tf`).

## Checked, and not yet

- **Checked (31 Dec 2026):** all three overlays build with `kubectl kustomize` (gke-public 337 objects, gke-private
  336, on-site 324); a test cell renders with every value filled.
- **Not yet:** the whole cell running on a local cluster (kind), with mTLS on, migrations applied by the Job and the
  connect flow test passing against it. That is GC2's "done when". It needs 59 processes, so it runs with services
  grouped into a few processes (`SILO_SERVICES`) on a machine with more memory than the development laptop has free.
- **Decided later:** PgBouncer. Processes reach Cloud SQL's private address directly; a pooler goes in front when
  connection counts call for it (`max_connections` is 1,000).
