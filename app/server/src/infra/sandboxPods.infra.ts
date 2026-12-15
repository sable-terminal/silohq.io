// ENG-629 and ENG-624: the Kubernetes objects of a cell's sandbox: the sandbox runner (sandboxRunner.ts) and the
// container tier's two compute runners (images/compute), each a Deployment and a Service in their own namespace. The
// cell's services reach them at SANDBOX_RUNNER_URL, COMPUTE_PYTHON_URL and COMPUTE_TOOLCHAIN_URL (serviceUrls).
// Printed by npm run cell:sandbox-manifests, for kubectl apply; tests/infra/sandboxPods.test.ts holds their hardening.
//
// A release carries their images (ENG-630: the release manifest's components) and the cell's Fleet agent rolls them,
// the compute runners first, then the runner, then the services; they are labelled silo.io/component for it.
//
// What isolates them, beside what their processes hold (nothing: no credential, no Silo environment):
// - the sandboxed runtime class (gVisor's, "gvisor" under GKE Sandbox, whose RuntimeClass also places the pods on the
//   sandbox node pool, away from Silo's services); a self-managed cell names its own, with runsc installed;
// - no service account token, no service links, no Secret or ConfigMap mounted, no environment of Silo's;
// - not root, a read-only root filesystem with a bounded /tmp, no capabilities, no privilege escalation, the runtime's
//   seccomp profile, the restricted Pod Security standard on the namespace;
// - a NetworkPolicy: in, only from Silo's services' namespace, on the runners' port; out, nothing at all;
// - their images by digest, so what runs is what was released and mirrored (an air-gapped cell mirrors them).

export interface SandboxPodSettings {
  /** The sandbox's own namespace. */
  namespace: string;
  /** The namespace Silo's services run in: the only one whose pods may reach the runners. */
  siloNamespace: string;
  /** Silo's server image (the sandbox runner runs from it), and the two compute images, each by digest. */
  images: { server: string; computePython: string; computeToolchains: string };
  /** The sandboxed runtime class; undefined runs without one (development clusters only). */
  runtimeClass?: string | undefined;
  replicas?: Partial<Record<SandboxComponent, number>>;
}

export { SANDBOX_COMPONENTS, type SandboxComponent } from '../config/sandbox.config.ts';
import type { SandboxComponent } from '../config/sandbox.config.ts';

const PORT = 8080;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** What each runner needs: its image and command, and its memory, CPU and scratch space. */
const COMPONENTS: Record<SandboxComponent, { command?: string[]; args: string[]; memory: string; cpu: string; tmp: string; replicas: number }> = {
  'sandbox-runner': { command: ['node', 'sandboxRunner.ts'], args: ['--listen', String(PORT)], memory: '2Gi', cpu: '2', tmp: '256Mi', replicas: 2 },
  'compute-python': { args: ['--listen', String(PORT)], memory: '4Gi', cpu: '2', tmp: '2Gi', replicas: 2 },
  'compute-toolchains': { args: ['--listen', String(PORT)], memory: '6Gi', cpu: '4', tmp: '4Gi', replicas: 1 },
};

const imageOf = (s: SandboxPodSettings, c: SandboxComponent): string =>
  c === 'sandbox-runner' ? s.images.server : c === 'compute-python' ? s.images.computePython : s.images.computeToolchains;

/** Where the cell's services reach each runner: the values of SANDBOX_RUNNER_URL, COMPUTE_PYTHON_URL and COMPUTE_TOOLCHAIN_URL. */
export function serviceUrls(namespace: string): { SANDBOX_RUNNER_URL: string; COMPUTE_PYTHON_URL: string; COMPUTE_TOOLCHAIN_URL: string } {
  const url = (c: SandboxComponent) => `http://${c}.${namespace}.svc:${PORT}`;
  return { SANDBOX_RUNNER_URL: url('sandbox-runner'), COMPUTE_PYTHON_URL: url('compute-python'), COMPUTE_TOOLCHAIN_URL: url('compute-toolchains') };
}

/** The objects, in the order they are applied. Images not pinned by digest are refused. */
export function sandboxPodObjects(s: SandboxPodSettings): Record<string, unknown>[] {
  for (const [name, image] of Object.entries(s.images)) {
    if (!DIGEST.test(image)) throw new Error(`the ${name} image is not pinned by its digest: ${image}`);
  }
  const labels = (c: SandboxComponent) => ({ 'app.kubernetes.io/managed-by': 'silo', 'app.kubernetes.io/part-of': 'silo-sandbox', 'silo.io/component': c });
  const objects: Record<string, unknown>[] = [{
    apiVersion: 'v1', kind: 'Namespace',
    metadata: {
      name: s.namespace,
      labels: { 'app.kubernetes.io/managed-by': 'silo', 'pod-security.kubernetes.io/enforce': 'restricted', 'pod-security.kubernetes.io/enforce-version': 'latest' },
    },
  }];
  for (const c of ['sandbox-runner', 'compute-python', 'compute-toolchains'] as const satisfies readonly SandboxComponent[]) {
    const spec = COMPONENTS[c];
    objects.push({
      apiVersion: 'apps/v1', kind: 'Deployment',
      metadata: { name: c, namespace: s.namespace, labels: labels(c) },
      spec: {
        replicas: s.replicas?.[c] ?? spec.replicas,
        selector: { matchLabels: { 'silo.io/component': c } },
        template: {
          metadata: { labels: labels(c) },
          spec: {
            ...(s.runtimeClass === undefined ? {} : { runtimeClassName: s.runtimeClass }),
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
            terminationGracePeriodSeconds: 30,
            containers: [{
              name: c, image: imageOf(s, c), imagePullPolicy: 'IfNotPresent',
              ...(spec.command === undefined ? {} : { command: spec.command }), args: spec.args,
              ports: [{ name: 'http', containerPort: PORT }],
              readinessProbe: { httpGet: { path: '/healthz', port: PORT }, periodSeconds: 5 },
              livenessProbe: { httpGet: { path: '/healthz', port: PORT }, periodSeconds: 15, failureThreshold: 4 },
              resources: {
                requests: { memory: spec.memory, cpu: spec.cpu, 'ephemeral-storage': spec.tmp },
                limits: { memory: spec.memory, cpu: spec.cpu, 'ephemeral-storage': spec.tmp },
              },
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] }, runAsNonRoot: true },
              volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
            }],
            volumes: [{ name: 'tmp', emptyDir: { sizeLimit: spec.tmp } }],
          },
        },
      },
    });
    objects.push({
      apiVersion: 'v1', kind: 'Service',
      metadata: { name: c, namespace: s.namespace, labels: labels(c) },
      spec: { type: 'ClusterIP', selector: { 'silo.io/component': c }, ports: [{ name: 'http', port: PORT, targetPort: PORT }] },
    });
  }
  objects.push({
    apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy',
    metadata: { name: 'silo-sandbox', namespace: s.namespace, labels: { 'app.kubernetes.io/managed-by': 'silo' } },
    spec: {
      podSelector: {},
      policyTypes: ['Ingress', 'Egress'],
      ingress: [{
        from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': s.siloNamespace } } }],
        ports: [{ protocol: 'TCP', port: PORT }],
      }],
      // Nothing out: not the internet, not Silo, not even the cluster's DNS. The runners answer; they never ask.
      egress: [],
    },
  });
  return objects;
}
