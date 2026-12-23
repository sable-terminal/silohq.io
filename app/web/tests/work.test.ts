// Work in a browser (8 Dec 2026; docs/siloWorkProgramme.doc.md): a skill's page and its tabs; the work done on a sheet,
// what is flagged settled in the drawer, the deliverable produced and the settled work kept as a test case; and a change
// asked of Silo, made as a new draft version (the stand-in model answers). Real processes: compile, planner, executor,
// files, workspace, gateway; the suppliers are the recognition cell's synthetic ones.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { downloadFile } from '../../server/src/contracts/files/file.contract.ts';
import { createSkill, decideSkillVersion, getWorkRun, startWorkRun, submitSkillVersion } from '../../server/src/contracts/workspace/work.contract.ts';
import { skillDefinition } from '../../server/src/contracts/workspace/skill.contract.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createFilesService } from '../../server/src/routes/files/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { service as canvasLayoutService } from '../../server/src/routes/canvas-layout/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as studioService } from '../../server/src/routes/studio/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { LOCAL } from '../../server/tests/infra/services.helper.ts';
import { createMemoryStore } from '../../server/tests/services/memoryStore.helper.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
let skillId: string;
let timesheetId: string;
const problems: string[] = [];

/** A job with no lookup: a timesheet checked by the person's own rules. Lookups have their own test below. */
const timesheet = skillDefinition.parse({
  schemaVersion: '1',
  inputs: [{ kind: 'table', key: 'sheet', label: 'Timesheet', required: true, columns: [
    { key: 'person', header: 'Person', type: 'text', required: true }, { key: 'hours', header: 'Hours', type: 'number', required: true },
  ] }],
  items: { from: 'sheet', label: 'person' },
  fields: [
    { key: 'person', label: 'Person', type: 'text', required: true, source: { kind: 'column', column: 'person' } },
    { key: 'hours', label: 'Hours', type: 'number', required: true, source: { kind: 'column', column: 'hours' }, rules: [{ cel: 'value <= 12.0', message: 'no more than 12 hours a day' }] },
  ],
  checks: [{ key: 'long', label: 'Long day', cel: 'item.hours <= 10.0', message: 'over 10 hours: a manager decides', severity: 'review' }],
  deliverables: [{ key: 'approved', name: 'Approved hours', kind: 'spreadsheet', columns: ['person', 'hours'] }],
});

const definition = (withRating: boolean) => skillDefinition.parse({
  schemaVersion: '1',
  inputs: [{ kind: 'table', key: 'list', label: 'Supplier list', required: true, columns: [{ key: 'supplier', header: 'Supplier', type: 'text', required: true }] }],
  items: { from: 'list', label: 'supplier' },
  lookups: [{ key: 'sup', label: 'The supplier', objectType: 'supplier', match: [{ property: 'name', field: 'supplier' }] }],
  fields: [
    { key: 'supplier', label: 'Supplier', type: 'text', required: true, source: { kind: 'column', column: 'supplier' } },
    { key: 'region', label: 'Region', type: 'text', required: true, source: { kind: 'record', lookup: 'sup', property: 'region' } },
    ...(withRating ? [{ key: 'rating', label: 'Rating', type: 'number', required: true, source: { kind: 'record', lookup: 'sup', property: 'rating' } }] : []),
  ],
  checks: withRating ? [{ key: 'rated', label: 'Rated', cel: 'item.rating >= 11.0', message: 'rated under 11', severity: 'review' }] : [],
  deliverables: [{ key: 'sheet', name: 'Supplier sheet', kind: 'spreadsheet', columns: withRating ? ['supplier', 'region', 'rating'] : ['supplier', 'region'] }],
});

describe('Work in a browser', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    r = await startRecognitionCell([
      { definition: compileService, name: 'compile' },
      { definition: createFilesService({ store: createMemoryStore() }), name: 'files', env: { OBJECT_STORE: 's3', OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true' } },
      { definition: studioService, name: 'studio', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      { definition: canvasLayoutService, name: 'canvas-layout', env: { REDIS_STATE_URL: `${LOCAL.redisUrl}/2` } },
      { definition: createAskService({ engine: unavailableEngine }), name: 'ask' },
      { definition: createGatewayService(), name: 'gateway', env: { ...gateway.env, GATEWAY_REQUESTS_PER_SESSION: '100000' } },
    ], { standInRoles: ['compile', 'compile_advanced'] });
    // Written by root, approved by someone who did not write it.
    const made = await r.gateway.call(createSkill, { body: { name: 'Supplier check', procedure: '# Supplier check\n\nEach supplier on the list, its region and rating.', definition: definition(true) as never } }, r.keyed(r.root));
    skillId = made.skill.id;
    const sent = await r.gateway.call(submitSkillVersion, { params: { skillId, version: 1 }, body: { lockVersion: made.version.lockVersion } }, r.cell.as(r.root));
    await r.gateway.call(decideSkillVersion, { params: { skillId, version: 1 }, body: { decision: 'approve', lockVersion: sent.lockVersion } }, r.cell.as(r.editor));
    const ts = await r.gateway.call(createSkill, { body: { name: 'Timesheet check', procedure: '# Timesheet check', definition: timesheet as never } }, r.keyed(r.root));
    timesheetId = ts.skill.id;
    const tsSent = await r.gateway.call(submitSkillVersion, { params: { skillId: timesheetId, version: 1 }, body: { lockVersion: ts.version.lockVersion } }, r.cell.as(r.root));
    await r.gateway.call(decideSkillVersion, { params: { skillId: timesheetId, version: 1 }, body: { decision: 'approve', lockVersion: tsSent.lockVersion } }, r.cell.as(r.editor));
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/work/skills/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/work/skills/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  const main = () => page.locator('main');

  test('the library and a skill\'s page: how it works, field by field; its versions; no test cases yet', async () => {
    await main().getByText('Supplier check').click();
    await page.waitForURL(/skill=/);
    await main().getByText('Version 1 in use').waitFor();
    // Field by field, where each value comes from.
    await main().getByText('Region', { exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Versions' }).click();
    await main().getByRole('cell', { name: 'Approved' }).waitFor();
    await page.getByRole('tab', { name: 'Test cases' }).click();
    await main().getByText('No test cases yet').waitFor();
    assert.deepEqual(problems, []);
  });

  test('the work done on a sheet: what is flagged settled in the drawer, produced, then kept as a test case', async () => {
    await page.goto(`${origin}/work/skills/?skill=${timesheetId}`);
    await main().getByRole('button', { name: 'Do this work' }).click();
    const start = page.getByRole('dialog', { name: 'Start the work' });
    await start.getByLabel('Timesheet').setInputFiles({ name: 'week.csv', mimeType: 'text/csv', buffer: Buffer.from('Person,Hours\nAsha,8\nBen,11\nCara,14\n') });
    await start.getByRole('button', { name: 'Start' }).click();
    await page.waitForURL(/run=/);
    await main().getByText('For your review').waitFor({ timeout: 60_000 });
    assert.match(await main().getByRole('group', { name: 'What it found' }).innerText(), /3\s*items/);
    const row = (label: string) => main().locator('table tbody tr').filter({ has: page.getByRole('rowheader', { name: label }) });
    // Ben's long day: a manager accepts it, with why. Cara's 14 hours break the person's own rule: set to what was agreed.
    await row('Ben').getByRole('rowheader').getByRole('button').click();
    let d = page.getByRole('dialog', { name: 'Ben' });
    await d.getByText(/over 10 hours: a manager decides/).waitFor();
    await d.getByLabel('Why').fill('Release weekend, agreed in advance');
    await d.getByRole('button', { name: 'Accept as it is' }).click();
    await row('Cara').locator('td').nth(1).getByRole('button').click();
    d = page.getByRole('dialog', { name: 'Cara: Hours' });
    await d.getByText(/no more than 12 hours a day/).waitFor();
    await d.getByLabel('Set Hours').fill('12');
    await d.getByLabel('Why').fill('Capped at 12; the rest is overtime');
    await d.getByRole('button', { name: 'Use this value' }).click();
    await main().getByRole('button', { name: 'Apply and work it out again' }).click();
    // What depends on a value a person set follows it: 12 hours is still a long day, so a manager decides that too.
    await main().getByRole('group', { name: 'What it found' }).filter({ hasText: /1\s*still open/ }).waitFor({ timeout: 60_000 });
    await row('Cara').getByRole('rowheader').getByRole('button').click();
    d = page.getByRole('dialog', { name: 'Cara' });
    await d.getByText(/over 10 hours: a manager decides/).waitFor();
    await d.getByLabel('Why').fill('Agreed for the release');
    await d.getByRole('button', { name: 'Accept as it is' }).click();
    await main().getByRole('button', { name: 'Apply and work it out again' }).click();
    await main().getByRole('group', { name: 'What it found' }).filter({ hasText: /0\s*still open/ }).waitFor({ timeout: 60_000 });
    await main().getByRole('button', { name: 'Produce them' }).click();
    await main().getByRole('heading', { name: 'What it produced' }).waitFor({ timeout: 60_000 });
    await main().getByText('Approved hours').waitFor();
    await page.getByRole('button', { name: 'Keep as a test case' }).click();
    const keep = page.getByRole('dialog', { name: 'Keep as a test case' });
    await keep.getByLabel('Name').fill('A week with a long day');
    await keep.getByRole('button', { name: 'Keep it' }).click();
    await page.getByRole('status').filter({ hasText: /Kept: every new version/ }).first().waitFor();
    await page.goto(`${origin}/work/skills/?skill=${timesheetId}&tab=tests`);
    await main().getByText('A week with a long day').waitFor();
    await main().getByText('Not run on it yet').waitFor();
    assert.deepEqual(problems, []);
  });

  test('records looked up as the person: found where the systems agree; where they disagree on the key, said so, never "none"', async () => {
    // The recognition cell's suppliers come from two systems that disagree on the first five's names (8 Dec 2026: why a
    // list of those once found nothing). Foxtrot and Golf they agree on; Acme they do not.
    const csv = 'Supplier\nFoxtrot\nGolf\nAcme\n';
    const started = await r.gateway.call(startWorkRun, { body: { skillId, inputs: { list: { upload: { name: 'suppliers.csv', contentBase64: Buffer.from(csv).toString('base64') } } } } }, r.keyed(r.root));
    for (let i = 0; i < 120; i += 1) {
      const got = await r.gateway.call(getWorkRun, { params: { runId: started.id } }, r.cell.as(r.root));
      if (got.run.state !== 'queued' && got.run.state !== 'working') break;
      await new Promise((resolve) => { setTimeout(resolve, 250); });
    }
    await page.goto(`${origin}/work/runs/?run=${started.id}`);
    const table = page.getByRole('table', { name: 'Every value of every item, with what is flagged' });
    const row = (name: string) => table.getByRole('row').filter({ has: page.getByRole('rowheader', { name }) });
    await row('Foxtrot').getByText('north', { exact: true }).waitFor();
    await row('Golf').getByText('west', { exact: true }).waitFor();
    await row('Acme').getByRole('button').nth(2).click();
    await page.getByRole('dialog').getByText(/systems disagree on name, and one may be it: match on registration instead/).first().waitFor();
    assert.deepEqual(problems, []);
  });

  test('a change asked for in words: Silo makes it as a new draft, the version in use stays in use', async () => {
    r.modelReplies.push({
      name: 'ignored', description: 'ignored', procedure: '# Supplier check\n\nEach supplier on the list and its region.', definition: definition(false), questions: [], assumptions: [],
    });
    await page.goto(`${origin}/work/skills/?skill=${skillId}`);
    await main().getByRole('button', { name: 'Ask for a change' }).click();
    const d = page.getByRole('dialog', { name: 'Ask for a change' });
    await d.getByLabel('What should change?').fill('Leave the rating out: we only need the region now.');
    await d.getByRole('button', { name: 'Make the change' }).click();
    await page.getByRole('tab', { name: 'Versions' }).click();
    await main().getByRole('cell', { name: /Leave the rating out: we only need the region now\. \(changed by Silo\)/ }).waitFor({ timeout: 60_000 });
    await main().getByText('Version 1 in use').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a skill as a folder (ENG-565): exported into Files from its approved version, and imported back as a new draft of the importer\'s', async () => {
    await page.goto(`${origin}/work/skills/?skill=${timesheetId}`);
    await main().getByRole('button', { name: 'Export', exact: true }).click();
    const done = main().getByRole('region', { name: 'Version 1 exported as a folder' }).or(main().getByText('Version 1 exported as a folder')).first();
    await done.waitFor({ timeout: 30_000 });
    await main().getByText('Its tests are not in it: they hold your records.', { exact: false }).waitFor();
    await shot(page, 'skill-exported');
    const href = await main().getByRole('link', { name: 'Open it in Files' }).getAttribute('href');
    const fileId = new URL(href!, origin).searchParams.get('file')!;
    const zip = Buffer.from((await r.gateway.call(downloadFile, { params: { fileId } }, r.cell.as(r.root))).content, 'base64');

    // Imported from the library: a new draft, its names all found here.
    await page.goto(`${origin}/work/skills/`);
    await main().getByRole('button', { name: 'Import a skill' }).click();
    const d = page.getByRole('dialog', { name: 'Import a skill' });
    await d.locator('input[type="file"]').setInputFiles({ name: 'Timesheet check.silo-skill.zip', mimeType: 'application/zip', buffer: zip });
    await d.getByLabel('Its name here').fill('Timesheet check, imported');
    await d.getByRole('button', { name: 'Import', exact: true }).click();
    await d.getByText('Timesheet check, imported is a new draft').waitFor({ timeout: 30_000 });
    await d.getByText('Everything it names was found here.', { exact: false }).waitFor();
    await shot(page, 'skill-imported');
    await d.getByRole('button', { name: 'Open the skill' }).click();
    await page.waitForURL((url) => url.searchParams.get('skill') !== null && url.searchParams.get('skill') !== timesheetId);
    await main().getByText('Not approved yet').waitFor();
    assert.deepEqual(problems, []);
  });
});
