// Prints a cell's browser namespace objects (ENG-628; infra/browserRunner.infra.ts) as one Kubernetes List, for
// `kubectl apply -f -`: the namespace (restricted), its network policy (reached only by Silo's services on the browser's
// port, reaching only the proxy on BROWSER_PROXY_PORT) and the Role fde-orchestrator's service account runs pods with.
// The pods themselves are made per run by fde-orchestrator, from BROWSER_IMAGE pinned by its digest.
//
// Usage: BROWSER_PROXY_PORT=8899 node src/scripts/browserManifests.script.ts | kubectl apply -f -
// Optional: BROWSER_NAMESPACE (silo-browser), SILO_NAMESPACE (silo), BROWSER_SERVICE_ACCOUNT (fde-orchestrator).

import { browserNamespaceObjects } from '../infra/browserRunner.infra.ts';

const port = Number(process.env['BROWSER_PROXY_PORT'] ?? '');
if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
  process.stderr.write('BROWSER_PROXY_PORT is needed: the fixed port fde-orchestrator\'s proxy listens on for the browsers\n');
  process.exit(2);
}
const items = browserNamespaceObjects({
  namespace: process.env['BROWSER_NAMESPACE'] ?? 'silo-browser', siloNamespace: process.env['SILO_NAMESPACE'] ?? 'silo', proxyPort: port,
  serviceAccount: process.env['BROWSER_SERVICE_ACCOUNT'] ?? 'fde-orchestrator',
});
process.stdout.write(`${JSON.stringify({ apiVersion: 'v1', kind: 'List', items }, null, 2)}\n`);
