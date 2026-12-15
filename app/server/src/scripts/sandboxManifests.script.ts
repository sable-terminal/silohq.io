// Prints a cell's sandbox objects (ENG-629, ENG-624; infra/sandboxPods.infra.ts) as one Kubernetes List, for
// `kubectl apply -f -`, and the three URLs its services are configured with, on stderr.
//
// Usage: SERVER_IMAGE=…@sha256:… COMPUTE_PYTHON_IMAGE=…@sha256:… COMPUTE_TOOLCHAIN_IMAGE=…@sha256:… \
//   node src/scripts/sandboxManifests.script.ts | kubectl apply -f -
// Optional: SANDBOX_NAMESPACE (silo-sandbox), SILO_NAMESPACE (silo), SANDBOX_RUNTIME_CLASS (gvisor; "none" for none).

import { sandboxPodObjects, serviceUrls } from '../infra/sandboxPods.infra.ts';

const need = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    process.stderr.write(`${name} is needed: the image by its digest\n`);
    process.exit(2);
  }
  return value;
};
const namespace = process.env['SANDBOX_NAMESPACE'] ?? 'silo-sandbox';
const runtime = process.env['SANDBOX_RUNTIME_CLASS'] ?? 'gvisor';
const items = sandboxPodObjects({
  namespace, siloNamespace: process.env['SILO_NAMESPACE'] ?? 'silo',
  images: { server: need('SERVER_IMAGE'), computePython: need('COMPUTE_PYTHON_IMAGE'), computeToolchains: need('COMPUTE_TOOLCHAIN_IMAGE') },
  runtimeClass: runtime === 'none' ? undefined : runtime,
});
process.stdout.write(`${JSON.stringify({ apiVersion: 'v1', kind: 'List', items }, null, 2)}\n`);
for (const [name, url] of Object.entries(serviceUrls(namespace))) process.stderr.write(`${name}=${url}\n`);
