// Clause comparison (D314): contracts linked to objects (PDFs in a media set, their text read on
// arrival, D313) compared clause by clause with a clause library by the twelfth detector; a
// contract that leaves out, changes or adds clauses is raised as a finding on its object, which
// names clause keys and figures, never the contract's words; the words added and removed are
// worked out again for a reader who may open the document, and for no one else.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getMediaItemText } from '../../src/contracts/files/fileText.contract.ts';
import { addMediaItem, createMediaSet, linkMediaItem } from '../../src/contracts/files/media.contract.ts';
import { archiveClauseLibrary, createClauseLibrary, listClauseLibraries, saveClauseLibrary, type ClauseLibraryView } from '../../src/contracts/recognition/clauseLibrary.contract.ts';
import { configureDetector, runDetectors } from '../../src/contracts/recognition/detector.contract.ts';
import { explainClauseFinding, listFindings } from '../../src/contracts/recognition/finding.contract.ts';
import { createImportSilo } from '../../src/contracts/siloes/import.contract.ts';
import { setSiloesEnabled } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { service as recognitionService } from '../../src/routes/recognition/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { inTx } from '../db/harness.helper.ts';
import { pdf } from '../fixtures/documents.fixture.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

let rc: RecognitionCell;
let gateway: RecognitionCell['gateway'];
let library: ClauseLibraryView;
let order = '';
let mediaSetId = '';
const objectOf = new Map<string, string>();
const store = createMemoryStore();

const CLAUSES = [
  { key: 'term', title: 'Term', text: 'This agreement starts on the effective date and lasts for three years.', required: true },
  { key: 'payment', title: 'Payment', text: 'The customer pays each invoice within 30 days of receiving it.', required: true },
  { key: 'liability', title: 'Limitation of liability', text: 'Neither party is liable for indirect or consequential loss.', required: true },
];
const DEVIATING = pdf([{ lines: [
  'Supply agreement between Acme and Globex',
  '1. Term', 'This agreement starts on the effective date and lasts for three years.',
  '2. Payment', 'The customer pays each invoice within 60 days of receiving it.',
  '3. Exclusivity', 'The customer buys these goods from no one else.',
] }]);
const STANDARD = pdf([{ lines: [
  '1. Term', 'This agreement starts on the effective date and lasts for three years.',
  '2. Payment', 'The customer pays each invoice within 30 days of receiving it.',
  '3. Limitation of liability', 'Neither party is liable for indirect or consequential loss.',
] }]);

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
const run = async () => (await gateway.call(runDetectors, { body: { objectTypeId: order, detectors: ['clause_comparison'] } }, rc.cell.as(rc.root))).runs[0]!;
const findings = async () => (await gateway.call(listFindings, { query: { detector: 'clause_comparison', objectTypeId: order } }, rc.cell.as(rc.root))).findings;

/** A contract added to the set and linked to an order, once its text is read. */
async function contract(name: string, bytes: Buffer, orderKey: string): Promise<void> {
  const item = await gateway.call(addMediaItem, { params: { mediaSetId }, body: { name, contentBase64: bytes.toString('base64') } }, rc.keyed(rc.root));
  await gateway.call(linkMediaItem, { params: { mediaSetId, itemId: item.id }, body: { objectTypeId: order, objectId: objectOf.get(orderKey)! } }, rc.cell.as(rc.root));
  await until(`the text of ${name}`, async () => {
    const t = await gateway.call(getMediaItemText, { params: { mediaSetId, itemId: item.id }, query: { from: 1, count: 50 } }, rc.cell.as(rc.root));
    return t.status === 'done' ? t : undefined;
  });
}

before(async () => {
  const bq = createFakeBigQuery();
  // Recognition reads documents through Files, started after it: Files' port is chosen first and given to it.
  const filesPort = await freePort();
  rc = await startRecognitionCell([{ definition: recognitionService, name: 'recognition', env: { SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` } }],
    { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
    SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await rc.cell.start(approvalsService, 'approvals', 'test_app');
  await rc.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  await rc.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` });
  const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
  await rc.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, ...big });
  await rc.cell.start(createFilesService({ store, mediaSyncs: false }), 'files', 'test_app', { ...env, ...big, HTTP_PORT: String(filesPort) });
  gateway = rc.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, rc.cell.as(rc.root));
  await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [rc.cell.org]));
  const siloId = (await gateway.call(createImportSilo, { body: { name: 'Contracts', purpose: 'Signed contracts', retentionDays: 365 } }, rc.keyed(rc.root))).id;
  mediaSetId = (await gateway.call(createMediaSet, { body: { name: 'Order contracts', siloId } }, rc.keyed(rc.root))).id;
  order = rc.type('order').id;
  const out = await rc.cell.client('workspace').call(runPlan, {
    body: {
      plan: { schemaVersion: '1', ontologyVersionId: rc.manifest.version.id, nodes: [{ objectTypeId: order, filters: [] }], hops: [],
        select: [{ node: 0, property: rc.type('order').properties.find((p) => p.apiName === 'order_id')!.identityId }], sort: [] },
      parameters: {}, trigger: 'structured', useCache: false,
    },
  }, rc.cell.as(rc.root));
  if (out.outcome !== 'answer') throw new Error(JSON.stringify(out));
  for (const o of out.result.page.objects) objectOf.set(String(o.values['order_id']), o.id);
  await contract('o1-contract.pdf', DEVIATING, 'o1');
  await contract('o2-contract.pdf', STANDARD, 'o2');
});

after(async () => {
  await rc?.close();
});

describe('clause libraries', () => {
  test('recognition.configure keeps them: made, saved whole against the version read, archived', async () => {
    library = await gateway.call(createClauseLibrary, { body: { name: 'Supply agreements', documentKind: 'Supply agreement', clauses: CLAUSES } }, rc.keyed(rc.root));
    assert.deepEqual([library.lockVersion, library.clauses.map((c) => c.key)], [1, ['term', 'payment', 'liability']]);
    await assert.rejects(gateway.call(createClauseLibrary, { body: { name: 'x', documentKind: 'y', clauses: [CLAUSES[0]!, CLAUSES[0]!] } }, rc.keyed(rc.root)), { category: 'validation' });
    await assert.rejects(gateway.call(createClauseLibrary, { body: { name: 'x', documentKind: 'y', clauses: CLAUSES } }, rc.keyed(rc.viewer)), { category: 'forbidden' });
    const spare = await gateway.call(createClauseLibrary, { body: { name: 'Spare', documentKind: 'NDA', clauses: CLAUSES.slice(0, 1) } }, rc.keyed(rc.root));
    await assert.rejects(gateway.call(saveClauseLibrary, { params: { libraryId: spare.id }, body: { name: 'Spare', documentKind: 'NDA', clauses: CLAUSES, lockVersion: 9 } }, rc.cell.as(rc.root)),
      { code: 'recognition.clause_library_stale' });
    await gateway.call(archiveClauseLibrary, { params: { libraryId: spare.id } }, rc.cell.as(rc.root));
    const listed = await gateway.call(listClauseLibraries, { query: { archived: 'false' } }, rc.cell.as(rc.root));
    assert.deepEqual(listed.libraries.map((l) => l.name), ['Supply agreements']);
  });
});

describe('the detector', () => {
  test('not configured until it names a library', async () => {
    assert.deepEqual([(await run()).state], ['not_configured']);
    await assert.rejects(gateway.call(configureDetector, { params: { objectTypeId: order, detector: 'clause_comparison' }, body: {} }, rc.cell.as(rc.root)),
      { code: 'recognition.clause_settings' });
    await gateway.call(configureDetector, { params: { objectTypeId: order, detector: 'clause_comparison' }, body: { clauses: { libraryId: library.id } } }, rc.cell.as(rc.root));
  });

  test('a contract that changes, leaves out and adds clauses is raised on its order; one that keeps to the library is not', async () => {
    const r = await run();
    assert.deepEqual([r.state, r.findingsCount], ['ran', 1], JSON.stringify(r));
    const [finding] = await findings();
    assert.deepEqual(finding!.objectIds, [objectOf.get('o1')]);
    const c = finding!.computation.clauses!;
    assert.deepEqual([c.missing, c.changed, c.added, c.matched, c.libraryVersion], [1, 1, 1, 1, 1]);
    assert.deepEqual(c.results.map((x) => [x.kind, x.key, x.number]), [['changed', 'payment', '2'], ['added', null, '3'], ['missing', 'liability', null]]);
    assert.equal(finding!.computation.statistic, 'clause_deviations');
    const { rows } = await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('select computation from recognition.findings where id = $1', [finding!.id]));
    assert.ok(!/within 60|exclusivity|goods|no one else|globex/i.test(JSON.stringify(rows[0].computation)), 'no word of the contract is kept');
  });

  test('explained to a reader who may open the document: the words removed and added, the added clause\'s own words; to no one else', async () => {
    const [finding] = await findings();
    const why = await gateway.call(explainClauseFinding, { params: { findingId: finding!.id } }, rc.cell.as(rc.root));
    assert.deepEqual([why.library.name, why.library.current, why.document.name], ['Supply agreements', true, 'o1-contract.pdf']);
    const payment = why.results.find((x) => x.key === 'payment')!;
    assert.deepEqual(payment.diff!.filter((d) => d.op !== 'same'), [{ op: 'removed', text: '30' }, { op: 'added', text: '60' }]);
    assert.match(why.results.find((x) => x.kind === 'added')!.text!, /buys these goods from no one else/);
    assert.equal(why.results.find((x) => x.kind === 'missing')!.title, 'Limitation of liability');
    await assert.rejects(gateway.call(explainClauseFinding, { params: { findingId: finding!.id } }, rc.cell.as(rc.viewer)));
  });

  test('a library saved again: explained against it, saying it is not the version the finding compared against; the tolerance lets small changes pass', async () => {
    await gateway.call(saveClauseLibrary, { params: { libraryId: library.id }, body: { name: library.name, documentKind: library.documentKind, clauses: CLAUSES, lockVersion: 1 } }, rc.cell.as(rc.root));
    const [finding] = await findings();
    assert.equal((await gateway.call(explainClauseFinding, { params: { findingId: finding!.id } }, rc.cell.as(rc.root))).library.current, false);
    const config = await gateway.call(configureDetector, {
      params: { objectTypeId: order, detector: 'clause_comparison' }, body: { clauses: { libraryId: library.id, changedBelow: 0.9, raiseAdded: false }, version: 2 },
    }, rc.cell.as(rc.root)).catch(async () => gateway.call(configureDetector, {
      params: { objectTypeId: order, detector: 'clause_comparison' }, body: { clauses: { libraryId: library.id, changedBelow: 0.9, raiseAdded: false }, version: 1 },
    }, rc.cell.as(rc.root)));
    assert.equal(config.clauses?.changedBelow, 0.9);
    assert.equal((await run()).findingsCount, 1);
    const c = (await findings())[0]!.computation.clauses!;
    assert.deepEqual(c.results.map((x) => [x.kind, x.key]), [['missing', 'liability']], 'the 60-day change passes at 0.9; added clauses are not raised');
  });
});
