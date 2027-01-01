// A stand-in for the metadata server a Google machine has, for proving the pilot host on a laptop (ENG-866): it hands
// the cluster's processes the operator's own gcloud token, as the host's metadata server hands them the machine's
// service account's, so Cloud KMS, Cloud Storage and Vertex AI are reached as they will be on the host. It listens on
// this machine's loopback only (Docker Desktop carries host.k3d.internal to it), never on the network.
//
//   node deploy/pilot/metadataStandIn.mjs <port> <project>

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const [port = '8089', project] = process.argv.slice(2);
if (!project) { console.error('usage: node metadataStandIn.mjs <port> <project>'); process.exit(2); }
const run = promisify(execFile);
let cached = { token: '', until: 0 };
async function token() {
  if (Date.now() < cached.until) return cached.token;
  const { stdout } = await run('gcloud', ['auth', 'print-access-token']);
  cached = { token: stdout.trim(), until: Date.now() + 10 * 60_000 };
  return cached.token;
}

createServer(async (req, res) => {
  const reply = (status, body, type = 'text/plain') => res.writeHead(status, { 'metadata-flavor': 'Google', 'content-type': type }).end(body);
  if (req.headers['metadata-flavor'] !== 'Google') return reply(403, 'Missing Metadata-Flavor: Google');
  const url = (req.url ?? '').split('?')[0];
  try {
    if (url.endsWith('/instance/service-accounts/default/token')) {
      return reply(200, JSON.stringify({ access_token: await token(), expires_in: 300, token_type: 'Bearer' }), 'application/json');
    }
    if (url.endsWith('/project/project-id')) return reply(200, project);
    if (url.endsWith('/project/numeric-project-id')) return reply(200, '0');
    if (url.endsWith('/instance/service-accounts/default/email')) return reply(200, 'operator@stand-in');
    if (url.endsWith('/instance/service-accounts/default/scopes')) return reply(200, 'https://www.googleapis.com/auth/cloud-platform');
    if (url === '/' || url.startsWith('/computeMetadata/v1')) return reply(200, '');
    return reply(404, 'not found');
  } catch (error) {
    return reply(503, `no token: ${error instanceof Error ? error.message : error}`);
  }
}).listen(Number(port), '127.0.0.1', () => console.log(`metadata stand-in on 127.0.0.1:${port} for ${project}`));
