// Setup questions (D409; Tommy, 2026-12-02: "ask during the setup like how you ask mid way through writing code"). An
// older ERP's purchase orders hold a status coded O or C, a unit of measure EA or KIT, and a currency; with its types
// made, Silo asks what the status and unit codes mean (never the currency, the key or the title), with how many records
// hold each. Silo's AI is not reachable here, so the questions come without suggestions and say so. Answered, the status
// reads open and closed through a code map, the change is the person's (a merged proposal), and it is not asked again.
// And (D417) a link Silo found from the values but left for a person (equipment naming three vendors' numbers) is asked
// yes or no with its evidence, the numbers are never asked about as codes, and answered yes, the link is made.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, getConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { answerSetupQuestion, listSetupQuestions } from '../../src/contracts/ontology/setup.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { fieldNamingDocument } from '../../src/services/model-gateway/gateway.service.ts';
import { codesOf } from '../../src/services/ontology/setup.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const VENDORS = Array.from({ length: 10 }, (_, i) => ({ VEND_NO: `V${2001 + i}`, VEND_NM: `VENDOR ${i + 1} LTD` }));
const EQUIP = Array.from({ length: 24 }, (_, i) => ({ EQ_NO: `EQ${100 + i}`, MFR_NO: `V${2003 + (i % 3)}`, EQ_TYP: ['PMP', 'PRV'][i % 2] }));

const ORDERS = Array.from({ length: 30 }, (_, i) => ({ PO_NO: `45000${4101 + i}`, STAT: i < 4 ? 'O' : 'C', UOM: i % 5 === 0 ? 'KIT' : 'EA', NET_VAL: 100 + i, CURR: 'GBP' }));
// ENG-808: a sales system whose orders name their customer by a field of the customers' own key's name, every value found.
const CUSTOMERS = Array.from({ length: 12 }, (_, i) => ({ CUSTOMER_ID: `C-${2001 + i}`, NAME: `Customer ${i + 1} Ltd` }));
const SALES = Array.from({ length: 40 }, (_, i) => ({ SO_NO: `SO-${60001 + i}`, CUSTOMER_ID: `C-${2001 + (i * 7) % 12}`, VALUE: 1000 + i }));
// ENG-814: a group's clients, keyed by its own id, their VAT numbers written with spaces; an acquired company's accounts,
// six of them the group's clients, their VAT numbers written without.
const vat = (n: number) => `GB${String(400000000 + n * 7919).slice(0, 3)} ${String(400000000 + n * 7919).slice(3, 7)} ${String(400000000 + n * 7919).slice(7, 9)}`;
const CLIENTS = Array.from({ length: 20 }, (_, i) => ({ CLIENT_ID: `CL-${101 + i}`, NAME: `Client ${i + 1} Ltd`, VAT_NO: vat(i) }));
const ACCOUNTS = Array.from({ length: 15 }, (_, i) => ({ ACCT_CODE: `AC-${501 + i}`, ACCOUNT_NAME: `CLIENT ${i + 1} LIMITED`, VAT_NUMBER: vat(i < 6 ? i : 100 + i).replace(/ /g, '') }));
// And two systems connected together: partners and members, seven sharing a company number written two ways.
const company = (n: number) => `SC ${String(700000 + n * 37).slice(0, 3)} ${String(700000 + n * 37).slice(3)}`;
const PARTNERS = Array.from({ length: 18 }, (_, i) => ({ PARTNER_ID: `PT-${11 + i}`, NAME: `Partner ${i + 1}`, COMPANY_NUMBER: company(i) }));
const MEMBERS = Array.from({ length: 14 }, (_, i) => ({ MEMBER_NO: `M${901 + i}`, MEMBER_NAME: `PARTNER ${i + 1}`, COMPANY_NUMBER: company(i < 7 ? i : 300 + i).replace(/ /g, '') }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let connectionId = '';
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    if (req.url?.startsWith('/PO_ITEM')) { res.end(JSON.stringify(ORDERS)); return; }
    if (req.url?.startsWith('/VENDOR')) { res.end(JSON.stringify(VENDORS)); return; }
    if (req.url?.startsWith('/EQUIP')) { res.end(JSON.stringify(EQUIP)); return; }
    if (req.url?.startsWith('/CUST')) { res.end(JSON.stringify(CUSTOMERS)); return; }
    if (req.url?.startsWith('/SORD')) { res.end(JSON.stringify(SALES)); return; }
    if (req.url?.startsWith('/GCLIENT')) { res.end(JSON.stringify(CLIENTS)); return; }
    if (req.url?.startsWith('/ACCT')) { res.end(JSON.stringify(ACCOUNTS)); return; }
    if (req.url?.startsWith('/PARTNER')) { res.end(JSON.stringify(PARTNERS)); return; }
    if (req.url?.startsWith('/MEMBER')) { res.end(JSON.stringify(MEMBERS)); return; }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(ontologyService, 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  const f = (name: string, type = 'string') => ({ name: name.toLowerCase(), path: name, type, nullable: false });
  const connector = await gateway.call(createConnector, { body: { slug: 'erp', name: 'erp', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'Legacy ERP', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'po_item', identifier: ['po_no'], source: { kind: 'rest', request: { method: 'GET', path: '/PO_ITEM', query: {} }, records: { jsonata: '$' } },
      fields: [f('PO_NO'), f('STAT'), f('UOM'), f('NET_VAL', 'number'), f('CURR')],
    }],
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Legacy ERP', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  connectionId = connection.id;
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId } }, keyed(root))).outcome, 'applied');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('codes (pure)', () => {
  test('a few short upper-case codes; digits only where the name says code; never prose or many values', () => {
    assert.deepEqual([...codesOf('STAT', ['O', 'C', 'C', 'O', 'C'])!], [['O', 2], ['C', 3]]);
    assert.deepEqual([...codesOf('SEV', ['CRIT', 'MAJ', 'MAJ'])!], [['CRIT', 1], ['MAJ', 2]]);
    assert.equal(codesOf('QTY', ['1', '2', '3']), undefined, 'numbers, not named as codes');
    assert.ok(codesOf('STATUS', ['1', '2', '3']) !== undefined);
    assert.equal(codesOf('CUSTOMER', ['Northbridge Rail', 'Harland Marine']), undefined, 'names, not codes');
    assert.equal(codesOf('LOT', Array.from({ length: 20 }, (_, i) => `L${i}`)), undefined, 'more than twelve');
  });

  test('the suggestion reads each code with how many records hold it, beside the table\'s other columns', () => {
    const text = fieldNamingDocument({ system: 'Legacy ERP', objects: [{
      name: 'RMA_HDR', fields: [{ name: 'RMA_NO', type: 'string' }, { name: 'STAT', type: 'string' }, { name: 'RCV_DT', type: 'string' }],
      codes: [{ field: 'STAT', values: ['CLS', 'INV', 'RCV'], records: [140, 6, 3] }],
    }] });
    assert.equal(text, 'The system: Legacy ERP\n\nTable RMA_HDR: RMA_NO (string), STAT (string), RCV_DT (string)\n  STAT holds the codes: CLS (140 records), INV (6 records), RCV (3 records)');
  });
});

describe('asked while setting up (D409)', () => {
  test('the status and unit are asked, with their counts; answered, the status reads open and closed, and is not asked again', async () => {
    const first = await gateway.call(listSetupQuestions, { params: { connectionId } }, cell.as(root));
    assert.equal(first.suggestions, 'unavailable', 'no AI here: asked without suggestions');
    const codes = first.questions.filter((q) => q.kind === 'codes');
    assert.deepEqual(codes.map((q) => q.kind === 'codes' ? q.field : '').sort(), ['stat', 'uom'], 'never the currency, the key or the title');
    const status = codes.find((q) => q.kind === 'codes' && q.field === 'stat')!;
    assert.ok(status.kind === 'codes');
    assert.deepEqual(status.codes.map((c) => [c.code, c.records, c.suggested]), [['C', 26, null], ['O', 4, null]]);

    const out = await gateway.call(answerSetupQuestion, {
      params: { connectionId, questionId: status.id }, body: { codes: [{ code: 'O', meaning: 'open' }, { code: 'C', meaning: 'closed' }] },
    }, keyed(root));
    assert.equal(out.outcome, 'applied');
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const type = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connectionId))!;
    assert.deepEqual(type.properties.find((p) => p.apiName === 'stat')!.mappings[0]!.valueMap, { O: 'open', C: 'closed' });

    const again = await gateway.call(listSetupQuestions, { params: { connectionId } }, cell.as(root));
    assert.deepEqual(again.questions.filter((q) => q.kind === 'codes').map((q) => q.kind === 'codes' ? q.field : ''), ['uom'], 'answered: not asked again');
  });

  test('a code that appears later is asked about alone, and joins the meanings given before; until then it shows as itself', async () => {
    ORDERS.push({ PO_NO: '450004999', STAT: 'H', UOM: 'EA', NET_VAL: 50, CURR: 'GBP' }, { PO_NO: '450005000', STAT: 'H', UOM: 'EA', NET_VAL: 60, CURR: 'GBP' });
    const listed = await gateway.call(listSetupQuestions, { params: { connectionId } }, cell.as(root));
    const status = listed.questions.find((q) => q.kind === 'codes' && q.field === 'stat');
    assert.ok(status !== undefined && status.kind === 'codes');
    assert.deepEqual(status.codes.map((c) => [c.code, c.records]), [['H', 2]], 'only the new code');
    await gateway.call(answerSetupQuestion, { params: { connectionId, questionId: status.id }, body: { codes: [{ code: 'H', meaning: 'held' }] } }, keyed(root));
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const type = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connectionId))!;
    assert.deepEqual(type.properties.find((p) => p.apiName === 'stat')!.mappings[0]!.valueMap, { O: 'open', C: 'closed', H: 'held' });
  });
});

describe('a link left for a person, asked while setting up (D417)', () => {
  test('equipment naming three vendors\' numbers: asked yes or no with why, never as codes; answered yes, the link is made', async () => {
    const f = (name: string) => ({ name: name.toLowerCase(), path: name, type: 'string', nullable: false });
    const object = (name: string, path: string, key: string, fields: string[]) => ({
      name, identifier: [key], source: { kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } }, fields: fields.map(f),
    });
    const connector = await gateway.call(createConnector, { body: { slug: 'eam', name: 'eam', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'Plant', provider: 'Example', version: '1.0.0' },
      transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [object('vendor', '/VENDOR', 'vend_no', ['VEND_NO', 'VEND_NM']), object('equip', '/EQUIP', 'eq_no', ['EQ_NO', 'MFR_NO', 'EQ_TYP'])],
    }) } }, keyed(root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Plant', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
    const linked = async () => (await gateway.call(getManifest, { query: {} }, cell.as(root))).linkTypes
      .some((l) => l.status === 'active' && l.routes.some((r) => r.connectionId === connection.id && r.foreignKeyField === 'mfr_no'));
    assert.equal(await linked(), false, 'three codes are too few to link alone');

    const listed = await gateway.call(listSetupQuestions, { params: { connectionId: connection.id } }, cell.as(root));
    const link = listed.questions.find((q) => q.kind === 'link');
    assert.ok(link !== undefined && link.kind === 'link', JSON.stringify(listed.questions.map((q) => q.kind)));
    assert.equal(link.target.typeName, 'Vendors');
    assert.ok(link.evidence.length > 0, 'with why Silo thinks so');
    assert.ok(!listed.questions.some((q) => q.kind === 'codes' && q.field === 'mfr_no'), 'the vendors\' numbers are never asked about as codes');
    assert.ok(listed.questions.some((q) => q.kind === 'codes' && q.field === 'eq_typ'), 'the equipment type still is');

    const out = await gateway.call(answerSetupQuestion, { params: { connectionId: connection.id, questionId: link.id }, body: { link: true } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    assert.equal(await linked(), true);
    const again = await gateway.call(listSetupQuestions, { params: { connectionId: connection.id } }, cell.as(root));
    assert.ok(!again.questions.some((q) => q.kind === 'link'), 'answered: not asked again');
  });
});

describe('links the records prove (ENG-808, ENG-811)', () => {
  test('a link named for the other table\'s key, every value found there, is made by Silo and never asked about', async () => {
    const f = (name: string, type = 'string') => ({ name: name.toLowerCase(), path: name, type, nullable: false });
    const object = (name: string, path: string, key: string, fields: [string, string?][]) => ({
      name, identifier: [key], source: { kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: '$' } }, fields: fields.map(([n, t]) => f(n, t)),
    });
    const connector = await gateway.call(createConnector, { body: { slug: 'sales', name: 'sales', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'Sales', provider: 'Example', version: '1.0.0' },
      transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [object('customers', '/CUST', 'customer_id', [['CUSTOMER_ID'], ['NAME']]), object('sales_orders', '/SORD', 'so_no', [['SO_NO'], ['CUSTOMER_ID'], ['VALUE', 'number']])],
    }) } }, keyed(root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Sales', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
    const linked = async () => (await gateway.call(getManifest, { query: {} }, cell.as(root))).linkTypes
      .some((l) => l.status === 'active' && l.routes.some((r) => r.connectionId === connection.id && r.sourceObject === 'sales_orders' && r.foreignKeyField === 'customer_id'));
    // Made when the types were made, or settled once the background tests prove it: either way, never left to a person.
    for (let i = 0; i < 60 && !(await linked()); i++) await new Promise((r) => setTimeout(r, 500));
    assert.equal(await linked(), true, 'the sales order names its customer');
    const listed = await gateway.call(listSetupQuestions, { params: { connectionId: connection.id } }, cell.as(root));
    assert.ok(!listed.questions.some((q) => q.kind === 'link' && q.holder.column === 'customer_id'), JSON.stringify(listed.questions.map((q) => q.kind)));
  });
});

describe('the same kind of record in an acquired company (ENG-814)', () => {
  test('accounts sharing six of the group\'s VAT numbers, written differently, are asked about once; yes, and the clients are read from both', async () => {
    const f = (name: string, type = 'string') => ({ name: name.toLowerCase(), path: name, type, nullable: false });
    const connect = async (slug: string, name: string, object: { name: string; path: string; key: string; fields: string[] }) => {
      const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
      await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
        schemaVersion: '1', identity: { name, provider: 'Example', version: '1.0.0' },
        transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
        auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
        objects: [{ name: object.name, identifier: [object.key], source: { kind: 'rest', request: { method: 'GET', path: object.path, query: {} }, records: { jsonata: '$' } }, fields: object.fields.map((x) => f(x)) }],
      }) } }, keyed(root));
      let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
      await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
      for (const move of ['probe', 'confirm', 'activate'] as const) {
        if (move === 'confirm') await cell.passConformance(connection.id);
        connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
      }
      assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
      return connection.id;
    };
    await connect('group', 'Group ERP', { name: 'clients', path: '/GCLIENT', key: 'client_id', fields: ['CLIENT_ID', 'NAME', 'VAT_NO'] });
    const acquired = await connect('acquired', 'Acquired business system', { name: 'accounts', path: '/ACCT', key: 'acct_code', fields: ['ACCT_CODE', 'ACCOUNT_NAME', 'VAT_NUMBER'] });
    // Not joined on its own: it changes the clients type in use. Asked once, with why.
    const listed = await gateway.call(listSetupQuestions, { params: { connectionId: acquired } }, cell.as(root));
    const same = listed.questions.find((q) => q.kind === 'same');
    assert.ok(same !== undefined && same.kind === 'same', JSON.stringify(listed.questions.map((q) => q.kind)));
    assert.equal(same.existing.typeName, 'Clients');
    assert.match(same.evidence.join(' '), /^6 of 15 distinct accounts\.vat_number values are held in clients\.vat_no/i);
    const answered = await gateway.call(answerSetupQuestion, { params: { connectionId: acquired, questionId: same.id }, body: { same: true } }, keyed(root));
    assert.equal(answered.outcome, 'applied');
    const clients = (await gateway.call(getManifest, { query: {} }, cell.as(root))).objectTypes.find((t) => t.apiName === 'clients')!;
    assert.deepEqual(clients.contributingObjects.map((c) => c.sourceObject).sort(), ['accounts', 'clients']);
    assert.equal(clients.resolutionClass, 'resolvable');
    // Matched on the VAT number as compared, compacted; the account's own name gives the title; its code is kept.
    const vatNo = clients.properties.find((p) => p.apiName === 'vat_no')!;
    assert.match(clients.matchKeys.find((k) => k.propertyIdentityId === vatNo.identityId)?.normalisation ?? '', /lowerAscii/);
    assert.ok(clients.properties.find((p) => p.identityId === clients.titlePropertyIdentityId)!.mappings.some((m) => m.sourceObject === 'accounts' && m.fieldPath === 'account_name'));
    assert.ok(clients.properties.some((p) => p.mappings.some((m) => m.sourceObject === 'accounts' && m.fieldPath === 'acct_code')));
    // Asked no more.
    const again = await gateway.call(listSetupQuestions, { params: { connectionId: acquired } }, cell.as(root));
    assert.ok(!again.questions.some((q) => q.kind === 'same'));
  });
});

describe('two systems connected together (ENG-814)', () => {
  test('each made into types side by side, the same kind of record is still found, and asked once', async () => {
    const f = (name: string, type = 'string') => ({ name: name.toLowerCase(), path: name, type, nullable: false });
    const made = async (slug: string, name: string, object: { name: string; path: string; key: string; fields: string[] }) => {
      const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
      await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
        schemaVersion: '1', identity: { name, provider: 'Example', version: '1.0.0' },
        transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
        auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
        objects: [{ name: object.name, identifier: [object.key], source: { kind: 'rest', request: { method: 'GET', path: object.path, query: {} }, records: { jsonata: '$' } }, fields: object.fields.map((x) => f(x)) }],
      }) } }, keyed(root));
      let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
      await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
      // Confirmed, not yet live: Connect several and a build make the types here, and go live after.
      for (const move of ['probe', 'confirm'] as const) {
        if (move === 'confirm') await cell.passConformance(connection.id);
        connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
      }
      return connection.id;
    };
    const [partners, members] = [
      await made('partners', 'Partner register', { name: 'partners', path: '/PARTNER', key: 'partner_id', fields: ['PARTNER_ID', 'NAME', 'COMPANY_NUMBER'] }),
      await made('members', 'Member system', { name: 'members', path: '/MEMBER', key: 'member_no', fields: ['MEMBER_NO', 'MEMBER_NAME', 'COMPANY_NUMBER'] }),
    ];
    // Made into types at the same time, as Connect several does: neither finds the other's types as it begins.
    const outcomes = await Promise.all([partners, members].map((connectionId) => gateway.call(deriveAndApply, { body: { connectionId } }, keyed(root))));
    assert.deepEqual(outcomes.map((o) => o.outcome), ['applied', 'applied']);
    for (const connectionId of [partners, members]) {
      const connection = await gateway.call(getConnection, { params: { connectionId } }, cell.as(root));
      await gateway.call(changeConnectionStatus, { params: { connectionId }, body: { move: 'activate', version: connection.version } }, cell.as(root));
    }
    const asked = [];
    for (const connectionId of [partners, members]) {
      for (let i = 0; i < 20; i++) {
        const listed = await gateway.call(listSetupQuestions, { params: { connectionId } }, cell.as(root));
        const same = listed.questions.filter((q) => q.kind === 'same');
        if (same.length > 0 || i === 19) { asked.push(...same); break; }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.equal(asked.length, 1, `asked once, either way round: ${JSON.stringify(asked)}`);
    assert.match(asked[0]!.kind === 'same' ? asked[0]!.evidence.join(' ') : '', /^7 of 1[48] distinct (members|partners)\.company_number values are held in/i);
  });
});
