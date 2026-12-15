// Explorer and Cmd-K in a real browser (spec 34.1, 33.5), over a cell with an ontology and two
// fake systems: suppliers merged from a CRM and an ERP (five names disagree), and a type too
// large for the bounds. The types the person may see; a type's objects with disagreements
// shown, never resolved; facets with counts that filter the set; a type over the bounds
// refused with the bound stated, never its first members; a result saved as an object set
// and reopened; Cmd-K finding types and saved views. No script or style is blocked anywhere.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as searchService } from '../../server/src/routes/search/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import {
  readMyLearning, readMyModel, recordMyUses, resetMyLearning, saveMyCalculation, saveMyMetric, setMyName, shareMyElement,
} from '../../server/src/contracts/compile/personalModel.contract.ts';
import { getVocabulary } from '../../server/src/contracts/compile/compile.contract.ts';
import { grantConnection } from '../../server/src/contracts/policy/governance.contract.ts';
import { startRecognitionCell, type RecognitionCell } from '../../server/tests/services/recognition.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let r: RecognitionCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];
/** A supplier seen in the Object types preview: its type and Silo object id, for the search test. */
let supplier: { objectTypeId: string; objectId: string } | undefined;

describe('Explorer and Cmd-K in a browser', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    r = await startRecognitionCell([
      { definition: compileService, name: 'compile' },
      { definition: searchService, name: 'search' },
      { definition: createSiloesCaptureService({ schedule: false }), name: 'siloes-capture', env: { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' } },
      { definition: createWorkspaceService(), name: 'workspace' },
      // Every test here runs in one session, beyond the 600 requests a minute a person's session is allowed.
      { definition: createGatewayService(), name: 'gateway', env: { ...gateway.env, GATEWAY_REQUESTS_PER_SESSION: '100000' } },
    ]);
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/explorer/types/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/explorer/types/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await r?.close();
  });

  test('the types the person may see down the rail, each counted, and in one table; a type\'s objects, its disagreements shown and never resolved', async () => {
    // The production UI (3 Dec): Explore is one screen, every type down its rail with how many objects it holds now.
    const rail = page.getByRole('navigation', { name: 'Your data' });
    const card = (name: string) => rail.getByRole('link', { name: new RegExp(`^${name}\\b`) });
    await card('Suppliers').waitFor();
    assert.equal(await card('Events').count(), 1);
    await card('Suppliers').getByText(/^1[23]$/).waitFor();
    // With none chosen, every type in one table.
    await page.getByRole('table', { name: 'Object types' }).getByRole('link', { name: 'Suppliers' }).waitFor();
    // The rail's box filters the rail, and says so.
    await rail.getByRole('searchbox', { name: 'Filter the list of types and saved sets' }).fill('suppl');
    await page.waitForFunction(() => document.querySelectorAll('nav[aria-label="Your data"] a[href*="?type="]').length === 1);
    await shot(page, 'explorer-types');
    await card('Suppliers').click();
    const table = page.getByRole('table', { name: 'Objects' });
    await table.waitFor();
    const headers = await table.getByRole('columnheader').allTextContents();
    assert.equal(headers[0], 'Name', 'the title first');
    assert.ok(headers.includes('Registration') && headers.includes('Region'), headers.join(', '));
    await page.getByText(/^1[23] suppliers ·/).waitFor();
    // ENG-564: each such name is what the systems hold, side by side, so the suppliers can be told apart.
    const disputed = table.locator('[title^="The systems disagree"]');
    assert.ok(await disputed.count() >= 5, 'the five names the systems hold differently');
    assert.ok((await disputed.allTextContents()).some((t) => /^Acme Ltd( \(erp\))? \/ Acme Ltd( \(erp\))?$/.test(t.trim())), 'both names shown, neither chosen');
    assert.equal(await table.getByText('Systems disagree', { exact: true }).count(), 0, 'never a name standing in for the names');
    assert.equal(await table.getByText('Acme Ltd (erp)', { exact: true }).count(), 0, 'a disagreement is never resolved by picking a side');
    await shot(page, 'explorer-type');
    assert.deepEqual(problems, []);
  });

  test('a filter added from its values with counts narrows the set, shown as a chip; the filter is in the address; a column sorts it', async () => {
    await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Filter', exact: true }).click();
    const adding = page.getByRole('dialog', { name: 'Add a filter' });
    await adding.getByRole('button', { name: 'Region' }).click();
    const north = adding.getByLabel(/north\s+4/);
    await north.waitFor();
    await north.click();
    await page.getByText(/^4 suppliers match/).waitFor();
    assert.equal(await adding.getByLabel(/north\s+4/).isChecked(), true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Region: north' }).waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Pages of this result' }).count(), 0, 'four objects are one page');
    assert.match(page.url(), /[?&]f=/);
    await page.getByRole('columnheader', { name: /Rating/ }).getByRole('button').click();
    await page.waitForFunction(() => document.querySelector('th[aria-sort="ascending"]') !== null);
    await shot(page, 'explorer-facet');
    assert.deepEqual(problems, []);
  });

  test('a row chosen is previewed beside the list, in the address, without leaving it; the chip removes its filter', async () => {
    const table = page.getByRole('table', { name: 'Objects' });
    await table.getByRole('row').nth(1).click();
    const preview = page.getByRole('complementary', { name: /previewed$/ });
    await preview.waitFor();
    assert.match(page.url(), /[?&]o=/);
    await preview.getByRole('table', { name: 'Properties' }).waitFor();
    assert.equal(await preview.getByRole('link', { name: 'Open', exact: true }).count(), 1);
    await shot(page, 'explorer-preview');
    const opened = new URL(await preview.getByRole('link', { name: 'Open', exact: true }).getAttribute('href') ?? '', origin);
    supplier = { objectTypeId: opened.searchParams.get('type') ?? '', objectId: opened.searchParams.get('id') ?? '' };
    await preview.getByRole('button', { name: 'Close the preview' }).click();
    await preview.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Remove the filter on Region' }).click();
    await page.getByText(/^1[23] suppliers ·/).waitFor();
    await page.goBack();
    await page.getByText(/^4 suppliers match/).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a result saved as an object set, private to its owner, reopened and read again', async () => {
    await page.getByRole('button', { name: 'Save as a set' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Northern suppliers');
    assert.equal(await page.getByRole('checkbox', { name: /Ask about it by name/ }).isChecked(), true, 'put in their model unless they say not');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Saved as “Northern suppliers”: Ask understands it by name, for you alone').waitFor();

    // Cmd-K finds the saved view, and the type.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    const palette = page.getByRole('dialog', { name: 'Search' });
    await palette.getByRole('combobox').fill('Northern');
    const saved = palette.getByRole('option', { name: /Northern suppliers/ });
    await saved.waitFor();
    await shot(page, 'palette-search');
    await saved.click();
    await page.waitForURL(/\/explorer\/(?:[a-z-]+\/)?\?view=/);
    await page.getByRole('heading', { name: 'Northern suppliers' }).waitFor();
    await page.getByText('Your saved answer · read again now, as you').waitFor();
    await page.getByRole('list', { name: 'Northern suppliers' }).getByRole('link').nth(3).waitFor();
    assert.equal(await page.getByRole('region', { name: 'Northern suppliers' }).getByRole('link').count(), 4, 'its four members, by title');

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await palette.getByRole('combobox').fill('Suppl');
    await palette.getByRole('option', { name: /Supplier.*Open in Explore/ }).click();
    await page.waitForURL(/\/explorer\/(?:[a-z-]+\/)?\?type=/);
    assert.deepEqual(problems, []);
  });

  test('a type larger than the bounds is refused with the bound stated, never shown by its first members', async () => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Explore', exact: true }).click();
    // The rail keeps what it was filtered by while the person moves about; cleared, it lists every type again.
    const rail = page.getByRole('navigation', { name: 'Your data' });
    await rail.getByRole('searchbox', { name: 'Filter the list of types and saved sets' }).fill('');
    await rail.getByRole('link', { name: /^Events\b/ }).click();
    await page.getByText('Not shown', { exact: true }).waitFor();
    await page.getByText(/The bound is 50/).waitFor();
    assert.equal(await page.getByRole('table', { name: 'Objects' }).count(), 0, 'never shown by its first members');
    await shot(page, 'explorer-bound');
    assert.deepEqual(problems, []);
  });

  test('with no type the person may see, the catalogue is the way to the first ones, each step as it stands', async () => {
    // The real answer, its types taken out: as an organisation that has none yet sees it.
    await page.route('**/api/v1/vocabulary', async (route) => {
      const response = await route.fetch();
      const body = await response.json() as Record<string, unknown>;
      await route.fulfill({ response, json: { ...body, objectTypes: [], linkTypes: [], interfaces: [] } });
    });
    // The UI walkthrough: types the organisation has that the person may not see are said as such; this one has none at all.
    await page.route((url) => url.pathname === '/api/v1/ontology', async (route) => {
      const response = await route.fetch();
      const body = await response.json() as Record<string, unknown>;
      await route.fulfill({ response, json: { ...body, objectTypes: [] } });
    });
    await page.goto(`${origin}/explorer/types/`);
    // D342: the page is its setup screen; the connection step is done here, so deriving is next.
    const start = page.getByRole('region', { name: 'No object types yet' });
    await start.waitFor();
    const steps = start.getByRole('listitem');
    assert.equal(await steps.count(), 3, 'connect, derive, or define');
    await steps.nth(0).getByText(/\d+ connections? live/).waitFor();
    assert.match(await steps.nth(0).innerText(), /\(done\)/);
    await steps.nth(1).getByRole('link', { name: 'Make the model' }).waitFor();
    assert.equal(await start.getByRole('link', { name: 'Open the model' }).count(), 0, 'only the next step offers its button');
    assert.equal(await page.getByRole('searchbox', { name: 'Filter the list of types and saved sets' }).count(), 0, 'no filter over nothing');
    await shot(page, 'explorer-types-start');
    await page.unrouteAll({ behavior: 'wait' });
    await page.route('**/api/v1/vocabulary', async (route) => {
      const response = await route.fetch();
      const body = await response.json() as Record<string, unknown>;
      await route.fulfill({ response, json: { ...body, objectTypes: [], linkTypes: [], interfaces: [] } });
    });
    // With the organisation's types back but none the person may see: why, and where access is given.
    await page.goto(`${origin}/explorer/types/`);
    const unseen = page.getByRole('main').getByText('No object types you have access to yet');
    await unseen.waitFor();
    await page.getByRole('main').getByRole('link', { name: 'See the connections' }).waitFor();
    await page.unroute('**/api/v1/vocabulary');
    // The emptied answer is held by the page's cache: read the real one again.
    await page.goto(`${origin}/explorer/types/`);
    await page.getByRole('navigation', { name: 'Your data' }).getByRole('link', { name: /^Suppliers\b/ }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('search: before typing, how it works; then matches by type, coverage stated, every source not searched named with why', async () => {
    // Searching every object is the header's search; its full results are their own page.
    await page.goto(`${origin}/explorer/search/`);
    await page.getByRole('list', { name: 'How search works' }).waitFor();
    assert.equal(await page.getByRole('complementary', { name: 'Narrow by type' }).getByRole('checkbox', { name: 'All types' }).isChecked(), true);
    await shot(page, 'explorer-search-idle');
    await page.getByRole('searchbox', { name: 'Search objects' }).fill('Acme');
    await page.waitForURL(/\/explorer\/search\/\?q=Acme/);
    const results = page.getByRole('region', { name: 'Results for Acme' });
    await page.getByText(/\d+ sources? searched/).waitFor();
    // These test systems declare no filter on their titles: their titles are read and matched in Silo, and the page says so (the UI walkthrough).
    await page.getByText(/by reading their titles/).waitFor();
    await results.getByText('Acme Ltd').first().waitFor();
    await shot(page, 'explorer-search-scanned');
    assert.deepEqual(problems, []);
  });

  test('search answered from the Object Index: matches with how fresh, narrowed by type, one previewed in place and opened', async () => {
    assert.ok(supplier !== undefined && supplier.objectId !== '', 'a supplier was seen earlier');
    const refreshedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    // The real answer, as the Object Index would give it for one supplier.
    await page.route('**/api/v1/search/objects', async (route) => {
      const response = await route.fetch();
      const body = await response.json() as Record<string, unknown>;
      await route.fulfill({ response, json: {
        ...body, method: 'index', searched: [], notSearched: [],
        results: [{ objectTypeId: supplier!.objectTypeId, identifier: supplier!.objectId, title: 'Cobalt', sources: [], refreshedAt }],
        groups: [{ objectTypeId: supplier!.objectTypeId, count: 1, exact: true, mergedByIdentity: true, route: 'index', refreshedAt }],
      } });
    });
    await page.getByRole('searchbox', { name: 'Search objects' }).fill('Cobalt');
    const matches = page.getByRole('region', { name: 'Results for Cobalt' }).getByRole('table', { name: 'Matches' });
    await matches.waitFor();
    const row = matches.getByRole('row').nth(1);
    assert.match(await row.innerText(), /Cobalt[\s\S]*Supplier[\s\S]*Object Index[\s\S]*Index,/);
    await page.getByText('Read from the Object Index', { exact: false }).first().waitFor();
    await page.getByText('1 type from the Object Index; nothing was left out').waitFor();
    const types = page.getByRole('complementary', { name: 'Narrow by type' });
    await types.getByRole('checkbox', { name: /Suppliers/ }).click();
    await page.waitForURL(/[?&]types=/);
    assert.equal(await types.getByRole('checkbox', { name: /Suppliers/ }).isChecked(), true);
    assert.equal(await types.getByRole('checkbox', { name: 'All types' }).isChecked(), false);
    assert.equal(await matches.getByRole('row').count(), 2, 'still the one supplier');
    await row.click();
    const preview = page.getByRole('complementary', { name: 'Cobalt, previewed' });
    await preview.getByRole('table', { name: 'Properties' }).waitFor();
    assert.match(page.url(), /[?&]o=/);
    await shot(page, 'explorer-search');
    await preview.getByRole('link', { name: 'Open', exact: true }).click();
    await page.waitForURL(/\/explorer\/object\/\?type=/);
    await page.getByRole('main').getByRole('heading', { level: 2, name: 'Properties' }).waitFor();
    await page.unroute('**/api/v1/search/objects');
    assert.deepEqual(problems, []);
  });

  test('their own model: a type called by their own name from Explore, listed in Your model, read by an administrator only when asked, and removed (4 Dec 2026)', async () => {
    await page.goto(`${origin}/explorer/types/`);
    await page.getByRole('navigation', { name: 'Your data' }).getByRole('link', { name: /^Suppliers\b/ }).click();
    await page.getByRole('table', { name: 'Objects' }).waitFor();
    await page.getByRole('button', { name: 'Call them something else' }).click();
    const dialog = page.getByRole('dialog', { name: 'Call something by your own name' });
    await dialog.getByLabel('What you call one').fill('Vendor');
    assert.equal(await dialog.getByLabel('What you call more than one').inputValue(), 'Vendors', 'a first guess at more than one, which they may change');
    await dialog.getByRole('button', { name: 'Use my name' }).click();
    await page.getByText(/^Silo calls them Vendors for you now/).waitFor();
    await page.getByRole('heading', { level: 1, name: 'Vendors' }).waitFor();
    await page.getByText(/Your name for Suppliers/).waitFor();
    await shot(page, 'own-name-explore');

    // Your model lists it, says who can see it, and who has looked.
    await page.goto(`${origin}/account/model/`);
    const names = page.getByRole('table', { name: 'Your names' });
    await names.getByRole('row', { name: /Suppliers.*Vendors \(one: Vendor\)/ }).waitFor();
    await page.getByText('Your administrators can see your model').waitFor();
    await page.getByText('No administrator has looked at your model.').waitFor();
    await shot(page, 'own-model');

    // An administrator reads someone's own model only when they ask; the person is shown that they looked.
    const supplierType = r.type('supplier');
    // The viewer may see suppliers once they hold the systems suppliers are read from.
    for (const connectionId of [r.crm, r.erp]) {
      await r.gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: r.viewer.membershipId }, access: 'read' } }, r.cell.as(r.root));
    }
    await r.gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: supplierType.id, name: 'Maker', pluralName: 'Makers' } }, r.cell.as(r.viewer));
    await page.goto(`${origin}/settings/people/?member=${r.viewer.membershipId}`);
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('region', { name: 'Their own model' }).or(drawer.getByLabel('Their own model')).first().waitFor();
    assert.equal((await r.gateway.call(readMyModel, {}, r.cell.as(r.viewer))).reads.length, 0, 'nothing is read until they ask');
    await drawer.getByRole('button', { name: 'See their own model' }).click();
    await drawer.getByRole('table', { name: 'Their names' }).getByRole('row', { name: /Suppliers.*Makers \(one: Maker\)/ }).waitFor();
    assert.equal((await r.gateway.call(readMyModel, {}, r.cell.as(r.viewer))).reads.length, 1, 'the viewer is shown who looked');
    await shot(page, 'their-model');
    await page.keyboard.press('Escape');

    // Removed: the organisation's name again.
    await page.goto(`${origin}/account/model/`);
    await names.getByRole('button', { name: 'Remove' }).click();
    await page.getByText(/^Removed: Silo uses the organisation's name for it again/).waitFor();
    await page.getByText(/You have not named anything yet/).waitFor();
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    await page.getByRole('heading', { level: 1, name: 'Suppliers' }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('their own measures: a column of their own added from Explore, a metric of their own made from it, both theirs alone, and removed (stage 2)', async () => {
    const supplierType = r.type('supplier');
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    await page.getByRole('table', { name: 'Objects' }).waitFor();
    await page.getByRole('button', { name: 'Add a column of your own' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a calculation of your own' });
    await dialog.getByLabel('Its name').fill('Doubled rating');
    await dialog.getByLabel('What it works out').selectOption({ label: 'One number times another' });
    await dialog.getByLabel('First').selectOption({ label: 'Rating' });
    await dialog.getByLabel('The number').fill('2');
    await dialog.getByText('Doubled rating works out Rating times 2.').waitFor();
    await dialog.getByRole('button', { name: 'Add it' }).click();
    await page.getByText(/^Doubled rating is a column of yours on Suppliers now: only you see it/).waitFor();
    // Their column straight after the title, worked out for each supplier from its rating.
    const table = page.getByRole('table', { name: 'Objects' });
    await table.getByRole('columnheader', { name: 'Doubled rating' }).waitFor();
    const headers = await table.getByRole('columnheader').allTextContents();
    assert.deepEqual(headers.slice(0, 2), ['Name', 'Doubled rating'], headers.join(', '));
    // Each supplier's: twice its rating (read from the table as shown).
    const pairs = await table.evaluate((t) => {
      const heads = [...t.querySelectorAll('thead th')].map((h) => h.textContent ?? '');
      const at = (name: string) => heads.findIndex((h) => h.startsWith(name));
      return [...t.querySelectorAll('tbody tr')].map((row) => {
        const cells = [...row.children].map((c) => (c.textContent ?? '').trim());
        return [cells[at('Rating')], cells[at('Doubled rating')]];
      });
    });
    assert.ok(pairs.length > 0 && pairs.every(([rating, doubled]) => (rating === '—' ? doubled === '—' : Number(doubled) === 2 * Number(rating))), JSON.stringify(pairs));
    assert.ok(pairs.some(([rating]) => rating !== '—'), 'some suppliers have a rating');
    await shot(page, 'own-calculation-explore');

    // A metric of their own over it, from Your model.
    await page.goto(`${origin}/account/model/`);
    await page.getByRole('table', { name: 'Your calculations' }).getByRole('row', { name: /Doubled rating.*Suppliers.*Rating times 2/ }).waitFor();
    await page.getByRole('button', { name: 'Make a metric' }).click();
    const making = page.getByRole('dialog', { name: 'Make a metric of your own' });
    await making.getByLabel('Name', { exact: true }).fill('Highly rated share');
    await making.getByLabel('It is about').selectOption({ label: 'Suppliers' });
    const counting = making.getByRole('group', { name: 'Counting those where' });
    await counting.getByLabel('Property').selectOption({ label: 'Doubled rating (yours)' });
    await counting.getByLabel('Is').selectOption({ label: 'is over' });
    await counting.getByLabel('Value').fill('22');
    await making.getByRole('button', { name: 'Make it' }).click();
    await page.getByText(/^Highly rated share is a metric of yours now/).waitFor();
    await page.getByRole('table', { name: 'Your metrics' }).getByRole('row', { name: /Highly rated share.*The share of suppliers where Doubled rating is over 22/ }).waitFor();
    await shot(page, 'own-measures');
    // Metrics shows it, worked out, as theirs.
    await page.goto(`${origin}/ontology/metrics/`);
    const card = page.getByRole('article', { name: 'Highly rated share' });
    await card.getByText('Yours').waitFor();
    await card.getByText(/^\d+(\.\d)?%$/).waitFor();
    // Nobody else's.
    const viewers = await r.gateway.call(readMyModel, {}, r.cell.as(r.viewer));
    assert.equal(viewers.calculations.length + viewers.metrics.length, 0);

    // Removed: the column goes; the metric over it says it can no longer be worked out, and is removed too.
    await page.goto(`${origin}/account/model/`);
    await page.getByRole('table', { name: 'Your calculations' }).getByRole('button', { name: 'Remove' }).click();
    await page.getByText(/^Removed Doubled rating/).waitFor();
    await page.getByRole('table', { name: 'Your metrics' }).getByText('It reads something you can no longer see in full, so it is left out').waitFor();
    await page.getByRole('table', { name: 'Your metrics' }).getByRole('button', { name: 'Remove' }).click();
    await page.getByText(/^No metrics of your own yet/).waitFor();
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    await page.getByRole('table', { name: 'Objects' }).waitFor();
    assert.ok(!(await page.getByRole('table', { name: 'Objects' }).getByRole('columnheader').allTextContents()).includes('Doubled rating'));
    assert.deepEqual(problems, []);
  });

  test('their sets: a set saved from Explore is in their model, Ask understands it by name, it can be taken out and added back; Lenses lead to Your model (stage 3)', async () => {
    // The old Lenses address opens Your model.
    await page.goto(`${origin}/explorer/lenses/`);
    await page.waitForURL(`${origin}/account/model/`);
    const sets = page.getByRole('table', { name: 'Your sets' });
    await sets.getByRole('row', { name: /Northern suppliers.*Suppliers.*Understood by name/ }).waitFor();
    // Explore offers it as a filter of suppliers, and never as a column.
    const supplierType = r.type('supplier');
    const vocabulary = await r.gateway.call(getVocabulary, { query: {} }, r.cell.as(r.root));
    const own = vocabulary.objectTypes.find((t) => t.id === supplierType.id)!.properties.find((p) => p.displayName === 'Northern suppliers')!;
    assert.deepEqual([own.dataType, own.yours, own.inSet !== undefined], ['boolean', true, true]);
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    await page.getByRole('table', { name: 'Objects' }).waitFor();
    assert.ok(!(await page.getByRole('table', { name: 'Objects' }).getByRole('columnheader').allTextContents()).includes('Northern suppliers'));
    await shot(page, 'own-sets-explore');

    // Taken out (the set kept), and added back.
    await page.goto(`${origin}/account/model/`);
    await sets.getByRole('button', { name: 'Take out' }).click();
    await page.getByText(/^Northern suppliers is out of your model; the set itself is kept/).waitFor();
    await page.getByText(/^No sets in your model yet/).waitFor();
    await page.getByRole('button', { name: 'Add a saved set' }).click();
    const adding = page.getByRole('dialog', { name: 'Add a saved set to your model' });
    await adding.getByLabel('Set', { exact: true }).selectOption({ label: 'Northern suppliers' });
    await adding.getByRole('button', { name: 'Add it' }).click();
    await page.getByText(/^Northern suppliers is in your model: Ask understands it by name/).waitFor();
    await sets.getByRole('row', { name: /Northern suppliers/ }).waitFor();
    await shot(page, 'own-sets');
    assert.deepEqual(problems, []);
  });

  test('what Silo learns from how they work: a type opened and a column sorted are counted; what they use most comes first, saying why; switched off and reset in Your model (stage 4)', async () => {
    const as = r.cell.as(r.root);
    const learnt = () => r.gateway.call(readMyLearning, {}, as);
    const until = async (check: () => Promise<boolean>, what: string) => {
      for (const end = Date.now() + 15_000; !(await check());) {
        if (Date.now() > end) assert.fail(what);
        await new Promise((done) => setTimeout(done, 250));
      }
    };
    await r.gateway.call(resetMyLearning, {}, as);
    const vocabulary = await r.gateway.call(getVocabulary, { query: {} }, as);
    const supplierType = vocabulary.objectTypes.find((t) => t.id === r.type('supplier').id)!;
    // The last type by name (other than suppliers, opened here too): the one whose move to the top shows.
    const last = [...vocabulary.objectTypes].filter((t) => t.id !== supplierType.id).sort((a, b) => a.pluralName.localeCompare(b.pluralName)).at(-1)!;

    // A type opened and a column sorted in Explore are counted, by reference, within moments.
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    const objects = page.getByRole('table', { name: 'Objects' });
    await objects.waitFor();
    const headers = await objects.getByRole('columnheader').allTextContents();
    const sorted = supplierType.properties.find((p) => p.effect === 'allow' && p.identityId !== supplierType.titleProperty && p.yours !== true && headers.at(-1) === p.displayName)
      ?? supplierType.properties.find((p) => p.effect === 'allow' && p.identityId !== supplierType.titleProperty && p.yours !== true && headers.includes(p.displayName))!;
    await objects.getByRole('button', { name: sorted.displayName, exact: true }).click();
    await until(async () => {
      const uses = (await learnt()).uses;
      return uses.some((u) => u.elementId === supplierType.id && u.recent.opened === 1) && uses.some((u) => u.elementId === sorted.identityId && u.recent.sorted === 1);
    }, 'the type opened and the column sorted are counted');

    // Used more: the last type by name comes first in Explore's list, saying why; the column sorted most is shown early.
    const opened = { elementKind: 'object_type', elementId: last.id, how: 'opened' } as const;
    const sorting = { elementKind: 'property', elementId: sorted.identityId, objectTypeId: supplierType.id, how: 'sorted' } as const;
    await r.gateway.call(recordMyUses, { body: { uses: [opened, opened, opened, sorting, sorting] } }, as);
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    const rail = page.getByRole('navigation', { name: 'Your data' });
    await rail.getByText(/^The (one|\d+) you use most comes? first/).waitFor();
    const first = rail.getByRole('listitem').first().getByRole('link');
    assert.equal(await first.getAttribute('title'), `First: You open ${last.pluralName} often (3 times in the last 30 days)`);
    assert.match(await first.textContent() ?? '', new RegExp(`^${last.pluralName}`));
    await objects.waitFor();
    const yours = supplierType.properties.filter((p) => p.yours === true && p.inSet === undefined).length;
    assert.equal((await objects.getByRole('columnheader').allTextContents())[1 + yours], sorted.displayName, 'shown straight after the title and their own');
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByText(`${sorted.displayName} (you use it often)`).waitFor();
    await page.keyboard.press('Escape');
    await shot(page, 'learning-explore');

    // Home: Most used comes first, each saying why.
    await page.goto(`${origin}/`);
    const quick = page.getByRole('tablist', { name: 'Continue where you left off' });
    await until(async () => (await quick.getByRole('tab', { name: 'Most used' }).getAttribute('aria-selected')) === 'true', 'Most used is chosen');
    await page.getByRole('tabpanel').getByRole('link', { name: new RegExp(`^${last.pluralName}`) }).waitFor();
    await shot(page, 'learning-home');

    // Your model: what was learned, switched off (nothing put first), on again, and reset.
    await page.goto(`${origin}/account/model/`);
    const table = page.getByRole('table', { name: 'What Silo has learned' });
    await table.getByRole('row', { name: new RegExp(`${last.pluralName}.*Kind of thing.*Opened 3 times.*First in Explore`) }).waitFor();
    await shot(page, 'learning-model');
    await page.getByRole('switch', { name: 'Learn from how I work' }).click();
    await page.getByText(/^Silo has stopped learning from how you work/).waitFor();
    await table.getByRole('row', { name: new RegExp(`${last.pluralName}.*Nothing while learning is off`) }).waitFor();
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    await objects.waitFor();
    assert.equal(await rail.getByText(/you use most/).count(), 0, 'nothing put first while off');
    assert.equal(await rail.getByRole('listitem').first().getByRole('link').getAttribute('title'), null);
    await page.goto(`${origin}/account/model/`);
    await page.getByRole('switch', { name: 'Learn from how I work' }).click();
    await page.getByText(/^Silo learns from how you work again/).waitFor();
    await page.getByRole('button', { name: 'Reset' }).click();
    const forget = page.getByRole('dialog', { name: 'Forget what Silo has learned?' });
    await forget.getByRole('button', { name: 'Forget it' }).click();
    await page.getByText(/^Silo has forgotten what it learned from how you work/).waitFor();
    await page.getByText(/^Nothing learned yet/).waitFor();
    assert.deepEqual((await learnt()).uses.filter((u) => u.elementKind !== 'page'), [], 'forgotten (only the pages opened since)');
    assert.deepEqual(problems, []);
  });

  test('sharing from their own model: a calculation shared with a colleague, one a colleague shared added to theirs, a metric proposed to the organisation (stage 6)', async () => {
    const supplierType = r.type('supplier');
    const rating = r.prop('supplier', 'rating');
    const mine = await r.gateway.call(saveMyCalculation, { body: { objectTypeId: supplierType.id, name: 'Rated well', recipe: { kind: 'compare', op: 'gte', a: rating, number: 4 } } }, r.cell.as(r.root));
    // A colleague's, shared with them.
    const theirs = await r.gateway.call(saveMyCalculation, { body: { objectTypeId: supplierType.id, name: 'Rated badly', recipe: { kind: 'compare', op: 'lt', a: rating, number: 2 } } }, r.cell.as(r.viewer));
    await r.gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: theirs.id, to: { kind: 'membership', membershipId: r.root.membershipId } } }, r.cell.as(r.viewer));
    const metric = await r.gateway.call(saveMyMetric, { body: { objectTypeId: supplierType.id, name: 'Suppliers in the north', definition: {
      measure: 'count', where: [{ propertyIdentityId: r.prop('supplier', 'region'), op: 'eq', value: 'north' }], unit: 'count', better: 'higher',
    } } }, r.cell.as(r.root));

    await page.goto(`${origin}/account/model/`);
    const calculations = page.getByRole('table', { name: 'Your calculations' });
    await calculations.getByRole('row', { name: /Rated well/ }).getByRole('button', { name: 'Share' }).click();
    const share = page.getByRole('dialog', { name: 'Share Rated well' });
    await share.getByText('Only you.').waitFor();
    // A team, while the organisation's sharing policy names people alone: refused, saying why.
    await share.getByRole('radio', { name: 'A team' }).check();
    await share.getByLabel('Team', { exact: true }).selectOption({ index: 1 });
    await share.getByRole('button', { name: 'Share', exact: true }).click();
    await share.getByText(/sharing policy does not let you share with that team/).waitFor();
    await share.getByRole('radio', { name: 'A person' }).check();
    await share.getByLabel('Person', { exact: true }).selectOption({ label: 'New Member' });
    await share.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByText(/^Shared with New Member/).waitFor();
    await share.getByRole('listitem').filter({ hasText: 'New Member' }).waitFor();
    await shot(page, 'sharing-share');
    await share.getByRole('button', { name: 'Stop sharing' }).click();
    await page.getByText(/^Stopped sharing with New Member/).waitFor();
    await share.getByRole('button', { name: 'Done' }).click();

    // What a colleague shared, added to theirs.
    const withMe = page.getByRole('table', { name: 'Shared with you' });
    await withMe.getByRole('row', { name: /Rated badly.*Calculation.*New Member.*You/ }).getByRole('button', { name: 'Add to my model' }).click();
    await page.getByText(/^Rated badly is in your own model now, yours to change/).waitFor();
    await calculations.getByRole('row', { name: /Rated badly/ }).waitFor();
    await shot(page, 'sharing-with-you');

    // A metric proposed to the organisation.
    await page.getByRole('table', { name: 'Your metrics' }).getByRole('row', { name: /Suppliers in the north/ }).getByRole('button', { name: 'Propose to the organisation' }).click();
    await page.getByRole('dialog', { name: 'Propose Suppliers in the north to the organisation?' }).getByRole('button', { name: 'Propose it' }).click();
    await page.getByText(/^Suppliers in the north is proposed to the organisation/).waitFor();
    await page.getByRole('table', { name: 'Your metrics' }).getByRole('row', { name: /Suppliers in the north.*Proposed/ }).waitFor();
    assert.ok((await r.gateway.call(readMyModel, {}, r.cell.as(r.root))).metrics.find((m) => m.id === metric.id)!.proposalId !== null);
    // A calculation proposed: a property the organisation would work out for everyone.
    await calculations.getByRole('row', { name: /Rated well/ }).getByRole('button', { name: 'Propose to the organisation' }).click();
    const proposeCalculation = page.getByRole('dialog', { name: 'Propose Rated well to the organisation?' });
    await proposeCalculation.getByText(/a property of your organisation's, worked out the same way for everyone/).waitFor();
    await proposeCalculation.getByRole('button', { name: 'Propose it' }).click();
    await page.getByText(/^Rated well is proposed to the organisation/).waitFor();
    await calculations.getByRole('row', { name: /Rated well.*Proposed/ }).waitFor();
    assert.ok((await r.gateway.call(readMyModel, {}, r.cell.as(r.root))).calculations.find((c) => c.id === mine.id)!.proposalId !== null);

    // An object's own page shows their calculation of its type, worked out for it, marked as theirs.
    await page.goto(`${origin}/explorer/types/?type=${supplierType.id}`);
    const objects = page.getByRole('table', { name: 'Objects' });
    await objects.getByRole('row').nth(1).click();
    await page.getByRole('complementary', { name: /previewed$/ }).getByRole('link', { name: 'Open', exact: true }).click();
    await page.waitForURL(/\/explorer\/object\/\?type=/);
    const yours = page.getByRole('main').getByRole('row', { name: /^Rated well yours/ });
    await yours.waitFor();
    assert.match(await yours.innerText(), /Yes|No/);
    await shot(page, 'object-yours');
    assert.ok(mine.id !== undefined);
    assert.deepEqual(problems, []);
  });
});
