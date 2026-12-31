// Settings in a real browser (spec 33.4; U15): members by name and address, one suspended and
// reinstated, an invitation with a role and a scope; a scope created beneath another and a member
// added to it; a purpose marking, a purpose that opens it and who may declare it; the sharing
// ceiling changed; Ask's web context off for the organisation and for a scope; the person's own
// account with its second factor. No script or style is blocked anywhere.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page, Route } from 'playwright-core';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];
const nav = () => page.getByRole('navigation', { name: 'Settings' });
/** ENG-853: a settings page by its link in the list, its group opened first where it is closed (one is open at a time). */
async function goTo(group: string, link: string): Promise<void> {
  const toggle = nav().getByRole('button', { name: group, exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await nav().getByRole('link', { name: link }).click();
}

describe('Settings in a browser (spec 33.4)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    await cell.signIn('root@acme.example');
    await cell.member('casey@acme.example', 'Member', 'platform');
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/settings/?tab=people`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/settings/people/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  test('members by name and address; one suspended, then reinstated; an invitation with a role and a scope', async () => {
    const members = page.getByRole('table', { name: 'Members' });
    const casey = members.getByRole('row').filter({ hasText: 'casey@acme.example' });
    // ENG-661: the row shows "a role" until the role names have loaded; wait for the name, then check the row.
    await casey.filter({ hasText: 'platform' }).waitFor();
    assert.match(await casey.innerText(), /casey@acme\.example[\s\S]*Active[\s\S]*platform/);
    await casey.getByRole('button', { name: 'Suspend' }).click();
    await page.getByText(/suspended: their grants are silenced, not revoked/).waitFor();
    await casey.getByRole('button', { name: 'Reinstate' }).click();
    await page.getByText(/reinstated\./).waitFor();
    const invite = page.getByRole('form', { name: 'Invite' });
    await invite.getByLabel('Invite by email').fill('dana@acme.example');
    await invite.getByRole('combobox', { name: /^As/ }).selectOption({ label: 'Member' });
    await invite.getByRole('combobox', { name: /^Team/ }).selectOption({ label: 'platform' });
    await invite.getByRole('button', { name: 'Invite' }).click();
    await page.getByText('Invitation sent to dana@acme.example.').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a scope created beneath another, in the tree; a member added to it and listed there', async () => {
    await goTo('People', 'Teams');
    const form = page.getByRole('form', { name: 'New team', exact: true });
    await form.getByLabel('Team name', { exact: true }).fill('payments');
    await form.getByLabel('Kind').selectOption({ index: 1 });
    await form.getByLabel('Beneath').selectOption({ label: 'platform' });
    await form.getByRole('button', { name: 'Create' }).click();
    await page.getByText('payments created.').waitFor();
    const payments = page.getByRole('listitem').filter({ hasText: /^platform/ }).getByRole('button', { name: 'payments' });
    await payments.click();
    const drawer = page.getByRole('dialog', { name: 'payments' });
    await drawer.getByText('No one is in it directly.').waitFor();
    const add = drawer.getByRole('form', { name: 'Add a member' });
    await add.getByLabel('Person').selectOption({ index: 1 });
    await add.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Added to the team').waitFor();
    await drawer.getByRole('table', { name: 'Team members' }).getByRole('row').nth(1).waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(problems, []);
  });

  test('a purpose marking; a purpose that opens it; everyone in a scope made eligible to declare it', async () => {
    await goTo('Security', 'Markings and clearances');
    // D342: none yet, so the page is its setup screen, its next step the button.
    await page.getByRole('region', { name: 'No markings' }).getByRole('button', { name: 'New marking' }).click();
    const making = page.getByRole('dialog', { name: 'New marking' });
    await making.getByLabel('Name').fill('Payroll');
    await making.getByLabel('Kind').selectOption('purpose');
    await making.getByRole('button', { name: 'Make it' }).click();
    await page.getByText(/^Payroll made. Next, clear people for it/).waitFor();
    await goTo('Security', 'Purposes');
    await page.getByRole('button', { name: 'New purpose' }).click();
    const draft = page.getByRole('dialog', { name: 'New purpose' });
    await draft.getByLabel('Name').fill('Payroll run');
    await draft.getByLabel('What it is for').fill('Paying people each month');
    await draft.getByLabel('It opens').selectOption({ label: 'Payroll' });
    await draft.getByRole('button', { name: 'Make the draft' }).click();
    await page.getByText('A draft: someone else approves it').waitFor();
    await page.getByRole('table', { name: 'Purposes' }).getByRole('link', { name: 'Payroll run' }).click();
    await page.getByText('No one yet.').waitFor();
    const eligible = page.getByRole('form', { name: 'Make someone eligible' });
    await eligible.getByLabel('Make eligible').selectOption({ label: 'Everyone in platform' });
    await eligible.getByRole('button', { name: 'Make eligible' }).click();
    await page.getByText('Eligible', { exact: true }).first().waitFor();
    await page.getByRole('table', { name: 'Eligible' }).getByText('Everyone in platform').waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(problems, []);
  });

  test('a second person approves each clearance; the organisation renamed (walkthrough, 6 Dec 2026)', async () => {
    await goTo('Security', 'Markings and clearances');
    await page.getByRole('button', { name: 'New marking' }).click();
    const making = page.getByRole('dialog', { name: 'New marking' });
    await making.getByLabel('Name').fill('Operations');
    await making.getByLabel('Kind').selectOption('compartment');
    await making.getByRole('button', { name: 'Make it' }).click();
    await page.getByText(/^Operations made/).waitFor();
    await page.getByRole('tab', { name: 'Clearances' }).click();
    const rule = page.getByRole('switch', { name: 'A second person approves each clearance' });
    await rule.click();
    await page.getByText('Each clearance now waits for a second person to approve it.').waitFor();
    const grant = page.getByRole('form', { name: 'Grant a clearance' });
    await grant.getByLabel('Clear').selectOption({ label: 'New Member' });
    await grant.getByLabel('For').selectOption({ label: 'Operations' });
    await grant.getByRole('button', { name: 'Grant' }).click();
    await page.getByText(/clearance for Operations waits for a second person to approve it/).waitFor();
    const row = page.getByRole('table', { name: 'Clearances' }).getByRole('row').filter({ hasText: 'Operations' });
    await row.getByText('Waiting for a second person').waitFor();
    await row.getByText('Someone else approves it').waitFor();
    assert.equal(await row.getByRole('button', { name: 'Approve' }).count(), 0, 'the person who granted it does not approve it');
    await rule.click();
    await page.getByText('Clearances now take effect when granted, with no second person.').waitFor();

    await goTo('Organisation', 'Name and logo');
    const name = page.getByRole('form', { name: 'The organisation\'s name' });
    // ENG-660: the memberships are read slowly, as under load. The new name shows at once all the same, and the second rename is
    // typed while that read is still on its way.
    const slowly = async (route: Route) => {
      await new Promise((done) => setTimeout(done, 2_000));
      await route.continue();
    };
    await page.route('**/api/v1/session/memberships', slowly);
    await name.getByLabel('Name').fill('Acme Holdings');
    await name.getByRole('button', { name: 'Rename' }).click();
    await page.getByText('Renamed to Acme Holdings. Everyone sees the new name now.').waitFor();
    assert.equal(await name.getByLabel('Name').inputValue(), 'Acme Holdings', 'the new name, not the old one');
    await name.getByLabel('Name').fill('Acme');
    await name.getByRole('button', { name: 'Rename' }).click();
    await page.getByText('Renamed to Acme. Everyone sees the new name now.').waitFor();
    await page.unroute('**/api/v1/session/memberships', slowly);
    assert.deepEqual(problems, []);
  });

  test('the sharing ceiling changed; web context off for the organisation, then in one scope', async () => {
    await goTo('Sharing', 'Sharing policy');
    await page.getByLabel(/^Sharing saved answers/).selectOption('explicit_only');
    await page.getByText('Saved', { exact: true }).waitFor();
    assert.equal(await page.getByLabel(/^Sharing saved answers/).inputValue(), 'explicit_only');

    await goTo('Sharing', 'Ask and the web');
    const web = page.getByRole('switch', { name: 'Ask may search the web' });
    await web.waitFor();
    const before = await web.getAttribute('aria-checked');
    await web.click();
    await page.getByText(before === 'true' ? 'Ask will not search the web' : 'Ask may search the web', { exact: true }).waitFor();
    await page.getByRole('switch', { name: 'Ask may search the web', checked: before !== 'true' }).waitFor();
    await page.getByRole('button', { name: 'Set for a team' }).click();
    const scope = page.getByRole('dialog', { name: 'Web search in a team' });
    await scope.getByLabel('Team', { exact: true }).selectOption({ index: 1 });
    await scope.getByRole('switch', { name: 'Web search on in this team' }).click();
    await scope.getByRole('button', { name: 'Save for this team' }).click();
    await page.getByText('Saved: web search is off in this team').waitFor();
    await page.getByRole('table', { name: 'Web context in teams' }).getByText('Off', { exact: true }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('the person\'s own account', async () => {
    await page.getByRole('button', { name: /^Your account/ }).click();
    await page.getByRole('menuitem', { name: 'Profile' }).click();
    await page.waitForURL(/\/account\/profile\//);
    await page.getByText('root@acme.example').first().waitFor();
    await page.goto(`${origin}/account/security/`);
    await page.getByRole('heading', { name: 'Second factors' }).waitFor();
    // ENG-853: on the account's pages, the header's account icon is the one marked.
    const header = page.getByRole('banner');
    assert.equal(await header.getByRole('button', { name: /^Your account/ }).getAttribute('aria-current'), 'page');
    assert.equal(await header.getByRole('link', { name: 'Settings' }).getAttribute('aria-current'), null);
    assert.deepEqual(problems, []);
  });

  test('ENG-853: the list\'s groups are dropdowns, one open at a time, the page\'s own open and marked; the header\'s Settings is marked', async () => {
    await page.goto(`${origin}/settings/people/`);
    const people = nav().getByRole('button', { name: 'People', exact: true });
    const security = nav().getByRole('button', { name: 'Security', exact: true });
    await people.waitFor();
    assert.deepEqual([await people.getAttribute('aria-expanded'), await security.getAttribute('aria-expanded')], ['true', 'false']);
    assert.equal(await nav().getByRole('link', { name: 'Purposes' }).isVisible(), false);
    await security.click();
    assert.deepEqual([await people.getAttribute('aria-expanded'), await security.getAttribute('aria-expanded')], ['false', 'true']);
    await nav().getByRole('link', { name: 'Purposes' }).waitFor();
    assert.equal(await nav().getByRole('link', { name: 'Members and invitations' }).isVisible(), false);
    assert.notEqual(await people.getAttribute('data-here'), null, 'the closed group holding this page is marked');
    assert.equal(await security.getAttribute('data-here'), null);
    // Closed again, none is open; reaching a page opens its own group.
    await security.click();
    assert.equal(await nav().locator('[aria-expanded="true"]').count(), 0);
    await goTo('Sharing', 'Sharing policy');
    await page.waitForURL(`${origin}/settings/sharing/`);
    assert.deepEqual([await nav().getByRole('button', { name: 'Sharing', exact: true }).getAttribute('aria-expanded'),
      await people.getAttribute('aria-expanded')], ['true', 'false']);
    const header = page.getByRole('banner');
    assert.equal(await header.getByRole('link', { name: 'Settings' }).getAttribute('aria-current'), 'page');
    assert.equal(await header.getByRole('button', { name: /^Notifications/ }).getAttribute('aria-current'), null);
    assert.deepEqual(problems, []);
  });
});
