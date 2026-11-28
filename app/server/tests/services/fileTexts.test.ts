// Documents' text in Files (D313): read once each file is stored (Word, a PDF with a scanned page
// read by the cell's OCR, an image), kept beside the file in its Silo's storage and never in the
// database, searched by a blind index of keyed term hashes, and found only by a person who may
// open the file (their own, shared to download, or an item of a media set they see; every marking
// held). Opening the text is opening the file; a purge takes the text and its index with the file.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { deleteFile, shareFile, uploadFile, type FileView } from '../../src/contracts/files/file.contract.ts';
import { getFileText, getMediaItemText, searchFileText } from '../../src/contracts/files/fileText.contract.ts';
import { addMediaItem, createMediaSet, shareMediaSet } from '../../src/contracts/files/media.contract.ts';
import { applyMarking, createMarking, grantClearance } from '../../src/contracts/policy/governance.contract.ts';
import { createImportSilo } from '../../src/contracts/siloes/import.contract.ts';
import { getPurge, setSiloesEnabled, type SiloView } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { docx, pdf, textImage } from '../fixtures/documents.fixture.ts';
import { greyPng } from '../../src/utils/documentText.util.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

let rc: RecognitionCell;
let gateway: RecognitionCell['gateway'];
let silo: SiloView;
let contract: FileView;
let survey: FileView;
const store = createMemoryStore();
const sql = (text: string, values: unknown[] = []) => inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query(text, values));
const upload = (name: string, bytes: Buffer, siloId = silo.id) => gateway.call(uploadFile, {
  body: { siloId, name, contentBase64: bytes.toString('base64') },
}, { ...rc.cell.as(rc.root), idempotencyKey: uuidv7() });
const search = (q: string, who = rc.root, match: 'all' | 'most' = 'all') => gateway.call(searchFileText, { query: { q, match, limit: 20 } }, rc.cell.as(who));
const textOf = (fileId: string, who = rc.root) => gateway.call(getFileText, { params: { fileId }, query: { from: 1, count: 50 } }, rc.cell.as(who));
const png = (text: string) => {
  const { width, height, grey } = textImage(text);
  const rgb = new Uint8Array(width * height * 3);
  grey.forEach((g, i) => rgb.fill(g, i * 3, i * 3 + 3));
  return greyPng(width, height, rgb, 2);
};

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
const read = (fileId: string) => until(`the text of ${fileId}`, async () => {
  const t = await textOf(fileId);
  return t.status === 'done' || t.status === 'failed' ? t : undefined;
});

before(async () => {
  const bq = createFakeBigQuery();
  rc = await startRecognitionCell([], { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
    SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await rc.cell.start(approvalsService, 'approvals', 'test_app');
  await rc.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  const filesPort = await freePort();
  await rc.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` });
  const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
  await rc.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, ...big });
  await rc.cell.start(createFilesService({ store, mediaSyncs: false }), 'files', 'test_app', { ...env, ...big, HTTP_PORT: String(filesPort) });
  gateway = rc.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, rc.cell.as(rc.root));
  await inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [rc.cell.org]));
  silo = await gateway.call(createImportSilo, { body: { name: 'Contracts', purpose: 'Signed contracts', retentionDays: 365 } }, rc.keyed(rc.root));
  contract = await upload('supply.docx', docx(['Supply agreement', 'The renewal term is three years from the start date.', 'Fees are payable within 30 days.'], 'Commercial in confidence'));
  survey = await upload('survey.pdf', pdf([{ lines: ['Condition survey of the north site'] }, { image: textImage('HOTEL 21') }]));
});

after(async () => {
  await rc?.close();
});

describe('read as each file arrives', () => {
  test('a Word document by its own text; a PDF\'s scanned page by OCR; an image by OCR', async () => {
    const text = await read(contract.id);
    assert.equal(text.status, 'done', JSON.stringify(text));
    assert.deepEqual([text.format, text.method, text.pageCount], ['docx', 'native', 1]);
    assert.match(text.pages[0]!.text, /The renewal term is three years/);
    assert.match(text.pages[0]!.text, /Commercial in confidence/, 'the footer too');

    const scanned = await read(survey.id);
    assert.deepEqual([scanned.format, scanned.method], ['pdf', 'mixed']);
    assert.deepEqual(scanned.pages.map((p) => [p.label, p.ocr]), [['Page 1', false], ['Page 2', true]]);
    assert.equal(scanned.pages[1]!.text, 'HOTEL 21');
    assert.ok(scanned.ocrConfidence !== null && scanned.ocrConfidence > 50);

    const label = await upload('label.png', png('ICE COLE'));
    const image = await read(label.id);
    assert.deepEqual([image.format, image.method, image.pages[0]!.text], ['image', 'ocr', 'ICE COLE']);
  });

  test('kept beside the file in its Silo\'s storage; the database holds sizes and keyed hashes, never a word', async () => {
    const { rows: [row] } = await sql(`select t.text_key, t.chars, t.terms, t.key_version_id, x.silo_file_id from siloes.file_texts t
      join files.files x on x.silo_file_id = t.silo_file_id where x.id = $1`, [contract.id]);
    assert.equal(row.text_key, `org/${rc.cell.org}/silo/${silo.id}/text/${row.silo_file_id}`);
    assert.ok(store.keys('siloes').includes(row.text_key));
    assert.ok(row.terms > 10 && row.key_version_id !== null);
    const { rows: terms } = await sql('select term from siloes.file_text_terms where silo_file_id = $1', [row.silo_file_id]);
    assert.equal(terms.length, row.terms);
    assert.ok(terms.every((t: { term: Buffer }) => t.term.length === 16));
    assert.ok(!terms.some((t: { term: Buffer }) => /renewal|supply|years/i.test(t.term.toString('latin1'))), 'no term reads back as a word');
  });

  test('what is not a document has no text; a file that will not read says why', async () => {
    const binary = await upload('blob.bin', Buffer.from([0, 1, 2, 3, 4, 5]));
    assert.equal((await textOf(binary.id)).status, 'none');
    const broken = await upload('broken.pdf', Buffer.from('%PDF-1.4\nthis is not a PDF body'));
    const failed = await read(broken.id);
    assert.deepEqual([failed.status, failed.failure], ['failed', 'unreadable']);
  });
});

describe('searched by what it says', () => {
  test('every term of the query, accents and case folded; with the passage and where each term sits in it', async () => {
    const found = await search('RENEWAL Térm');
    assert.deepEqual(found.results.map((r) => r.name), ['supply.docx']);
    const [hit] = found.results;
    assert.equal(hit!.method, 'native');
    const passage = hit!.passages[0]!;
    assert.match(passage.text, /renewal term is three years/);
    assert.deepEqual(passage.marks.map(([a, b]) => passage.text.slice(a, b).toLowerCase()).sort(), ['renewal', 'term']);
    assert.deepEqual((await search('renewal hotel')).results, [], 'a file must hold every term');
    assert.deepEqual((await search('hotel')).results.map((r) => [r.name, r.method]), [['survey.pdf', 'mixed']], 'the scanned page is searchable');
    assert.equal((await search('!!')).terms, 0);
  });

  test('a question searched loosely: at least half its words, common ones dropped', async () => {
    const found = await search('what is the renewal term of the supply contract with acme', rc.root, 'most');
    assert.equal(found.results[0]?.name, 'supply.docx');
  });

  test('only what the person may open: not a file shared to view, until shared to download; never a marked one beyond them', async () => {
    assert.deepEqual((await search('renewal', rc.viewer)).results, [], 'not theirs');
    await gateway.call(shareFile, { params: { fileId: contract.id }, body: { grantee: { membershipId: rc.viewer.membershipId }, access: 'view' } }, rc.cell.as(rc.root));
    assert.deepEqual((await search('renewal', rc.viewer)).results, [], 'seeing a file is not opening it');
    await assert.rejects(textOf(contract.id, rc.viewer), { code: 'files.cannot_open' });
    await gateway.call(shareFile, { params: { fileId: contract.id }, body: { grantee: { membershipId: rc.viewer.membershipId }, access: 'download' } }, rc.cell.as(rc.root));
    assert.deepEqual((await search('renewal', rc.viewer)).results.map((r) => r.name), ['supply.docx']);
    assert.equal((await textOf(contract.id, rc.viewer)).status, 'done');

    // A marked Silo: the root cleared, the viewer not. Its file is shared to download, yet never found by the viewer.
    const marking = (await gateway.call(createMarking, { body: { name: 'Counsel', kind: 'compartment' } }, rc.cell.as(rc.root))).id;
    await gateway.call(grantClearance, { body: { markingId: marking, holder: { kind: 'membership', id: rc.root.membershipId } } }, rc.cell.as(rc.root));
    const counsel = await gateway.call(createImportSilo, { body: { name: 'Counsel', purpose: 'Privileged advice', retentionDays: 365 } }, rc.keyed(rc.root));
    await gateway.call(applyMarking, { body: { markingId: marking, resource: { type: 'silo', id: counsel.id } } }, rc.cell.as(rc.root));
    const advice = await upload('advice.docx', docx(['Privileged: the renewal clause is unenforceable.']), counsel.id);
    await read(advice.id);
    await gateway.call(shareFile, { params: { fileId: advice.id }, body: { grantee: { membershipId: rc.viewer.membershipId }, access: 'download' } }, rc.cell.as(rc.root));
    assert.deepEqual((await search('unenforceable', rc.root)).results.map((r) => r.name), ['advice.docx']);
    assert.deepEqual((await search('unenforceable', rc.viewer)).results, [], 'a marking beyond them: not found, not counted');
    await assert.rejects(textOf(advice.id, rc.viewer), { code: 'files.cannot_open' });
    const { rows } = await sql(`select payload -> 'detail' as detail from platform.outbox where payload ->> 'event' = 'files_searched' order by created_at desc limit 1`);
    assert.deepEqual(Object.keys(rows[0].detail).sort(), ['match', 'results', 'terms'], 'a search is recorded in counts, never its words');
  });

  test('an item of a media set the person sees, found and read through the set', async () => {
    const set = await gateway.call(createMediaSet, { body: { name: 'Surveys', siloId: silo.id } }, rc.keyed(rc.root));
    const item = await gateway.call(addMediaItem, { params: { mediaSetId: set.id }, body: { name: 'gauge.pdf', contentBase64: pdf([{ lines: ['Gauge calibration certificate 4471'] }]).toString('base64') } },
      rc.keyed(rc.root));
    const text = await until('the item\'s text', async () => {
      const t = await gateway.call(getMediaItemText, { params: { mediaSetId: set.id, itemId: item.id }, query: { from: 1, count: 50 } }, rc.cell.as(rc.root));
      return t.status === 'done' ? t : undefined;
    });
    assert.match(text.pages[0]!.text, /calibration certificate 4471/);
    assert.deepEqual((await search('calibration', rc.viewer)).results, []);
    await gateway.call(shareMediaSet, { params: { mediaSetId: set.id }, body: { grantee: { membershipId: rc.viewer.membershipId }, access: 'view' } }, rc.cell.as(rc.root));
    const found = await search('calibration certificate', rc.viewer);
    assert.deepEqual(found.results.map((r) => [r.name, r.mediaSetId, r.mediaItemId]), [['gauge.pdf', set.id, item.id]]);
  });
});

describe('a changed key', () => {
  test('texts hashed under an older key are hashed again from their kept text, and said to be meanwhile', async () => {
    const [{ silo_file_id: siloFileId }] = (await sql('select silo_file_id from files.files where id = $1', [contract.id])).rows;
    await sql('update siloes.file_texts set key_version_id = $2 where silo_file_id = $1', [siloFileId, uuidv7()]);
    const meanwhile = await search('payable');
    assert.ok(meanwhile.rehashing >= 1, JSON.stringify(meanwhile));
    assert.deepEqual(meanwhile.results, [], 'not found under the older key');
    const again = await until('the text hashed again', async () => {
      const s = await search('payable');
      return s.results.length > 0 ? s : undefined;
    });
    assert.deepEqual(again.results.map((r) => r.name), ['supply.docx']);
    const { rows: [row] } = await sql('select status, attempts from siloes.file_texts where silo_file_id = $1', [siloFileId]);
    assert.equal(row.status, 'done');
  });
});

describe('gone with the file', () => {
  test('a purge takes its text and its index', async () => {
    const memo = await upload('memo.docx', docx(['Decommission pump station seven.']));
    await read(memo.id);
    const [{ silo_file_id: siloFileId }] = (await sql('select silo_file_id from files.files where id = $1', [memo.id])).rows;
    const key = `org/${rc.cell.org}/silo/${silo.id}/text/${siloFileId}`;
    assert.ok(store.keys('siloes').includes(key));
    const asked = await gateway.call(deleteFile, { params: { fileId: memo.id } }, rc.cell.as(rc.root));
    if (!('purgeId' in asked)) throw new Error(JSON.stringify(asked));
    const done = await until('the purge', async () => {
      const p = await gateway.call(getPurge, { params: { siloId: silo.id, purgeId: asked.purgeId } }, rc.cell.as(rc.root));
      return p.status === 'completed' || p.status === 'failed' ? p : undefined;
    });
    assert.equal(done.status, 'completed', JSON.stringify(done));
    assert.equal(store.keys('siloes').includes(key), false, 'the text kept beside it');
    assert.equal((await sql('select count(*)::int as n from siloes.file_texts where silo_file_id = $1', [siloFileId])).rows[0].n, 0);
    assert.equal((await sql('select count(*)::int as n from siloes.file_text_terms where silo_file_id = $1', [siloFileId])).rows[0].n, 0);
    assert.deepEqual((await search('decommission')).results, []);
  });
});
