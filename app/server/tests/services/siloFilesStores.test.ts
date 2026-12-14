// D326: a Silo's files kept in the organisation's own bucket, against real implementations of the
// three stores, each reached by a manifest (connections are data): S3 (SeaweedFS with an identity,
// which checks every request's AWS Signature Version 4), Google Cloud Storage's JSON API
// (fake-gcs-server) and Azure Blob Storage (Azurite, which checks Shared Key). Started on request:
// npm run stores:up (and npm run infra:up for Cloud Storage); without them this suite says so and
// is skipped.
//
// Each store is checked as a person choosing it would, then a Silo's file is put, read whole and in
// part, listed, written over, and removed, through connect-runtime as every service reaches it.

import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { checkSiloFiles, runSiloFiles, type SiloFileAnswer, type SiloFileOperation } from '../../src/contracts/connect-runtime/siloFiles.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { AZURE_SAS } from '../fixtures/azureSas.fixture.ts';
import { AZURE_SHARED_KEY } from '../fixtures/azureSharedKey.fixture.ts';
import { S3_PRESIGN } from '../fixtures/s3Presign.fixture.ts';
import { S3_SIGV4 } from '../fixtures/s3SigV4.fixture.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const S3 = { host: '127.0.0.1:58334', access: 'silo-local-access', secret: 'silo-local-secret-for-tests-only', region: 'eu-west-2' };
const GCS = 'http://127.0.0.1:54443';
// Azurite's well-known development account (Microsoft publishes it; it opens nothing else).
const AZURE = { origin: 'http://127.0.0.1:50000', account: 'devstoreaccount1', key: 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==' };

const reachable = async (url: string): Promise<boolean> => fetch(url, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false);
const up = await Promise.all([reachable(`http://${S3.host}/`), reachable(`${GCS}/storage/v1/b`), reachable(`${AZURE.origin}/`)]);
const skip = up.every(Boolean) ? false : 'the stores are not running: npm run stores:up and npm run infra:up';

let cell: ConnectCell;
let root: Signed;
const run = Date.now().toString(36);
const bucket = `silo-lake-${run}`;
const sql = (text: string, values: unknown[] = []) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query(text, values));
const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });

/** Azure's Shared Key, as Azure documents it, for making the container: the test's own, apart from the manifest's. */
async function azure(method: string, path: string, query: Record<string, string>): Promise<Response> {
  const date = new Date().toUTCString();
  const resource = `/${AZURE.account}${path}${Object.keys(query).sort().map((k) => `\n${k}:${query[k]}`).join('')}`;
  const signed = [method, '', '', '', '', '', '', '', '', '', '', '', `x-ms-date:${date}\nx-ms-version:2021-12-02`, resource].join('\n');
  const signature = createHmac('sha256', Buffer.from(AZURE.key, 'base64')).update(signed, 'utf8').digest('base64');
  return fetch(`${AZURE.origin}${path}?${new URLSearchParams(query)}`, {
    method, headers: { 'x-ms-date': date, 'x-ms-version': '2021-12-02', authorization: `SharedKey ${AZURE.account}:${signature}` },
  });
}

const prefixFilter = (field: string) => ({ filters: [{ field, ops: ['starts_with'], patch: { cel: '{"query": {"prefix": value}}' } }] });

const MANIFESTS = {
  s3: () => doc({
    schemaVersion: '1', identity: { name: 'S3 bucket', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: `http://${S3.host}` }, protocol: { kind: 'rest' },
    auth: {
      strategy: 'expression', sign: { cel: S3_SIGV4 },
      fields: [{ name: 'access_key_id', kind: 'public', label: 'Access key' }, { name: 'region', kind: 'public', label: 'Region' },
        { name: 'host', kind: 'public', label: 'Host' }, { name: 'secret_access_key', kind: 'secret', label: 'Secret access key' }],
    },
    objects: [{
      name: 'objects', identifier: ['key'],
      fields: [{ name: 'key', type: 'string', nullable: false, path: 'Key' }, { name: 'size', type: 'integer', path: 'Size' }, { name: 'modified', type: 'string', path: 'LastModified' }],
      source: { kind: 'rest', request: { method: 'GET', path: `/${bucket}`, query: { 'list-type': '2' } }, records: { jsonata: '$exists(ListBucketResult.Contents) ? ListBucketResult.Contents[] : []' }, format: 'xml' },
      pushdown: prefixFilter('key'),
      files: {
        name: 'key', size: 'size', modifiedAt: 'modified', ranges: true,
        content: { method: 'GET', path: `/${bucket}/{path}` }, put: { method: 'PUT', path: `/${bucket}/{path}` }, remove: { method: 'DELETE', path: `/${bucket}/{path}` },
        link: { sign: { cel: S3_PRESIGN } },
        // S3's multipart upload: begun, each part's ETag kept, finished with the list of parts.
        parts: {
          size: 8 * 1024 * 1024,
          start: { request: { method: 'POST', path: `/${bucket}/{path}`, query: { uploads: '' } }, upload: { jsonata: 'InitiateMultipartUploadResult.UploadId' } },
          part: { request: { method: 'PUT', path: `/${bucket}/{path}`, query: { partNumber: '{part}', uploadId: '{upload}' } }, receipt: { header: 'etag' } },
          finish: {
            request: { method: 'POST', path: `/${bucket}/{path}`, query: { uploadId: '{upload}' } }, contentType: 'application/xml',
            body: { jsonata: '"<CompleteMultipartUpload>" & $join($parts.("<Part><PartNumber>" & part & "</PartNumber><ETag>" & receipt & "</ETag></Part>")) & "</CompleteMultipartUpload>"' },
          },
          abort: { method: 'DELETE', path: `/${bucket}/{path}`, query: { uploadId: '{upload}' } },
        },
      },
    }],
  }),
  gcs: () => doc({
    schemaVersion: '1', identity: { name: 'Cloud Storage bucket', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: GCS }, protocol: { kind: 'rest' },
    // The emulator takes no login; a real bucket's manifest signs in as a service account (jwt_bearer).
    auth: { strategy: 'none', fields: [] },
    objects: [{
      name: 'objects', identifier: ['name'],
      fields: [{ name: 'name', type: 'string', nullable: false }, { name: 'size', type: 'integer' }, { name: 'updated', type: 'string' }],
      source: { kind: 'rest', request: { method: 'GET', path: `/storage/v1/b/${bucket}/o` }, records: { jsonata: '$exists(items) ? items : []' } },
      pushdown: prefixFilter('name'),
      files: {
        name: 'name', size: 'size', modifiedAt: 'updated', ranges: true,
        content: { method: 'GET', path: `/storage/v1/b/${bucket}/o/{identifier}`, query: { alt: 'media' } },
        put: { method: 'POST', path: `/upload/storage/v1/b/${bucket}/o`, query: { uploadType: 'media', name: '{identifier}' } },
        remove: { method: 'DELETE', path: `/storage/v1/b/${bucket}/o/{identifier}` },
      },
    }],
  }),
  azure: () => doc({
    schemaVersion: '1', identity: { name: 'Azure container', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: AZURE.origin }, protocol: { kind: 'rest' },
    auth: {
      strategy: 'expression', sign: { cel: AZURE_SHARED_KEY },
      fields: [{ name: 'account', kind: 'public', label: 'Storage account' }, { name: 'account_key', kind: 'secret', label: 'Account key' }],
    },
    objects: [{
      name: 'blobs', identifier: ['name'],
      fields: [{ name: 'name', type: 'string', nullable: false, path: 'Name' }, { name: 'size', type: 'integer', path: 'Properties.Content-Length' },
        { name: 'modified', type: 'string', path: 'Properties.Last-Modified' }],
      source: {
        kind: 'rest', request: { method: 'GET', path: `/${AZURE.account}/${bucket}`, query: { restype: 'container', comp: 'list' } },
        records: { jsonata: '$exists(EnumerationResults.Blobs.Blob) ? EnumerationResults.Blobs.Blob[] : []' }, format: 'xml',
      },
      pushdown: prefixFilter('name'),
      files: {
        name: 'name', size: 'size', modifiedAt: 'modified', ranges: true,
        content: { method: 'GET', path: `/${AZURE.account}/${bucket}/{path}` },
        put: { method: 'PUT', path: `/${AZURE.account}/${bucket}/{path}`, headers: { 'x-ms-blob-type': 'BlockBlob' } },
        remove: { method: 'DELETE', path: `/${AZURE.account}/${bucket}/{path}` },
        link: { sign: { cel: AZURE_SAS } },
        // Azure's blocks: each put by its id, then the list of blocks committed.
        parts: {
          size: 8 * 1024 * 1024,
          part: { request: { method: 'PUT', path: `/${AZURE.account}/${bucket}/{path}`, query: { comp: 'block', blockid: '{block}' } } },
          finish: {
            request: { method: 'PUT', path: `/${AZURE.account}/${bucket}/{path}`, query: { comp: 'blocklist' } }, contentType: 'application/xml',
            body: { jsonata: '"<?xml version=\\"1.0\\" encoding=\\"utf-8\\"?><BlockList>" & $join($parts.("<Latest>" & block & "</Latest>")) & "</BlockList>"' },
          },
        },
      },
    }],
  }),
};

async function activeConnection(document: Record<string, never>, secrets: Record<string, string>): Promise<string> {
  const gateway = cell.client('gateway');
  const connector = await gateway.call(createConnector, { body: { slug: `lake-${uuidv7().slice(-12)}`, name: 'Lake', provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document } }, keyed());
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Lake', owningScopeId: cell.scopes['engineering']! } }, keyed());
  if (Object.keys(secrets).length > 0) await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: secrets } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  await sql('update connect.connections set writes_enabled = true where id = $1', [connection.id]);
  return connection.id;
}

const connections: Record<keyof typeof MANIFESTS, string> = { s3: '', gcs: '', azure: '' };

before(async () => {
  if (skip !== false) return;
  const s3 = new S3Client({ endpoint: `http://${S3.host}`, region: S3.region, forcePathStyle: true, credentials: { accessKeyId: S3.access, secretAccessKey: S3.secret } });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  s3.destroy();
  assert.equal((await fetch(`${GCS}/storage/v1/b?project=silo-test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: bucket }) })).status, 200);
  assert.equal((await azure('PUT', `/${AZURE.account}/${bucket}`, { restype: 'container' })).status, 201);
  // A Silo's kept files cross connect-runtime and the credential service: both take bodies as large as a part (operations doc).
  const bodies = { HTTP_MAX_BODY_BYTES: String(64 * 1024 * 1024) };
  cell = await createConnectCell({ credentialEnv: bodies });
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app', bodies);
  root = await cell.signIn('root@acme.example');
  connections.s3 = await activeConnection(MANIFESTS.s3(), { access_key_id: S3.access, region: S3.region, host: S3.host, secret_access_key: S3.secret });
  connections.gcs = await activeConnection(MANIFESTS.gcs(), {});
  connections.azure = await activeConnection(MANIFESTS.azure(), { account: AZURE.account, account_key: AZURE.key });
});

after(async () => {
  await cell?.close();
});

describe('a Silo\'s files kept in real stores: S3, Cloud Storage and Azure Blob (D326)', { skip }, () => {
  for (const store of ['s3', 'gcs', 'azure'] as const) {
    test(`${store}: checked, then a file put, read whole and in part, listed, written over and removed`, async () => {
      const checked = await cell.client('siloes-import').call(checkSiloFiles, { body: { connectionId: connections[store], folder: 'silo-copies' } }, cell.as(root));
      assert.equal(checked.ok, true, JSON.stringify(checked.steps));
      assert.equal(checked.store, 'bucket');

      const siloId = uuidv7();
      await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by,
                                            files_connection_id, files_folder, store_acknowledged_by, store_acknowledged_at)
                 values ($1, $2, 'import', $3, 'Kept files', 30, 'europe-west2', 'provisioning', 'imp_x', $4, $5, 'silo-copies', $4, now())`,
      [siloId, cell.org, `Kept in ${store} ${run}`, root.membershipId, connections[store]]);
      const op = async (operation: SiloFileOperation): Promise<SiloFileAnswer> =>
        cell.client('siloes-capture').call(runSiloFiles, { params: { siloId }, body: { operation } }, { ...cell.as(root), maxResponseBytes: 80 * 1024 * 1024 });
      const bytes = randomBytes(300 * 1024);
      const path = `files/${uuidv7()}`;
      assert.deepEqual(await op({ op: 'put', path, contentType: 'application/octet-stream', contentBase64: bytes.toString('base64') }), { op: 'put', bytes: bytes.length });
      const whole = await op({ op: 'get', path });
      assert.ok(whole.op === 'get' && Buffer.from(whole.contentBase64, 'base64').equals(bytes), 'read whole');
      const part = await op({ op: 'get_range', path, start: 1_000, end: 1_999 });
      assert.ok(part.op === 'get_range' && Buffer.from(part.contentBase64, 'base64').equals(bytes.subarray(1_000, 2_000)), 'read in part');
      assert.deepEqual(await op({ op: 'head', path }), { op: 'head', bytes: bytes.length });
      const listed = await op({ op: 'list', prefix: 'files', limit: 100 });
      assert.ok(listed.op === 'list' && listed.paths.includes(path), JSON.stringify(listed));
      // A read link the store signs: opened as a browser would, with no login; altered, it is refused.
      if (store === 'gcs') {
        // Its manifest declares no read link: said so, and the file opens in the reply instead.
        await assert.rejects(op({ op: 'link', path, seconds: 600 }), { code: 'silo_files.no_link' });
      }
      const linked = store === 'gcs' ? undefined : await op({ op: 'link', path, seconds: 600 });
      if (linked !== undefined) {
        assert.ok(linked.op === 'link' && Date.parse(linked.expiresAt) > Date.now());
      const opened = await fetch(linked.op === 'link' ? linked.url : '');
      assert.equal(opened.status, 200);
      assert.ok(Buffer.from(await opened.arrayBuffer()).equals(bytes), 'the link reads the file');
      const forged = new URL(linked.op === 'link' ? linked.url : '');
      const sigName = store === 's3' ? 'X-Amz-Signature' : 'sig';
      forged.searchParams.set(sigName, store === 's3' ? '0'.repeat(64) : Buffer.alloc(32).toString('base64'));
      assert.equal((await fetch(forged)).status, 403, 'an altered link is refused');
      }
      const again = randomBytes(1_234);
      await op({ op: 'put', path, contentType: 'application/octet-stream', contentBase64: again.toString('base64') });
      const over = await op({ op: 'get', path });
      assert.ok(over.op === 'get' && Buffer.from(over.contentBase64, 'base64').equals(again), 'written over');
      assert.deepEqual(await op({ op: 'delete', path }), { op: 'delete', removed: true });
      assert.deepEqual(await op({ op: 'head', path }), { op: 'head', bytes: null });
      await assert.rejects(op({ op: 'get', path }), { code: 'storage.not_found' });

      // A file in parts: begun, three parts sent, finished; then read whole and in part.
      const large = randomBytes(20 * 1024 * 1024 + 12_345);
      const big = `files/${uuidv7()}`;
      if (store === 'gcs') {
        // Its manifest says no way to write in parts: said so, and nothing is begun.
        await assert.rejects(op({ op: 'put_start', path: big, contentType: 'application/octet-stream' }), { code: 'silo_files.no_parts' });
        return;
      }
      const started = await op({ op: 'put_start', path: big, contentType: 'application/octet-stream' });
      assert.ok(started.op === 'put_start' && started.partBytes === 8 * 1024 * 1024);
      const receipts: { part: number; receipt: string | null }[] = [];
      for (let at = 0, part = 1; at < large.length; at += started.partBytes, part += 1) {
        const sent = await op({ op: 'put_part', path: big, upload: started.upload, part, contentBase64: large.subarray(at, at + started.partBytes).toString('base64') });
        receipts.push({ part, receipt: sent.op === 'put_part' ? sent.receipt : null });
      }
      assert.equal(receipts.length, 3);
      const finished = await op({ op: 'put_finish', path: big, upload: started.upload, contentType: 'application/octet-stream', parts: receipts });
      assert.deepEqual(finished, { op: 'put_finish', bytes: large.length });
      const back = await op({ op: 'get', path: big });
      assert.ok(back.op === 'get' && Buffer.from(back.contentBase64, 'base64').equals(large), 'the parts make the file');
      const tail = await op({ op: 'get_range', path: big, start: large.length - 100, end: large.length - 1 });
      assert.ok(tail.op === 'get_range' && Buffer.from(tail.contentBase64, 'base64').equals(large.subarray(large.length - 100)));
      await op({ op: 'delete', path: big });
    });
  }
});
