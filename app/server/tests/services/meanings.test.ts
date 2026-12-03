// What fields mean, from their values (D409), and titles people read (D410): the pure rules, the engine reading a date
// written YYYYMMDD, and an older database's goods receipts derived. GR_ITEM keeps its dates as YYYYMMDD text, a Y/N
// flag, amounts beside a column called CURR, a long description, its vendor's name and no name of its own; derivation
// makes the dates dates (each
// saying how it is written), the flag yes/no through a code map, the amounts money in CURR, the usual time the
// received date, and the record's own number its title, never the long description. And (D417) work orders whose
// description names only their kind ("Pump fault", on many) are titled by their number; compensation beside CURR is money.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { typed } from '../../src/services/executor/values.service.ts';
import { basicDate, meaningOf } from '../../src/services/ontology/meanings.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const PLAIN = { valueMap: null, sourceTimeZone: null } as unknown as Parameters<typeof typed>[2];

describe('the rules (pure)', () => {
  test('a date written YYYYMMDD: a real calendar date in a plausible span', () => {
    assert.ok(basicDate('20261202'));
    assert.ok(basicDate('20240229'), 'a leap day');
    assert.ok(!basicDate('20230229'));
    assert.ok(!basicDate('20261332'));
    assert.ok(!basicDate('12345678'));
    assert.ok(!basicDate('2026-12-02'), 'the extended form is read as it always was');
  });

  test('dates, flags and currencies from the values; anything else is text', () => {
    assert.deepEqual(meaningOf('RCV_DT', ['20260105', '20260212', '20260301', '00000000', '20260415', '20260520']), { kind: 'date', written: 'yyyymmdd', dates: 5, present: 5 });
    assert.equal(meaningOf('PO_NO', ['45000004101', '45000004102', '45000004103', '45000004104', '45000004105']), undefined, 'eleven digits are no date');
    assert.equal(meaningOf('REF', ['20260105', '20260212', 'X', '20260301', '20260415']), undefined, 'one in five no date');
    assert.deepEqual(meaningOf('CRIT_FLG', ['Y', 'N', 'N', 'Y']), { kind: 'flag', valueMap: { Y: 'true', N: 'false' }, present: 4 });
    assert.deepEqual(meaningOf('SNGL_SRC', ['N', 'N', 'N']), undefined, 'only N, and not named a flag');
    assert.deepEqual(meaningOf('pref_flg', ['N', 'N', 'N']), { kind: 'flag', valueMap: { N: 'false' }, present: 3 });
    assert.deepEqual(meaningOf('CURR', ['GBP', 'GBP', 'EUR', 'GBP', 'USD']), { kind: 'currency', codes: 3, present: 5 });
    assert.equal(meaningOf('UD_CODE', ['A', 'C', 'R', 'A', 'A']), undefined, 'a code only a person can name');
    assert.deepEqual(meaningOf('RAISED_DT', ['20261105', '20260412', '20260620']), { kind: 'date', written: 'yyyymmdd', dates: 3, present: 3 }, 'three reports, named as a date');
    assert.equal(meaningOf('REF', ['20261105', '20260412', '20260620']), undefined, 'three values not named as a date decide nothing');
  });

  test('the engine reads a date written YYYYMMDD as the date, and an impossible one as empty', () => {
    assert.equal(typed('20261202', 'date', PLAIN), '2026-12-02');
    assert.equal(typed('2026-12-02', 'date', PLAIN), '2026-12-02');
    assert.equal(typed('20261332', 'date', PLAIN), null);
    assert.equal(typed('00000000', 'date', PLAIN), null);
  });

  test('a code with no meaning given yet shows as itself in an enum; a yes or no with an unknown code is empty', () => {
    const coded = { valueMap: { O: 'open', C: 'closed' }, sourceTimeZone: null } as unknown as Parameters<typeof typed>[2];
    assert.equal(typed('O', 'enum', coded), 'open');
    assert.equal(typed('H', 'enum', coded), 'H');
    const flag = { valueMap: { Y: 'true', N: 'false' }, sourceTimeZone: null } as unknown as Parameters<typeof typed>[2];
    assert.equal(typed('X', 'boolean', flag), null);
  });
});

const RECEIPTS = Array.from({ length: 40 }, (_, i) => ({
  GR_NO: `50000${9001 + i}`, BATCH: `TB-26${String(i).padStart(2, '0')}-17`, DLV_DT: `2026${String((i % 12) + 1).padStart(2, '0')}10`,
  RCV_DT: `2026${String((i % 12) + 1).padStart(2, '0')}1${i % 10}`, VEND_NM: `SUPPLIER ${i % 6}`, NET_PRC: 1.85 + i / 100, GR_VAL: 7400 + i, CURR: 'GBP', QC_FLG: i % 4 === 0 ? 'Y' : 'N',
  DESCR: `Goods received against the purchase order and booked to stock in the main warehouse after counting, line ${i}; nothing outstanding.`,
}));

const WORK = Array.from({ length: 120 }, (_, i) => ({
  WO_NO: `00${4100 + i}`, DESCRIPTION: ['PUMP FAULT', 'VALVE FAULT', 'PUMP PLANNED MAINTENANCE'][i % 3], COMPENSATION: i % 5 === 0 ? 30 : 0, CURR: 'GBP',
}));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    if (req.url?.startsWith('/GR_ITEM')) { res.end(JSON.stringify(RECEIPTS)); return; }
    if (req.url?.startsWith('/WORKORD')) { res.end(JSON.stringify(WORK)); return; }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(ontologyService, 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('an older database derived', () => {
  test('dates, a flag, money and a title, from the values', async () => {
    const f = (name: string, type = 'string') => ({ name: name.toLowerCase(), path: name, type, nullable: false });
    const connector = await gateway.call(createConnector, { body: { slug: 'legacy', name: 'legacy', provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'Legacy ERP', provider: 'Example', version: '1.0.0' },
      transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}` }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [{
        name: 'gr_item', identifier: ['gr_no'], source: { kind: 'rest', request: { method: 'GET', path: '/GR_ITEM', query: {} }, records: { jsonata: '$' } },
        fields: [f('GR_NO'), f('BATCH'), f('DLV_DT'), f('RCV_DT'), f('VEND_NM'), f('NET_PRC', 'number'), f('GR_VAL', 'number'), f('CURR'), f('QC_FLG'), f('DESCR')],
      }, {
        name: 'workord', identifier: ['wo_no'], source: { kind: 'rest', request: { method: 'GET', path: '/WORKORD', query: {} }, records: { jsonata: '$' } },
        fields: [f('WO_NO'), f('DESCRIPTION'), f('COMPENSATION', 'number'), f('CURR')],
      }],
    }) } }, keyed(root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'legacy', owningScopeId: cell.scopes['engineering']! } }, keyed(root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    const out = await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root));
    assert.equal(out.outcome, 'applied');
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const type = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connection.id && c.sourceObject === 'gr_item'))!;
    const work = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connection.id && c.sourceObject === 'workord'))!;
    assert.equal(work.properties.find((x) => x.identityId === work.titlePropertyIdentityId)!.apiName, 'wo_no', 'its number: three descriptions over 120 orders name a kind, not an order');
    assert.deepEqual(work.properties.find((x) => x.apiName === 'compensation')!.typeParams, { currencyProperty: 'curr' });
    const p = (name: string) => type.properties.find((x) => x.apiName === name)!;
    assert.equal(p('rcv_dt').dataType, 'date');
    assert.deepEqual(p('rcv_dt').typeParams, { written: 'yyyymmdd' });
    assert.equal(p('dlv_dt').dataType, 'date');
    assert.equal(p('qc_flg').dataType, 'boolean');
    assert.deepEqual(p('qc_flg').mappings[0]!.valueMap, { Y: 'true', N: 'false' });
    assert.deepEqual(p('net_prc').typeParams, { currencyProperty: 'curr' });
    assert.deepEqual(p('gr_val').typeParams, { currencyProperty: 'curr' });
    assert.equal(type.properties.find((x) => x.identityId === type.titlePropertyIdentityId)!.apiName, 'gr_no', 'its own number: not the long description, nor the vendor\'s name');
    const usual = type.timeFields.find((t) => t.isDefault);
    assert.equal(type.properties.find((x) => x.identityId === usual?.propertyIdentityId)?.apiName, 'rcv_dt', 'when it was received, not when it was due');
  });
});
