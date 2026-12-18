// C.H.A.O.S stage 7 (ENG-643; v1.2 items 3 and 5): discover from everything, on synthetic systems.
//
// - A signed vendor schema pack, authored and reviewed by two people in Fleet, carried to the cell and verified by its
//   catalogue: where a connection holds its tables, its links are candidates, their meaning documented. A set changed
//   after signing writes nothing.
// - Joins already written down: a report's SQL joining two systems as a person would, and a deliberately wrong report.
//   The first adds its evidence to the link discovery found; the second seeds a link the values then reject. A data
//   dictionary documents a role-named link's meaning, so it is used once its values hold.
// - The fingerprint index holds every keyable field of every connection, as fingerprints and counts only.
// - The scorer learns from independent outcomes (the engine's verdicts, a person's decision), one per link.

import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadConfig } from '../../src/config/index.config.ts';
import { installSchemaPacks } from '../../src/contracts/catalogue/catalogue.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import type { AnyContract } from '../../src/contracts/endpoint.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { decideRelationship, listRelationships, recordWrittenJoins, standRoutes, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { createLogger } from '../../src/infra/logger.infra.ts';
import { openDatabases, type Databases } from '../../src/infra/postgres.infra.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { service as catalogueService } from '../../src/routes/catalogue/index.route.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { createCellReports } from '../../src/services/fleet-control/cellReports.service.ts';
import { createSignalStore } from '../../src/services/fleet-control/cellSignals.service.ts';
import { openFleetControl } from '../../src/services/fleet-control/control.service.ts';
import type { Fleet } from '../../src/services/fleet-control/fleet.service.ts';
import { createHarness, inTx, uuidv7, type Harness } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const quiet = createLogger({ service: 'fleet-control', cell: 'test', release: 'test', level: 'error', write: () => undefined });
const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }).toString();
const hosts = { app: 'uk-lon-1.silohq.io', oauthCallbackUrl: 'https://uk-lon-1.silohq.io/oauth', hooks: 'hooks.uk-lon-1.silohq.io', agent: 'agent.uk-lon-1.silohq.io' };
const releaseKeys = generateKeyPairSync('ed25519');
const dir = mkdtempSync(path.join(tmpdir(), 'silo-packs-'));
const [author, reviewer] = [uuidv7(), uuidv7()];
const pad = (n: number, w: number) => String(n).padStart(w, '0');

// An ERP (an invented product of an invented vendor) and a CRM.
const VEND = Array.from({ length: 40 }, (_, i) => ({ vend_no: `V${pad(i + 1, 4)}`, name: `Vendor ${i + 1}` }));
const EQUIP = Array.from({ length: 200 }, (_, i) => ({ eq_no: `EQ${pad(i + 1, 5)}`, mfr_no: VEND[i % 40]!.vend_no }));
const ACCOUNTS = Array.from({ length: 50 }, (_, i) => ({ account_code: `AC-${pad(i + 1, 3)}`, name: `Account ${i + 1}` }));
const CONTACTS = Array.from({ length: 300 }, (_, i) => ({ contact_id: `CN${pad(i + 1, 5)}`, employer: ACCOUNTS[i % 50]!.account_code }));
// A visit's site reference: an account code in 85 of 100 visits' distinct values, a site code otherwise. Wrong.
const VISITS = Array.from({ length: 400 }, (_, i) => ({ visit_id: `VS${pad(i + 1, 5)}`, site_ref: i % 100 < 85 ? ACCOUNTS[i % 50]!.account_code : `AC-${pad(900 + (i % 100), 3)}` }));

let api: Server;
let global: { h: Harness; databases: Databases; fleet: Fleet };
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const systems: Record<string, string> = {};
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });

async function connect(slug: string, objects: unknown[]): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return connection.id;
}

const patterns = async (): Promise<PatternView[]> => (await gateway.call(listRelationships, { query: { limit: 200 } }, cell.as(root))).patterns;
const patternOf = async (holderField: string, targetObject: string) => (await patterns()).find((p) => p.holder.field === holderField && p.target.object === targetObject);
/** Tests a found link now, as a question would, and says where it stands. */
const stand = async (p: PatternView) => (await cell.client('executor').call(standRoutes, {
  body: {
    validate: true, routes: [{
      linkTypeId: p.linkTypeId ?? p.id, routeId: p.routeId ?? p.id, origin: 'inferred', cardinality: p.expectedCardinality,
      holder: { ...p.holder, connectorVersion: '1.0.0' }, target: { ...p.target, connectorVersion: '1.0.0' }, ...(p.routeId === null ? { found: true as const } : {}),
    }],
  },
}, cell.as(root))).routes[0]!;

/** The cell's Fleet agent: the set from the global fleet-control, the install through the cell's catalogue. */
function agent() {
  const catalogue = cell.client('fleet-control');
  const client: ServiceClient = {
    async call<C extends AnyContract>(contract: C, input: unknown) {
      if (contract.id === 'fleet-control.getSchemaPackSet') return global.fleet.packSet() as never;
      return catalogue.call(contract, input as never) as never;
    },
    close() {},
  };
  return createCellReports({ services: client, logger: quiet, signals: createSignalStore(), cell: { id: 'uk-lon-1', kind: 'commercial', residency: 'uk', hosts }, status: 'active' });
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/erp/vend': VEND, '/erp/equip': EQUIP, '/crm/accounts': ACCOUNTS, '/crm/contacts': CONTACTS, '/crm/visits': VISITS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const h = await createHarness();
  const config = loadConfig({
    SILO_ENV: 'test', SILO_SERVICE: 'fleet-control', SILO_CELL_ID: 'global-uk', SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk',
    SILO_HOSTING: 'gke', SILO_BUILD_TARGET: 'commercial', HTTP_HOST: '127.0.0.1', HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0',
    PG_DIRECTORY_URL: h.url('test_fleet', 'directory'), FLEET_ARTEFACT_DIR: path.join(dir, 'artefacts'), FLEET_SIGNING_KEY: pem(releaseKeys.privateKey),
  });
  const databases = openDatabases(config.postgres, 'fleet-control', ['directory']);
  global = { h, databases, fleet: (await openFleetControl(config, databases, quiet)).fleet };
  writeFileSync(path.join(dir, 'release.pub'), releaseKeys.publicKey.export({ type: 'spki', format: 'pem' }));
  cell = await createConnectCell();
  await cell.start(catalogueService, 'catalogue', 'test_app', {
    CATALOGUE_DATABASE_URL: cell.h.url('test_migrate'), CATALOGUE_RELEASE_PUBLIC_KEY_FILE: path.join(dir, 'release.pub'),
  });
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await global?.databases.close(1_000);
  await global?.h.close();
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe('signed vendor schema packs (stage 7)', () => {
  test('authored and reviewed by two people, signed, carried and verified; a draft never leaves Fleet; a changed set writes nothing', async () => {
    const pack = await global.fleet.authorPack({
      operatorId: author, vendor: 'Example Systems', product: 'Example ERP', source: 'Example ERP table reference (public documentation)',
      links: [
        { from: { object: 'EQUIP', field: 'MFR_NO' }, to: { object: 'VEND', field: 'VEND_NO' }, meaning: 'the vendor that made the equipment' },
        { from: { object: 'PO_HDR', field: 'VEND_NO' }, to: { object: 'VEND', field: 'VEND_NO' }, meaning: 'the vendor the order was placed with' },
      ],
    });
    await assert.rejects(global.fleet.reviewPack(pack.id, author), { code: 'fleet.two_person' });
    assert.deepEqual((await global.fleet.packSet()).set.packs, [], 'a draft stays in Fleet');
    await global.fleet.reviewPack(pack.id, reviewer);
    const signed = await global.fleet.packSet();
    const tampered = { ...signed.set, packs: signed.set.packs.map((p) => ({ ...p, links: [...p.links, { from: { object: 'EQUIP', field: 'EQ_NO' }, to: { object: 'VEND', field: 'NAME' }, meaning: 'forged' }] })) };
    await assert.rejects(cell.client('fleet-control').call(installSchemaPacks, { body: { set: tampered, signatures: signed.signatures } }), { code: 'fleet.signature_invalid' });
    assert.deepEqual(await agent().carryPacks(uuidv7()), { installed: 1, withdrawn: 0 });
    const installed = (await cell.migrate.query('select vendor, product, status, reviewed_by from ontology.schema_packs')).rows;
    assert.deepEqual(installed.map((r) => [r.vendor, r.product, r.status, r.reviewed_by]), [['Example Systems', 'Example ERP', 'reviewed', reviewer]]);
  });

  test('where a connection holds a pack\'s tables, its link is a candidate whose meaning is documented: a role-named link used once its values hold', async () => {
    systems['erp'] = await connect('erp', [
      // The vendor's documentation writes its tables in capitals; the pack matches them whatever their case.
      { name: 'vend', identifier: ['vend_no'], source: rest('/vend'), fields: [field('vend_no'), field('name')] },
      { name: 'equip', identifier: ['eq_no'], source: rest('/equip'), fields: [field('eq_no'), field('mfr_no')] },
    ]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: systems['erp']! } }, keyed(root))).outcome, 'applied');
    const mfr = (await patternOf('mfr_no', 'vend'))!;
    assert.ok(mfr !== undefined, 'on the map');
    assert.deepEqual([mfr.meaning.authority, mfr.meaning.established], ['documented', true], 'the pack documents what MFR_NO is');
    assert.match(mfr.meaning.documented ?? '', /the vendor that made the equipment \(the Example Systems Example ERP schema pack\)/);
    assert.equal((await patterns()).some((p) => p.holder.object.toLowerCase() === 'po_hdr'), false, 'a pack link whose tables no system holds proposes nothing');
    const stood = await stand(mfr);
    assert.equal(stood.usable, true, 'its values hold and its meaning is documented: used');
  });
});

describe('joins already written down (stage 7)', () => {
  test('a report\'s join adds its evidence; a deliberately wrong report seeds a link the values reject; a dictionary documents a meaning', async () => {
    systems['crm'] = await connect('crm', [
      { name: 'accounts', identifier: ['account_code'], source: rest('/accounts'), fields: [field('account_code'), field('name')] },
      { name: 'contacts', identifier: ['contact_id'], source: rest('/contacts'), fields: [field('contact_id'), field('employer')] },
      { name: 'visits', identifier: ['visit_id'], source: rest('/visits'), fields: [field('visit_id'), field('site_ref')] },
    ]);
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: systems['crm']! } }, keyed(root))).outcome, 'applied');
    assert.equal(await patternOf('site_ref', 'accounts'), undefined, 'discovery did not find the visits\' site references (85% are account codes)');
    const employer = (await patternOf('employer', 'accounts'))!;
    assert.equal(employer.meaning.established, false, 'a contact\'s employer is named for a role: nothing yet says it is an account');

    const right = await gateway.call(recordWrittenJoins, { body: {
      kind: 'report', name: 'Contacts by account',
      statements: [`SELECT a.name, count(*) FROM contacts c JOIN accounts a ON a.account_code = c.employer WHERE a.name <> 'Closed' GROUP BY a.name`],
    } }, keyed(root));
    assert.deepEqual([right.joins, right.seen, right.entered, right.unresolved], [1, 1, 0, 0], 'the join discovery found, now also written in a report');
    const wrong = await gateway.call(recordWrittenJoins, { body: {
      kind: 'report', name: 'Visits by site', statements: ['select * from visits v join accounts a on a.account_code = v.site_ref; select * from nowhere n join accounts a on a.account_code = n.x'],
    } }, keyed(root));
    assert.deepEqual([wrong.joins, wrong.entered, wrong.unresolved], [2, 1, 1], 'one seeded; one names a table no system holds');
    const seeded = (await patternOf('site_ref', 'accounts'))!;
    assert.deepEqual([seeded.origin, seeded.state], ['written', 'inferred'], 'a candidate, never fact on the word of a report');
    const tested = await stand(seeded);
    assert.deepEqual([tested.usable, tested.state], [false, 'rejected'], 'the values reject it');

    const dictionary = await gateway.call(recordWrittenJoins, { body: {
      kind: 'dictionary', name: 'CRM data dictionary', dictionary: [{ object: 'contacts', field: 'employer', description: 'The account the contact works for' }],
    } }, keyed(root));
    assert.equal(dictionary.documented, 1);
    const documented = (await patternOf('employer', 'accounts'))!;
    assert.deepEqual([documented.meaning.authority, documented.meaning.documented], ['documented', 'The account the contact works for']);
    assert.equal((await stand(documented)).usable, true, 'its values hold and the dictionary says what it is: used');
    // Structure only: no SQL text was kept anywhere on the map.
    const kept = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(`select count(*)::int as n from ontology.relationship_evidence where statement ilike '%closed%' or scope::text ilike '%closed%'`));
    assert.equal(kept.rows[0].n, 0, 'a literal in a report is never kept');
  });
});

describe('the fingerprint index and the scorer (stage 7)', () => {
  test('every keyable field indexed as fingerprints and counts only, never a value', async () => {
    const sets = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select source_object, field, is_key, distinct_count from ontology.field_fingerprint_sets order by source_object, field`));
    const rows = sets.rows.map((r) => `${r.source_object}.${r.field}:${r.is_key ? 'key' : 'holder'}:${r.distinct_count}`);
    for (const expected of ['vend.vend_no:key:40', 'equip.mfr_no:holder:40', 'accounts.account_code:key:50', 'contacts.employer:holder:50']) {
      assert.ok(rows.includes(expected), `${expected} in ${rows.join(', ')}`);
    }
    const values = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(`select count(*)::int as n from ontology.field_fingerprints`));
    assert.ok(values.rows[0].n > 0);
    const types = await cell.app.query(`select data_type from information_schema.columns where table_schema = 'ontology' and table_name = 'field_fingerprints' and column_name = 'fingerprint'`);
    assert.equal(types.rows[0].data_type, 'bigint', 'a fingerprint is an integer, never a value');
  });

  test('the scorer learns from outcomes: each found link has an estimate, and a person\'s decision fits it again', async () => {
    const before = await patterns();
    assert.ok(before.filter((p) => p.origin !== 'declared_key').every((p) => p.score !== null && p.score >= 0 && p.score <= 1), 'an estimate for each found link');
    const employer = (await patternOf('employer', 'accounts'))!;
    await gateway.call(decideRelationship, { params: { patternId: employer.id }, body: { decision: 'confirm' } }, cell.as(root));
    const scorer = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(`select version, base_version, fit from ontology.relationship_scorers`));
    assert.equal(scorer.rows.length, 1);
    assert.equal(scorer.rows[0].base_version, 'base-v1');
    // Labels: mfr_no (validated, documented), employer (confirmed), site_ref (rejected); never a prediction.
    assert.deepEqual([scorer.rows[0].fit.labels, scorer.rows[0].fit.true, scorer.rows[0].fit.wrong], [3, 2, 1]);
  });
});
