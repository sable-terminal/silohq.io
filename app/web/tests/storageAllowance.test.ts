// Data Silo storage on the billing page, in a real browser (ENG-682; Tommy, 20 December 2026): the allowance Silo
// recorded from the signed contract, the storage used against it, a warning past 80%, and "Add more storage", which
// asks Silo for a quote and charges nothing. The allowance and the measurement are written as the admin portal and
// metering would write them. No script or style is blocked.
//
// Data Silo compute beside it (ENG-692; Tommy, 22 December 2026, D-16): the starting allowance used up, said plainly
// with what stops, and "Add more compute" asking for a quote.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createBillingService } from '../../server/src/routes/billing/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { inTx, uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

const TIB = 1024 ** 4;
let cell: ConnectCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];

describe('Storage on the billing page (ENG-682; D-59: every store)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createBillingService({ sweep: false }), 'billing', 'test_billing', {
      PAYMENTS_API_URL: 'http://127.0.0.1:1', PAYMENTS_API_KEY: 'sk_test_fake_key_1234', PAYMENTS_WEBHOOK_SECRET: 'whsec_test_secret_5678',
    });
    // What the shell reads, as the settings test starts it.
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    // As the admin portal records it from the contract, and as metering records the Data Silo's measurement: 85% used.
    const operator = uuidv7();
    await cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, 'Ops', 'sc', true, false, 'active')`, [operator, `sub-${operator}`]);
    await cell.migrate.query(`insert into billing.storage_allowances (id, organisation_id, allowance_bytes, effective_from, contract_reference, reason, set_by)
      values ($1, $2, $3, now()::date - 1, 'SILO-CT-0042', 'signed contract', $4)`, [uuidv7(), cell.org, 2_000_000_000_000, operator]);
    const silo = uuidv7();
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, created_by)
       values ($1, $2, 'capture', 'Warehouse', 'The business', 365, 'europe-west2', $3)`, [silo, cell.org, root.membershipId]));
    await cell.migrate.query(`insert into billing.storage_measurements (id, organisation_id, silo_id, store, bytes_held, provider_cost, period, measured_at)
      values ($1, $2, $3, 'data_silo', $4, 0, to_char(now(), 'YYYY-MM'), now())`, [uuidv7(), cell.org, silo, 1_700_000_000_000]);
    // A Data Silo, and as metering records its runs: the starting three hours used, with no allowance from the contract yet.
    const warehouse = uuidv7();
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `insert into siloes.siloes (id, organisation_id, kind, name, purpose, retention_days, location, status, store_ref, created_by)
       values ($1, $2, 'warehouse', 'Data Silo', 'The business', 365, 'europe-west2', 'provisioning', 'acme_ds', $3)`, [warehouse, cell.org, root.membershipId]));
    await cell.migrate.query(`insert into siloes.warehouse_projects (id, organisation_id, silo_id, dataset, location, data_silo_database, data_silo_vault, status, provisioning_step, created_by)
      values ($1, $2, $3, 'acme_ds', 'europe-west2', 'acme_ds', 'acme_ds', 'active', 'backfill_started', $4)`, [uuidv7(), cell.org, warehouse, root.membershipId]);
    await cell.migrate.query(`insert into billing.compute_usage (id, organisation_id, kind, source_id, membership_id, elapsed_ms, started_at, finished_at)
      values ($1, $2, 'statement', $3, $4, 10800000, now() - interval '3 hours', now())`, [uuidv7(), cell.org, uuidv7(), root.membershipId]);
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/settings/billing/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/settings/billing/`);
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  test('usage against the allowance from the contract, a warning past 80%, and more asked for as a quote, nothing charged', async () => {
    // D-59: everything Silo holds, every store, against the storage bought upfront; here the Data Silo alone holds any.
    const section = page.getByRole('region', { name: 'Storage', exact: true }).or(page.locator('section', { has: page.getByRole('heading', { name: 'Storage', exact: true }) })).first();
    await section.waitFor();
    await page.getByText('You are nearing the storage you bought').waitFor();
    await section.getByText('85%').waitFor();
    await section.getByText('SILO-CT-0042').waitFor();
    await section.getByRole('table', { name: 'Storage by store' }).getByRole('row').filter({ hasText: 'Data Silo' }).waitFor();
    await shot(page, 'billing-data-silo-storage');
    await section.getByRole('button', { name: 'Add more storage' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add more storage' });
    await dialog.getByText('Nothing is charged', { exact: false }).waitFor();
    await dialog.getByLabel('More storage (TB)').fill('1.5');
    await dialog.getByLabel('Anything Silo should know (optional)').fill('A new plant joins in March');
    await dialog.getByRole('button', { name: 'Ask for a quote' }).click();
    await page.getByText('Sent to Silo for a quote', { exact: false }).waitFor();
    await section.getByText('Waiting for Silo').waitFor();
    const [asked] = (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'select increase_bytes::text as more, status, note from billing.storage_quote_requests'))).rows as { more: string; status: string; note: string }[];
    assert.deepEqual([asked?.more, asked?.status, asked?.note], [String(Math.round(1.5 * TIB)), 'open', 'A new plant joins in March']);
    await shot(page, 'billing-data-silo-requested');
    assert.deepEqual(problems, []);
  });

  test('compute against the starting allowance: used up, what stops said plainly, and more asked for as a quote (ENG-692)', async () => {
    const section = page.locator('section', { has: page.getByRole('heading', { name: 'Data Silo compute' }) }).first();
    await section.waitFor();
    await page.getByText('Your Data Silo compute is used').waitFor();
    await page.getByText('New statements and loads are stopped until Silo raises your allowance', { exact: false }).waitFor();
    await section.getByText('100%').waitFor();
    await section.getByText('3 hours to start with, until Silo records yours from your contract').waitFor();
    await section.scrollIntoViewIfNeeded();
    await shot(page, 'billing-data-silo-compute-used');
    await section.getByRole('button', { name: 'Add more compute' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add more compute' });
    await dialog.getByText('Nothing is charged', { exact: false }).waitFor();
    await dialog.getByLabel('More compute (hours)').fill('20');
    await dialog.getByRole('button', { name: 'Ask for a quote' }).click();
    await page.getByText('Sent to Silo for a quote', { exact: false }).waitFor();
    await section.getByText('Waiting for Silo').waitFor();
    const [asked] = (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'select increase_seconds::text as more, used_seconds::text as used, allowance_seconds, status from billing.compute_quote_requests'))).rows as
      { more: string; used: string; allowance_seconds: string | null; status: string }[];
    assert.deepEqual([asked?.more, asked?.used, asked?.allowance_seconds, asked?.status], ['72000', '10800', null, 'open']);
    assert.deepEqual(problems, []);
  });
});
