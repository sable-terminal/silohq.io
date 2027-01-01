// ENG-866: every process the pilot host's manifests run starts with the configuration they give it. The overlay is
// rendered as deploy/pilot renders it (kubectl kustomize, placeholders filled), and each Deployment's settings (the
// cell's ConfigMap, its own variables, its secrets as files) are loaded exactly as the process loads them at start,
// with stand-in values for the secrets. A setting production refuses, or one a service needs and the manifests leave
// out, fails here, not on the machine. Skipped where kubectl is not installed.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { parseAllDocuments } from 'yaml';
import { ConfigError, loadConfig, type Env } from '../../src/config/index.config.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const hasKubectl = spawnSync('kubectl', ['version', '--client'], { stdio: 'ignore' }).status === 0;

// The values deploy/pilot/install.sh gives a laptop proof (the host's differ only in names and the object store).
export const PILOT_VALUES: Record<string, string> = {
  PH_CELL_ID: 'uk-lon-1', PH_CELL_KIND: 'commercial', PH_RESIDENCY: 'uk', PH_RELEASE: 'pilot-test',
  PH_SERVER_IMAGE_NAME: 'europe-west2-docker.pkg.dev/p/silo/silo-server', PH_SERVER_IMAGE_DIGEST: `sha256:${'a'.repeat(64)}`,
  PH_METADATA_HOST: 'metadata.google.internal',
  PH_GATEWAY_HOST: 'app.uk-lon-1.silohq.io', PH_PUBLIC_NAME: 'app.uk-lon-1.silohq.io', PH_PUBLIC_ISSUER: 'silo-public-letsencrypt',
  PH_KMS_IMPORT_KEY_URI: 'projects/p/locations/europe-west2/keyRings/silo/cryptoKeys/import',
  PH_KMS_DIRECTORY_KEY_URI: 'projects/p/locations/europe-west2/keyRings/silo/cryptoKeys/directory',
  PH_CELL_NETWORKS: '10.42.0.0/16,10.43.0.0/16', PH_BUCKET_PREFIX: 'silo-uk-lon-1', PH_PG_SHARED_BUFFERS: '512MB', PH_PG_CACHE_SIZE: '4GB', PH_PG_MEMORY: '3Gi', PH_PG_DISK: '50Gi',
  PH_REDIS_MEMORY: '512mb', PH_VERTEX_PROJECT: 'silo-test', PH_MAIL_FROM: 'no-reply@silohq.io', PH_SMTP_HOST: 'smtp.example.com',
  PH_SMTP_USERNAME: 'no-reply@silohq.io',
};

type Manifest = { kind: string; metadata: { name: string }; data?: Record<string, string>; spec?: any };

function render(overlay: string, values: Record<string, string>): Manifest[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'silo-render-'));
  const file = path.join(dir, 'cell.env');
  writeFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n'));
  const out = execFileSync(path.join(repo, 'deploy/k8s/render.sh'), [overlay, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return parseAllDocuments(out).map((d) => d.toJS() as Manifest).filter((m) => m !== null);
}

const grant = generateKeyPairSync('ed25519');
const scan = generateKeyPairSync('ed25519');
const pem = (key: KeyObject, type: 'pkcs8' | 'spki') => key.export({ type, format: 'pem' }) as string;

// Stand-in contents for each secret file, shaped as the installer makes them.
function secretValue(name: string): string {
  if (name === 'execution-grant-key') return pem(grant.privateKey, 'pkcs8');
  if (name === 'execution-grant-public-key') return pem(grant.publicKey, 'spki');
  if (name === 'discovery-scan-key') return pem(scan.privateKey, 'pkcs8');
  if (name === 'discovery-scan-public-key') return pem(scan.publicKey, 'spki');
  if (name === 'payments-api-key') return 'sk_live_standin';
  if (name === 'payments-webhook-secret') return 'whsec_standin';
  if (name === 'smtp-password') return 'standin';
  if (name.startsWith('db-')) return `postgres://${name.slice(3)}:pw@postgres.silo.svc:5432/silo_cell`;
  if (name === 'redis-session-url') return 'rediss://:pw@redis.silo.svc:6379/0';
  if (name === 'redis-data-url') return 'rediss://:pw@redis.silo.svc:6379/1';
  if (name === 'redis-state-url') return 'rediss://:pw@redis.silo.svc:6379/2';
  if (name === 'identifier-hash-key') return Buffer.alloc(32, 7).toString('base64');
  // A supplier's key not given yet: an empty file, which is unset.
  return '';
}

// The process's environment as its pod has it, with paths under a scratch root where files are made.
function processEnv(manifests: Manifest[], deployment: Manifest, root: string): Env {
  const cell = manifests.find((m) => m.kind === 'ConfigMap' && m.metadata.name === 'silo-cell')!.data!;
  const container = deployment.spec.template.spec.containers[0];
  const env: Record<string, string> = {};
  const rooted = (value: string) => (/^\/(var|etc)\//.test(value) ? path.join(root, value) : value);
  for (const [k, v] of Object.entries(cell)) env[k] = rooted(v === null ? '' : String(v));
  for (const e of container.env as { name: string; value: unknown }[]) {
    // Kubernetes refuses a variable whose value is not a string (a filled-in number the YAML reads as one).
    if (typeof e.value !== 'string') throw new Error(`${deployment.metadata.name}: ${e.name} is not a string in the rendered manifests`);
    env[e.name] = rooted(e.value);
  }
  // Files mounted from the overlay's ConfigMaps hold what the ConfigMap holds.
  const volumes = deployment.spec.template.spec.volumes as { name: string; configMap?: { name: string } }[];
  for (const mount of container.volumeMounts as { name: string; mountPath: string }[]) {
    const source = volumes.find((v) => v.name === mount.name)?.configMap?.name;
    const data = manifests.find((m) => m.kind === 'ConfigMap' && m.metadata.name === source)?.data;
    if (data === undefined) continue;
    mkdirSync(path.join(root, mount.mountPath), { recursive: true });
    for (const [key, content] of Object.entries(data)) writeFileSync(path.join(root, mount.mountPath, key), content);
  }
  // Every other file a setting names exists: secrets with stand-in values, certificates and directories as placeholders.
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !value.startsWith(root) || existsSync(value)) continue;
    const relative = value.slice(root.length);
    if (name.endsWith('_DIR')) { mkdirSync(value, { recursive: true }); continue; }
    mkdirSync(path.dirname(value), { recursive: true });
    writeFileSync(value, relative.startsWith('/var/run/silo/secrets/') ? secretValue(path.basename(value)) : 'placeholder');
  }
  return env;
}

describe('the pilot host\'s manifests (ENG-866)', { skip: hasKubectl ? false : 'kubectl is not installed' }, () => {
  test('every process starts with the configuration the manifests give it', () => {
    const manifests = render('pilot', PILOT_VALUES);
    const deployments = manifests.filter((m) => m.kind === 'Deployment');
    assert.ok(deployments.length >= 10, `${deployments.length} processes`);
    const failures: string[] = [];
    for (const deployment of deployments) {
      const root = mkdtempSync(path.join(tmpdir(), `silo-${deployment.metadata.name}-`));
      try {
        loadConfig(processEnv(manifests, deployment, root));
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        failures.push(`${deployment.metadata.name}:\n  ${error.problems.join('\n  ')}`);
      }
    }
    assert.deepEqual(failures, []);
  });

  test('every service the processes host is reached by its own name, with its own identity in the certificate', () => {
    const manifests = render('pilot', PILOT_VALUES);
    for (const deployment of manifests.filter((m) => m.kind === 'Deployment')) {
      const env = deployment.spec.template.spec.containers[0].env as { name: string; value: string }[];
      const hosted = (env.find((e) => e.name === 'SILO_SERVICES') ?? env.find((e) => e.name === 'SILO_SERVICE'))!.value.split(',');
      const certificate = manifests.find((m) => m.kind === 'Certificate' && m.metadata.name === `silo-tls-${deployment.metadata.name}`)!;
      for (const service of hosted) {
        assert.ok(manifests.some((m) => m.kind === 'Service' && m.metadata.name === service
          && m.spec.selector['silo.io/process'] === deployment.metadata.name), `a Service ${service} selecting ${deployment.metadata.name}`);
        assert.ok(certificate.spec.uris.includes(`spiffe://uk-lon-1/service/${service}`), `${service} in ${deployment.metadata.name}'s certificate`);
      }
    }
  });
});
