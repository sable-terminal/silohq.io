// ENG-628: the browser runner (infra/browserRunner.infra.ts), off unless configured. A browser the cell runs, to operate
// the apps Silo generates as a person would before anyone is shown them. Its only way out is Silo's allowlisting proxy,
// which reaches the cell's own origin (BROWSER_ORIGIN: its web client and gateway) and nothing else.
// - BROWSER_RUNNER=kubernetes (hosted and self-managed cells, air-gapped included: it reaches only the cell itself): a
//   pod per run in BROWSER_NAMESPACE, from BROWSER_IMAGE pinned by its digest and mirrored, under the sandboxed runtime
//   class, deleted when the run ends. Production uses only this.
// - BROWSER_RUNNER=docker (npm run try): a container per run on this machine, from the image npm run browser:image builds.
// - BROWSER_RUNNER=local (development and tests): Chrome on this machine (BROWSER_CHROME_PATH), started by the same
//   server script the image runs, its traffic through the same proxy. Nothing isolates it but the proxy.

import { z } from 'zod';
import { parseSection, read, zPositiveInt, type Env } from './env.config.ts';

export const BROWSER_RUNNERS = ['none', 'local', 'docker', 'kubernetes'] as const;
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const base = {
  /** The cell's own origin: the one place its browsers may reach. */
  origin: z.url({ protocol: /^https?$/ }),
  timeoutSeconds: zPositiveInt(3_600).default(600),
  memoryMib: zPositiveInt(16_384).default(2_048),
  cpus: zPositiveInt(8).default(2),
  /** The port Silo's proxy listens on for the browsers (0: any free port, development). */
  proxyPort: z.coerce.number().int().min(0).max(65_535).default(0),
};

const schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), ...base, chromePath: z.string().min(1).max(1_000).default(MAC_CHROME), proxyHost: z.string().min(1).max(253).default('127.0.0.1') }),
  z.object({
    kind: z.literal('docker'), ...base, docker: z.string().min(1).default('docker'), image: z.string().min(1).max(300).default('silo-browser:dev'),
    /** How a container reaches the proxy on this machine. */
    proxyHost: z.string().min(1).max(253).default('host.docker.internal'),
  }),
  z.object({
    kind: z.literal('kubernetes'), ...base, image: z.string().min(1).max(300),
    /** How a pod reaches the proxy: this process's own address in the cluster (the downward API's status.podIP). */
    proxyHost: z.string().min(1).max(253),
    kubernetes: z.string().min(1).default('in_cluster'),
    namespace: z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/).default('silo-browser'),
    tokenFile: z.string().optional(), caFile: z.string().optional(),
    runtimeClass: z.string().regex(/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/).optional(),
  }),
]);

export type BrowserConfig = z.output<typeof schema>;

export function loadBrowserConfig(env: Env, problems: string[], production: boolean, publicOrigin: string | undefined): BrowserConfig | undefined {
  const kind = read(env, 'BROWSER_RUNNER');
  if (kind === undefined || kind === 'none') return undefined;
  const parsed = parseSection(schema, {
    kind, origin: read(env, 'BROWSER_ORIGIN') ?? publicOrigin, timeoutSeconds: read(env, 'BROWSER_TIMEOUT_SECONDS'), memoryMib: read(env, 'BROWSER_MEMORY_MIB'),
    cpus: read(env, 'BROWSER_CPUS'), proxyPort: read(env, 'BROWSER_PROXY_PORT'), proxyHost: read(env, 'BROWSER_PROXY_HOST'),
    chromePath: read(env, 'BROWSER_CHROME_PATH'), docker: read(env, 'BROWSER_DOCKER'), image: read(env, 'BROWSER_IMAGE'),
    kubernetes: read(env, 'BROWSER_KUBERNETES'), namespace: read(env, 'BROWSER_NAMESPACE'), tokenFile: read(env, 'BROWSER_KUBERNETES_TOKEN_FILE'),
    caFile: read(env, 'BROWSER_KUBERNETES_CA_FILE'), runtimeClass: read(env, 'BROWSER_RUNTIME_CLASS'),
  }, {
    kind: 'BROWSER_RUNNER', origin: 'BROWSER_ORIGIN', timeoutSeconds: 'BROWSER_TIMEOUT_SECONDS', memoryMib: 'BROWSER_MEMORY_MIB', cpus: 'BROWSER_CPUS',
    proxyPort: 'BROWSER_PROXY_PORT', proxyHost: 'BROWSER_PROXY_HOST', chromePath: 'BROWSER_CHROME_PATH', docker: 'BROWSER_DOCKER', image: 'BROWSER_IMAGE',
    kubernetes: 'BROWSER_KUBERNETES', namespace: 'BROWSER_NAMESPACE', tokenFile: 'BROWSER_KUBERNETES_TOKEN_FILE', caFile: 'BROWSER_KUBERNETES_CA_FILE',
    runtimeClass: 'BROWSER_RUNTIME_CLASS',
  }, problems);
  if (parsed !== undefined && production) {
    if (parsed.kind !== 'kubernetes') problems.push('BROWSER_RUNNER: production runs the browser in the cell\'s own pods (kubernetes), never on a machine\'s own Chrome or Docker');
    else if (!/@sha256:[0-9a-f]{64}$/.test(parsed.image)) problems.push('BROWSER_IMAGE: production pins the image by its digest');
    if (new URL(parsed.origin).protocol !== 'https:') problems.push('BROWSER_ORIGIN: production reaches the cell over HTTPS');
  }
  return parsed;
}
