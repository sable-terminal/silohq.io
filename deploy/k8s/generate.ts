// Kubernetes manifests for a Silo cell (ENG-753, GC2), made from the services the build defines, so they never
// drift from the code: one Deployment per service (fleet-control rolls them by the label silo.io/service, one
// zone first), its Service on the mTLS port, its certificate naming spiffe://<cell>/service/<name>, its
// NetworkPolicy, and the secrets its declared needs call for, mounted as files (readSecret reads NAME_FILE).
//
//   cd app/server && node ../../deploy/k8s/generate.ts      writes deploy/k8s/base/ and overlays/pilot/processes.yaml
//
// The overlays (overlays/<deployment>) set what differs between the deployments (docs/siloDeployments.doc.md).
//
// The pilot host (ENG-866) runs the same services on one machine, grouped into a few processes by
// overlays/pilot/processes.json (SILO_SERVICES): each group one Deployment, one certificate naming every service it
// hosts (middleware/caller.middleware.ts takes the one a contract lists), and a Service per service name, so every
// service is still reached at https://<service>:8080. A group shares one database login, so no service gains a
// privilege it lacks in a cell; the generator refuses a group that would mix logins, and a cell service that is in no
// group and not left out with a reason.

import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, '../../app/server');
const require = createRequire(join(server, 'package.json'));
const YAML = require('yaml') as { stringify: (value: unknown, options?: object) => string };
const { SERVICE_MODULES } = await import(join(server, 'src/app.ts')) as { SERVICE_MODULES: Record<string, () => Promise<{ needs: unknown }>> };

const NS = 'silo';
const SERVICE_PORT = 8080;

// Not run in a cell: the global tier (GC4) runs these; fleet-control runs in a cell as its agent.
const GLOBAL_ONLY = new Set(['directory', 'status']);

// The Google service account each kind of process acts as (deploy/gcp/cell gke.tf, locals.workloads).
const WORKLOAD: Record<string, string> = {
  credential: 'credential', files: 'files', 'siloes-import': 'siloes', 'siloes-capture': 'siloes', siloes: 'siloes',
  'model-gateway': 'model-gateway', 'outbox-relay': 'workers', maintenance: 'workers', 'tenant-migrations': 'workers',
  'org-export': 'workers', 'warehouse-provisioner': 'warehouse-provisioner', 'fleet-control': 'fleet-agent',
};
// The database login each service uses (src/db/scripts/bootstrapLocal.script.ts LOCAL_SERVICE_LOGINS).
const LOGIN: Record<string, string> = {
  auth: 'svc_auth', credential: 'svc_credential', audit: 'svc_audit', 'model-gateway': 'svc_model_gateway',
  'outbox-relay': 'svc_outbox_relay', maintenance: 'svc_maintenance', billing: 'svc_billing',
};
// Secrets from other companies' accounts (deploy/gcp/cell secrets.tf, locals.supplied), by the service that reads them.
const SUPPLIED: Record<string, Record<string, string>> = {
  billing: { PAYMENTS_API_KEY: 'payments-api-key', PAYMENTS_WEBHOOK_SECRET: 'payments-webhook-secret', LEDGER_CLIENT_SECRET: 'ledger-client-secret', LEDGER_WEBHOOK_KEY: 'ledger-webhook-key' },
  notify: { SMTP_PASSWORD: 'smtp-password', APNS_PRIVATE_KEY: 'apns-private-key', FCM_SERVICE_ACCOUNT_KEY: 'fcm-service-account-key', WEB_PUSH_VAPID_PRIVATE_KEY: 'web-push-vapid-private-key' },
  'model-gateway': { WEB_SEARCH_API_KEY: 'web-search-api-key' },
  'admin-portal': { ADMIN_PORTAL_IDP_CLIENT_SECRET: 'admin-portal-idp-secret' },
  credential: { AGENT_CA_KEY: 'agent-ca-key' },
  'connect-runtime': { AGENT_ENDPOINT_TLS_KEY: 'agent-endpoint-tls-key' },
};
// Keys the cell makes for itself (deploy/gcp/cell secrets.tf, locals.signing), by the service that reads them: actions
// signs every write the Silo Agent makes and discovery every scan it runs (spec 10.4, 10.5); connect-runtime hands the
// public halves to agents, which check each one.
const OWN: Record<string, Record<string, string>> = {
  actions: { EXECUTION_GRANT_KEY: 'execution-grant-key' },
  discovery: { DISCOVERY_SCAN_KEY: 'discovery-scan-key' },
  'connect-runtime': { EXECUTION_GRANT_PUBLIC_KEY: 'execution-grant-public-key', DISCOVERY_SCAN_PUBLIC_KEY: 'discovery-scan-public-key' },
};
// Public listeners, each behind its own load balancer (deploy/gcp/cell edge.tf).
const PUBLIC: Record<string, { name: string; port: number }[]> = {
  gateway: [{ name: 'public', port: 8443 }],
  'connect-runtime': [{ name: 'agents', port: 8443 }],
};
const REPLICAS: Record<string, number> = { gateway: 3, auth: 3, credential: 3 };

type Needs = { postgres?: string[]; redis?: string[]; bus?: string[] };
async function needsOf(name: string): Promise<Needs> {
  const definition = await SERVICE_MODULES[name]!();
  const needs = definition.needs as Needs | ((config: unknown) => Needs);
  // Two services decide from configuration; in a cell: admin-portal reads the replica, fleet-control is the agent.
  if (typeof needs === 'function') {
    return name === 'admin-portal' ? { postgres: ['control', 'report'], redis: ['session', 'data'] } : {};
  }
  return needs;
}

const secretFile = (secret: string) => `/var/run/silo/secrets/${secret}`;
const header = '# Generated by deploy/k8s/generate.ts. Do not edit; run it again.\n';
const toYaml = (items: unknown[]) => `${header}${items.map((i) => YAML.stringify(i, { lineWidth: 0 })).join('---\n')}`;

// One process: the services it hosts (the first is its identity), and how this deployment runs it.
interface Process { name: string; services: string[] }
interface Shape {
  /** The label its pods carry and its Services select on. */
  selectorLabel: 'silo.io/service' | 'silo.io/process';
  replicas: (p: Process) => number;
  /** Spread across zones (a cell) or not (one machine). */
  spread: boolean;
  pdb: boolean;
  resources: (p: Process) => object;
  serviceAccount: (p: Process, workload: string) => string;
  /** The secrets volume: Secret Manager through the CSI driver (a cell), or a cluster Secret (one machine). */
  secretsVolume: (p: Process, workload: string) => object;
}

interface Built { items: unknown[]; workload: string; secrets: Set<string>; onSite: unknown }

async function build(p: Process, shape: Shape): Promise<Built> {
  const needs = await Promise.all(p.services.map((s) => needsOf(s)));
  const logins = new Set(p.services.filter((s, i) => (needs[i]!.postgres ?? []).includes('control')).map((s) => LOGIN[s] ?? 'svc_app'));
  if (logins.size > 1) throw new Error(`process ${p.name} mixes database logins (${[...logins].join(', ')}); split it`);
  const login = [...logins][0] ?? 'svc_app';
  const workload = WORKLOAD[p.services[0]!] ?? 'app';
  const single = p.services.length === 1;
  const env: { name: string; value: string }[] = [
    { name: 'SILO_SERVICE', value: p.services[0]! },
    ...(single ? [] : [{ name: 'SILO_SERVICES', value: p.services.join(',') }]),
    { name: 'HTTP_PORT', value: String(SERVICE_PORT) },
    { name: 'SERVICE_TLS_CERT_FILE', value: '/var/run/silo/tls/tls.crt' },
    { name: 'SERVICE_TLS_KEY_FILE', value: '/var/run/silo/tls/tls.key' },
    { name: 'SERVICE_TLS_CA_FILE', value: '/var/run/silo/tls/ca.crt' },
  ];
  const secrets = new Set<string>(['identifier-hash-key']);
  const set = (name: string, secret: string) => {
    if (env.some((e) => e.name === name)) return;
    secrets.add(secret);
    env.push({ name, value: secretFile(secret) });
  };
  set('IDENTIFIER_HASH_KEY_FILE', 'identifier-hash-key');
  const targets = new Set(needs.flatMap((n) => n.postgres ?? []));
  if (targets.has('control')) set('PG_CONTROL_URL_FILE', `db-${login}`);
  if (targets.has('report')) set('PG_REPORT_URL_FILE', 'db-svc_report');
  if (p.services.includes('maintenance') || p.services.includes('tenant-migrations')) set('MAINTENANCE_DATABASE_URL_FILE', 'db-svc_maintenance');
  if (p.services.includes('catalogue')) set('CATALOGUE_DATABASE_URL_FILE', 'db-svc_catalogue_migrate');
  for (const store of new Set(needs.flatMap((n) => n.redis ?? []))) set(`REDIS_${store.toUpperCase()}_URL_FILE`, `redis-${store}-url`);
  for (const s of p.services) for (const [variable, secret] of Object.entries({ ...SUPPLIED[s], ...OWN[s] })) set(`${variable}_FILE`, secret);

  const name = p.name;
  const labels = { 'app.kubernetes.io/name': name, 'app.kubernetes.io/part-of': 'silo', [shape.selectorLabel]: name };
  // A fresh object each time, so the YAML carries no anchors.
  const selector = () => ({ [shape.selectorLabel]: name });
  const publics = p.services.flatMap((s) => PUBLIC[s] ?? []);
  const ports = [{ name: 'service', containerPort: SERVICE_PORT }, ...publics.map((pp) => ({ name: pp.name, containerPort: pp.port }))];
  const onSite = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace: NS },
    spec: { template: { spec: { volumes: [{ name: 'secrets', csi: null, secret: { secretName: `silo-secrets-${workload}` } }] } } } };
  const deployment = {
    apiVersion: 'apps/v1', kind: 'Deployment',
    metadata: { name, namespace: NS, labels },
    spec: {
      replicas: shape.replicas(p),
      revisionHistoryLimit: 5,
      selector: { matchLabels: selector() },
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
      template: {
        metadata: { labels },
        spec: {
          serviceAccountName: shape.serviceAccount(p, workload),
          automountServiceAccountToken: p.services.includes('fleet-control'),
          // No <SERVICE>_PORT, <SERVICE>_SERVICE_HOST… for every Service in the namespace: a Service named
          // gateway-public would set GATEWAY_PUBLIC_PORT=tcp://… over the cell's own (ENG-866). Services are reached by name.
          enableServiceLinks: false,
          terminationGracePeriodSeconds: 45,
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
          ...(shape.spread ? { topologySpreadConstraints: [
            { maxSkew: 1, topologyKey: 'topology.kubernetes.io/zone', whenUnsatisfiable: 'DoNotSchedule', labelSelector: { matchLabels: selector() } },
            { maxSkew: 1, topologyKey: 'kubernetes.io/hostname', whenUnsatisfiable: 'ScheduleAnyway', labelSelector: { matchLabels: selector() } },
          ] } : {}),
          containers: [{
            name, image: 'silo-server',
            env, envFrom: [{ configMapRef: { name: 'silo-cell' } }],
            ports,
            readinessProbe: { httpGet: { path: '/readyz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 5, failureThreshold: 1 },
            livenessProbe: { httpGet: { path: '/healthz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 10, failureThreshold: 6, initialDelaySeconds: 20 },
            startupProbe: { httpGet: { path: '/healthz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 2, failureThreshold: 60 },
            resources: shape.resources(p),
            securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
            volumeMounts: [
              { name: 'tls', mountPath: '/var/run/silo/tls', readOnly: true },
              { name: 'secrets', mountPath: '/var/run/silo/secrets', readOnly: true },
              { name: 'release', mountPath: '/etc/silo/release', readOnly: true },
              { name: 'tmp', mountPath: '/tmp' },
            ],
          }],
          volumes: [
            { name: 'tls', secret: { secretName: `silo-tls-${name}` } },
            { name: 'secrets', ...shape.secretsVolume(p, workload) },
            { name: 'release', projected: { sources: [
              { configMap: { name: 'silo-release-configuration', optional: true } },
              { configMap: { name: 'silo-release-flags', optional: true } },
              { configMap: { name: 'silo-release-model-routing', optional: true } },
            ] } },
            { name: 'tmp', emptyDir: { sizeLimit: '512Mi' } },
          ],
        },
      },
    },
  };
  // Every service the process hosts is reached by its own name (SERVICE_URL_TEMPLATE, https://{service}:8080).
  const services = p.services.map((s) => ({
    apiVersion: 'v1', kind: 'Service',
    metadata: { name: s, namespace: NS, labels: single ? labels : { ...labels, 'silo.io/service': s } },
    spec: { selector: selector(), ports: [{ name: 'service', port: SERVICE_PORT, targetPort: 'service' }] },
  }));
  const pdb = shape.pdb ? [{
    apiVersion: 'policy/v1', kind: 'PodDisruptionBudget',
    metadata: { name, namespace: NS, labels },
    spec: { maxUnavailable: 1, selector: { matchLabels: selector() } },
  }] : [];
  const certificate = {
    apiVersion: 'cert-manager.io/v1', kind: 'Certificate',
    metadata: { name: `silo-tls-${name}`, namespace: NS, labels },
    spec: {
      secretName: `silo-tls-${name}`, duration: '720h', renewBefore: '240h',
      privateKey: { algorithm: 'ECDSA', size: 256, rotationPolicy: 'Always' },
      commonName: p.services[0],
      dnsNames: p.services.flatMap((s) => [s, `${s}.${NS}.svc`]),
      uris: p.services.map((s) => 'spiffe://PH_CELL_ID/service/' + s),
      usages: ['server auth', 'client auth'],
      issuerRef: { name: 'silo-cell-ca', kind: 'Issuer' },
    },
  };
  // Only Silo's own processes reach a service, and only on its mTLS port; each route checks the caller's identity.
  const policy = {
    apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy',
    metadata: { name, namespace: NS, labels },
    spec: {
      podSelector: { matchLabels: selector() },
      policyTypes: ['Ingress'],
      ingress: [
        { from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/part-of': 'silo' } } }], ports: [{ port: SERVICE_PORT }] },
        ...publics.map((pp) => ({ ports: [{ port: pp.port }] })),
        // Google's load balancers check health on the service port (deploy/gcp/cell network.tf, health_checks).
        ...(publics.length > 0 && shape.spread ? [{ from: [{ ipBlock: { cidr: '35.191.0.0/16' } }, { ipBlock: { cidr: '130.211.0.0/22' } }], ports: [{ port: SERVICE_PORT }] }] : []),
      ],
    },
  };
  return { items: [deployment, ...services, ...pdb, certificate, policy], workload, secrets, onSite };
}

const names = Object.keys(SERVICE_MODULES).filter((n) => !GLOBAL_ONLY.has(n)).sort();

// ----------------------------------------------------------------------------- a cell: one Deployment per service

const cellShape: Shape = {
  selectorLabel: 'silo.io/service',
  replicas: (p) => REPLICAS[p.name] ?? 2,
  spread: true,
  pdb: true,
  resources: () => ({ requests: { cpu: '250m', memory: '384Mi' }, limits: { memory: '1Gi' } }),
  serviceAccount: (_p, workload) => `silo-${workload}`,
  secretsVolume: (_p, workload) => ({ csi: { driver: 'secrets-store-gke.csi.k8s.io', readOnly: true, volumeAttributes: { secretProviderClass: `silo-${workload}` } } }),
};

const docs: Record<string, unknown[]> = {};
const add = (file: string, ...items: unknown[]) => { (docs[file] ??= []).push(...items); };
const onSite: unknown[] = [];
const providerClasses = new Map<string, Set<string>>();

for (const name of names) {
  const built = await build({ name, services: [name] }, cellShape);
  const classSecrets = providerClasses.get(built.workload) ?? new Set<string>();
  for (const s of built.secrets) classSecrets.add(s);
  providerClasses.set(built.workload, classSecrets);
  // On site the secrets are the cluster's own Secret for this kind of process (overlays/on-site).
  onSite.push(built.onSite);
  add(`services/${name}.yaml`, ...built.items);
}

// What each kind of process may read from Secret Manager, as files (GKE's Secret Manager add-on).
for (const [workload, secrets] of [...providerClasses].sort()) {
  add('secrets.yaml', {
    apiVersion: 'secrets-store.csi.x-k8s.io/v1', kind: 'SecretProviderClass',
    metadata: { name: `silo-${workload}`, namespace: NS },
    spec: { provider: 'gke', parameters: { secrets: YAML.stringify([...secrets].sort().map((s) => ({
      resourceName: `projects/PH_PROJECT_ID/secrets/silo-PH_CELL_ID-${s}/versions/latest`, path: s,
    }))) } },
  });
}

// Kubernetes service accounts, bound to the Google ones by Workload Identity.
for (const workload of [...new Set([...providerClasses.keys(), 'fleet-agent'])].sort()) {
  add('serviceAccounts.yaml', {
    apiVersion: 'v1', kind: 'ServiceAccount',
    metadata: { name: `silo-${workload}`, namespace: NS, annotations: { 'iam.gke.io/gcp-service-account': `silo-PH_CELL_ID-${workload}@PH_PROJECT_ID.iam.gserviceaccount.com` } },
    automountServiceAccountToken: false,
  });
}

rmSync(join(here, 'base'), { recursive: true, force: true });
for (const [file, items] of Object.entries(docs)) {
  const path = join(here, 'base', file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, toYaml(items));
}
writeFileSync(join(here, 'base', 'kustomization.yaml'), YAML.stringify({
  apiVersion: 'kustomize.config.k8s.io/v1beta1', kind: 'Kustomization',
  resources: ['../shared', 'secrets.yaml', 'serviceAccounts.yaml', ...Object.keys(docs).filter((f) => f.startsWith('services/')).sort()],
}));
writeFileSync(join(here, 'overlays/on-site/secrets.patch.yaml'), toYaml(onSite));
console.log(`cell: ${names.length} services, ${providerClasses.size} kinds of process`);

// ----------------------------------------------------------------------------- the pilot host: grouped processes

const pilotDir = join(here, 'overlays/pilot');
const plan = JSON.parse(readFileSync(join(pilotDir, 'processes.json'), 'utf8')) as { processes: Record<string, string[]>; leftOut: Record<string, string> };
const grouped = Object.values(plan.processes).flat();
const problems = [
  ...grouped.filter((s, i) => grouped.indexOf(s) !== i).map((s) => `${s} is in two processes`),
  ...[...grouped, ...Object.keys(plan.leftOut)].filter((s) => !names.includes(s)).map((s) => `${s} is not a cell service`),
  ...names.filter((s) => !grouped.includes(s) && plan.leftOut[s] === undefined).map((s) => `${s} is in no process and not left out`),
  ...Object.keys(plan.leftOut).filter((s) => grouped.includes(s)).map((s) => `${s} is both run and left out`),
];
if (problems.length > 0) throw new Error(`overlays/pilot/processes.json: ${problems.join('; ')}`);

const pilotShape: Shape = {
  selectorLabel: 'silo.io/process',
  replicas: () => 1,
  spread: false,
  pdb: false,
  // One machine: small requests so everything fits; a limit that grows with the services a process hosts.
  resources: (p) => ({ requests: { cpu: '50m', memory: `${Math.min(192 + 32 * p.services.length, 768)}Mi` }, limits: { memory: p.services.length > 4 ? '2Gi' : '768Mi' } }),
  serviceAccount: () => 'silo-app',
  secretsVolume: (p) => ({ secret: { secretName: `silo-secrets-${p.name}` } }),
};
const pilotItems: unknown[] = [{ apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: 'silo-app', namespace: NS }, automountServiceAccountToken: false }];
const pilotSecrets: Record<string, string[]> = {};
for (const [name, services] of Object.entries(plan.processes)) {
  const built = await build({ name, services }, pilotShape);
  pilotItems.push(...built.items);
  pilotSecrets[name] = [...built.secrets].sort();
}
writeFileSync(join(pilotDir, 'processes.yaml'), toYaml(pilotItems));
// Which files each process's Secret holds, for deploy/pilot's installer, which makes them (never committed).
writeFileSync(join(pilotDir, 'secrets.json'), `${JSON.stringify(pilotSecrets, null, 2)}\n`);
console.log(`pilot: ${grouped.length} services in ${Object.keys(plan.processes).length} processes, ${Object.keys(plan.leftOut).length} left out`);
