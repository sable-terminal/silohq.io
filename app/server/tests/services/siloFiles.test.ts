// D326 stage 2: a Silo's files kept in the organisation's own bucket or SFTP server
// (docs/siloCapabilityProgramme.doc.md, "D326: copies where the customer keeps them"). The bucket is
// an S3 stand-in that checks every request's AWS Signature Version 4, the hash of the bytes sent
// included, reached by a manifest that says how a file is put and removed; the file server is an
// SFTP stand-in with folders. An Import Silo's files go to the bucket and are read back from there
// to be processed; a series Silo's files go to the SFTP server and are read back from there.

import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import pg from 'pg';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { after, before, describe, test } from 'node:test';
import ssh2, { type Connection, type ParsedKey, type Server } from 'ssh2';
import { checkSiloFiles, runSiloFiles } from '../../src/contracts/connect-runtime/siloFiles.contract.ts';
import { dropExpiredImportRows, purgeImportFile } from '../../src/contracts/import-loader/load.contract.ts';
import { readParquet } from '../../src/utils/columnar.util.ts';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { checkSiloStores, createImportSilo, createSource, listFiles, publishDefinition, uploadFile } from '../../src/contracts/siloes/import.contract.ts';
import { appendSeriesPoints, createSeriesSilo } from '../../src/contracts/siloes/series.contract.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { hostKeyFingerprint } from '../../src/services/credential/sftp.service.ts';
import { keptFilesStore, remoteSiloFiles } from '../../src/services/siloes-capture/keptFiles.service.ts';
import type { ObjectKey } from '../../src/infra/objectStorage.infra.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { S3_SIGV4 } from '../fixtures/s3SigV4.fixture.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';

const { utils } = ssh2;
let cell: ConnectCell;
let root: Signed;
const memory = createMemoryStore();
const bq = createFakeBigQuery();
const tail = (id: string) => id.replaceAll('-', '').slice(-12);
const sql = (text: string, values: unknown[] = []) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query(text, values));
const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });

// ----------------------------------------------------------------------------- the bucket

const ACCESS = { id: 'AKIAEXAMPLEEXAMPLE', secret: 'example/secret/access/key+value', region: 'eu-west-2' };
const BUCKET = new Map<string, Buffer>();
const s3Refused: string[] = [];
let s3: HttpServer;

function verifySigV4(method: string, rawPath: string, query: URLSearchParams, headers: Record<string, string | string[] | undefined>, body: Buffer): boolean {
  const auth = String(headers['authorization'] ?? '');
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
  if (match === null || match[1] !== ACCESS.id || match[3] !== ACCESS.region) return false;
  // The hash the signature covers is the hash of the bytes that came.
  if (String(headers['x-amz-content-sha256']) !== createHash('sha256').update(body).digest('hex')) return false;
  const encode = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalQuery = [...query].map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => (a! < b! ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const signed = match[4]!.split(';');
  const canonical = [method, rawPath, canonicalQuery, ...signed.map((h) => `${h}:${String(headers[h]).trim()}`), '', match[4], String(headers['x-amz-content-sha256'])].join('\n');
  const scope = `${match[2]}/${ACCESS.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', String(headers['x-amz-date']), scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const hm = (k: Buffer | string, v: string) => createHmac('sha256', k).update(v).digest();
  const key = hm(hm(hm(hm(`AWS4${ACCESS.secret}`, match[2]!), ACCESS.region), 's3'), 'aws4_request');
  return createHmac('sha256', key).update(toSign).digest('hex') === match[5];
}

function serveBucket(): Promise<string> {
  s3 = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url!, 'http://x');
      const rawPath = req.url!.split('?')[0]!;
      if (!verifySigV4(req.method!, rawPath, url.searchParams, req.headers, body)) {
        s3Refused.push(`${req.method} ${rawPath}`);
        res.writeHead(403).end('<Error><Code>SignatureDoesNotMatch</Code></Error>');
        return;
      }
      if (rawPath === '/silo-bucket' && req.method === 'GET') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const contents = [...BUCKET].filter(([k]) => k.startsWith(prefix)).map(([k, b]) =>
          `<Contents><Key>${k}</Key><LastModified>2026-12-14T09:00:00.000Z</LastModified><Size>${b.length}</Size></Contents>`).join('');
        res.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>silo-bucket</Name>${contents}</ListBucketResult>`);
        return;
      }
      const key = decodeURIComponent(rawPath.replace(/^\/silo-bucket\//, ''));
      if (req.method === 'PUT') {
        BUCKET.set(key, body);
        res.writeHead(200).end();
        return;
      }
      if (req.method === 'DELETE') {
        BUCKET.delete(key);
        res.writeHead(204).end();
        return;
      }
      const held = BUCKET.get(key);
      if (held === undefined) { res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers['range'] ?? ''));
      if (range !== null) {
        res.writeHead(206, { 'content-type': 'application/octet-stream' }).end(held.subarray(Number(range[1]), Number(range[2]) + 1));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(held);
    });
  });
  return new Promise((resolve) => s3.listen(0, '127.0.0.1', () => resolve(`127.0.0.1:${(s3.address() as { port: number }).port}`)));
}

const bucketManifest = (host: string, keeps = true) => doc({
  schemaVersion: '1', identity: { name: 'Data lake', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: `http://${host}` }, protocol: { kind: 'rest' },
  auth: {
    strategy: 'expression', sign: { cel: S3_SIGV4 },
    fields: [{ name: 'access_key_id', kind: 'public', label: 'Access key' }, { name: 'region', kind: 'public', label: 'Region' },
      { name: 'host', kind: 'public', label: 'Host' }, { name: 'secret_access_key', kind: 'secret', label: 'Secret access key' }],
  },
  objects: [{
    name: 'objects', identifier: ['key'],
    fields: [{ name: 'key', type: 'string', nullable: false, path: 'Key' }, { name: 'size', type: 'integer', path: 'Size' }, { name: 'modified', type: 'string', path: 'LastModified' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/silo-bucket', query: { 'list-type': '2' } }, records: { jsonata: '$exists(ListBucketResult.Contents) ? ListBucketResult.Contents[] : []' }, format: 'xml' },
    pushdown: { filters: [{ field: 'key', ops: ['starts_with'], patch: { cel: '{"query": {"prefix": value}}' } }] },
    files: {
      name: 'key', size: 'size', modifiedAt: 'modified', content: { method: 'GET', path: '/silo-bucket/{identifier}' },
      ...(keeps ? { put: { method: 'PUT', path: '/silo-bucket/{identifier}' }, remove: { method: 'DELETE', path: '/silo-bucket/{identifier}' }, ranges: true } : {}),
    },
  }],
});

// ----------------------------------------------------------------------------- the file server

const SFTP_FILES = new Map<string, Buffer>();
const SFTP_DIRS = new Set(['/home', '/home/inbox']);
let sftpServer: Server;
let pinned = '';

function serveSftp(client: Connection): void {
  client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'silo' && ctx.password === 'sftp-secret' ? ctx.accept() : ctx.reject(['password'])))
    .on('ready', () => {
      client.on('session', (accept) => {
        accept().on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const { STATUS_CODE, OPEN_MODE } = utils.sftp;
          const handles = new Map<string, { path: string; listed?: boolean }>();
          let next = 0;
          const handle = (path: string, dir = false) => {
            const id = Buffer.from(String(next++));
            handles.set(id.toString(), { path, ...(dir ? { listed: false } : {}) });
            return id;
          };
          const attrsOf = (path: string) => ({
            mode: SFTP_DIRS.has(path) ? 0o040755 : 0o100644, size: SFTP_FILES.get(path)?.length ?? 0, uid: 0, gid: 0, atime: 1_765_000_000, mtime: 1_765_000_000,
          });
          const stat = (reqid: number, path: string) => (SFTP_FILES.has(path) || SFTP_DIRS.has(path) ? sftp.attrs(reqid, attrsOf(path)) : sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE));
          sftp.on('STAT', stat).on('LSTAT', stat).on('FSTAT', (reqid, h) => stat(reqid, handles.get(h.toString())?.path ?? ''));
          sftp.on('MKDIR', (reqid, path) => {
            if (SFTP_DIRS.has(path)) return sftp.status(reqid, STATUS_CODE.FAILURE);
            SFTP_DIRS.add(path);
            return sftp.status(reqid, STATUS_CODE.OK);
          });
          sftp.on('OPENDIR', (reqid, path) => (SFTP_DIRS.has(path) ? sftp.handle(reqid, handle(path, true)) : sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)));
          sftp.on('READDIR', (reqid, h) => {
            const open = handles.get(h.toString());
            if (open === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE);
            if (open.listed) return sftp.status(reqid, STATUS_CODE.EOF);
            open.listed = true;
            const names = [...SFTP_FILES.keys(), ...SFTP_DIRS].filter((p) => p.startsWith(`${open.path}/`) && !p.slice(open.path.length + 1).includes('/'));
            return sftp.name(reqid, names.map((p) => ({ filename: p.slice(open.path.length + 1), longname: p, attrs: attrsOf(p) })));
          });
          sftp.on('OPEN', (reqid, path, flags) => {
            if ((flags & OPEN_MODE.WRITE) !== 0) {
              if (!SFTP_DIRS.has(path.slice(0, path.lastIndexOf('/')))) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
              if ((flags & OPEN_MODE.TRUNC) !== 0 || !SFTP_FILES.has(path)) SFTP_FILES.set(path, Buffer.alloc(0));
              return sftp.handle(reqid, handle(path));
            }
            return SFTP_FILES.has(path) ? sftp.handle(reqid, handle(path)) : sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          });
          sftp.on('WRITE', (reqid, h, offset, data) => {
            const path = handles.get(h.toString())?.path ?? '';
            const held = SFTP_FILES.get(path) ?? Buffer.alloc(0);
            const grown = Buffer.alloc(Math.max(held.length, offset + data.length));
            held.copy(grown);
            data.copy(grown, offset);
            SFTP_FILES.set(path, grown);
            return sftp.status(reqid, STATUS_CODE.OK);
          });
          sftp.on('READ', (reqid, h, offset, length) => {
            const content = SFTP_FILES.get(handles.get(h.toString())?.path ?? '') ?? Buffer.alloc(0);
            if (offset >= content.length) return sftp.status(reqid, STATUS_CODE.EOF);
            return sftp.data(reqid, content.subarray(offset, offset + length));
          });
          sftp.on('REMOVE', (reqid, path) => (SFTP_FILES.delete(path) ? sftp.status(reqid, STATUS_CODE.OK) : sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)));
          // SFTP version 3: a rename never goes over a file that is there.
          sftp.on('RENAME', (reqid, from, to) => {
            if (!SFTP_FILES.has(from) || SFTP_FILES.has(to)) return sftp.status(reqid, STATUS_CODE.FAILURE);
            SFTP_FILES.set(to, SFTP_FILES.get(from)!);
            SFTP_FILES.delete(from);
            return sftp.status(reqid, STATUS_CODE.OK);
          });
          sftp.on('CLOSE', (reqid, h) => {
            handles.delete(h.toString());
            sftp.status(reqid, STATUS_CODE.OK);
          });
        });
      });
    }).on('error', () => undefined);
}

const sftpManifest = (port: number) => doc({
  schemaVersion: '1', identity: { name: 'File server', provider: 'Example', version: '1.0.0' },
  transport: { viaAgent: false, baseUrl: `sftp://127.0.0.1:${port}/home` }, protocol: { kind: 'sftp' },
  params: [{ name: 'host_key_sha256', label: 'Server host key (SHA256)', required: true }],
  auth: { strategy: 'username_password', fields: [{ name: 'username', kind: 'public', label: 'User', role: 'username' }, { name: 'password', kind: 'secret', label: 'Password', role: 'password' }] },
  objects: [{
    name: 'inbox', identifier: ['id'], fields: [{ name: 'id', type: 'string' }],
    source: { kind: 'sftp', directory: 'inbox', pattern: '*.csv', format: 'csv' },
  }],
});

// ----------------------------------------------------------------------------- the cell

async function activeConnection(document: Record<string, never>, secrets: Record<string, string>, parameters: Record<string, string> = {}): Promise<string> {
  const gateway = cell.client('gateway');
  const connector = await gateway.call(createConnector, { body: { slug: `store-${uuidv7().slice(-12)}`, name: 'Store', provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document } }, keyed());
  let connection = await gateway.call(createConnection, {
    body: { connectorId: connector.id, name: 'Store', owningScopeId: cell.scopes['engineering']!, parameters },
  }, keyed());
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: secrets } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  // As the write class would, once passed.
  await sql('update connect.connections set writes_enabled = true where id = $1', [connection.id]);
  return connection.id;
}

let bucket = '';
let listingOnly = '';
let fileServer = '';

before(async () => {
  const host = await serveBucket();
  const hostKey = utils.generateKeyPairSync('ed25519');
  pinned = hostKeyFingerprint((utils.parseKey(hostKey.public) as ParsedKey).getPublicSSH());
  sftpServer = new ssh2.Server({ hostKeys: [hostKey.private] }, serveSftp);
  await new Promise<void>((resolve) => sftpServer.listen(0, '127.0.0.1', resolve));
  const env = {
    OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', IMPORT_LOADER_MAX_ROWS: '100', SILOES_IMPORT_PROCESS_SECONDS: '1',
    SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02',
  };
  // A Silo's kept files cross connect-runtime and the credential service: both take bodies as large as a part (operations doc).
  const bodies = { HTTP_MAX_BODY_BYTES: String(64 * 1024 * 1024) };
  cell = await createConnectCell({ credentialEnv: bodies });
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app', { ...env, ...bodies });
  await cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  await cell.start(createSiloesImportService({ store: memory }), 'siloes-import', 'test_app', env);
  root = await cell.signIn('root@acme.example');
  await sql('update iam.organisations set storage_enabled = true where id = $1', [cell.org]);
  const s3Login = { access_key_id: ACCESS.id, region: ACCESS.region, host, secret_access_key: ACCESS.secret };
  bucket = await activeConnection(bucketManifest(host), s3Login);
  listingOnly = await activeConnection(bucketManifest(host, false), s3Login);
  fileServer = await activeConnection(sftpManifest((sftpServer.address() as { port: number }).port), { username: 'silo', password: 'sftp-secret' }, { host_key_sha256: pinned });
});

after(async () => {
  await cell?.close();
  s3?.close();
  sftpServer?.close();
});

describe('a Silo\'s files kept in the organisation\'s own bucket or file server (D326)', () => {
  test('the check puts, reads back, lists and removes a scratch file, and leaves nothing', async () => {
    const siloes = cell.client('siloes-import');
    const inBucket = await siloes.call(checkSiloFiles, { body: { connectionId: bucket, folder: 'silo-copies' } }, cell.as(root));
    assert.equal(inBucket.ok, true, JSON.stringify(inBucket.steps));
    assert.equal(inBucket.store, 'bucket');
    assert.deepEqual(inBucket.steps.map((s) => s.step), ['connection', 'put_file', 'read_back', 'list', 'remove_file']);
    assert.deepEqual([...BUCKET.keys()], []);
    const onServer = await siloes.call(checkSiloFiles, { body: { connectionId: fileServer, folder: 'silo/copies' } }, cell.as(root));
    assert.equal(onServer.ok, true, JSON.stringify(onServer.steps));
    assert.equal(onServer.store, 'sftp');
    assert.ok(SFTP_DIRS.has('/home/silo/copies'), 'the folder is made');
    assert.deepEqual([...SFTP_FILES.keys()], []);
    // A bucket whose connection only lists and reads files is not a store: said at the first step.
    const readOnly = await siloes.call(checkSiloFiles, { body: { connectionId: listingOnly, folder: 'silo-copies' } }, cell.as(root));
    assert.deepEqual(readOnly.steps.map((s) => [s.step, s.ok, s.code]), [['connection', false, 'silo_files.not_a_store']]);
    // Through the gateway, with the disclosure.
    const both = await cell.client('gateway').call(checkSiloStores, { body: { files: { connectionId: bucket, folder: 'silo-copies' } } }, cell.as(root));
    assert.equal(both.ok, true);
    assert.equal(both.rows, null);
    assert.match(both.disclosure, /can read everything it holds there/);
    assert.deepEqual(s3Refused, [], 'every request signed, the bytes\' hash with it');
  });

  test('an Import Silo\'s files land in the bucket, are processed from there, and read in parts', async () => {
    const gateway = cell.client('gateway');
    const silo = await gateway.call(createImportSilo, {
      body: { name: 'Receipts', purpose: 'Receipts', retentionDays: 365, keptIn: { files: { connectionId: bucket, folder: 'silo-copies' } }, storeAcknowledged: true },
    }, keyed());
    assert.deepEqual(silo.keptIn?.files, { connectionId: bucket, folder: 'silo-copies' });
    assert.equal(silo.keptIn?.rows, null);
    assert.match(silo.disclosure, /files you import in your own bucket or file server, in the folder silo-copies, and the rows read from them in BigQuery/);
    const published = await gateway.call(publishDefinition, {
      params: { siloId: silo.id },
      body: { route: 'builder', document: { objects: [{ name: 'Receipts', identifier: 'receipt_no', fields: [
        { name: 'receipt_no', type: 'string', extraction: { kind: 'column', column: 'Receipt' } },
        { name: 'amount', type: 'decimal', extraction: { kind: 'column', column: 'Amount' } },
      ] }] } },
    }, cell.as(root));
    const source = (await gateway.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: published.id } }, cell.as(root))).id;
    const csv = 'Receipt,Amount\nREC-1,120.50\nREC-2,99\n';
    const stored = await gateway.call(uploadFile, {
      params: { siloId: silo.id, sourceId: source }, body: { filename: 'receipts.csv', contentBase64: Buffer.from(csv).toString('base64') },
    }, keyed());
    const key = `silo-copies/silo_${tail(silo.id)}/files/${stored.id}`;
    assert.equal(BUCKET.get(key)?.toString('utf8'), csv, 'the file is in the organisation\'s bucket');
    assert.ok(![...memory.objects.keys()].some((k) => k.includes(`/silo/${silo.id}/files/`)), 'and not in Silo\'s storage');
    const end = Date.now() + 30_000;
    for (;;) {
      const file = (await gateway.call(listFiles, { params: { siloId: silo.id } }, cell.as(root))).files.find((f) => f.id === stored.id)!;
      if (file.status !== 'received') {
        assert.equal(file.status, 'processed', file.errorStage ?? '');
        break;
      }
      if (Date.now() > end) throw new Error('timed out waiting for the file to be processed');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(bq.table('obj__receipts')?.appended.length, 2, 'read from the bucket and loaded');

    const files = cell.client('siloes-capture');
    const part = await files.call(runSiloFiles, { params: { siloId: silo.id }, body: { operation: { op: 'get_range', path: `files/${stored.id}`, start: 8, end: 13 } } }, cell.as(root));
    assert.equal(part.op === 'get_range' && Buffer.from(part.contentBase64, 'base64').toString('utf8'), csv.slice(8, 14));
    const listed = await files.call(runSiloFiles, { params: { siloId: silo.id }, body: { operation: { op: 'list', prefix: '', limit: 100 } } }, cell.as(root));
    assert.ok(listed.op === 'list' && listed.paths.includes(`files/${stored.id}`), JSON.stringify(listed));
    // Nothing outside the Silo's own folder is reachable: a path never climbs.
    await assert.rejects(files.call(runSiloFiles, { params: { siloId: silo.id }, body: { operation: { op: 'get', path: '../other' } } }, cell.as(root)));
    const removed = await files.call(runSiloFiles, { params: { siloId: silo.id }, body: { operation: { op: 'delete', path: `files/${stored.id}` } } }, cell.as(root));
    assert.deepEqual(removed, { op: 'delete', removed: true });
    assert.equal(BUCKET.has(key), false);
    assert.deepEqual(s3Refused, []);
  });

  test('a series Silo\'s files are written whole on the file server, and its points read back from there', async () => {
    const gateway = cell.client('gateway');
    const silo = await gateway.call(createSeriesSilo, {
      body: { name: 'Site load', purpose: 'Load', retentionDays: 30, keptIn: { files: { connectionId: fileServer, folder: 'silo/copies' } }, storeAcknowledged: true },
    }, keyed());
    assert.deepEqual(silo.keptIn?.files, { connectionId: fileServer, folder: 'silo/copies' });
    const at = Date.parse('2026-12-14T09:00:00Z');
    const points = Array.from({ length: 6 }, (_, i) => ({ t: new Date(at + i * 600_000).toISOString(), v: 10 + i }));
    await gateway.call(appendSeriesPoints, { params: { siloId: silo.id }, body: { series: [{ name: 'north', points: points.slice(0, 3) }] } }, keyed());
    // A second append rewrites the day's file whole, over the first.
    await gateway.call(appendSeriesPoints, { params: { siloId: silo.id }, body: { series: [{ name: 'north', points: points.slice(3) }] } }, keyed());
    const folder = `/home/silo/copies/silo_${tail(silo.id)}`;
    const held = [...SFTP_FILES.keys()].filter((p) => p.startsWith(`${folder}/`));
    assert.ok(held.length >= 1 && held.every((p) => p.slice(folder.length + 1).startsWith('series~')), held.join(', '));
    assert.ok(!held.some((p) => p.endsWith('.silo-part')), 'nothing half written is left');
    assert.ok(![...memory.objects.keys()].some((k) => k.includes(`/series/${silo.id}/`)), 'and nothing in Silo\'s storage');
    const connectionId = (await sql('select source_connection_id from siloes.siloes where id = $1', [silo.id])).rows[0]!.source_connection_id as string;
    const read = await cell.client('executor').call(readObject, {
      body: { connectionId, reason: 'query', step: { object: 'points', filters: [{ field: 'series', op: 'eq', value: 'north' }, { field: 'at', op: 'gte', value: '2026-12-14T00:00:00.000Z' }] } },
    }, cell.as(root));
    assert.deepEqual(read.rows.map((r) => r['value']).sort((a, b) => Number(a) - Number(b)), [10, 11, 12, 13, 14, 15]);
  });

  test('a file larger than one request goes in parts and comes back in ranges, through the Silo store every service uses', async () => {
    const siloId = uuidv7();
    await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by,
                                          files_connection_id, files_folder, store_acknowledged_by, store_acknowledged_at)
               values ($1, $2, 'import', 'Large files', 'Large files', 30, 'europe-west2', 'provisioning', 'imp_x', $3, $4, 'silo/big', $3, now())`,
    [siloId, cell.org, root.membershipId, fileServer]);
    const pool = new pg.Pool({ connectionString: cell.h.url('test_app') });
    try {
      const store = keptFilesStore(memory, { databases: { pool: () => pool } as never, run: remoteSiloFiles(cell.client('siloes-import')) });
      const key = `org/${cell.org}/silo/${siloId}/files/large` as ObjectKey;
      const large = randomBytes(50 * 1024 * 1024 + 7);
      await store.put('siloes', key, large, 'application/octet-stream');
      const held = SFTP_FILES.get(`/home/silo/big/silo_${tail(siloId)}/files~large`);
      assert.ok(held !== undefined && held.equals(large), 'written whole on the server, from its parts');
      assert.ok(![...SFTP_FILES.keys()].some((p) => p.endsWith('.silo-part')), 'nothing half written is left');
      assert.ok((await store.get('siloes', key)).equals(large), 'read back in ranges: more than one reply carries');
      assert.deepEqual(await store.head('siloes', key), { bytes: large.length, contentType: undefined });

      // Streamed: held until larger than one request, then sent as it comes.
      const streamed = `org/${cell.org}/silo/${siloId}/files/streamed` as ObjectKey;
      const upload = await store.openUpload('siloes', streamed, 'application/octet-stream');
      for (let at = 0; at < large.length; at += 5 * 1024 * 1024) await upload.write(large.subarray(at, at + 5 * 1024 * 1024));
      assert.deepEqual(await upload.finish(), { bytes: large.length });
      assert.ok(SFTP_FILES.get(`/home/silo/big/silo_${tail(siloId)}/files~streamed`)?.equals(large), 'the stream is the file');
      assert.ok(![...memory.objects.keys()].some((k) => k.includes(siloId)), 'nothing of it in Silo\'s storage');
    } finally {
      await pool.end();
    }
  });

  test('an Import Silo\'s rows kept in the lake: typed Parquet beside its files, read back by Silo, purged with the file', async () => {
    const gateway = cell.client('gateway');
    const silo = await gateway.call(createImportSilo, {
      body: {
        name: 'Receipts in the lake', purpose: 'Receipts', retentionDays: 365,
        keptIn: { files: { connectionId: bucket, folder: 'lake' }, rows: { lake: true } }, storeAcknowledged: true,
      },
    }, keyed());
    assert.equal(silo.keptIn?.rowsInLake, true);
    assert.equal(silo.keptIn?.rows, null);
    assert.match(silo.disclosure, /rows read from them as Parquet files beside them/);
    const published = await gateway.call(publishDefinition, {
      params: { siloId: silo.id },
      body: { route: 'builder', document: { objects: [{ name: 'Receipts', identifier: 'receipt_no', fields: [
        { name: 'receipt_no', type: 'string', extraction: { kind: 'column', column: 'Receipt' } },
        { name: 'supplier', type: 'string', extraction: { kind: 'column', column: 'Supplier' } },
        { name: 'amount', type: 'decimal', extraction: { kind: 'column', column: 'Amount' } },
        { name: 'units', type: 'integer', extraction: { kind: 'column', column: 'Units' } },
      ] }] } },
    }, cell.as(root));
    const source = (await gateway.call(createSource, { params: { siloId: silo.id }, body: { kind: 'upload', definitionId: published.id } }, cell.as(root))).id;
    const csv = 'Receipt,Supplier,Amount,Units\nREC-1,Acme,120.50,3\nREC-2,Brill,99,1\nREC-3,Acme,10,2\n';
    const stored = await gateway.call(uploadFile, {
      params: { siloId: silo.id, sourceId: source }, body: { filename: 'receipts.csv', contentBase64: Buffer.from(csv).toString('base64') },
    }, keyed());
    const end = Date.now() + 30_000;
    let receivedAt = '';
    for (;;) {
      const file = (await gateway.call(listFiles, { params: { siloId: silo.id } }, cell.as(root))).files.find((f) => f.id === stored.id)!;
      if (file.status !== 'received') {
        assert.equal(file.status, 'processed', file.errorStage ?? '');
        receivedAt = file.receivedAt;
        break;
      }
      if (Date.now() > end) throw new Error('timed out waiting for the file to be processed');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const prefix = `lake/silo_${tail(silo.id)}/rows/obj__receipts/`;
    const keys = [...BUCKET.keys()].filter((k) => k.startsWith(prefix));
    assert.equal(keys.length, 1, 'one Parquet file for the source file');
    assert.match(keys[0]!, new RegExp(`/\\d{13}_${stored.id}\\.parquet$`));
    const parquet = await readParquet(BUCKET.get(keys[0]!)!);
    const types = Object.fromEntries(parquet.columns.map((c) => [c.name, c.type]));
    assert.equal(types['units'], 'integer', 'typed as its field');
    assert.equal(types['_received_at'], 'timestamp');
    assert.equal(types['amount'], 'string', 'a decimal kept exact, as its text');
    assert.equal(bq.table('obj__receipts')?.appended.length, 2, 'nothing of it in Silo\'s own BigQuery: the two rows there are the earlier test\'s');

    // Read back by Silo: filtered, and aggregated.
    const read = await cell.client('executor').call(readObject, {
      body: { connectionId: published.connectionId!, reason: 'query', step: { object: 'receipts', fields: ['receipt_no', 'amount'], filters: [{ field: 'supplier', op: 'eq', value: 'Acme' }], sort: [{ field: 'receipt_no', direction: 'asc' }] } },
    }, cell.as(root));
    assert.deepEqual(read.rows.map((r) => [r['receipt_no'], r['amount']]), [['REC-1', 120.5], ['REC-3', 10]]);
    const totals = await cell.client('executor').call(readObject, {
      body: { connectionId: published.connectionId!, reason: 'query', step: { object: 'receipts', aggregate: { groupBy: ['supplier'], measures: [{ fn: 'sum', field: 'units', as: 'units' }] } } },
    }, cell.as(root));
    assert.deepEqual(totals.rows.map((r) => [r['supplier'], r['units']]).sort(), [['Acme', 5], ['Brill', 1]]);
    // Files received after this one cannot hold its rows: a read for them reads no file.
    const later = await cell.client('executor').call(readObject, {
      body: { connectionId: published.connectionId!, reason: 'query', step: { object: 'receipts', filters: [{ field: 'received_at', op: 'gt', value: new Date(Date.parse(receivedAt) + 1_000).toISOString() }] } },
    }, cell.as(root));
    assert.deepEqual(later.rows, []);

    // Retention finds files past it by the time in their names: none before this one; this one, once past.
    const sweep = (before: number) => cell.client('siloes-import').call(dropExpiredImportRows, {
      body: { siloId: silo.id, receivedBefore: new Date(before).toISOString() },
    }, cell.as(root));
    assert.deepEqual(await sweep(Date.parse(receivedAt) - 86_400_000), { tables: 0, rowsDeleted: 0 });
    assert.equal([...BUCKET.keys()].filter((k) => k.startsWith(prefix)).length, 1);
    const purged = await cell.client('siloes-import').call(purgeImportFile, { params: { fileId: stored.id }, body: { siloId: silo.id, receivedAt } }, cell.as(root));
    assert.deepEqual(purged, { tables: 1, rowsDeleted: 3 });
    assert.equal([...BUCKET.keys()].filter((k) => k.startsWith(prefix)).length, 0);
    assert.deepEqual(await sweep(Date.now() + 86_400_000), { tables: 0, rowsDeleted: 0 }, 'nothing left to sweep');
  });
});

