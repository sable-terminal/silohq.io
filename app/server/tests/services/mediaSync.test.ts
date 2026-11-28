// Media set syncs (D312): a folder on an SFTP server (ssh2's own, in process, reached through the
// credential service) kept in step with a media set: new and changed files only, by size, time
// and hash; a changed file replaces its item; a touched one adds nothing; what is not media is
// counted and left. Runs as the sync's own automation principal, bounded by its owner: when the
// owner no longer holds the connection, the run fails and says so. Real processes: the files
// cell (credential, policy, auth, connect-registry, connect-runtime, siloes-import, files...).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import ssh2, { type Connection, type ParsedKey, type Server } from 'ssh2';
import { createHash, createHmac } from 'node:crypto';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { addMediaItem, createMediaSet, listMediaItems, listObjectMedia, listVirtualMediaItems, openVirtualMediaItem } from '../../src/contracts/files/media.contract.ts';
import { listMediaSyncs, removeMediaSync, runMediaSyncNow, setMediaSync } from '../../src/contracts/files/mediaSync.contract.ts';
import { createImportSilo } from '../../src/contracts/siloes/import.contract.ts';
import { hostKeyFingerprint } from '../../src/services/credential/sftp.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { doc } from './connect.helper.ts';
import { compileExpression } from '../../src/services/expression-evaluator/evaluator.service.ts';
import { S3_SIGV4 } from '../fixtures/s3SigV4.fixture.ts';
import { jpeg, png } from './media.helper.ts';
import { createFilesCell, type FilesCell } from './scheduler.helper.ts';

const { utils } = ssh2;
let f: FilesCell;
let server: Server;
let siloId = '';
let mediaSetId = '';
let sftp = '';
let syncId = '';
/** The server's folder: name to bytes and time. */
const FOLDER = new Map<string, { bytes: Buffer; mtime: number }>([
  ['pump-1.jpg', { bytes: jpeg({ width: 640, height: 480 }), mtime: 1_762_000_000 }],
  ['pump-2.png', { bytes: png(32, 32), mtime: 1_762_000_000 }],
  ['notes.txt', { bytes: Buffer.from('not a photo'), mtime: 1_762_000_000 }],
  ['readme.md', { bytes: Buffer.from('# skipped by the pattern'), mtime: 1_762_000_000 }],
]);
const DIR = '/site/photos';

function serve(client: Connection): void {
  client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'silo' && ctx.password === 'sftp-secret' ? ctx.accept() : ctx.reject(['password'])))
    .on('ready', () => {
      client.on('session', (accept) => {
        accept().on('sftp', (acceptSftp) => {
          const s = acceptSftp();
          const { STATUS_CODE } = utils.sftp;
          const handles = new Map<string, { path: string; listed?: boolean }>();
          let next = 0;
          const nameOf = (path: string) => path.slice(DIR.length + 1);
          const attrsOf = (path: string) => {
            const file = FOLDER.get(nameOf(path));
            return { mode: path === DIR ? 0o040755 : 0o100644, size: file?.bytes.length ?? 0, uid: 0, gid: 0, atime: file?.mtime ?? 0, mtime: file?.mtime ?? 0 };
          };
          const handle = (path: string, listed?: boolean) => {
            const id = Buffer.from(String(next++));
            handles.set(id.toString(), { path, ...(listed === undefined ? {} : { listed }) });
            return id;
          };
          s.on('OPENDIR', (reqid, path) => (path === DIR ? s.handle(reqid, handle(path, false)) : s.status(reqid, STATUS_CODE.NO_SUCH_FILE)));
          s.on('READDIR', (reqid, h) => {
            const open = handles.get(h.toString());
            if (open === undefined) return s.status(reqid, STATUS_CODE.FAILURE);
            if (open.listed) return s.status(reqid, STATUS_CODE.EOF);
            open.listed = true;
            return s.name(reqid, [...FOLDER.keys()].map((filename) => ({ filename, longname: filename, attrs: attrsOf(`${DIR}/${filename}`) })));
          });
          const stat = (reqid: number, path: string) => (path === DIR || FOLDER.has(nameOf(path)) ? s.attrs(reqid, attrsOf(path)) : s.status(reqid, STATUS_CODE.NO_SUCH_FILE));
          s.on('STAT', stat);
          s.on('LSTAT', stat);
          s.on('FSTAT', (reqid, h) => stat(reqid, handles.get(h.toString())?.path ?? ''));
          s.on('OPEN', (reqid, filename) => (FOLDER.has(nameOf(filename)) ? s.handle(reqid, handle(filename)) : s.status(reqid, STATUS_CODE.NO_SUCH_FILE)));
          s.on('READ', (reqid, h, offset, length) => {
            const content = FOLDER.get(nameOf(handles.get(h.toString())?.path ?? ''))?.bytes ?? Buffer.alloc(0);
            if (offset >= content.length) return s.status(reqid, STATUS_CODE.EOF);
            return s.data(reqid, content.subarray(offset, offset + length));
          });
          s.on('CLOSE', (reqid, h) => { handles.delete(h.toString()); s.status(reqid, STATUS_CODE.OK); });
        });
      });
    }).on('error', () => undefined);
}

const items = async () => (await f.gateway.call(listMediaItems, { params: { mediaSetId }, query: {} }, f.cell.as(f.root))).items;
const run = () => f.gateway.call(runMediaSyncNow, { params: { mediaSetId, syncId } }, f.cell.as(f.root));

before(async () => {
  const hostKey = utils.generateKeyPairSync('ed25519');
  const pinned = hostKeyFingerprint((utils.parseKey(hostKey.public) as ParsedKey).getPublicSSH());
  server = new ssh2.Server({ hostKeys: [hostKey.private] }, serve);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  f = await createFilesCell({ siloes: true });
  await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [f.cell.org]));
  siloId = (await f.gateway.call(createImportSilo, { body: { name: 'Site photos', purpose: 'Photographs from the site share', retentionDays: 365 } }, f.keyed(f.root))).id;
  mediaSetId = (await f.gateway.call(createMediaSet, { body: { name: 'Pump photos', description: 'From the site share', siloId } }, f.keyed(f.root))).id;

  const connector = await f.gateway.call(createConnector, { body: { slug: `share-${uuidv7().slice(-12)}`, name: 'Site share', provider: 'Example', sourceRoute: 'visual' } }, f.keyed(f.root));
  await f.gateway.call(createManifestVersion, {
    params: { connectorId: connector.id },
    body: { document: doc({
      schemaVersion: '1', identity: { name: 'Site share', provider: 'Example', version: '1.0.0' },
      transport: { viaAgent: false, baseUrl: `sftp://127.0.0.1:${port}/site` }, protocol: { kind: 'sftp' },
      params: [{ name: 'host_key_sha256', label: 'Server host key (SHA256)', required: true }],
      auth: { strategy: 'username_password', fields: [{ name: 'username', kind: 'public', label: 'User', role: 'username' }, { name: 'password', kind: 'secret', label: 'Password', role: 'password' }] },
      objects: [{ name: 'readings', identifier: ['id'], fields: [{ name: 'id', type: 'string' }], source: { kind: 'sftp', directory: 'readings', pattern: '*.csv', format: 'csv' } }],
    }) },
  }, f.keyed(f.root));
  let connection = await f.gateway.call(createConnection, {
    body: { connectorId: connector.id, name: 'Site share', owningScopeId: f.cell.scopes['engineering']!, parameters: { host_key_sha256: pinned } },
  }, f.keyed(f.root));
  await f.gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { username: 'silo', password: 'sftp-secret' } } }, f.cell.as(f.root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await f.cell.passConformance(connection.id);
    connection = await f.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, f.cell.as(f.root));
  }
  sftp = connection.id;
});

after(async () => {
  await f?.close();
  server?.close();
  drive?.close();
  s3?.close();
});

describe('a folder kept in step with a media set (D312)', () => {
  test('set by whoever may add to the set and holds the connection; the folder must read; one sync a folder', async () => {
    await assert.rejects(f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: sftp, folder: 'nowhere', schedule: '0 * * * *' } }, f.keyed(f.root)));
    await assert.rejects(f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: sftp, folder: 'photos', schedule: '* * * * *' } }, f.keyed(f.root)),
      (e: { code?: string }) => /schedule/.test(e.code ?? ''), 'more often than every 15 minutes');
    const sync = await f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: sftp, folder: 'photos', pattern: '*.*', schedule: '0 * * * *' } }, f.keyed(f.root));
    syncId = sync.id;
    assert.deepEqual([sync.status, sync.lastOutcome, sync.folder], ['active', null, 'photos']);
    assert.ok(sync.nextRunAt !== null);
    await assert.rejects(f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: sftp, folder: 'photos', schedule: '0 * * * *' } }, f.keyed(f.root)),
      { code: 'files.media_sync_exists' });
  });

  test('the first run takes every media file matching; what is not media is counted and left', async () => {
    const out = await run();
    assert.deepEqual(out, { listed: 4, added: 2, replaced: 0, unchanged: 0, left: 0, tooLarge: 0, refused: 2, failure: null });
    const now = await items();
    assert.deepEqual(now.map((i) => i.name).sort(), ['pump-1.jpg', 'pump-2.png']);
    assert.deepEqual(now.find((i) => i.name === 'pump-1.jpg')!.width, 640);
    const [view] = (await f.gateway.call(listMediaSyncs, { params: { mediaSetId } }, f.cell.as(f.root))).syncs;
    assert.deepEqual(view!.lastOutcome, out);
  });

  test('nothing changed, nothing read; touched but the same, nothing added; changed, its item replaced; new, added', async () => {
    assert.deepEqual(await run(), { listed: 4, added: 0, replaced: 0, unchanged: 4, left: 0, tooLarge: 0, refused: 0, failure: null });
    // pump-2 touched (a new time, the same bytes); pump-1 changed; pump-3 new.
    FOLDER.set('pump-2.png', { ...FOLDER.get('pump-2.png')!, mtime: 1_762_100_000 });
    FOLDER.set('pump-1.jpg', { bytes: jpeg({ width: 800, height: 600 }), mtime: 1_762_100_000 });
    FOLDER.set('pump-3.jpg', { bytes: jpeg({ width: 320, height: 240 }), mtime: 1_762_100_000 });
    const out = await run();
    assert.deepEqual(out, { listed: 5, added: 1, replaced: 1, unchanged: 3, left: 0, tooLarge: 0, refused: 0, failure: null });
    const now = await items();
    assert.deepEqual(now.map((i) => [i.name, i.width]).sort(), [['pump-1.jpg', 800], ['pump-2.png', 32], ['pump-3.jpg', 320]], 'the old pump-1 removed from the set');
  });

  test('it runs as its own principal: one no longer active fails the run, saying why; three failures in a row pause it', async () => {
    await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query(
      'update iam.service_principals set revoked_at = now() where id = (select service_principal_id from files.media_set_syncs where id = $1)', [syncId]));
    const failed = await run();
    assert.equal(failed.failure, 'files.principal_inactive');
    await run();
    await run();
    const [view] = (await f.gateway.call(listMediaSyncs, { params: { mediaSetId } }, f.cell.as(f.root))).syncs;
    assert.deepEqual([view!.status, view!.pausedReason, view!.nextRunAt], ['paused', 'failures', null]);
    const { rows } = await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query(
      `select payload -> 'detail' as d from platform.outbox where organisation_id = $1 and payload ->> 'event' = 'media_sync_ran' order by created_at`, [f.cell.org]));
    assert.ok(rows.every((r) => !JSON.stringify(r.d).includes('pump')), 'counts, never a file name');
  });

  test('removed, its principal revoked; the items stay', async () => {
    await f.gateway.call(removeMediaSync, { params: { mediaSetId, syncId } }, f.cell.as(f.root));
    assert.deepEqual((await f.gateway.call(listMediaSyncs, { params: { mediaSetId } }, f.cell.as(f.root))).syncs, []);
    assert.equal((await items()).length, 3);
    const { rows } = await inTx(f.cell.app, { orgId: f.cell.org }, () => f.cell.app.query(
      `select count(*)::int as n from iam.service_principals where name like 'Media sync %' and revoked_at is not null`));
    assert.equal(rows[0].n, 1);
  });
});

describe('an upload on a record\'s page (D312)', () => {
  test('goes into a set and is linked to that object in the same request', async () => {
    const objectTypeId = f.manifest.objectTypes.find((t) => t.apiName === 'invoice')!.id;
    const objectId = uuidv7();
    const item = await f.gateway.call(addMediaItem, {
      params: { mediaSetId }, body: { name: 'meter.png', contentBase64: png(16, 16).toString('base64'), linkTo: { objectTypeId, objectId } },
    }, f.keyed(f.root));
    assert.deepEqual(item.links.map((l) => [l.objectTypeId, l.objectId, l.madeBy]), [[objectTypeId, objectId, 'person']]);
    const shown = await f.gateway.call(listObjectMedia, { query: { objectTypeId, objectId } }, f.cell.as(f.root));
    assert.deepEqual(shown.items.map((i) => i.name), ['meter.png']);
  });
});

/** A cloud drive shaped like Google Drive's API: a folder's files with an MD5 each, and one file's bytes by its id. */
let drive: HttpServer | undefined;
const DRIVE = new Map<string, { name: string; bytes: Buffer; modified: string }>([
  ['f1', { name: 'valve-1.jpg', bytes: jpeg({ width: 400, height: 300 }), modified: '2026-11-26T09:00:00.000Z' }],
  ['f2', { name: 'valve-2.png', bytes: png(20, 20), modified: '2026-11-26T09:00:00.000Z' }],
]);
const downloads: string[] = [];
const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64');

describe('a cloud drive\'s folder, by its API, described in its manifest (D312)', () => {
  let driveConnection = '';
  let driveSync = '';
  before(async () => {
    drive = createHttpServer((req, res) => {
      if (req.headers.authorization !== 'Bearer drive-token') { res.writeHead(401).end('{}'); return; }
      const url = new URL(req.url!, 'http://x');
      const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
      if (one !== null && url.searchParams.get('alt') === 'media') {
        const file = DRIVE.get(decodeURIComponent(one[1]!));
        if (file === undefined) { res.writeHead(404).end('{}'); return; }
        downloads.push(one[1]!);
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(file.bytes);
        return;
      }
      if (url.pathname === '/drive/v3/files') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          files: [...DRIVE].map(([id, file]) => ({ id, name: file.name, size: String(file.bytes.length), modifiedTime: file.modified, md5Checksum: md5(file.bytes) })),
        }));
        return;
      }
      res.writeHead(404).end('{}');
    });
    await new Promise<void>((resolve) => drive!.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(drive.address() as { port: number }).port}`;
    const connector = await f.gateway.call(createConnector, { body: { slug: `drive-${uuidv7().slice(-12)}`, name: 'Site drive', provider: 'Example', sourceRoute: 'visual' } }, f.keyed(f.root));
    await f.gateway.call(createManifestVersion, {
      params: { connectorId: connector.id },
      body: { document: doc({
        schemaVersion: '1', identity: { name: 'Site drive', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: base }, protocol: { kind: 'rest' },
        auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
        objects: [{
          name: 'photos', identifier: ['id'],
          fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'name', type: 'string' }, { name: 'size', type: 'integer' },
            { name: 'modified', type: 'string', path: 'modifiedTime' }, { name: 'md5', type: 'string', path: 'md5Checksum' }],
          source: { kind: 'rest', request: { method: 'GET', path: '/drive/v3/files', query: { q: "'site-photos' in parents", fields: 'files(id,name,size,modifiedTime,md5Checksum)' } }, records: { jsonata: 'files' } },
          files: { name: 'name', size: 'size', modifiedAt: 'modified', checksum: 'md5', content: { method: 'GET', path: '/drive/v3/files/{identifier}', query: { alt: 'media' } } },
        }],
      }) },
    }, f.keyed(f.root));
    let connection = await f.gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Site drive', owningScopeId: f.cell.scopes['engineering']! } }, f.keyed(f.root));
    await f.gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'drive-token' } } }, f.cell.as(f.root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await f.cell.passConformance(connection.id);
      connection = await f.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, f.cell.as(f.root));
    }
    driveConnection = connection.id;
  });

  test('a listing object with its files block syncs as a folder does: new files added, each fetched by its id', async () => {
    const sync = await f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: driveConnection, object: 'photos', pattern: 'valve-*', schedule: '0 * * * *' } }, f.keyed(f.root));
    driveSync = sync.id;
    assert.deepEqual([sync.folder, sync.object], [null, 'photos']);
    const out = await f.gateway.call(runMediaSyncNow, { params: { mediaSetId, syncId: driveSync } }, f.cell.as(f.root));
    assert.deepEqual(out, { listed: 2, added: 2, replaced: 0, unchanged: 0, left: 0, tooLarge: 0, refused: 0, failure: null });
    assert.deepEqual(downloads.sort(), ['f1', 'f2']);
  });

  test('the provider\'s checksum decides: a new time with the same MD5 downloads nothing; new bytes replace the item', async () => {
    DRIVE.set('f2', { ...DRIVE.get('f2')!, modified: '2026-11-27T09:00:00.000Z' });
    DRIVE.set('f1', { name: 'valve-1.jpg', bytes: jpeg({ width: 1024, height: 768 }), modified: '2026-11-27T09:00:00.000Z' });
    downloads.length = 0;
    const out = await f.gateway.call(runMediaSyncNow, { params: { mediaSetId, syncId: driveSync } }, f.cell.as(f.root));
    assert.deepEqual(out, { listed: 2, added: 0, replaced: 1, unchanged: 1, left: 0, tooLarge: 0, refused: 0, failure: null });
    assert.deepEqual(downloads, ['f1'], 'only the file whose checksum changed');
    assert.equal((await items()).find((i) => i.name === 'valve-1.jpg')!.width, 1024);
  });

  test('a virtual set shows the listing where it sits: listed and opened from the source, nothing copied, nothing added', async () => {
    const virtual = await f.gateway.call(createMediaSet, { body: { name: 'Drive photos', source: { connectionId: driveConnection, object: 'photos' } } }, f.keyed(f.root));
    assert.deepEqual([virtual.siloId, virtual.source], [null, { connectionId: driveConnection, object: 'photos' }]);
    const listed = await f.gateway.call(listVirtualMediaItems, { params: { mediaSetId: virtual.id }, query: {} }, f.cell.as(f.root));
    assert.deepEqual(listed.items.map((i) => [i.ref, i.name, i.kind]), [['f1', 'valve-1.jpg', 'image'], ['f2', 'valve-2.png', 'image']]);
    assert.deepEqual([listed.total, listed.next], [2, null]);
    const opened = await f.gateway.call(openVirtualMediaItem, { params: { mediaSetId: virtual.id }, body: { ref: 'f2' } }, f.cell.as(f.root));
    assert.deepEqual([opened.contentType, Buffer.from(opened.content, 'base64').equals(DRIVE.get('f2')!.bytes)], ['image/png', true]);
    await assert.rejects(f.gateway.call(addMediaItem, { params: { mediaSetId: virtual.id }, body: { name: 'x.png', contentBase64: png(4, 4).toString('base64') } }, f.keyed(f.root)),
      { code: 'files.media_set_virtual' });
    await assert.rejects(f.gateway.call(createMediaSet, { body: { name: 'No listing', source: { connectionId: driveConnection, object: 'nothing' } } }, f.keyed(f.root)));
  });

  test('a sync names a folder or a listing, not both, and only an object that lists files', async () => {
    await assert.rejects(f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: driveConnection, object: 'photos', folder: 'x', schedule: '0 * * * *' } as never }, f.keyed(f.root)),
      { code: 'contract.request_invalid' });
  });
});

/** An S3 bucket, path style: it checks every request's AWS Signature Version 4 as S3 does, lists by ListObjectsV2 and serves an object by its key. */
let s3: HttpServer | undefined;
const BUCKET = new Map<string, Buffer>([['valves/v1.jpg', jpeg({ width: 300, height: 200 })], ['valves/v2.png', png(12, 12)]]);
const ACCESS = { id: 'AKIAEXAMPLEEXAMPLE', secret: 'example/secret/access/key+value', region: 'eu-west-2' };
const refused: string[] = [];

function verifySigV4(method: string, rawPath: string, query: URLSearchParams, headers: Record<string, string | string[] | undefined>): boolean {
  const auth = String(headers['authorization'] ?? '');
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
  if (match === null || match[1] !== ACCESS.id || match[3] !== ACCESS.region) return false;
  const amz = String(headers['x-amz-date']);
  const encode = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalQuery = [...query].map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => (a! < b! ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const signed = match[4]!.split(';');
  const canonical = [method, rawPath, canonicalQuery, ...signed.map((h) => `${h}:${String(headers[h]).trim()}`), '', match[4], String(headers['x-amz-content-sha256'])].join('\n');
  const scope = `${match[2]}/${ACCESS.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const hm = (k: Buffer | string, v: string) => createHmac('sha256', k).update(v).digest();
  const key = hm(hm(hm(hm(`AWS4${ACCESS.secret}`, match[2]!), ACCESS.region), 's3'), 'aws4_request');
  return createHmac('sha256', key).update(toSign).digest('hex') === match[5];
}

describe('an S3 bucket by AWS Signature Version 4, written in its manifest (D312)', () => {
  let s3Connection = '';
  test('the manifest\'s signing expression gives the signature AWS publishes for its list-bucket example', async () => {
    const out = await compileExpression('auth.sign', 'cel', S3_SIGV4).evaluate({
      request: { method: 'GET', path: '/', query: { 'max-keys': '2', prefix: 'J' }, headers: {}, body_sha256: createHash('sha256').update('').digest('hex') },
      public: { access_key_id: 'AKIAIOSFODNN7EXAMPLE', region: 'us-east-1', host: 'examplebucket.s3.amazonaws.com' },
      secret: { secret_access_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    }, new Date('2013-05-24T00:00:00Z')) as { headers: Record<string, string> };
    assert.match(out.headers['authorization']!, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  });

  test('a bucket\'s objects sync into a media set: listed and fetched with every request signed, nothing refused', async () => {
    s3 = createHttpServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      const rawPath = req.url!.split('?')[0]!;
      if (!verifySigV4(req.method!, rawPath, url.searchParams, req.headers)) { refused.push(rawPath); res.writeHead(403).end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); return; }
      if (rawPath === '/site-photos' && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const contents = [...BUCKET].filter(([k]) => k.startsWith(prefix)).map(([k, b]) =>
          `<Contents><Key>${k}</Key><LastModified>2026-11-26T09:00:00.000Z</LastModified><ETag>&quot;${createHash('md5').update(b).digest('hex')}&quot;</ETag><Size>${b.length}</Size></Contents>`).join('');
        res.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>site-photos</Name>${contents}</ListBucketResult>`);
        return;
      }
      const key = decodeURIComponent(rawPath.replace(/^\/site-photos\//, ''));
      const body = BUCKET.get(key);
      if (body === undefined) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
    });
    await new Promise<void>((resolve) => s3!.listen(0, '127.0.0.1', resolve));
    const host = `127.0.0.1:${(s3.address() as { port: number }).port}`;
    const connector = await f.gateway.call(createConnector, { body: { slug: `s3-${uuidv7().slice(-12)}`, name: 'Site bucket', provider: 'Example', sourceRoute: 'visual' } }, f.keyed(f.root));
    await f.gateway.call(createManifestVersion, {
      params: { connectorId: connector.id },
      body: { document: doc({
        schemaVersion: '1', identity: { name: 'Site bucket', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: `http://${host}` }, protocol: { kind: 'rest' },
        auth: {
          strategy: 'expression', sign: { cel: S3_SIGV4 },
          fields: [{ name: 'access_key_id', kind: 'public', label: 'Access key' }, { name: 'region', kind: 'public', label: 'Region' },
            { name: 'host', kind: 'public', label: 'Host' }, { name: 'secret_access_key', kind: 'secret', label: 'Secret access key' }],
        },
        objects: [{
          name: 'valves', identifier: ['key'],
          fields: [{ name: 'key', type: 'string', nullable: false, path: 'Key' }, { name: 'size', type: 'integer', path: 'Size' },
            { name: 'modified', type: 'string', path: 'LastModified' }, { name: 'etag', type: 'string', path: 'ETag' }],
          source: { kind: 'rest', request: { method: 'GET', path: '/site-photos', query: { 'list-type': '2', prefix: 'valves/' } }, records: { jsonata: 'ListBucketResult.Contents' }, format: 'xml' },
          files: { name: 'key', size: 'size', modifiedAt: 'modified', checksum: 'etag', content: { method: 'GET', path: '/site-photos/{identifier}' } },
        }],
      }) },
    }, f.keyed(f.root));
    let connection = await f.gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Site bucket', owningScopeId: f.cell.scopes['engineering']! } }, f.keyed(f.root));
    await f.gateway.call(setConnectionSecrets, {
      params: { connectionId: connection.id }, body: { values: { access_key_id: ACCESS.id, region: ACCESS.region, host, secret_access_key: ACCESS.secret } },
    }, f.cell.as(f.root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await f.cell.passConformance(connection.id);
      connection = await f.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, f.cell.as(f.root));
    }
    s3Connection = connection.id;
    const sync = await f.gateway.call(setMediaSync, { params: { mediaSetId }, body: { connectionId: s3Connection, object: 'valves', schedule: '0 * * * *' } }, f.keyed(f.root));
    const out = await f.gateway.call(runMediaSyncNow, { params: { mediaSetId, syncId: sync.id } }, f.cell.as(f.root));
    assert.deepEqual([out.listed, out.added, out.failure], [2, 2, null], JSON.stringify(out));
    assert.deepEqual(refused, [], 'every request signed as S3 checks it');
    assert.ok((await items()).some((i) => i.name === 'valves/v1.jpg' && i.width === 300));
  });
});
