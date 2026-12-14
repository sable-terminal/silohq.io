// D326, ENG-592: a Silo's files kept on a file share through the built Silo Agent. The agent is the
// real binary; the share is a folder on its host, written to only beneath the folder its owner lets
// files be written to. Each write is a set of statements on the grant actions signs for exactly them
// (the Silo's own store and folder), carried out by the agent only in the Silo's own folder: a file
// replaced whole, a large one in parts then put in place, one removed; reads and listings through
// the agent as the connection's own.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { checkSiloFiles, runSiloFiles, type SiloFileAnswer, type SiloFileOperation } from '../../src/contracts/connect-runtime/siloFiles.contract.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { hasGo, startAgentSource, type AgentSource } from './agentSource.helper.ts';
import { doc } from './connect.helper.ts';

let source: AgentSource;
let base: string;
let share: string;
const tail = (id: string) => id.replaceAll('-', '').slice(-12);

const manifestFor = (root: string) => doc({
  schemaVersion: '1', identity: { name: 'Plant share', provider: 'Example', version: '1.0.0' },
  transport: { viaAgent: true, baseUrl: pathToFileURL(root).href }, protocol: { kind: 'file_share' },
  auth: { strategy: 'none', fields: [] },
  objects: [{ name: 'inbox', identifier: ['id'], fields: [{ name: 'id', type: 'string' }], source: { kind: 'file_share', directory: 'inbox', pattern: '*.csv', format: 'csv' } }],
});

describe('a Silo\'s files kept on a file share through the Silo Agent (D326)', { skip: !hasGo }, () => {
  const sql = (text: string, values: unknown[] = []) => inTx(source.cell.app, { orgId: source.cell.org }, () => source.cell.app.query(text, values));
  const keptSilo = async (folder: string): Promise<string> => {
    const siloId = uuidv7();
    await sql(`insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by,
                                          files_connection_id, files_folder, store_acknowledged_by, store_acknowledged_at)
               values ($1, $2, 'import', $3, 'Kept files', 30, 'europe-west2', 'provisioning', 'imp_x', $4, $5, $6, $4, now())`,
    [siloId, source.cell.org, `Kept ${siloId}`, source.root.membershipId, source.cellHeld, folder]);
    return siloId;
  };
  const op = (siloId: string, operation: SiloFileOperation): Promise<SiloFileAnswer> =>
    source.cell.client('siloes-capture').call(runSiloFiles, { params: { siloId }, body: { operation } }, { ...source.cell.as(source.root), maxResponseBytes: 80 * 1024 * 1024 });

  before(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'silo-kept-share-'));
    share = path.join(base, 'share');
    await mkdir(path.join(share, 'inbox'), { recursive: true });
    await mkdir(path.join(share, 'kept'), { recursive: true });
    await mkdir(path.join(share, 'elsewhere'), { recursive: true });
    const bodies = { HTTP_MAX_BODY_BYTES: String(64 * 1024 * 1024) };
    source = await startAgentSource({
      dialect: 'files', manifest: manifestFor(share), custodies: ['cell'],
      // The owner lets files be written beneath kept/ only.
      agentConfig: { fileRoots: [share], fileWriteRoots: [path.join(share, 'kept')] },
      // actions before connect-runtime, which asks it for each write's grant.
      early: [{ definition: createActionsService({ sweep: false }), name: 'actions' }],
      serviceEnv: bodies,
    });
    await sql('update connect.connections set writes_enabled = true where id = $1', [source.cellHeld]);
  });

  after(async () => {
    await source?.close();
    if (base) await rm(base, { recursive: true, force: true });
  });

  test('the check puts, reads back, lists and removes a scratch file in a Silo\'s own folder on the share', async () => {
    const checked = await source.cell.client('siloes-import').call(checkSiloFiles, { body: { connectionId: source.cellHeld, folder: 'kept' } }, source.cell.as(source.root));
    assert.equal(checked.ok, true, JSON.stringify(checked.steps));
    assert.equal(checked.store, 'file_share');
    assert.deepEqual(await readdir(path.join(share, 'kept', 'silo_check')), [], 'nothing left behind');
  });

  test('a file replaced whole, read whole and in part, listed and removed; a large one in parts', async () => {
    const siloId = await keptSilo('kept');
    const folder = path.join(share, 'kept', `silo_${tail(siloId)}`);
    const small = randomBytes(40_000);
    assert.deepEqual(await op(siloId, { op: 'put', path: 'files/a', contentType: 'application/octet-stream', contentBase64: small.toString('base64') }), { op: 'put', bytes: small.length });
    assert.ok((await readFile(path.join(folder, 'files~a'))).equals(small), 'on the share, in the Silo\'s folder');
    const whole = await op(siloId, { op: 'get', path: 'files/a' });
    assert.ok(whole.op === 'get' && Buffer.from(whole.contentBase64, 'base64').equals(small));
    const part = await op(siloId, { op: 'get_range', path: 'files/a', start: 1_000, end: 1_999 });
    assert.ok(part.op === 'get_range' && Buffer.from(part.contentBase64, 'base64').equals(small.subarray(1_000, 2_000)), 'a range, read by the agent');
    assert.deepEqual(await op(siloId, { op: 'head', path: 'files/a' }), { op: 'head', bytes: small.length });
    const listed = await op(siloId, { op: 'list', prefix: 'files', limit: 10 });
    assert.deepEqual(listed, { op: 'list', paths: ['files/a'] });
    // Written over, whatever it held.
    const again = randomBytes(1_234);
    await op(siloId, { op: 'put', path: 'files/a', contentType: 'application/octet-stream', contentBase64: again.toString('base64') });
    assert.ok((await readFile(path.join(folder, 'files~a'))).equals(again));

    // Larger than one statement carries: in parts of 2 MiB, each on its own grant, then put in place.
    const large = randomBytes(5 * 1024 * 1024 + 17);
    await op(siloId, { op: 'put', path: 'files/large', contentType: 'application/octet-stream', contentBase64: large.toString('base64') });
    assert.ok((await readFile(path.join(folder, 'files~large'))).equals(large), 'the parts make the file');
    assert.ok(!(await readdir(folder)).some((n) => n.endsWith('.silo-part')), 'nothing half written is left');
    const read = await op(siloId, { op: 'get', path: 'files/large' });
    assert.ok(read.op === 'get' && Buffer.from(read.contentBase64, 'base64').equals(large), 'read back whole, in the agent\'s chunks');

    assert.deepEqual(await op(siloId, { op: 'delete', path: 'files/a' }), { op: 'delete', removed: true });
    assert.deepEqual(await op(siloId, { op: 'head', path: 'files/a' }), { op: 'head', bytes: null });
  });

  test('a Silo whose folder lies outside what the owner lets the agent write is refused, and nothing is made', async () => {
    const siloId = await keptSilo('elsewhere');
    await assert.rejects(op(siloId, { op: 'put', path: 'files/x', contentType: 'text/plain', contentBase64: Buffer.from('x').toString('base64') }));
    assert.deepEqual(await readdir(path.join(share, 'elsewhere')), []);
  });
});
