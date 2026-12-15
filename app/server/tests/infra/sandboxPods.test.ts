// ENG-629, ENG-624: a cell's sandbox objects. Every runner pod runs under the sandboxed runtime class, holds no token,
// no Secret and none of Silo's environment, runs as no root on a read-only root with no capabilities, and its
// namespace lets only Silo's services in and nothing out; images are refused unless pinned by digest.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SANDBOX_COMPONENTS, sandboxPodObjects, serviceUrls } from '../../src/infra/sandboxPods.infra.ts';
import { loadConfig } from '../../src/config/index.config.ts';

const pinned = (name: string) => `europe-west2-docker.pkg.dev/silo/silo/${name}@sha256:${'a'.repeat(64)}`;
const settings = {
  namespace: 'silo-sandbox', siloNamespace: 'silo', runtimeClass: 'gvisor',
  images: { server: pinned('server'), computePython: pinned('compute-python'), computeToolchains: pinned('compute-toolchains') },
};
type K8s = { kind: string; metadata: { name: string; namespace?: string; labels?: Record<string, string> }; spec?: Record<string, unknown> };
const objects = sandboxPodObjects(settings) as K8s[];
const of = (kind: string) => objects.filter((o) => o.kind === kind);

test('each runner is a Deployment and a Service in the sandbox\'s own namespace, under the restricted standard', () => {
  assert.deepEqual(objects.map((o) => `${o.kind}/${o.metadata.name}`), [
    'Namespace/silo-sandbox',
    'Deployment/sandbox-runner', 'Service/sandbox-runner', 'Deployment/compute-python', 'Service/compute-python',
    'Deployment/compute-toolchains', 'Service/compute-toolchains', 'NetworkPolicy/silo-sandbox',
  ]);
  assert.equal(of('Namespace')[0]!.metadata.labels!['pod-security.kubernetes.io/enforce'], 'restricted');
});

test('every runner pod is sandboxed, holds nothing, and runs as no root on a read-only root with no capabilities', () => {
  for (const d of of('Deployment')) {
    const pod = (d.spec as { template: { spec: Record<string, any> } }).template.spec;
    assert.equal(pod.runtimeClassName, 'gvisor', d.metadata.name);
    assert.equal(pod.automountServiceAccountToken, false);
    assert.equal(pod.enableServiceLinks, false);
    assert.deepEqual(pod.securityContext, { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } });
    assert.equal(pod.containers.length, 1);
    const c = pod.containers[0];
    assert.deepEqual(c.securityContext, { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] }, runAsNonRoot: true });
    assert.equal(c.env, undefined, 'no environment of Silo\'s');
    assert.equal(c.envFrom, undefined);
    assert.deepEqual(pod.volumes.map((v: { name: string; emptyDir?: unknown }) => [v.name, v.emptyDir !== undefined]), [['tmp', true]], 'only a scratch /tmp: no Secret, no ConfigMap');
    assert.equal(c.resources.limits.memory, c.resources.requests.memory);
    assert.match(c.image, /@sha256:[0-9a-f]{64}$/);
  }
  const runner = of('Deployment').find((d) => d.metadata.name === 'sandbox-runner')!;
  assert.deepEqual((runner.spec as any).template.spec.containers[0].command, ['node', 'sandboxRunner.ts']);
});

test('its namespace lets only Silo\'s services in, on the runners\' port, and nothing out', () => {
  const policy = of('NetworkPolicy')[0]!.spec as { podSelector: unknown; policyTypes: string[]; ingress: unknown[]; egress: unknown[] };
  assert.deepEqual(policy.podSelector, {});
  assert.deepEqual(policy.policyTypes, ['Ingress', 'Egress']);
  assert.deepEqual(policy.egress, []);
  assert.deepEqual(policy.ingress, [{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'silo' } } }], ports: [{ protocol: 'TCP', port: 8080 }] }]);
});

test('images are refused unless pinned by digest; the runners\' addresses are what a production cell is configured with', () => {
  assert.throws(() => sandboxPodObjects({ ...settings, images: { ...settings.images, computePython: 'silo-compute-python:dev' } }), /computePython image is not pinned/);
  const urls = serviceUrls('silo-sandbox');
  assert.deepEqual(urls, {
    SANDBOX_RUNNER_URL: 'http://sandbox-runner.silo-sandbox.svc:8080',
    COMPUTE_PYTHON_URL: 'http://compute-python.silo-sandbox.svc:8080',
    COMPUTE_TOOLCHAIN_URL: 'http://compute-toolchains.silo-sandbox.svc:8080',
  });
  const config = loadConfig({
    SILO_ENV: 'development', SILO_SERVICE: 'workspace', SILO_CELL_ID: 'uk-lon-1', SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk', SILO_HOSTING: 'gke',
    SILO_BUILD_TARGET: 'commercial', PG_CONTROL_URL: 'postgres://svc_workspace:pw@127.0.0.1:55432/silo_cell', REDIS_DATA_URL: 'redis://127.0.0.1:56379/1',
    KMS_PROVIDER: 'local', KMS_LOCAL_KEY: Buffer.alloc(32, 1).toString('base64'), COMPUTE_TIER: 'remote', ...urls,
  });
  assert.equal(config.sandbox.runnerUrl, urls.SANDBOX_RUNNER_URL);
  assert.deepEqual(config.compute, { kind: 'remote', pythonUrl: urls.COMPUTE_PYTHON_URL, toolchainUrl: urls.COMPUTE_TOOLCHAIN_URL });
  // The order a release rolls them in (ENG-630): the compute runners, then the runner that calls them.
  assert.deepEqual([...SANDBOX_COMPONENTS], ['compute-python', 'compute-toolchains', 'sandbox-runner']);
});
