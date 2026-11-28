// Recordings' transcripts (D318), through the real processes: an audio file and a video stored in
// an import Silo through Files are cut into overlapping pieces by the import worker, each piece
// sent through the model gateway to a speech server inside the cell (a fake OpenAI-compatible
// one here, answering each piece with the words a listener would hear in it, a word cut at its
// edges heard in part), and the pieces' words merged so each is kept once. The transcript is kept
// and indexed as a document's text is: found by Files search, read minute by minute beside the
// player, never before the Silo's carve-out is acknowledged, and charged to the person who stored
// the recording, a token per started ten minutes.
//
// What is not proved here: a real speech model's accuracy (the fake answers from a script).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { uploadFile, type FileView } from '../../src/contracts/files/file.contract.ts';
import { getFileText, getMediaItemText, searchFileText } from '../../src/contracts/files/fileText.contract.ts';
import { addMediaItem, createMediaSet } from '../../src/contracts/files/media.contract.ts';
import { acknowledgeCarveout, createImportSilo } from '../../src/contracts/siloes/import.contract.ts';
import { setSiloesEnabled, type SiloView } from '../../src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { bufferSource, openAudio, type AudioChunk } from '../../src/utils/audioChunks.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/recordings/${name}`, import.meta.url));
// What the recordings say, timed: the sentence macOS spoke into them.
const SCRIPT = ['The', 'north', 'pump', 'failed', 'its', 'pressure', 'test', 'on', 'Tuesday.', 'The', 'replacement', 'valve', 'arrives', 'soon.']
  .map((text, i) => ({ text, start: 0.1 + i * 0.62, end: 0.1 + i * 0.62 + 0.5 }));
const ROUTE = { chunkMs: 4000, overlapMs: 1000, maxChunkBytes: 25 * 1024 * 1024 };

let rc: RecognitionCell;
let gateway: RecognitionCell['gateway'];
let silo: SiloView;
let speech: Server;
const received: Buffer[] = [];
/** The pieces the worker will send, cut the same way here, each answered by its window of the script. */
const pieces: { bytes: Buffer; startMs: number; durationMs: number }[] = [];
const store = createMemoryStore();
const sql = (text: string, values: unknown[] = []) => inTx(rc.cell.app, { orgId: rc.cell.org }, () => rc.cell.app.query(text, values));

async function cut(bytes: Buffer): Promise<void> {
  const reader = await openAudio(bufferSource(bytes), ROUTE);
  const got: AudioChunk[] = [];
  for await (const c of reader.chunks()) got.push(c);
  pieces.push(...got.map((c) => ({ bytes: c.data, startMs: c.startMs, durationMs: c.durationMs })));
}

/** The words a listener hears in a piece, in its own time: one cut at an edge only in part. */
function heard(piece: { startMs: number; durationMs: number }) {
  const [from, to] = [piece.startMs / 1000, (piece.startMs + piece.durationMs) / 1000];
  const words = SCRIPT.filter((w) => w.end > from && w.start < to).map((w) => ({
    word: ` ${w.start < from || w.end > to ? `${w.text.slice(0, 2)}-` : w.text}`, start: Math.max(w.start, from) - from, end: Math.min(w.end, to) - from,
  }));
  return { task: 'transcribe', language: 'english', text: words.map((w) => w.word).join(''), segments: [{ id: 0, start: words[0]?.start ?? 0, end: words.at(-1)?.end ?? 0, text: words.map((w) => w.word).join('') }], words };
}

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
const upload = (name: string, bytes: Buffer) => gateway.call(uploadFile, { body: { siloId: silo.id, name, contentBase64: bytes.toString('base64') } }, { ...rc.cell.as(rc.root), idempotencyKey: uuidv7() });
const textOf = (fileId: string) => gateway.call(getFileText, { params: { fileId }, query: { from: 1, count: 50 } }, rc.cell.as(rc.root));
const read = (fileId: string) => until(`the text of ${fileId}`, async () => {
  const t = await textOf(fileId);
  return t.status === 'done' || t.status === 'failed' ? t : undefined;
});

before(async () => {
  await cut(fixture('speech.m4a'));
  await cut(fixture('speech-video.mp4'));
  speech = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      received.push(raw);
      const piece = pieces.find((p) => raw.includes(p.bytes));
      res.writeHead(piece === undefined ? 400 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(piece === undefined ? { error: 'not a piece of a known recording' } : heard(piece)));
    });
  });
  await new Promise<void>((resolve) => speech.listen(0, '127.0.0.1', resolve));
  const bq = createFakeBigQuery();
  rc = await startRecognitionCell([], {
    siloStore: createSiloStore(bq, 'silo-test-proj'),
    extraRoutes: [{
      role: 'transcription', provider: 'self_hosted', endpoint: `http://127.0.0.1:${(speech.address() as AddressInfo).port}`, model: 'whisper-test',
      region: 'uk-lon-1', zeroRetention: true, chunkSeconds: ROUTE.chunkMs / 1000, overlapSeconds: ROUTE.overlapMs / 1000,
    }],
  });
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
  await sql('update iam.organisations set storage_enabled = true where id = $1', [rc.cell.org]);
  silo = await gateway.call(createImportSilo, { body: { name: 'Site recordings', purpose: 'Inspection notes spoken on site', retentionDays: 365 } }, rc.keyed(rc.root));
});

after(async () => {
  await rc?.close();
  await new Promise((resolve) => speech?.close(resolve));
});

describe('a recording\'s text is its transcript', () => {
  let note: FileView;

  test('not before the Silo\'s carve-out is acknowledged: nothing is sent, and it says why', async () => {
    note = await upload('pump-note.m4a', fixture('speech.m4a'));
    const text = await read(note.id);
    assert.deepEqual([text.status, text.failure], ['failed', 'transcription.not_enabled']);
    assert.equal(received.length, 0);
  });

  test('once acknowledged, transcribed piece by piece: each word once, timed in the recording, read as minutes', async () => {
    const ack = await gateway.call(acknowledgeCarveout, { params: { siloId: silo.id } }, rc.cell.as(rc.root));
    assert.match(ack.disclosure, /recordings you store here/);
    const text = await until('the transcript', async () => {
      const t = await textOf(note.id);
      return t.status === 'done' ? t : undefined;
    });
    // The server named the language in words (english), not as a code: none is kept.
    assert.deepEqual([text.format, text.method, text.pageCount, text.language], ['audio', 'transcription', 1, null]);
    assert.ok(text.durationMs !== null && Math.abs(text.durationMs - 9100) < 200, String(text.durationMs));
    assert.equal(received.length, 3, 'three four-second pieces, overlapping by a second');
    const page = text.pages[0]!;
    assert.equal(page.label, '0:00');
    const said = SCRIPT.filter((w) => w.start < 9.1).map((w) => w.text);
    assert.deepEqual(page.text.split(' '), said, 'each word once, the whole one, in order');
    assert.ok(page.segments!.length >= 3);
    assert.ok(page.segments!.every((s, i) => i === 0 || s.startMs >= page.segments![i - 1]!.startMs));
    assert.ok(page.segments![1]!.startMs >= 3000, 'the second piece\'s words timed from the recording\'s start, not the piece\'s');
  });

  test('charged to the person who stored it: a token for a recording under ten minutes', async () => {
    const { rows } = await sql(`select t.operation, t.weight::text, t.membership_id from billing.token_transactions t
      join siloes.silo_files f on f.id = t.silo_file_id where f.id = (select silo_file_id from files.files where id = $1)`, [note.id]);
    assert.deepEqual(rows, [{ operation: 'transcription', weight: '1.0000', membership_id: rc.root.membershipId }]);
  });

  test('found by Files search as a document is, its passage at the minute it was said', async () => {
    const found = await until('the transcript in search', async () => {
      const r = await gateway.call(searchFileText, { query: { q: 'pressure test', match: 'all', limit: 20 } }, rc.cell.as(rc.root));
      return r.results.length > 0 ? r : undefined;
    });
    const hit = found.results.find((r) => r.fileId === note.id)!;
    assert.deepEqual([hit.format, hit.method, hit.passages[0]!.label], ['audio', 'transcription', '0:00']);
    assert.match(hit.passages[0]!.text, /pressure test/);
  });

  test('a video\'s sound, beside its player in a media set; a video with no sound says so', async () => {
    const set = await gateway.call(createMediaSet, { body: { name: 'Walkrounds', siloId: silo.id } }, rc.keyed(rc.root));
    const item = await gateway.call(addMediaItem, { params: { mediaSetId: set.id }, body: { name: 'walkround.mp4', contentBase64: fixture('speech-video.mp4').toString('base64') } }, rc.keyed(rc.root));
    const text = await until('the video\'s transcript', async () => {
      const t = await gateway.call(getMediaItemText, { params: { mediaSetId: set.id, itemId: item.id }, query: { from: 1, count: 50 } }, rc.cell.as(rc.root));
      return t.status === 'done' || t.status === 'failed' ? t : undefined;
    });
    assert.deepEqual([text.status, text.format, text.method], ['done', 'video', 'transcription']);
    assert.match(text.pages[0]!.text, /^The north pump failed its pressure test on Tuesday\./);
    const silent = await upload('silent.mp4', fixture('silent-video.mp4'));
    const none = await read(silent.id);
    assert.deepEqual([none.status, none.failure], ['failed', 'transcription.no_audio']);
  });

  test('the database holds the length and the language heard, never a word', async () => {
    const { rows: [row] } = await sql(`select t.format, t.method, t.duration_ms::int as ms, t.requested_by, t.terms from siloes.file_texts t
      where t.silo_file_id = (select silo_file_id from files.files where id = $1)`, [note.id]);
    assert.deepEqual([row.format, row.method, row.requested_by], ['audio', 'transcription', rc.root.membershipId]);
    assert.ok(row.ms > 9000 && row.terms > 5);
    assert.ok(!JSON.stringify(row).includes('pressure'));
  });
});
