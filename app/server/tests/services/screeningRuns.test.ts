// Name screening as a detector (D307): suppliers screened against a sanctions list held in
// another system, through the executor under the runner's access. A match at the floor's
// probability or more is a finding on the supplier naming the list entry, with each field's grade
// and contribution and no name; the explanation shows the names, part by part, to a reader who
// may see both objects, worked out when asked. A dismissed match is not raised again while its
// grades are the same, and the decisions teach the model.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { configureDetector, runDetectors } from '../../src/contracts/recognition/detector.contract.ts';
import { dispositionFinding, explainScreeningFinding, listFindings, type FindingView } from '../../src/contracts/recognition/finding.contract.ts';
import { service as recognitionService } from '../../src/routes/recognition/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { doc } from './connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

EXTRA_ROWS['/v1/designations'] = [
  { id: 'D1', name: 'ACME LIMITED', aliases: 'Acme Trading Ltd', regime: 'Russia' },
  { id: 'D2', name: 'Brill Public Limited Company', aliases: 'BRILL PLC', regime: 'Iran' },
  { id: 'D3', name: 'Zenith Industrial Holdings', aliases: '', regime: 'Syria' },
];

let r: RecognitionCell;
let manifest: OntologyManifest;
let supplier = '';
let designation = '';
const identity = (typeApi: string, prop: string) => manifest.objectTypes.find((t) => t.apiName === typeApi)!.properties.find((p) => p.apiName === prop)!.identityId;
const findings = async () => (await r.gateway.call(listFindings, { query: { detector: 'name_screening', objectTypeId: supplier } }, r.cell.as(r.root))).findings;

before(async () => {
  r = await startRecognitionCell([{ definition: recognitionService, name: 'recognition' }]);
  // Building a connector is Enterprise's (D76): the organisation holds a contract's entitlement, as the AI FDE's tests do.
  const operator = uuidv7();
  const contract = uuidv7();
  await r.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident) values ($1, $2, $2, 'sc', true)`, [operator, `op-${operator}`]);
  await r.cell.migrate.query(
    `insert into billing.contracts (id, organisation_id, status, platform_fee, seat_count, seat_rate, token_allocation, daily_token_limit,
       simulation_allocation, storage_included_bytes, capabilities, term_start, term_end, payment_terms, created_by)
     values ($1, $2, 'draft', 0, 10, 0, 1000, 40, 5, 0, '{sso}', current_date, current_date + 365, 'Net 30', $3)`, [contract, r.cell.org, operator]);
  await r.cell.migrate.query(`update billing.entitlements set effective_to = now() where organisation_id = $1 and effective_to is null`, [r.cell.org]);
  await r.cell.migrate.query(
    `insert into billing.entitlements (id, organisation_id, seats, tokens_per_seat_period, simulations_per_seat_period, daily_token_limit,
       storage_included_bytes, capabilities, source, contract_id, effective_from)
     values ($1, $2, 10, 1000, 5, 40, 0, '{sso,ai_connector_builder,nocode_connector_builder}', 'contract', $3, now())`, [uuidv7(), r.cell.org, contract]);
  // The list's system: one more connection to the fake API, and its type.
  const keyed = r.keyed(r.root);
  const connector = await r.gateway.call(createConnector, { body: { slug: 'lists', name: 'Lists', provider: 'Example', sourceRoute: 'visual' } }, r.keyed(r.root));
  await r.gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'lists', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: r.apiUrl },
    protocol: { kind: 'rest' }, auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'designations', identifier: ['id'],
      source: { kind: 'rest', request: { method: 'GET', path: '/v1/designations', query: {} }, records: { jsonata: 'results' } },
      fields: ['id', 'name', 'aliases', 'regime'].map((name) => ({ name, type: 'string', nullable: name !== 'id' })),
    }],
  }) } }, r.keyed(r.root));
  let connection = await r.gateway.call(createConnection, { body: { connectorId: connector.id, name: 'lists', owningScopeId: r.cell.scopes['engineering']! } }, r.keyed(r.root));
  await r.gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, r.cell.as(r.root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await r.cell.passConformance(connection.id);
    connection = await r.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, r.cell.as(r.root));
  }
  void keyed;
  const branch = await r.gateway.call(openBranch, { body: { name: 'lists' } }, r.keyed(r.editor));
  const m = (fieldPath: string) => ({ connectionId: connection.id, sourceObject: 'designations', fieldPath });
  await r.gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'designation' }, body: {
    displayName: 'Designation', pluralName: 'Designations', contributingObjects: [{ connectionId: connection.id, sourceObject: 'designations', identifierFieldPath: 'id' }],
    properties: [
      { apiName: 'designation_id', displayName: 'Id', dataType: 'string', mappings: [m('id')] },
      { apiName: 'listed_name', displayName: 'Name', dataType: 'string', mappings: [m('name')] },
      { apiName: 'aliases', displayName: 'Aliases', dataType: 'string', mappings: [m('aliases')] },
      { apiName: 'regime', displayName: 'Regime', dataType: 'string', mappings: [m('regime')] },
    ],
    primaryKey: 'designation_id', title: 'listed_name',
  } as never }, r.keyed(r.editor));
  const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Lists' } }, r.keyed(r.editor));
  await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
  await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
  manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
  supplier = r.type('supplier').id;
  designation = manifest.objectTypes.find((t) => t.apiName === 'designation')!.id;
});

after(async () => {
  await r?.close();
});

const settings = () => ({
  listObjectTypeId: designation, floor: 0.5,
  subject: { kind: 'organisation' as const, names: [identity('supplier', 'name')] },
  list: { kind: 'organisation' as const, names: [identity('designation', 'listed_name'), identity('designation', 'aliases')] },
});

describe('name screening (D307)', () => {
  test('its settings: only name screening takes them, it needs them, and a type is screened against another', async () => {
    const configure = (detector: string, body: Record<string, unknown>) =>
      r.gateway.call(configureDetector, { params: { objectTypeId: supplier, detector }, body: body as never }, r.cell.as(r.root));
    await assert.rejects(configure('name_screening', {}), { code: 'recognition.screening_settings' });
    await assert.rejects(configure('outlier', { screening: settings() }), { code: 'recognition.screening_settings' });
    await assert.rejects(configure('name_screening', { screening: { ...settings(), listObjectTypeId: supplier } }), { code: 'recognition.screening_same_type' });
    await assert.rejects(configure('name_screening', { screening: { ...settings(), list: { names: [identity('supplier', 'email')] } } }), { code: 'recognition.screening_property_unknown' });
    const saved = await configure('name_screening', { screening: settings() });
    assert.deepEqual(saved.properties, [identity('supplier', 'name')], 'it examines the subject\'s fields');
    assert.equal(saved.screening?.listObjectTypeId, designation);
    // Switched off and on again with no settings sent: it keeps them.
    const off = await configure('name_screening', { enabled: false, version: saved.version });
    const on = await configure('name_screening', { enabled: true, version: off.version });
    assert.deepEqual([off.enabled, on.enabled, on.screening?.listObjectTypeId], [false, true, designation]);
  });

  test('a run raises the suppliers that are on the list, naming the entry and each field\'s grade, never a name', async () => {
    const out = await r.gateway.call(runDetectors, { body: { objectTypeId: supplier, detectors: ['name_screening'] } }, r.cell.as(r.root));
    assert.deepEqual(out.runs.map((x) => [x.state, x.findingsCount]), [['ran', 2]], JSON.stringify(out.runs));
    const raised = await findings();
    const byEntry = new Map(raised.map((f) => [f.computation.screening!.listObjectId, f]));
    assert.equal(byEntry.size, 2);
    for (const f of raised) {
      assert.equal(f.computation.statistic, 'match_probability');
      assert.ok(f.computation.value >= 0.5 && f.computation.value <= 1);
      assert.equal(f.computation.screening!.listObjectTypeId, designation);
      assert.ok(['exact', 'strong'].includes(f.computation.screening!.levels.name));
      assert.ok(!JSON.stringify(f).toLowerCase().includes('acme') && !JSON.stringify(f).toLowerCase().includes('brill'), 'no name is stored or shown');
    }
  });

  test('the explanation shows both names part by part to a reader who may see both objects', async () => {
    const acme = (await findings()).find((f) => f.computation.screening!.levels.name !== 'exact')!;
    const why = await r.gateway.call(explainScreeningFinding, { params: { findingId: acme.id } }, r.cell.as(r.root));
    assert.equal(why.names.subject, 'acme ltd');
    assert.ok(why.listEntry.names.includes('acme limited'));
    assert.deepEqual(why.names.matches.find((x) => x.subject === 'acme'), { subject: 'acme', listEntry: 'acme', how: 'exact' });
    assert.equal(why.probability, acme.computation.value);
    assert.equal(why.contributions.name, acme.computation.screening!.contributions.name);
  });

  test('a dismissed match is not raised again while its grades are the same; a confirmed one is', async () => {
    const raised = await findings();
    const [dismiss, confirm] = raised as [FindingView, FindingView];
    await r.gateway.call(dispositionFinding, { params: { findingId: dismiss.id }, body: { disposition: 'dismissed', version: dismiss.version } }, r.cell.as(r.root));
    await r.gateway.call(dispositionFinding, { params: { findingId: confirm.id }, body: { disposition: 'confirmed', version: confirm.version } }, r.cell.as(r.root));
    await r.gateway.call(runDetectors, { body: { objectTypeId: supplier, detectors: ['name_screening'] } }, r.cell.as(r.root));
    const again = await findings();
    assert.deepEqual(again.map((f) => f.computation.screening!.listObjectId), [confirm.computation.screening!.listObjectId]);
  });
});
