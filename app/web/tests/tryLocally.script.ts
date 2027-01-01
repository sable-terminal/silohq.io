// Silo on this machine, for a person to use by hand (`npm run try`): the web client served by a
// gateway at http://localhost:4000 (PORT to change it) over the recognition cell the browser tests
// use, its suppliers held in two systems (a CRM and an ERP) with orders, deliveries and notes. The
// export is built first, as a release builds it. People's own accounts, listed in
// tests/tryAccounts.local.json (not committed), are made as Enterprise organisations of their own
// (tryAccounts.helper.ts).
//
// It keeps its data, as a Silo does: the databases (silo_try_<port>_cell and _dir), the secrets
// that seal connections' credentials and sign sessions, and uploaded files, in
// tests/tryData.local/<port>/ (not committed). Stopping it and starting it again carries on where
// it was; `npm run try -- --fresh` starts again from nothing. Nothing kept is ever deleted to start
// again (Tommy, 4 December 2026): the folder and its databases are set aside under a dated name
// (tryData.local/<port>-aside-<when>/, silo_try_<port>_aside_<when>_cell and _dir), and
// `npm run try -- --restore` brings the latest back, setting aside what is there now. Until release
// the schema is one migration edited in place: after it changes, saved data is carried over where it
// can be, and Silo says so where it cannot.
//
// Connecting real systems (D366): the connector builder, OAuth sign-in (the provider sends the
// person back to http://localhost:4000/connect/oauth/), schema inference and conformance run, with
// requests going out to the internet as a cell's do. The builder's model is a stand-in unless a
// Vertex AI project is named: SILO_TRY_VERTEX_PROJECT (and SILO_TRY_VERTEX_REGION, default
// europe-west2, as this cell is UK resident and refuses a route elsewhere; SILO_TRY_VERTEX_MODEL,
// default gemini-2.5-flash, the strongest served in London), signed in as gcloud is on this
// machine, its token handed to the gateway by a stand-in for the metadata server a cell has.
//
// D387: Claude instead, for Ask, the builder and values read from text: SILO_TRY_CLAUDE_KEY_FILE names a file
// holding an Anthropic API key (Anthropic's own API: for local testing only, as it keeps what it is sent for a time),
// or SILO_TRY_CLAUDE_VERTEX=1 reaches Claude on Vertex AI in SILO_TRY_VERTEX_PROJECT (SILO_TRY_CLAUDE_REGION, default
// eu, the multi-region where Claude's models are offered in Europe). SILO_TRY_CLAUDE_MODEL, default
// claude-opus-5-5. Embeddings stay with Vertex AI's Gemini routes or the stand-in.
//
// Not here: a language model for Ask unless a Vertex project is named (without one, Ask and typed
// questions are refused, as in a cell with none configured), and the Warehouse's own services: their pages say they could
// not load. Import Siloes load into a stand-in warehouse kept on disk (D400). Billing runs against a stand-in payment
// provider (ENG-782): its checkout is a page here whose Pay button does what the provider would (the subscription, or a
// pilot's paid invoice, told to Silo by a signed webhook), so a sign-up opens once paid; no card is taken.
// The audit log, lineage, undo, live state, discovery, the AI FDE, exit exports, residency and
// rendering run as in a cell. An Enterprise enquiry is received. Siloes start switched off, as for any organisation; an admin switches them on. It needs the local stack running
// (`npm run db:up` and `npm run infra:up` in app/server).

import { execFile, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { saveObjectSet } from '../../server/src/contracts/ontology/objectSet.contract.ts';
import { createAdminPortalService } from '../../server/src/routes/admin-portal/index.route.ts';
import { createBillingService } from '../../server/src/routes/billing/index.route.ts';
import { FAKE_API_KEY, FAKE_WEBHOOK_SECRET, startFakePayments } from '../../server/tests/services/fakePayments.helper.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as builderService } from '../../server/src/routes/connector-builder/index.route.ts';
import { service as visualBuilderService } from '../../server/src/routes/visual-builder/index.route.ts';
import { createConnectorMaintenanceService } from '../../server/src/routes/connector-maintenance/index.route.ts';
import { createChangeStreamService } from '../../server/src/routes/change-stream/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { createAuditService } from '../../server/src/routes/audit/index.route.ts';
import { createDiscoveryService } from '../../server/src/routes/discovery/index.route.ts';
import { service as evaluatorService } from '../../server/src/routes/expression-evaluator/index.route.ts';
import { createFdeOrchestratorService } from '../../server/src/routes/fde-orchestrator/index.route.ts';
import { createLineageService } from '../../server/src/routes/lineage/index.route.ts';
import { createOrgExportService } from '../../server/src/routes/org-export/index.route.ts';
import { createOutboxRelayService } from '../../server/src/routes/outbox-relay/index.route.ts';
import { service as renderService } from '../../server/src/routes/render/index.route.ts';
import { service as revertService } from '../../server/src/routes/revert/index.route.ts';
import { createStatePlaneService } from '../../server/src/routes/state-plane/index.route.ts';
import { createTenantMigrationsService } from '../../server/src/routes/tenant-migrations/index.route.ts';
import { service as inferenceService } from '../../server/src/routes/schema-inference/index.route.ts';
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
import { renameKept, SchemaChangedError } from '../../server/tests/db/harness.helper.ts';
import { newCellKeys, PASSWORD, type CellKeys } from '../../server/tests/services/connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, skip, WEB_DIR } from './browser.helper.ts';
import { ACCOUNTS_FILE, readAccounts, seedAccounts } from './tryAccounts.helper.ts';
import { createKeptStore } from './tryStore.helper.ts';
import { createKeptBigQuery } from './tryWarehouse.helper.ts';
import { createImportLoaderService } from '../../server/src/routes/import-loader/index.route.ts';
import { createSiloStore } from '../../server/src/services/connect-runtime/siloStore.service.ts';

if (skip !== false && skip !== 'no Chrome here') {
  console.error(`Cannot start: ${skip}.`);
  process.exit(1);
}
// Read before the build, so a mistake in the file is said at once.
// SILO_TRY_NO_ACCOUNTS=1: only the built-in organisations (acme), none from the accounts file (a second Silo for checking pages).
const accounts = process.env['SILO_TRY_NO_ACCOUNTS'] === '1' ? [] : readAccounts();

const port = Number(process.env['PORT'] ?? 4000);
const origin = `http://localhost:${port}`;
/** D432: Docker on this machine, for the setup environment a provider's own tool runs in. */
const dockerHere = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' }).status === 0;
/**
 * ENG-624: the container tier on Docker, where its images are built (npm run compute:images in app/server): Python with
 * the approved libraries, and Rust, C, C++ and Go. One OS process hosts every service here, so the services that run
 * code share it.
 */
const computeImages = ['silo-compute-python:dev', 'silo-compute-toolchains:dev'];
const computeHere = dockerHere && computeImages.every((image) => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0);
const computeEnv: Record<string, string> = computeHere ? { COMPUTE_TIER: 'docker' } : {};
if (dockerHere && !computeHere) console.log('Python with libraries, and Rust, C, C++ and Go, are off: build their images with `npm run compute:images` in app/server.');
/**
 * ENG-628: the browser the AI FDE's app tests run in, reaching only this Silo: a container per run where its image is built
 * (npm run browser:image in app/server), otherwise this machine's Chrome, its traffic held to the same proxy.
 */
const browserImageHere = dockerHere && spawnSync('docker', ['image', 'inspect', 'silo-browser:dev'], { stdio: 'ignore' }).status === 0;
const chromeHere = existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const browserEnv: Record<string, string> = browserImageHere ? { BROWSER_RUNNER: 'docker', BROWSER_ORIGIN: origin }
  : chromeHere ? { BROWSER_RUNNER: 'local', BROWSER_ORIGIN: origin } : {};
if (!browserImageHere && !chromeHere) console.log('App tests in a browser are off: build the image with `npm run browser:image` in app/server.');
// Each service on a fixed port, so every one knows every other's address from the start, as in a cell (a Silo on 4000 takes 20000 on, one on 4100 21000 on).
const portBase = 20_000 + (port % 4_000) * 10;

// What is kept between runs, a folder for each port (tests/tryData.local/4000/): the secrets, files,
// and a note written once a first run has made everything, without which the data is not reused.
const fresh = process.argv.includes('--fresh');
const keptRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tryData.local');
const kept = path.join(keptRoot, String(port));
const keptDb = `silo_try_${port}`;
const keysFile = path.join(kept, 'keys.json');
const savedFile = path.join(kept, 'saved.json');

// Never deleted to start again (Tommy, 4 Dec 2026): what is kept is set aside under the time it was set aside (UTC), the
// folder and its databases alike, and --restore brings the latest back.
const aside = (when: string) => ({ folder: path.join(keptRoot, `${port}-aside-${when}`), db: `${keptDb}_aside_${when}` });
const asideTimes = (): string[] => (existsSync(keptRoot) ? readdirSync(keptRoot) : [])
  .map((n) => new RegExp(`^${port}-aside-(\\d{8}_\\d{6})$`).exec(n)?.[1]).filter((w): w is string => w !== undefined).sort();
const whenSaid = (when: string) => new Date(`${when.slice(0, 4)}-${when.slice(4, 6)}-${when.slice(6, 8)}T${when.slice(9, 11)}:${when.slice(11, 13)}:${when.slice(13, 15)}Z`)
  .toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
/** Sets aside what is kept for this port, if anything is; says when it was set aside, or undefined where nothing was there. */
async function setAside(): Promise<string | undefined> {
  const when = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const to = aside(when);
  const renamed = await renameKept(keptDb, to.db);
  const hadFolder = existsSync(kept);
  if (hadFolder) renameSync(kept, to.folder);
  return renamed > 0 || hadFolder ? when : undefined;
}
let setAsideAt: string | undefined;
if (process.argv.includes('--restore')) {
  const latest = asideTimes().at(-1);
  if (latest === undefined) {
    console.error(`Nothing has been set aside for port ${port}, so there is nothing to bring back.`);
    process.exit(1);
  }
  setAsideAt = await setAside();
  await renameKept(aside(latest).db, keptDb);
  if (existsSync(aside(latest).folder)) renameSync(aside(latest).folder, kept);
  console.log(`Brought back the data set aside on ${whenSaid(latest)}.${setAsideAt !== undefined ? ` What was there is set aside in turn (${whenSaid(setAsideAt)}).` : ''}`);
}

const reuse = !fresh && existsSync(savedFile) && existsSync(keysFile);
interface KeptKeys extends CellKeys { gatewayHashKey: string; adminPortalHashKey: string }
let keys: KeptKeys;
if (reuse) {
  keys = JSON.parse(readFileSync(keysFile, 'utf8')) as KeptKeys;
} else {
  setAsideAt = await setAside();
  mkdirSync(kept, { recursive: true });
  keys = { ...newCellKeys(), gatewayHashKey: randomBytes(32).toString('base64'), adminPortalHashKey: randomBytes(32).toString('base64') };
  writeFileSync(keysFile, JSON.stringify(keys), { mode: 0o600 });
}
const keptStore = (name: string) => createKeptStore(path.join(kept, 'objects', name));
// D400: the warehouse an Import Silo loads into and is read from, kept beside the rest.
const warehouse = createKeptBigQuery(path.join(kept, 'bigquery.json'));
const bigQueryEnv = { BIGQUERY_PROJECT_ID: 'silo-try-local', BIGQUERY_LOCATION: 'europe-west2' };
// Files and imported Siloes are kept in memory; the buckets are named only.
const s3 = { OBJECT_STORE: 's3', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true' };
const silo = { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' };
// Storage that signs no reads, as S3 here: an imported item opens in the reply, shown from a blob.
const unsigned = () => { const { signRead: _never, ...rest } = keptStore('siloes'); return rest; };

// D366: the builder's model on Vertex AI, when a project is named; its access token from gcloud,
// served as a cell's metadata server serves its own (fetched again before it expires).
const vertexProject = process.env['SILO_TRY_VERTEX_PROJECT'];
const vertexRegion = process.env['SILO_TRY_VERTEX_REGION'] ?? 'europe-west2';
let metadataHost: string | undefined;
if (vertexProject !== undefined) {
  const run = promisify(execFile);
  const metadata = createServer((req, res) => {
    if (req.url !== '/computeMetadata/v1/instance/service-accounts/default/token' || req.headers['metadata-flavor'] !== 'Google') {
      res.writeHead(404).end();
      return;
    }
    // gcloud hands back the token it holds, which may have little of its hour left; saying it lasts five minutes has the
    // gateway ask again well before it lapses (ENG-804: a half-hour claim left Ask unable to reach the model).
    run('gcloud', ['auth', 'print-access-token']).then(({ stdout }) => {
      res.writeHead(200, { 'content-type': 'application/json', 'metadata-flavor': 'Google' }).end(JSON.stringify({ access_token: stdout.trim(), expires_in: 300, token_type: 'Bearer' }));
    }, () => res.writeHead(503).end());
  });
  await new Promise<void>((resolve) => metadata.listen(0, '127.0.0.1', resolve));
  metadataHost = `127.0.0.1:${(metadata.address() as { port: number }).port}`;
  metadata.unref();
}
// ENG-783: what each model costs, in pounds per million tokens (list prices at about $1.25 to the pound), so every call's
// cost is recorded (platform.model_calls.provider_cost) and a run's spend can be added up.
const PRICES: Record<string, { inputPerMillion: string; outputPerMillion: string; cacheReadPerMillion?: string; cacheWritePerMillion?: string }> = {
  // ENG-840: input Vertex reads from its cache at a tenth of the input price, as Google lists it.
  'gemini-2.5-flash': { inputPerMillion: '0.24', outputPerMillion: '2.00', cacheReadPerMillion: '0.024' },
  'gemini-2.5-pro': { inputPerMillion: '1.00', outputPerMillion: '8.00', cacheReadPerMillion: '0.10' },
  // ENG-786: Vertex AI's list price for a regional (non-global) endpoint such as europe-west2: $1.65 in, $9.90 out.
  'gemini-3.5-flash': { inputPerMillion: '1.32', outputPerMillion: '7.92', cacheReadPerMillion: '0.132' },
  'gemini-embedding-001': { inputPerMillion: '0.12', outputPerMillion: '0' },
  'claude-sonnet-5-5': { inputPerMillion: '1.60', outputPerMillion: '8.00', cacheReadPerMillion: '0.08', cacheWritePerMillion: '2.00' },
  'claude-opus-5-5': { inputPerMillion: '3.20', outputPerMillion: '16.00', cacheReadPerMillion: '0.16', cacheWritePerMillion: '4.00' },
};
const priced = (model: string) => (PRICES[model] === undefined ? {} : { pricing: PRICES[model] });
// ENG-577: Claude at a regional or EU endpoint on Vertex AI costs 10% more than at the global one (Anthropic's Vertex
// documentation), so a run's spend, and the ceilings read from it, count what is charged.
const pricedRegional = (model: string) => {
  const p = PRICES[model];
  return p === undefined ? {} : { pricing: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, (Number(v) * 1.1).toFixed(4)])) };
};
// The connector builder's model, and (the UI walkthrough) Ask's: questions compiled by the same model, so Ask can be used here too.
// ENG-786: questions worked out in steps on Gemini 3.5 Flash, as the UK cell does (SILO_TRY_VERTEX_ADVANCED_MODEL); the rest on 2.5 Flash.
const vertexRoute = (role: string, timeoutMs: number, maxOutputTokens: number, model = process.env['SILO_TRY_VERTEX_MODEL'] ?? 'gemini-2.5-flash') => ({
  role, provider: 'vertex_ai', endpoint: `https://${vertexRegion}-aiplatform.googleapis.com`, project: vertexProject, region: vertexRegion,
  model, zeroRetention: true, auth: { kind: 'workload_identity' }, timeoutMs, maxOutputTokens, ...priced(model),
});
const vertexAdvancedModel = process.env['SILO_TRY_VERTEX_ADVANCED_MODEL'] ?? 'gemini-3.5-flash';
const claudeKeyFile = process.env['SILO_TRY_CLAUDE_KEY_FILE'];
const claudeOnVertex = process.env['SILO_TRY_CLAUDE_VERTEX'] === '1' && vertexProject !== undefined;
// ENG-868: Claude through Google Cloud, run by Anthropic, billed to SILO_TRY_VERTEX_PROJECT: SILO_TRY_CLAUDE_WORKSPACE_ID names
// the Claude workspace (wrkspc_…). It is processed globally, not in the EU, so it is a local testing route only.
const claudeWorkspace = process.env['SILO_TRY_CLAUDE_WORKSPACE_ID'];
const claudeOnGoogleCloud = claudeWorkspace !== undefined && vertexProject !== undefined;
const claudeModel = process.env['SILO_TRY_CLAUDE_MODEL'] ?? 'claude-opus-5-5';
// D399: the fast model for every question first and for values read from text; the strongest (above) for questions worked
// out in steps, those the fast one could not plan, and writing connectors.
const claudeFastModel = process.env['SILO_TRY_CLAUDE_FAST_MODEL'] ?? 'claude-sonnet-5-5';
// ENG-577: Claude's models on Vertex AI are offered at the eu multi-region (not in single European regions), where a UK
// cell's AI calls may go since 1 Jan 2027.
const claudeRegion = process.env['SILO_TRY_CLAUDE_REGION'] ?? 'eu';
const claudeEndpoint = claudeRegion === 'eu' || claudeRegion === 'us' ? `https://aiplatform.${claudeRegion}.rep.googleapis.com`
  : claudeRegion === 'global' ? 'https://aiplatform.googleapis.com' : `https://${claudeRegion}-aiplatform.googleapis.com`;
if (claudeKeyFile !== undefined && !existsSync(claudeKeyFile)) throw new Error(`SILO_TRY_CLAUDE_KEY_FILE: there is no file at ${claudeKeyFile}`);
const claudeRoute = (role: string, timeoutMs: number, maxOutputTokens: number, effort: string, model = claudeModel) => (claudeOnGoogleCloud ? {
  role, provider: 'google_cloud_claude', endpoint: 'https://claude.googleapis.com', project: vertexProject, region: 'global', workspaceId: claudeWorkspace,
  model, zeroRetention: false, localTesting: true, auth: { kind: 'workload_identity' }, timeoutMs, maxOutputTokens, effort, ...priced(model),
} : claudeOnVertex ? {
  role, provider: 'vertex_claude', endpoint: claudeEndpoint, project: vertexProject, region: claudeRegion,
  model, zeroRetention: true, auth: { kind: 'workload_identity' }, timeoutMs, maxOutputTokens, effort, ...pricedRegional(model),
} : {
  // Anthropic's own API on a personal key keeps what it is sent for a time: a route for this machine only (refused in production).
  role, provider: 'anthropic', endpoint: 'https://api.anthropic.com', region: 'global', model, zeroRetention: false, localTesting: true,
  auth: { kind: 'api_key_file', file: claudeKeyFile }, timeoutMs, maxOutputTokens, effort, ...priced(model),
});
const useClaude = claudeKeyFile !== undefined || claudeOnVertex || claudeOnGoogleCloud;
/**
 * ENG-621: SILO_TRY_FDE=1 runs the AI FDE as a cell does: its orchestrator's passes on (every 5 seconds here), and, with
 * Claude, its model role on Claude. Off by default: its passes against the stand-in model only add noise to a Silo for
 * trying pages. The capability tests (tests/capability) need it on.
 */
const tryFde = process.env['SILO_TRY_FDE'] === '1';
// D389: embeddings (search by meaning, a large vocabulary narrowed) on Vertex AI where a project is named: Gemini's
// embedding model, in London, 1536 dimensions as the cell's vectors are; one text a request.
const embeddingRoute = vertexProject === undefined ? [] : [{
  role: 'embedding', provider: 'vertex_ai', endpoint: `https://${vertexRegion}-aiplatform.googleapis.com`, project: vertexProject, region: vertexRegion,
  model: process.env['SILO_TRY_EMBEDDING_MODEL'] ?? 'gemini-embedding-001', zeroRetention: true, auth: { kind: 'workload_identity' },
  timeoutMs: 60_000, dimensions: 1536, embedBatch: 1, ...priced(process.env['SILO_TRY_EMBEDDING_MODEL'] ?? 'gemini-embedding-001'),
}];
// D404: no Claude and no cloud: a model on this machine (an OpenAI-compatible server, such as Ollama at
// http://127.0.0.1:11434) for every role a model plays: SILO_TRY_SELF_HOSTED_URL, SILO_TRY_SELF_HOSTED_MODEL (default
// qwen2.5:7b). It keeps nothing it is sent beyond this machine, so it is zero retention.
const selfHostedUrl = process.env['SILO_TRY_SELF_HOSTED_URL'];
const selfHostedModel = process.env['SILO_TRY_SELF_HOSTED_MODEL'] ?? 'qwen2.5:7b';
const selfHostedRoute = (role: string, timeoutMs: number, maxOutputTokens: number) => ({
  role, provider: 'self_hosted', endpoint: selfHostedUrl, region: vertexRegion, model: selfHostedModel, zeroRetention: true, timeoutMs, maxOutputTokens,
  hedgeAfterMs: 0,
});
const builderModel = selfHostedUrl !== undefined ? [
  selfHostedRoute('connector_generation', 290_000, 16_000), selfHostedRoute('compile', 290_000, 8_000), selfHostedRoute('compile_advanced', 290_000, 8_000),
  selfHostedRoute('recognition', 290_000, 8_000), selfHostedRoute('fde', 290_000, 8_000), selfHostedRoute('resolution', 290_000, 4_000),
  { ...selfHostedRoute('document_extraction', 290_000, 8_000), documentMediaTypes: ['text/plain'] },
] : useClaude ? [
  claudeRoute('connector_generation', 240_000, 64_000, 'high'), claudeRoute('compile', 120_000, 16_000, process.env['SILO_TRY_CLAUDE_FAST_EFFORT'] ?? 'medium', claudeFastModel),
  claudeRoute('compile_advanced', 180_000, 32_000, 'high'),
  { ...claudeRoute('document_extraction', 180_000, 16_000, 'low', claudeFastModel), documentMediaTypes: ['text/plain', 'application/pdf', 'image/png', 'image/jpeg'] },
  ...(tryFde ? [claudeRoute('fde', 290_000, 32_000, 'high')] : []),
] : vertexProject === undefined ? [] : [
  vertexRoute('connector_generation', 240_000, 65_535), vertexRoute('compile', 120_000, 16_384), vertexRoute('compile_advanced', 180_000, 32_768, vertexAdvancedModel),
  // D381: values read from records' text (an amount in a receipt email), sent as plain text.
  { ...vertexRoute('document_extraction', 120_000, 16_384), documentMediaTypes: ['text/plain', 'application/pdf', 'image/png', 'image/jpeg'] },
];

// A mailbox beside acme's two systems, served as GET /v1/messages on their port (bearer tok_valid), for trying what
// reads text (Ask's answers from mail, pipelines' AI steps, AI functions) without a real mailbox: receipts and the
// rest, as tests/tryMailbox.json holds them, or tryData.local/<port>/mailbox.json once it exists, read again at each
// request, so mail added there arrives as new mail does. Not connected: connect it as a person would (its address is
// printed below).
const mailboxFile = path.join(kept, 'mailbox.json');
const demoMailbox = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tryMailbox.json');
Object.defineProperty(EXTRA_ROWS, '/v1/messages', {
  enumerable: true, configurable: true,
  get: () => JSON.parse(readFileSync(existsSync(mailboxFile) ? mailboxFile : demoMailbox, 'utf8')) as unknown[],
});

console.log('Building the web client…');
// ENG-651: SILO_TRY_SKIP_BUILD=1 serves the web app already built (a Silo started beside others for a benchmark, whose
// build would race theirs: they share app/web/out).
if (process.env['SILO_TRY_SKIP_BUILD'] === '1' && existsSync(path.join(WEB_DIR, 'out', 'index.html'))) console.log('Serving the web app already built (SILO_TRY_SKIP_BUILD).');
else await buildExport();
console.log(reuse ? 'Starting Silo with your saved data…' : setAsideAt !== undefined
  ? `Starting a fresh Silo. Your saved data is set aside, not deleted (${path.relative(process.cwd(), aside(setAsideAt).folder)}): \`npm run try -- --restore\` brings it back.`
  : 'Starting Silo for the first time…');
// ENG-782: the stand-in payment provider, its customers, subscriptions and invoices kept beside the rest; paying on its page
// tells Silo as the provider would, by a signed webhook to the gateway.
mkdirSync(kept, { recursive: true });
const payments = await startFakePayments({
  port: portBase + 950, state: path.join(kept, 'payments.json'),
  hosted: {
    async deliver(payload, signature) {
      const answer = await fetch(`http://127.0.0.1:${port}/api/v1/hooks/payments`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': signature }, body: payload,
      });
      if (!answer.ok) throw new Error(`Silo did not take the payment's notice (${answer.status})`);
    },
  },
});
// ENG-783: the Silo Agent's endpoint, so a database on this machine is reached as a customer's is, through a real agent
// (agent/, built and enrolled into a pool with a token its page issues). Its CA and server certificate are made once and
// kept, so an agent enrolled stays enrolled; agent-endpoint.json says where it is and what to trust.
const agentDir = path.join(kept, 'agent-endpoint');
mkdirSync(agentDir, { recursive: true });
const agentServerName = `agent.${CELL_ID}.silohq.io`;
const agentKeys = path.join(agentDir, 'keys.json');
if (!existsSync(agentKeys)) {
  // Loaded by its path: its Node web crypto types are the server's, not this project's DOM ones.
  const helper = await import(String(new URL('../../server/tests/services/agent.helper.ts', import.meta.url))) as {
    testAgentCa(): Promise<{ certificatePem: string; keyPem: string }>; testEndpointTls(hostname: string): Promise<{ cert: string; key: string }>;
  };
  const ca = await helper.testAgentCa();
  const tls = await helper.testEndpointTls(agentServerName);
  writeFileSync(agentKeys, JSON.stringify({ ca, tls }), { mode: 0o600 });
}
const { ca: agentCa, tls: agentTls } = JSON.parse(readFileSync(agentKeys, 'utf8')) as { ca: { certificatePem: string; keyPem: string }; tls: { cert: string; key: string } };
writeFileSync(path.join(agentDir, 'ca.pem'), agentCa.certificatePem);
writeFileSync(path.join(agentDir, 'endpoint.pem'), agentTls.cert);
const agentPort = portBase + 960;
writeFileSync(path.join(kept, 'agent-endpoint.json'), JSON.stringify({ port: agentPort, serverName: agentServerName, certFile: path.join(agentDir, 'endpoint.pem') }));
const r = await startRecognitionCell([
  { definition: compileService, name: 'compile' },
  // Findings, Lenses and detectors (spec 38), against the cell's stand-in model.
  { definition: recognitionService, name: 'recognition' },
  { definition: searchService, name: 'search' },
  { definition: simulationService, name: 'simulation' },
  { definition: approvalsService, name: 'approvals' },
  { definition: createSchedulerService(), name: 'scheduler', env: { SCHEDULER_TICK_MS: '60000' } },
  // D400: a stand-in warehouse, kept on disk (tryWarehouse.helper.ts): what an Import Silo reads (a file, a pipeline's
  // kept table) is loaded into it and read back through the Silo, as a cell's BigQuery is. The loader first.
  { definition: createImportLoaderService({ bigQuery: warehouse }), name: 'import-loader', env: bigQueryEnv },
  // Import Siloes before Files, which calls it. Files are read into rows as they arrive, and their text, transcripts and map tiles.
  { definition: createSiloesImportService({ store: unsigned(), schedule: 'local' }), name: 'siloes-import', env: { ...s3, ...silo, ...bigQueryEnv, OBJECT_BUCKET_SILOES: 'silo-test-siloes' } },
  { definition: createFilesService({ store: keptStore('files') }), name: 'files', env: { ...s3, OBJECT_BUCKET_FILES: 'silo-test-files' } },
  { definition: studioService, name: 'studio', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2`, ...computeEnv } },
  { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: silo },
  { definition: createWorkspaceService(), name: 'workspace', env: computeEnv },
  { definition: canvasLayoutService, name: 'canvas-layout', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
  // Ask compiles questions with the model above where a Vertex project is named; without one, questions are refused, as in a cell with no model.
  { definition: createAskService({ ...(builderModel.length === 0 ? { engine: unavailableEngine } : {}), webSearch: { search: async () => [] } }), name: 'ask' },
  // The connector catalogue a connection is made from, and the connectors listed beside OAuth clients.
  {
    definition: catalogueService, name: 'catalogue', env: (cell) => {
      // Releases signed by a key made for this run: none is installed here, but the service asks for one.
      const dir = mkdtempSync(path.join(tmpdir(), 'silo-try-catalogue-'));
      writeFileSync(path.join(dir, 'catalogue.pub'), generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
      return { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate'), CATALOGUE_RELEASE_PUBLIC_KEY_FILE: path.join(dir, 'catalogue.pub') };
    },
  },
  // D366: connecting real systems: OAuth sign-in, schema inference and conformance, then the builder, which calls them.
  { definition: createOAuthService(), name: 'oauth', env: { OAUTH_REDIRECT_URI: `${origin}/connect/oauth/` } },
  { definition: inferenceService, name: 'schema-inference' },
  { definition: conformanceService, name: 'conformance' },
  // D432: a provider's own tool runs in a throwaway Docker container on this machine, where Docker is here (it is for the database).
  { definition: builderService, name: 'connector-builder', env: { HTTP_REQUEST_TIMEOUT_MS: '300000', ...(dockerHere ? { SETUP_ENVIRONMENT: 'docker' } : {}) } },
  // Writing a connector by hand, and a build's credentials (setBuildSecrets).
  { definition: visualBuilderService, name: 'visual-builder' },
  // A connection's Health (its weekly re-checks and the repairs they propose) and its Change stream.
  { definition: createConnectorMaintenanceService({ weekly: { intervalMs: 3_600_000 } }), name: 'connector-maintenance' },
  { definition: createChangeStreamService(), name: 'change-stream', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2`, NATS_LIVE_URL: LOCAL.natsUrl } },
  // Undo, lineage, the expression evaluator, server-side rendering and live object state.
  { definition: revertService, name: 'revert', env: computeEnv },
  { definition: createLineageService(), name: 'lineage', env: { REDIS_DATA_URL: `${LOCAL.redisUrl}/1` } },
  { definition: evaluatorService, name: 'expression-evaluator' },
  { definition: renderService, name: 'render' },
  { definition: createStatePlaneService(), name: 'state-plane', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2`, NATS_LIVE_URL: LOCAL.natsUrl } },
  // The audit log: the relay carries every service's events to the durable bus, audit keeps them.
  { definition: createOutboxRelayService(), name: 'outbox-relay', role: 'test_relay', env: { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl } },
  { definition: createAuditService(), name: 'audit', role: 'test_audit_service', env: { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl } },
  // Discovery of systems on the network, and the AI FDE (its scheduled passes off unless SILO_TRY_FDE=1).
  { definition: createDiscoveryService({ sweep: false }), name: 'discovery' },
  // ENG-628: an app test's screenshots and trace kept beside the rest.
  { definition: createFdeOrchestratorService({ schedule: tryFde, objects: keptStore('browser-runs') }), name: 'fde-orchestrator',
    env: { ...(tryFde ? { FDE_TICK_SECONDS: '5' } : {}), ...browserEnv } },
  // An organisation's exit export, into memory.
  { definition: createOrgExportService({ objects: keptStore('exports') }), name: 'org-export', env: { ...s3, OBJECT_BUCKET_FILES: 'silo-test-files' } },
  // Where the organisation's data lives (residency) and moving it to another cell, though there is no other cell here.
  {
    definition: createTenantMigrationsService({ objects: keptStore('backups') }), name: 'tenant-migrations',
    env: (cell) => ({ ...s3, MAINTENANCE_DATABASE_URL: cell.h.url('test_migrate'), TENANT_MIGRATIONS_TICK_SECONDS: '3600', OBJECT_BUCKET_BACKUP: 'silo-test-backup', OBJECT_BUCKET_FILES: 'silo-test-files' }),
  },
  // Support tickets, staff access and Enterprise enquiries; no member of staff signs in here.
  {
    definition: createAdminPortalService({ sweep: false }), name: 'admin-portal', env: {
      IDENTIFIER_HASH_KEY: keys.adminPortalHashKey, ADMIN_PORTAL_PUBLIC_ORIGIN: 'https://staff.silo.test', ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
      ADMIN_PORTAL_PUBLIC_PORT: '0', ADMIN_PORTAL_IDP_ISSUER: 'https://idp.silo.test', ADMIN_PORTAL_IDP_CLIENT_ID: 'silo-staff-portal',
      ADMIN_PORTAL_IDP_CLIENT_SECRET: randomBytes(24).toString('base64url'), ADMIN_PORTAL_IDP_REDIRECT_URI: 'https://staff.silo.test/sso/callback',
      ADMIN_PORTAL_GROUP_CAPABILITIES: '{}',
    },
  },
  {
    definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: keys.gatewayHashKey,
      GATEWAY_PUBLIC_ORIGIN: origin, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
      GATEWAY_WEB_ROOT: path.join(WEB_DIR, 'out'),
      // Silo's CLI, where npm run cli:build in app/server has built it (ENG-729): Developer › Credentials and tools offers it.
      ...(existsSync(path.join(WEB_DIR, '../../cli/dist')) ? { GATEWAY_CLI_ROOT: path.join(WEB_DIR, '../../cli/dist') } : {}),
      // One person clicking about; the per-session limit is the gateway's own suite's to test.
      GATEWAY_REQUESTS_PER_SESSION: '100000',
    },
  },
], {
  extraRoutes: [...builderModel, ...embeddingRoute],
  portBase,
  // ENG-852: every link Silo makes to its own pages (a checkout's way back, a pilot's billing page, a claim) comes here.
  deployment: { SILO_APP_ORIGIN: origin },
  connectRuntimeEnv: {
    AGENT_ENDPOINT_PORT: String(agentPort), AGENT_ENDPOINT_HOST: agentServerName, AGENT_ENDPOINT_TLS_CERT_FILE: path.join(agentDir, 'endpoint.pem'),
    AGENT_ENDPOINT_TLS_KEY: agentTls.key, AGENT_CA_CERT_FILE: path.join(agentDir, 'ca.pem'), AGENT_CA_KEY: agentCa.keyPem,
  },
  // Billing before auth, so a completed sign-up starts its checkout or pilot (ENG-782).
  early: [{
    definition: createBillingService({ sweep: false }), name: 'billing', login: 'test_billing',
    extra: { PAYMENTS_API_URL: payments.url, PAYMENTS_API_KEY: FAKE_API_KEY, PAYMENTS_WEBHOOK_SECRET: FAKE_WEBHOOK_SECRET, PAYMENTS_VAT_TAX_RATE: 'txr_localVAT' },
  }],
  // ENG-760: no email leaves the local Silo, so each link Silo would have emailed (a sign-up's, an invitation's, a password
  // reset's) is shown here and kept in tryData.local/<port>/emails.txt, to open in the browser as the email's link.
  onEmailed: (email) => {
    const line = `${new Date().toISOString()}  ${email.kind} email to ${email.to}\n  ${origin}${email.path}\n`;
    console.log(`\nSilo would have emailed ${email.to} (${email.kind}). Open its link:\n  ${origin}${email.path}`);
    mkdirSync(kept, { recursive: true });
    appendFileSync(path.join(kept, 'emails.txt'), line);
  },
  // Kept between runs, with the secrets they need; acme's two systems on a port of their own, as their connections name it.
  keep: { name: `silo_try_${port}`, reuse }, keys, apiPort: portBase + 900,
  siloStore: createSiloStore(warehouse, 'silo-try-local'),
  // A cell's own row bounds, not the tests' small ones: real systems send pages of hundreds.
  bounds: {},
  ...(builderModel.length === 0 ? {} : { modelGatewayEnv: { ...(metadataHost === undefined ? {} : { GCE_METADATA_HOST: metadataHost }), HTTP_REQUEST_TIMEOUT_MS: '300000' } }),
}).catch((error: unknown) => {
  if (!(error instanceof SchemaChangedError)) throw error;
  console.error(`
Silo can't open your saved data: the way Silo stores its data has changed since it was saved,
and carrying it over to the new layout did not work. Nothing has been deleted: your saved data
is exactly as it was.

  ${error.message.split('carrying the kept data over failed: ')[1] ?? error.message}

To start again with a clean Silo, run:

  npm run try -- --fresh

This sets the data saved for port ${port} aside, without deleting it, and sets up acme and your own
accounts again. \`npm run try -- --restore\` brings it back.
`);
  process.exit(1);
});

if (r.cell.h.carried !== undefined) {
  console.log(`The way Silo stores its data had changed: your saved data was carried over (${r.cell.h.carried.rows} rows in ${r.cell.h.carried.tables} tables).`);
}

if (!r.cell.h.reused) {
  // One saved set to start from, as an analyst would have made.
  const region = r.prop('supplier', 'region');
  await r.gateway.call(saveObjectSet, {
    body: { name: 'North suppliers', definition: { kind: 'filter', base: { objectTypeId: r.type('supplier').id }, predicate: { cel: 'object.region == "north"', properties: [region] } } },
  }, r.keyed(r.root));
}

// People's own accounts, each an Enterprise organisation of its own (tryAccounts.helper.ts); one already made is left as it is.
const seeded = await seedAccounts(r, accounts);
const saved = existsSync(savedFile) ? (JSON.parse(readFileSync(savedFile, 'utf8')) as { since: string }).since : new Date().toISOString();
writeFileSync(savedFile, JSON.stringify({ since: saved, databases: [r.cell.h.cell, r.cell.h.directory] }));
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
  A mailbox to connect (receipts and the rest): GET ${r.apiUrl}/v1/messages, bearer token tok_valid, the
  messages under "results"; add mail in ${path.relative(process.cwd(), mailboxFile)} (a copy of tests/tryMailbox.json).
  No email is sent from here: a sign-up's, an invitation's or a password reset's link is shown below as it is made,
  and kept in ${path.relative(process.cwd(), path.join(kept, 'emails.txt'))}.

${builderModel.length === 0 ? '  The connector builder\'s model is a stand-in: set SILO_TRY_VERTEX_PROJECT to write connectors with Vertex AI.\n'
  : selfHostedUrl !== undefined ? `  Every model role uses ${selfHostedModel} on this machine (${selfHostedUrl}): no Claude, nothing sent to a cloud.\n`
  : useClaude ? `  Ask uses ${claudeFastModel} first and ${claudeModel} for hard questions; the connector builder uses ${claudeModel}; ${claudeOnGoogleCloud ? 'through Google Cloud, run by Anthropic (for local testing: processed outside the EU)' : claudeOnVertex ? `on Vertex AI (${claudeRegion})` : 'through Anthropic\'s API (for local testing: it keeps what it is sent for a time)'}.\n`
    : `  The connector builder and Ask use ${builderModel[0]!.model} on Vertex AI (${vertexRegion}).\n`}
Your data is kept (since ${new Date(saved).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}): Ctrl-C stops Silo, and the next
\`npm run try\` carries on from here. \`npm run try -- --fresh\` sets it aside and starts again, and
\`npm run try -- --restore\` brings back the latest set aside.${asideTimes().length > 0 ? ` ${asideTimes().length === 1 ? 'One earlier copy is' : `${asideTimes().length} earlier copies are`} set aside in ${path.relative(process.cwd(), keptRoot)}.` : ''}`);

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
