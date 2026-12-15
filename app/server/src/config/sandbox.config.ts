// ENG-629: where sandboxed code (D323) runs. Never in a service process: in the sandbox runner, a process holding no
// credentials (utils/sandboxRunner.util.ts).
// - SANDBOX_RUNNER_URL unset (development, tests, npm run try): each service process starts its own runner as a child.
// - SANDBOX_RUNNER_URL set: the cell's runner pods, on their own node pool, under gVisor where the cell has it. A
//   production process whose services run code requires it (index.config.ts), and in production a run with no runner
//   configured is refused rather than started in a child (utils/sandbox.util.ts), so a cell never runs code in a
//   service's own pod.

import { z } from 'zod';
import { parseSection, read, type Env } from './env.config.ts';

const schema = z.object({ runnerUrl: z.url({ protocol: /^https?$/ }).optional() });

export type SandboxConfig = z.output<typeof schema>;

/**
 * The cell's sandbox (infra/sandboxPods.infra.ts): Deployments that are not services, in their own namespace, each with an
 * image a release carries (ENG-630), rolled before the services that call them, the compute runners first.
 */
export const SANDBOX_COMPONENTS = ['compute-python', 'compute-toolchains', 'sandbox-runner'] as const;
export type SandboxComponent = (typeof SANDBOX_COMPONENTS)[number];

/** The services whose code paths run sandboxed code: actions (and revert, through it), Connect's REST hooks, the executor, ontology, Studio, the Workspace. */
export const SANDBOX_SERVICES = ['actions', 'revert', 'connect-runtime', 'executor', 'ontology', 'studio', 'workspace'] as const;

export function loadSandboxConfig(env: Env, problems: string[]): SandboxConfig {
  return parseSection(schema, { runnerUrl: read(env, 'SANDBOX_RUNNER_URL') }, { runnerUrl: 'SANDBOX_RUNNER_URL' }, problems) ?? { runnerUrl: undefined };
}
