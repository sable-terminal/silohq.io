// Files over HTTPS (D306): a REST object may read a published file rather than a JSON API:
// CSV with a title line above its header, XML with attributes, NDJSON, fixed-width text, gzipped
// or in a zip. Each is decoded into rows or a tree for the records expression and read by the
// fields' paths as any REST object is. A document type is refused before parsing, so no entity
// is expanded; a zip is read by its directory and checked entry by entry.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { crc32, gzipSync } from 'node:zlib';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { changeConnectionStatus, createConnection } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { restSource } from '../../src/contracts/connect/manifest.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { decodeFeed } from '../../src/services/connect-runtime/protocols/rest/feed.protocol.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

/** A zip of stored (uncompressed) entries: enough to stand in for a published archive. */
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const CSV = 'Last Updated,27/11/2026\nName 6,DOB,Country,Group ID\n"PETROV, Ivan",01/02/1970,Russia,1001\nACME HOLDINGS,,Cyprus,1002\n';
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<CONSOLIDATED_LIST dateGenerated="2026-11-27">
  <INDIVIDUALS>
    <INDIVIDUAL><DATAID>6908</DATAID><FIRST_NAME>Ivan</FIRST_NAME><SECOND_NAME>Petrov</SECOND_NAME><NATIONALITY><VALUE>Russian Federation</VALUE></NATIONALITY></INDIVIDUAL>
    <INDIVIDUAL><DATAID>6909</DATAID><FIRST_NAME>Ahmad</FIRST_NAME><SECOND_NAME>Al-Tikriti &amp; Sons</SECOND_NAME></INDIVIDUAL>
  </INDIVIDUALS>
</CONSOLIDATED_LIST>`;
const NDJSON = '{"id":"e1","kind":"start"}\n\n{"id":"e2","kind":"stop"}\n';
const FIXED = 'GB0001ACME LTD            120.50\nGB0002BRILL PLC            80.00\n';
const EVIL = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><x>&b;</x>';

const BODIES: Record<string, Buffer> = {
  '/ofsi.csv': Buffer.from(CSV),
  '/un.xml': Buffer.from(XML),
  '/events.ndjson.gz': gzipSync(Buffer.from(NDJSON)),
  '/fixed.txt': Buffer.from(FIXED),
  '/list.zip': zipOf({ 'readme.txt': 'not this one', 'export/consolidated.csv': CSV }),
  '/evil.xml': Buffer.from(EVIL),
};

let server: Server;
let base = '';
/** What the server was asked, with the validators sent (D312). */
const asked: { url: string; ifNoneMatch: string | string[] | undefined; ifModifiedSince: string | undefined }[] = [];
let csvVersion = 1;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;

before(async () => {
  server = createServer((req, res) => {
    const body = BODIES[req.url ?? ''];
    if (body === undefined) { res.writeHead(404).end(); return; }
    asked.push({ url: req.url ?? '', ifNoneMatch: req.headers['if-none-match'], ifModifiedSince: req.headers['if-modified-since'] });
    // D312: the CSV list keeps an ETag (its version), the XML list a Last-Modified, the rest nothing.
    if (req.url === '/ofsi.csv') {
      if (req.headers['if-none-match'] === `"v${csvVersion}"`) { res.writeHead(304).end(); return; }
      res.writeHead(200, { 'content-type': 'text/csv', etag: `"v${csvVersion}"` }).end(body);
      return;
    }
    if (req.url === '/un.xml') {
      if (req.headers['if-modified-since'] === 'Thu, 26 Nov 2026 09:00:00 GMT') { res.writeHead(304).end(); return; }
      res.writeHead(200, { 'content-type': 'application/xml', 'last-modified': 'Thu, 26 Nov 2026 09:00:00 GMT' }).end(body);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  server?.close();
});

const OBJECTS = [
  {
    name: 'designations', identifier: ['group'],
    fields: [{ name: 'group', type: 'string', path: 'Group ID' }, { name: 'name', type: 'string', path: 'Name 6' }, { name: 'dob', type: 'string', path: 'DOB' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/ofsi.csv' }, records: { jsonata: '$' }, format: 'csv', csv: { skipRows: 1 } },
  },
  {
    name: 'individuals', identifier: ['id'],
    fields: [{ name: 'id', type: 'string', path: 'DATAID' }, { name: 'family', type: 'string', path: 'SECOND_NAME' },
      { name: 'nationality', type: 'string', path: 'NATIONALITY.VALUE' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/un.xml' }, records: { jsonata: 'CONSOLIDATED_LIST.INDIVIDUALS.INDIVIDUAL' }, format: 'xml' },
  },
  {
    name: 'events', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'kind', type: 'string' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/events.ndjson.gz' }, records: { jsonata: '$' }, format: 'ndjson', archive: { kind: 'gzip' } },
  },
  {
    name: 'companies', identifier: ['number'],
    fields: [{ name: 'number', type: 'string' }, { name: 'name', type: 'string' }, { name: 'total', type: 'number' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/fixed.txt' }, records: { jsonata: '$' }, format: 'fixed_width',
      columns: [{ name: 'number', start: 1, width: 6 }, { name: 'name', start: 7, width: 20 }, { name: 'total', start: 27, width: 6 }] },
  },
  {
    name: 'zipped', identifier: ['group'], fields: [{ name: 'group', type: 'string', path: 'Group ID' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/list.zip' }, records: { jsonata: '$' }, format: 'csv', csv: { skipRows: 1 }, archive: { kind: 'zip', member: '*.csv' } },
  },
  {
    name: 'evil', identifier: ['x'], fields: [{ name: 'x', type: 'string', path: 'x' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/evil.xml' }, records: { jsonata: '$' }, format: 'xml' },
  },
];

async function connection(): Promise<string> {
  const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const connector = await gateway.call(createConnector, { body: { slug: `feeds-${uuidv7().slice(-12)}`, name: 'Published lists', provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'Published lists', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: base }, protocol: { kind: 'rest' }, params: [], auth: { strategy: 'none', fields: [] }, objects: OBJECTS,
  }) } }, keyed());
  const created = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Published lists', owningScopeId: cell.scopes['engineering']! } }, keyed());
  await gateway.call(changeConnectionStatus, { params: { connectionId: created.id }, body: { move: 'probe', version: created.version } }, cell.as(root));
  return created.id;
}

const read = (connectionId: string, object: string) =>
  cell.client('executor').call(readObject, { body: { connectionId, reason: 'probe', step: { object } as never } }, cell.as(root));

describe('files over HTTPS (D306)', () => {
  test('the manifest takes a file\'s format, its options only with it, and an archive', () => {
    const base = { kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' } };
    assert.equal(restSource.safeParse({ ...base, format: 'csv', csv: { delimiter: ';' } }).success, true);
    assert.equal(restSource.safeParse({ ...base, csv: { delimiter: ';' } }).success, false, 'csv options go with format csv');
    assert.equal(restSource.safeParse({ ...base, format: 'fixed_width' }).success, false, 'fixed width names its columns');
    assert.equal(restSource.safeParse({ ...base, archive: { kind: 'gzip', member: 'a.csv' } }).success, false, 'only a zip names a member');
  });

  test('decoding: CSV with no header names its columns; a zip with two files and no member is refused; an unreadable archive is refused', async () => {
    const plain = restSource.parse({ kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' }, format: 'csv', csv: { header: false } });
    assert.deepEqual(await decodeFeed(plain, Buffer.from('a,b\nc,\n')), [{ c1: 'a', c2: 'b' }, { c1: 'c', c2: null }]);
    const zipped = restSource.parse({ kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' }, format: 'csv', archive: { kind: 'zip' } });
    await assert.rejects(decodeFeed(zipped, zipOf({ 'a.csv': 'x\n1\n', 'b.csv': 'x\n2\n' })), (e: { details?: { reason?: string } }) => e.details?.reason === 'feed_zip_not_one_file');
    await assert.rejects(decodeFeed(zipped, Buffer.from('not a zip')), (e: { details?: { reason?: string } }) => e.details?.reason === 'feed_zip_unreadable');
    const latin = restSource.parse({ kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' }, format: 'csv', encoding: 'latin1' });
    assert.deepEqual(await decodeFeed(latin, Buffer.from([0x6e, 0x0a, 0x4a, 0x6f, 0x73, 0xe9, 0x0a])), [{ n: 'José' }], 'Latin-1 text');
  });

  test('EDI (D352): an X12 or EDIFACT file decoded as its interchange, for the records expression; one that does not hold together is refused', async () => {
    const x12 = restSource.parse({ kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: 'transactions.fields' }, format: 'x12' });
    const body = 'ISA*00*          *00*          *ZZ*BUYERCO        *ZZ*SUPPLIERCO     *261201*0930*U*00401*000000042*0*P*>~GS*PO*B*S*20261201*0930*42*X*004010~ST*850*0001~BEG*00*SA*PO-1001**20261201~SE*3*0001~GE*1*42~IEA*1*000000042~';
    const tree = await decodeFeed(x12, Buffer.from(body)) as { sender: { id: string }; transactions: { type: string; fields: Record<string, string> }[] };
    assert.deepEqual([tree.sender.id, tree.transactions[0]!.type, tree.transactions[0]!.fields['BEG03']], ['BUYERCO', '850', 'PO-1001']);
    await assert.rejects(decodeFeed(x12, Buffer.from(body.replace('SE*3', 'SE*4'))), (e: { details?: { reason?: string } }) => e.details?.reason === 'feed_edi_invalid');
    const edifact = restSource.parse({ kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' }, format: 'edifact' });
    await assert.rejects(decodeFeed(edifact, Buffer.from(body)), (e: { details?: { reason?: string } }) => e.details?.reason === 'feed_edi_standard');
  });

  test('read through the connection: CSV under a title line, XML with its entities, gzipped NDJSON, fixed width and a zip\'s member', async () => {
    const id = await connection();
    assert.deepEqual((await read(id, 'designations')).rows, [
      { group: '1001', name: 'PETROV, Ivan', dob: '01/02/1970' }, { group: '1002', name: 'ACME HOLDINGS', dob: null },
    ]);
    assert.deepEqual((await read(id, 'individuals')).rows, [
      { id: '6908', family: 'Petrov', nationality: 'Russian Federation' }, { id: '6909', family: 'Al-Tikriti & Sons', nationality: null },
    ]);
    assert.deepEqual((await read(id, 'events')).rows, [{ id: 'e1', kind: 'start' }, { id: 'e2', kind: 'stop' }]);
    assert.deepEqual((await read(id, 'companies')).rows, [{ number: 'GB0001', name: 'ACME LTD', total: 120.5 }, { number: 'GB0002', name: 'BRILL PLC', total: 80 }]);
    assert.deepEqual((await read(id, 'zipped')).rows, [{ group: '1001' }, { group: '1002' }], 'the CSV in the zip, not its readme');
  });

  test('an XML document type is refused before parsing: no entity is expanded', async () => {
    const id = await connection();
    await assert.rejects(read(id, 'evil'), (e: { code?: string; details?: Record<string, unknown> }) => JSON.stringify(e).includes('feed_xml_doctype'));
  });
});

describe('a published file read only if it changed (D312)', () => {
  const readIf = (connectionId: string, object: string, conditional: object) =>
    cell.client('change-stream').call(readObject, { body: { connectionId, reason: 'probe', step: { object } as never, conditional: conditional as never } }, cell.as(root));

  test('an ETag sent back: not modified, nothing downloaded or parsed; a new version read whole', async () => {
    const id = await connection();
    const first = await read(id, 'designations');
    assert.deepEqual([first.fetched?.etag, first.fetched?.unchanged, first.rows.length], ['"v1"', false, 2]);
    const again = await readIf(id, 'designations', { etag: first.fetched!.etag!, sha256: first.fetched!.sha256 });
    assert.deepEqual([again.rows, again.fetched?.unchanged, asked.at(-1)!.ifNoneMatch], [[], true, '"v1"']);
    csvVersion = 2;
    const changed = await readIf(id, 'designations', { etag: '"v1"', sha256: first.fetched!.sha256 });
    assert.deepEqual([changed.fetched?.etag, changed.fetched?.unchanged, changed.rows.length], ['"v2"', true, 0], 'a new version whose bytes are the same is unchanged too');
  });

  test('a Last-Modified sent back; a server with no validator is read, and the same bytes are not parsed', async () => {
    const id = await connection();
    const xml = await read(id, 'individuals');
    assert.equal(xml.fetched?.lastModified, 'Thu, 26 Nov 2026 09:00:00 GMT');
    const notModified = await readIf(id, 'individuals', { lastModified: xml.fetched!.lastModified! });
    assert.deepEqual([notModified.fetched?.unchanged, asked.at(-1)!.ifModifiedSince], [true, 'Thu, 26 Nov 2026 09:00:00 GMT']);
    const fixed = await read(id, 'companies');
    assert.deepEqual([fixed.fetched?.etag, fixed.fetched?.lastModified, fixed.fetched?.sha256.length], [null, null, 64]);
    const same = await readIf(id, 'companies', { sha256: fixed.fetched!.sha256 });
    assert.deepEqual([same.rows, same.fetched?.unchanged], [[], true]);
    const other = await readIf(id, 'companies', { sha256: '0'.repeat(64) });
    assert.deepEqual([other.rows.length, other.fetched?.unchanged], [2, false]);
  });

  test('a feed read with nothing to compare finds its validators, changed', async () => {
    const id = await connection();
    assert.equal((await read(id, 'events')).fetched?.unchanged, false, 'a gzipped feed is a file');
  });
});
