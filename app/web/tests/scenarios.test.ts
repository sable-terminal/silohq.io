// Scenarios in a real browser (spec 39; W10), on the recognition cell (suppliers, their orders,
// deliveries and notes). An admin proposes edges from the model's links and confirms one with a
// kind, a lead time and a reason; saves a failure scenario on named suppliers; runs it: the orders
// are reached through the confirmed edge, and where a path meets an edge nobody confirmed, the
// walk stops there and says so rather than routing around it. A branch opens with its label. No
// script or style is blocked anywhere.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createBranch } from '../../server/src/contracts/simulation/branch.contract.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as simulationService } from '../../server/src/routes/simulation/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];

describe('Simulations in a browser (spec 39)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    r = await startRecognitionCell([
      { definition: compileService, name: 'compile' },
      { definition: simulationService, name: 'simulation' },
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      { definition: createGatewayService(), name: 'gateway', env: gateway.env },
    ]);
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/simulations/?tab=graph`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/simulations/graph/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  const toast = (text: string | RegExp) => page.getByRole('status').filter({ hasText: text }).first();
  let scenarioUrl = '';

  test('edges proposed from the model are never live until a person confirms one with a kind, a lead time and a reason', async () => {
    await page.getByRole('button', { name: 'Propose dependencies from the model\'s links' }).click();
    await toast(/^3 dependencies proposed from the model's links/).waitFor();
    const edge = page.getByRole('list', { name: 'Dependencies' }).getByRole('listitem').filter({ hasText: /order depends on Supplier/i });
    const confirm = edge.getByRole('form', { name: 'Confirm the dependency' });
    await confirm.getByLabel('Lead time', { exact: true }).fill('5');
    await confirm.getByLabel('Why', { exact: true }).fill('as we run it');
    await confirm.getByRole('button', { name: 'Confirm' }).click();
    await toast('Confirmed: it is now walked.').waitFor();
    await page.getByRole('tab', { name: 'Confirmed' }).click();
    await page.getByText('Changed once since it was started.').waitFor();
    await page.getByRole('list', { name: 'Dependencies' }).getByRole('listitem').filter({ hasText: /order depends on Supplier/i }).getByRole('button', { name: 'Revise' }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a failure simulation on named suppliers, run: orders reached through the confirmed edge; the walk stops at edges nobody confirmed', async () => {
    await page.goto(`${origin}/simulations/?tab=new`);
    const dialog = page.getByRole('dialog', { name: 'New simulation' });
    await dialog.getByLabel('Name', { exact: true }).fill('Suppliers fail');
    await dialog.getByLabel('What fails').selectOption({ label: 'Suppliers' });
    const which = dialog.getByRole('group', { name: /^Which/ });
    await which.getByRole('checkbox').first().waitFor();
    for (const box of await which.getByRole('checkbox').all()) await box.check();
    await dialog.getByRole('button', { name: 'Save the simulation' }).click();
    await page.waitForURL(/\/simulations\/list\/\?scenario=/);
    await page.getByRole('button', { name: 'Run it', exact: true }).click();
    const scenario = page.getByRole('article', { name: 'Suppliers fail' });
    const reached = scenario.getByRole('table', { name: 'Reached through hard dependencies only' });
    await reached.waitFor();
    assert.equal(await reached.getByRole('row').filter({ hasText: /^order/i }).count(), 4, 'every order of a failing supplier');
    // Walkthrough, 6 Dec 2026: each reached object by its name, read as the person, and the path as what it passed through.
    await reached.getByRole('link', { name: /^o[1-4]$/ }).first().waitFor();
    for (let i = 0; i < 50 && await reached.getByText(/^[A-Za-z]+ [0-9a-f]{8}$/).count() > 0; i++) await page.waitForTimeout(200);
    assert.equal(await reached.getByText(/^[A-Za-z]+ [0-9a-f]{8}$/).count(), 0, 'no object named by the start of its id, once each is read');
    assert.ok(await reached.getByText(/^Suppliers? → Orders?$/).count() >= 1, 'reached through: supplier, then order');
    const stopped = scenario.getByRole('table', { name: 'Where the walk stopped' });
    assert.ok(await stopped.getByRole('row').filter({ hasText: 'a dependency on the path is not confirmed' }).count() >= 1, 'stopped and said so, never routed around');
    await scenario.getByRole('table', { name: 'Runs' }).getByRole('row').nth(1).waitFor();
    await shot(page, 'scenarios-run');
    assert.deepEqual(problems, []);
  });

  test('run again, the two runs compare; a branch opens with the label every overlay and export carries, nothing staged until an Action is', async () => {
    await page.getByRole('button', { name: 'Run it again' }).click();
    // Background work (4 Dec 2026): charged as it is asked for, walked after; the runs are read again once it has ended.
    await toast(/^Running it/).waitFor();
    const runs = page.getByRole('table', { name: 'Runs' });
    await runs.getByRole('row').nth(2).waitFor();
    await runs.getByText('Running', { exact: true }).waitFor({ state: 'detached' });
    const options = await page.getByLabel('Compare', { exact: true }).locator('option').allInnerTexts();
    assert.equal(options.length, 3, 'a placeholder and both runs');
    await page.getByLabel('Compare', { exact: true }).selectOption({ index: 2 });
    await page.getByLabel('With', { exact: true }).selectOption({ index: 1 });
    await page.getByRole('status').filter({ hasText: /entered the affected set and \d+ left it, because the data moved/ }).waitFor();

    scenarioUrl = page.url();
    await page.getByRole('button', { name: 'Open a branch' }).click();
    const opening = page.getByRole('dialog', { name: 'Open a branch' });
    await opening.getByLabel('Name', { exact: true }).fill('Switch suppliers');
    await opening.getByRole('button', { name: 'Open the branch' }).click();
    await page.waitForURL(/\/simulations\/branches\/\?branch=/);
    await page.getByRole('heading', { name: 'Switch suppliers' }).waitFor();
    await page.getByText(/^0 clean, 0 conflicted/).waitFor();
    await page.getByText(/Nothing staged yet/).waitFor();
    await page.getByRole('button', { name: 'Stage an Action' }).waitFor();
    await shot(page, 'scenarios-branch');
    assert.deepEqual(problems, []);
  });

  test('the possible responses side by side (ENG-562): against no response, simulated when asked, and said plainly when no metric prices them', async () => {
    // A second response, opened by no page yet.
    const scenarioId = new URL(scenarioUrl).searchParams.get('scenario')!;
    await r.gateway.call(createBranch, { body: { name: 'Hold stock', from: { kind: 'scenario', scenarioId }, retentionDays: 0 } as never }, r.cell.as(r.root));
    await page.goto(scenarioUrl);
    const compared = page.getByRole('region', { name: 'Possible responses compared' });
    const table = compared.getByRole('table');
    await table.getByRole('columnheader', { name: /Hold stock/ }).waitFor();
    await table.getByRole('columnheader', { name: 'No response' }).waitFor();
    const reached = table.getByRole('row', { name: /^Reached/ });
    const cells = async () => (await reached.getByRole('cell').allInnerTexts()).map((t) => t.trim());
    // ENG-821: the opening its branch page began may still be walking when the page is left: the comparison says it is
    // being simulated, and shows what it reaches once done, never "Not simulated".
    await reached.getByRole('cell').nth(1).filter({ hasText: /^(\d+|Being simulated…)$/ }).waitFor();
    await reached.getByRole('cell').nth(1).filter({ hasText: /^\d+$/ }).waitFor({ timeout: 60_000 });
    const [baseline, switched, held] = await cells();
    assert.match(baseline!, /^\d+$/, 'the simulation\'s own latest run, counted');
    // Its branch page opened Switch suppliers; nothing is staged, so it reaches what the scenario does.
    assert.equal(switched, baseline);
    assert.equal(held, 'Not simulated');
    await compared.getByText(/No metric is about what these responses change/).waitFor();
    // Simulating it: charged as a re-run, and counted from its opening as stored.
    await table.getByRole('columnheader', { name: /Hold stock/ }).getByRole('button', { name: 'Simulate' }).click();
    await toast(/^Hold stock simulated/).waitFor();
    await table.getByRole('columnheader', { name: /Hold stock/ }).getByRole('button', { name: 'Simulate' }).waitFor({ state: 'detached' });
    assert.deepEqual(await cells(), [baseline, baseline, baseline]);
    await shot(page, 'scenarios-responses');
    assert.deepEqual(problems, []);
  });
});
