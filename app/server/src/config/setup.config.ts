// D432: the throwaway setup environment (infra/setupEnvironment.infra.ts), off unless configured. Kubernetes on a hosted
// or self-managed cell, in the setup namespace (whose network policy lets its pods reach only Silo's proxy); Docker on
// the machine running npm run try. Never on an air-gapped install (Tommy: "we obvs wouldnt do that on an airgapped
// deployment"): there is nowhere to install a provider's tool from, and nothing may reach out. In production the image
// is pinned by its digest.

import { z } from 'zod';
import { parseSection, read, zBool, zPositiveInt, type Env } from './env.config.ts';

export const SETUP_ENVIRONMENTS = ['none', 'docker', 'kubernetes'] as const;

const base = {
  image: z.string().min(1).max(300).default('node:24-bookworm-slim'),
  timeoutSeconds: zPositiveInt(1_800).default(300),
  memoryMib: zPositiveInt(8_192).default(1_024),
  cpus: zPositiveInt(4).default(1),
  /** The port Silo's proxy listens on for the environments (0: any free port, development). */
  proxyPort: z.coerce.number().int().min(0).max(65_535).default(0),
  /** How an environment reaches the proxy: this process's address in the cluster (its pod IP), or host.docker.internal. */
  proxyHost: z.string().min(1).max(253),
  /** Development: environments may reach this machine and plain HTTP (a local registry). */
  allowPrivate: zBool.default(false),
};

const schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('docker'), ...base, proxyHost: base.proxyHost.default('host.docker.internal'), docker: z.string().min(1).default('docker'),
    registry: z.url({ protocol: /^https?$/ }).optional() }),
  z.object({
    kind: z.literal('kubernetes'), ...base,
    kubernetes: z.string().min(1).default('in_cluster'),
    namespace: z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).default('silo-setup'),
    tokenFile: z.string().optional(), caFile: z.string().optional(),
    runtimeClass: z.string().regex(/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/).optional(),
  }),
]);

export type SetupConfig = z.output<typeof schema>;

export function loadSetupConfig(env: Env, problems: string[], cell: { airGapped: boolean; production: boolean } | undefined): SetupConfig | undefined {
  const kind = read(env, 'SETUP_ENVIRONMENT');
  if (kind === undefined || kind === 'none') return undefined;
  if (cell?.airGapped === true) {
    problems.push('SETUP_ENVIRONMENT: an air-gapped install runs no setup environment (D432)');
    return undefined;
  }
  const parsed = parseSection(schema, {
    kind, image: read(env, 'SETUP_IMAGE'), timeoutSeconds: read(env, 'SETUP_TIMEOUT_SECONDS'), memoryMib: read(env, 'SETUP_MEMORY_MIB'),
    cpus: read(env, 'SETUP_CPUS'), proxyPort: read(env, 'SETUP_PROXY_PORT'), proxyHost: read(env, 'SETUP_PROXY_HOST'),
    allowPrivate: read(env, 'SETUP_ALLOW_PRIVATE'), docker: read(env, 'SETUP_DOCKER'), registry: read(env, 'SETUP_REGISTRY'),
    kubernetes: read(env, 'SETUP_KUBERNETES'), namespace: read(env, 'SETUP_NAMESPACE'), tokenFile: read(env, 'SETUP_KUBERNETES_TOKEN_FILE'),
    caFile: read(env, 'SETUP_KUBERNETES_CA_FILE'), runtimeClass: read(env, 'SETUP_RUNTIME_CLASS'),
  }, {
    kind: 'SETUP_ENVIRONMENT', image: 'SETUP_IMAGE', timeoutSeconds: 'SETUP_TIMEOUT_SECONDS', memoryMib: 'SETUP_MEMORY_MIB', cpus: 'SETUP_CPUS',
    proxyPort: 'SETUP_PROXY_PORT', proxyHost: 'SETUP_PROXY_HOST', allowPrivate: 'SETUP_ALLOW_PRIVATE', docker: 'SETUP_DOCKER', registry: 'SETUP_REGISTRY',
    kubernetes: 'SETUP_KUBERNETES', namespace: 'SETUP_NAMESPACE', tokenFile: 'SETUP_KUBERNETES_TOKEN_FILE', caFile: 'SETUP_KUBERNETES_CA_FILE',
    runtimeClass: 'SETUP_RUNTIME_CLASS',
  }, problems);
  if (parsed !== undefined && cell?.production === true) {
    if (parsed.kind === 'docker') problems.push('SETUP_ENVIRONMENT: production runs setup environments on Kubernetes, not Docker');
    if (!/@sha256:[0-9a-f]{64}$/.test(parsed.image)) problems.push('SETUP_IMAGE: production pins the image by its digest');
    if (parsed.allowPrivate) problems.push('SETUP_ALLOW_PRIVATE: development only');
  }
  return parsed;
}
