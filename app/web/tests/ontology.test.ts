// Ontology in a real browser (spec 21, 25, 33.3; U9), on the recognition cell: suppliers held in
// a CRM and an ERP. The model shows a type's systems, each property's mapping per system and its
// match key, and its links. An editor proposes a change on a branch; an admin who is not its
// author reviews its diff and impact, approves and merges it, and main has a new version. An
// element is deprecated with a replacement date at least thirty days ahead. No script or style is
// blocked anywhere.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { putLinkType, putSharedProperty } from '../../server/src/contracts/ontology/element.contract.ts';
import { getManifest } from '../../server/src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../server/src/contracts/ontology/proposal.contract.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createSchedulerService } from '../../server/src/routes/scheduler/index.route.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];

describe('Ontology in a browser (spec 33.3)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    r = await startRecognitionCell([
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      // Metrics are worked out by compile (D423).
      { definition: compileService, name: 'compile' },
      // A metric is watched by a Cron (D423).
      { definition: createSchedulerService(), name: 'scheduler' },
      { definition: createGatewayService(), name: 'gateway', env: gateway.env },
    ]);
    // The editor proposes an additive change on a branch of their own.
    const branch = await r.gateway.call(openBranch, { body: { name: 'regions' } }, r.keyed(r.editor));
    await r.gateway.call(putSharedProperty, { params: { branchId: branch.id, apiName: 'sales_region' }, body: { displayName: 'Sales region', dataType: 'string', typeParams: {} } }, r.keyed(r.editor));
    await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Add a sales region', description: 'One region property every type can share.' } }, r.keyed(r.editor));

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/ontology/model/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/ontology/model/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  test('a type held in two systems: each property\'s mapping per system, its match key, its links', async () => {
    await page.getByRole('navigation', { name: 'Elements' }).getByRole('link', { name: 'Supplier', exact: true }).click();
    await page.getByRole('heading', { level: 2, name: /^Supplier/ }).waitFor();
    await page.getByText(/Across systems, matched on Registration/).waitFor();
    const properties = page.getByRole('table', { name: 'Properties of Supplier' });
    const name = properties.getByRole('row').filter({ hasText: /^Name/ });
    assert.match(await name.innerText(), /suppliers\.name/);
    assert.match(await name.innerText(), /vendors\.vendor_name/);
    assert.match(await properties.getByRole('row').filter({ hasText: 'Registration' }).innerText(), /match key/i);
    await page.getByText(/Orders → Order/).waitFor();
    await shot(page, 'ontology-model');
    assert.deepEqual(problems, []);
  });

  test('a proposal reviewed by an admin who is not its author: its changes and impact; approved and merged into a new main version', async () => {
    // Proposals, branches and versions are one history (ENG-563).
    await page.getByRole('navigation', { name: 'Organisation model sections' }).getByRole('link', { name: 'History', exact: true }).click();
    await page.getByRole('table', { name: 'Model history' }).getByRole('link', { name: 'Add a sales region' }).click();
    await page.getByRole('heading', { level: 1, name: 'Add a sales region' }).waitFor();
    const changes = page.getByRole('table', { name: 'Changes' });
    await changes.waitFor();
    assert.match(await changes.getByRole('row').filter({ hasText: 'sales_region' }).innerText(), /New[\s\S]*Adds only/);
    await page.getByRole('heading', { level: 2, name: 'Impact' }).waitFor();
    // Approving applies it in the same step, as the admin may change the model.
    await page.getByRole('button', { name: 'Approve and apply', exact: true }).click();
    await page.getByText(/^Approved and applied: the model is now version \d+/).waitFor();
    // The new version is the live one, in the history, filtered to versions.
    await page.getByRole('navigation', { name: 'Organisation model sections' }).getByRole('link', { name: 'History', exact: true }).click();
    await page.getByLabel('Show').selectOption('version');
    await page.getByRole('table', { name: 'Model history' }).getByRole('row').filter({ hasText: 'Live' }).filter({ hasText: 'A merged proposal' }).waitFor();
    await shot(page, 'ontology-history');
    assert.deepEqual(problems, []);
  });

  test('the shared property is in the model, and is deprecated no earlier than thirty days ahead', async () => {
    await page.getByRole('navigation', { name: 'Organisation model sections' }).getByRole('link', { name: 'Types and links', exact: true }).click();
    await page.getByRole('navigation', { name: 'Elements' }).getByRole('link', { name: 'Sales region' }).click();
    await page.getByRole('button', { name: 'Deprecate', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Deprecate Sales region' });
    const date = dialog.getByLabel('Retire no earlier than');
    const min = await date.getAttribute('min');
    assert.ok(min !== null && Date.parse(min) - Date.now() > 29 * 86_400_000, 'the earliest retirement is thirty days ahead');
    await dialog.getByRole('button', { name: 'Deprecate', exact: true }).click();
    await page.getByRole('navigation', { name: 'Elements' }).getByText('Deprecated').waitFor();
    assert.deepEqual(problems, []);
  });

  test('metrics (D423): none at first; one defined in words, applied at once by an admin, shown against its target, watched, and on Home', async () => {
    await page.getByRole('navigation', { name: 'Organisation model sections' }).getByRole('link', { name: 'Metrics', exact: true }).click();
    await page.getByRole('heading', { name: 'No metrics yet' }).waitFor();
    await page.getByRole('button', { name: 'New metric' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New metric' });
    await dialog.getByLabel('Name', { exact: true }).fill('Top rated share');
    await dialog.getByLabel('It is about').selectOption({ label: 'Suppliers' });
    const counting = dialog.getByRole('group', { name: 'Counting those where' });
    await counting.getByLabel('Property').selectOption({ label: 'Rating' });
    await counting.getByLabel('Is').selectOption({ label: 'is at least' });
    await counting.getByLabel('Value').fill('50');
    await dialog.getByLabel('Better when it is').selectOption({ label: 'Higher' });
    await dialog.getByLabel('Target (optional)').fill('50');
    await dialog.getByRole('button', { name: 'Define it' }).click();
    await page.getByText('Top rated share is defined: Ask, apps, Home\'s scan and Crons can use it now').waitFor();
    // One of twelve suppliers rates 50 or more: 8.3%, against at least half.
    const card = page.getByRole('article', { name: 'Top rated share' });
    await card.getByText('8.3%', { exact: true }).waitFor();
    await card.getByText('Off target (at least 50%)', { exact: true }).waitFor();
    await card.getByText('The share of suppliers where Rating is at least 50. Higher is better.').waitFor();
    await shot(page, 'ontology-metrics');

    // Watched: a daily Cron of the person's own, which says what it watches in words.
    await card.getByRole('button', { name: 'Tell me when it goes off target' }).click();
    const watching = page.getByRole('status').filter({ hasText: 'Watching Top rated share: you will be told on Home when it goes off target (checked every day at 09:00)' });
    await watching.waitFor();
    await watching.getByRole('button', { name: 'Open the Cron' }).click();
    const cron = page.getByRole('dialog', { name: 'Top rated share off target' });
    await cron.getByText('When Top rated share goes off target', { exact: true }).waitFor();
    await cron.getByText('No question: its condition reads what it names', { exact: true }).waitFor();
    await shot(page, 'ontology-metric-cron');

    // Home's scan lists it, off target, and opens it on the Metrics page.
    await page.goto(`${origin}/`);
    const row = page.getByRole('list', { name: 'Waiting on you' }).getByRole('listitem').filter({ hasText: 'Top rated share is 8.3%' });
    await row.getByText('Off target (at least 50%) · checked by Silo\'s scan').waitFor({ timeout: 60_000 });
    await shot(page, 'ontology-metric-home');
    await row.getByRole('link', { name: 'Top rated share is 8.3%' }).click();
    await page.waitForURL(/\/ontology\/metrics\/\?metric=/);
    await page.getByRole('article', { name: 'Top rated share' }).getByText('8.3%', { exact: true }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('link properties (D424): a link\'s own property on the link\'s page, kept by its editor, and beside each object it reaches', async () => {
    // Each order holds how many units it is for, beside the supplier's key: the link's own property, read there.
    const branch = await r.gateway.call(openBranch, { body: { name: 'units' } }, r.keyed(r.editor));
    await r.gateway.call(putLinkType, {
      params: { branchId: branch.id, apiName: 'supplier_orders' },
      body: { forwardName: 'Orders', reverseName: 'Supplier', from: 'supplier', to: 'order', cardinality: 'one_to_many',
        routes: [{ connectionId: r.crm, sourceObject: 'orders', foreignKeyField: 'supplier_id', referencedField: 'id', origin: 'declared_fk' }], defaultRoute: 0,
        properties: [{ apiName: 'units', displayName: 'Units', dataType: 'integer', fields: [{ route: 0, field: 'units' }] }] },
    }, r.keyed(r.editor));
    const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Units on orders' } }, r.keyed(r.editor));
    await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
    await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
    const manifest = await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root));
    const link = manifest.linkTypes.find((l) => l.apiName === 'supplier_orders')!;

    await page.goto(`${origin}/ontology/model/?element=${link.id}`);
    const own = page.getByRole('table', { name: 'Its own properties' });
    await own.getByRole('row').filter({ hasText: 'Units' }).getByText('orders.units').waitFor();
    await shot(page, 'ontology-link-properties');
    // Its editor, on a branch, opens with the property as it is, so saving the link keeps it.
    const editing = await r.gateway.call(openBranch, { body: { name: 'look at orders' } }, r.keyed(r.root));
    await page.goto(`${origin}/ontology/model/?branch=${editing.id}&element=${link.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Orders' });
    assert.equal(await editor.getByLabel('Property name').inputValue(), 'Units');
    assert.equal(await editor.getByLabel('Its type').inputValue(), 'integer');
    assert.equal(await editor.getByLabel('Field in orders').inputValue(), 'units');
    await shot(page, 'ontology-link-property-editor');
    await editor.getByRole('button', { name: 'Cancel' }).click();

    // Beside each order Acme placed: o1 for 4 units, o2 for 3.
    const supplier = manifest.objectTypes.find((t) => t.apiName === 'supplier')!;
    await page.goto(`${origin}/explorer/object/?type=${supplier.id}&connection=${r.crm}&ref=s01`);
    const links = page.locator('#links');
    await links.getByText('· Units 4').waitFor({ timeout: 60_000 });
    await links.getByText('· Units 3').waitFor();
    await shot(page, 'object-link-values');
    assert.deepEqual(problems, []);
  });

  test('the ontology as an API (D425): an API client made, then used from code or an AI agent: the typed SDK downloaded, the agent\'s configuration shown', async () => {
    await page.goto(`${origin}/settings/principals/`);
    await page.getByRole('button', { name: 'New automation' }).first().click();
    const making = page.getByRole('dialog', { name: 'New service principal' });
    await making.getByLabel('Kind').selectOption({ label: 'An API client' });
    await making.getByLabel('Name').fill('Supplier agent');
    await making.getByRole('button', { name: 'Make it' }).click();
    await page.getByText('Its secret, shown this once').waitFor();
    const row = page.getByRole('table', { name: 'Automations' }).getByRole('row').filter({ hasText: 'Supplier agent' });
    await row.getByRole('button', { name: 'Supplier agent actions' }).click();
    await page.getByRole('menuitem', { name: 'Use from code or an AI agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'Use Supplier agent from code or an AI agent' });
    // Typed to the model as this person sees it: suppliers and their ratings, the link to orders and its units.
    const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download silo.ts' }).click()]);
    assert.equal(download.suggestedFilename(), 'silo.ts');
    const source = readFileSync((await download.path())!, 'utf8');
    assert.match(source, /"supplier": \{/);
    assert.match(source, /"rating": number \| null;/);
    assert.match(source, /"supplier_orders": \{ from: "supplier"; to: "order"; properties: \{/);
    await page.getByRole('status').filter({ hasText: 'Saved silo.ts: typed to the model as you see it now' }).waitFor();
    const config = JSON.parse(await dialog.getByLabel('MCP configuration').innerText()) as { mcpServers: { silo: { command: string; args: string[]; env: Record<string, string> } } };
    assert.deepEqual([config.mcpServers.silo.command, config.mcpServers.silo.args[1]], ['node', 'mcp']);
    assert.match(config.mcpServers.silo.env['SILO_CLIENT_ID']!, /^[0-9a-f-]{36}$/);
    await shot(page, 'settings-developer-use');
    assert.deepEqual(problems, []);
  });
});
