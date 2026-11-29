// Silo on this machine, for a person to use by hand (`npm run try`): the web client served by a
// gateway at http://localhost:4000 (PORT to change it) over the recognition cell the browser tests
// use, its suppliers held in two systems (a CRM and an ERP) with orders, deliveries and notes. The
// export is built first, as a release builds it. Everything lives in a throwaway database that is
// dropped on Ctrl-C, so each run starts from the same place. People's own accounts, listed in
// tests/tryAccounts.local.json (not committed), are made afresh each run as Enterprise
// organisations of their own (tryAccounts.helper.ts).
//
// Not here: a language model (Ask and typed questions are refused, as in a cell with none
// configured), live change streams, and the services of audit, billing, discovery, the FDE,
// exports, migrations and warehouses: their pages say they could not load. Without billing, a
// sign-up's checkout or pilot does not start; an Enterprise enquiry is received. Siloes start switched off, as for any organisation; an admin switches them on. It needs the local stack running
// (`npm run db:up` and `npm run infra:up` in app/server).

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { saveObjectSet } from '../../server/src/contracts/ontology/objectSet.contract.ts';
import { createAdminPortalService } from '../../server/src/routes/admin-portal/index.route.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { service as canvasLayoutService } from '../../server/src/routes/canvas-layout/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { service as recognitionService } from '../../server/src/routes/recognition/index.route.ts';
import { createFilesService } from '../../server/src/routes/files/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSchedulerService } from '../../server/src/routes/scheduler/index.route.ts';
import { service as searchService } from '../../server/src/routes/search/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../server/src/routes/siloes-import/index.route.ts';
import { service as simulationService } from '../../server/src/routes/simulation/index.route.ts';
import { service as studioService } from '../../server/src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { LOCAL } from '../../server/tests/infra/services.helper.ts';
import { PASSWORD } from '../../server/tests/services/connect.helper.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { startRecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, skip, WEB_DIR } from './browser.helper.ts';
import { ACCOUNTS_FILE, readAccounts, seedAccounts } from './tryAccounts.helper.ts';

if (skip !== false && skip !== 'no Chrome here') {
  console.error(`Cannot start: ${skip}.`);
  process.exit(1);
}
// Read before the build, so a mistake in the file is said at once.
const accounts = readAccounts();

const port = Number(process.env['PORT'] ?? 4000);
const origin = `http://localhost:${port}`;
// Files and imported Siloes are kept in memory; the buckets are named only.
const s3 = { OBJECT_STORE: 's3', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true' };
const silo = { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' };
// Storage that signs no reads, as S3 here: an imported item opens in the reply, shown from a blob.
const unsigned = () => { const { signRead: _never, ...rest } = createMemoryStore(); return rest; };

console.log('Building the web client…');
await buildExport();
console.log('Starting the cell…');
const r = await startRecognitionCell([
  { definition: compileService, name: 'compile' },
  // Findings, Lenses and detectors (spec 38), against the cell's stand-in model.
  { definition: recognitionService, name: 'recognition' },
  { definition: searchService, name: 'search' },
  { definition: simulationService, name: 'simulation' },
  { definition: approvalsService, name: 'approvals' },
  { definition: createSchedulerService(), name: 'scheduler', env: { SCHEDULER_TICK_MS: '60000' } },
  // Import Siloes before Files, which calls it.
  // Files' text, transcripts and map tiles are read as they arrive; nothing is loaded into a warehouse (there is none here).
  { definition: createSiloesImportService({ store: unsigned(), schedule: 'files' }), name: 'siloes-import', env: { ...s3, ...silo, OBJECT_BUCKET_SILOES: 'silo-test-siloes' } },
  { definition: createFilesService({ store: createMemoryStore() }), name: 'files', env: { ...s3, OBJECT_BUCKET_FILES: 'silo-test-files' } },
  { definition: studioService, name: 'studio', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
  { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: silo },
  { definition: createWorkspaceService(), name: 'workspace' },
  { definition: canvasLayoutService, name: 'canvas-layout', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
  { definition: createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), name: 'ask' },
  // Support tickets, staff access and Enterprise enquiries; no member of staff signs in here.
  {
    definition: createAdminPortalService({ sweep: false }), name: 'admin-portal', env: {
      IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: 'https://staff.silo.test', ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
      ADMIN_PORTAL_PUBLIC_PORT: '0', ADMIN_PORTAL_IDP_ISSUER: 'https://idp.silo.test', ADMIN_PORTAL_IDP_CLIENT_ID: 'silo-staff-portal',
      ADMIN_PORTAL_IDP_CLIENT_SECRET: randomBytes(24).toString('base64url'), ADMIN_PORTAL_IDP_REDIRECT_URI: 'https://staff.silo.test/sso/callback',
      ADMIN_PORTAL_GROUP_CAPABILITIES: '{}',
    },
  },
  {
    definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: origin, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
      GATEWAY_WEB_ROOT: path.join(WEB_DIR, 'out'),
      // One person clicking about; the per-session limit is the gateway's own suite's to test.
      GATEWAY_REQUESTS_PER_SESSION: '100000',
    },
  },
]);

// One saved set to start from, as an analyst would have made.
const region = r.prop('supplier', 'region');
await r.gateway.call(saveObjectSet, {
  body: { name: 'North suppliers', definition: { kind: 'filter', base: { objectTypeId: r.type('supplier').id }, predicate: { cel: 'object.region == "north"', properties: [region] } } },
}, r.keyed(r.root));

// People's own accounts, each an Enterprise organisation of its own (tryAccounts.helper.ts).
const seeded = await seedAccounts(r, accounts);
const own = seeded.map((s) => `
  Organisation  ${s.slug}  (Enterprise, ${s.seats} seats)
  Sign in as    ${s.email.padEnd(21)} (Super admin, ${s.name})
  Password      as in ${path.relative(process.cwd(), ACCOUNTS_FILE)}
`).join('');

console.log(`
Silo is running at ${origin}/  (open it in Chrome)

  Organisation  acme
  Password      ${PASSWORD}
  Sign in as    root@acme.example     (Admin)
                editor@acme.example   (Super admin)
                viewer@acme.example   (Member)
${own}
Ctrl-C stops it and throws its data away.`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping…');
  await r.close();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
