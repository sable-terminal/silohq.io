// Silo proposes which system decides where systems disagree, and someone else approves it (ENG-831, spec 23.4), on the
// recognition cell: suppliers merged from crm and erp, the erp writing five of their names as "<name> (erp)".

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readObjectView, type ObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { revokeFieldAuthority } from '../../src/contracts/resolution/authority.contract.ts';
import { suggestFieldAuthorities } from '../../src/contracts/recognition/authority.contract.ts';
import { confirmResolutionProposal, listResolutionProposals } from '../../src/contracts/resolution/proposal.contract.ts';
import { service as recognitionService } from '../../src/routes/recognition/index.route.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
/** A second super admin, granted both systems: reads them, and approves what someone else asked for. */
let approver: Awaited<ReturnType<RecognitionCell['cell']['member']>>;

before(async () => {
  // Recognition reads the type through the executor and has resolution keep the proposals: it starts after both.
  r = await startRecognitionCell([{ definition: recognitionService, name: 'recognition' }]);
  approver = await r.cell.member('approver@acme.example', 'Super admin');
  for (const connectionId of [r.crm, r.erp]) {
    await r.gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: approver.membershipId }, access: 'read' } }, r.keyed(r.root));
  }
});

after(async () => {
  await r?.close();
});

describe('which system decides where systems disagree (ENG-831)', () => {
  let proposalId: string;

  test('Silo compares the suppliers both systems hold and proposes the one writing names as the rest are, with its evidence', async () => {
    const out = await r.gateway.call(suggestFieldAuthorities, { body: { objectTypeId: r.type('supplier').id } }, r.cell.as(r.root));
    assert.equal(out.objects, 12);
    assert.equal(out.shared, 11, 'the twelfth has no registration, so stands alone');
    assert.equal(out.proposals.length, 1, 'only the name is disputed');
    const p = out.proposals[0]!;
    assert.equal(p.kind, 'field_authority');
    assert.equal(p.status, 'open');
    assert.equal(p.affectedCount, 5);
    assert.ok(p.proposal.kind === 'field_authority');
    assert.equal(p.proposal.propertyIdentityId, r.prop('supplier', 'name'));
    assert.equal(p.proposal.winningConnectionId, r.crm);
    assert.equal(p.proposal.evidence.basis, 'writing');
    assert.deepEqual(p.proposal.evidence.systems.map((s) => [s.connectionId, s.holds, s.writtenAsTheRest]).sort(), [[r.crm, 5, 3], [r.erp, 5, 0]].sort());
    assert.match(p.proposal.statement, /^Where the systems disagree on name \(5 of 11 suppliers held in more than one\), use .+'s\. Its name is written the way \d+ of your other suppliers' is in 60% of the disputes; .+'s in 0%\.$/);
    assert.doesNotMatch(JSON.stringify(p.proposal), /Acme|\(erp\)/, 'counts and connection ids, never a value');
    proposalId = p.id;
  });

  test('asking again proposes nothing twice', async () => {
    const again = await r.gateway.call(suggestFieldAuthorities, { body: { objectTypeId: r.type('supplier').id } }, r.cell.as(r.root));
    assert.deepEqual(again.proposals, []);
    assert.deepEqual(again.skipped, [{ propertyIdentityId: r.prop('supplier', 'name'), why: 'proposed' }]);
    const { proposals } = await r.gateway.call(listResolutionProposals, { query: { status: 'open', objectTypeId: r.type('supplier').id } }, r.cell.as(r.root));
    assert.equal(proposals.filter((p) => p.kind === 'field_authority').length, 1);
  });

  test('the person who asked cannot approve it; someone else does, and the proposed system then decides the name', async () => {
    await assert.rejects(r.gateway.call(confirmResolutionProposal, { params: { proposalId } }, r.cell.as(r.root)), { code: 'resolution.self_confirm' });
    const confirmed = await r.gateway.call(confirmResolutionProposal, { params: { proposalId } }, r.cell.as(approver));
    assert.equal(confirmed.status, 'confirmed');
    assert.ok(confirmed.proposal.kind === 'field_authority' && confirmed.proposal.authorityId !== undefined);
    const out = await r.gateway.call(readObjectView, { body: { objectTypeId: r.type('supplier').id, object: { connectionId: r.crm, reference: 's01' } } }, r.cell.as(r.root));
    assert.equal(out.outcome, 'object');
    const name = (out as { view: ObjectView }).view.properties.find((p) => p.apiName === 'name')!;
    assert.deepEqual([name.state, name.value], ['declared', 'Acme Ltd']);
    assert.equal(name.authority?.reason, confirmed.proposal.statement, 'the reason shown is the evidence approved');
    const after = await r.gateway.call(suggestFieldAuthorities, { body: { objectTypeId: r.type('supplier').id } }, r.cell.as(r.root));
    assert.deepEqual(after.proposals, [], 'nothing left to decide');
    await r.gateway.call(revokeFieldAuthority, { params: { authorityId: confirmed.proposal.authorityId! } }, r.cell.as(r.root));
  });
});
