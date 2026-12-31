// Kubernetes manifests for a Silo cell (ENG-753, GC2), made from the services the build defines, so they never
// drift from the code: one Deployment per service (fleet-control rolls them by the label silo.io/service, one
// zone first), its Service on the mTLS port, its certificate naming spiffe://<cell>/service/<name>, its
// NetworkPolicy, and the secrets its declared needs call for, mounted as files (readSecret reads NAME_FILE).
//
//   cd app/server && node ../../deploy/k8s/generate.ts      writes deploy/k8s/base/
//
// The overlays (overlays/<deployment>) set what differs between the four deployments (docs/siloDeployments.doc.md).

import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, '../../app/server');
const require = createRequire(join(server, 'package.json'));
const YAML = require('yaml') as { stringify: (value: unknown, options?: object) => string };
const { SERVICE_MODULES } = await import(join(server, 'src/app.ts')) as { SERVICE_MODULES: Record<string, () => Promise<{ needs: unknown }>> };

const NS = 'silo';
const SANDBOX_NS = 'silo-sandbox';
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
const docs: Record<string, unknown[]> = {};
const add = (file: string, ...items: unknown[]) => { (docs[file] ??= []).push(...items); };

const onSite: unknown[] = [];
const names = Object.keys(SERVICE_MODULES).filter((n) => !GLOBAL_ONLY.has(n)).sort();
const providerClasses = new Map<string, Set<string>>();

for (const name of names) {
  const needs = await needsOf(name);
  const workload = WORKLOAD[name] ?? 'app';
  const login = LOGIN[name] ?? 'svc_app';
  const env: { name: string; value: string }[] = [
    { name: 'SILO_SERVICE', value: name },
    { name: 'HTTP_PORT', value: String(SERVICE_PORT) },
    { name: 'SERVICE_TLS_CERT_FILE', value: '/var/run/silo/tls/tls.crt' },
    { name: 'SERVICE_TLS_KEY_FILE', value: '/var/run/silo/tls/tls.key' },
    { name: 'SERVICE_TLS_CA_FILE', value: '/var/run/silo/tls/ca.crt' },
  ];
  const secrets = new Set<string>(['identifier-hash-key']);
  env.push({ name: 'IDENTIFIER_HASH_KEY_FILE', value: secretFile('identifier-hash-key') });
  for (const target of needs.postgres ?? []) {
    if (target === 'control') { secrets.add(`db-${login}`); env.push({ name: 'PG_CONTROL_URL_FILE', value: secretFile(`db-${login}`) }); }
    if (target === 'report') { secrets.add('db-svc_report'); env.push({ name: 'PG_REPORT_URL_FILE', value: secretFile('db-svc_report') }); }
  }
  if (name === 'maintenance' || name === 'tenant-migrations') { secrets.add('db-svc_maintenance'); env.push({ name: 'MAINTENANCE_DATABASE_URL_FILE', value: secretFile('db-svc_maintenance') }); }
  if (name === 'catalogue') { secrets.add('db-svc_catalogue_migrate'); env.push({ name: 'CATALOGUE_DATABASE_URL_FILE', value: secretFile('db-svc_catalogue_migrate') }); }
  for (const store of needs.redis ?? []) {
    secrets.add(`redis-${store}-url`);
    env.push({ name: `REDIS_${store.toUpperCase()}_URL_FILE`, value: secretFile(`redis-${store}-url`) });
  }
  for (const [variable, secret] of Object.entries(SUPPLIED[name] ?? {})) { secrets.add(secret); env.push({ name: `${variable}_FILE`, value: secretFile(secret) }); }
  const classSecrets = providerClasses.get(workload) ?? new Set<string>();
  for (const s of secrets) classSecrets.add(s);
  providerClasses.set(workload, classSecrets);

  const labels = { 'app.kubernetes.io/name': name, 'app.kubernetes.io/part-of': 'silo', 'silo.io/service': name };
  // On site the secrets are the cluster's own Secret for this kind of process (overlays/on-site).
  onSite.push({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace: NS },
    spec: { template: { spec: { volumes: [{ name: 'secrets', csi: null, secret: { secretName: `silo-secrets-${workload}` } }] } } } });
  const ports = [{ name: 'service', containerPort: SERVICE_PORT }, ...(PUBLIC[name] ?? []).map((p) => ({ name: p.name, containerPort: p.port }))];
  const file = `services/${name}.yaml`;
  add(file, {
    apiVersion: 'apps/v1', kind: 'Deployment',
    metadata: { name, namespace: NS, labels },
    spec: {
      replicas: REPLICAS[name] ?? 2,
      revisionHistoryLimit: 5,
      selector: { matchLabels: { 'silo.io/service': name } },
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
      template: {
        metadata: { labels },
        spec: {
          serviceAccountName: `silo-${workload}`,
          automountServiceAccountToken: name === 'fleet-control',
          terminationGracePeriodSeconds: 45,
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
          topologySpreadConstraints: [
            { maxSkew: 1, topologyKey: 'topology.kubernetes.io/zone', whenUnsatisfiable: 'DoNotSchedule', labelSelector: { matchLabels: { 'silo.io/service': name } } },
            { maxSkew: 1, topologyKey: 'kubernetes.io/hostname', whenUnsatisfiable: 'ScheduleAnyway', labelSelector: { matchLabels: { 'silo.io/service': name } } },
          ],
          containers: [{
            name, image: 'silo-server',
            env, envFrom: [{ configMapRef: { name: 'silo-cell' } }],
            ports,
            readinessProbe: { httpGet: { path: '/readyz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 5, failureThreshold: 1 },
            livenessProbe: { httpGet: { path: '/healthz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 10, failureThreshold: 6, initialDelaySeconds: 20 },
            startupProbe: { httpGet: { path: '/healthz', port: 'service', scheme: 'HTTPS' }, periodSeconds: 2, failureThreshold: 60 },
            resources: { requests: { cpu: '250m', memory: '384Mi' }, limits: { memory: '1Gi' } },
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
            { name: 'secrets', csi: { driver: 'secrets-store-gke.csi.k8s.io', readOnly: true, volumeAttributes: { secretProviderClass: `silo-${workload}` } } },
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
  }, {
    apiVersion: 'v1', kind: 'Service',
    metadata: { name, namespace: NS, labels },
    spec: { selector: { 'silo.io/service': name }, ports: [{ name: 'service', port: SERVICE_PORT, targetPort: 'service' }] },
  }, {
    apiVersion: 'policy/v1', kind: 'PodDisruptionBudget',
    metadata: { name, namespace: NS, labels },
    spec: { maxUnavailable: 1, selector: { matchLabels: { 'silo.io/service': name } } },
  }, {
    apiVersion: 'cert-manager.io/v1', kind: 'Certificate',
    metadata: { name: `silo-tls-${name}`, namespace: NS, labels },
    spec: {
      secretName: `silo-tls-${name}`, duration: '720h', renewBefore: '240h',
      privateKey: { algorithm: 'ECDSA', size: 256, rotationPolicy: 'Always' },
      commonName: name, dnsNames: [name, `${name}.${NS}.svc`],
      uris: ['spiffe://PH_CELL_ID/service/' + name],
      usages: ['server auth', 'client auth'],
      issuerRef: { name: 'silo-cell-ca', kind: 'Issuer' },
    },
  }, {
    // Only Silo's own processes reach a service, and only on its mTLS port; each route checks the caller's identity.
    apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy',
    metadata: { name, namespace: NS, labels },
    spec: {
      podSelector: { matchLabels: { 'silo.io/service': name } },
      policyTypes: ['Ingress'],
      ingress: [
        { from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/part-of': 'silo' } } }], ports: [{ port: SERVICE_PORT }] },
        ...((PUBLIC[name] ?? []).map((p) => ({ ports: [{ port: p.port }] }))),
        // Google's load balancers check health on the service port (deploy/gcp/cell network.tf, health_checks).
        ...(PUBLIC[name] !== undefined ? [{ from: [{ ipBlock: { cidr: '35.191.0.0/16' } }, { ipBlock: { cidr: '130.211.0.0/22' } }], ports: [{ port: SERVICE_PORT }] }] : []),
      ],
    },
  });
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
  writeFileSync(path, `# Generated by deploy/k8s/generate.ts. Do not edit; run it again.\n${items.map((i) => YAML.stringify(i, { lineWidth: 0 })).join('---\n')}`);
}
writeFileSync(join(here, 'base', 'kustomization.yaml'), YAML.stringify({
  apiVersion: 'kustomize.config.k8s.io/v1beta1', kind: 'Kustomization',
  resources: ['../shared', 'secrets.yaml', 'serviceAccounts.yaml', ...Object.keys(docs).filter((f) => f.startsWith('services/')).sort()],
}));
writeFileSync(join(here, 'overlays/on-site/secrets.patch.yaml'), `# Generated by deploy/k8s/generate.ts. Do not edit; run it again.\n${onSite.map((i) => YAML.stringify(i, { lineWidth: 0 })).join('---\n')}`);
console.log(`${names.length} services, ${providerClasses.size} kinds of process`);
