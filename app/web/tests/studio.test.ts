// Studio in a real browser (spec 35; W9), on the recognition cell (suppliers in a CRM and an
// ERP). An admin makes an app from a blank page: an object set of suppliers filtered by a region
// parameter, a selection, a table that picks into it, a metric and a property list shown only once
// something is picked. Saved, it validates. Previewed, it runs under their own access: choosing a
// region narrows the table and the count from the same whole answer; picking a row shows its
// rating; the property list appears only then, as Studio evaluates its rule. A Clone Canvas widget
// draws the same set with the canvas's own layouts, saying it is the app's run and not live.
// Published, it is branched (D229): a widget added on the branch, compared with main, merged into
// main's next draft. Another member's version is approved in stages and rolled back (D230). No
// It is exported as a package into Files and imported back as a new app, every element found by
// name (D231). A workbook is made beside the apps: a heading typed, a live range of suppliers inserted,
// a formula over it computed as the server computes it, exported into Files (D232). No script or
// style is blocked anywhere. A report then quotes the workbook's figures beside a table of suppliers
// and is exported as a PDF (D233). The suppliers are mined as a process (D234) and grouped by region in a
// pipeline's preview (D235). An AI agent is made with a brief and a type, a brief holding an email
// refused, and talked to in Ask, where its brief is shown and goes with the question (D236). A
// notebook reads suppliers, groups them by region, summarises and draws them (D239). A model to
// predict their region is made and trained, and says why twelve objects are too few (D240). A chart
// in the app, previewed, is continued as an analysis: the set as the chosen region keeps it, then
// how many by region (37.8).

import assert from 'node:assert/strict';
import { createConnection, getConnection } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { service as canvasLayoutService } from '../../server/src/routes/canvas-layout/index.route.ts';
import { approveVersion, getApp, getAppVersion, returnVersion, saveDraft, shareApp, submitForReview } from '../../server/src/contracts/studio/app.contract.ts';
import { downloadFile } from '../../server/src/contracts/files/file.contract.ts';
import { saveObjectSet } from '../../server/src/contracts/ontology/objectSet.contract.ts';
import { readWorkbookRanges } from '../../server/src/contracts/workspace/workbook.contract.ts';
import { createFilesService } from '../../server/src/routes/files/index.route.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as studioService } from '../../server/src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { unavailableEngine, type CompileOutcome, type CompileRequest, type QueryEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createAnalysis, runAnalysis } from '../../server/src/contracts/workspace/analysis.contract.ts';
import { createThread } from '../../server/src/contracts/ask/thread.contract.ts';
import { putMetric } from '../../server/src/contracts/ontology/element.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../server/src/contracts/ontology/proposal.contract.ts';
import { LOCAL } from '../../server/tests/infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];
// Ask's questions, as compile would be sent them: refused here, since no model runs in this cell.
const asked: CompileRequest[] = [];
// A harder question's answer in steps (37.8), as compile would return it once a test has made the chain.
let chainAnswer: Extract<CompileOutcome, { outcome: 'plan' }> | undefined;
/** D419: what the model would answer about what is open beside the conversation, where a test says. */
let openReply: ((open: NonNullable<Parameters<QueryEngine['compile']>[0]['open']>) => CompileOutcome) | undefined;
/** ENG-625: the computation compile would write for a question that needs working out, where a test says. */
let computeAnswer: Extract<CompileOutcome, { outcome: 'computation' }> | undefined;
const engine: QueryEngine = {
  ...unavailableEngine,
  async compile(request) {
    asked.push(request);
    if (request.open !== undefined && openReply !== undefined) return openReply(request.open);
    if (request.computes === true && computeAnswer !== undefined && request.question.includes('worked out')) return computeAnswer;
    if (request.advanced && chainAnswer !== undefined) return chainAnswer;
    return { outcome: 'refusal', reason: 'no_plan', narrowing: 'name the suppliers you mean' };
  },
};

describe('Studio in a browser (spec 35)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    r = await startRecognitionCell([
      // The vocabulary the editor and widgets name things by.
      { definition: compileService, name: 'compile' },
      // Files, where an app package is exported (D231).
      { definition: createFilesService({ store: createMemoryStore() }), name: 'files', env: { OBJECT_STORE: 's3', OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true' } },
      { definition: studioService, name: 'studio', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      // The Clone Canvas widget's layouts and states.
      { definition: canvasLayoutService, name: 'canvas-layout', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
      // Ask, for a thread with an AI agent (D236).
      { definition: createAskService({ engine }), name: 'ask' },
      // One session works through every Studio tool in two minutes, far faster than a person: the per-session limit is
      // raised here, as for the accessibility walk (it is tested in the gateway's own suite).
      { definition: createGatewayService(), name: 'gateway', env: { ...gateway.env, GATEWAY_REQUESTS_PER_SESSION: '100000' } },
    // Apps drafted by Silo's AI (8 Dec 2026): the stand-in model answers Studio as a cell's models would.
    ], { standInRoles: ['compile', 'compile_advanced'] });
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/studio/apps/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/studio/apps/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  /** A section of the page, found by its heading. */
  const section = (title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first();
  const toast = (text: string | RegExp) => page.getByRole('status').filter({ hasText: text }).first();
  const menu = async (trigger: string, item: string) => {
    await page.getByRole('button', { name: trigger, exact: true }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  const newThing = async (button: string, name: string, make: string) => {
    // An empty directory offers the same action again in its empty state.
    await page.getByRole('button', { name: button }).first().click();
    const dialog = page.getByRole('dialog', { name: button });
    // A new app starts from a description unless a blank page is chosen (8 Dec 2026).
    if (button === 'New app') await dialog.getByRole('radio', { name: 'A blank page' }).check();
    await dialog.getByLabel('Name', { exact: true }).fill(name);
    await dialog.getByRole('button', { name: make }).click();
  };

  /** The editor's panel: the catalogue and a selected widget's settings, the variables, the events. */
  const build = () => page.getByRole('complementary', { name: 'Build the app' });
  const addWidget = async (label: string) => {
    await build().getByRole('tab', { name: 'Widgets' }).click();
    const back = build().getByRole('button', { name: 'Back to the catalogue' });
    if (await back.count() > 0) await back.click();
    await build().getByRole('button', { name: label, exact: true }).click();
  };
  /** The selected widget's settings. */
  const widget = (kind: string) => build().getByRole('group', { name: new RegExp(`^${kind} `) });
  /** A widget on the page, as its frame names it: kind, what it shows, and its place. */
  const frame = (kind: string) => page.getByRole('list', { name: 'The page, as its viewers will see it' }).getByRole('listitem', { name: new RegExp(`^${kind}[,:]`) });

  test('an app made in the editor from a blank page: variables, widgets dragged and resized on the grid, drawn live once saved; saved, it validates', async () => {
    await page.goto(`${origin}/studio/apps/`);
    await newThing('New app', 'Supplier desk', 'Create the app');
    await page.waitForURL(/\/studio\/apps\/\?edit=/);

    await build().getByRole('tab', { name: 'Variables' }).click();
    const variables = section('Variables');
    const addVariable = async (name: string, kind: string) => {
      await variables.getByLabel('New variable').fill(name);
      await variables.getByLabel('Kind').selectOption({ label: kind });
      await variables.getByRole('button', { name: 'Add', exact: true }).click();
    };
    await addVariable('suppliers', 'Object set');
    await addVariable('picked', 'Selection');
    await addVariable('region', 'Parameter');
    const item = (name: string) => variables.getByRole('group', { name: `Variable ${name}` });
    await item('suppliers').getByLabel('Of').selectOption({ label: 'Suppliers' });
    await item('picked').getByLabel('Of').selectOption({ label: 'Suppliers' });
    await item('region').getByLabel('Type').selectOption('enumeration');
    await item('region').getByLabel('Choices').fill('north, south, east, west');
    await item('suppliers').getByLabel(/^Filter/).fill('region == null || object.region == region');
    await item('suppliers').getByText(/Reads: Region\./).waitFor();

    await addWidget('Object table');
    const table = widget('Object table');
    await table.getByLabel('Shows').selectOption('suppliers');
    await table.getByLabel('Region', { exact: true }).check();
    await table.getByLabel('Rating', { exact: true }).check();
    await table.getByLabel('Selecting a row picks it into').selectOption('picked');
    // Not saved yet, the page says so rather than show an old set as the new one.
    await frame('Object table').getByText('Save the draft to read suppliers as it is now.').waitFor();
    await addWidget('Metric');
    await widget('Metric').getByLabel('Shows').selectOption('suppliers');
    // Placed below the table, then dragged to the top: the table is pushed down below it.
    assert.match(await frame('Metric').getAttribute('aria-label') ?? '', /: column 1, row 7, 3 wide, 2 high$/);
    const grid = page.getByRole('list', { name: 'The page, as its viewers will see it' });
    await frame('Metric').scrollIntoViewIfNeeded();
    const box = (await frame('Metric').boundingBox())!;
    const step = ((await grid.boundingBox())!.width + 12) / 12;
    await page.mouse.move(box.x + box.width / 2, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + step * 3, box.y + 12 - 60 * 6, { steps: 8 });
    await page.mouse.up();
    assert.match(await frame('Metric').getAttribute('aria-label') ?? '', /: column 4, row 1, 3 wide, 2 high$/);
    assert.match(await frame('Object table').getAttribute('aria-label') ?? '', /: column 1, row 3, 12 wide, 6 high$/);
    // The keyboard does the same: Shift and an arrow make it wider, an arrow moves it back to the first column.
    await frame('Metric').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    assert.match(await frame('Metric').getAttribute('aria-label') ?? '', /: column 1, row 1, 4 wide, 2 high$/);
    await page.getByRole('status').filter({ hasText: 'Metric moved: column 1, row 1, 4 wide, 2 high.' }).waitFor();
    await addWidget('Property list');
    const detail = widget('Property list');
    await detail.getByLabel('Shows the object picked into').selectOption('picked');
    await detail.getByLabel('Rating', { exact: true }).check();
    await detail.getByLabel('Shown when (optional)').fill('size(picked) > 0');

    await addWidget('Clone Canvas');
    const embed = widget('Clone Canvas');
    await embed.getByLabel('Shows').selectOption('suppliers');
    await embed.getByLabel('Layout').selectOption({ label: 'Graph' });
    await embed.getByLabel('Selecting a clone picks it into').selectOption('picked');
    // A chart of the same set: how many by region, continued as an analysis in the preview (37.8).
    await addWidget('Chart');
    const chart = widget('Chart');
    await chart.getByLabel('Shows').selectOption('suppliers');
    await chart.getByLabel('By').selectOption({ label: 'Region' });
    // Drawn as its author chose (35.5), where the answer's shape fits it.
    await chart.getByLabel('Drawn as').selectOption({ label: 'Composition' });
    // Filter controls over it: a search box, which an analysis cannot keep, and says so.
    await addWidget('Filter controls');
    await widget('Filter controls').getByLabel('Narrows').selectOption('suppliers');
    // An event, built from the app's own widgets: a part of the chart selected refreshes the metric.
    await build().getByRole('tab', { name: 'Events' }).click();
    const events = section('Events');
    await events.getByRole('button', { name: 'Add an event' }).click();
    const event = events.getByRole('listitem', { name: 'Event 1' });
    await event.getByLabel('When', { exact: true }).selectOption({ label: 'Chart · suppliers' });
    await event.getByText('When a part is selected.').waitFor();
    await event.getByLabel('Effect 1 refreshes').selectOption({ label: 'Metric · suppliers' });

    await page.getByRole('button', { name: 'Save the draft' }).click();
    await toast('Saved. It validates.').waitFor();
    // Saved, the page draws each widget live from the draft, as a viewer would see it.
    await frame('Object table').getByText(/^1[2-9] objects|^[2-9]\d objects/).waitFor();
    await frame('Metric').getByText('objects', { exact: true }).waitFor();
    await shot(page, 'studio-editor');
    assert.deepEqual(problems, []);
  });

  test('previewed, it runs under the viewer\'s access: a region narrows table and count from one whole answer; a pick shows its rating', async () => {
    await page.getByRole('link', { name: 'Preview draft 1' }).click();
    await page.waitForURL(/\/studio\/apps\/\?app=.*&version=1/);
    await page.getByRole('heading', { name: 'Supplier desk', exact: true }).waitFor();
    await page.getByText('Preview of draft 1').waitFor();
    const table = page.getByRole('table').filter({ hasText: 'Rating' });
    await table.getByRole('caption').filter({ hasText: /^1[2-9] objects|^[2-9]\d objects/ }).waitFor();
    const metric = page.getByRole('region', { name: 'metric 1' }).getByRole('figure');
    assert.ok(Number((await metric.getByRole('paragraph').innerText()).replaceAll(',', '')) >= 12, 'the count is the whole set');
    assert.equal(await page.getByText('Choose an object to see its properties.').count(), 0, 'the property list is hidden until something is picked');

    // The chart: how many by region as the author's composition, over ranking, which precedence chose; a part selected shows the objects behind it.
    const chart = page.getByRole('region', { name: /^chart \d+$/ });
    await chart.getByRole('group', { name: /^Number of suppliers: the parts of 1[2-9]$|^Number of suppliers: the parts of [2-9]\d$/ }).waitFor();
    assert.equal(await chart.getByLabel('Show as').inputValue(), 'composition');
    assert.equal(await chart.getByRole('option', { name: 'Ranking', exact: true }).count(), 1);
    assert.equal(await chart.getByRole('option', { name: 'Composition (the author\'s choice)' }).count(), 1);
    await chart.getByRole('button', { name: /^north: 4, / }).click();
    const part = chart.getByRole('region', { name: 'Selected' });
    await part.getByText('Region: north', { exact: true }).waitFor();
    await part.getByRole('link', { name: 'Open the objects behind it' }).waitFor();
    await part.getByRole('button', { name: 'Clear' }).click();

    await page.getByLabel('Region', { exact: true }).selectOption('north');
    await table.getByRole('caption').filter({ hasText: /^4 objects/ }).waitFor();
    await metric.getByText('4', { exact: true }).waitFor();
    assert.equal(await table.getByRole('row').filter({ hasText: 'north' }).count(), 4);

    await table.getByRole('row').filter({ hasText: 'north' }).first().getByRole('button').click();
    const ratingShown = page.getByRole('region').filter({ has: page.getByRole('term').filter({ hasText: 'Rating' }) });
    await ratingShown.getByRole('definition').waitFor();
    assert.match(await ratingShown.getByRole('definition').innerText(), /^\d+$/);
    // The Clone Canvas widget: the canvas's own drawing over the app's run, which says it is not live.
    await page.getByRole('img', { name: /^Canvas of \d+ clones/ }).locator('canvas').waitFor();
    await page.getByText(/as read for you just now, not live/).waitFor();
    await shot(page, 'studio-runtime');

    // The chart continued as an analysis (37.8): the set as the chosen region keeps it, then how many by region.
    // One region left is one group: only a table fits, and the chart says why the author's composition is not drawn.
    const preview = page.url();
    await chart.getByText('Drawn as a table: this answer\u2019s shape does not fit a composition, the author\u2019s choice.', { exact: true }).waitFor();
    await chart.getByRole('table', { name: 'Result' }).getByRole('cell', { name: 'north', exact: true }).waitFor();
    await chart.getByRole('button', { name: 'Analyse', exact: true }).click();
    await page.waitForURL(/\/explorer\/analyses\/\?manifest=.+&analysis=/);
    const steps = page.getByRole('list', { name: 'Steps' });
    await steps.getByRole('listitem', { name: 'Step 1' }).getByText(/whose region is north$/).waitFor();
    await steps.getByRole('listitem', { name: 'Step 1' }).getByText(/^4 suppliers(: .+\.)?$/).first().waitFor();
    await steps.getByRole('listitem', { name: 'Step 2' }).getByText(/by region: highest north \(4\); 1 group in all\./).waitFor();
    await page.goto(preview);
    await page.getByText('Preview of draft 1').waitFor();

    // Searched in the app's filter controls: the analysis says first that the search is not kept, then opens.
    await page.getByLabel('Region', { exact: true }).selectOption('north');
    // The search reads the values the chart has, its regions.
    await page.getByRole('form', { name: 'Filters' }).getByLabel('Search').fill('nor');
    await chart.getByRole('cell', { name: '4', exact: true }).last().waitFor();
    await chart.getByRole('button', { name: 'Analyse', exact: true }).click();
    const ready = chart.getByRole('status').filter({ hasText: 'The analysis is ready, with these differences' });
    await ready.getByText(/^The search in the app's filter controls is not kept/).waitFor();
    await ready.getByRole('link', { name: 'Open the analysis' }).click();
    await page.waitForURL(/\/explorer\/analyses\/\?manifest=.+&analysis=/);
    await steps.getByRole('listitem', { name: 'Step 1' }).getByText(/^4 suppliers(: .+\.)?$/).first().waitFor();
    await page.goto(preview);
    await page.getByText('Preview of draft 1').waitFor();
    assert.deepEqual(problems, []);
  });

  test('branched (D229): published, a branch opened, a widget added on it, compared with main, merged into main\'s next draft', async () => {
    const appId = new URL(page.url()).searchParams.get('app')!;
    await page.goto(`${origin}/studio/apps/?edit=${appId}`);
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await toast('Submitted for review').waitFor();
    // Another holder of app.publish approves: an author never reviews their own version.
    const review = (await r.gateway.call(getApp, { params: { appId } }, r.cell.as(r.root))).versions.find((v) => v.state === 'review')!;
    await r.gateway.call(approveVersion, { params: { appId, version: review.version }, body: { lockVersion: review.lockVersion } }, r.cell.as(r.editor));
    await page.reload();
    await page.getByText(`Version ${review.version} published`).waitFor();

    await page.getByRole('tab', { name: 'Branches' }).click();
    await page.getByRole('button', { name: 'New branch' }).click();
    const opening = page.getByRole('dialog', { name: 'New branch' });
    await opening.getByLabel('Name', { exact: true }).fill('ratings');
    await opening.getByRole('button', { name: 'Open the branch' }).click();
    await page.getByText('On a branch').waitFor();
    await addWidget('Text');
    await page.getByRole('button', { name: 'Save the draft' }).click();
    await toast(/^Saved/).waitFor();

    await page.getByRole('tab', { name: 'Branches' }).click();
    await menu('ratings actions', 'Compare with main');
    const changes = page.getByRole('dialog', { name: 'ratings against main' });
    await changes.getByRole('listitem').first().waitFor();
    assert.equal(await changes.getByRole('listitem').count(), 1);
    assert.match(await changes.getByRole('listitem').innerText(), /^pages\.[a-z0-9-]+\.widgets\.[\w-]+\s+added$/);
    await shot(page, 'studio-branch');
    await page.keyboard.press('Escape');

    await menu('ratings actions', 'Merge into main');
    await toast(/^Merged: main's draft \d+ holds it$/).waitFor();
    await page.getByText(/^Merged as version \d+$/).waitFor();
    await page.getByRole('tab', { name: 'Versions' }).click();
    await page.getByRole('table', { name: 'Versions' }).getByRole('row').filter({ hasText: /Draft/ }).first().waitFor();
    assert.deepEqual(problems, []);
  });

  test('released in stages (D230): another member\'s version approved for one scope first, shown rolling out, then rolled back', async () => {
    const appId = new URL(page.url()).searchParams.get('edit')!;
    await page.getByRole('tab', { name: 'Design' }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await toast('Submitted for review').waitFor();
    // The editor returns the merged draft and writes their own version, so the owner may review it.
    await r.gateway.call(shareApp, { params: { appId }, body: { grantee: { kind: 'membership', membershipId: r.editor.membershipId }, access: 'edit' } }, r.cell.as(r.root));
    const inReview = (await r.gateway.call(getApp, { params: { appId } }, r.cell.as(r.root))).versions.find((v) => v.state === 'review')!;
    await r.gateway.call(returnVersion, { params: { appId, version: inReview.version }, body: { lockVersion: inReview.lockVersion } }, r.cell.as(r.editor));
    const definition = (await r.gateway.call(getAppVersion, { params: { appId, version: inReview.version } }, r.cell.as(r.editor))).definition;
    const theirs = await r.gateway.call(saveDraft, { params: { appId }, body: { definition } }, r.cell.as(r.editor));
    await r.gateway.call(submitForReview, { params: { appId, version: theirs.version }, body: { lockVersion: theirs.lockVersion } }, r.cell.as(r.editor));

    await page.reload();
    await page.getByRole('tab', { name: 'Versions' }).click();
    await menu(`Version ${theirs.version} actions`, 'Approve in stages');
    const stages = page.getByRole('dialog', { name: 'Approve in stages' });
    await stages.getByRole('group', { name: 'Stage 1' }).getByLabel('sales', { exact: true }).check();
    await stages.getByRole('button', { name: 'Add a stage' }).click();
    await stages.getByRole('group', { name: 'Stage 2' }).getByLabel('engineering', { exact: true }).check();
    await stages.getByRole('button', { name: 'Approve and release stage 1' }).click();
    await toast(`Version ${theirs.version} approved; stage 1 has it now`).waitFor();
    await page.getByRole('tab', { name: 'Release' }).click();
    const rollout = section('Rollout');
    await rollout.getByText(new RegExp(`^Version ${theirs.version} is rolling out`)).waitFor();
    await rollout.getByRole('listitem').filter({ hasText: /^sales: released/ }).waitFor();
    await rollout.getByRole('listitem').filter({ hasText: /^engineering: Waiting/ }).waitFor();
    await shot(page, 'studio-rollout');
    await rollout.getByRole('button', { name: 'Roll back' }).click();
    await rollout.getByText(new RegExp(`^Version ${theirs.version} was rolled back: everyone opens version \\d+\\.$`)).waitFor();
    assert.deepEqual(problems, []);
  });

  test('packaged (D231): exported into Files, imported back from the file as a new app with every element found', async () => {
    const appId = new URL(page.url()).searchParams.get('edit')!;
    await page.getByRole('button', { name: 'Export as a package' }).click();
    await toast('Saved to Files as Supplier desk.silo-app.json').waitFor();
    const { files } = await r.gateway.call((await import('../../server/src/contracts/files/file.contract.ts')).listFiles, { query: {} }, r.cell.as(r.root));
    const file = files.find((f) => f.name === 'Supplier desk.silo-app.json')!;
    assert.equal(file.provenance?.sourceKind, 'app_package');
    const bytes = Buffer.from((await r.gateway.call(downloadFile, { params: { fileId: file.id } }, r.cell.as(r.root))).content, 'base64');
    const local = path.join(await mkdtemp(path.join(tmpdir(), 'silo-package-')), 'supplier-desk.silo-app.json');
    await writeFile(local, bytes);

    await page.goto(`${origin}/studio/apps/`);
    await page.getByRole('button', { name: 'Import a package' }).click();
    const importer = page.getByRole('dialog', { name: 'Import a package' });
    await importer.getByLabel('Package file').setInputFiles(local);
    await importer.getByRole('button', { name: 'Import', exact: true }).click();
    await importer.getByText('Supplier desk is a new draft').waitFor();
    await importer.getByText(/^Every element it uses was found here \(\d+\)\.$/).waitFor();
    await importer.getByRole('button', { name: 'Open it in the editor' }).click();
    await page.waitForURL(/\/studio\/apps\/\?edit=/);
    assert.notEqual(new URL(page.url()).searchParams.get('edit'), appId);
    await page.getByRole('button', { name: 'Open a new draft' }).or(page.getByRole('button', { name: 'Save the draft' })).first().waitFor();
    assert.deepEqual(problems, []);
  });

  test('a workbook (D232): typed cells, a live range of suppliers read for its owner, a formula over it, exported into Files', async () => {
    const { randomUUID } = await import('node:crypto');
    await r.gateway.call(saveObjectSet, {
      body: { name: 'All suppliers', definition: { kind: 'filter', base: { objectTypeId: r.type('supplier').id }, predicate: { cel: 'true', properties: [] } } },
    }, { ...r.cell.as(r.root), idempotencyKey: randomUUID() });
    await page.goto(`${origin}/studio/workbooks/`);
    await newThing('New workbook', 'Supplier ratings', 'Make the workbook');
    await page.waitForURL(/\/studio\/workbooks\/\?workbook=/);
    const workbookId = new URL(page.url()).searchParams.get('workbook')!;
    const sheet = page.getByRole('grid', { name: 'Sheet Sheet1' });
    const cell = (col: number, row: number) => sheet.getByRole('row').nth(row).getByRole('gridcell').nth(col);

    // A heading in A1 and a formula in B1, typed as a person types into a sheet.
    await cell(0, 1).click();
    await page.keyboard.type('Total rating');
    await page.keyboard.press('Enter');
    await cell(1, 1).click();
    await page.keyboard.type('=SUM(B4:B103)');
    await page.keyboard.press('Enter');
    // A live range at A3: name and rating of every supplier.
    await cell(0, 3).click();
    await page.getByRole('button', { name: 'Live range at A3' }).click();
    const insert = page.getByRole('dialog', { name: 'A live range at A3' });
    await insert.getByLabel('Object set').selectOption({ label: 'All suppliers' });
    await insert.getByLabel('Name', { exact: true }).check();
    await insert.getByLabel('Rating', { exact: true }).check();
    await insert.getByRole('button', { name: 'Place it' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast('Saved').waitFor();
    await expectCell(cell(0, 3), 'Name');
    await expectCell(cell(1, 3), 'Rating');
    const { ranges } = await r.gateway.call(readWorkbookRanges, { params: { workbookId } }, r.cell.as(r.root));
    const sum = ranges[0]!.rows.reduce((n, row) => n + Number(row[1] ?? 0), 0);
    assert.ok(ranges[0]!.rows.length >= 12, 'every supplier read for the owner');
    await expectCell(cell(1, 1), String(sum));
    await expectCell(cell(0, 1), 'Total rating');
    await shot(page, 'workbook');

    await menu('More', 'Export to Files');
    await toast('Saved to Files as Supplier ratings.xlsx').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a report (D233): text, the workbook\'s figures and a table of suppliers, read for its owner, exported as a PDF', async () => {
    await page.goto(`${origin}/studio/reports/`);
    await newThing('New report', 'Supplier review', 'Make the report');
    await page.waitForURL(/\/studio\/reports\/\?report=/);
    const reportId = new URL(page.url()).searchParams.get('report')!;
    const add = page.getByRole('group', { name: 'Add a block' });
    await add.waitFor();
    const blocks = page.getByRole('region', { name: /^Block \d+$/ });
    const before = await blocks.count();
    const block = (n: number) => page.getByRole('region', { name: `Block ${before + n}` });
    await add.getByRole('button', { name: 'Text', exact: true }).click();
    await block(1).getByLabel('Text').fill('How suppliers rate this month.');
    await add.getByRole('button', { name: 'Workbook figures' }).click();
    const figures = block(2);
    await figures.getByLabel('Figures from').selectOption({ label: 'Supplier ratings' });
    await figures.getByLabel('Cells').fill('A1:B1');
    await figures.getByLabel('First row is the header').uncheck();
    await figures.getByLabel('Caption (optional)').fill('Totals');
    await add.getByRole('button', { name: 'Objects', exact: true }).click();
    const objects = block(3);
    await objects.getByLabel('Objects of').selectOption({ label: 'All suppliers' });
    await objects.getByLabel('Name', { exact: true }).check();
    await objects.getByLabel('Rating', { exact: true }).check();
    await objects.getByLabel('At most').fill('5');
    await objects.getByLabel('Caption (optional)').fill('Five suppliers');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast('Saved').waitFor();

    const { readReportBlocks } = await import('../../server/src/contracts/workspace/report.contract.ts');
    const { blocks: read } = await r.gateway.call(readReportBlocks, { params: { reportId } }, r.cell.as(r.root));
    const totals = read.find((b) => b.rows[0]?.[0] === 'Total rating')!;
    const table = page.getByRole('table', { name: 'Totals' });
    await table.getByRole('cell', { name: String(totals.rows[0]![1]) }).waitFor();
    const five = page.getByRole('table', { name: 'Five suppliers' });
    await five.getByRole('columnheader', { name: 'Rating' }).waitFor();
    assert.equal(await five.getByRole('row').count(), 6, 'a header and five suppliers');
    await shot(page, 'report');

    // D358: the format asked for; PDF first.
    await menu('More', 'Export to Files');
    const exporting = page.getByRole('dialog', { name: 'Export the report to Files' });
    await exporting.getByLabel('As').selectOption('docx');
    await exporting.getByRole('button', { name: 'Export' }).click();
    await toast('Saved to Files as Supplier review.docx').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a process analysis and a pipeline (D234, D235): suppliers mined into a map, then grouped by region in a pipeline preview', async () => {
    await page.goto(`${origin}/studio/processes/`);
    await page.getByRole('button', { name: 'New analysis' }).first().click();
    const made = page.getByRole('dialog', { name: 'New analysis' });
    await made.getByLabel('Name', { exact: true }).fill('Supplier flow');
    await made.getByLabel('Object set').selectOption({ label: 'All suppliers' });
    await made.getByLabel('Case', { exact: true }).selectOption({ label: 'Region' });
    await made.getByLabel('Activity', { exact: true }).selectOption({ label: 'Name' });
    await made.getByLabel('Time', { exact: true }).selectOption({ label: 'Rating' });
    await made.getByRole('button', { name: 'Make the analysis' }).click();
    await page.waitForURL(/\/studio\/processes\/\?process=/);
    await page.getByRole('img', { name: /^Process map: \d+ activities, \d+ steps$/ }).waitFor();
    await page.getByRole('status').filter({ hasText: /^\d+ cases, \d+ events/ }).waitFor();
    await page.getByRole('table', { name: 'Variants' }).waitFor();
    await shot(page, 'process');

    await page.goto(`${origin}/studio/pipelines/`);
    await page.getByRole('button', { name: 'New pipeline' }).first().click();
    const pipe = page.getByRole('dialog', { name: 'New pipeline' });
    await pipe.getByLabel('Name', { exact: true }).first().fill('Suppliers by region');
    await pipe.getByLabel('Reads').selectOption({ label: 'All suppliers' });
    await pipe.getByLabel('Region region').check();
    await pipe.getByLabel('Rating rating').check();
    await pipe.getByRole('button', { name: 'Make the pipeline' }).click();
    await page.waitForURL(/\/studio\/pipelines\/\?pipeline=/);
    const steps = section('Steps');
    await steps.getByLabel('Step', { exact: true }).selectOption({ label: 'Group and measure' });
    await steps.getByRole('button', { name: 'Add the step' }).click();
    const step = steps.getByRole('listitem', { name: 'Step 1: Group and measure' });
    await measureByRegion(step);
    await page.getByRole('tab', { name: 'Preview' }).click();
    await page.getByRole('button', { name: 'Preview it' }).click();
    await page.getByRole('columnheader', { name: 'average' }).waitFor();
    assert.ok(await page.getByRole('table').last().getByRole('row').count() >= 3, 'a row per region');
    // Its schedule (D241) waits for it to be saved, and for an output to write into.
    await page.getByRole('tab', { name: 'Schedule' }).click();
    assert.equal(await page.getByRole('button', { name: 'Schedule it' }).getAttribute('aria-disabled'), 'true');
    await shot(page, 'pipeline');
    assert.deepEqual(problems, []);
  });

  test('a pipeline\'s versions (ENG-623): each save kept as it was, opened to its steps, and an earlier one restored as a new version', async () => {
    // The pipeline the last test made, its grouping step not yet saved.
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast('Saved').waitFor();
    await page.getByRole('tab', { name: 'Versions' }).click();
    const versions = page.getByRole('table', { name: 'Versions' });
    await versions.getByRole('row').filter({ hasText: 'Version 2' }).filter({ hasText: 'Now' }).waitFor();
    await versions.getByRole('button', { name: 'Version 1' }).click();
    const first = page.getByRole('dialog', { name: 'Version 1' });
    assert.equal(await first.getByRole('list', { name: 'Its steps' }).getByRole('listitem').count(), 0, 'as made: no steps yet');
    await first.getByRole('button', { name: /^Close/ }).click();
    await versions.getByRole('row').filter({ hasText: 'Version 1' }).getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('dialog', { name: 'Restore version 1?' }).getByRole('button', { name: 'Restore' }).click();
    await toast('Version 1 restored, as version 3').waitFor();
    await versions.getByRole('row').filter({ hasText: 'Version 3' }).filter({ hasText: 'Now' }).filter({ hasText: 'Version 1' }).waitFor();
    await versions.getByRole('button', { name: 'Version 2' }).click();
    await page.getByRole('dialog', { name: 'Version 2' }).getByRole('list', { name: 'Its steps' }).getByRole('listitem').filter({ hasText: /^Group and measure/ }).waitFor();
    await shot(page, 'pipeline-versions');
    await page.getByRole('dialog', { name: 'Version 2' }).getByRole('button', { name: /^Close/ }).click();
    assert.deepEqual(problems, []);
  });

  test('a pipeline\'s AI step (D383): Silo\'s AI reads each supplier\'s email into a column, shown in the preview', async () => {
    // The stand-in model reads the first letter of each address it is sent (eleven of twelve have one: two calls).
    for (let i = 0; i < 2; i++) {
      r.modelReplies.push((request: unknown) => {
        const content = (request as { messages: { content: { text: string }[] }[] }).messages[1]!.content;
        const text = content.map((c) => c.text).join('\n');
        return { records: [...text.matchAll(/Record ([0-9a-f-]{36})\nemail: (\S+)/g)].map(([, ref, email]) => ({ ref, values: { letter: email!.slice(0, 1) } })) };
      });
    }
    await page.goto(`${origin}/studio/pipelines/`);
    await page.getByRole('button', { name: 'New pipeline' }).first().click();
    const pipe = page.getByRole('dialog', { name: 'New pipeline' });
    await pipe.getByLabel('Name', { exact: true }).first().fill('Supplier letters');
    await pipe.getByLabel('Reads').selectOption({ label: 'All suppliers' });
    await pipe.getByLabel('Email email').check();
    await pipe.getByRole('button', { name: 'Make the pipeline' }).click();
    await page.waitForURL(/\/studio\/pipelines\/\?pipeline=/);
    const steps = section('Steps');
    await steps.getByLabel('Step', { exact: true }).selectOption({ label: 'Read values from text (AI)' });
    await steps.getByRole('button', { name: 'Add the step' }).click();
    const step = steps.getByRole('listitem', { name: 'Step 1: Read values from text (AI)' });
    await step.getByLabel('email', { exact: true }).check();
    await step.getByLabel('Column', { exact: true }).fill('letter');
    await step.getByLabel('What to read', { exact: true }).fill('the first letter of the address');
    await step.getByText('Makes email, letter.').waitFor();
    await shot(page, 'pipeline-ai-step-editor');
    await page.getByRole('tab', { name: 'Preview' }).click();
    await page.getByRole('button', { name: 'Preview it' }).click();
    await page.getByRole('columnheader', { name: 'letter' }).waitFor();
    const table = page.getByRole('table').last();
    await table.getByRole('row').filter({ hasText: 'a@x.test' }).getByRole('cell', { name: 'a', exact: true }).waitFor();
    await shot(page, 'pipeline-ai-step');
    // D385: with no output of its own, it can be kept as a table, once saved.
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Saved').first().waitFor();
    await page.getByRole('button', { name: 'Keep as a table' }).click();
    const keep = page.getByRole('dialog', { name: 'Keep as a table' });
    assert.equal(await keep.getByLabel('Name', { exact: true }).inputValue(), 'Supplier letters');
    await keep.getByLabel('Each row is one').selectOption({ label: 'email' });
    await shot(page, 'pipeline-keep-table');
    await keep.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(problems, []);
  });

  test('a pipeline\'s code step (ENG-624): every language offered, each with its own first lines; the preview says where the code ran', async () => {
    await page.goto(`${origin}/studio/pipelines/`);
    await page.getByRole('button', { name: 'New pipeline' }).first().click();
    const pipe = page.getByRole('dialog', { name: 'New pipeline' });
    await pipe.getByLabel('Name', { exact: true }).first().fill('Supplier code');
    await pipe.getByLabel('Reads').selectOption({ label: 'All suppliers' });
    await pipe.getByLabel('Rating rating').check();
    await pipe.getByRole('button', { name: 'Make the pipeline' }).click();
    await page.waitForURL(/\/studio\/pipelines\/\?pipeline=/);
    const steps = section('Steps');
    await steps.getByLabel('Step', { exact: true }).selectOption({ label: 'Run code' });
    await steps.getByRole('button', { name: 'Add the step' }).click();
    const code = steps.getByRole('listitem', { name: 'Step 1: Run code' });
    const language = code.getByLabel('Language');
    assert.deepEqual(await language.locator('option').allTextContents(), ['Python', 'TypeScript', 'Rust', 'C', 'C++', 'Go']);
    await code.getByText(/numpy, SciPy, pandas/).waitFor();
    await language.selectOption({ label: 'Go' });
    assert.match(await code.getByLabel('Code', { exact: true }).inputValue(), /^package main\n/);
    await code.getByText(/Main\(rows\) is given this step/).waitFor();
    await language.selectOption({ label: 'Python' });
    await page.getByRole('tab', { name: 'Preview' }).click();
    await page.getByRole('button', { name: 'Preview it' }).click();
    await page.getByRole('columnheader', { name: 'rating' }).waitFor();
    assert.match(await page.locator('[data-code-run="1"]').innerText(), /^Step 1: Python, run in Silo's sandbox \(CPython 3\.12 for WASI\) [\d,.]+ (ms|s) in all\.$/);
    await shot(page, 'pipeline-code-step');
    // This Silo has no container tier: Rust is refused, saying so, rather than run elsewhere.
    await page.getByRole('tab', { name: 'Build' }).click();
    await language.selectOption({ label: 'Rust' });
    await page.getByRole('tab', { name: 'Preview' }).click();
    await page.getByRole('button', { name: /^Preview it/ }).click();
    await page.getByText(/Code in Rust needs Silo's container tier/).waitFor();
    assert.deepEqual(problems, []);
  });

  test('the capability registry (ENG-622): a block found by what it does and tried on values typed in; one written, published once its tests pass, and used as a pipeline\'s step', async () => {
    await page.goto(`${origin}/studio/blocks/`);
    await page.getByLabel('Find a block').fill('rows that meet');
    await page.getByRole('link', { name: /Filter rows/ }).click();
    await page.getByRole('heading', { name: 'Filter rows' }).waitFor();
    await page.getByLabel('table (a table)').fill('[{ "part": "A", "units": 1 }, { "part": "B", "units": 5 }]');
    await page.getByLabel('Its settings').fill('{ "cel": "units > 2" }');
    await page.getByRole('button', { name: 'Run it' }).click();
    await page.getByText(/^Ran in Silo's engine/).waitFor();
    assert.deepEqual(await page.getByRole('table', { name: 'table' }).getByRole('row').allInnerTexts(), ['part\tunits', 'B\t5']);

    await page.goto(`${origin}/studio/blocks/`);
    await page.getByRole('button', { name: 'New block' }).click();
    const dialog = page.getByRole('dialog', { name: 'New block' });
    await dialog.getByLabel('Name', { exact: true }).first().fill('rows_on');
    await dialog.getByLabel('Title').fill('Rows on');
    await dialog.getByLabel('What it does').fill('Passes every row on as it is');
    await dialog.getByRole('button', { name: 'Test and publish' }).click();
    await page.waitForURL(/\/studio\/blocks\/\?block=rows_on/);
    await page.getByRole('heading', { name: 'Rows on' }).waitFor();
    await page.getByText('Last run 1 of 1 passed.').waitFor();
    await shot(page, 'block-published');

    await page.goto(`${origin}/studio/pipelines/`);
    await page.getByRole('button', { name: 'New pipeline' }).first().click();
    const pipe = page.getByRole('dialog', { name: 'New pipeline' });
    await pipe.getByLabel('Name', { exact: true }).first().fill('Supplier blocks');
    await pipe.getByLabel('Reads').selectOption({ label: 'All suppliers' });
    await pipe.getByLabel('Rating rating').check();
    await pipe.getByRole('button', { name: 'Make the pipeline' }).click();
    await page.waitForURL(/\/studio\/pipelines\/\?pipeline=/);
    const steps = section('Steps');
    await steps.getByLabel('Step', { exact: true }).selectOption({ label: 'Use a block' });
    await steps.getByRole('button', { name: 'Add the step' }).click();
    await steps.getByRole('listitem', { name: 'Step 1: Use a block' }).getByLabel('Block').selectOption({ label: 'Rows on (rows_on)' });
    await page.getByRole('tab', { name: 'Preview' }).click();
    await page.getByRole('button', { name: 'Preview it' }).click();
    await page.getByRole('columnheader', { name: 'rating' }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a notebook (D239): suppliers read, grouped by region in a transform, summarised and drawn, saved and run', async () => {
    await page.goto(`${origin}/studio/notebooks/`);
    await newThing('New notebook', 'Supplier review', 'Make the notebook');
    await page.waitForURL(/\/studio\/notebooks\/\?notebook=/);
    const cell = (n: number) => page.getByRole('listitem', { name: new RegExp(`^Cell ${n}:`) });
    const add = async (kind: string) => {
      await page.getByLabel('Cell', { exact: true }).selectOption({ label: kind });
      await page.getByRole('button', { name: 'Add the cell' }).click();
    };
    await cell(1).getByLabel('Text').fill('How suppliers are rated across regions.');
    await add('Objects');
    await cell(2).getByLabel('Object set').selectOption({ label: 'All suppliers' });
    await cell(2).getByLabel('Region', { exact: true }).check();
    await cell(2).getByLabel('Rating', { exact: true }).check();
    await add('Transform');
    const first = cell(3).getByRole('listitem', { name: 'Step 1: Keep rows where' });
    await first.getByLabel('Condition').fill('rating > 0');
    await cell(3).getByLabel('Step', { exact: true }).selectOption({ label: 'Group and measure' });
    await cell(3).getByRole('button', { name: 'Add the step' }).click();
    const group = cell(3).getByRole('listitem', { name: 'Step 2: Group and measure' });
    await measureByRegion(group);
    await group.getByText('Makes region, suppliers, average.').waitFor();
    await add('Statistics');
    await cell(4).getByLabel('Of', { exact: true }).selectOption('objects_1');
    await add('Chart');
    await cell(5).getByLabel('Of', { exact: true }).selectOption('table_1');
    // The transform's columns, known from its steps before it is run, are offered.
    await cell(5).getByLabel('Category column').selectOption('region');
    await cell(5).getByLabel('Summed column').selectOption('suppliers');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast('Saved').waitFor();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await cell(3).getByRole('columnheader', { name: 'average' }).waitFor();
    assert.ok(await cell(3).getByRole('row').count() >= 3, 'a row per region');
    await cell(4).getByRole('table', { name: 'Statistics' }).getByRole('rowheader', { name: 'rating' }).waitFor();
    await cell(5).getByRole('img', { name: /^Bars: \d+ categories$/ }).waitFor();
    await cell(4).scrollIntoViewIfNeeded();
    await shot(page, 'notebook');
    assert.deepEqual(problems, []);
  });

  test('a model (D240): made over suppliers to predict their region, trained, and its version saying why twelve objects are too few', async () => {
    await page.goto(`${origin}/studio/models/`);
    await page.getByRole('button', { name: 'New model' }).first().click();
    const made = page.getByRole('dialog', { name: 'New model' });
    await made.getByLabel('Name', { exact: true }).fill('Region from rating');
    await made.getByLabel('Learning from').selectOption({ label: 'All suppliers' });
    await made.getByLabel('The property it predicts').selectOption({ label: 'Region' });
    await made.getByLabel('Rating', { exact: true }).check();
    await made.getByRole('button', { name: 'Make the model' }).click();
    await page.waitForURL(/\/studio\/models\/\?model=/);
    await page.getByRole('button', { name: 'Train a version' }).click();
    await page.getByRole('table', { name: 'Versions' }).getByText(/Did not train: only 12 objects have a label you may see; at least 20 are needed/).waitFor();
    await shot(page, 'model');
    assert.deepEqual(problems, []);
  });

  test('an AI agent (D236): made with a brief and a type, a brief with an email refused, talked to in Ask with its brief shown and sent', async () => {
    await page.goto(`${origin}/studio/agents/`);
    await newThing('New AI agent', 'Supplier scout', 'Make the AI agent');
    await page.waitForURL(/\/studio\/agents\/\?agent=/);
    await page.getByLabel('Brief').fill('Escalate disputes to buyer@acme.example.');
    await page.getByText(/This looks like it holds a record value/).waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'looks like a record value' }).waitFor();
    const brief = 'Preferred suppliers are rated 4 or more.';
    await page.getByLabel('Brief').fill(brief);
    await page.getByRole('checkbox', { name: 'Suppliers' }).check();
    await page.getByRole('checkbox', { name: 'Find objects' }).uncheck();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await toast(/^Saved/).waitFor();
    await shot(page, 'ai-agent');

    await page.getByRole('button', { name: 'Talk to it' }).click();
    await page.waitForURL(/\/ask\/(?:[a-z-]+\/)?\?thread=/);
    const banner = page.getByRole('complementary', { name: 'AI agent' });
    await banner.getByText('Asking Supplier scout').waitFor();
    await banner.getByText('Its brief').click();
    await banner.getByText(brief).waitFor();
    await page.getByLabel('Your question').fill('Which suppliers are preferred?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.getByText('Silo couldn\'t understand that question.').first().waitFor();
    const sent = asked.at(-1)!;
    assert.deepEqual([sent.aiAgent?.name, sent.aiAgent?.brief, sent.aiAgent?.objectTypeIds.length, sent.aiAgent?.tools], ['Supplier scout', brief, 1, ['answer']]);
    await shot(page, 'ai-agent-ask');
    assert.deepEqual(problems, []);
  });

  test('the library (ENG-563): everything built so far in one list, filtered by kind and found by name, each opening where it is worked on', async () => {
    await page.goto(`${origin}/studio/`);
    await page.waitForURL(`${origin}/studio/library/`);
    const library = page.getByRole('table', { name: 'Library' });
    await library.getByRole('row').filter({ hasText: 'Region from rating' }).filter({ hasText: 'ML model' }).waitFor();
    await shot(page, 'studio-library');
    for (const kind of ['App', 'Workbook', 'Report', 'Pipeline', 'Notebook', 'ML model', 'AI agent']) {
      await library.getByRole('cell', { name: kind, exact: true }).first().waitFor();
    }
    // One list, no tab per kind; ENG-763: the AI engineer is the area's other section, beside it.
    assert.deepEqual((await page.getByRole('navigation', { name: 'Apps and tools sections' }).getByRole('link').allInnerTexts()).map((t) => t.trim()),
      ['Library', 'AI engineer'], 'one list: no tabs of kinds');
    await page.getByLabel('Kind').selectOption('model');
    await page.waitForURL(/kind=model/);
    await library.getByRole('row').filter({ hasText: 'Region from rating' }).waitFor();
    assert.equal(await library.getByRole('cell', { name: 'Workbook', exact: true }).count(), 0, 'filtered to models');
    await page.getByLabel('Kind').selectOption('');
    await page.getByLabel('Find by name').fill('Region from');
    await page.waitForURL(/q=Region/);
    await library.getByRole('link', { name: 'Region from rating' }).click();
    await page.waitForURL(/\/studio\/models\/\?model=/);
    assert.deepEqual(problems, []);
  });

  test('a question worked out (ENG-625): computed as the asker, its checks and its picture shown; held only as an answer\'s result is', async () => {
    const draw = 'def main(input):\n    bars = "".join(f\'<rect x="0" y="{i * 20}" width="{r["suppliers"] * 50}" height="16"/>\' for i, r in enumerate(input["rows"]))\n'
      + '    return f\'<svg viewBox="0 0 300 60">{bars}</svg>\'\n';
    computeAnswer = {
      outcome: 'computation', tokensCharged: 2, rephraseUncharged: false, purpose: 'How many suppliers have each rating', draft: {},
      computation: {
        document: {
          schemaVersion: '1', inputs: [{ id: 'suppliers', objectTypeId: r.type('supplier').id, propertyIds: [r.prop('supplier', 'rating')], limit: 10_000 }],
          steps: [
            { op: 'filter', cel: 'rating != null && rating < 50' },
            { op: 'aggregate', by: ['rating'], measures: [{ as: 'suppliers', fn: 'count' }] },
            { op: 'sort', by: [{ column: 'rating', direction: 'asc' }] },
          ],
        },
        checks: [{ kind: 'rows', name: 'One row for each rating', min: 3, max: 3 }], units: [{ column: 'suppliers', unit: 'count' }],
        visual: { language: 'python', source: draw },
      },
    };
    const thread = await r.gateway.call(createThread, { body: {} }, r.keyed(r.root));
    await page.goto(`${origin}/ask/threads/?thread=${thread.id}`);
    await page.getByLabel('Your question').fill('How many suppliers have each rating, worked out?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    const table = page.getByRole('table', { name: 'Worked out for turn 1' });
    await table.getByRole('row').nth(3).waitFor();
    await page.getByText('How many suppliers have each rating', { exact: true }).waitFor();
    assert.deepEqual((await table.getByRole('row').allInnerTexts()).slice(1), ['10\t4', '11\t4', '12\t3']);
    assert.deepEqual((await table.getByRole('columnheader').allInnerTexts()).map((h) => h.trim()), ['rating', 'suppliers']);
    await page.getByText('Checked before it was shown: 3 checks passed').waitFor();
    // Its picture, drawn in the sandbox, shown where no script runs: a bar for each rating.
    assert.equal(await page.frameLocator('iframe[title="How many suppliers have each rating"]').locator('rect').count(), 3);
    await page.getByRole('button', { name: 'Keep it as a table' }).waitFor();
    await page.getByText('How Silo worked it out').click();
    await page.getByText('Group and measure').waitFor();
    await shot(page, 'ask-computed');
    // Its result is held only as long as an answer's result is (then worked out again on asking): read again now, still there.
    await page.reload();
    await page.getByRole('table', { name: 'Worked out for turn 1' }).getByRole('row').nth(3).waitFor();
    computeAnswer = undefined;
    assert.deepEqual(problems, []);
  });

  test('a harder question answered in steps (37.8): the answer, what each step did, and the chain opened in Analysis', async () => {
    // The chain compile would make: every supplier, then how many by region.
    const made = await r.gateway.call(createAnalysis, { body: { steps: [
      { operation: 'filter', base: { objectTypeId: r.type('supplier').id } },
      { operation: 'group', input: 1, groupBy: [{ property: r.prop('supplier', 'region') }], measures: [{ fn: 'count', as: 'suppliers' }] },
    ] } }, r.cell.as(r.root));
    assert.equal(made.outcome, 'analysis');
    if (made.outcome !== 'analysis') return;
    const ran = await r.gateway.call(runAnalysis, { params: { manifestId: made.manifestId }, body: { analysisId: made.analysisId } }, r.cell.as(r.root));
    const last = ran.steps.at(-1)!;
    assert.equal(last.outcome, 'result');
    if (last.outcome !== 'result') return;
    chainAnswer = {
      outcome: 'plan', manifestId: made.manifestId, compileClass: 'advanced', tokensCharged: 3, rephraseUncharged: false, chain: made.steps,
      ran: { outcome: 'result', resultRef: last.results[0]!.queryId, ranAt: last.results[0]!.computedAt, reduced: false, incompleteSources: [] },
    };
    const thread = await r.gateway.call(createThread, { body: {} }, r.keyed(r.root));
    await page.goto(`${origin}/ask/threads/?thread=${thread.id}`);
    await page.getByLabel('Your question').fill('How many suppliers are in each region, step by step?');
    // Effort (7 Dec 2026, as Claude's): High asks the strongest model first and lets the question be answered in steps.
    const effort = page.getByRole('slider', { name: 'Effort' });
    await effort.focus();
    await page.keyboard.press('End');
    assert.equal(await effort.getAttribute('aria-valuetext').then((t) => t?.split('.')[0]), 'High');
    // D344: the answer held back a moment, so the page shows what Ask did, stage by stage, as recorded.
    await page.route('**/api/v1/ask/threads/*/turns', async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fulfill({ response }).catch(() => undefined);
    }, { times: 1 });
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    const working = page.getByRole('article', { name: 'Asking' });
    await working.getByText('Thinking').waitFor();
    await working.getByText('Worked out the steps to answer it').waitFor();
    await working.getByText(/Writing up the answer…|Wrote up the answer/).waitFor();
    await shot(page, 'ask-thinking');
    // The Ask workspace (4 Dec): the answer is composed in the conversation, at the width it needs.
    const turn1 = page.getByRole('article', { name: 'Turn 1' });
    await turn1.getByText('Answered in 2 steps: filter, then group.').waitFor();
    // What it took and what it was charged are the inspector's, beside the conversation, until closed.
    await turn1.getByRole('button', { name: 'Inspect' }).click();
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await inspector.getByText('3 tokens', { exact: true }).waitFor();
    await inspector.getByText(/^\d+s, \d+ steps$/).waitFor();
    await inspector.getByRole('heading', { name: 'How Silo worked it out' }).waitFor();
    await inspector.getByRole('button', { name: 'Close the inspector' }).click();
    // D418: Work on it opens it beside the conversation as a thing of its own; the conversation then says it in brief.
    // Named by what it is (an answer; a chart once shown as one) and what it is about.
    await turn1.getByRole('button', { name: 'Work on it' }).click();
    await page.getByRole('complementary', { name: /^Answer: How many suppliers are in each region/ }).waitFor();
    const pane = page.getByRole('complementary', { name: /How many suppliers are in each region/ });
    await pane.getByText('Answered in 2 steps: filter, then group.').waitFor();
    await turn1.getByRole('button', { name: 'Open beside', pressed: true }).waitFor();
    // D339: the question just asked shows above its answer, in this session.
    await page.getByRole('article', { name: 'Turn 1' }).getByText('How many suppliers are in each region, step by step?', { exact: true }).first().waitFor();
    assert.equal(asked.at(-1)!.advanced, true, 'asked as a harder question');
    assert.equal(asked.at(-1)!.effort, 'high', 'at the effort the person set');
    // Shown as a picture: a new version. Several regions: drawn as a ranking, north's bar first.
    await pane.getByRole('tab', { name: 'Visual' }).click();
    await pane.getByRole('button', { name: /^north: 4$/ }).first().waitFor();
    await pane.getByText('Saved as version 2: switched between summary, visual and table.').waitFor();
    await page.getByRole('complementary', { name: /^Chart: How many suppliers/ }).waitFor();
    // Undo shows the first version (its table) again; redo brings the picture back. Nothing is lost.
    await pane.getByRole('button', { name: 'Undo' }).click();
    await pane.getByText('Undone: showing version 1.').waitFor();
    await pane.getByRole('tab', { name: 'Table', selected: true }).waitFor();
    await pane.getByRole('button', { name: 'Redo' }).click();
    await pane.getByRole('button', { name: /^north: 4$/ }).first().waitFor();
    // Words of the person's own, then kept as a report whose answer stays live.
    await pane.getByRole('button', { name: 'Add a paragraph' }).click();
    await pane.getByLabel('Paragraph').fill('Counted from every supplier, by region.');
    await pane.getByRole('button', { name: 'Save', exact: true }).click();
    await pane.getByText('Counted from every supplier, by region.').waitFor();
    await pane.getByRole('button', { name: 'Version 3 of 3' }).waitFor();
    await shot(page, 'ask-answer');
    await pane.getByRole('button', { name: 'Keep as a report' }).click();
    await toast('Kept as a report').waitFor();
    await pane.getByRole('link', { name: 'Open the report' }).waitFor();
    // D419: with it open, the box asks about it; asked to, Ask changes it as a new version, its words referring to the
    // answer, which is drawn with its own sentence, worked out from the data.
    openReply = (open) => ({
      outcome: 'edit', tokensCharged: 1, rephraseUncharged: false,
      ops: [{ op: 'add', style: 'paragraph', text: `In words: {{${open.blocks.find((b) => b.kind === 'answer')!.id}}}.` }],
    });
    await page.getByText(/^Asking about How many suppliers are in each region/).waitFor();
    await page.getByLabel('Your question').fill('Add a line saying what it shows');
    await page.getByRole('slider', { name: 'Effort' }).focus();
    await page.keyboard.press('ArrowLeft');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.getByText('A paragraph added.').waitFor();
    assert.equal(asked.at(-1)!.effort, 'medium', 'back to Medium');
    assert.deepEqual(asked.at(-1)!.open?.blocks.map((b) => b.kind), ['answer', 'paragraph']);
    await pane.getByText(/^In words: Number of suppliers by region: highest north \(4\)/).waitFor();
    await pane.getByRole('button', { name: 'Version 4 of 4' }).waitFor();
    await shot(page, 'ask-changed');
    openReply = undefined;
    // D420: worked on as a table: sorted by a header (the whole answer is on its page), a column hidden, each a version;
    // then kept as a workbook, its answer a live range.
    await pane.getByRole('tab', { name: 'Table' }).click();
    await pane.getByRole('button', { name: 'Version 5 of 5' }).waitFor();
    const table = pane.getByRole('table').first();
    await table.getByRole('button', { name: /^Suppliers/ }).click();
    await pane.getByRole('button', { name: 'Version 6 of 6' }).waitFor();
    assert.equal(await table.getByRole('columnheader', { name: /Suppliers/ }).getAttribute('aria-sort'), 'ascending');
    assert.match(await table.locator('tbody tr').first().innerText(), /west/);
    await pane.getByRole('button', { name: /^Columns/ }).click();
    await page.getByRole('menuitemradio', { name: 'Region' }).click();
    await pane.getByRole('button', { name: 'Version 7 of 7' }).waitFor();
    assert.equal(await table.getByRole('columnheader', { name: 'Region' }).count(), 0);
    await pane.getByRole('button', { name: 'More ways to keep it' }).click();
    await page.getByRole('menuitem', { name: /Keep as a workbook/ }).click();
    await toast('Kept as a workbook').waitFor();
    await toast('Kept as a workbook').getByRole('button', { name: 'Open it' }).click();
    await page.waitForURL(/\/studio\/workbooks\/\?workbook=/);
    await page.getByText('north', { exact: true }).first().waitFor();
    await shot(page, 'ask-workbook');
    await page.goBack();
    await page.waitForURL(/\/ask\/threads\//);
    await pane.getByRole('link', { name: 'Open in Analysis' }).click();
    await page.waitForURL(/\/explorer\/analyses\/\?manifest=.+&analysis=/);
    await page.getByRole('list', { name: 'Steps' }).getByRole('listitem', { name: 'Step 2' }).waitFor();
    chainAnswer = undefined;
    assert.deepEqual(problems, []);
  });

  test('object view layouts (34.6): a layout made for suppliers from the generated one, checked first; the type shows what it opens with', async () => {
    await page.goto(`${origin}/studio/layouts/`);
    // D343: no custom layout yet, so the page is its setup screen, its next step the button.
    await page.getByRole('region', { name: 'No custom layouts yet' }).getByRole('button', { name: 'New layout' }).click();
    const made = page.getByRole('dialog', { name: 'New layout' });
    await made.getByLabel('For').selectOption({ label: 'Supplier' });
    await made.getByRole('button', { name: 'Check it first' }).click();
    await made.getByText('It validates').waitFor();
    await made.getByRole('button', { name: 'Make the layout' }).click();
    await page.waitForURL(/\/studio\/layouts\/\?edit=/);
    await page.getByRole('heading', { name: 'Supplier layout' }).waitFor();
    await section('The layout').waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Branches' }).count(), 0, 'a layout has no branches');
    // A draft is not in force: suppliers still open with the generated layout; the draft is listed as yours.
    await page.goto(`${origin}/studio/layouts/`);
    await page.getByRole('heading', { name: 'In force' }).waitFor();
    await section('Your layouts').getByRole('link', { name: /Supplier/ }).first().waitFor();
    await section('What a type opens with').getByLabel('Type').selectOption({ label: 'Supplier' });
    await page.getByText('Generated', { exact: true }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('D423: a metric widget shows one of the organisation\'s metrics, defined once on the model, worked out with its target', async () => {
    const branch = await r.gateway.call(openBranch, { body: { name: 'metrics' } }, r.keyed(r.root));
    await r.gateway.call(putMetric, { params: { branchId: branch.id, apiName: 'top_rated_share' }, body: {
      displayName: 'Top rated share', objectType: 'supplier', measure: 'share', share: [{ property: 'rating', op: 'gte', value: 50 }], unit: 'percent', better: 'higher', target: 50,
    } as never }, r.keyed(r.root));
    const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'A metric' } }, r.keyed(r.root));
    await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
    await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));

    await page.goto(`${origin}/studio/apps/`);
    await newThing('New app', 'Scorecard', 'Create the app');
    await page.waitForURL(/\/studio\/apps\/\?edit=/);
    await addWidget('Metric');
    await widget('Metric').getByLabel('Figure').selectOption({ label: 'Top rated share' });
    // Shown as defined: no set or measure to choose.
    assert.equal(await widget('Metric').getByLabel('Shows').count(), 0);
    await page.getByRole('button', { name: 'Save the draft' }).click();
    await toast('Saved. It validates.').waitFor();
    // One of twelve suppliers rates 50 or more: worked out for whoever opens the app, against its target.
    const shown = frame('Metric');
    await shown.getByText('8.3%', { exact: true }).waitFor();
    await shown.getByText('Off target (at least 50%)', { exact: true }).waitFor();
    await shot(page, 'studio-metric');
    assert.deepEqual(problems, []);
  });

  test('an app described in words: drafted by Silo\'s AI while the editor shows it, its custom piece drawn and picking, changed by asking and undone', async () => {
    // A custom piece's code, as the AI would write it: a card for each supplier, picking it.
    const cards = 'function main(data: any) { const s = data.sources.suppliers; const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";"); '
      + 'return { html: s.rows.map((r: any) => `<button class="card" data-select="${esc(r.id)}">${esc(r.values.name)} <b>${esc(r.values.rating)}</b></button>`).join(""), css: ".card { color: var(--accent); }" }; }';
    const app = (extra: unknown[] = []) => ({
      variables: [{ name: 'suppliers', kind: 'objectSet', objectType: 'supplier' }],
      pages: [{ id: 'board', title: 'Suppliers', widgets: [
        { id: 'how_many', kind: 'metric', grid: [1, 1, 3, 2], title: 'Suppliers', source: 'suppliers', aggregate: 'count' },
        { id: 'cards', kind: 'custom', grid: [1, 3, 8, 6], title: 'Supplier cards', sources: [{ variable: 'suppliers', properties: ['name', 'rating'] }], selects: 'picked', code: cards },
        { id: 'detail', kind: 'propertyList', grid: [9, 3, 4, 6], title: 'Picked supplier', source: 'picked', properties: ['name', 'rating'] },
        ...extra,
      ] }],
      events: [],
    });
    r.modelReplies.push({ name: 'Supplier board', description: 'Every supplier as a card, with the picked one beside them.', app: app(), assumptions: ['Every supplier is shown, not only the best rated.'], notDone: [] });
    await page.goto(`${origin}/studio/apps/`);
    await page.getByRole('button', { name: 'New app' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New app' });
    await dialog.getByLabel('What should the app do?').fill('A board of our suppliers, a card for each with its rating, and the picked one\'s details beside them');
    await dialog.getByRole('button', { name: 'Draft the app' }).click();
    await page.waitForURL(/\/studio\/apps\/\?edit=/);
    await page.getByText('Silo drafted this app').waitFor({ timeout: 60_000 });
    await page.getByRole('heading', { name: 'Supplier board', level: 1 }).waitFor();
    await page.getByText('What Silo assumed (1)').click();
    await page.getByText('Every supplier is shown, not only the best rated.').waitFor();
    await shot(page, 'studio-drafted');

    // Previewed: the piece drawn by its code on the server, shown where no script runs, and a card picks its supplier.
    await page.getByRole('link', { name: 'Preview draft 1' }).click();
    const piece = page.frameLocator('iframe[title="Supplier cards"]');
    await piece.locator('[data-select]').first().waitFor({ timeout: 30_000 });
    assert.equal(await page.locator('iframe[title="Supplier cards"]').getAttribute('sandbox'), 'allow-same-origin');
    await piece.locator('[data-select]').first().click();
    await section('Picked supplier').getByText('Rating').waitFor();
    await shot(page, 'studio-piece');

    // Changed by asking, and undone.
    r.modelReplies.push({ name: 'Supplier board', description: '', app: app([{ id: 'intro', kind: 'markdown', grid: [4, 1, 9, 2], title: 'About', text: '## {{count:suppliers}} suppliers' }]), assumptions: [], notDone: [] });
    await page.getByRole('link', { name: 'Edit' }).click();
    await page.getByRole('textbox', { name: 'Ask Silo to change it' }).fill('Add a heading saying how many suppliers there are');
    await page.getByRole('button', { name: 'Change it' }).click();
    await page.getByText('Silo changed the draft as you asked').waitFor({ timeout: 60_000 });
    await frame('Text').waitFor();
    await page.getByRole('button', { name: 'Undo this change' }).click();
    await toast('Undone: the draft is as it was').waitFor();
    await frame('Text').waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
  });

  test('custom pieces turned off (ENG-569): in Settings after a warning; the palette and the piece say so, the piece with the way back; on again, drawn', async () => {
    const editor = page.url();
    assert.match(editor, /\/studio\/apps\/\?edit=/, 'the app drafted above, in its editor');
    await page.goto(`${origin}/settings/custom-pieces/`);
    const allowed = page.getByRole('switch', { name: 'Apps may hold custom pieces' });
    assert.equal(await allowed.getAttribute('aria-checked'), 'true');
    await allowed.click();
    const warning = page.getByRole('dialog', { name: 'Turn custom pieces off?' });
    await warning.getByText('Apps still open, but custom pieces won', { exact: false }).waitFor();
    await warning.getByRole('button', { name: 'Turn off' }).click();
    await toast('Custom pieces off').waitFor();
    await page.locator('[role="switch"][aria-checked="false"]').waitFor();
    await shot(page, 'settings-custom-pieces-off');

    // The editor offers none; the draft's preview says why its piece is not drawn, and where to turn them on.
    await page.goto(editor);
    const offered = page.getByRole('button', { name: 'Custom piece', exact: true });
    await offered.waitFor();
    assert.equal(await offered.isDisabled(), true);
    await page.getByText('Turned off by your organisation').waitFor();
    await page.getByRole('link', { name: 'Preview draft 1' }).click();
    await page.getByText('Custom pieces are off').waitFor({ timeout: 30_000 });
    await page.getByRole('link', { name: 'Custom piece settings' }).waitFor();
    await section('Picked supplier').waitFor();
    await shot(page, 'studio-piece-off');

    // On again: no warning, and the piece is drawn.
    await page.getByRole('link', { name: 'Custom piece settings' }).click();
    await page.getByRole('switch', { name: 'Apps may hold custom pieces' }).click();
    await toast('Custom pieces on').waitFor();
    await page.goto(editor);
    await page.getByRole('link', { name: 'Preview draft 1' }).click();
    await page.frameLocator('iframe[title="Supplier cards"]').locator('[data-select]').first().waitFor({ timeout: 30_000 });
    assert.deepEqual(problems, []);
  });

  test('D374: Ask names what it cannot answer about yet: a system still being connected, with the way to finish it', async () => {
    // Last in this file: a connection of the organisation's own connector needs the plan gate lifted, as Enterprise has it.
    await r.cell.migrate.query('delete from billing.entitlements where organisation_id = $1', [r.cell.org]);
    const crm = await r.gateway.call(getConnection, { params: { connectionId: r.crm } }, r.cell.as(r.root));
    const ledger = await r.gateway.call(createConnection, { body: { connectorId: crm.connectorId, name: 'Ledger', owningScopeId: crm.owningScopeId } }, r.keyed(r.root));
    await page.goto(`${origin}/ask/threads/`);
    const notice = page.getByText('What Ask cannot answer about yet');
    await notice.waitFor();
    const item = page.getByRole('listitem').filter({ hasText: 'Ledger is still being connected.' });
    assert.equal(await item.getByRole('link', { name: 'Finish connecting it' }).getAttribute('href'), `/connect/connections/?connection=${ledger.id}`);
    assert.equal(await page.getByRole('listitem').filter({ hasText: 'crm is connected, but nothing reads it yet' }).count(), 0, 'a system its types read is not named');
    assert.deepEqual(problems, []);
  });
});

/** A group and measure step, chosen from its columns: grouped by region, counted as suppliers, and the average rating. */
async function measureByRegion(step: import('playwright-core').Locator): Promise<void> {
  await step.getByLabel('region', { exact: true }).check();
  await step.getByLabel('Measure 1 name').fill('suppliers');
  await step.getByRole('button', { name: 'Add a measure' }).click();
  await step.getByLabel('Measure 2', { exact: true }).selectOption({ label: 'Average' });
  await step.getByLabel('Measure 2 of').selectOption('rating');
  // The name follows what it measures until it is given one.
  assert.equal(await step.getByLabel('Measure 2 name').inputValue(), 'avg_rating');
  await step.getByLabel('Measure 2 name').fill('average');
}

async function expectCell(cell: import('playwright-core').Locator, text: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if ((await cell.innerText()).trim() === text) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal((await cell.innerText()).trim(), text);
}
