// Each person's own data (their own model, stage 5; docs/siloPersonalModel.doc.md): a spreadsheet a member adds becomes a
// kind of thing they alone see, kept in a Silo of theirs under a marking no administrator grants; replaced by a newer
// file; removed, seen by nobody.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getVocabulary } from '../../src/contracts/compile/compile.contract.ts';
import { listMyShares, readMemberModel } from '../../src/contracts/compile/personalModel.contract.ts';
import { importTableOf } from '../../src/contracts/import-loader/load.contract.ts';
import { applyMarking, grantClearance, listMarkings, listResourceMarkings } from '../../src/contracts/policy/governance.contract.ts';
import { listFiles } from '../../src/contracts/siloes/import.contract.ts';
import { setSiloesEnabled } from '../../src/contracts/siloes/siloes.contract.ts';
import {
  addMyFile, allowPersonalProvider, giveMySource, listMyOwnableConnections, listMySources, makeConnectionMine, removeMySource, replaceMyFile, shareMySource, unshareMySource,
} from '../../src/contracts/workspace/personalSource.contract.ts';
import { getDeclassification } from '../../src/contracts/policy/declassification.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { addScopeMember, createScope, createScopeType } from '../../src/contracts/policy/admin.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { doc } from './connect.helper.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createImportLoaderService } from '../../src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../src/routes/siloes-import/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createSiloStore } from '../../src/services/connect-runtime/siloStore.service.ts';
import { inTx } from '../db/harness.helper.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let bq: ReturnType<typeof createFakeBigQuery>;
let gateway: RecognitionCell['gateway'];
const store = createMemoryStore();
const sql = (text: string, values: unknown[] = []) => inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query(text, values));
const base64 = (text: string) => Buffer.from(text).toString('base64');
const until = async <T>(what: string, check: () => Promise<T | undefined>): Promise<T> => {
  for (let i = 0; i < 300; i++) {
    const found = await check();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};

before(async () => {
  bq = createFakeBigQuery();
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }], { siloStore: createSiloStore(bq, 'silo-test-proj') });
  const env = {
    BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
    SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
    SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
    OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
  };
  await r.cell.start(approvalsService, 'approvals', 'test_app');
  await r.cell.start(createImportLoaderService({ bigQuery: bq }), 'import-loader', 'test_app', env);
  const filesPort = await freePort();
  await r.cell.start(createSiloesCaptureService({ store }), 'siloes-capture', 'test_app', { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` });
  const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
  await r.cell.start(createSiloesImportService({ store }), 'siloes-import', 'test_app', { ...env, ...big });
  await r.cell.start(createFilesService({ store, mediaSyncs: false }), 'files', 'test_app', { ...env, ...big, HTTP_PORT: String(filesPort) });
  await r.cell.start(createWorkspaceService({ sweep: false }), 'workspace', 'test_app', big);
  gateway = r.cell.client('gateway');
  await gateway.call(setSiloesEnabled, { body: { enabled: true } }, r.cell.as(r.root));
  await sql('update iam.organisations set storage_enabled = true where id = $1', [r.cell.org]);
});

after(async () => {
  await r?.close();
});

describe('each person\'s own data (their own model, stage 5)', () => {
  let sourceId: string;
  let typeId: string;
  const vocabOf = async (who: RecognitionCell['root']) => (await gateway.call(getVocabulary, { query: {} }, r.cell.as(who))).objectTypes;
  const rows = () => bq.table(importTableOf('budget'))?.appended ?? [];

  test('a member adds a spreadsheet: a kind of thing they alone see, in their words, its rows kept in a Silo of theirs', async () => {
    const csv = 'item,amount,month\nTea,12.5,2026-11\nCoffee,30,2026-11\nPaper,8,2026-12\n';
    const added = await gateway.call(addMyFile, { body: { name: 'Budget line', filename: 'budget.csv', contentBase64: base64(csv) } }, r.keyed(r.viewer));
    assert.equal(added.status, 'ready', added.failure ?? '');
    assert.equal(added.objectTypeIds.length, 1);
    sourceId = added.id;
    typeId = added.objectTypeIds[0]!;
    const mine = (await vocabOf(r.viewer)).find((t) => t.id === typeId)!;
    assert.deepEqual([mine.displayName, mine.pluralName, mine.ownData], ['Budget line', 'Budget lines', 'Budget line']);
    assert.ok(mine.properties.some((p) => p.apiName === 'amount'), mine.properties.map((p) => p.apiName).join(', '));
    for (const who of [r.root, r.editor]) assert.ok(!(await vocabOf(who)).some((t) => t.id === typeId), 'nobody else sees it, a super admin included');
    assert.equal((await until('its rows', async () => (rows().length === 3 ? rows() : undefined))).length, 3);
    assert.deepEqual((await gateway.call(listMySources, {}, r.cell.as(r.viewer))).sources.map((x) => [x.name, x.filename, x.status]), [['Budget line', 'budget.csv', 'ready']]);
    await assert.rejects(gateway.call(addMyFile, { body: { name: 'budget line', filename: 'other.csv', contentBase64: base64('a\n1\n') } }, r.keyed(r.viewer)),
      { code: 'workspace.own_source_name_taken' });
    await assert.rejects(gateway.call(addMyFile, { body: { name: 'Notes', filename: 'notes.txt', contentBase64: base64('hello') } }, r.keyed(r.viewer)), { category: 'validation' });
  });

  test('nobody else uses it: no administrator lists, grants or moves its marking, nor opens its Silo; they see that it exists, never its rows', async () => {
    const { rows: [own] } = await sql('select marking_id, silo_id from workspace.personal_sources where id = $1', [sourceId]);
    assert.ok(!(await gateway.call(listMarkings, { query: {} }, r.cell.as(r.root))).markings.some((m) => m.id === own.marking_id), 'not listed with the organisation\'s');
    await assert.rejects(gateway.call(grantClearance, { body: { markingId: own.marking_id, holder: { kind: 'membership', id: r.root.membershipId } } }, r.cell.as(r.root)),
      { code: 'marking.own_marking' });
    await assert.rejects(gateway.call(applyMarking, { body: { markingId: own.marking_id, resource: { type: 'connection', id: r.crm } } }, r.cell.as(r.root)),
      { code: 'marking.own_marking' }, 'never on the organisation\'s');
    await assert.rejects(gateway.call(listFiles, { params: { siloId: own.silo_id } }, r.cell.as(r.root)), { code: 'import.not_permitted' });
    const read = await gateway.call(readMemberModel, { params: { membershipId: r.viewer.membershipId } }, r.cell.as(r.root));
    assert.deepEqual(read.sources.map((x) => [x.name, x.filename, x.status, x.sizeBytes > 0]), [['Budget line', 'budget.csv', 'ready', true]]);
    assert.ok(!JSON.stringify(read).includes('Coffee'), 'never its rows');
    // Another person can neither change nor remove it.
    await assert.rejects(gateway.call(replaceMyFile, { params: { sourceId }, body: { filename: 'budget.csv', contentBase64: base64('item\nx\n') } }, r.keyed(r.editor)),
      { code: 'workspace.own_source_unknown' });
    assert.deepEqual(await gateway.call(removeMySource, { params: { sourceId } }, r.cell.as(r.editor)), { removed: false, purgeId: null });
  });

  test('a newer file replaces its rows; removed, it is seen by nobody, its owner included', async () => {
    const csv = 'item,amount,month\nTea,12.5,2026-11\nCoffee,30,2026-11\nPaper,8,2026-12\nInk,4,2026-12\n';
    const replaced = await gateway.call(replaceMyFile, { params: { sourceId }, body: { filename: 'budget.csv', contentBase64: base64(csv) } }, r.keyed(r.viewer));
    assert.equal(replaced.status, 'ready', replaced.failure ?? '');
    assert.deepEqual(replaced.objectTypeIds, [typeId], 'the same kind of thing');
    await until('the newer rows', async () => (rows().length === 4 ? rows() : undefined));
    const { rows: [own] } = await sql('select silo_id from workspace.personal_sources where id = $1', [sourceId]);
    const removed = await gateway.call(removeMySource, { params: { sourceId } }, r.cell.as(r.viewer));
    assert.equal(removed.removed, true);
    assert.ok(removed.purgeId !== null, 'its Silo purged');
    assert.ok(!(await vocabOf(r.viewer)).some((t) => t.id === typeId), 'removed: its owner no longer sees it either');
    assert.deepEqual((await gateway.call(listMySources, {}, r.cell.as(r.viewer))).sources, []);
    // Deleted, as them, with no approval asked of anyone: its rows, its files; the Silo disabled; a receipt of counts.
    const purged = await until('the purge', async () => {
      const { rows: [p] } = await r.cell.migrate.query('select status, requested_by, approval_chain_id from siloes.purge_requests where id = $1', [removed.purgeId]);
      return p?.status === 'completed' || p?.status === 'failed' ? p : undefined;
    });
    assert.deepEqual([purged.status, purged.requested_by, purged.approval_chain_id], ['completed', r.viewer.membershipId, null]);
    const { rows: [silo] } = await r.cell.migrate.query('select status from siloes.siloes where id = $1', [own.silo_id]);
    assert.equal(silo.status, 'disabled');
    assert.equal(rows().length, 0, 'its rows are gone');
    const { rows: [receipt] } = await r.cell.migrate.query('select counts from siloes.purge_receipts where purge_request_id = $1', [removed.purgeId]);
    assert.ok(receipt.counts.files >= 1, JSON.stringify(receipt.counts));
    // Retired from the organisation's model: absent from main.
    const { rows: [retired] } = await r.cell.migrate.query(
      `select count(*)::int as n from platform.outbox where organisation_id = $1 and payload->>'event' = 'element_retired' and payload->'resource'->>'id' = $2`, [r.cell.org, typeId]);
    assert.equal(retired.n, 1);
    const { rows: events } = await r.cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' like 'personal_source_%' order by seq`, [r.cell.org]);
    assert.deepEqual(events.map((e) => e.event), ['personal_source_added', 'personal_source_replaced', 'personal_source_removed']);
  });

  test('a system of theirs, of a provider an administrator allows, made theirs alone while it feeds nothing of the organisation\'s', async () => {
    const root = r.root;
    // A connection root owns that feeds no kind of thing yet.
    // Its plan closed for the rest of this file: a cell without one connects anything (the plan's gates are tested apart).
    await r.cell.migrate.query('update billing.entitlements set effective_to = now() where organisation_id = $1 and effective_to is null', [r.cell.org]);
    const connector = await gateway.call(createConnector, { body: { slug: 'visits', name: 'Visits', provider: 'Example', sourceRoute: 'visual' } }, r.keyed(root));
    await gateway.call(createManifestVersion, {
      params: { connectorId: connector.id },
      body: {
        document: doc({
          schemaVersion: '1', identity: { name: 'visits', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: r.apiUrl },
          protocol: { kind: 'rest' }, auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
          objects: [{ name: 'visits', identifier: ['id'], source: { kind: 'rest', request: { method: 'GET', path: '/v1/events', query: {} }, records: { jsonata: 'results' } },
            fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'kind', type: 'string', nullable: true }] }],
        }),
      },
    }, r.keyed(root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'My visits', owningScopeId: r.cell.scopes['engineering']! } }, r.keyed(root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, r.cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await r.cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, r.cell.as(root));
    }
    const ownable = async () => (await gateway.call(listMyOwnableConnections, {}, r.cell.as(root))).connections;
    const visits = async () => (await ownable()).find((c) => c.connectionId === connection.id)!;
    assert.match((await visits()).why!, /have not allowed Visits/);
    assert.match((await ownable()).find((c) => c.connectionId === r.crm)!.why!, /not allowed|feeds your organisation/);
    await assert.rejects(gateway.call(allowPersonalProvider, { params: { slug: 'visits' }, body: { allowed: true } }, r.cell.as(r.viewer)), { category: 'forbidden' });
    await gateway.call(allowPersonalProvider, { params: { slug: 'visits' }, body: { allowed: true } }, r.cell.as(root));
    await gateway.call(allowPersonalProvider, { params: { slug: 'crm' }, body: { allowed: true } }, r.cell.as(root));
    assert.deepEqual([(await visits()).ownable, (await visits()).why], [true, null]);
    assert.match((await ownable()).find((c) => c.connectionId === r.crm)!.why!, /feeds your organisation's kinds of thing already/);
    await assert.rejects(gateway.call(makeConnectionMine, { body: { connectionId: r.crm, name: 'Mine' } }, r.keyed(root)), { code: 'workspace.own_connection_refused' });

    const made = await gateway.call(makeConnectionMine, { body: { connectionId: connection.id, name: 'Visit' } }, r.keyed(root));
    assert.equal(made.status, 'ready', made.failure ?? '');
    assert.deepEqual([made.kind, made.connectionId, made.objectTypeIds.length], ['connection', connection.id, 1]);
    const mine = (await vocabOf(root)).find((t) => t.id === made.objectTypeIds[0])!;
    assert.deepEqual([mine.displayName, mine.ownData], ['Visit', 'Visit']);
    assert.ok(!(await vocabOf(r.editor)).some((t) => t.id === made.objectTypeIds[0]), 'another super admin does not see it');
    assert.equal((await visits()).why, 'It is yours alone already.');
    assert.deepEqual(await gateway.call(removeMySource, { params: { sourceId: made.id } }, r.cell.as(root)), { removed: true, purgeId: null });
    assert.ok(!(await vocabOf(root)).some((t) => t.id === made.objectTypeIds[0]));
    // Revoked, its sign-in erased, as its owner revokes any connection of theirs.
    const { rows: [c] } = await r.cell.migrate.query('select status from connect.connections where id = $1', [connection.id]);
    assert.equal(c.status, 'revoked');
  });

  test('shared with a colleague, they read it as it is; unshared, they no longer do (stage 6)', async () => {
    const csv = 'shop,spent\nCorner,4\nMarket,9\n';
    const added = await gateway.call(addMyFile, { body: { name: 'Shop visit', filename: 'shops.csv', contentBase64: base64(csv) } }, r.keyed(r.viewer));
    assert.equal(added.status, 'ready', added.failure ?? '');
    const typeId = added.objectTypeIds[0]!;
    // A colleague in the part of the organisation it belongs to (an owner grants within it, as any owner does).
    const sam = await r.cell.member('sam@acme.example', 'Member');
    const { rows: [owning] } = await r.cell.migrate.query(
      'select c.owning_scope_id as id from connect.connections c join workspace.personal_sources p on p.connection_id = c.id where p.id = $1', [added.id]);
    await r.cell.migrate.query('insert into iam.scope_memberships (id, organisation_id, membership_id, scope_id, added_by) values ($1, $2, $3, $4, $5)',
      [crypto.randomUUID(), r.cell.org, sam.membershipId, owning.id, r.root.membershipId]);
    assert.ok(!(await vocabOf(sam)).some((t) => t.id === typeId));
    const shared = await gateway.call(shareMySource, { params: { sourceId: added.id }, body: { to: { kind: 'membership', membershipId: sam.membershipId } } }, r.cell.as(r.viewer));
    assert.equal(shared.shared, true);
    const theirs = (await vocabOf(sam)).find((t) => t.id === typeId);
    assert.ok(theirs !== undefined, 'the colleague reads it now');
    assert.equal(theirs.ownData, undefined, 'theirs to read, never theirs');
    assert.ok(!(await vocabOf(r.root)).some((t) => t.id === typeId), 'nobody else');
    const withMe = (await gateway.call(listMyShares, {}, r.cell.as(sam))).withMe.find((x) => x.elementId === added.id)!;
    assert.deepEqual([withMe.elementKind, withMe.name, withMe.from, withMe.usable], ['source', 'Shop visit', r.viewer.membershipId, true]);
    await assert.rejects(gateway.call(shareMySource, { params: { sourceId: added.id }, body: { to: { kind: 'membership', membershipId: r.root.membershipId } } }, r.cell.as(sam)),
      { code: 'workspace.own_source_unknown' }, 'only its owner shares it');
    await assert.rejects(gateway.call(shareMySource, { params: { sourceId: added.id }, body: { to: { kind: 'membership', membershipId: r.editor.membershipId } } }, r.cell.as(r.viewer)),
      { code: 'marking.own_share_outside' }, 'someone in no part of the organisation it belongs to');
    assert.deepEqual(await gateway.call(unshareMySource, { params: { sourceId: added.id, shareId: shared.shareId } }, r.cell.as(r.viewer)), { ended: true });
    assert.ok(!(await vocabOf(sam)).some((t) => t.id === typeId), 'unshared: no longer read');

    // A team within it holds its marking as one: whoever is in the team, or joins it, reads it; nobody else does.
    const kind = (await gateway.call(createScopeType, { body: { name: 'Team' } }, r.cell.as(r.root))).id;
    const floor = (await gateway.call(createScope, { body: { name: 'Shop floor', scopeTypeId: kind, parentScopeId: owning.id } }, r.cell.as(r.root))).id;
    const kim = await r.cell.member('kim@acme.example', 'Member');
    await gateway.call(addScopeMember, { body: { membershipId: kim.membershipId, scopeId: floor } }, r.cell.as(r.root));
    const toFloor = { to: { kind: 'scope' as const, scopeId: floor } };
    await assert.rejects(gateway.call(shareMySource, { params: { sourceId: added.id }, body: toFloor }, r.cell.as(r.viewer)),
      { code: 'workspace.own_share_forbidden_by_policy' }, 'people alone, until an administrator opens the policy');
    await sql('update iam.organisations set view_sharing_policy = $2 where id = $1', [r.cell.org, 'open']);
    const team = await gateway.call(shareMySource, { params: { sourceId: added.id }, body: toFloor }, r.cell.as(r.viewer));
    assert.equal(team.shared, true);
    assert.ok((await vocabOf(kim)).some((t) => t.id === typeId), 'in the team: reads it');
    assert.deepEqual((await gateway.call(listMyShares, {}, r.cell.as(kim))).withMe.find((x) => x.elementId === added.id)!.via, toFloor.to);
    assert.ok(!(await vocabOf(sam)).some((t) => t.id === typeId), 'not in the team');
    const lou = await r.cell.member('lou@acme.example', 'Member');
    await gateway.call(addScopeMember, { body: { membershipId: lou.membershipId, scopeId: floor } }, r.cell.as(r.root));
    assert.ok((await vocabOf(lou)).some((t) => t.id === typeId), 'joining the team later reads it too');
    const { rows: [held] } = await r.cell.migrate.query('select count(*)::int as n from gov.clearances where scope_id = $1 and revoked_at is null', [floor]);
    assert.equal(held.n, 1, 'one clearance, held by the team');
    assert.deepEqual(await gateway.call(unshareMySource, { params: { sourceId: added.id, shareId: team.shareId } }, r.cell.as(r.viewer)), { ended: true });
    for (const who of [kim, lou]) assert.ok(!(await vocabOf(who)).some((t) => t.id === typeId), 'stopped: the team no longer reads it');
    // Nobody but a person's own marking is held by a team.
    const { rows: [orgMarking] } = await r.cell.migrate.query(
      'insert into gov.markings (id, organisation_id, name, kind, created_by) values (gen_random_uuid(), $1, $2, $3, $4) returning id', [r.cell.org, 'Board only', 'compartment', r.root.membershipId]);
    await assert.rejects(r.cell.migrate.query(
      `insert into gov.clearances (id, organisation_id, scope_id, marking_id, marking_kind, granted_by) values (gen_random_uuid(), $1, $2, $3, 'compartment', $4)`,
      [r.cell.org, floor, orgMarking.id, r.root.membershipId]), /a team holds only a person's own marking/);
    await sql('update iam.organisations set view_sharing_policy = $2 where id = $1', [r.cell.org, 'explicit_only']);
  });

  test('given to the organisation: their marking declassified with the approval of someone they shared it with, never theirs; their Silo the organisation\'s', async () => {
    const added = await gateway.call(addMyFile, { body: { name: 'Stock count', filename: 'stock.csv', contentBase64: base64('bin,count\nA1,4\nB2,9\n') } }, r.keyed(r.viewer));
    assert.equal(added.status, 'ready', added.failure ?? '');
    const typeId = added.objectTypeIds[0]!;
    await assert.rejects(gateway.call(giveMySource, { params: { sourceId: added.id }, body: {} }, r.cell.as(r.viewer)), { code: 'declassification.own_unshared' },
      'nobody else holds it, so nobody could approve it');
    const tess = await r.cell.member('tess@acme.example', 'Member');
    const { rows: [owning] } = await r.cell.migrate.query(
      'select c.owning_scope_id as id from connect.connections c join workspace.personal_sources p on p.connection_id = c.id where p.id = $1', [added.id]);
    await r.cell.migrate.query('insert into iam.scope_memberships (id, organisation_id, membership_id, scope_id, added_by) values ($1, $2, $3, $4, $5)',
      [crypto.randomUUID(), r.cell.org, tess.membershipId, owning.id, r.root.membershipId]);
    await gateway.call(shareMySource, { params: { sourceId: added.id }, body: { to: { kind: 'membership', membershipId: tess.membershipId } } }, r.cell.as(r.viewer));
    const asked = await gateway.call(giveMySource, { params: { sourceId: added.id }, body: { reason: 'Everyone counts stock from it now' } }, r.cell.as(r.viewer));
    assert.deepEqual([asked.status, asked.giving], ['ready', 'waiting']);
    await assert.rejects(gateway.call(giveMySource, { params: { sourceId: added.id }, body: {} }, r.cell.as(r.viewer)), { code: 'workspace.own_gift_waiting' });
    assert.ok((await vocabOf(r.viewer)).find((t) => t.id === typeId)!.ownData !== undefined, 'theirs alone while it is decided');
    const { rows: [row] } = await sql('select give_declassification_id as id from workspace.personal_sources where id = $1', [added.id]);
    const view = await gateway.call(getDeclassification, { params: { declassificationId: row.id } }, r.cell.as(tess));
    assert.deepEqual([view.resource.type, view.applyDownstream, view.justification], ['silo', true, 'Everyone counts stock from it now']);
    const decide = (who: RecognitionCell['root']) => gateway.call(decideApproval, {
      params: { chainId: view.approvalChainId }, body: { decision: 'approved', diffHash: view.diffHash },
    }, r.cell.as(who));
    await assert.rejects(decide(r.viewer), (e: { category?: string }) => e.category === 'forbidden', 'never by its owner');
    assert.equal((await decide(tess)).status, 'approved');
    // The organisation's now: listed as given, their Silo released, read as an ordinary kind of thing.
    const given = (await gateway.call(listMySources, {}, r.cell.as(r.viewer))).sources.find((x) => x.id === added.id)!;
    assert.deepEqual([given.status, given.giving], ['given', null]);
    const { rows: [silo] } = await r.cell.migrate.query(
      'select s.owner_membership_id as owner, s.id from siloes.siloes s join workspace.personal_sources p on p.silo_id = s.id where p.id = $1', [added.id]);
    assert.equal(silo.owner, null);
    assert.deepEqual((await gateway.call(listResourceMarkings, { query: { type: 'silo', id: silo.id } }, r.cell.as(r.root))).markingIds, []);
    const now = (await vocabOf(r.viewer)).find((t) => t.id === typeId);
    assert.ok(now !== undefined && now.ownData === undefined, 'no longer theirs alone');
    assert.deepEqual(await gateway.call(removeMySource, { params: { sourceId: added.id } }, r.cell.as(r.viewer)), { removed: false, purgeId: null }, 'not theirs to remove');
    await assert.rejects(r.cell.migrate.query('update siloes.siloes set owner_membership_id = $2 where id = $1', [silo.id, r.viewer.membershipId]),
      /only ever cleared/, 'never made someone\'s again');
    const { rows: events } = await r.cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' in ('personal_source_give_requested', 'personal_source_given', 'silo_released') order by seq`, [r.cell.org]);
    assert.deepEqual(events.map((e) => e.event), ['personal_source_give_requested', 'silo_released', 'personal_source_given']);
  });

  test('a document is read by Silo\'s AI only where they say it may, in the background as them, and becomes a kind of thing they alone see', async () => {
    const text = 'Invoice number: INV-7\nSupplier: Acme Ltd\nTotal: 120.50\n';
    await assert.rejects(gateway.call(addMyFile, { body: { name: 'Supplier invoice', filename: 'invoice.txt', contentBase64: base64(text) } }, r.keyed(r.viewer)),
      { code: 'workspace.own_document_consent' }, 'never sent to a model unless they say so');
    const row = { object: 'Invoice', fields: { invoice_number: { value: 'INV-7' }, supplier: { value: 'Acme Ltd' }, total: { value: '120.50' } } };
    const asked = r.modelRequests.length;
    // Its fields proposed, probed on it, then the file read with them.
    r.modelReplies.push({ objects: [{ name: 'Invoice', identifier: 'invoice_number', fields: [
      { name: 'invoice_number', type: 'string', label: 'Invoice number' }, { name: 'supplier', type: 'string', label: 'Supplier' }, { name: 'total', type: 'decimal', label: 'Total' },
    ] }] }, { rows: [row] }, { rows: [row] });
    const added = await gateway.call(addMyFile, { body: { name: 'Supplier invoice', filename: 'invoice.txt', contentBase64: base64(text), readWithModel: true } }, r.keyed(r.viewer));
    assert.deepEqual([added.status, added.readByModel], ['reading', true], 'read after the request returns');
    const ready = await until('read by Silo\'s AI', async () => {
      const found = (await gateway.call(listMySources, {}, r.cell.as(r.viewer))).sources.find((x) => x.id === added.id);
      return found?.status === 'reading' ? undefined : found;
    });
    assert.equal(ready.status, 'ready', ready.failure ?? '');
    assert.ok(r.modelRequests.length - asked >= 2, 'Silo\'s AI read it');
    const typeId = ready.objectTypeIds[0]!;
    const mine = (await vocabOf(r.viewer)).find((t) => t.id === typeId)!;
    assert.deepEqual([mine.displayName, mine.ownData], ['Supplier invoice', 'Supplier invoice']);
    assert.ok(mine.properties.some((p) => p.apiName === 'total'), mine.properties.map((p) => p.apiName).join(', '));
    for (const who of [r.root, r.editor]) assert.ok(!(await vocabOf(who)).some((t) => t.id === typeId), 'nobody else sees it');
    // Their own Silo's carve-out, acknowledged by them.
    const { rows: [silo] } = await r.cell.migrate.query(
      'select s.carveout_acknowledged_by as by from siloes.siloes s join workspace.personal_sources p on p.silo_id = s.id where p.id = $1', [added.id]);
    assert.equal(silo.by, r.viewer.membershipId);
    await until('its row', async () => ((bq.table(importTableOf('Invoice'))?.appended.length ?? 0) >= 1 ? true : undefined));
    // A newer version of a document is a document.
    const refused = await gateway.call(replaceMyFile, { params: { sourceId: added.id }, body: { filename: 'invoice.csv', contentBase64: base64('a,b\n1,2\n') } }, r.keyed(r.viewer));
    assert.match(refused.failure ?? '', /a newer version of a document is a document/);
    assert.equal((await gateway.call(removeMySource, { params: { sourceId: added.id } }, r.cell.as(r.viewer))).removed, true);
  });
});
