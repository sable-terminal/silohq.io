// Their own data in a browser (each person's own model, stage 5; docs/siloPersonalModel.doc.md): a member adds a
// spreadsheet from Your model, opens it in Explore as a kind of thing of theirs, and removes it.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { setSiloesEnabled } from '../../server/src/contracts/siloes/siloes.contract.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createFilesService } from '../../server/src/routes/files/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createImportLoaderService } from '../../server/src/routes/import-loader/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createSiloesImportService } from '../../server/src/routes/siloes-import/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createSiloStore } from '../../server/src/services/connect-runtime/siloStore.service.ts';
import { inTx } from '../../server/tests/db/harness.helper.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { createFakeBigQuery } from '../../server/tests/services/warehouse.helper.ts';
import { freePort } from '../../server/tests/services/writeback.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];

describe('their own data in a browser (stage 5)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    const store = createMemoryStore();
    const bq = createFakeBigQuery();
    const env = {
      BIGQUERY_PROJECT_ID: 'silo-test-proj', BIGQUERY_LOCATION: 'europe-west2', SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20',
      SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02', SILOES_PURGE_POLL_SECONDS: '1', SILOES_IMPORT_PROCESS_SECONDS: '1', SILOES_TEXT_SECONDS: '1',
      SILOES_CAPTURE_DRAIN_SECONDS: '1', SILOES_RETENTION_SWEEP_SECONDS: '604800', OBJECT_STORE: 's3', OBJECT_BUCKET_SILOES: 'silo-test-siloes',
      OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
    };
    const filesPort = await freePort();
    const big = { HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024) };
    r = await startRecognitionCell([
      { definition: compileService, name: 'compile' },
      { definition: approvalsService, name: 'approvals' },
      { definition: createImportLoaderService({ bigQuery: bq }), name: 'import-loader', env },
      { definition: createSiloesCaptureService({ store }), name: 'siloes-capture', env: { ...env, SERVICE_URL_FILES: `http://127.0.0.1:${filesPort}` } },
      { definition: createSiloesImportService({ store }), name: 'siloes-import', env: { ...env, ...big } },
      { definition: createFilesService({ store, mediaSyncs: false }), name: 'files', env: { ...env, ...big, HTTP_PORT: String(filesPort) } },
      { definition: createWorkspaceService({ sweep: false }), name: 'workspace', env: big },
      { definition: createGatewayService(), name: 'gateway', env: { ...gateway.env, ...big } },
    ], { siloStore: createSiloStore(bq, 'silo-test-proj') });
    await r.gateway.call(setSiloesEnabled, { body: { enabled: true } }, r.cell.as(r.root));
    await inTx(r.cell.app, { orgId: r.cell.org }, () => r.cell.app.query('update iam.organisations set storage_enabled = true where id = $1', [r.cell.org]));
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/account/model/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'viewer@acme.example');
    await page.waitForURL(`${origin}/account/model/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  test('a member adds a spreadsheet from Your model, opens it in Explore as theirs alone, and removes it', async () => {
    await page.getByText(/^None yet\. Add a spreadsheet or a document of your own/).waitFor();
    await page.getByRole('button', { name: 'Add a file' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add your own data' });
    await dialog.getByLabel('What is one row?').fill('Budget line');
    await dialog.getByLabel('Spreadsheet or document').setInputFiles({
      name: 'budget.csv', mimeType: 'text/csv', buffer: Buffer.from('item,amount,month\nTea,12.5,2026-11\nCoffee,30,2026-11\nPaper,8,2026-12\n'),
    });
    await shot(page, 'own-data-add');
    await dialog.getByRole('button', { name: 'Add it' }).click();
    await page.getByText(/^Budget line is yours to ask about and explore, seen by you alone/).waitFor({ timeout: 60_000 });
    const table = page.getByRole('table', { name: 'Your own data' });
    await table.getByRole('row', { name: /Budget lines.*budget\.csv.*Ready/ }).waitFor();
    await shot(page, 'own-data');

    // In Explore, a kind of thing of theirs, said so.
    await table.getByRole('link', { name: 'Budget lines' }).click();
    await page.getByText(/Your own data, from your spreadsheet Budget line: seen by you alone/).waitFor();
    await shot(page, 'own-data-explore');

    // Given to the organisation: someone they shared it with decides, so with nobody to decide it is refused, saying why.
    await page.goto(`${origin}/account/model/`);
    await table.getByRole('button', { name: 'Give to your organisation' }).click();
    const give = page.getByRole('dialog', { name: 'Give Budget line to your organisation?' });
    await give.getByRole('button', { name: 'Ask to give it' }).click();
    await give.getByText(/Nobody else holds it, so nobody could approve it: share it first with whoever will decide/).waitFor();
    await shot(page, 'own-data-give');
    await give.getByRole('button', { name: 'Keep it mine' }).click();

    // Removed: out of their model, seen by nobody.
    await table.getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('dialog', { name: 'Remove Budget line?' }).getByRole('button', { name: 'Remove it' }).click();
    await page.getByText(/^Budget line is out of your model, and its rows and files are being deleted/).waitFor();
    await page.getByText(/^None yet\. Add a spreadsheet or a document of your own/).waitFor();

    // A document: Silo's AI reads it only once they say it may, in the background, and it is theirs once read.
    const row = { object: 'Invoice', fields: { invoice_number: { value: 'INV-7' }, supplier: { value: 'Acme Ltd' }, total: { value: '120.50' } } };
    r.modelReplies.push({ objects: [{ name: 'Invoice', identifier: 'invoice_number', fields: [
      { name: 'invoice_number', type: 'string', label: 'Invoice number' }, { name: 'supplier', type: 'string', label: 'Supplier' }, { name: 'total', type: 'decimal', label: 'Total' },
    ] }] }, { rows: [row] }, { rows: [row] });
    await page.getByRole('button', { name: 'Add a file' }).click();
    const adding = page.getByRole('dialog', { name: 'Add your own data' });
    await adding.getByLabel('What is one row?').fill('Supplier invoice');
    await adding.getByLabel('Spreadsheet or document').setInputFiles({
      name: 'invoice.txt', mimeType: 'text/plain', buffer: Buffer.from('Invoice number: INV-7\nSupplier: Acme Ltd\nTotal: 120.50\n'),
    });
    const addIt = adding.getByRole('button', { name: 'Add it' });
    assert.equal(await addIt.isDisabled(), true, 'not until they say Silo\'s AI may read it');
    await adding.getByLabel('Silo\'s AI may read it').check();
    await shot(page, 'own-data-document');
    await addIt.click();
    await page.getByText(/^Silo's AI is reading Supplier invoice/).waitFor();
    await table.getByRole('row', { name: /Supplier invoices.*invoice\.txt.*read by Silo's AI.*Ready/ }).waitFor({ timeout: 60_000 });
    await table.getByRole('row', { name: /Supplier invoices/ }).getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('dialog', { name: 'Remove Supplier invoice?' }).getByRole('button', { name: 'Remove it' }).click();
    await page.getByText(/^None yet\. Add a spreadsheet or a document of your own/).waitFor();

    // A system of theirs: with none connected, how to get one.
    await page.getByRole('button', { name: 'Make a system yours' }).click();
    await page.getByRole('dialog', { name: 'Make a system yours' }).getByText(/^You have connected no system yet/).waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(problems, []);
  });
});
