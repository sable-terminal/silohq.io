// The scan (D414): a small company connected cold, three problems planted in it, and nobody telling Silo where to look.
// Six suppliers deliver goods (promised and received dates, a unit price, a value) and goods-in checks pass or fail.
// SUP-02 has been delivering later and later; SUP-03's price has crept up; SUP-05 fails its checks far more than the
// rest. Silo makes the types itself, with the keys the plant's database declares (this cell's ontology cannot read the
// systems, so links found from the values, D408, are the benchmark's to show), sets its scan up from what it understood (the planned and
// actual dates, the price, the outcome whose values include a failure, the supplier the records name) and runs it: each
// problem is found, about the right supplier (named by its object's Silo id, never its code), with its figures.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { startEngagement } from '../../src/contracts/fde-orchestrator/engagement.contract.ts';
import * as uc from '../../src/contracts/fde-orchestrator/useCase.contract.ts';
import { listFindingFixes as fixesRoute } from '../../src/contracts/gateway/fdeRoutes.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { runScan, startScan } from '../../src/contracts/recognition/detector.contract.ts';
import { inTx } from '../db/harness.helper.ts';
import { dispositionFinding, listFindings, listScanFindings, recordMyDisposition } from '../../src/contracts/recognition/finding.contract.ts';
import { createFdeOrchestratorService } from '../../src/routes/fde-orchestrator/index.route.ts';
import { service as recognitionService } from '../../src/routes/recognition/index.route.ts';
import { reach, reachPlan, type Step } from '../../src/services/recognition/reach.service.ts';
import { runScan as scanPure } from '../../src/services/recognition/scan.service.ts';
import { isOpenValue } from '../../src/services/recognition/scanSetup.service.ts';
import { findingSubject, singleSourceObjectId } from '../../src/utils/siloObjectId.util.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { doc } from './connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

const PARTIES = Array.from({ length: 6 }, (_, i) => ({ id: `SUP-0${i + 1}`, name: `Supplier ${i + 1}` }));
const day = (n: number) => new Date(Date.UTC(2026, 0, 5) + n * 86_400_000).toISOString().slice(0, 10);
const GOODS = Array.from({ length: 300 }, (_, i) => {
  const party = PARTIES[i % 6]!.id;
  const promised = day(Math.floor(i * 330 / 300));
  // SUP-02: on time for most of the year, then later and later.
  const late = party === 'SUP-02' ? (i > 220 ? 8 + Math.floor((i - 220) / 6) : 0) : i % 7 === 0 ? 1 : 0;
  // SUP-03: a price creeping from 40 to over 52.
  const price = party === 'SUP-03' ? 40 + Math.floor(i / 25) : 10 + (i % 3) / 10;
  return { id: `G-${1000 + i}`, party_code: party, lot_number: `LOT-${1000 + i}`, promised_on: promised, received_on: day(Math.floor(i * 330 / 300) + late), unit_price: price, quantity: 100, line_value: price * 100, currency: 'GBP' };
});
// Builds from the goods' lots; lot LOT-1150 went into every tenth build, for four customers; two of those came back.
const BUILDS = Array.from({ length: 60 }, (_, i) => ({ serial: `S-${i}`, built_on: day(200 + i), customer: `Customer ${Math.floor(i / 10) % 4}` }));
const BUILD_PARTS = BUILDS.flatMap((b, i) => [
  { trace: `T-${i}-a`, serial: b.serial, lot_number: `LOT-${1000 + ((i * 3) % 140)}` },
  ...(i % 10 === 0 ? [{ trace: `T-${i}-b`, serial: b.serial, lot_number: 'LOT-1150' }] : []),
]);
const RETURNS = [{ rma: 'RMA-1', serial: 'S-0', returned_on: day(300) }, { rma: 'RMA-2', serial: 'S-20', returned_on: day(310) }, { rma: 'RMA-3', serial: 'S-7', returned_on: day(311) }];
// Problems: one open and critical (on LOT-1150), one critical but closed, one open but only major.
const NCRS = [
  { number: 'NCR-1', lot_number: 'LOT-1150', status: 'open', severity: 'critical', raised_on: day(305) },
  { number: 'NCR-2', lot_number: 'LOT-1010', status: 'closed', severity: 'critical', raised_on: day(100) },
  { number: 'NCR-3', lot_number: 'LOT-1020', status: 'open', severity: 'major', raised_on: day(120) },
];
// SUP-05 fails one check in three; the rest now and then, spread across them.
const CHECKS = GOODS.map((g, i) => ({ id: `CHK-${i}`, party_code: g.party_code, result: g.party_code === 'SUP-05' ? (Math.floor(i / 6) % 3 === 0 ? 'fail' : 'pass') : i % 41 === 0 ? 'fail' : 'pass' }));
EXTRA_ROWS['/v1/parties'] = PARTIES;
EXTRA_ROWS['/v1/goods'] = GOODS;
EXTRA_ROWS['/v1/checks'] = CHECKS;
EXTRA_ROWS['/v1/builds'] = BUILDS;
EXTRA_ROWS['/v1/build_parts'] = BUILD_PARTS;
EXTRA_ROWS['/v1/returns'] = RETURNS;
EXTRA_ROWS['/v1/ncrs'] = NCRS;

let r: RecognitionCell;
let connectionId = '';

before(async () => {
  r = await startRecognitionCell([
    { definition: recognitionService, name: 'recognition' },
    // ENG-561: a finding's fix is asked of the AI FDE (its orchestrator not run: a fix is followed, not built, here).
    { definition: createFdeOrchestratorService({ schedule: false }), name: 'fde-orchestrator' },
  ], { bounds: { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: '2000', EXECUTOR_MAX_RESULT_ROWS: '5000' } });
  // Enterprise, as a countersigned contract leaves it: the no-code builder makes the plant's connector.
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
  const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: 'results' } });
  const f = (name: string, type = 'string') => ({ name, type, nullable: false });
  const connector = await r.gateway.call(createConnector, { body: { slug: 'plant', name: 'Plant', provider: 'Example', sourceRoute: 'visual' } }, r.keyed(r.root));
  await r.gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'plant', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: r.apiUrl }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [
      { name: 'parties', identifier: ['id'], source: rest('/v1/parties'), fields: [f('id'), f('name')] },
      { name: 'goods', identifier: ['id'], uniqueKeys: [['lot_number']], source: rest('/v1/goods'),
        fields: [f('id'), f('party_code'), f('lot_number'), f('promised_on', 'date'), f('received_on', 'date'), f('unit_price', 'number'), f('quantity', 'integer'), f('line_value', 'number'), f('currency')],
        relationships: [{ field: 'party_code', targetObject: 'parties', targetField: 'id', kind: 'foreign_key' }] },
      { name: 'builds', identifier: ['serial'], source: rest('/v1/builds'), fields: [f('serial'), f('built_on', 'date'), f('customer')] },
      { name: 'build_parts', identifier: ['trace'], source: rest('/v1/build_parts'), fields: [f('trace'), f('serial'), f('lot_number')],
        relationships: [{ field: 'serial', targetObject: 'builds', targetField: 'serial', kind: 'foreign_key' }, { field: 'lot_number', targetObject: 'goods', targetField: 'lot_number', kind: 'foreign_key' }] },
      { name: 'returns', identifier: ['rma'], source: rest('/v1/returns'), fields: [f('rma'), f('serial'), f('returned_on', 'date')],
        relationships: [{ field: 'serial', targetObject: 'builds', targetField: 'serial', kind: 'foreign_key' }] },
      { name: 'ncrs', identifier: ['number'], source: rest('/v1/ncrs'), fields: [f('number'), f('lot_number'), f('status'), f('severity'), f('raised_on', 'date')],
        relationships: [{ field: 'lot_number', targetObject: 'goods', targetField: 'lot_number', kind: 'foreign_key' }] },
      { name: 'checks', identifier: ['id'], source: rest('/v1/checks'), fields: [f('id'), f('party_code'), f('result')],
        relationships: [{ field: 'party_code', targetObject: 'parties', targetField: 'id', kind: 'foreign_key' }] },
    ],
  }) } }, r.keyed(r.root));
  let connection = await r.gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Plant', owningScopeId: r.cell.scopes['engineering']! } }, r.keyed(r.root));
  await r.gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, r.cell.as(r.root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await r.cell.passConformance(connection.id);
    connection = await r.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, r.cell.as(r.root));
  }
  connectionId = connection.id;
  assert.equal((await r.gateway.call(deriveAndApply, { body: { connectionId } }, r.keyed(r.root))).outcome, 'applied');
});

after(async () => {
  await r?.close();
});

describe('the scan (D414)', () => {
  test('set up from what Silo understood and run: each planted problem found, about the right supplier', async () => {
    const out = await r.gateway.call(runScan, {}, r.keyed(r.root));
    assert.ok(out.configured >= 3, `configured ${out.configured}`);
    const manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const parties = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === 'parties'))!;
    const supplier = (code: string) => singleSourceObjectId(r.cell.org, parties.id, connectionId, 'parties', code);
    const found = async (detector: string) => (await r.gateway.call(listFindings, { query: { detector } }, r.cell.as(r.root))).findings;

    const late = await found('late_against_plan');
    assert.equal(late[0]?.computation.scan?.about?.objectId, supplier('SUP-02'), JSON.stringify(late.map((x) => x.computation)).slice(0, 600));
    assert.ok((late[0]!.computation.scan!.figures['lately'] ?? 0) >= 8);

    const price = await found('price_creep');
    assert.equal(price[0]?.computation.scan?.about?.objectId, supplier('SUP-03'));
    assert.ok(price[0]!.computation.value > 20, 'a rise of over 20%');
    assert.ok((price[0]!.computation.scan!.figures['atStake'] ?? 0) > 0, 'what the rise cost');

    const failing = await found('failure_rate');
    assert.equal(failing[0]?.computation.scan?.about?.objectId, supplier('SUP-05'));
    assert.deepEqual(new Set([...late, ...price, ...failing].map((x) => x.computation.scan?.about?.objectId)), new Set([supplier('SUP-02'), supplier('SUP-03'), supplier('SUP-05')]),
      'nothing raised about the suppliers doing nothing wrong');
  });

  test('an open, critical problem traced through its lot: what it reached, by type and customer; the closed and the minor ones not raised', async () => {
    const reached = (await r.gateway.call(listFindings, { query: { detector: 'problem_reach' } }, r.cell.as(r.root))).findings;
    const manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const ncrs = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === 'ncrs'))!;
    assert.equal(reached.length, 1, JSON.stringify(reached.map((x) => x.computation)).slice(0, 400));
    assert.equal(reached[0]!.computation.scan?.about?.objectId, singleSourceObjectId(r.cell.org, ncrs.id, connectionId, 'ncrs', 'NCR-1'));
    const listed = await r.gateway.call(listScanFindings, { query: { limit: 20 } }, r.cell.as(r.root));
    assert.ok(listed.checksOn > 0, 'the checks the scan set up are counted as on (ENG-778)');
    const shown = listed.findings.find((x) => x.detector === 'problem_reach')!;
    // Named by its type's title as the reader sees it: its number where profiling chose it (this cell cannot profile, so its first text).
    const title = ncrs.properties.find((p) => p.identityId === ncrs.titlePropertyIdentityId)!.apiName;
    assert.equal(shown.about?.title, title === 'number' ? 'NCR-1' : (NCRS[0] as Record<string, string>)[title]);
    assert.deepEqual(Object.fromEntries(shown.reached.map((x) => [x.name, x.count])), { 'Build parts': 6, Builds: 6, Returns: 2 });
    assert.deepEqual(shown.parties, [{ name: 'Customer', count: 4 }]);
  });

  test('background work (4 Dec 2026): asked for from a page, the scan is a job run as its asker; asked again while it runs, the same job', async () => {
    const { job } = await r.gateway.call(startScan, {}, r.cell.as(r.root));
    assert.equal(job.kind, 'recognition_scan');
    const again = await r.gateway.call(startScan, {}, r.cell.as(r.root));
    if (again.job.status === 'queued' || again.job.status === 'running') assert.equal(again.job.id, job.id, 'not started twice');
    let row: { status: string; result: Record<string, unknown> | null; requested_by: string } | undefined;
    for (let i = 0; i < 600; i++) {
      row = (await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query('select status, result, requested_by from platform.background_jobs where id = $1', [job.id]))).rows[0];
      if (row!.status === 'succeeded' || row!.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(row?.status, 'succeeded', JSON.stringify(row));
    assert.equal(row!.requested_by, r.root.membershipId);
    assert.ok(Number(row!.result!['runs']) > 0, 'its detectors ran');
    await assert.rejects(r.gateway.call(startScan, {}, r.cell.as(r.viewer)), { category: 'forbidden' });
  });
});

describe('a finding\'s fix follows it from scan to scan (ENG-561)', () => {
  const lateFinding = async () => (await r.gateway.call(listScanFindings, { query: { limit: 20 } }, r.cell.as(r.root))).findings.find((x) => x.detector === 'late_against_plan')!;
  const fixesOf = (findings: { findingId: string; subject: string | null }[]) =>
    r.gateway.call(uc.listFindingFixes, { body: { findings } }, r.cell.as(r.root));
  let engagementId = '';

  before(async () => {
    engagementId = (await r.gateway.call(startEngagement, {
      body: { name: 'Fixes', goals: 'Fix what the scan finds', tokenBudget: 100, providerCostBudget: '5.00', rateLimits: { attemptsPerTask: 1 } },
    }, r.keyed(r.root))).id;
  });

  test('a scan finding says what it is about, the same on every run: derived from the detector and the thing, never its code', async () => {
    const manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const parties = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === 'parties'))!;
    const supplier = singleSourceObjectId(r.cell.org, parties.id, connectionId, 'parties', 'SUP-02');
    const late = await lateFinding();
    const stored = (await r.gateway.call(listFindings, { query: { detector: 'late_against_plan' } }, r.cell.as(r.root))).findings[0]!;
    assert.equal(late.subject, findingSubject(r.cell.org, 'late_against_plan', late.objectTypeId, stored.computation.scan!.groupBy, supplier, 'SUP-02'));
    assert.equal(stored.computation.scan!.subject, late.subject);
    assert.ok(!JSON.stringify(stored.computation).includes('SUP-02'), 'an identifier, never the code it was derived from');
  });

  test('"Fix it" from a finding: the fix is kept with it; the next run states the finding afresh, and the fix is found by what it is about', async () => {
    const late = await lateFinding();
    assert.deepEqual((await fixesOf([{ findingId: late.findingId, subject: late.subject }])).fixes, [], 'no fix asked for yet');
    const asked = await r.gateway.call(uc.describeUseCase, { params: { engagementId }, body: {
      description: 'Deliveries from this supplier have been running late lately: find out why, and fix it.', findingId: late.findingId,
    } }, r.keyed(r.root));
    assert.equal(asked.findingId, late.findingId);
    const now = await fixesOf([{ findingId: late.findingId, subject: late.subject }]);
    assert.deepEqual(now.fixes.map((x) => [x.findingId, x.useCase.id, x.useCase.status]), [[late.findingId, asked.id, 'compiling']]);

    await r.gateway.call(runScan, {}, r.keyed(r.root));
    const again = await lateFinding();
    assert.notEqual(again.findingId, late.findingId, 'stated afresh');
    assert.equal(again.subject, late.subject, 'about the same supplier');
    assert.deepEqual((await fixesOf([{ findingId: again.findingId, subject: again.subject }])).fixes.map((x) => x.useCase.id), [asked.id]);
    assert.deepEqual((await fixesOf([{ findingId: again.findingId, subject: null }])).fixes, [], 'by its id alone, the new finding has none');
  });

  test('a finding the person may not read is refused; an abandoned fix is no fix; reading fixes is fde.view\'s', async () => {
    await assert.rejects(r.gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Fix a finding that is not there at all.', findingId: uuidv7() } }, r.keyed(r.root)),
      { category: 'not_found' });
    const late = await lateFinding();
    const [fix] = (await fixesOf([{ findingId: late.findingId, subject: late.subject }])).fixes;
    await r.gateway.call(uc.abandonUseCase, { params: { useCaseId: fix!.useCase.id } }, r.cell.as(r.root));
    assert.deepEqual((await fixesOf([{ findingId: late.findingId, subject: late.subject }])).fixes, [], 'abandoned: Fix it is offered again');
    // The gateway checks what one permission states (fixes are the AI FDE's, read as any use case is); it reads nothing.
    assert.deepEqual([fixesRoute.permission, fixesRoute.writes], [{ permission: 'fde.view' }, false]);
  });
});

describe('decisions follow the finding from scan to scan (ENG-609)', () => {
  const scanAgain = () => r.gateway.call(runScan, {}, r.keyed(r.root));
  const shown = async () => (await r.gateway.call(listScanFindings, { query: { limit: 50 } }, r.cell.as(r.root))).findings;
  const stored = async (detector: string, subject: string) => (await r.gateway.call(listFindings, { query: { detector, includeDismissedByYou: 'true' } }, r.cell.as(r.root)))
    .findings.find((f) => f.current && f.computation.scan?.subject === subject)!;
  const subjects: Record<'late' | 'price' | 'fails', string> = { late: '', price: '', fails: '' };
  const kept = (fs: { subject: string | null }[], subject: string) => fs.some((f) => f.subject === subject);

  before(async () => {
    const found = await shown();
    subjects.late = found.find((f) => f.detector === 'late_against_plan')!.subject!;
    subjects.price = found.find((f) => f.detector === 'price_creep')!.subject!;
    subjects.fails = found.find((f) => f.detector === 'failure_rate')!.subject!;
  });

  test('kept from run to run while they hold, yours and the organisation\'s; a carried decision counted once toward tuning', async () => {
    const late = await stored('late_against_plan', subjects.late);
    const mine = await r.gateway.call(recordMyDisposition, { params: { findingId: late.id }, body: { disposition: 'dismissed' } }, r.cell.as(r.root));
    const price = await stored('price_creep', subjects.price);
    await r.gateway.call(dispositionFinding, { params: { findingId: price.id }, body: { disposition: 'dismissed', version: price.version } }, r.cell.as(r.root));
    const fails = await stored('failure_rate', subjects.fails);
    await r.gateway.call(recordMyDisposition, { params: { findingId: fails.id }, body: { disposition: 'deferred', orWorse: true } }, r.cell.as(r.root));
    const before = await shown();
    assert.ok(!kept(before, subjects.late) && !kept(before, subjects.price) && !kept(before, subjects.fails), 'dismissed for you, for everyone, and put off for you');

    await scanAgain();
    const after = await shown();
    assert.ok(!kept(after, subjects.late) && !kept(after, subjects.price) && !kept(after, subjects.fails), 'still, on the next run\'s findings');
    const lateAgain = await stored('late_against_plan', subjects.late);
    assert.notEqual(lateAgain.id, late.id, 'stated afresh');
    assert.deepEqual([lateAgain.yourDisposition, lateAgain.yourDecided?.at], ['dismissed', mine.recordedAt], 'your dismissal, as and when you made it');
    const priceAgain = await stored('price_creep', subjects.price);
    assert.deepEqual([priceAgain.orgDisposition, priceAgain.orgDecided?.by, priceAgain.orgDecided?.carried], ['dismissed', r.root.membershipId, true]);
    const failsAgain = await stored('failure_rate', subjects.fails);
    assert.deepEqual([failsAgain.yourDisposition, failsAgain.yourDecided?.deferUntil, failsAgain.yourDecided?.orWorse], ['deferred', null, true]);
    const { rows: [counted] } = await r.cell.migrate.query(
      `select count(*)::int as copies, count(*) filter (where org_disposition_carried_from is null)::int as decided
         from recognition.findings f join recognition.detectors d on d.id = f.detector_id
        where f.organisation_id = $1 and d.key = 'price_creep' and f.subject = $2 and f.org_disposition = 'dismissed'`, [r.cell.org, subjects.price]);
    assert.deepEqual(counted, { copies: 2, decided: 1 }, 'one decision, made once: the copy is never counted toward the threshold');
  });

  test('a dismissal holds until the finding gets worse: what is at stake grown by more than a quarter brings it back, saying why', async () => {
    const supplier = GOODS.filter((g) => g.party_code === 'SUP-02');
    for (const g of supplier) g.line_value *= 3;
    try {
      const then = await stored('late_against_plan', subjects.late);
      await scanAgain();
      const back = (await shown()).find((f) => f.subject === subjects.late);
      assert.ok(back !== undefined, 'back in what Silo found');
      assert.equal(back.returned.length, 1);
      const [came] = back.returned;
      assert.deepEqual([came!.forYou, came!.disposition, came!.why, came!.decidedBy], [true, 'dismissed', 'worse', r.root.membershipId]);
      assert.equal(came!.scoreThen, then.score, 'measured from what was at stake when it was dismissed');
      assert.ok(came!.scoreNow > came!.scoreThen! * 1.25, `${came!.scoreNow} against ${came!.scoreThen}`);
      assert.equal((await stored('late_against_plan', subjects.late)).yourDisposition, null, 'yours to decide again');
      await scanAgain();
      assert.deepEqual((await shown()).find((f) => f.subject === subjects.late)?.returned.map((x) => x.why), ['worse'], 'it says so until decided again');
      assert.ok(!kept(await shown(), subjects.price), 'the organisation\'s dismissal of another holds');
    } finally {
      for (const g of supplier) g.line_value /= 3;
    }
  });

  test('one put off comes back on the date chosen, at once, and the next run says why', async () => {
    const price = await stored('price_creep', subjects.price);
    const until = new Date(Date.now() + 2_500).toISOString();
    const decided = await r.gateway.call(dispositionFinding, { params: { findingId: price.id }, body: { disposition: 'deferred', version: price.version, until } }, r.cell.as(r.root));
    assert.deepEqual([Date.parse(decided.finding.orgDecided!.deferUntil!), decided.finding.orgDecided?.orWorse, decided.finding.orgDecided?.carried],
      [Date.parse(until), false, false]);
    assert.ok(!kept(await shown(), subjects.price), 'put off');
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    assert.ok(kept(await shown(), subjects.price), 'its date has come: back before any run');
    await scanAgain();
    const back = (await shown()).find((f) => f.subject === subjects.price)!;
    assert.deepEqual(back.returned.map((x) => [x.forYou, x.disposition, x.why]), [[false, 'deferred', 'due']]);
  });

  test('put off says when it comes back, and only put off says so; never a date already past', async () => {
    const late = await stored('late_against_plan', subjects.late);
    await assert.rejects(r.gateway.call(recordMyDisposition, { params: { findingId: late.id }, body: { disposition: 'deferred' } }, r.cell.as(r.root)), { category: 'validation' });
    await assert.rejects(r.gateway.call(recordMyDisposition, { params: { findingId: late.id }, body: { disposition: 'dismissed', orWorse: true } }, r.cell.as(r.root)), { category: 'validation' });
    await assert.rejects(r.gateway.call(recordMyDisposition, { params: { findingId: late.id }, body: { disposition: 'deferred', until: '2026-01-01T00:00:00Z' } }, r.cell.as(r.root)),
      { code: 'recognition.defer_in_past' });
  });
});

describe('a lot kept in more than one place (pure)', () => {
  test('the reach follows every home the lot has: its goods-in, and a register of batches the meters name', () => {
    const date = { status: 'active', dataType: 'date', apiName: 'on', displayName: 'On', identityId: 'p-on' };
    const type = (id: string, extra: object[] = []) => ({ id, apiName: id, displayName: id, properties: [...extra] }) as never;
    const [notice, receipts, batches, meters, complaints] = [type('notice'), type('receipts', [date]), type('batches'), type('meters', [date]),
      type('complaints', [date, { status: 'active', dataType: 'string', apiName: 'account_no', displayName: 'Account', identityId: 'p-account' }])];
    const both = (from: never, fromField: string, to: never, toField: string): Step[] => [{ from, fromField, to, toField }, { from: to, fromField: toField, to: from, toField: fromField }];
    const steps = [...both(notice, 'lot', receipts, 'lot'), ...both(notice, 'lot', batches, 'lot'), ...both(meters, 'lot', batches, 'lot'), ...both(complaints, 'meter', meters, 'serial')];
    const plan = reachPlan(steps, notice, 'lot')!;
    assert.deepEqual(plan.lots.map((l) => (l.type as { id: string }).id), ['receipts', 'batches']);
    assert.deepEqual(plan.holders.map((h) => (h.from as { id: string }).id), ['meters'], 'the meters hold the lot through the register, not the goods-in');
    const object = (id: string, values: Record<string, unknown>) => ({ id, values }) as never;
    const populations = new Map([
      ['meters', [object('m1', { lot: 'BM-1', serial: 'S1' }), object('m2', { lot: 'BM-1', serial: 'S2' }), object('m3', { lot: 'BM-2', serial: 'S3' })]],
      ['complaints', [object('c1', { meter: 'S1', account_no: 'A1' }), object('c2', { meter: 'S3', account_no: 'A3' })]],
    ]);
    const out = reach(steps, plan, new Set([JSON.stringify('BM-1')]), populations);
    assert.deepEqual(out.reached.map((x) => [(x.type as { id: string }).id, x.ids]), [['meters', ['m1', 'm2']], ['complaints', ['c1']]]);
    assert.deepEqual(out.parties.map((x) => [x.property, x.count]), [['p-account', 1]]);
  });
});

describe('a lot named by its value (pure)', () => {
  test('a notice of any item\'s lot links only to goods-in; the meters naming the same lot in their register hold it too', () => {
    const date = { status: 'active', dataType: 'date', apiName: 'on', displayName: 'On', identityId: 'p-on' };
    const type = (id: string, extra: object[] = []) => ({ id, apiName: id, displayName: id, properties: [...extra] }) as never;
    const [notice, receipts, batches, meters, complaints] = [type('notice'), type('receipts', [date]), type('batches', [date]), type('meters', [date]),
      type('complaints', [date, { status: 'active', dataType: 'string', apiName: 'account_no', displayName: 'Account', identityId: 'p-account' }])];
    const both = (from: never, fromField: string, to: never, toField: string): Step[] => [{ from, fromField, to, toField }, { from: to, fromField: toField, to: from, toField: fromField }];
    const steps = [...both(notice, 'lot', receipts, 'lot'), ...both(meters, 'batch_no', batches, 'batch_no'), ...both(complaints, 'meter', meters, 'serial')];
    const plan = reachPlan(steps, notice, 'lot', [{ type: meters, field: 'batch_no' }, { type: batches, field: 'batch_no' }])!;
    assert.deepEqual(plan.holders.map((h) => [(h.from as { id: string }).id, h.fromField]), [['meters', 'batch_no'], ['batches', 'batch_no']]);
    const object = (id: string, values: Record<string, unknown>) => ({ id, values }) as never;
    const populations = new Map([
      ['meters', [object('m1', { batch_no: 'BM-1', serial: 'S1' }), object('m2', { batch_no: 'BM-1', serial: 'S2' }), object('m3', { batch_no: 'BM-2', serial: 'S3' })]],
      ['batches', [object('b1', { batch_no: 'BM-1' }), object('b2', { batch_no: 'BM-2' })]],
      ['complaints', [object('c1', { meter: 'S2', account_no: 'A2' })]],
    ]);
    const out = reach(steps, plan, new Set([JSON.stringify('BM-1')]), populations);
    assert.deepEqual(out.reached.map((x) => [(x.type as { id: string }).id, x.ids]), [['meters', ['m1', 'm2']], ['complaints', ['c1']]],
      'not the register (it holds each batch once, describing it), and not back up through the batch from the meters');
  });
});

describe('a status still open (pure, 7 Dec 2026)', () => {
  test('the word alone or starting what a system says: awaiting parts, pending approval; never complete or closed', () => {
    assert.deepEqual(['open', 'Awaiting parts', 'pending approval', 'In progress', ' outstanding '].map(isOpenValue), [true, true, true, true, true]);
    assert.deepEqual(['complete', 'closed', 'cancelled', 'openness', 'not open'].map(isOpenValue), [false, false, false, false, false]);
  });
});

describe('lateness that is about its subject (pure)', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
  const record = (id: string, by: string, at: number, late: number) => ({ id, values: { by, due: day(at - late), done: day(at) } }) as never;
  const roles = { planned: 'due', actual: 'done', by: ['by'] };

  test('one supplier\'s few late deliveries among many on time are raised: they carry a large share of all the lateness', () => {
    const rows: never[] = [];
    // Seven suppliers delivering through the year a day or three late; s2 on time early on, then four deliveries late lately.
    for (let i = 0; i < 35; i++) rows.push(record(`d${i}`, `s${[0, 1, 3, 4, 5, 6, 7][i % 7]}`, Math.round(i * 10.3), i % 5 === 0 ? 3 : 1));
    rows.push(record('s2-early', 's2', 50, 1));
    for (const [n, at, late] of [[1, 300, 11], [2, 320, 12], [3, 340, 13], [4, 355, 11]] as const) rows.push(record(`s2-late-${n}`, 's2', at, late));
    const found = scanPure('late_against_plan', rows, roles, day(400));
    assert.deepEqual(found.map((f) => (f.extra as { scan: { example: string } }).scan.example), ['s2-early'], 'only s2, whose late deliveries are most of the lateness lately');
  });

  test('assets lightly late under a contractor late everywhere are not raised one by one', () => {
    const rows: never[] = [];
    // Every asset's work orders lately two to twelve days late, much as everyone's: none stands out, none carries much of it.
    for (let i = 0; i < 400; i++) rows.push(record(`w${i}`, `a${i % 60}`, i, i > 300 ? 2 + ((i * 7) % 11) : (i % 4)));
    assert.deepEqual(scanPure('late_against_plan', rows, roles, day(500)), []);
  });
});
