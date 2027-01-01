// Installs Silo on the pilot host (ENG-866), or updates it: a commercial cell on one machine's single-node k3s, from
// the cell's own manifests (deploy/k8s/overlays/pilot). Run from the repository, against the cluster kubectl names:
//
//   node deploy/pilot/install.ts <values file> [--supplied <file>]
//
// The values file holds one NAME=value a line: render.sh's placeholders (PH_*) and the installer's own settings:
//   PILOT_CONTEXT       the kubectl context of the pilot's cluster; anything else is refused
//   SERVER_IMAGE        Silo's server image by its digest (registry/silo-server@sha256:…)
//   PILOT_KEK_URI       the Cloud KMS key that wraps each organisation's keys (projects/…/cryptoKeys/…)
//   PILOT_LOCATION      where the machine is, for the cell's registration ("London")
//   BREACH_LIST         download (the host: the whole Pwned Passwords dataset) or empty (a laptop proof)
//   SANDBOX_RUNTIME     the sandbox's runtime class (gvisor where runsc is installed), or none
// The supplied file, never committed, holds suppliers' keys by secret name (payments-api-key=sk_live_…); any not given
// is left empty, which the process reads as unset.
//
// What it does, in order, each step safe to run again: cert-manager (pinned); the cell's own secrets, made once and kept
// in the cluster (silo-pilot-master; never printed, never written to disk); each process's Secret from them; the
// manifests; the stores; the database's logins and migrations (Jobs from the release's image); the cell's registration
// and, once, its key; the sandbox runner; the breach list, once; then every process, restarted where it already ran.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../..');
const NS = 'silo';
const CERT_MANAGER = 'v1.18.2';

// ----------------------------------------------------------------------------- settings

const args = process.argv.slice(2);
const valuesFile = args[0];
if (!valuesFile) { console.error('usage: node deploy/pilot/install.ts <values file> [--supplied <file>]'); process.exit(2); }
const readEnvFile = (file: string): Record<string, string> => Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/)
  .filter((l) => l.trim() !== '' && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const values = readEnvFile(valuesFile);
const suppliedAt = args.indexOf('--supplied');
const supplied = suppliedAt >= 0 ? readEnvFile(args[suppliedAt + 1]!) : {};
const need = (name: string): string => {
  const v = values[name];
  if (v === undefined || v === '') { console.error(`${name} is needed in ${valuesFile}`); process.exit(2); }
  return v;
};
const context = need('PILOT_CONTEXT');
const image = need('SERVER_IMAGE');
const imageMatch = /^(.+)@(sha256:[0-9a-f]{64})$/.exec(image);
if (!imageMatch) { console.error('SERVER_IMAGE must name the image by its digest (…@sha256:…)'); process.exit(2); }
const release = values['PH_RELEASE'] ?? `pilot-${imageMatch[2]!.slice(7, 19)}`;
const renderValues = { ...Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith('PH_'))),
  PH_RELEASE: release, PH_SERVER_IMAGE_NAME: imageMatch[1]!, PH_SERVER_IMAGE_DIGEST: imageMatch[2]! };

// ----------------------------------------------------------------------------- kubectl

const kubectl = (argv: string[], input?: string): string => execFileSync('kubectl', ['--context', context, ...argv], {
  input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
});
const tryKubectl = (argv: string[]): string | undefined => {
  const r = spawnSync('kubectl', ['--context', context, ...argv], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
};
const apply = (objects: unknown[] | string) => kubectl(['apply', '-f', '-'], typeof objects === 'string' ? objects : JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }));
const step = (text: string) => console.log(`\n▸ ${text}`);

if (!(tryKubectl(['config', 'get-contexts', '-o', 'name']) ?? '').split('\n').includes(context)) {
  console.error(`there is no kubectl context ${context}`); process.exit(2);
}

// ----------------------------------------------------------------------------- cert-manager

step(`cert-manager ${CERT_MANAGER}`);
if (tryKubectl(['-n', 'cert-manager', 'get', 'deployment', 'cert-manager-webhook']) === undefined) {
  kubectl(['apply', '-f', `https://github.com/cert-manager/cert-manager/releases/download/${CERT_MANAGER}/cert-manager.yaml`]);
}
for (const d of ['cert-manager', 'cert-manager-cainjector', 'cert-manager-webhook']) kubectl(['-n', 'cert-manager', 'rollout', 'status', `deployment/${d}`, '--timeout=300s']);

// ----------------------------------------------------------------------------- the cell's own secrets

step('secrets');
apply([{ apiVersion: 'v1', kind: 'Namespace', metadata: { name: NS, labels: { 'pod-security.kubernetes.io/enforce': 'restricted' } } }]);
const { CELL_LOGINS } = await import(join(repo, 'app/server/src/db/scripts/bootstrapCell.script.ts')) as { CELL_LOGINS: Record<string, readonly string[]> };
const secretData = (name: string): Record<string, string> | undefined => {
  const out = tryKubectl(['-n', NS, 'get', 'secret', name, '-o', 'json']);
  if (out === undefined) return undefined;
  const data = (JSON.parse(out) as { data?: Record<string, string> }).data ?? {};
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]));
};
const secret = (name: string, data: Record<string, string>) => ({
  apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { name, namespace: NS },
  data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v, 'utf8').toString('base64')])),
});
const password = () => randomBytes(24).toString('hex');
const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { private: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, public: publicKey.export({ type: 'spki', format: 'pem' }) as string };
};
// Made once; every later install reads them back, so passwords and keys stay what the stores and agents hold.
const master = secretData('silo-pilot-master') ?? {};
const fill = (key: string, make: () => string) => { if (!master[key]) master[key] = make(); };
fill('postgres-admin', password);
fill('redis', password);
for (const login of Object.keys(CELL_LOGINS)) fill(`login-${login}`, password);
fill('identifier-hash-key', () => randomBytes(32).toString('base64'));
for (const name of ['execution-grant', 'discovery-scan']) {
  if (!master[`${name}-key`]) { const p = pair(); master[`${name}-key`] = p.private; master[`${name}-public-key`] = p.public; }
}
apply([secret('silo-pilot-master', master)]);

const pg = (login: string) => `postgres://${login}:${master[`login-${login}`]}@postgres.${NS}.svc:5432/silo_cell`;
const redis = (db: number) => `rediss://:${master['redis']}@redis.${NS}.svc:6379/${db}`;
const fileValue = (name: string): string => {
  if (name.startsWith('db-')) {
    const login = name.slice(3);
    if (master[`login-${login}`] === undefined) throw new Error(`no login ${login} in the cell's logins`);
    return pg(login);
  }
  if (name === 'redis-session-url') return redis(0);
  if (name === 'redis-data-url') return redis(1);
  if (name === 'redis-state-url') return redis(2);
  if (master[name] !== undefined) return master[name]!;
  return supplied[name] ?? '';
};
const perProcess = JSON.parse(readFileSync(join(repo, 'deploy/k8s/overlays/pilot/secrets.json'), 'utf8')) as Record<string, string[]>;
const processSecrets = Object.entries(perProcess).map(([name, files]) => secret(`silo-secrets-${name}`, Object.fromEntries(files.map((f) => [f, fileValue(f)]))));
// A digest of what each process reads, so a process whose secrets changed is restarted to read them.
const secretsDigest = createHash('sha256').update(JSON.stringify(processSecrets)).digest('hex').slice(0, 16);
apply([
  secret('silo-postgres-admin', { password: master['postgres-admin']! }),
  secret('silo-redis-auth', { password: master['redis']! }),
  secret('silo-db-logins', Object.fromEntries(Object.keys(CELL_LOGINS).map((l) => [l, master[`login-${l}`]!]))),
  ...processSecrets,
]);
const missingSupplied = [...new Set(Object.values(perProcess).flat())].filter((f) => !f.startsWith('db-') && !f.startsWith('redis-') && master[f] === undefined && !supplied[f]);
if (missingSupplied.length > 0) console.log(`  not given yet (left empty, read as unset): ${missingSupplied.join(', ')}`);

// ----------------------------------------------------------------------------- the manifests

step(`manifests (release ${release})`);
const existed = (tryKubectl(['-n', NS, 'get', 'deployments', '-o', 'name']) ?? '').trim() !== '';
const scratch = mkdtempSync(join(tmpdir(), 'silo-pilot-'));
try {
  const envFile = join(scratch, 'cell.env');
  writeFileSync(envFile, `${Object.entries(renderValues).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
  apply(execFileSync(join(repo, 'deploy/k8s/render.sh'), ['pilot', envFile], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

step('stores');
for (const s of ['postgres', 'redis', 'nats']) kubectl(['-n', NS, 'rollout', 'status', `statefulset/${s}`, '--timeout=600s']);

// ----------------------------------------------------------------------------- Jobs from the release's image

const PG_TLS = `sslmode=verify-full&sslrootcert=/run/silo/pg/ca.crt`;
// A new pod's address reaches the cluster's network policy a moment after it starts (k3s's policy controller), so a
// Job's first connection to Postgres can be refused: each waits, up to 90 seconds, until Postgres answers it.
const WAIT_FOR_POSTGRES = `node -e "const net=require('net');let n=0;(function go(){const s=net.connect(5432,'postgres.${NS}.svc');`
  + `s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>{if(++n>=45){console.error('postgres did not answer');process.exit(1)}setTimeout(go,2000)})})()" && `;
async function job(name: string, script: string, env: Record<string, string> = {}, timeoutSeconds = 600, extra: { volumes?: unknown[]; mounts?: unknown[] } = {}): Promise<void> {
  tryKubectl(['-n', NS, 'delete', 'job', name, '--wait=true']);
  apply([{
    apiVersion: 'batch/v1', kind: 'Job', metadata: { name, namespace: NS },
    spec: {
      backoffLimit: 0, ttlSecondsAfterFinished: 3600,
      template: {
        metadata: { labels: { 'app.kubernetes.io/part-of': 'silo-jobs', 'silo.io/job': name } },
        spec: {
          restartPolicy: 'Never', automountServiceAccountToken: false, enableServiceLinks: false,
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
          containers: [{
            name: 'job', image, command: ['sh', '-c', WAIT_FOR_POSTGRES + script],
            env: Object.entries(env).map(([k, v]) => ({ name: k, value: v })),
            securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
            volumeMounts: [
              { name: 'logins', mountPath: '/run/silo/logins', readOnly: true },
              { name: 'admin', mountPath: '/run/silo/admin', readOnly: true },
              { name: 'pg', mountPath: '/run/silo/pg', readOnly: true },
              { name: 'tmp', mountPath: '/tmp' },
              ...(extra.mounts ?? []),
            ],
          }],
          volumes: [
            { name: 'logins', secret: { secretName: 'silo-db-logins' } },
            { name: 'admin', secret: { secretName: 'silo-postgres-admin' } },
            { name: 'pg', secret: { secretName: 'silo-tls-postgres', items: [{ key: 'ca.crt', path: 'ca.crt' }] } },
            { name: 'tmp', emptyDir: {} },
            ...(extra.volumes ?? []),
          ],
        },
      },
    },
  }]);
  const until = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const status = tryKubectl(['-n', NS, 'get', 'job', name, '-o', 'jsonpath={.status.succeeded},{.status.failed}']) ?? ',';
    const [succeeded, failed] = status.split(',');
    if (succeeded === '1' || failed === '1' || Date.now() > until) {
      const logs = tryKubectl(['-n', NS, 'logs', `job/${name}`, '--tail=40']) ?? '';
      if (succeeded !== '1') { console.error(logs); throw new Error(`job ${name} ${failed === '1' ? 'failed' : 'did not finish in time'}`); }
      console.log(logs.trim().split('\n').map((l) => `  ${l}`).join('\n'));
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

step('database: logins and migrations');
await job('silo-bootstrap', `CELL_ADMIN_URL="postgres://postgres:$(cat /run/silo/admin/password)@postgres.${NS}.svc:5432/postgres?${PG_TLS}" `
  + 'LOGIN_PASSWORDS_DIR=/run/silo/logins node src/db/scripts/bootstrapCell.script.ts');
const migrateUrl = `CELL_MIGRATE_URL="postgres://svc_maintenance:$(cat /run/silo/logins/svc_maintenance)@postgres.${NS}.svc:5432/silo_cell?${PG_TLS}"`;
await job('silo-migrate', `${migrateUrl} node src/db/scripts/migrate.script.ts cell`, {}, 900);

step('the cell\'s registration and key');
const cellEnv = { SILO_CELL_ID: need('PH_CELL_ID'), SILO_CELL_KIND: need('PH_CELL_KIND'), SILO_RESIDENCY: need('PH_RESIDENCY'), SILO_HOSTING: 'conformant_kubernetes' };
const publicName = need('PH_PUBLIC_NAME');
await job('silo-provision-cell', `${migrateUrl} node src/db/scripts/provision.script.ts cell --installed --location "$PILOT_LOCATION" --hostname "$PILOT_HOSTNAME"`,
  { ...cellEnv, PILOT_LOCATION: need('PILOT_LOCATION'), PILOT_HOSTNAME: publicName });
const state = JSON.parse(tryKubectl(['-n', NS, 'get', 'configmap', 'silo-pilot-state', '-o', 'jsonpath={.data.state}']) || '{}') as Record<string, string>;
const saveState = () => apply([{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'silo-pilot-state', namespace: NS }, data: { state: JSON.stringify(state) } }]);
const kek = need('PILOT_KEK_URI');
if (state['kek'] !== kek) {
  await job('silo-provision-key', `${migrateUrl} node src/db/scripts/provision.script.ts key --provider gcp_kms --key-uri "$PILOT_KEK_URI"`, { PILOT_KEK_URI: kek });
  state['kek'] = kek;
  saveState();
}

// ----------------------------------------------------------------------------- the sandbox runner

step('sandbox runner');
const { sandboxPodObjects } = await import(join(repo, 'app/server/src/infra/sandboxPods.infra.ts')) as { sandboxPodObjects: (s: object) => Record<string, any>[] };
const runtime = values['SANDBOX_RUNTIME'] ?? 'none';
// One machine: the runner alone (the container tier waits for a larger machine), one replica, a small request.
const sandbox = sandboxPodObjects({ namespace: 'silo-sandbox', siloNamespace: NS, images: { server: image, computePython: image, computeToolchains: image },
  runtimeClass: runtime === 'none' ? undefined : runtime, replicas: { 'sandbox-runner': 1 } })
  .filter((o) => !['compute-python', 'compute-toolchains'].includes(o['metadata']?.labels?.['silo.io/component']));
for (const o of sandbox) {
  if (o['kind'] === 'Deployment') o['spec'].template.spec.containers[0].resources = { requests: { cpu: '100m', memory: '256Mi', 'ephemeral-storage': '256Mi' }, limits: { memory: '2Gi', cpu: '2', 'ephemeral-storage': '256Mi' } };
}
apply(sandbox);

// ----------------------------------------------------------------------------- the breach list, once

const breachMode = values['BREACH_LIST'] ?? 'download';
if (state['breach-list'] !== breachMode) {
  step(`breach list (${breachMode}); it runs on in the background`);
  apply([{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'silo-breach-list-script', namespace: NS }, data: { 'breachList.mjs': readFileSync(join(here, 'breachList.mjs'), 'utf8') } }]);
  tryKubectl(['-n', NS, 'delete', 'job', 'silo-breach-list', '--wait=true']);
  apply([{
    apiVersion: 'batch/v1', kind: 'Job', metadata: { name: 'silo-breach-list', namespace: NS },
    spec: { backoffLimit: 6, template: { metadata: { labels: { 'app.kubernetes.io/part-of': 'silo-jobs' } }, spec: {
      restartPolicy: 'OnFailure', automountServiceAccountToken: false,
      securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{ name: 'fetch', image, command: ['node', '/script/breachList.mjs', '/var/lib/silo/breach-list', breachMode],
        securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
        volumeMounts: [{ name: 'script', mountPath: '/script', readOnly: true }, { name: 'list', mountPath: '/var/lib/silo/breach-list' }] }],
      volumes: [{ name: 'script', configMap: { name: 'silo-breach-list-script' } }, { name: 'list', persistentVolumeClaim: { claimName: 'silo-breach-list' } }],
    } } },
  }]);
  state['breach-list'] = breachMode;
  saveState();
}

// ----------------------------------------------------------------------------- the processes

step('processes');
const deployments = kubectl(['-n', NS, 'get', 'deployments', '-o', 'jsonpath={.items[*].metadata.name}']).trim().split(/\s+/);
if (existed) {
  // A template annotation carries the secrets' digest: a process restarts when what it reads changed, not otherwise.
  for (const d of deployments) kubectl(['-n', NS, 'patch', 'deployment', d, '--type=merge', '-p', JSON.stringify({ spec: { template: { metadata: { annotations: { 'silo.io/secrets': secretsDigest } } } } })]);
}
kubectl(['-n', NS, 'wait', '--for=condition=Available', 'deployment', '--all', '--timeout=900s']);
console.log(`\nSilo ${release} is running: https://${need('PH_GATEWAY_HOST')}`);
