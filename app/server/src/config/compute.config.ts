// ENG-624: the container tier (utils/computeTier.util.ts), where Python with the approved libraries runs and Rust, C,
// C++ and Go are compiled to WebAssembly. Off unless configured: without it, such code is refused, saying why.
// - COMPUTE_TIER=docker (npm run try, development): a long-lived, locked-down container per image on this machine.
//   The images are built by npm run compute:images; COMPUTE_DOCKER_RUNTIME=runsc runs them under gVisor where this
//   machine has it.
// - COMPUTE_TIER=remote (a cell): the cell's compute pods, COMPUTE_PYTHON_URL and COMPUTE_TOOLCHAIN_URL, on their own
//   node pool under gVisor, with nothing of Silo's in them and no network out. Production uses only this.
// An air-gapped cell runs it as any other: nothing in the tier reaches out, and its images are mirrored.

import { z } from 'zod';
import { parseSection, read, zPositiveInt, type Env } from './env.config.ts';

const schema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('docker'),
    docker: z.string().min(1).default('docker'),
    pythonImage: z.string().min(1).max(300).default('silo-compute-python:dev'),
    toolchainImage: z.string().min(1).max(300).default('silo-compute-toolchains:dev'),
    runtime: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/).optional(),
    memoryMib: zPositiveInt(65_536).default(4_096),
    cpus: zPositiveInt(64).default(2),
  }),
  z.object({
    kind: z.literal('remote'),
    pythonUrl: z.url({ protocol: /^https?$/ }),
    toolchainUrl: z.url({ protocol: /^https?$/ }),
  }),
]);

export type ComputeConfig = z.output<typeof schema>;

export function loadComputeConfig(env: Env, problems: string[], production: boolean): ComputeConfig | undefined {
  const kind = read(env, 'COMPUTE_TIER');
  if (kind === undefined || kind === 'none') return undefined;
  const parsed = parseSection(schema, {
    kind, docker: read(env, 'COMPUTE_DOCKER'), pythonImage: read(env, 'COMPUTE_PYTHON_IMAGE'), toolchainImage: read(env, 'COMPUTE_TOOLCHAIN_IMAGE'),
    runtime: read(env, 'COMPUTE_DOCKER_RUNTIME'), memoryMib: read(env, 'COMPUTE_MEMORY_MIB'), cpus: read(env, 'COMPUTE_CPUS'),
    pythonUrl: read(env, 'COMPUTE_PYTHON_URL'), toolchainUrl: read(env, 'COMPUTE_TOOLCHAIN_URL'),
  }, {
    kind: 'COMPUTE_TIER', docker: 'COMPUTE_DOCKER', pythonImage: 'COMPUTE_PYTHON_IMAGE', toolchainImage: 'COMPUTE_TOOLCHAIN_IMAGE',
    runtime: 'COMPUTE_DOCKER_RUNTIME', memoryMib: 'COMPUTE_MEMORY_MIB', cpus: 'COMPUTE_CPUS', pythonUrl: 'COMPUTE_PYTHON_URL', toolchainUrl: 'COMPUTE_TOOLCHAIN_URL',
  }, problems);
  if (parsed?.kind === 'docker' && production) problems.push('COMPUTE_TIER: production runs the container tier on the cell\'s compute pods (remote), not Docker');
  return parsed;
}
