// ENG-561: a finding's next step, and its fix followed from the finding, in a browser. A small plant is connected and
// scanned (one supplier delivering later and later); the AI FDE is running (the model a stand-in). From Findings, the
// finding says its next step ("Have it fixed"); asked from its drawer, the fix is followed there: the AI FDE's question
// answered, the build asked for, the figure it worked out checked, what it proposes accepted, and the finding fixed. Each
// step is said on the list and in the drawer as it changes; nothing is done from the AI FDE's own page.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { startEngagement } from '../../server/src/contracts/fde-orchestrator/engagement.contract.ts';
import { listUseCases } from '../../server/src/contracts/fde-orchestrator/useCase.contract.ts';
import { getManifest } from '../../server/src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../server/src/contracts/ontology/proposal.contract.ts';
import { runScan } from '../../server/src/contracts/recognition/detector.contract.ts';
import { loadConfig } from '../../server/src/config/index.config.ts';
import { openDatabases, type Databases } from '../../server/src/infra/postgres.infra.ts';
import { createServiceClient, type ServiceClient } from '../../server/src/infra/serviceClient.infra.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createFdeOrchestratorService } from '../../server/src/routes/fde-orchestrator/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as recognitionService } from '../../server/src/routes/recognition/index.route.ts';
import { service as searchService } from '../../server/src/routes/search/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as studioService } from '../../server/src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createOrchestrator } from '../../server/src/services/fde-orchestrator/orchestrator.service.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { doc, quiet } from '../../server/tests/services/connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

// Six suppliers deliver goods; SUP-02 has been delivering later and later.
const PARTIES = Array.from({ length: 6 }, (_, i) => ({ id: `SUP-0${i + 1}`, name: `Supplier ${i + 1}` }));
const day = (n: number) => new Date(Date.UTC(2026, 0, 5) + n * 86_400_000).toISOString().slice(0, 10);
const GOODS = Array.from({ length: 300 }, (_, i) => {
  const party = PARTIES[i % 6]!.id;
  const late = party === 'SUP-02' ? (i > 220 ? 8 + Math.floor((i - 220) / 6) : 0) : i % 7 === 0 ? 1 : 0;
  const promised = day(Math.floor(i * 330 / 300));
  return { id: `G-${1000 + i}`, party_code: party, promised_on: promised, received_on: day(Math.floor(i * 330 / 300) + late), line_value: 1000 + (i % 5) * 10 };
});

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
let databases: Databases;
let services: ServiceClient;
let orchestrator: ReturnType<typeof createOrchestrator>;
let engagementId = '';
let goods = { apiName: '', party: '', value: '' };
const problems: string[] = [];

const step = () => orchestrator.step(r.cell.org, engagementId);
const drawer = () => page.getByRole('dialog');
const nextStep = () => drawer().getByRole('region', { name: 'Next step' });
/** The next step the drawer says: its label, exactly. */
const stepIs = (label: string, timeout = 20_000) =>
  nextStep().locator('strong').filter({ hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }).waitFor({ timeout });
const fixingIt = () => drawer().locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Fixing it' }) });

describe('a finding\'s fix, followed from the finding (ENG-561)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    EXTRA_ROWS['/v1/parties'] = PARTIES;
    EXTRA_ROWS['/v1/goods'] = GOODS;
    r = await startRecognitionCell([
      { definition: recognitionService, name: 'recognition' },
      { definition: compileService, name: 'compile' },
      { definition: searchService, name: 'search' },
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      { definition: studioService, name: 'studio' },
      { definition: createFdeOrchestratorService({ schedule: false }), name: 'fde-orchestrator' },
      { definition: createGatewayService(), name: 'gateway', env: gateway.env },
    ], { bounds: { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: '2000', EXECUTOR_MAX_RESULT_ROWS: '5000' } });
    // Enterprise, as a countersigned contract leaves it: the AI FDE and the no-code builder.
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
    await r.cell.migrate.query('update billing.token_balances set purchased_remaining = 1000 where membership_id = $1', [r.root.membershipId]);

    // The plant, connected and understood; then scanned.
    const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: 'results' } });
    const f = (name: string, type = 'string') => ({ name, type, nullable: false });
    const connector = await r.gateway.call(createConnector, { body: { slug: 'plant', name: 'Plant', provider: 'Example', sourceRoute: 'visual' } }, r.keyed(r.root));
    await r.gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'plant', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: r.apiUrl }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [
        { name: 'parties', identifier: ['id'], source: rest('/v1/parties'), fields: [f('id'), f('name')] },
        { name: 'goods', identifier: ['id'], source: rest('/v1/goods'),
          fields: [f('id'), f('party_code'), f('promised_on', 'date'), f('received_on', 'date'), f('line_value', 'number')],
          relationships: [{ field: 'party_code', targetObject: 'parties', targetField: 'id', kind: 'foreign_key' }] },
      ],
    }) } }, r.keyed(r.root));
    let connection = await r.gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Plant', owningScopeId: r.cell.scopes['engineering']! } }, r.keyed(r.root));
    await r.gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, r.cell.as(r.root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await r.cell.passConformance(connection.id);
      connection = await r.gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, r.cell.as(r.root));
    }
    assert.equal((await r.gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, r.keyed(r.root))).outcome, 'applied');
    await r.gateway.call(runScan, {}, r.keyed(r.root));
    const manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const type = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === connection.id && c.sourceObject === 'goods'))!;
    const prop = (source: string) => type.properties.find((p) => p.apiName === source || p.apiName.replace(/_/g, '') === source.replace(/_/g, ''))!.apiName;
    goods = { apiName: type.apiName, party: prop('party_code'), value: prop('line_value') };

    // The AI FDE, its orchestrator stepped by the test.
    const config = loadConfig({
      SILO_ENV: 'test', SILO_SERVICE: 'expression-evaluator', SILO_CELL_ID: CELL_ID, SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk',
      SILO_HOSTING: 'gke', SILO_BUILD_TARGET: 'commercial', HTTP_HOST: '127.0.0.1', HTTP_PORT: '0', PG_CONTROL_URL: r.cell.h.url('test_app'),
    });
    databases = openDatabases(config.postgres, 'fde-orchestrator', ['control']);
    services = createServiceClient({ caller: 'fde-orchestrator', http: { ...config.http,
      serviceUrls: Object.fromEntries(Object.entries(r.cell.ports).map(([n, p]) => [n, `http://127.0.0.1:${p}`])) } });
    orchestrator = createOrchestrator({ databases, services, logger: quiet, cellId: CELL_ID, providerPrice: { inputPerMillion: 3, outputPerMillion: 15 } });
    engagementId = (await r.gateway.call(startEngagement, {
      body: { name: 'Fixes', goals: 'Fix what the scan finds', tokenBudget: 500, providerCostBudget: '25.00', rateLimits: { attemptsPerTask: 1 } },
    }, r.keyed(r.root))).id;

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/explorer/findings/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/explorer/findings/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    delete EXTRA_ROWS['/v1/parties'];
    delete EXTRA_ROWS['/v1/goods'];
    await browser?.close();
    services?.close();
    await databases?.close();
    await r?.close();
  });

  test('each finding says its next step; asked from the finding, the fix\'s question is answered there', async () => {
    const found = page.getByRole('list', { name: 'What Silo found' });
    const late = found.getByRole('listitem').filter({ hasText: /days late on average lately/ }).first();
    await late.getByRole('link', { name: 'Next: Have it fixed' }).waitFor({ timeout: 20_000 }).catch(async (e: unknown) => {
      throw new Error(`${String(e)}\n${(await page.locator('main').innerText()).slice(0, 2500)}\n${problems.join('\n')}`);
    });
    await late.getByRole('link', { name: 'Next: Have it fixed' }).click();
    await stepIs('Have it fixed');
    await shot(page, 'finding-next-step');

    r.modelReplies.push({
      summary: 'Late deliveries by supplier, to see who to talk to.', gaps: [],
      blocks: [{ block: 'aggregate', purpose: 'total late goods by supplier', uses: [goods.apiName, `${goods.apiName}.${goods.party}`, `${goods.apiName}.${goods.value}`] }],
      questions: [{ question: 'Which deliveries count as late?', purpose: 'Decides which goods are counted.', answerKind: 'choice', options: ['Any day late', 'More than a week late'], required: true }],
    });
    await nextStep().getByRole('button', { name: 'Have it fixed' }).click();
    await page.getByText(/Asked: the AI engineer is reading it/).waitFor();
    await stepIs('Being worked out');
    await step();
    await stepIs('Answer 1 question');
    const fixing = fixingIt();
    await fixing.getByText('Which deliveries count as late?').waitFor();
    await fixing.getByRole('radio', { name: 'More than a week late' }).check();
    await fixing.getByRole('button', { name: 'Answer', exact: true }).click();
    // ENG-626: what the fix must do (here, the person's own words as its goal), confirmed before anything is built.
    await stepIs('Confirm what it must do (1)');
    await fixing.getByText('REQ-001').waitFor();
    await shot(page, 'finding-fix-requirements');
    await fixing.getByRole('button', { name: 'Confirm it' }).click();
    await stepIs('Build the fix');
    await shot(page, 'finding-fix-ready');
    assert.deepEqual(problems, []);
  });

  test('built from there: the figure it worked out is checked, what it proposes accepted, and the finding is fixed', async () => {
    // ENG-627: the assurance AI first (it finds nothing missing and writes no test), then the build.
    r.modelReplies.push({ depth: [{ dimension: 'functional_depth', adequate: true, note: 'The value of late goods by supplier is what was asked.' }], tests: [] });
    r.modelReplies.push({ pipelines: [{
      name: 'Goods value by supplier', purpose: 'The value of goods from each supplier',
      inputs: [{ id: 'goods', objectType: goods.apiName, properties: [goods.party, goods.value] }],
      steps: [{ op: 'aggregate', by: [goods.party], measures: [{ as: 'total', fn: 'sum', column: goods.value }] }],
      figures: [{ measure: 'the value of goods in all', fn: 'sum', column: 'total' }],
    }] });
    await nextStep().getByRole('button', { name: 'Build the fix' }).click();
    await stepIs('Being built');
    // The independent checks written, the build, the independent checks run: the orchestrator stepped until it asks.
    for (let i = 0; i < 8; i++) {
      const fix = (await r.gateway.call(listUseCases, { params: { engagementId } }, r.cell.as(r.root))).useCases[0]!;
      if (['confirming', 'failed', 'blocked', 'asking'].includes(fix.status)) {
        assert.equal(fix.status, 'confirming', fix.failure ?? JSON.stringify(fix.requirements.map((x) => [x.ref, x.status, x.reason])));
        break;
      }
      await step();
    }
    // The figure it worked out, and (its goal being the person's own words) whether what it built does it.
    await stepIs('Check what it built (2)').catch(async (e: unknown) => {
      throw new Error(`${String(e)}\n${(await nextStep().innerText().catch(() => '')).slice(0, 500)}\n${(await fixingIt().innerText().catch(() => '')).slice(0, 1500)}`);
    });
    const fixing = fixingIt();
    await fixing.getByRole('button', { name: 'Yes, that is right' }).click();
    await fixing.getByRole('button', { name: 'Yes, it does this' }).click();
    await stepIs('Being built');
    await step();
    await stepIs('Decide the fix (1)');
    await shot(page, 'finding-fix-decide');
    await fixing.getByRole('listitem').filter({ hasText: 'Goods value by supplier' }).getByRole('button', { name: 'Accept' }).click();
    await stepIs('Fixed');
    await fixing.getByText('Accepted', { exact: true }).waitFor();

    // The list says it too, quietly: nothing is left for the reader to do.
    await page.keyboard.press('Escape');
    const late = page.getByRole('list', { name: 'What Silo found' }).getByRole('listitem').filter({ hasText: /days late on average lately/ }).first();
    await late.getByRole('link', { name: 'Fixed' }).waitFor();
    await shot(page, 'findings-fixed');
    assert.deepEqual(problems, []);
  });

  test('put off from the finding until a date or sooner if it gets worse: gone until then, kept by the next scan, back when it got worse (ENG-609)', async () => {
    const lateIn = () => page.getByRole('list', { name: 'What Silo found' }).getByRole('listitem').filter({ hasText: /days late on average lately/ });
    await lateIn().first().getByRole('link', { name: /days late on average lately/ }).click();
    const you = drawer().locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'For you' }) });
    await you.getByRole('button', { name: 'Put off' }).click();
    const putOff = page.getByRole('dialog', { name: 'Put it off for you' });
    await putOff.getByLabel('Bring it back').selectOption('week');
    assert.equal(await putOff.getByLabel('Sooner, if it gets worse').isChecked(), true, 'sooner if worse, unless the person says not');
    await shot(page, 'finding-put-off');
    await putOff.getByRole('button', { name: 'Put it off' }).click();
    await page.getByText(/^Put off until \d+ \w+ \d{4}, or sooner if it gets worse, for you$/).waitFor();
    await you.getByText(/^put off until \d+ \w+ \d{4}, or sooner if it gets worse$/).waitFor();
    await page.keyboard.press('Escape');
    await lateIn().first().waitFor({ state: 'detached' });

    // The next scan states it afresh: still put off for them.
    await r.gateway.call(runScan, {}, r.keyed(r.root));
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Findings' }).waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(await lateIn().count(), 0, 'kept put off by the next scan');

    // Three times as late (this plant names no currency, so its size is how late, on how many): back, saying why.
    const was = new Map(GOODS.map((g) => [g.id, g.received_on]));
    for (const g of GOODS) {
      const late = (Date.parse(g.received_on) - Date.parse(g.promised_on)) / 86_400_000;
      if (g.party_code === 'SUP-02' && late > 0) g.received_on = new Date(Date.parse(g.promised_on) + late * 3 * 86_400_000).toISOString().slice(0, 10);
    }
    try {
      await r.gateway.call(runScan, {}, r.keyed(r.root));
      await page.reload();
      const back = lateIn().first();
      await back.getByText('Back: it got worse').waitFor();
      await back.getByRole('link', { name: /days late on average lately/ }).click();
      await drawer().getByText(/^You put it off on \d+ \w+ \d{4} until \d+ \w+ \d{4}, or sooner if it got worse\. Since then it has grown from [\d,.]+ to [\d,.]+, by Silo's measure of its size: more than a quarter, so it is back\.$/).waitFor();
      await you.getByText('Not decided').waitFor();
      await shot(page, 'finding-back-again');
    } finally {
      for (const g of GOODS) g.received_on = was.get(g.id)!;
    }
    assert.deepEqual(problems, []);
  });
  test('ENG-763: the AI engineer, in Apps and tools: started with a name and what to build; its kind and the month\'s limit said, never asked; its steps in order; its limit on Tokens and allowances', async () => {
    await page.goto(`${origin}/connect/fde/`);
    await page.waitForURL(`${origin}/studio/engineer/`);
    await page.getByRole('heading', { level: 1, name: 'AI engineer' }).waitFor();
    await page.getByRole('button', { name: 'Give it work' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/Enterprise: paid from your contract/).waitFor();
    await dialog.getByText(/within the AI engineer's monthly limit/).waitFor();
    assert.equal(await dialog.getByRole('textbox').count(), 2, 'two things asked: a name, and what to build or improve');
    assert.equal(await dialog.getByText(/Kind of engagement|Token budget|Model cost budget/).count(), 0, 'no kind and no budget to choose');
    await shot(page, 'ai-engineer-start');
    await dialog.getByLabel('Name').fill('Late orders');
    await dialog.getByLabel('What should it build or improve?').fill('See which suppliers deliver late, and tell the buyers.');
    await dialog.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Late orders' }).waitFor();
    const titles = await page.getByRole('heading', { level: 3, name: /^\d\. / }).allInnerTexts();
    assert.deepEqual(titles.map((t) => t.replace(/\s*\(optional\)/, '')), ['1. Systems ready', '2. Actions', '3. Apps', '4. Checks and detectors', '5. Simulations', '6. Hand-over']);
    await page.getByText('Step 1 of 6, Systems ready').first().waitFor();

    // The orchestrator's next look: a system is connected, so that check passes on its own.
    const id = new URL(page.url()).searchParams.get('engagement')!;
    await orchestrator.step(r.cell.org, id);
    await page.reload();
    await page.getByText('A system is connected', { exact: true }).waitFor();
    await page.getByText('Every system Silo found is in or out of scope: being checked').waitFor();
    // The next: Silo lists the systems it found, each waiting for someone to put it in or out of scope.
    await orchestrator.step(r.cell.org, id);
    await page.reload();
    await page.getByText('Every system Silo found is in or out of scope: not yet').waitFor();
    await shot(page, 'ai-engineer-steps');

    await page.goto(`${origin}/settings/tokens/`);
    await page.getByRole('heading', { name: 'AI engineer' }).waitFor();
    await page.getByLabel('Monthly limit (£)').fill('250');
    await page.getByRole('button', { name: 'Save the limit' }).click();
    await page.getByText('Monthly limit set to £250.00').waitFor();
    await page.getByText(/of £250\.00/).first().waitFor();
    await shot(page, 'ai-engineer-settings');
    assert.deepEqual(problems, []);
  });
});
